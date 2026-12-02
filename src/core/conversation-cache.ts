// Conversation cache — stop rewriting a prefix that is already cached.
//
// Measured reality (arXiv 2610.04433): 96-99% of agent input tokens are prompt
// cache hits, and the hit price is 0.033x-0.287x the miss price. Every rewrite
// of the prefix throws that away and forces a full-price re-read. Folding,
// sharding and pruning all rewrite history, so on a continuing conversation they
// can cost more than they save.
//
// The only rewrite that pays is the one the provider has never seen. So:
//   - first turn of a conversation: compile normally (cold)
//   - later turn, same prefix: reuse the exact messages we sent last time and
//     compile only the appended tail
//   - prefix changed (edited history, new system prompt): cold again
//
// State is in-process and bounded. A gateway restart simply starts cold.

import { estimateTokens } from "./token-counter.ts";
import type { ChatMessage, GuardianRequest, ToolDefinition } from "./types.ts";

export interface ConversationEntry {
	/** Number of raw client messages covered by `compiled`. */
	rawCount: number;
	/** Hash of those raw messages, used to detect an append. */
	rawHash: string;
	/** Exactly what was sent to the provider last time. */
	compiled: ChatMessage[];
	/** Tool set sent last time, reused so the tool block stays cacheable. */
	tools: ToolDefinition[] | undefined;
	/** Last touch, for LRU eviction. */
	at: number;
}

export interface ConversationPlan {
	key: string;
	/** Exact prefix to re-send unchanged, or [] when compiling cold. */
	prefix: ChatMessage[];
	/** Messages to compile, or null to compile the whole request. */
	tail: ChatMessage[] | null;
	/** Tool set to reuse unchanged, or undefined to gate/compact again. */
	lockedTools: ToolDefinition[] | undefined;
	/** Why this plan was chosen, for metrics and /doctor. */
	reason: "cold" | "append" | "changed" | "overflow";
}

const MAX_CONVERSATIONS = 200;
const entries = new Map<string, ConversationEntry>();

function hashMessages(messages: readonly ChatMessage[]): string {
	return Bun.hash(
		JSON.stringify(messages.map((m) => [m.role, m.name ?? "", m.content])),
	).toString(16);
}

/** Conversation identity: explicit id, else the first system + first user turn. */
export function conversationKey(request: GuardianRequest): string {
	if (request.conversationId) return `id:${request.conversationId}`;
	const system = request.messages.find((m) => m.role === "system")?.content ?? "";
	const firstUser = request.messages.find((m) => m.role === "user")?.content ?? "";
	return `prefix:${Bun.hash(`${system}\u0000${firstUser}`).toString(16)}`;
}

/**
 * Decide what may be rewritten for this request.
 *
 * Appends are detected by hashing the raw client messages we saw last time and
 * checking the new request starts with them. Anything else is treated as cold:
 * a changed prefix cannot be served from cache anyway.
 */
export function planConversation(request: GuardianRequest): ConversationPlan {
	const key = conversationKey(request);
	const previous = entries.get(key);
	if (!previous) {
		return { key, prefix: [], tail: null, lockedTools: undefined, reason: "cold" };
	}
	const raw = request.messages;
	if (raw.length < previous.rawCount) {
		entries.delete(key);
		return { key, prefix: [], tail: null, lockedTools: undefined, reason: "changed" };
	}
	const candidate = raw.slice(0, previous.rawCount);
	if (hashMessages(candidate) !== previous.rawHash) {
		entries.delete(key);
		return { key, prefix: [], tail: null, lockedTools: undefined, reason: "changed" };
	}
	// A prefix that has grown past the budget must be compacted even though that
	// costs one cache miss: the alternative is overflowing the model's context.
	const prefixTokens = previous.compiled.reduce(
		(sum, message) => sum + estimateTokens(message.content),
		0,
	);
	// How much cached prefix is worth carrying depends on what a cache hit costs
	// relative to a miss: DeepSeek 0.033x, Anthropic ~0.1x, Zhipu 0.287x. Keep
	// the prefix only while its cached cost stays under the cost of recompiling
	// (the sharding ceiling); past that, one compaction pays for itself.
	const hitRatio = clampRatio(process.env.GUARDIAN_CACHE_HIT_RATIO, 0.1);
	const breakEvenTokens = Math.floor(3000 / hitRatio);
	const configured = Number.parseInt(
		process.env.GUARDIAN_CACHE_MAX_PREFIX ?? "",
		10,
	);
	const maxPrefixTokens = Number.isFinite(configured)
		? Math.min(configured, breakEvenTokens)
		: breakEvenTokens;
	if (prefixTokens > maxPrefixTokens) {
		entries.delete(key);
		return {
			key,
			prefix: [],
			tail: null,
			lockedTools: undefined,
			reason: "overflow",
		};
	}

	entries.delete(key); // reinsert for LRU ordering
	entries.set(key, { ...previous, at: Date.now() });
	return {
		key,
		prefix: previous.compiled,
		tail: raw.slice(previous.rawCount),
		lockedTools: previous.tools,
		reason: "append",
	};
}

/** Record what was actually sent, so the next turn can reuse it verbatim. */
export function recordConversation(
	key: string,
	raw: readonly ChatMessage[],
	compiled: readonly ChatMessage[],
	tools: ToolDefinition[] | undefined,
): void {
	entries.delete(key);
	entries.set(key, {
		rawCount: raw.length,
		rawHash: hashMessages(raw),
		compiled: [...compiled],
		tools,
		at: Date.now(),
	});
	while (entries.size > MAX_CONVERSATIONS) {
		const oldest = entries.keys().next().value;
		if (oldest === undefined) break;
		entries.delete(oldest);
	}
}

function clampRatio(raw: string | undefined, fallback: number): number {
	const value = Number.parseFloat(raw ?? "");
	if (!Number.isFinite(value)) return fallback;
	return Math.min(1, Math.max(0.01, value));
}

/** Test hook. */
export function resetConversationCache(): void {
	entries.clear();
}

/** Test hook. */
export function conversationCacheSize(): number {
	return entries.size;
}
