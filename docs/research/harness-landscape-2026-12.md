# Harness landscape — what actually moves the score

Compiled 2026-12-02 from X search in the signed-in browser session
(@hitvdrs_rblx). This is a literature note, not a benchmark of our own: every
number below is quoted from the linked post, with its own caveats.

Search queries used: `atomic chat`, `opencode pi omp harness`,
`OMP harness benchmark model`, `pi coding agent benchmark harness`,
`OMP Gemini`, `opencode harness`.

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

### Provider-owned harnesses score worst; Gemini gains most from OMP

@hamzaiandafirst, 2026-11-16 — <https://x.com/hamzaiandafirst/status/2122405026207547604>
"every harness benchmark shows antigravity is basically the worst harness made
by a model provider. And older studies showed that Gemini models gained more
performance from OMP than any other." No table attached; treat as a claim, not
a measurement.

## 2. Which harness for what (community opinion, not measurement)

@luksamuk, 2026-12-02 — <https://x.com/luksamuk/status/2127945907874279869>
- OpenCode — "if you want something well oriented to code"
- DeepSeek Harness — good, but you have to configure plugins
- Pi Coding Agent — "the wildcard"
- OMP — "I didn't adapt it but you might like it, it really is good"
- Closing line: "I see harnesses like Vim: everyone [configures their own]"

## 3. Harness portability is becoming a product

- `michael-denyer/pstack-claude` ports one workflow to Claude Code, Codex, Pi,
  GitHub Copilot, Muse, OMP, Kimi Code CLI, Grok Build, MiniMax Code, OpenCode 2,
  Antigravity and DeepSeek Harness (@uehaj, 2026-12-02 —
  <https://x.com/uehaj/status/2127899186653995350>).
- A 956 MB Qwen3.8-27B "super adapter" merges three RL-trained LoRAs and targets
  OpenCode, Pi and Hermes Agent (@Oluwaphilemon1, 2026-12-02 —
  <https://x.com/Oluwaphilemon1/status/2127964876702130223>).

Implication: the harness is now a distribution surface. Being the cheapest place
to plug a model adapter is a moat.

## 4. Atomic Chat's move

@davidcmd3d, 2026-12-02 — <https://x.com/davidcm3d/status/2127863556481687687>
Atomic Chat quantized Mistral's Clipstral to a **569 MB Q3_K GGUF** that runs in
**0.5 GB of RAM** at **97% of the original accuracy**, giving offline semantic
search over screenshots, clips and notes on a basic laptop
(<https://huggingface.co/AtomicChat/Mistral-Multimodal-Embed-1B-GGUF>).

That is the memory/retrieval half of the same problem Guardian works on: a local
embedding model small enough to ship with the tool. It is not a harness
benchmark, and it does not contradict the harness findings above.

## 5. What Guardian should copy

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
   strongest posts above make, and the one our `bench:orchestrator` can adopt.

## 6. Caveats

- All performance numbers here are self-reported by harness maintainers or
  commenters, on small task sets, without published artifacts.
- "Harness" is overloaded: in eval papers it means the test rig; in product
  talk it means the agent. These posts use the product sense.
- No post found claims Atomic Chat is a coding harness; the Atomic Chat item is
  a local embedding model, not a harness result.
