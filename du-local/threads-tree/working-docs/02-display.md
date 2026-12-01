# 02 · Threads tree: display

## Rows

One line per thread. **The status glyph leads, like a Markdown bullet**, so the eye scans a single
left column instead of pills aligned on the right:

```
● Harbor Lights Repo Overview                        2h
  * Harbor Lights Repo Overview compacted @12        15m
  ⑂ try senior discount v2                           1d
    ◆ fares test plan                     ✓
? [3] Ableton Live MCP Server Setup                  14h
  ? head-compacted                                    1d
- Units of understanding for T3 Code                 5d
```

- **The order inside a row:** status glyph, then for members a kind mark (⑂ fork, ◆ subagent,
  nothing for the lead), then the title, then the age, dimmed, at the end.
- **The project** shows as a small badge or prefix only when the family's project differs from the
  previous row's, so it isn't repeated on every line. To be tried.
- **Branch and PR lines** go away from the row. They stay in thread details and the hover card.
- **Indentation:** one step (about one glyph width) per level, capped at **3 levels**. Deeper
  members render at level 3 with a small "↳" so the tree stays readable in a narrow column.
- **Collapse:** a family can be folded to its lead line. Folded, the lead's glyph shows the most
  urgent status among its members, as closed project folders do today, plus a count ("+3").

## Status glyphs

The glyphs should read like a hand-written bullet list: **mostly typographic marks, with circles
only where a circle means something.** In practice that's work in progress versus waiting. Don't
overcircle.

**Principles:**
- **One character wide, on the text baseline,** in a fixed-width column so titles align.
- **The shape alone must tell the states apart;** colour reinforces it, for colour-blind use and
  low-contrast themes.
- **Render with the UI font where it has the glyph, and as an inline SVG otherwise.** Unicode
  geometric shapes vary a lot between fonts and break the alignment.
- **No animation** (AGENTS.md: no continuously repainting animations). A running state is a
  static glyph; the elapsed time shows on hover or on the selected row.

**Proposal, to be tried in the real sidebar and adjusted:**

| Glyph | State | Covers today's statuses | Colour |
|---|---|---|---|
| `*` | **Ready:** a fresh result to look at | finished and unread | Accent |
| `●` | **Working** | preparing, working, summarizing, goal | Info |
| `○` | **Waiting:** on background work or a schedule | waiting | Muted |
| `?` | **Needs you:** a question or input | input, guest request | Indigo |
| `?` | **Needs approval** | approval | Warning (amber) |
| `!` | **Something went wrong** | failed, summary failed, usage limit | Error, or warning for limit |
| `↺` | **Woke:** came back by itself | woke | Warning |
| `-` | **Nothing to do:** idle and read | idle | Muted |
| `✓` | **Done:** a finished subagent or child task | finished members | Muted success |

**Open choices in this table:**
- **Approval vs input:** both are "needs you", and colour separates them. Alternatives: a different
  glyph for approval (for example `‼` or a key-like mark), or one glyph for both with the exact
  reason in the tooltip.
- **`*` vs `-`:** whether "read but finished" (`-`) and "unread result" (`*`) are worth
  distinguishing, or whether unread should be a weight change on the title instead.
- **`●`/`○` vs letters:** keep the two circles for working and waiting. The user's sketch used `()`
  for waiting; `○` is the single-character version of that.

## Settings

A Labs toggle, **Settings → Labs → Threads tree**, per device as other sidebar modes are. It's off by
default while being tried. It replaces the card rows and the right-aligned status pills only while
on.
