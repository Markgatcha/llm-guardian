/**
 * Cache-aware rewriting benchmark (model-free).
 *
 * Simulates a growing conversation through the real pipeline twice:
 *   cold  - compile the whole transcript from scratch on every turn
 *   warm  - reuse the compiled prefix, compile only the appended tail
 *
 * The metric is rewritten (cache-invalidating) tokens: everything a provider
 * would have to re-read at miss price. Cache hits (96-99% of input tokens in
 * real traces) are exactly the tokens we do not rewrite.
 *
 * Run: `bun run scripts/bench-cache-aware.ts`
 */
import {
	planConversation,
	recordConversation,
	resetConversationCache,
} from "../src/core/conversation-cache.ts";
import { estimateTokens } from "../src/core/folding-engine.ts";
import { preparePipeline } from "../src/core/pipeline.ts";
import type { ChatMessage } from "../src/core/types.ts";

const TURNS = 12;

function conversation(name: string, seed: string): ChatMessage[] {
	const messages: ChatMessage[] = [
		{ role: "system", content: "You are a senior platform engineer assisting with a deployment pipeline." },
		{ role: "user", content: `${seed} Start by reading the config modules and the deploy workflow.` },
	];
	const fileDump = (n: number) =>
		`// src/config/module-${n}.ts\n` +
		Array.from({ length: 80 }, (_, i) => `  key${i}: "value-${n}-${i}", // from process.env.CONFIG_${n}_${i}\n`).join("");
	for (let turn = 0; turn < TURNS; turn++) {
		messages.push({
			role: "tool",
			name: "read_file",
			content: fileDump(turn),
		});
		messages.push({
			role: "assistant",
			content: `Read module-${turn}.ts (${120} keys). The loader duplicates env lookups; consolidation should move them behind a typed schema.`,
		});
		messages.push({
			role: "user",
			content: `Continue with module-${turn + 1} and keep the timeout at 120000 ms.`,
		});
	}
	return messages;
}

const withTools = (messages: ChatMessage[]) => ({
	model: "anthropic/claude-sonnet-4-5",
	messages,
	enableFolding: true,
	enableSharding: true,
	enablePromptCaching: true,
	tools: Array.from({ length: 24 }, (_, i) => ({
		type: "function" as const,
		function: {
			name: `tool_${i}`,
			description: `Performs repository operation ${i}. This description is intentionally verbose so compaction has work to do. `.repeat(4),
			parameters: { type: "object", properties: { path: { type: "string" } } },
		},
	})),
});

const conversations = [
	{ name: "deploy-pipeline", messages: conversation("deploy", "The deploy runs every Friday.") },
	{ name: "monorepo-stack", messages: conversation("monorepo", "We have a 40-server pnpm/turbo monorepo.") },
];

console.log("Running cache-aware benchmark...\n");

const rows = conversations.map(({ name, messages }) => {
	// Cold: every turn rewrites the entire transcript.
	resetConversationCache();
	let coldRewritten = 0;
	let coldTotal = 0;
	for (let end = 3; end <= messages.length; end += 3) {
		const slice = messages.slice(0, end);
		const plan = preparePipeline(withTools(slice));
		const tokens = plan.messages.reduce((s, m) => s + estimateTokens(m.content), 0);
		coldTotal += tokens;
		coldRewritten += tokens;
	}

	// Warm: reuse the compiled prefix, rewrite only the appended tail.
	resetConversationCache();
	let warmRewritten = 0;
	let warmTotal = 0;
	let warmReused = 0;
	let first = true;
	for (let end = 3; end <= messages.length; end += 3) {
		const slice = messages.slice(0, end);
		const cachePlan = planConversation(withTools(slice));
		const plan = preparePipeline(withTools(slice), cachePlan);
		const tokens = plan.messages.reduce((s, m) => s + estimateTokens(m.content), 0);
		warmTotal += tokens;
		warmReused += plan.optimization.cacheReusedTokens ?? 0;
		// Cold turn rewrites everything; a warm turn rewrites only its tail.
		const rewritten = first
			? tokens
			: (plan.optimization.cacheReusedTokens ?? 0);
		warmRewritten += first ? tokens : tokens - (plan.optimization.cacheReusedTokens ?? 0);
		void rewritten;
		recordConversation(cachePlan.key, slice, plan.messages, plan.tools);
		first = false;
	}

	// Money metric: misses at full price, cached tokens at the hit price.
	const hitRatio = Number.parseFloat(process.env.GUARDIAN_CACHE_HIT_RATIO ?? "0.1");
	const coldCost = coldRewritten;
	const warmCost = warmRewritten + warmReused * hitRatio;
	const reduction = coldCost > 0 ? 1 - warmCost / coldCost : 0;
	console.log(
		`${name.padEnd(16)} rewritten ${coldRewritten} -> ${warmRewritten} tok | cached ${warmReused} tok | cost ${Math.round(coldCost)} -> ${Math.round(warmCost)} (-${Math.round(reduction * 100)}%)`,
	);
	return { name, coldRewritten, warmRewritten, warmReused, reduction };
});

const totalCold = rows.reduce((s, r) => s + r.coldRewritten, 0);
const totalWarm = rows.reduce((s, r) => s + r.warmRewritten, 0);
const hit = Number.parseFloat(process.env.GUARDIAN_CACHE_HIT_RATIO ?? "0.1");
const totalReused = rows.reduce((s, r) => s + r.warmReused, 0);
const costBefore = totalCold;
const costAfter = totalWarm + totalReused * hit;
console.log(
	`\nSUMMARY (hit price ${hit}x): rewritten ${totalCold} -> ${totalWarm} tok | cost ${Math.round(costBefore)} -> ${Math.round(costAfter)} (-${Math.round((1 - costAfter / costBefore) * 100)}%)`,
);
