// Isolated subtask execution — subagent-style context separation for clients.
//
// Claude Code's subagent docs describe the pattern: a side task "would flood your
// main conversation with search results, logs, or file contents you won't
// reference again — the subagent does that work in its own context and returns
// only the summary." OpenCode models the same thing as an agent with its own
// system prompt, model and permissions.
//
// A gateway cannot spawn processes, but it can enforce the boundary: build a
// fresh, bounded context from a task + a short brief (never the parent
// transcript), run it on a chosen model, and clamp the reply to a report-sized
// budget. The parent keeps its context; only the report comes back.

import { complete } from "../providers/openrouter-adapter.ts";
import type { ChatMessage, CompletionRequest } from "./types.ts";
import { estimateTokens } from "./token-counter.ts";

export const SUBAGENT_BRIEF = [
	"You are a focused subagent. Work only from the task and brief below.",
	"You do not share the caller's conversation history.",
	"Reply with a compact report: findings first, then evidence (paths, lines, numbers).",
	"Do not restate the task. Do not include raw file contents or logs.",
].join(" ");

export interface IsolatedTaskRequest {
	/** The side task, as a self-contained instruction. */
	task: string;
	/** Optional role/behaviour for this subtask. */
	system?: string;
	/** Compact brief: only what the subtask needs (not the parent transcript). */
	context?: string;
	/** Model to run the subtask on. Defaults to the caller's choice at the API layer. */
	model?: string;
	/** Maximum tokens in the returned report. Default 400. */
	maxReportTokens?: number;
	/** Maximum tokens for the whole isolated input. Default 2000. */
	maxInputTokens?: number;
	/** Parent context size, if the caller knows it, for the isolation metric. */
	parentTokens?: number;
}

export interface IsolatedTaskMetrics {
	/** Tokens in the isolated input actually sent. */
	inputTokens: number;
	/** Tokens the parent would have carried without isolation (caller-reported). */
	parentTokens?: number;
	/** parentTokens - inputTokens, when known. */
	tokensAvoided?: number;
	/** True when the brief had to be truncated to fit the input budget. */
	briefTruncated: boolean;
}

export interface IsolatedTaskResult {
	report: string;
	metrics: IsolatedTaskMetrics;
}

/** Clamp text to roughly `maxTokens`, cutting at a word boundary. */
export function clampToTokens(text: string, maxTokens: number): string {
	if (estimateTokens(text) <= maxTokens) return text;
	// estimateTokens floors at chars/4, so a char budget is a safe upper bound.
	const target = Math.max(0, maxTokens * 4 - 1);
	const slice = text.slice(0, target);
	const lastSpace = slice.lastIndexOf(" ");
	const cut = lastSpace > target * 0.6 ? slice.slice(0, lastSpace) : slice;
	return `${cut.trimEnd()}…`;
}

/**
 * Build the isolated message list. Pure, so the boundary is testable without a
 * provider: the parent transcript is never an input to this function.
 */
export function buildIsolatedMessages(input: IsolatedTaskRequest): {
	messages: ChatMessage[];
	briefTruncated: boolean;
} {
	const maxInputTokens = input.maxInputTokens ?? 2000;
	const system = [SUBAGENT_BRIEF, input.system?.trim()]
		.filter((part) => part && part.length > 0)
		.join("\n\n");

	const taskHeader = "## Task";
	const briefHeader = "## Brief";
	let task = input.task.trim();
	let context = input.context?.trim() ?? "";
	let briefTruncated = false;

	const overhead = estimateTokens(system) + estimateTokens(taskHeader) + estimateTokens(briefHeader);
	const budget = Math.max(64, maxInputTokens - overhead - estimateTokens(task) - 8);
	if (context.length > 0 && estimateTokens(context) > budget) {
		context = clampToTokens(context, budget);
		briefTruncated = true;
	}

	// The task itself must fit too; it is the instruction, so clamp last.
	const taskBudget = Math.max(32, maxInputTokens - overhead - estimateTokens(context) - 8);
	if (estimateTokens(task) > taskBudget) {
		task = clampToTokens(task, taskBudget);
		briefTruncated = true;
	}

	const user = context.length > 0
		? `${taskHeader}\n${task}\n\n${briefHeader}\n${context}`
		: `${taskHeader}\n${task}`;

	return {
		messages: [
			{ role: "system", content: system },
			{ role: "user", content: user },
		],
		briefTruncated,
	};
}

/**
 * Run the subtask in isolation and return only the bounded report.
 *
 * @throws when the provider call fails; the caller's context is untouched either way.
 */
export async function runIsolatedTask(
	input: IsolatedTaskRequest,
	execute: (request: CompletionRequest) => Promise<{ content: string; usage: { promptTokens: number; completionTokens: number; totalTokens: number } }> = complete,
): Promise<IsolatedTaskResult> {
	const { messages, briefTruncated } = buildIsolatedMessages(input);
	const maxReportTokens = input.maxReportTokens ?? 400;

	const response = await execute({
		model: input.model ?? "anthropic/claude-sonnet-4-5",
		messages,
		maxTokens: maxReportTokens,
		stream: false,
		reasoning: { effort: "low" },
	});

	const report = clampToTokens(response.content.trim(), maxReportTokens);
	const inputTokens = messages.reduce(
		(sum, message) => sum + estimateTokens(message.content),
		0,
	);
	return {
		report,
		metrics: {
			inputTokens,
			parentTokens: input.parentTokens,
			tokensAvoided:
				input.parentTokens !== undefined
					? Math.max(0, input.parentTokens - inputTokens)
					: undefined,
			briefTruncated,
		},
	};
}
