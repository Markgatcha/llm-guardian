import { describe, expect, it } from "bun:test";
import {
	dedupeToolOutputs,
	pruneToolOutputs,
	TOOL_PRUNE_MARKER,
} from "./tool-output-pruner.ts";
import type { ChatMessage } from "./types.ts";

/** ~`tokens` estimated tokens of opaque text. */
const big = (tokens: number): string => "x".repeat(tokens * 4);

function toolMessages(count: number, tokens = 500): ChatMessage[] {
	return Array.from({ length: count }, (_, i) => ({
		role: "tool" as const,
		name: `tool-${i}`,
		toolCallId: `call-${i}`,
		content: big(tokens),
	}));
}

describe("tool-output-pruner", () => {
	it("is a no-op when there are no tool outputs", () => {
		const messages: ChatMessage[] = [
			{ role: "user", content: "hello" },
			{ role: "assistant", content: "hi" },
		];
		const result = pruneToolOutputs(messages);
		expect(result.applied).toBe(false);
		expect(result.pruned).toBe(0);
		expect(result.messages).toEqual(messages);
	});

	it("protects the newest tool outputs and clears older ones", () => {
		const messages = toolMessages(10);
		const result = pruneToolOutputs(messages, { protectTokens: 1000 });
		expect(result.applied).toBe(true);
		expect(result.pruned).toBe(8);
		expect(result.tokensSaved).toBeGreaterThan(3000);
		// The newest two stay verbatim; the older eight carry the marker.
		expect(result.messages[9].content).toBe(big(500));
		expect(result.messages[8].content).toBe(big(500));
		expect(result.messages[7].content).toBe(TOOL_PRUNE_MARKER);
		expect(result.messages[0].content).toBe(TOOL_PRUNE_MARKER);
	});

	it("preserves tool-call identity on cleared messages", () => {
		const result = pruneToolOutputs(toolMessages(6), { protectTokens: 500 });
		const cleared = result.messages[0];
		expect(cleared.toolCallId).toBe("call-0");
		expect(cleared.name).toBe("tool-0");
		expect(cleared.role).toBe("tool");
	});

	it("never clears protected tool names", () => {
		const messages = toolMessages(8);
		messages[0] = { ...messages[0], name: "skill" };
		const result = pruneToolOutputs(messages, { protectTokens: 500 });
		expect(result.messages[0].content).toBe(big(500));
		expect(result.applied).toBe(true);
	});

	it("does not apply below the minimum reclaim", () => {
		const result = pruneToolOutputs(toolMessages(4), {
			protectTokens: 100,
			minReclaim: 100_000,
		});
		expect(result.applied).toBe(false);
		expect(result.pruned).toBe(0);
	});

	it("is idempotent — a second pass reclaims nothing more", () => {
		const once = pruneToolOutputs(toolMessages(10), { protectTokens: 1000 });
		const twice = pruneToolOutputs(once.messages, { protectTokens: 1000 });
		expect(twice.applied).toBe(false);
		expect(twice.tokensSaved).toBe(0);
	});
});


describe("dedupeToolOutputs", () => {
	const body = `file body ${"const value = readConfig(); ".repeat(80)}`;
	const messages = [
		{ role: "user" as const, content: "read the config twice" },
		{ role: "tool" as const, name: "read_file", content: body },
		{ role: "assistant" as const, content: "read it again" },
		{ role: "tool" as const, name: "read_file", content: body },
	];

	it("collapses an identical result to a reference", () => {
		const result = dedupeToolOutputs(messages);
		expect(result.applied).toBe(true);
		expect(result.deduped).toBe(1);
		expect(result.tokensSaved).toBeGreaterThan(0);
		expect(result.messages[1].content).toBe(body);
		expect(result.messages[3].content).toContain("Duplicate of tool result");
	});

	it("leaves small results alone", () => {
		const small = [
			{ role: "tool" as const, name: "t", content: "ok" },
			{ role: "tool" as const, name: "t", content: "ok" },
		];
		const result = dedupeToolOutputs(small);
		expect(result.applied).toBe(false);
		expect(result.messages[1].content).toBe("ok");
	});

	it("does not merge results from different tools", () => {
		const cross = [
			{ role: "tool" as const, name: "read_file", content: body },
			{ role: "tool" as const, name: "grep", content: body },
		];
		expect(dedupeToolOutputs(cross).deduped).toBe(0);
	});

	it("is idempotent", () => {
		const once = dedupeToolOutputs(messages);
		expect(dedupeToolOutputs(once.messages).applied).toBe(false);
	});
});
