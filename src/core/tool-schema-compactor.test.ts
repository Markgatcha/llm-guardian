import { describe, expect, it } from "bun:test";
import {
	compactToolSchemas,
	shortenDescription,
} from "./tool-schema-compactor.ts";
import type { ToolDefinition } from "./types.ts";

function verboseTool(name: string): ToolDefinition {
	return {
		type: "function",
		function: {
			name,
			description:
				`Performs ${name} against the repository. ` +
				"This description is deliberately long and repeats itself in several "
					.repeat(1) +
				"sentences so the compactor has something to remove. It also mentions "
				+"implementation detail that a model does not need when choosing a tool.",
			parameters: {
				type: "object",
				title: "Arguments",
				properties: {
					path: {
						type: "string",
						title: "Path",
						description:
							"Absolute or repository-relative path to the file that should be examined by this tool, including nested directories.",
					},
					mode: { type: "string", enum: ["read", "write"], description: "Mode." }
				},
				required: ["path"],
			},
		},
	};
}

describe("shortenDescription", () => {
	it("keeps the first sentence when it carries meaning", () => {
		const out = shortenDescription(
			"Do the thing properly and carefully. Then do more things. And more.",
			60,
		);
		expect(out).toBe("Do the thing properly and carefully.");
	});

	it("does not collapse to a stub when the first sentence is a label", () => {
		const out = shortenDescription(
			`Tool 0. ${"Use this to inspect the repository and return matching lines. ".repeat(6)}`,
			160,
		);
		expect(out.length).toBeGreaterThan(100);
		expect(out.startsWith("Tool 0. Use this")).toBe(true);
	});

	it("leaves short text untouched", () => {
		expect(shortenDescription("Short.", 40)).toBe("Short.");
	});

	it("hard-caps text that has no sentence break", () => {
		const out = shortenDescription("x".repeat(300), 50);
		expect(out.length).toBeLessThanOrEqual(50);
		expect(out.endsWith("…")).toBe(true);
	});
});

describe("compactToolSchemas", () => {
	it("preserves names, types, enums and required lists", () => {
		const tools = Array.from({ length: 12 }, (_, i) => verboseTool(`tool_${i}`));
		const out = compactToolSchemas(tools, { minCatalogTokens: 0 });
		const fn = out.tools[0].function;
		expect(fn.name).toBe("tool_0");
		const props = fn.parameters.properties as Record<string, Record<string, unknown>>;
		expect(props.mode.enum).toEqual(["read", "write"]);
		expect(fn.parameters.required).toEqual(["path"]);
		expect(props.path.type).toBe("string");
	});

	it("drops titles and shortens nested descriptions", () => {
		const tools = Array.from({ length: 12 }, (_, i) => verboseTool(`tool_${i}`));
		const out = compactToolSchemas(tools, { minCatalogTokens: 0, maxDescriptionChars: 40 });
		const fn = out.tools[0].function;
		expect(JSON.stringify(fn.parameters)).not.toContain("\"title\"");
		const props = fn.parameters.properties as Record<string, Record<string, unknown>>;
		expect(String(props.path.description).length).toBeLessThanOrEqual(41);
	});

	it("reports a real saving", () => {
		const tools = Array.from({ length: 12 }, (_, i) => verboseTool(`tool_${i}`));
		const out = compactToolSchemas(tools, { minCatalogTokens: 0 });
		expect(out.applied).toBe(true);
		expect(out.tokensSaved).toBeGreaterThan(0);
		expect(out.tokensAfter).toBeLessThan(out.tokensBefore);
	});

	it("is a no-op below the catalog threshold", () => {
		const out = compactToolSchemas([verboseTool("tiny")], { minCatalogTokens: 100000 });
		expect(out.applied).toBe(false);
		expect(out.tokensSaved).toBe(0);
		expect(out.tools[0]).toEqual(verboseTool("tiny"));
	});

	it("handles an empty catalog", () => {
		const out = compactToolSchemas(undefined);
		expect(out).toEqual({ tools: [], tokensBefore: 0, tokensAfter: 0, tokensSaved: 0, applied: false });
	});
});
