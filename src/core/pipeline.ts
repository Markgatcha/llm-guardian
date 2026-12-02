// Request pipeline — the single definition of what Guardian does to a request
// before it reaches a provider.
//
// Both HTTP paths (orchestrate / orchestrateStream) call preparePipeline(). The
// interactive TUI does not: chat-session keeps a frozen, already-optimized
// prefix on purpose, because rewriting history would invalidate the provider
// prompt cache it is built around. That divergence is documented in
// chat-session.ts; this module is for the stateless gateway paths, which must
// behave identically to each other.
//
// Keeping the stages here means a new optimization is added once. Before this
// module existed, orchestrateStream() was a hand-copied subset and quietly
// skipped tool fusion, sharding, memory-pack injection and PII sanitization.

import { scanPII } from "../gateway/privacy-shield.ts";
import {
	buildFactDigest,
	FACT_DIGEST_HEADING,
} from "./fact-digest.ts";
import { estimateTokens, foldMessages } from "./folding-engine.ts";
import { shouldUseTokenEfficientTools, structureForCaching } from "./prompt-cache.ts";
import { decideRetain } from "./retain-filter.ts";
import { fuseToolMessages } from "./tool-fuser.ts";
import { gateTools } from "./tool-gater.ts";
import {
	dedupeToolOutputs,
	pruneToolOutputs,
} from "./tool-output-pruner.ts";
import { compactToolSchemas } from "./tool-schema-compactor.ts";
import type {
	ChatMessage,
	GuardianRequest,
	OptimizationMetrics,
	ToolDefinition,
} from "./types.ts";
import { shardMessages } from "./vcm-sharder.ts";

/** Thresholds the pipeline gates expensive stages on. */
export const PIPELINE_LIMITS = {
	/** Folding only pays for itself above this many prompt tokens. */
	foldingMinTokens: 1000,
	/** Target ceiling handed to the folding engine. */
	foldingMaxTokens: 2000,
	/** Sharding only runs above this post-fold token count. */
	shardingMinTokens: 2000,
	/** Hard ceiling on the shard budget. */
	shardingMaxTokens: 3000,
	/** Fraction of the live context sharding may keep. */
	shardingRetainRatio: 0.9,
	/** Tool schemas kept by gating when a catalog is large. */
	maxTools: 8,
} as const;

/**
 * Tool-gating ceiling. Defaults to PIPELINE_LIMITS.maxTools, overridable with
 * GUARDIAN_MAX_TOOLS so a deployment can tune the exposed tool surface without
 * a code change. Harness comparisons point the same way: the minimal harnesses
 * that win on coding benchmarks expose 4-8 tools, not the whole catalog.
 */
export function maxToolCount(): number {
	const raw = process.env.GUARDIAN_MAX_TOOLS;
	if (raw === undefined) return PIPELINE_LIMITS.maxTools;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : PIPELINE_LIMITS.maxTools;
}

export interface PipelineResult {
	/** Messages after every stage, ready to send (cache breakpoints stamped). */
	messages: ChatMessage[];
	/** Tools after gating. */
	tools: ToolDefinition[] | undefined;
	/** What ran, for analytics and cache keys. */
	optimization: OptimizationMetrics;
	/** True when the token-efficient-tools beta header should be attached. */
	useTokenEfficientTools: boolean;
	/** Token count of the optimized prompt before cache structuring. */
	promptTokens: number;
}

/** A fresh, all-false metrics record. */
export function emptyOptimizationMetrics(): OptimizationMetrics {
	return {
		foldingApplied: false,
		shardingApplied: false,
		toolFusionApplied: false,
		totalTokensSaved: 0,
		totalSavingsUsd: 0,
	};
}

/** Entity matcher used for retain-filter novelty scoring. */
const SIGNAL_ENTITY =
	/`[^`]+`|(?:[\w./-]+\.(?:ts|tsx|js|jsx|py|go|rs|md|json|yaml|yml|toml))|https?:\/\/[^\s,)]+|(?:GET|POST|PUT|DELETE|PATCH)\s+[\w/:-]+|(?:gpt-4(?:\.\d)?|gpt-5(?:\.\d)?|claude-(?:3\.\d|4\.\d)|gemini-(?:\d\.\d)|o[13]|llama|mistral|deepseek)|[\d.]+(?:%|ms|s|tok|tokens|usd|\$)/gi;

/**
 * Run every configured stage over a request.
 *
 * Pure and synchronous: no provider calls, no analytics, no cache reads. The
 * caller decides how to transport the result (one response or a stream) and
 * owns budget, routing and accounting.
 *
 * @throws when the privacy shield blocks the request.
 */
export interface PipelineExecutionPlan {
	/** Exact prefix to re-send unchanged (from conversation-cache). */
	prefix?: ChatMessage[];
	/** Messages still to optimize, or null/undefined to compile everything. */
	tail?: ChatMessage[] | null;
	/** Tool set reused unchanged for cache stability. */
	lockedTools?: ToolDefinition[] | undefined;
}

export function preparePipeline(
	request: GuardianRequest,
	execution: PipelineExecutionPlan = {},
): PipelineResult {
	const optimization = emptyOptimizationMetrics();
	// Trajectory shape, from the raw request: turn count explains most of the
	// cost variance in coding-agent traces (arXiv 2610.15093), so it belongs in
	// the metrics even though no stage acts on it yet.
	optimization.turnCount = request.messages.filter(
		(m) => m.role === "user" || m.role === "assistant",
	).length;
	optimization.toolCallCount = request.messages.filter(
		(m) => m.role === "tool",
	).length;
	const preservedPrefix = execution.prefix ?? [];
	let workingMessages =
		execution.tail === undefined || execution.tail === null
			? [...request.messages]
			: [...execution.tail];

	// Facts are harvested before any lossy stage runs. Tool results are excluded:
	// the pruner leaves a marker so they can be re-requested, and their bulk
	// would otherwise flood the digest.
	const factSources = workingMessages
		.filter((m) => m.role !== "tool")
		.map((m) => m.content);

	// ── 1. Privacy shield: scan, then redact PII in place ────────────────────
	for (let i = 0; i < workingMessages.length; i++) {
		const scan = scanPII(workingMessages[i].content);
		if (scan.blocked) {
			throw new Error(
				`Request blocked: prompt injection detected in message ${i}`,
			);
		}
		if (scan.piiDetected.length > 0) {
			// scanPII already built the redacted copy; reuse it instead of
			// running the whole redaction pass a second time.
			workingMessages[i] = {
				...workingMessages[i],
				content: scan.sanitized,
			};
		}
	}

	// ── 2. Retain pre-filter: drop low-signal turns before anything costly ───
	{
		const filtered: ChatMessage[] = [];
		let dropped = 0;
		let tokensSaved = 0;
		const seenEntities = new Set<string>();
		for (const msg of workingMessages) {
			// System messages carry instructions and tool results are evidence:
			// neither is dropped here. Tool output is reclaimed by the
			// deterministic pruner below, which keeps the newest results and
			// leaves a marker for the rest, so the model can still tell a tool
			// ran and re-request it. Dropping the turn outright would lose
			// that pointer.
			if (msg.role === "system" || msg.role === "tool") {
				filtered.push(msg);
				continue;
			}
			const verdict = decideRetain({
				content: msg.content,
				role: msg.role,
				seenEntities: [...seenEntities],
			});
			if (verdict.retain) {
				filtered.push(msg);
				for (const match of msg.content.match(SIGNAL_ENTITY) ?? []) {
					seenEntities.add(match.toLowerCase());
				}
			} else {
				dropped++;
				tokensSaved += estimateTokens(msg.content);
			}
		}
		if (dropped > 0) {
			workingMessages = filtered;
			optimization.retainFilterApplied = true;
			optimization.retainFilterDropped = dropped;
			optimization.retainFilterTokensSaved = tokensSaved;
			optimization.totalTokensSaved += tokensSaved;
		}
	}

	// ── 3. Tool fusion: collapse multi-turn MCP/tool output ──────────────────
	if (request.enableToolFusion) {
		const fused = fuseToolMessages(workingMessages);
		workingMessages = fused.messages;
		if (fused.tokensSaved > 0) {
			optimization.toolFusionApplied = true;
			optimization.toolFusionTokensSaved = fused.tokensSaved;
			optimization.totalTokensSaved += fused.tokensSaved;
		}
	}

	// ── 3b. Tool-output pruning: reclaim stale tool results ──────────────────
	// Deterministic and lossless by construction: the newest tool outputs stay
	// verbatim, older ones collapse to a marker the model can re-request. Runs
	// before the lossy folding/sharding stages so it can reclaim the most.
	if (request.enableToolPruning !== false) {
		const pruned = pruneToolOutputs(workingMessages);
		if (pruned.applied) {
			workingMessages = pruned.messages;
			optimization.toolPruningApplied = true;
			optimization.toolPruningCount = pruned.pruned;
			optimization.toolPruningTokensSaved = pruned.tokensSaved;
			optimization.totalTokensSaved += pruned.tokensSaved;
		}

	}

	// Identical results are re-sent every turn; collapse the repeats. Lossless,
	// so it is not gated behind the pruner's switch. Runs after pruning so the
	// newest copies are the ones that survive.
	{
		const deduped = dedupeToolOutputs(workingMessages);
		if (deduped.applied) {
			workingMessages = deduped.messages;
			optimization.toolDedupeApplied = true;
			optimization.toolDedupeCount = deduped.deduped;
			optimization.toolDedupeTokensSaved = deduped.tokensSaved;
			optimization.totalTokensSaved += deduped.tokensSaved;
		}
	}

	// ── 4. Tool gating: send only the schemas this query needs ───────────────
	// A warm conversation reuses the exact tool block from last turn: changing
	// it would invalidate the cached prefix just as surely as rewriting messages.
	let workingTools = execution.lockedTools ?? request.tools;
	if (execution.lockedTools === undefined) {
		const lastUser =
			workingMessages.filter((m) => m.role === "user").pop()?.content || "";
		const gated = gateTools(workingTools, lastUser, {
			maxTools: maxToolCount(),
		});
		if (gated.removed > 0) {
			workingTools = gated.tools;
			optimization.toolGatingApplied = true;
			optimization.toolGatingRemoved = gated.removed;
		}
	}

	// ── 4b. Tool-schema compaction: shrink what survives gating ──────────────
	// Descriptions are documentation, not contract: names, types, enums and
	// required lists are preserved. Reported separately from message savings
	// because these tokens live in the tool block, not the transcript.
	if (execution.lockedTools === undefined) {
		const compacted = compactToolSchemas(workingTools);
		if (compacted.applied) {
			workingTools = compacted.tools;
			optimization.toolSchemaCompactionApplied = true;
			optimization.toolSchemaTokensSaved = compacted.tokensSaved;
		}
	}

	// ── 5. Semantic folding: verbose prose to entity-dense headlinese ────────
	const originalPromptTokens = workingMessages.reduce(
		(sum, m) => sum + estimateTokens(m.content),
		0,
	);
	// Both folding and sharding anchor on the latest user turn.
	const userMessage =
		workingMessages.filter((m) => m.role === "user").pop()?.content || "";

	if (
		request.enableFolding &&
		originalPromptTokens > PIPELINE_LIMITS.foldingMinTokens
	) {
		const folded = foldMessages(workingMessages, {
			maxTokens: PIPELINE_LIMITS.foldingMaxTokens,
			preserveSystem: true,
		});
		workingMessages = folded.messages;
		optimization.foldingApplied = true;
		optimization.foldingCompressionRatio = folded.metadata.compressionRatio;
		optimization.foldingTimeMs = folded.foldingTimeMs;
		optimization.totalTokensSaved +=
			folded.metadata.originalTokens - folded.metadata.foldedTokens;
	}

	// ── 6. Memory-pack injection (AI Trio / MemOS) ───────────────────────────
	// Injected ahead of history so the sharder treats it as a top anchor.
	if (request.memoryPack && request.memoryPack.trim().length > 0) {
		const packContent = request.memoryPack.trim();
		workingMessages.unshift({
			role: "system",
			content: `## Memory Context (from MemOS)\n${packContent}`,
		});
		optimization.memoryPackInjected = true;
		optimization.memoryPackTokens = estimateTokens(packContent);
	}

	// ── 7. VCM sharding: gate on post-fold size, never re-expand ─────────────
	const postFoldTokens = workingMessages.reduce(
		(sum, m) => sum + estimateTokens(m.content),
		0,
	);
	if (
		request.enableSharding &&
		postFoldTokens > PIPELINE_LIMITS.shardingMinTokens
	) {
		const shardBudget = Math.min(
			PIPELINE_LIMITS.shardingMaxTokens,
			Math.floor(postFoldTokens * PIPELINE_LIMITS.shardingRetainRatio),
		);
		const sharded = shardMessages(workingMessages, userMessage, {
			maxTokens: shardBudget,
		});
		workingMessages = sharded.messages;
		optimization.shardingApplied = true;
		optimization.shardingCompressionRatio =
			sharded.shardingResult.compressionRatio;
		optimization.totalTokensSaved +=
			sharded.shardingResult.originalTokens -
			sharded.shardingResult.shardedTokens;
	}

	// ── 7b. Fact digest: put back what the lossy stages dropped ──────────────
	// The retain filter, folding and sharding all remove prose. Before the
	// request is sent, compare the surviving text against the original and
	// re-inject any concrete signal (path, version, metric, identifier, name)
	// that no longer appears. One bounded system message, not the full turns.
	{
		const lossy =
			optimization.retainFilterApplied ||
			optimization.foldingApplied ||
			optimization.shardingApplied ||
			optimization.toolPruningApplied;
		if (lossy) {
			const keptText = workingMessages.map((m) => m.content).join("\n");
			// Size the digest against what the pipeline actually reclaimed: a
			// quarter of the gross saving, bounded. Without this the digest can
			// cost more than a small conversation saved.
			const digestBudget = Math.max(
				16,
				Math.min(120, Math.floor(optimization.totalTokensSaved / 4)),
			);
			const digest = buildFactDigest(factSources, keptText, {
				maxTokens: digestBudget,
			});
			if (digest.text.length > 0) {
				const message: ChatMessage = {
					role: "system",
					content: `${FACT_DIGEST_HEADING}\n${digest.text}`,
				};
				const lastSystem = workingMessages.findLastIndex(
					(m) => m.role === "system",
				);
				if (lastSystem >= 0) workingMessages.splice(lastSystem + 1, 0, message);
				else workingMessages.unshift(message);

				optimization.factDigestApplied = true;
				optimization.factDigestTerms = digest.terms.length;
				optimization.factDigestTokens = digest.tokens;
				// The digest costs tokens; report net savings rather than gross.
				optimization.totalTokensSaved = Math.max(
					0,
					optimization.totalTokensSaved - digest.tokens,
				);
			}
		}
	}

	// ── 8. Prompt caching: stable prefix + cache_control breakpoints ─────────
	let messages = workingMessages;
	if (preservedPrefix.length === 0) {
		const structured = structureForCaching(workingMessages, {
			enableCaching: request.enablePromptCaching,
		});
		if (structured.cachingStructured) {
			messages = structured.messages;
			optimization.promptCachingApplied = true;
			optimization.promptCachingPrefixTokens = structured.prefixTokens;
		}
	} else {
		// Reordering the prefix would invalidate the provider cache that the whole
		// point of this branch is to keep. Re-send it byte-for-byte instead.
		optimization.cacheReusedTokens = preservedPrefix.reduce(
			(sum, m) => sum + estimateTokens(m.content),
			0,
		);
	}
	const useTokenEfficientTools =
		!!request.enablePromptCaching && shouldUseTokenEfficientTools(workingTools);
	if (useTokenEfficientTools) {
		optimization.tokenEfficientToolsUsed = true;
	}

	const promptTokens = workingMessages.reduce(
		(sum, m) => sum + estimateTokens(m.content),
		0,
	);

	return {
		messages: [...preservedPrefix, ...messages],
		tools: workingTools,
		optimization,
		useTokenEfficientTools,
		promptTokens,
	};
}
