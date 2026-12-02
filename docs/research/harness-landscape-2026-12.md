# Harness landscape — what actually moves the score

Compiled 2026-12-02 from X search in the signed-in browser session
(@hitvdrs_rblx). This is a literature note, not a benchmark of our own: every
number below is quoted from the linked post, with its own caveats.

Search queries used: `atomic chat`, `opencode pi omp harness`,
`OMP harness benchmark model`, `pi coding agent benchmark harness`,
`OMP Gemini`, `opencode harness`, `pi vs opencode`,
`opencode pi benchmark`, `terminal bench harness`.

Method note: x.com/search URLs did not hydrate a timeline in this session;
typing the query into the search box and pressing Enter did. Result images and
embedded video frames were read from the page (the `0xfflock` comparison is a
90-second video; its end frames were captured on canvas, one third per harness).

## 1. The claim is true: the harness moves the number, not just the model

### oh-my-hermes (OMH) vs oh-my-pi (omp) vs vanilla Hermes

@rlaope, 2026-11-02 — <https://x.com/rlaope/status/2117443178802663667>
"same model, same tasks, only the harness swapped. The tasks are real-repo code
edits (renames, signature changes), graded by hidden validators."

| Model | Harness | Passed | Tokens | Time |
| --- | --- | --- | --- | --- |
| Luna | omp | 27/33 | 120k | 33.2s |
| Luna | OMH | **31/33** | 87k | 32.3s |
| Luna | vanilla Hermes | 26/33 | 60k | 31.3s |
| Sol | omp | 24/28 | 84k | 39.1s |
| Sol | OMH | **27/28** | 104k | 47.4s |
| Sol | vanilla Hermes | 27/28 | 68k | 41.2s |

Read the Luna column: the same model passes 26, 27 or 31 of 33 depending only
on the harness — an 18-point spread. OMH's own explanation: "OMH picks the right
skill up front and checks for missed edits before it stops."

Caveat stated by the author: "One benchmark, a few dozen tasks. Not a universal
claim."

### Grok Code Fast 1: 6.7% → 68.3%

@shlummi, 2026-11-05 — <https://x.com/shlummi/status/2118405968753271038>
"Grok Code Fast 1 went from 6.7 percent to 68.3. Same model. Only the harness
changed." The same post describes what omp changed: four tools, a system prompt
"you could read in one breath", **hashline** (every line carries a tiny content
hash, so the model never retypes the code it is changing and a stale edit is
rejected before it touches the file), an LSP, and subagents that talk to each
other over an in-process IRC.

### Pi vs OpenCode: same model, measured

@0xfflock, 2026-06-14 — <https://x.com/0xfflock/status/2066360746548842565>
"PROOF — same model, same effort, same provider, same codebase, same prompt".
The post embeds a 90-second video of three terminals side by side:
Claude Code v2.1.177, Pi v0.79.3 + the `fff` extension, and OpenCode
(the post says 0.17.3; the OpenCode footer in the video reads 1.17.7). Same
model (Claude Opus 4.8 on Bedrock), same repo (`/dev/chromium`), same prompt:
"analyze how [gin] isolates threads memory sharing works — no mcp, no
subagents, just builtin tools".

Frames captured from the video at ~86 s (the end of the run):

| Harness | Cost | Wall time | Token load shown | Cache |
| --- | --- | --- | --- | --- |
| Claude Code | $0.73 | 4m 26s | 3.3k in / 6.4k out, 709k + 2.1m cache read, 22.1k + 65.2k cache write | — |
| Pi + fff | **$0.28** | not shown in captured frames | R64k / W24k, context 2.7% of 1.0M | **91.1% hit** |
| OpenCode | $0.43 | 2m 52s | 32.7K (3%) | — |

So on the same model, same prompt and same repo, the harness changed cost by
2.6x ($0.28 vs $0.73) and wall time by ~1.5x (2m52s vs 4m26s).

Caveats: one run each; the author claims "95% reproducable" but publishes no
repeat set; Pi's wall time is not visible in the frames captured here; the
harnesses were not on identical versions of the task runner.

### Baseline prompt overhead: ~32.8k vs ~6.9k tokens

Systima, 2026-07-12 —
<https://systima.ai/blog/claude-code-vs-opencode-token-overhead>, quoted by Pi's
author @pidotdev ("And Pi out of the box sends less than 1.2k tokens ;)" —
<https://x.com/pidotdev/status/2076408557486883303>).

The study holds the model, machine and task fixed and measures the first-turn
payload:

| Component | Claude Code | OpenCode |
| --- | --- | --- |
| System prompt | 27,344 chars, 3 blocks | 9,324 chars, 1 block |
| Tool schemas | 27 tools, 99,778 chars | 10 tools, 20,856 chars |
| First-message scaffolding | 7,997 chars of `<system-reminder>` | none |
| **First-turn payload** | **~32,800 tokens** | **~6,900 tokens** |

4.7x difference before the model reads a single word of the user's prompt, on
Sonnet 4.5; ~3.3x on Fable 5; whole-task totals can invert once batching beats
serialisation (their caveat, not ours). Pi's "<1.2k tokens" claim is the author's
own and has no independent measurement behind it.

This is the number Guardian exists to attack: the preamble, not the user turn.

### Provider-owned harnesses score worst; Gemini gains most from OMP

@hamzaiandafirst, 2026-11-16 — <https://x.com/hamzaiandafirst/status/2122405026207547604>
"every harness benchmark shows antigravity is basically the worst harness made
by a model provider. And older studies showed that Gemini models gained more
performance from OMP than any other." No table attached; treat as a claim, not
a measurement.

## 2. The Harness Leaderboard (the primary source)

Joël Niklaus (@joelniklaus, Harness Optimization @ Hugging Face), 2026-11-05 —
<https://x.com/joelniklaus/status/2118373808692437403>.
Leaderboard: <https://huggingface.co/spaces/harness-hub/harness-leaderboard>
(read 2026-12-02, v0.1.12): 28,849 trials, ~$4,746 of inference. "In each
comparison only the harness changes: the model, provider and reasoning effort
stay fixed, and every task gets three attempts."

Models: GLM-5.3-Flash, DeepSeek-V4.1-Flash, Flint, Ripple-65B-Preview,
Inkling 2 Mini. Benchmarks: Terminal-Bench 2.1 and DeepSWE v1.1.

Overall (cost 30%, score 70%) — top of 14:

| Rank | Harness | Overall | Tasks solved | Cost / trial |
| --- | --- | --- | --- | --- |
| 1 | **OpenCode** | **91.4** | **51.9%** | $0.43 |
| 2 | OpenClaw | 88.4 | 43.3% | **$0.30** |
| 3 | **Pi** | 87.9 | 49.7% | $0.43 |
| 4 | DeepSeek Harness | 86.6 | 49.5% | $0.46 |
| 5 | Codex | 85.8 | 47.5% | $0.42 |
| 6 | mini-swe-agent | 85.2 | 49.3% | $0.49 |
| 9 | Hermes Agent | 83.3 | 48.3% | $0.50 |
| 10 | **Claude Code** | 80.6 | 47.0% | $0.53 |
| 13 | oh-my-pi | 75.6 | 45.3% | $0.63 |
| 14 | Antigravity CLI | 72.9 | 44.7% | $0.72 |

### The best harness depends on the model

Same model, rank and score per harness:

| Harness | GLM-5.3-Flash | DS-V4.1-Flash | Flint | Ripple-65B | Inkling 2 Mini |
| --- | --- | --- | --- | --- | --- |
| OpenCode | **=1** 62.5% | **=1** 70.8% | **=1** 23.9% | **=1** 54.0% | **=1** 48.5% |
| Pi | **=1** 61.4% | **=1** 68.0% | **=1** 21.4% | **=1** 53.7% | =8 44.0% |
| Codex | **14** 47.3% | **=1** 69.6% | **=1** 20.5% | **=1** 55.9% | **=1** 44.2% |
| Claude Code | **=1** 60.6% | **=1** 69.6% | 11 16.4% | =8 47.1% | =8 41.3% |
| oh-my-pi | 10 56.4% | 12 61.5% | 7 20.0% | =8 44.1% | **=1** 44.6% |
| OpenClaw | 10 57.5% | 12 62.1% | 7 17.0% | 14 35.3% | **=1** 44.6% |

Two lines from the page matter most:

- "OpenCode is the only harness tied for first on every model."
- "On the same model, the best and the worst harness are up to 33 points apart:
  OpenCode 48.5% vs. fx 15.9% on Inkling 2 Mini."

Best-minus-worst spread per model: GLM 16 points, DeepSeek 10, Flint 20, Ripple
21, Inkling 33. Codex swings from tied-first on DeepSeek to 14th on GLM with
the model fixed — a harness effect and a harness x model interaction at once.

### The ranking is eval-dependent

Paweł Huryn (@PawelHuryn), 2026-10-20 —
<https://x.com/PawelHuryn/status/2112571119412646370>: 89 runs, DeepSeek V4.1
Flash 1017, high effort, 5 attempts each, 9 harnesses:

| Harness | Score |
| --- | --- |
| Pi | **40.4** |
| Grok Build CLI | 40.4 |
| DeepSeek | 39.2 |
| OpenCode 2.0 | 38.6 |
| OpenCode | 36.6 |
| Claude Code | 36.4 |
| Codex | 33.2 |
| Hermes Agent | 32 |
| Kilo Code | 31.8 |

"Based on what I tested, Pi, Grok Build CLI, and OpenCode 2.0 look like the
strongest universal harnesses. This doesn't necessarily generalize." Note the
inversion: Pi first here, OpenCode first on the leaderboard, and the leaderboard
weights cost at 30%. Which harness "wins" is a property of the test set and the
score formula, not a universal ordering.

Also relevant: Terminal-Bench harnesses are still moving — @RayaneRachid_
(2026-11-15) claims "Unharnessed", a one-tool Python-REPL harness, sets SOTA on
Terminal-Bench 4.0; @xadisingh (2026-11-13) claims "Reason" leads on
Terminal-Bench and DeepSWE at a fraction of the cost. Both are vendor claims
without a linked artifact.

## 3. Which harness for what (community opinion, not measurement)

@luksamuk, 2026-12-02 — <https://x.com/luksamuk/status/2127945907874279869>
- OpenCode — "if you want something well oriented to code"
- DeepSeek Harness — good, but you have to configure plugins
- Pi Coding Agent — "the wildcard"
- OMP — "I didn't adapt it but you might like it, it really is good"
- Closing line: "I see harnesses like Vim: everyone [configures their own]"

## 4. Harness portability is becoming a product

- `michael-denyer/pstack-claude` ports one workflow to Claude Code, Codex, Pi,
  GitHub Copilot, Muse, OMP, Kimi Code CLI, Grok Build, MiniMax Code, OpenCode 2,
  Antigravity and DeepSeek Harness (@uehaj, 2026-12-02 —
  <https://x.com/uehaj/status/2127899186653995350>).
- A 956 MB Qwen3.8-27B "super adapter" merges three RL-trained LoRAs and targets
  OpenCode, Pi and Hermes Agent (@Oluwaphilemon1, 2026-12-02 —
  <https://x.com/Oluwaphilemon1/status/2127964876702130223>).

Implication: the harness is now a distribution surface. Being the cheapest place
to plug a model adapter is a moat.

## 5. Atomic Chat's move

@davidcmd3d, 2026-12-02 — <https://x.com/davidcm3d/status/2127863556481687687>
Atomic Chat quantized Mistral's Clipstral to a **569 MB Q3_K GGUF** that runs in
**0.5 GB of RAM** at **97% of the original accuracy**, giving offline semantic
search over screenshots, clips and notes on a basic laptop
(<https://huggingface.co/AtomicChat/Mistral-Multimodal-Embed-1B-GGUF>).

That is the memory/retrieval half of the same problem Guardian works on: a local
embedding model small enough to ship with the tool. It is not a harness
benchmark, and it does not contradict the harness findings above.

## 6. What Guardian should copy

Ranked by expected effect per unit of work:

1. **Pick the skill up front.** OMH's stated win. Guardian already has
   `/skills` and project skills on the work-in-progress branch; on `main` this
   is missing. Port it and select before the first model call, not mid-loop.
2. **Verify before stopping.** "checks for missed edits before it stops". The
   wip branch's `/verify` and `agent-loop` cover this; `main` has neither.
3. **Hashline-style edit handles.** Every line gets a short content hash so the
   model references lines instead of retyping them. This is a direct token win
   and fits Guardian's folding pipeline as a pre-stage.
4. **Keep the tool surface small.** Pi ships four tools; omp ships four. We
   already gate to 8. That ceiling is now configurable with
   `GUARDIAN_MAX_TOOLS` instead of a hard-coded constant.
5. **Measure harness swaps, not model swaps.** Any future Guardian claim should
   hold the model fixed and vary only the harness — that is the comparison the
   strongest sources above make, and the one our `bench:orchestrator` can adopt.
6. **Attack the preamble, not the user turn.** Systima measured ~32,800 tokens of
   first-turn payload on Claude Code vs ~6,900 on OpenCode before the model reads
   the prompt. That is exactly the surface Guardian rewrites; our bench should
   report first-turn payload (messages + tool schemas) as a headline number.
7. **Score on cost, not accuracy alone.** The leaderboard weights cost at 30%,
   and OpenClaw ranks 2nd overall while solving only 43.3% of tasks because it is
   the cheapest at $0.30/trial. Any Guardian scorecard that ignores cost will
   reward the wrong harness.

## 7. How the cheaper harnesses do it

Searched the web for the design of the harnesses that win on cost. Three
mechanisms recur; none of them is "compress the transcript harder".

### 7.1 Keep the history linear so the prefix stays cacheable

mini-swe-agent (<https://github.com/SWE-agent/mini-swe-agent>) is ~100 lines of
Python, "does not have any tools other than bash", and "has a completely linear
history — every step of the agent just appends to the messages". Append-only
history is the cheapest possible prompt-cache pattern: every new turn re-sends a
prefix that was already written to the cache.

This is the opposite of what Guardian's folding and sharding stages do. They
rewrite history, which invalidates the prefix and forces the provider to re-read
it at miss price.

### 7.2 The harness sets the bill through three numbers

"What Does a Harness Buy? Tokens, Mostly." (arXiv 2610.04433,
<https://arxiv.org/html/2610.04433v1>):

- "The harness barely moves pass rate" — the win is cost, not accuracy.
- "The harness sets the token bill, by up to 3x on the same model."
- "The first call, the growth per step, and the step count are the three numbers
  a harness's bill turns on."
- "96 to 99% of input tokens in every arm on both vendor models are cache
  hits." Zhipu charges 0.287x the miss price for a hit; DeepSeek charges 0.033x.
  So the cached transcript dominates the bill even at a heavy discount.

### 7.3 Turns explain almost all of the cost variance

"TurnCost" (arXiv 2610.15093, <https://arxiv.org/abs/2610.15093>), 600 public
coding-agent trajectories:

- Median observations are only **118–286 tokens**, not the huge build logs
  efficiency work usually targets.
- **Turn count explains 84% of the variance in log trajectory cost; mean
  observation size explains 4%.**
- "The most expensive trajectories have the most turns despite having the
  smallest observations."

That is the uncomfortable result for a compression gateway: Guardian optimizes
the 4% term. Observation compression still pays — the transcript is re-sent every
turn, so a smaller observation compounds — but it cannot beat removing turns.

### 7.4 The preamble is re-read every turn

The Harness Tax (<https://igniting.github.io/harness-tax/>) measures the same
problem from the other end: a single-shot harness "touches 36,000–71,000 context
tokens per run: the system prompt and tool catalog are written to the prompt
cache and then re-read on every turn of the loop."

So the tool catalog is not a first-turn cost; it is a per-turn rent.

### 7.5 What Guardian now does about it

Implemented in this pass:

- **Tool-schema compaction** (`src/core/tool-schema-compactor.ts`): after gating,
  descriptions are reduced to their first meaningful sentence (160 chars by
  default; a label like "Tool 0." is extended rather than kept as a stub) and
  presentation-only `title` fields are dropped. Names, types, enums and required
  lists are untouched, so the tool contract is unchanged. Reported separately as
  `toolSchemaTokensSaved` because those tokens live in the tool block, not the
  transcript. On a Claude-Code-shaped catalog (27 tools, ~29.6k tokens) gating
  takes it to 8,763 and compaction to 1,713 — a 94% reduction in the block that
  is re-read every turn.
- **First-turn payload in the benchmark**: `bench:orchestrator` now reports
  transcript + tool block before and after. Measured on the current corpus:
  **payload 32,542 → 2,120 tokens on a 29k-token agent transcript (−93.5%)**, and
  **−81.8% mean across the corpus**.
- **Cache-aware rewriting** (`src/core/conversation-cache.ts`): a continuing
  conversation re-sends the compiled prefix byte-for-byte and optimizes only the
  appended tail; the tool block is locked for the same reason. A prefix that
  outgrows the break-even budget is compacted deliberately
  (`GUARDIAN_CACHE_HIT_RATIO`, default 0.1; `GUARDIAN_CACHE_MAX_PREFIX`).
  Measured with `bench:cache-aware` over 12-turn agent conversations:

  | Hit price | Rewritten tokens | Cost vs rewriting every turn |
  | --- | --- | --- |
  | 0.1x (Anthropic) | 62,735 → 34,287 | **−15%** |
  | 0.287x (Zhipu) | 62,735 → 37,128 | **+7%** |

  Honest conclusion: cache-aware rewriting pays when cache hits are cheap. On a
  provider that charges ~0.29x per hit, recompressing a small transcript can be
  cheaper than carrying a large cached prefix, and the break-even cap is what
  decides.
- **Fact-preserving compaction** (`src/core/fact-digest.ts` + sharder changes):
  the pipeline harvests concrete signals (paths, versions, metrics, identifiers,
  acronyms) before any lossy stage, then re-injects whatever no longer appears
  as one bounded system message sized to a quarter of the reclaimed tokens.
  `bench:context-loss` went from **91.7% → 100% fact retention** (pnpm and turbo
  were previously lost with a pruned assistant turn) at 1.146x compression.
  The sharder also treats sole carriers of a structured signal as **mandatory
  shards** and exempts them from near-duplicate collapse.

Still not done, in priority order:

1. **Turn-level telemetry.** Record turns and cost per turn, and flag repeated
   identical tool calls — the 84% term is invisible to Guardian today.
2. **Cost per solved task.** Any Guardian scorecard should weight cost, as the
   Harness Leaderboard does (30%), not report compression in isolation.

## 8. Next architecture pass (web research, 2026-12-02)

### 8.1 The prefix invariant

Anthropic's own guidance is blunt: **"Prompt caching is a prefix match. Any
change anywhere in the prefix invalidates everything after it."**
(`anthropics/skills` → `claude-api/shared/prompt-caching.md`). Breakpoints are
limited (up to 4), and content after a breakpoint is not cached at all
(<https://academy.claude.com/courses/building-with-the-claude-api/rules-of-prompt-caching>).

This is the strongest argument for the cache-aware path added in §7.5: on a
continuation, the only safe rewrite is the tail.

### 8.2 Sticky routing is part of caching, not a separate feature

Prefix caching is only reusable if the request lands on the worker that holds
the KV blocks:

- vLLM Automatic Prefix Caching caches KV blocks so a new query "can directly
  reuse the KV cache if it shares the same prefix"
  (<https://docs.vllm.ai/en/stable/design/prefix_caching/>).
- SGLang's gateway "routes by an approximate radix tree of what it has sent to
  each worker" (<https://models.inteligile.com/articles/disaggregation-kv-cache.html>).
- DigitalOcean calls the alternative an "inference tax": without prefix-aware
  routing, a single-instance cache is not enough
  (<https://www.digitalocean.com/blog/reduce-llm-inference-costs-prefix-caching>).

**Implemented:** `sessionId` on `CompletionRequest`, sent as OpenRouter
`session_id` (only when the base URL is OpenRouter), derived from the
conversation key. Same conversation → same upstream → warm cache.

### 8.3 Compaction is a cost decision, and subagents are the escape hatch

- CliffCompaction (arXiv 2609.26779) frames auto-compaction as a cost trade
  rather than a context-window emergency.
- Glen's survey of context strategies describes the standard loop: summarize
  near the limit, start a fresh window seeded with the summary
  (<https://tryglen.com/blog/context-management-strategies>).
- Claude Code's subagent docs: use one when a side task "would flood your main
  conversation with search results, logs, or file contents you won't reference
  again" (<https://code.claude.com/docs/en/sub-agents>).
- Subagents can carry their own compaction threshold (`autoCompactWindow`),
  independent of the parent (<https://startdebugging.net/2026/10/how-to-give-each-claude-code-subagent-its-own-compaction-threshold-with-autocompactwindow/>).

### 8.4 Duplicate observations are pure waste

Agents re-read the same file and re-run the same query. Every copy is re-sent on
every later turn, and TurnCost already showed observation size is a secondary but
real cost term. **Implemented:** `dedupeToolOutputs()` replaces an identical
tool result (same tool name + same bytes, ≥64 tokens) with a pointer to the first
occurrence. Measured on a 10-tool-result transcript with two re-reads:
**10,658 → 8,558 tokens (−20%), 2,624 tokens reclaimed**.

### 8.5 Turn telemetry, recorded but not yet acted on

`preparePipeline` now records `turnCount` and `toolCallCount` on every request
alongside `toolDedupe*` metrics. This is the 84% term from §7.3: visible now,
not yet optimized. The next step is to aggregate it in `/stats` and flag
repeated identical tool calls at the trajectory level.

## 9. Subagent isolation and a head-to-head comparison

### 9.1 The subagent pattern we did not have

Claude Code's docs state the reason plainly: use a subagent when a side task
"would flood your main conversation with search results, logs, or file contents
you won't reference again: the subagent does that work in its own context and
returns only the summary." OpenCode models the same thing as an agent with its
own system prompt, model and permissions
(<https://opencode.ai/docs/agents/>, <https://code.claude.com/docs/en/sub-agents>).

A gateway cannot spawn processes, but it can enforce the boundary, so that is
what we added:

- `src/core/subagent-isolation.ts` — `buildIsolatedMessages()` (pure) builds a
  two-message context from a task plus an optional brief, never the parent
  transcript. `runIsolatedTask()` runs it and clamps the reply to a report
  budget, returning `inputTokens`, `parentTokens` and `tokensAvoided`.
- `POST /api/v1/subagent` — any harness can call it: send `task`, an optional
  `context` brief and `parent_tokens`; get back only the report plus isolation
  metrics. Oversized briefs are truncated (and flagged), never silently dropped.

### 9.2 Guardian against the published harness preambles

`bench:compare` takes each harness's measured first-turn preamble shape and
replays it through the pipeline. It does not run those harnesses, and says so.

| Harness | Shape tokens | After Guardian | Published | Delta | Cost/trial |
| --- | --- | --- | --- | --- | --- |
| Claude Code | 33,529 | **1,365** | 32,800 | **−96%** | $0.53 |
| OpenCode | 8,203 | **1,365** | 6,900 | **−80%** | $0.43 |
| Pi | 1,436 | 1,064 | 1,200* | −11% | $0.43 |

*Pi's figure is its author's claim, not a measured artifact. Sources: Systima
(2026-07-12), @pidotdev, Harness Leaderboard (read 2026-12-02).

The shape of the result matters more than any single number: Guardian's benefit
scales with how much preamble the client ships. It takes a Claude-Code-sized
preamble to roughly a third of Pi's, and it leaves an already-minimal harness
alone. It cannot make a 1.2k-token harness cheaper than it already is.

Caveat: this is a replay of published preamble sizes through our pipeline. It
measures input payload, not task success, and it is not a substitute for running
both harnesses on the same tasks.

## 10. Caveats

- The Harness Leaderboard numbers are third-party and publish every trajectory;
  the OMH/omp table, the Pi/OpenCode video and the 89-run table are self-reported
  by their authors, on small task sets, without attached artifacts.
- "Harness" is overloaded: in eval papers it means the test rig; in product
  talk it means the agent. These posts use the product sense.
- No post found claims Atomic Chat is a coding harness; the Atomic Chat item is
  a local embedding model, not a harness result.
