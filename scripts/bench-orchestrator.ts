/**
 * Orchestrator end-to-end benchmark.
 *
 * Exercises the full optimization pipeline (retain pre-filter → tool gating →
 * semantic folding → VCM sharding → prompt caching) against a corpus of
 * realistic multi-turn agent conversations, and reports:
 *   - end-to-end compression ratio (original tokens → final tokens)
 *   - per-stage token savings
 *   - pipeline latency (p50 / p95 / p99) - must stay under the 30ms budget
 *   - a CI gate: fails if mean compression ratio drops below the stated floor
 *     or p95 latency exceeds the budget.
 *
 * This is the proof harness behind the README's compression and overhead
 * numbers: it calls the same preparePipeline() the gateway runs, over a mixed
 * corpus of short chats and a tool-heavy agent transcript. Run with:
 * `bun run scripts/bench-orchestrator.ts`
 * Writes scripts/bench-orchestrator-results.json.
 */
import { writeFileSync } from "node:fs";
import { estimateTokens } from "../src/core/folding-engine.ts";
import { preparePipeline } from "../src/core/pipeline.ts";
import type { ChatMessage, ToolDefinition } from "../src/core/types.ts";

const SAMPLES = 200;
const LATENCY_BUDGET_MS = 30; // sub-30ms headline claim
const MIN_COMPRESSION_RATIO = 1.5; // at least 33% reduction on real corpora

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}

function bench(fn: () => void) {
  for (let i = 0; i < 50; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t = performance.now();
    fn();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  return {
    p50Ms: round(times[Math.floor(times.length * 0.5)]),
    p95Ms: round(times[Math.floor(times.length * 0.95)]),
    p99Ms: round(times[Math.floor(times.length * 0.99)]),
    meanMs: round(times.reduce((a, b) => a + b, 0) / times.length),
  };
}

// ---- Corpus: realistic agent conversations ----
const GREETING =
  "Hey! Thanks so much, I really appreciate you taking the time to help me with this.";
const SIGN_OFF = "Okay great, let me know if you need anything else, happy to help!";
const SYS = "You are a senior platform engineer assisting with a deployment pipeline.";

const turn = (role: ChatMessage["role"], content: string): ChatMessage => ({
  role,
  content,
});

const conversations: ChatMessage[][] = [
  [
    turn("system", SYS),
    turn("user", GREETING),
    turn(
      "user",
      "The deploy runs every Friday at 3pm UTC via GitHub Actions, and it publishes to npm after the test suite passes. The staging environment is behind Cloudflare and the prod DB is Postgres 16 on a managed instance.",
    ),
    turn("assistant", "Got it. I can see the pipeline. The GitHub Actions workflow triggers at 15:00 UTC on Fridays and runs the full test suite before the npm publish step. Staging sits behind Cloudflare; prod uses Postgres 16."),
    turn("user", GREETING),
    turn("user", "Can you also remind me what the rollback procedure is if the publish fails?"),
    turn("assistant", "Rollback: revert the npm tag to the previous version with `npm dist-tag @latest prev` and redeploy the last-known-good Docker image. The deploy script keeps the prior image tag in a manifest."),
    turn("user", SIGN_OFF),
  ],
  [
    turn("system", SYS),
    turn("user", GREETING),
    turn(
      "user",
      "We have a monorepo with 40 MCP servers. The vector store is Qdrant, the cache is Redis, and we route tools through the universal-mcp-toolkit. Context packs come from MemOS as TOON.",
    ),
    turn("assistant", "Understood. 40 servers in a pnpm/turbo monorepo, Qdrant for vectors, Redis cache, UMT for routing, MemOS TOON context packs."),
    turn("user", "Now add a tool gating step so only relevant tool schemas reach the model."),
    turn("assistant", "Added. Tool gating scores each schema against the query and keeps the top 8 by relevance."),
    turn("user", GREETING + " " + SIGN_OFF),
  ],
  agentConversation(),
];

// A tool-heavy agent conversation: the shape Claude Code, Cursor and Codex
// actually send. Old tool results dominate the transcript long after they are
// useful, so this is where pruning, fusion, folding and sharding earn their
// keep — a pure chat corpus cannot show that.
function agentConversation(): ChatMessage[] {
  const fileDump = (n: number) =>
    `// src/config/module-${n}.ts\nexport const module${n} = {\n` +
    Array.from(
      { length: 120 },
      (_, i) =>
        `  key${i}: "value-${n}-${i}", // resolved at boot from process.env.CONFIG_${n}_${i}\n`,
    ).join("") +
    "};\n";
  return [
    turn("system", SYS),
    turn("user", "Refactor the config loader. Read every module first, then consolidate them."),
    ...Array.from({ length: 12 }, (_, i) => ({
      role: "tool" as const,
      name: "read_file",
      content: fileDump(i),
    })),
    turn(
      "assistant",
      "Read all twelve modules. Each one hard-codes its own env lookups; consolidation should move them behind a single typed loader with a schema per module.",
    ),
    turn("user", "Good. Now make the timeout configurable and keep the old keys working."),
    ...Array.from({ length: 6 }, (_, i) => ({
      role: "tool" as const,
      name: "apply_patch",
      content: `Applied patch ${i} to src/config/module-${i}.ts (+42 −18). Tests for module-${i} pass.`,
    })),
    turn("assistant", "Timeout is now configurable via CONFIG_TIMEOUT_MS (default 120000). Legacy keys map through a shim."),
    turn("user", SIGN_OFF),
  ];
}

// A large tool catalog so tool gating + token-efficient-tools have something to do.
function makeCatalog(n: number): ToolDefinition[] {
  const topics = [
    "github issue", "kubernetes deploy", "postgres query", "redis cache",
    "stripe billing", "slack message", "notion page", "docker container",
    "linear ticket", "s3 bucket", "jira epic", "grafana dashboard",
  ];
  return Array.from({ length: n }, (_, i) => ({
    type: "function" as const,
    function: {
      name: `tool_${i}`,
      description: `Performs ${topics[i % topics.length]} operations for request ${i}.`,
      parameters: { type: "object", properties: { q: { type: "string" } } },
    },
  }));
}
const CATALOG = makeCatalog(40);

// ---- Full pipeline ----
// Calls the same preparePipeline() the gateway runs. No local copy of the
// stage list: if the pipeline gains or loses a stage, this bench measures it.
function runPipeline(messages: ChatMessage[], _query: string) {
  const originalTokens = messages.reduce((s, m) => s + estimateTokens(m.content), 0);
  const plan = preparePipeline({
    model: "anthropic/claude-sonnet-4-5",
    messages,
    tools: CATALOG,
    enableFolding: true,
    enableSharding: true,
    enablePromptCaching: true,
    enableToolFusion: true,
  });
  const finalTokens = plan.messages.reduce(
    (s, m) => s + estimateTokens(m.content),
    0,
  );

  // First-turn payload = transcript + tool block. The tool block is re-read on
  // every step, so it belongs in the headline even though it is not a message.
  const toolTokensBefore = estimateTokens(JSON.stringify(CATALOG));
  const toolTokensAfter = estimateTokens(JSON.stringify(plan.tools ?? []));
  const payloadBefore = originalTokens + toolTokensBefore;
  const payloadAfter = finalTokens + toolTokensAfter;

  return {
    originalTokens,
    finalTokens,
    ratio: originalTokens / Math.max(1, finalTokens),
    saved: plan.optimization.totalTokensSaved,
    toolTokensBefore,
    toolTokensAfter,
    payloadBefore,
    payloadAfter,
  };
}

console.log("Running orchestrator benchmark...\n");

const perConv = conversations.map((c, i) => {
  const query = c.filter((m) => m.role === "user").pop()?.content || "";
  let last: { originalTokens: number; finalTokens: number; ratio: number };
  const lat = bench(() => {
    last = runPipeline(c, query);
  });
  console.log(
    `conversation[${i}] original=${last!.originalTokens} final=${last!.finalTokens} ratio=${last!.ratio.toFixed(2)}x payload=${last!.payloadBefore}->${last!.payloadAfter} | p50=${lat.p50Ms}ms p95=${lat.p95Ms}ms p99=${lat.p99Ms}ms`,
  );
  return { ...last!, latency: lat };
});

const meanRatio =
  perConv.reduce((s, c) => s + c.ratio, 0) / perConv.length;
const meanP95 = perConv.reduce((s, c) => s + c.latency.p95Ms, 0) / perConv.length;
const meanP99 = perConv.reduce((s, c) => s + c.latency.p99Ms, 0) / perConv.length;
const meanPayloadReduction =
  perConv.reduce(
    (s, c) => s + (1 - c.payloadAfter / Math.max(1, c.payloadBefore)),
    0,
  ) / perConv.length;

const results = {
  generatedAt: new Date().toISOString(),
  samples: SAMPLES,
  latencyBudgetMs: LATENCY_BUDGET_MS,
  minCompressionRatio: MIN_COMPRESSION_RATIO,
  meanCompressionRatio: round(meanRatio),
  meanFirstTurnPayloadReductionPct: round(meanPayloadReduction * 100),
  meanP95LatencyMs: round(meanP95),
  meanP99LatencyMs: round(meanP99),
  perConversation: perConv.map((c) => ({
    originalTokens: c.originalTokens,
    finalTokens: c.finalTokens,
    compressionRatio: round(c.ratio),
    payloadBefore: c.payloadBefore,
    payloadAfter: c.payloadAfter,
    toolTokensBefore: c.toolTokensBefore,
    toolTokensAfter: c.toolTokensAfter,
    p50Ms: c.latency.p50Ms,
    p95Ms: c.latency.p95Ms,
    p99Ms: c.latency.p99Ms,
  })),
};

writeFileSync(
  "scripts/bench-orchestrator-results.json",
  JSON.stringify(results, null, 2),
);

console.log(
  `\nSUMMARY: mean compression = ${results.meanCompressionRatio}x | first-turn payload -${results.meanFirstTurnPayloadReductionPct}% | mean p95 latency = ${results.meanP95LatencyMs}ms (budget ${LATENCY_BUDGET_MS}ms)`,
);

let failed = false;
if (meanRatio < MIN_COMPRESSION_RATIO) {
  console.error(
    `FAIL: mean compression ratio ${meanRatio.toFixed(2)}x below floor ${MIN_COMPRESSION_RATIO}x`,
  );
  failed = true;
}
if (meanP99 > LATENCY_BUDGET_MS) {
  console.error(
    `FAIL: mean p99 latency ${meanP99.toFixed(2)}ms exceeds ${LATENCY_BUDGET_MS}ms budget`,
  );
  failed = true;
}
if (failed) {
  console.error("BENCHMARK GATE FAILED");
  process.exit(1);
}
console.log("BENCHMARK GATE PASSED");
