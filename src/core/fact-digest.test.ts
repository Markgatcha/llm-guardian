import { describe, expect, it } from "bun:test";
import {
	buildFactDigest,
	extractSignals,
	FACT_DIGEST_HEADING,
} from "./fact-digest.ts";

describe("extractSignals", () => {
	it("finds paths, versions, metrics and identifiers", () => {
		const signals = extractSignals(
			"Deploy src/core/orchestrator.ts at 1.8.0 with 1200 tokens; set requestTimeoutMs and RETRIES_MAX.",
		);
		expect(signals).toContain("src/core/orchestrator.ts");
		expect(signals).toContain("1.8.0");
		expect(signals).toContain("requestTimeoutMs");
		expect(signals).toContain("RETRIES_MAX");
	});

	it("drops stopwords", () => {
		const signals = extractSignals("the and for with this that from");
		expect(signals).toEqual([]);
	});
});

describe("buildFactDigest", () => {
	const summary =
		"Understood. 40 servers in a pnpm/turbo monorepo, Qdrant for vectors, Redis cache, UMT for routing, MemOS TOON context packs.";
	const kept =
		"We have a monorepo with 40 MCP servers. The vector store is Qdrant, the cache is Redis, and we route tools through the universal-mcp-toolkit. Context packs come from MemOS as TOON.";

	it("keeps the facts the surviving text lost", () => {
		const digest = buildFactDigest([summary], kept);
		expect(digest.text.toLowerCase()).toContain("pnpm");
		expect(digest.text.toLowerCase()).toContain("turbo");
		expect(digest.terms.length).toBeGreaterThan(0);
		expect(digest.tokens).toBeGreaterThan(0);
	});

	it("does not repeat facts the surviving text still has", () => {
		const digest = buildFactDigest([summary], kept);
		const lower = digest.text.toLowerCase();
		expect(lower).not.toContain("qdrant");
		expect(lower).not.toContain("redis");
	});

	it("returns an empty digest when nothing was lost", () => {
		const digest = buildFactDigest([kept], kept);
		expect(digest).toEqual({ text: "", terms: [], tokens: 0 });
	});

	it("respects the term cap", () => {
		const noisy = Array.from({ length: 80 }, (_, i) => `term${i}x`).join(" ");
		const digest = buildFactDigest([noisy], "", { maxTerms: 10, maxTokens: 10_000 });
		expect(digest.terms.length).toBeLessThanOrEqual(10);
	});

	it("respects the token budget", () => {
		const noisy = Array.from({ length: 200 }, (_, i) => `signal_value_${i}`).join(" ");
		const digest = buildFactDigest([noisy], "", { maxTerms: 200, maxTokens: 30 });
		expect(digest.tokens).toBeLessThanOrEqual(31);
	});

	it("exposes a heading for injection", () => {
		expect(FACT_DIGEST_HEADING).toContain("Retained facts");
	});
});
