import { describe, expect, it } from "bun:test";
import {
	buildIsolatedMessages,
	clampToTokens,
	runIsolatedTask,
	SUBAGENT_BRIEF,
} from "./subagent-isolation.ts";
import { estimateTokens } from "./token-counter.ts";

describe("buildIsolatedMessages", () => {
	it("builds a two-message context with no parent transcript", () => {
		const { messages } = buildIsolatedMessages({
			task: "Find where the timeout is configured.",
			context: "Repo uses src/config/server.ts.",
		});
		expect(messages).toHaveLength(2);
		expect(messages[0].role).toBe("system");
		expect(messages[0].content).toContain("focused subagent");
		expect(messages[1].content).toContain("## Task");
		expect(messages[1].content).toContain("## Brief");
		expect(messages[1].content).toContain("src/config/server.ts");
	});

	it("includes the caller's role prompt", () => {
		const { messages } = buildIsolatedMessages({
			task: "Review the diff.",
			system: "You are a read-only reviewer.",
		});
		expect(messages[0].content).toContain("read-only reviewer");
		expect(messages[0].content).toContain(SUBAGENT_BRIEF.slice(0, 20));
	});

	it("truncates an oversized brief instead of dropping the task", () => {
		const context = "log line with details ".repeat(4000);
		const { messages, briefTruncated } = buildIsolatedMessages({
			task: "Summarise the failure.",
			context,
			maxInputTokens: 300,
		});
		expect(briefTruncated).toBe(true);
		expect(messages[1].content).toContain("Summarise the failure.");
		expect(estimateTokens(messages[1].content)).toBeLessThan(300);
	});
});

describe("clampToTokens", () => {
	it("leaves short text alone", () => {
		expect(clampToTokens("short report", 50)).toBe("short report");
	});

	it("cuts at a word boundary and marks the cut", () => {
		const out = clampToTokens("alpha beta gamma delta epsilon ".repeat(50), 20);
		expect(out.length).toBeLessThan(100);
		expect(out.endsWith("…")).toBe(true);
	});
});

describe("runIsolatedTask", () => {
	it("returns only the bounded report and records isolation metrics", async () => {
		const captured: { messages?: unknown[]; maxTokens?: number } = {};
		const result = await runIsolatedTask(
			{
				task: "find the timeout",
				context: "src/config/server.ts",
				parentTokens: 50_000,
				maxReportTokens: 40,
			},
			async (request) => {
				captured.messages = request.messages;
				captured.maxTokens = request.maxTokens;
				return {
					content: "server.ts:42 sets timeoutMs = 120000. ".repeat(40),
					usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
				};
			},
		);
		expect(captured.maxTokens).toBe(40);
		expect(captured.messages).toHaveLength(2);
		expect(result.report.length).toBeLessThan(200);
		expect(result.metrics.inputTokens).toBeGreaterThan(0);
		expect(result.metrics.tokensAvoided).toBeGreaterThan(49_000);
		expect(result.metrics.briefTruncated).toBe(false);
	});

	it("omits tokensAvoided when the parent size is unknown", async () => {
		const result = await runIsolatedTask({ task: "do it" }, async () => ({
			content: "done",
			usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
		}));
		expect(result.metrics.tokensAvoided).toBeUndefined();
		expect(result.report).toBe("done");
	});
});
