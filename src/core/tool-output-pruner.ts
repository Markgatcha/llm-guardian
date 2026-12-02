// Tool Output Pruner — deterministic context reclamation.
//
// Inspired by OpenCode's `SessionCompaction.prune` (V1 hard-coded 40k protected
// tokens, V2 `compaction.keep.tokens`): old tool results dominate agent
// transcripts long after they are useful. This stage needs no LLM, no network
// and no summarizer — it walks the message list backwards, protects the newest
// tool outputs, and clears the rest to a short marker. The original content is
// still recoverable by re-running the tool, which is why this is safe to run
// before the lossy folding/sharding stages.
//
// It is deliberately a no-op unless the reclaim is material, so short sessions
// keep their tool results byte-for-byte.

import { estimateTokens } from "./token-counter.ts";
import type { ChatMessage } from "./types.ts";

/** Marker left in place of a cleared tool result. */
export const TOOL_PRUNE_MARKER = "[Old tool result content cleared]";

export interface PruneOptions {
	/** Newest tool outputs totalling this many tokens stay verbatim. Default 15,000. */
	protectTokens?: number;
	/** Minimum reclaimed tokens before the rewrite is applied. Default 2,000. */
	minReclaim?: number;
	/** Replacement text for cleared outputs. */
	marker?: string;
	/** Tool names whose outputs must never be cleared. Defaults to `skill`. */
	protectedTools?: readonly string[];
}

export interface PruneResult {
	messages: ChatMessage[];
	pruned: number;
	tokensSaved: number;
	applied: boolean;
}

export function pruneToolOutputs(
	messages: readonly ChatMessage[],
	options: PruneOptions = {},
): PruneResult {
	const { protectTokens = 15_000, minReclaim = 2_000, marker = TOOL_PRUNE_MARKER } = options;
	const protectedTools = new Set(options.protectedTools ?? ["skill"]);
	const markerTokens = estimateTokens(marker);

	let protectedSoFar = 0;
	let reclaimable = 0;
	const toPrune: number[] = [];

	// Walk backwards: the newest tool outputs are protected, older ones are
	// reclaimed once the protected budget is covered.
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role !== "tool") continue;
		if (protectedTools.has(message.name ?? "")) continue;
		const tokens = estimateTokens(message.content);
		if (tokens === 0 || message.content === marker) continue;
		protectedSoFar += tokens;
		if (protectedSoFar <= protectTokens) continue;
		toPrune.push(i);
		reclaimable += Math.max(0, tokens - markerTokens);
	}

	const tokensSaved = reclaimable;
	if (tokensSaved < minReclaim) {
		return { messages: [...messages], pruned: 0, tokensSaved: 0, applied: false };
	}

	const result = [...messages];
	for (const index of toPrune) {
		const message = result[index];
		result[index] = { ...message, content: marker };
	}
	return {
		messages: result,
		pruned: toPrune.length,
		tokensSaved,
		applied: true,
	};
}

export default { pruneToolOutputs, TOOL_PRUNE_MARKER };


export interface DedupeOptions {
	/** Only dedupe results at least this many tokens. Default 64. */
	minTokens?: number;
}

export interface DedupeResult {
	messages: ChatMessage[];
	deduped: number;
	tokensSaved: number;
	applied: boolean;
}

/**
 * Replace repeated tool output with a reference to the first occurrence.
 *
 * Agents re-read the same file or re-run the same query surprisingly often, and
 * every copy is re-sent on every subsequent turn (the transcript is the
 * per-step cost). Identical content carries no new information, so the later
 * copy collapses to a pointer. Small results are left alone: the marker costs
 * about as much as the content.
 */
export function dedupeToolOutputs(
	messages: readonly ChatMessage[],
	options: DedupeOptions = {},
): DedupeResult {
	const minTokens = options.minTokens ?? 64;
	const firstSeen = new Map<string, number>();
	const result = [...messages];
	let deduped = 0;
	let tokensSaved = 0;

	for (let i = 0; i < result.length; i++) {
		const message = result[i];
		if (message.role !== "tool") continue;
		const tokens = estimateTokens(message.content);
		if (tokens < minTokens) continue;
		const key = `${message.name ?? ""}\u0000${message.content}`;
		const earlier = firstSeen.get(key);
		if (earlier === undefined) {
			firstSeen.set(key, i);
			continue;
		}
		const marker = `[Duplicate of tool result #${earlier + 1} — identical content]`;
		tokensSaved += Math.max(0, tokens - estimateTokens(marker));
		result[i] = { ...message, content: marker };
		deduped++;
	}

	return {
		messages: result,
		deduped,
		tokensSaved,
		applied: deduped > 0,
	};
}
