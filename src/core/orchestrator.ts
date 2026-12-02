// Orchestrator — The Brain of LLM-Guardian
// Coordinates Semantic Folding, VCM Sharding, Tool Fusion,
// Privacy Shield, Budget Management, and Model Routing

import { checkBudget, recordSpend } from "../gateway/budget-manager.ts";
import { getModelFingerprint } from "../providers/fingerprints.ts";
import {
	complete,
	completeStream,
	selectModel,
} from "../providers/openrouter-adapter.ts";
import {
	planConversation,
	recordConversation,
} from "./conversation-cache.ts";
import { preparePipeline } from "./pipeline.ts";
import { getResponseCache, providerFromModel } from "./response-cache.ts";
import type { GuardianRequest, GuardianResponse, RequestEvent } from "./types.ts";

// ─── In-Memory Analytics Store ───────────────────────────────────────────────

const requestLog: RequestEvent[] = [];
const latencyCache = new Map<string, number[]>();

function recordEvent(event: RequestEvent): void {
	requestLog.push(event);
	if (requestLog.length > 100_000) {
		requestLog.splice(0, requestLog.length - 50_000);
	}

	const latencies = latencyCache.get(event.model) || [];
	latencies.push(event.latencyMs);
	if (latencies.length > 100) latencies.shift();
	latencyCache.set(event.model, latencies);
}

function _getP95Latency(model: string): number {
	const latencies = latencyCache.get(model);
	if (!latencies || latencies.length === 0) return 0;
	const sorted = [...latencies].sort((a, b) => a - b);
	const idx = Math.floor(sorted.length * 0.95);
	return sorted[Math.min(idx, sorted.length - 1)];
}

// ─── Cost Calculation ────────────────────────────────────────────────────────

function calculateCost(
	model: string,
	promptTokens: number,
	completionTokens: number,
): number {
	const fingerprint = getModelFingerprint(model);
	if (!fingerprint) return 0;
	return (
		(promptTokens / 1_000_000) * fingerprint.inputCostPerMillion +
		(completionTokens / 1_000_000) * fingerprint.outputCostPerMillion
	);
}

function calculateBaselineCost(
	promptTokens: number,
	completionTokens: number,
): number {
	// Baseline: gpt-4o pricing
	return (
		(promptTokens / 1_000_000) * 2.5 + (completionTokens / 1_000_000) * 10.0
	);
}

// ─── Main Orchestrator ───────────────────────────────────────────────────────

export async function orchestrate(
	request: GuardianRequest,
): Promise<GuardianResponse> {
	const requestId = crypto.randomUUID();
	const startTime = performance.now();

	// Cache-aware: a continuing conversation re-sends the compiled prefix
	// verbatim and only optimizes the appended tail.
	const cachePlan = planConversation(request);
	const plan = preparePipeline(request, cachePlan);
	const {
		messages: cachedMessages,
		tools: workingTools,
		optimization,
		useTokenEfficientTools,
		promptTokens: finalPromptTokens,
	} = plan;
	recordConversation(
		cachePlan.key,
		request.messages,
		plan.messages,
		plan.tools,
	);

	// ── Step 5: Model Selection & Budget Check ────────────────────────────────
	const estimatedCost = calculateCost(
		request.model,
		finalPromptTokens,
		request.maxTokens || 512,
	);

	const budgetStatus = checkBudget(estimatedCost);
	if (!budgetStatus.allowed) {
		throw new Error(`Budget exceeded: ${budgetStatus.reason}`);
	}

	// ── Step 6: Route to Model ────────────────────────────────────────────────
	const selectedModel = selectModel(request.model, {
		maxTokens: request.maxTokens,
		needsVision: false,
		needsStreaming: request.stream,
	});

	// ── Step 6b: Response Cache Check ─────────────────────────────────────────
	// After all optimization, check if we've already computed this exact
	// response. The cache key includes the optimized messages, model, and
	// tools — so any change in the optimized request produces a different key.
	// This skips the provider call entirely on cache hits.
	const cache = getResponseCache();
	const cacheKey = cache.buildKey(selectedModel, cachedMessages, workingTools);
	const cached = cache.get(cacheKey);
	if (cached) {
		const latencyMs = performance.now() - startTime;
		const event: RequestEvent = {
			requestId,
			model: selectedModel,
			// Use the stored provider, not the router name — a cache hit must
			// report the same provider identity as a fresh dispatch.
			provider: cached.provider,
			promptTokens: cached.usage.promptTokens,
			completionTokens: cached.usage.completionTokens,
			costUsd: 0, // Free — cache hit
			baselineCostUsd: 0,
			savedUsd: 0,
			latencyMs,
			status: "ok",
			cacheHit: true,
			optimizationMetrics: optimization,
			timestamp: Date.now(),
		};
		recordEvent(event);

		return {
			id: requestId,
			model: selectedModel,
			// Invariant: cache key embeds model which embeds provider, but we
			// store provider explicitly so the hit response never shows the
			// router name (openrouter).
			provider: cached.provider,
			content: cached.content,
			usage: {
				promptTokens: cached.usage.promptTokens,
				completionTokens: cached.usage.completionTokens,
				totalTokens: cached.usage.totalTokens,
			},
			costUsd: 0,
			baselineCostUsd: 0,
			savedUsd: 0,
			latencyMs,
			optimization,
			cacheHit: true,
		};
	}

	// ── Step 7: Execute Completion ────────────────────────────────────────────
	const response = await complete({
		model: selectedModel,
		messages: cachedMessages,
		temperature: request.temperature,
		maxTokens: request.maxTokens,
		stream: false,
		tools: workingTools,
		tokenEfficientTools: useTokenEfficientTools,
		// Sticky routing: same conversation -> same upstream provider -> warm cache.
		sessionId: cachePlan.key.replace(/^(?:id|prefix):/, ""),
	});

	// ── Step 8: Record Analytics ──────────────────────────────────────────────
	const latencyMs = performance.now() - startTime;
	const actualCost = calculateCost(
		selectedModel,
		response.usage.promptTokens,
		response.usage.completionTokens,
	);
	const baselineCost = calculateBaselineCost(
		response.usage.promptTokens,
		response.usage.completionTokens,
	);

	// ── Step 8b: Store Response in Cache ─────────────────────────────────────
	// Cache the response for future identical requests. Pass the real provider
	// (extracted from model ID) so cache-hit responses later report the correct
	// provider identity (not the router name).
	cache.set(
		cacheKey,
		response.content,
		selectedModel,
		providerFromModel(selectedModel),
		{
			promptTokens: response.usage.promptTokens,
			completionTokens: response.usage.completionTokens,
			totalTokens: response.usage.totalTokens,
		},
	);

	const event: RequestEvent = {
		requestId,
		model: selectedModel,
		provider: providerFromModel(selectedModel),
		promptTokens: response.usage.promptTokens,
		completionTokens: response.usage.completionTokens,
		costUsd: actualCost,
		baselineCostUsd: baselineCost,
		savedUsd: baselineCost - actualCost + optimization.totalSavingsUsd,
		latencyMs,
		status: "ok",
		cacheHit: false,
		optimizationMetrics: optimization,
		timestamp: Date.now(),
	};
	recordEvent(event);

	return {
		id: requestId,
		model: selectedModel,
		provider: providerFromModel(selectedModel),
		content: response.content,
		usage: response.usage,
		costUsd: actualCost,
		baselineCostUsd: baselineCost,
		savedUsd: event.savedUsd,
		latencyMs,
		optimization,
		cacheHit: false,
	};
}

// ─── Streaming Orchestrator ──────────────────────────────────────────────────

export async function* orchestrateStream(
	request: GuardianRequest,
): AsyncGenerator<string, GuardianResponse> {
	const requestId = crypto.randomUUID();
	const startTime = performance.now();

	// Same pipeline as the non-streaming path — literally the same function.
	// A stage added there shows up here without another copy to maintain.
	const cachePlan = planConversation(request);
	const plan = preparePipeline(request, cachePlan);
	const {
		messages: cachedMessages,
		tools: workingTools,
		optimization,
		promptTokens,
	} = plan;
	recordConversation(
		cachePlan.key,
		request.messages,
		plan.messages,
		plan.tools,
	);

	const selectedModel = selectModel(request.model, {
		maxTokens: request.maxTokens,
		needsVision: false,
		needsStreaming: true,
	});
	const estimatedCost = calculateCost(
		selectedModel,
		promptTokens,
		request.maxTokens || 512,
	);
	const budgetStatus = checkBudget(estimatedCost);
	if (!budgetStatus.allowed)
		throw new Error(`Budget exceeded: ${budgetStatus.reason}`);

	let fullContent = "";

	// Stream chunks from the provider via completeStream() generator
	const stream = completeStream({
		model: selectedModel,
		messages: cachedMessages,
		temperature: request.temperature,
		maxTokens: request.maxTokens,
		stream: true,
		tools: workingTools,
		sessionId: cachePlan.key.replace(/^(?:id|prefix):/, ""),
	});

	let result = await stream.next();
	while (!result.done) {
		fullContent += result.value;
		yield result.value;
		result = await stream.next();
	}

	// result.value is CompletionResponse from the generator's return
	const response = result.value;

	const latencyMs = performance.now() - startTime;
	const actualCost = calculateCost(
		selectedModel,
		response.usage.promptTokens,
		response.usage.completionTokens,
	);
	const baselineCost = calculateBaselineCost(
		response.usage.promptTokens,
		response.usage.completionTokens,
	);

	recordSpend(actualCost);
	recordEvent({
		requestId,
		model: selectedModel,
		provider: providerFromModel(selectedModel),
		promptTokens: response.usage.promptTokens,
		completionTokens: response.usage.completionTokens,
		costUsd: actualCost,
		baselineCostUsd: baselineCost,
		savedUsd: baselineCost - actualCost,
		latencyMs,
		status: "ok",
		cacheHit: false,
		optimizationMetrics: optimization,
		timestamp: Date.now(),
	});

	return {
		id: requestId,
		model: selectedModel,
		provider: providerFromModel(selectedModel),
		content: fullContent,
		usage: response.usage,
		costUsd: actualCost,
		baselineCostUsd: baselineCost,
		savedUsd: baselineCost - actualCost,
		latencyMs,
		optimization,
	};
}

// ─── Analytics API ───────────────────────────────────────────────────────────

export function getStats() {
	const total = requestLog.length;
	const totalCost = requestLog.reduce((s, e) => s + e.costUsd, 0);
	const totalBaseline = requestLog.reduce((s, e) => s + e.baselineCostUsd, 0);
	const totalSaved = requestLog.reduce((s, e) => s + e.savedUsd, 0);
	const avgLatency =
		total > 0 ? requestLog.reduce((s, e) => s + e.latencyMs, 0) / total : 0;
	const cacheHits = requestLog.filter((e) => e.cacheHit).length;
	const cacheHitRate = total > 0 ? cacheHits / total : 0;

	const now = Date.now();
	const dayAgo = now - 86_400_000;
	const todayEvents = requestLog.filter((e) => e.timestamp > dayAgo);
	const todayCost = todayEvents.reduce((s, e) => s + e.costUsd, 0);
	const todaySaved = todayEvents.reduce((s, e) => s + e.savedUsd, 0);

	const monthAgo = now - 30 * 86_400_000;
	const monthEvents = requestLog.filter((e) => e.timestamp > monthAgo);
	const monthCost = monthEvents.reduce((s, e) => s + e.costUsd, 0);
	const monthSaved = monthEvents.reduce((s, e) => s + e.savedUsd, 0);

	// Optimization metrics
	const optimizedEvents = requestLog.filter((e) => e.optimizationMetrics);
	const avgCompression =
		optimizedEvents.length > 0
			? optimizedEvents.reduce(
					(s, e) => s + (e.optimizationMetrics?.foldingCompressionRatio ?? 1),
					0,
				) / optimizedEvents.length
			: 1;
	const totalTokensOptimized = optimizedEvents.reduce(
		(s, e) => s + (e.optimizationMetrics?.totalTokensSaved ?? 0),
		0,
	);

	return {
		totalRequests: total,
		totalCostUsd: totalCost,
		totalBaselineCostUsd: totalBaseline,
		totalSavedUsd: totalSaved,
		avgLatencyMs: avgLatency,
		cacheHitRate,
		avgCompressionRatio: avgCompression,
		totalTokensOptimized,
		today: {
			requests: todayEvents.length,
			costUsd: todayCost,
			savedUsd: todaySaved,
		},
		month: {
			requests: monthEvents.length,
			costUsd: monthCost,
			savedUsd: monthSaved,
		},
	};
}

export function getRequestLog(limit = 100, offset = 0) {
	const items = requestLog
		.slice()
		.reverse()
		.slice(offset, offset + limit);
	return {
		total: requestLog.length,
		limit,
		offset,
		items,
	};
}

export default {
	orchestrate,
	orchestrateStream,
	getStats,
	getRequestLog,
};
