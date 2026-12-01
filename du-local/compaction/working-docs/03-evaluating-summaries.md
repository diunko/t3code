# 03 · Evaluating summaries: method and baseline

How to judge whether a summary keeps what matters, so that different summary strategies can be
compared. The first run, with the scripts that produced it, is in
`../runs/2026-11-29-units-fork2-claude-default/`.

## Setup

- **The source:** a real Claude session from a T3 thread, plus a cut point before a user message.
- **The candidate:** a new session built from a summary of the part before the cut, followed by the
  kept part ([01](./01-claude-partial-compaction.md) §3).
- **Two control sessions:**
  - **the full original**, which has everything, as the ceiling;
  - **the kept part only**, the same new session but with the summary replaced by "the earlier
    portion is not available", as the floor. It measures exactly what the summary adds.

## Checks

### Question test (main signal)

1. **Writing the questions.** A separate agent reads the readable session (`session-rendered.md`,
   where tool output is clipped) without seeing any summary. It uses **the part after the cut as
   the relevance signal**: for each piece of later work, it asks what earlier knowledge that work
   depended on. Examples are a requirement, a decision and its reason, a delegated task's state, a
   path, or a constraint. It adds a few questions about constraints that still govern unfinished
   work. Each question records:
   - a short reference answer and the key facts it must contain;
   - the source messages, and the later message that needed the answer;
   - why it matters.

   This avoids both generic questions and nitpicks.
2. **Filters.**
   - Drop questions whose answer is restated after the cut (`alsoInKept`).
   - A **no-context** party answers too. If it gets a question right, the question is generic.
   - The judge rates each question 1–3 on "would a wrong answer make the agent act worse?" and
     flags unfair or ambiguous ones.
3. **Answering.** Each party gets all the questions in one message: no context, kept only,
   summary + kept, and full original. Each runs as a one-turn fork with no tools and nothing saved
   (`persistSession: false`).
4. **Grading.** One judge call sees every party's answers anonymized and shuffled. Each answer
   scores 1, ½ or 0 against the key facts, and confident errors are flagged.
5. **Score:** the **share of the gap recovered**, (summary − kept only) / (original − kept only),
   plus the list of questions lost.

The question set is frozen per session and cut, as `questions.json`, and every later strategy is
scored against that same set.

### Mechanical checks (no model calls)

- **Details only before the cut.** Paths, file names, code names and hashes that appear before the
  cut and never after it, with the share found in the summary and a list of the missing ones.
  Identifiers that reappear after the cut don't count, since the agent can see those anyway. This
  is pattern-matched, so expect noise.
- **The human's own words.** Each sentence of the human's prompts before the cut, labelled
  kept / partial / lost by how many of its content words appear in the summary. Rough: a sentence
  that was reworded can read as lost.

### Numbers

Tokens before and after (measured with `getContextUsage`), summary length, time and cost of the
summary call, and whether it hit the cache.

## Baseline result (2026-11-29)

- **Session:** a fork of a codebase-research thread on Opus 5.5. It had 131 messages and 322k
  tokens, but only 2 prompts typed by the human: the original brief and a final "hi". The rest were
  delegate-task notifications.
- **Cut:** before message 80, so about 227k tokens were summarized and the last 51 messages kept.
- **Strategy:** `claude-default`, Claude Code's own up-to-here prompt.

| Measure | Result |
|---|---|
| Context | 322k → 101k tokens |
| Summary call | 56 s, 200k in / 5k out, no cache hit (tools off), ≈ $1.70 at API prices |
| Question scores, out of 13 | no context 0 · kept only 8.5 · **summary + kept 11.5** · full original 12.5 |
| Share of the gap recovered | **75%**; no confident errors in the summarized session |
| Human's sentences (26) | 14 kept · 9 partial · 3 lost |
| Details only before the cut | 8 of 98 found in the summary |
| Run cost | ≈ $6 at API prices, mostly the full-original answer call |

**What the summary lost:**
- the research folder's `BRIEF.md` path, mentioned 8 times before the cut;
- the "check the delegates' claims against the code" step of the plan;
- half of the rule "delegate notices aren't from the human; end the turn instead of polling".

**Limits of this run:**
- One session, one cut, one grading run.
- The kept part restated a lot of earlier context, which is why kept-only already scored 8.5.
  That makes this session a weak discriminator.
- The full original only half-answered q1, which the summary answered fully. The ceiling is a
  reference, not perfect.

## Reproducing and extending

- **Here:** `runs/…/scripts/`, exactly as run (`summarize`, `build`, `measure`, `render`, `ask`, `judge`,
  `checks`, `report`), and the strategy prompt.
- **In the private repo `diunko/t3code-compaction-data`:** the sessions, questions, answers, grades, checks and
  the report. They hold whole conversations, the account's email and Claude Code's system prompt, so they
  must not be committed here.

The scripts are a spike:
- **Hard-coded paths.** `config.mjs` holds absolute paths, and `sdk.mjs` re-exports the SDK from
  its pnpm store path. Both need updating to run elsewhere.
- **`build.mjs` differs from what ran.** It now removes stored `usage`, but the evaluated session
  was made by an earlier build plus a usage-removal pass with the same result.
- **Run from the scripts' folder.** They read and write files in the current directory.

Before comparing strategies, turn them into a small bench: one shared set of scripts in
`du-local/compaction/bench/`, a `strategies/` folder, and a folder per run.

Next experiments, in priority order:

1. **Same strategy, real tools offered but refused.** Check the cache hit, and whether the
   delegate-notice rule survives.
2. **Strategy variants aimed at the losses:**
   - the human's prompts copied verbatim instead of condensed;
   - an explicit "rules and constraints still in effect" section;
   - a required list of paths and artifacts.
3. **More sessions and cut points, of different kinds** (exploration, implementation, review).
   Prefer sessions where the human typed many prompts and the kept part restates little.
