// Fact digest — keep the facts, drop the prose.
//
// Every lossy stage in the pipeline (retain filter, folding, sharding) can drop
// the only mention of a concrete fact: a package name, a port, a version, a file
// path, a metric. The context-loss benchmark caught exactly that: the retain
// filter pruned an assistant turn and "pnpm" and "turbo" disappeared with it.
//
// This module extracts the concrete signals from whatever a stage is about to
// drop, filters out anything the surviving text still contains, and renders a
// bounded digest. The digest is injected once as a system message, so the model
// keeps the facts even when the prose around them is gone.

import { estimateTokens } from "./token-counter.ts";

/** Signals worth preserving, in priority order. */
const SIGNAL_PATTERNS: RegExp[] = [
	/https?:\/\/[^\s)]+/g, // URLs
	/(?<![\w.-])(?:[\w.-]+\/)+[\w.-]+/g, // paths: src/core/x, a/b/c
	/\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|md|json|ya?ml|toml|sh|css|html)\b/gi, // files
	/\bv?\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.]+)?\b/gi, // versions: 1.4.4, v0.17.3
	/\b\d+(?:[.,]\d+)?\s?(?:%|ms|s|sec|seconds?|m|min|minutes?|h|hours?|k|kb|mb|gb|tb|tokens?|requests?|reqs?|rps|usd)\b/gi, // metrics
	/\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+\b/g, // camelCase
	/\b[a-z0-9]+(?:_[a-z0-9]+)+\b/g, // snake_case
	/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, // SCREAMING_SNAKE: RETRIES_MAX
	/\b[A-Z][A-Z0-9]{1,}\b/g, // acronyms: TOON, MCP, UMT
];

/** Candidate single words (the fallback that catches names like pnpm/turbo). */
const WORD_PATTERN = /\b[a-z][a-z0-9-]{2,23}\b/gi;

/** Words that carry no fact on their own. */
const STOPWORDS = new Set(
	(
		"the and for with that this from have has had are was were will would can could " +
		"should shall may might must not but you your our their its they them then than " +
		"into onto over under about after before while when where what which who whom " +
		"here there also just only very more most less least much many some any each " +
		"use used using make made get got set add added keep kept need needs want wants " +
		"one two three four five six seven eight nine ten first last next previous new old " +
		"true false null undefined const let var function return import export default class " +
		"async await type interface string number boolean object array value values key keys " +
		"file files code line lines test tests run runs data user users time times step steps " +
		"good great okay ok sure thanks thank please happy help still now today right left " +
		"same different something anything everything nothing thing things part parts way ways " +
		"understood added applies apply scores score scoring keep keeps kept query queries " +
		"against vectors vector routing routes route model models schema schemas relevant " +
		"relevance top step steps now only also then than there here where when what which " +
		"each every both either neither another other others such same own more most less " +
		"least very just even still yet already again once twice because since while during " +
		"before after above below between through within without across along around"
	).split(/\s+/),
);

export interface FactDigestOptions {
	/** Maximum number of facts rendered. Default 24. */
	maxTerms?: number;
	/** Maximum tokens in the rendered digest body. Default 120. */
	maxTokens?: number;
}

export interface FactDigest {
	/** Rendered digest body (no heading), or "" when nothing was lost. */
	text: string;
	/** Terms included, in priority order. */
	terms: string[];
	/** Tokens the digest body costs. */
	tokens: number;
}

/**
 * Structured signals only: URLs, paths, files, versions, metrics, identifiers
 * and acronyms. Excludes the plain-word fallback, so callers that need a strict
 * definition of "fact" (the sharder) are not flooded by ordinary vocabulary.
 */
export function extractStructuredSignals(text: string): string[] {
	return collectSignals(text, false);
}

/**
 * Collect concrete signals from a block of text, in priority order.
 * Duplicates are removed case-insensitively; first occurrence wins.
 */
export function extractSignals(text: string): string[] {
	return collectSignals(text, true);
}

function collectSignals(text: string, includeWords: boolean): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const push = (raw: string) => {
		const term = raw.trim().replace(/[.,;:]+$/, "");
		if (term.length < 2) return;
		const key = term.toLowerCase();
		if (seen.has(key) || STOPWORDS.has(key)) return;
		seen.add(key);
		out.push(term);
	};
	for (const pattern of SIGNAL_PATTERNS) {
		pattern.lastIndex = 0;
		for (const match of text.matchAll(pattern)) push(match[0]);
	}
	if (includeWords) {
		WORD_PATTERN.lastIndex = 0;
		for (const match of text.matchAll(WORD_PATTERN)) push(match[0]);
	}
	return out;
}

/**
 * Build a digest of facts present in `sources` but absent from `keptText`.
 *
 * Bounded by both term count and token budget; returns an empty digest when the
 * surviving text already covers every signal.
 */
export function buildFactDigest(
	sources: readonly string[],
	keptText: string,
	options: FactDigestOptions = {},
): FactDigest {
	const maxTerms = options.maxTerms ?? 24;
	const maxTokens = options.maxTokens ?? 120;
	const kept = keptText.toLowerCase();

	const terms: string[] = [];
	let tokens = 0;
	for (const source of sources) {
		for (const signal of extractSignals(source)) {
			const lower = signal.toLowerCase();
			if (kept.includes(lower)) continue;
			// Skip a term already covered by a longer one (pnpm/turbo covers
			// pnpm and turbo) and never let a longer duplicate crowd it out.
			if (terms.some((t) => {
				const existing = t.toLowerCase();
				return existing === lower || existing.includes(lower) || lower.includes(existing);
			})) continue;
			const next = terms.length === 0 ? signal : `, ${signal}`;
			const nextTokens = estimateTokens(next);
			if (terms.length >= maxTerms || tokens + nextTokens > maxTokens) {
				return finish(terms, tokens);
			}
			terms.push(signal);
			tokens += nextTokens;
		}
	}
	return finish(terms, tokens);
}

function finish(terms: string[], tokens: number): FactDigest {
	if (terms.length === 0) return { text: "", terms: [], tokens: 0 };
	const text = terms.join(", ");
	return { text, terms, tokens: Math.max(tokens, estimateTokens(text)) };
}

/** Heading used when the digest is injected as a system message. */
export const FACT_DIGEST_HEADING = "## Retained facts (compacted context)";
