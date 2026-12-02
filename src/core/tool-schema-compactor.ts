// Tool-schema compaction — shrink the preamble without changing behaviour.
//
// Measured harness overhead is dominated by the tool catalog: Systima recorded
// 27 tools / 99,778 chars on Claude Code vs 10 tools / 20,856 chars on OpenCode,
// and the first call is one of the three numbers a harness's bill turns on
// (arXiv 2610.04433). Tool gating already decides *how many* schemas go out;
// this stage decides how big each one is.
//
// Only documentation fields are touched: `description` and `title`. Names,
// types, defaults, required lists and enum values are preserved exactly, so a
// model sees the same contract with fewer words. That makes the rewrite safe for
// strict tool-calling modes.

import { estimateTokens } from "./token-counter.ts";
import type { ToolDefinition } from "./types.ts";

export interface CompactionOptions {
	/** Longest description kept, in characters. Default 160. */
	maxDescriptionChars?: number;
	/** Skip compaction unless the catalog is at least this many tokens. Default 1000. */
	minCatalogTokens?: number;
}

export interface CompactionResult {
	tools: ToolDefinition[];
	tokensBefore: number;
	tokensAfter: number;
	tokensSaved: number;
	applied: boolean;
}

/**
 * Collapse whitespace and keep the first meaningful sentence, capped.
 *
 * A first sentence shorter than half the budget is usually a label ("Tool 0."),
 * not documentation. In that case keep as much of the description as fits,
 * cut at a word boundary, so the model still learns what the tool does.
 */
export function shortenDescription(text: string, maxChars: number): string {
	const collapsed = text.replace(/\s+/g, " ").trim();
	if (collapsed.length <= maxChars) return collapsed;
	const sentenceEnd = collapsed.search(/[.!?](\s|$)/);
	const firstSentence =
		sentenceEnd >= 0 ? collapsed.slice(0, sentenceEnd + 1) : "";
	const meaningful = Math.max(24, Math.floor(maxChars / 2));
	if (firstSentence.length >= meaningful) {
		return firstSentence.slice(0, maxChars).trimEnd();
	}
	const slice = collapsed.slice(0, Math.max(0, maxChars - 1));
	const lastSpace = slice.lastIndexOf(" ");
	const cut = lastSpace > maxChars * 0.6 ? slice.slice(0, lastSpace) : slice;
	return `${cut.trimEnd()}…`;
}

function compactSchema(schema: unknown, maxChars: number): unknown {
	if (Array.isArray(schema)) {
		return schema.map((item) => compactSchema(item, maxChars));
	}
	if (!schema || typeof schema !== "object") return schema;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
		if (key === "description" && typeof value === "string") {
			out.description = shortenDescription(value, maxChars);
			continue;
		}
		if (key === "title" && typeof value === "string") {
			// Titles are presentation only; drop them entirely.
			continue;
		}
		out[key] = compactSchema(value, maxChars);
	}
	return out;
}

/**
 * Rewrite tool descriptions so the transmitted catalog is smaller.
 *
 * A no-op below `minCatalogTokens`: small catalogs are already cheap and
 * rewriting them would churn prompts (and their prompt-cache prefixes) for
 * nothing.
 */
export function compactToolSchemas(
	tools: readonly ToolDefinition[] | undefined,
	options: CompactionOptions = {},
): CompactionResult {
	if (!tools || tools.length === 0) {
		return { tools: [], tokensBefore: 0, tokensAfter: 0, tokensSaved: 0, applied: false };
	}
	const maxChars = options.maxDescriptionChars ?? 160;
	const minTokens = options.minCatalogTokens ?? 1000;
	const before = estimateTokens(JSON.stringify(tools));
	if (before < minTokens) {
		return {
			tools: [...tools],
			tokensBefore: before,
			tokensAfter: before,
			tokensSaved: 0,
			applied: false,
		};
	}

	const compacted = tools.map((tool) => ({
		type: tool.type,
		function: {
			...tool.function,
			description: shortenDescription(tool.function.description ?? "", maxChars),
			parameters: compactSchema(tool.function.parameters, maxChars) as Record<
				string,
				unknown
			>,
		},
	})) as ToolDefinition[];

	const after = estimateTokens(JSON.stringify(compacted));
	return {
		tools: compacted,
		tokensBefore: before,
		tokensAfter: after,
		tokensSaved: Math.max(0, before - after),
		applied: after < before,
	};
}
