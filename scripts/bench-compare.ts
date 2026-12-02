/**
 * Harness comparison benchmark (model-free, modeled baselines).
 *
 * We cannot execute Claude Code, OpenCode or Pi from here, so this does not run
 * them. It takes their *measured first-turn preamble shapes* from published
 * numbers and puts the same shapes through Guardian:
 *
 *   Claude Code  27,344-char system prompt, 27 tools / 99,778 chars  (~32,800 tok)
 *   OpenCode      9,324-char system prompt, 10 tools / 20,856 chars  (~6,900 tok)
 *   Pi            "<1.2k tokens out of the box" (author's claim, unverified)
 *
 * Sources: Systima, "Claude Code vs OpenCode token overhead" (2026-07-12);
 * @pidotdev (2026-07-12); Harness Leaderboard cost/trial (read 2026-12-02).
 *
 * The question it answers: if a client already sends the expensive harness's
 * preamble, what does Guardian make it cost? The baselines are input payload,
 * not a harness run; the caveats print with the table.
 *
 * Run: `bun run scripts/bench-compare.ts`
 */
import { writeFileSync } from "node:fs";
import { preparePipeline } from "../src/core/pipeline.ts";
import { estimateTokens } from "../src/core/token-counter.ts";
import type { ChatMessage, ToolDefinition } from "../src/core/types.ts";

interface Shape {
	harness: string;
	systemChars: number;
	toolCount: number;
	/** Published first-turn payload for the unmodified harness. */
	baselineTokens: number;
	/** Cost per trial from the Harness Leaderboard (USD). */
	costPerTrial: number;
	/** True when the baseline is a vendor claim with no artifact. */
	claim?: boolean;
}

const SHAPES: Shape[] = [
	{ harness: "Claude Code", systemChars: 27_344, toolCount: 27, baselineTokens: 32_800, costPerTrial: 0.53 },
	{ harness: "OpenCode", systemChars: 9_324, toolCount: 10, baselineTokens: 6_900, costPerTrial: 0.43 },
	// Pi's "<1.2k tokens out of the box" covers its system prompt and four tools,
	// so the synthetic shape is sized to the same total, not just a smaller clone.
	{ harness: "Pi", systemChars: 1_600, toolCount: 4, baselineTokens: 1_200, costPerTrial: 0.43, claim: true },
];

/** A system prompt of roughly `chars` characters, in the shape harnesses use. */
function systemPrompt(chars: number): string {
	const block =
		"You are a coding agent working in a repository. Prefer reading files before editing. " +
		"Use the available tools rather than guessing. Keep changes minimal and run the tests. " +
		"Never fabricate file contents. Explain blockers instead of stopping silently. ";
	return block.repeat(Math.ceil(chars / block.length)).slice(0, chars);
}

/** `count` tools whose combined JSON is roughly `totalChars` characters. */
function toolCatalog(count: number, totalChars: number): ToolDefinition[] {
	const perTool = Math.max(200, Math.floor(totalChars / count));
	const description =
		"Use this tool when you need to inspect or modify part of the repository. It accepts a path and an optional range, returns matching content with line numbers, and refuses paths outside the workspace. Prefer this over shelling out for reads. ";
	return Array.from({ length: count }, (_, i) => ({
		type: "function" as const,
		function: {
			name: `tool_${i}`,
			description: description.repeat(Math.ceil(perTool / description.length)).slice(0, perTool),
			parameters: {
				type: "object",
				properties: {
					path: { type: "string", description: "Repository path." },
					range: { type: "string", description: "Line range, e.g. 10-40." },
				},
				required: ["path"],
			},
		},
	}));
}

function payloadTokens(messages: ChatMessage[], tools: ToolDefinition[] | undefined): number {
	const messageTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
	const toolTokens = tools ? estimateTokens(JSON.stringify(tools)) : 0;
	return messageTokens + toolTokens;
}

const TASK = "Find where the request timeout is configured and raise it to 120 seconds.";

console.log("Running harness comparison (modeled preambles)...\n");
console.log(
	"harness".padEnd(14) +
		"shape".padStart(10) +
		"guardian".padStart(10) +
		"published".padStart(11) +
		"vs published".padStart(14) +
		"cost/trial".padStart(12),
);

const rows = SHAPES.map((shape) => {
	const tools = toolCatalog(shape.toolCount, shape.harness === "Claude Code" ? 99_778 : shape.harness === "OpenCode" ? 20_856 : 2_400);
	const messages: ChatMessage[] = [
		{ role: "system", content: systemPrompt(shape.systemChars) },
		{ role: "user", content: TASK },
	];
	const before = payloadTokens(messages, tools);
	const plan = preparePipeline({
		model: "anthropic/claude-sonnet-4-5",
		messages,
		tools,
		enableFolding: true,
		enableSharding: true,
		enablePromptCaching: true,
		enableToolFusion: true,
	});
	const after = payloadTokens(plan.messages, plan.tools);
	// Negative means Guardian costs more than the published baseline: a minimal
	// harness is already below Guardian's compacted floor (system + tool block).
	const reduction = 1 - after / shape.baselineTokens;
	const deltaLabel =
		reduction >= 0
			? `-${Math.round(reduction * 100)}%`
			: `+${Math.round(-reduction * 100)}% (worse)`;
	console.log(
		shape.harness.padEnd(14) +
			String(before).padStart(10) +
			String(after).padStart(10) +
			(shape.claim ? `${shape.baselineTokens}*` : String(shape.baselineTokens)).padStart(11) +
			deltaLabel.padStart(14) +
			`$${shape.costPerTrial}`.padStart(12),
	);
	return {
		harness: shape.harness,
		publishedFirstTurnTokens: shape.baselineTokens,
		guardianFirstTurnTokens: after,
		// Positive = Guardian is smaller than the published baseline.
		reductionPct: Math.round(reduction * 100),
		costPerTrialUsd: shape.costPerTrial,
		claim: shape.claim ?? false,
		inputPayloadBefore: before,
	};
});

console.log("\n* Pi baseline is the author's own claim, not a measured artifact.");
console.log(
	"Columns: published first-turn tokens | same shape after Guardian | reduction | leaderboard cost/trial.",
);
console.log(
	"Guardian numbers are a model-free replay of the published preamble shapes, not a run of those harnesses.",
);

writeFileSync(
	"scripts/bench-compare-results.json",
	JSON.stringify(
		{
			generatedAt: new Date().toISOString(),
			note: "Modeled preambles: harnesses were not executed. Baselines from Systima and @pidotdev; costs from the Harness Leaderboard.",
			rows,
		},
		null,
		2,
	),
);
