# Compaction benchmark

Scores how much a summary prompt keeps, on real conversations. The method is in
[03](../working-docs/03-evaluating-summaries.md). Code is here; conversations and results are in the private
repo `diunko/t3code-compaction-data`, because **this repo is public**. The bench never prints session text, and
refuses to run when the data folder is inside a T3 Code checkout.

## On a new laptop

```sh
git clone git@github.com:diunko/t3code-compaction-data.git ~/dvl/t3code-compaction-data
claude                                    # sign in once
cd <t3code>/ && vp i                      # on the du-local branch
cd du-local/compaction/bench
node bench.mjs status
node bench.mjs setup units-fork2
node bench.mjs run units-fork2 --new      # says what it would call and cost; add --yes to do it
```

Needs Node 24 (it imports TypeScript files directly). Environment variables: `T3_COMPACTION_DATA` (the data
folder), `T3_COMPACTION_CLAUDE` (the Claude binary, else from `PATH`), `CLAUDE_CONFIG_DIR` (as for Claude Code).

## Commands

`node bench.mjs <command> <case> [--strategy claude-default] [--model <m>] [--judge-model <m>] [--run <folder>]
[--new] [--dry-run]`

| Command | Does | Model calls |
|---|---|---|
| `status` | versions, what's set up, each run's finished steps | |
| `setup` / `clean` | installs the source session for Claude and checks it / removes what the bench installed | |
| `render` | writes `session-rendered.md` and lists the possible cuts (`--force` to replace it) | |
| `prompt` | prints a strategy's text | |
| `summarize` | the summary | 1 |
| `build` | the summarized session, and the control with the kept part only | |
| `measure` | context sizes before and after | 0, but Claude may count tokens over the API (free) |
| `ask` | the answers of all four parties | 4 |
| `judge` | grades the answers blind | 1 |
| `checks` | the mechanical checks | |
| `report` | the HTML report | |
| `run` | everything above, in order; needs `--yes` | 6 |
| `compare` | a table of the case's runs | |

- A step works on the latest run of that strategy and model, or starts one. Finished parts are skipped, so an
  interrupted run continues, also on another laptop. `--new` starts another run; `--run` picks one.
- `run.json` records the prompt's hash, the source and question hashes, models and versions; every reply
  records its own. A step refuses if the prompt, source or questions changed since: use `--new`.
- `--model` is the model that summarizes and answers. The judge stays the case's model unless you pass
  `--judge-model`, so that runs stay comparable.
- A reply that can't be used is saved as `failed-*.json` in the run, and counts in the run's cost.
- `--dry-run` prints the sizes and options of the calls instead of making them, and writes nothing.

**Cost:** about $6 per run of `units-fork2` at API prices (the first run was $5.65: $2.27 for the full original's
answers, $1.70 for the summary). `compare` shows `≈` sizes for a run that has no measured ones: what the
answer calls read, a different and smaller number.

**After a run**, commit and push the data repo, not this one.

## Adding a strategy

`node bench.mjs prompt > strategies/<name>.md`, edit it, then `run <case> --strategy <name>`. Names use
lowercase letters, digits and dashes. The prompt must ask for the summary inside `<summary></summary>`. Strategies
are committed here, so **no text from a conversation in them**.

`claude-default` isn't a file: it's production's own text, imported from
`packages/shared/src/compaction/prompts/claudeDefault.ts`.

## Adding a case

**No work conversations.** A run sends the whole conversation to whichever Claude account is signed in (or to
what `ANTHROPIC_*` variables point at), and the conversation is stored in the data repo.

1. Copy the session file to `cases/<case>/source-session.jsonl`, unchanged, and write `case.json` with `name`,
   `provider: "claude"`, `sourceSessionId`, `originalCwd`, `model`, `claudeCode` and `agentSdk`.
2. `setup`, then `render`. Choose a cut from the list (its number is in the rendered file), and add `cutIndex`
   and `messages` to `case.json`. Run `render --force` and `setup` again; `setup` checks both.
3. Have a separate agent write `questions.json` from `session-rendered.md` (03 says how). Questions with
   `alsoInKept: true` are left out. To keep a frozen subset, save it as `questions-active.json`.

## How Claude finds the session

Claude keeps a folder's sessions in `<config>/projects/<the folder's real path, with "-" for other characters>/`
and looks in the one for the folder it runs in, so `setup` copies the file into the project folder of
`~/.t3code-compaction-bench/<case>`, unchanged. The `cwd` recorded inside the entries isn't used for the
lookup, so nothing in the file needs rewriting. Tested with Agent SDK 0.3.316 and Claude Code 2.1.330.

## Differences from production

- **The call:** tools off, no settings or MCP servers, the default effort, one attempt. Production uses the
  thread's own options (tools offered and refused) and retries once, and so can hit the prompt cache.
- **The folder:** the bench folder instead of the thread's, so Claude's environment note names another path.
- **The session** is built, checked and named by production's own code (`ClaudeForkCompaction.ts`). Only the
  control differs: a fixed line replaces the summary message.
- **Costs:** Claude adds the cost saved in a resumed session to the call's. The bench takes it off again.
