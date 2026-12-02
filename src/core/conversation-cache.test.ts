import { beforeEach, describe, expect, it } from "bun:test";
import {
	conversationCacheSize,
	conversationKey,
	planConversation,
	recordConversation,
	resetConversationCache,
} from "./conversation-cache.ts";
import type { ChatMessage, GuardianRequest } from "./types.ts";

const system: ChatMessage = { role: "system", content: "You are a terse engineer." };
const firstUser: ChatMessage = { role: "user", content: "Set up the deploy pipeline." };

function req(messages: ChatMessage[], conversationId?: string): GuardianRequest {
	return { model: "anthropic/claude-sonnet-4-5", messages, conversationId };
}

/** Simulate one completed turn: plan, compile (identity here), record. */
function turn(request: GuardianRequest, compiled?: ChatMessage[]) {
	const plan = planConversation(request);
	recordConversation(
		plan.key,
		request.messages,
		compiled ?? request.messages,
		undefined,
	);
	return plan;
}

describe("conversation cache", () => {
	beforeEach(() => resetConversationCache());

	it("starts cold", () => {
		const plan = planConversation(req([system, firstUser]));
		expect(plan.reason).toBe("cold");
		expect(plan.prefix).toEqual([]);
		expect(plan.tail).toBeNull();
	});

	it("reuses the compiled prefix on an append", () => {
		const first = req([system, firstUser]);
		turn(first);

		const assistant: ChatMessage = { role: "assistant", content: "Done." };
		const next: ChatMessage = { role: "user", content: "Now add tool gating." };
		const plan = planConversation(req([system, firstUser, assistant, next]));

		expect(plan.reason).toBe("append");
		expect(plan.prefix).toEqual([system, firstUser]);
		expect(plan.tail).toEqual([assistant, next]);
	});

	it("re-sends exactly what was compiled last time", () => {
		const first = req([system, firstUser]);
		const compiled: ChatMessage[] = [
			system,
			{ role: "system", content: "## Retained facts\npnpm/turbo" },
			firstUser,
		];
		turn(first, compiled);

		const plan = planConversation(
			req([system, firstUser, { role: "user", content: "Next?" }]),
		);
		expect(plan.prefix).toEqual(compiled);
	});

	it("goes cold when the prefix changed under a stable id", () => {
		turn(req([system, firstUser], "conv-x"));
		const edited: ChatMessage = { role: "user", content: "Actually, set up CI." };
		const plan = planConversation(req([system, edited], "conv-x"));
		expect(plan.reason).toBe("changed");
		expect(plan.prefix).toEqual([]);
	});

	it("goes cold when history shrinks", () => {
		turn(req([system, firstUser, { role: "assistant", content: "ok" }]));
		const plan = planConversation(req([system, firstUser]));
		expect(plan.reason).toBe("changed");
	});

	it("keys by explicit conversationId", () => {
		const a = conversationKey(req([system, firstUser], "conv-a"));
		const b = conversationKey(req([system, firstUser], "conv-b"));
		expect(a).not.toBe(b);
		expect(a).toBe("id:conv-a");
	});

	it("does not leak between conversations", () => {
		turn(req([system, firstUser], "conv-a"));
		const plan = planConversation(req([system, firstUser, { role: "user", content: "hi" }], "conv-b"));
		expect(plan.reason).toBe("cold");
	});

	it("forces compaction when the prefix outgrows the budget", () => {
		const before = process.env.GUARDIAN_CACHE_MAX_PREFIX;
		try {
			process.env.GUARDIAN_CACHE_MAX_PREFIX = "5";
			turn(req([system, firstUser]));
			const plan = planConversation(req([system, firstUser, { role: "user", content: "next" }]));
			expect(plan.reason).toBe("overflow");
			expect(plan.prefix).toEqual([]);
		} finally {
			if (before === undefined) delete process.env.GUARDIAN_CACHE_MAX_PREFIX;
			else process.env.GUARDIAN_CACHE_MAX_PREFIX = before;
		}
	});

	it("bounds the cache", () => {
		for (let i = 0; i < 250; i++) {
			turn(req([system, { role: "user", content: `conversation ${i}` }]));
		}
		expect(conversationCacheSize()).toBeLessThanOrEqual(200);
	});
});
