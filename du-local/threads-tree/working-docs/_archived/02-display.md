# 02 · Threads tree: display

The approved look is in [`../mocks/`](../../mocks/): `star` (final marks, light), `pal` (palettes),
`theme` (header dimming), `dense` (line spacing). Two differences from the mocks: **forks are indented
one step under their lead**, and dark uses palette 3 with the s2 star.

## Rows

```
ableton
  ? [3] Ableton Live MCP Server Setup              14h
    ∗ [3 head-compacted] Ableton Live MCP…    ⑂     1d
    ∗ [2] Ableton Live MCP Server Setup       ⑂     2d
  ∗ Drone ear training                              3d
    ● Units: client state                     ◇     4m
```

- **Order in a row:** status mark, title, kind icon (fork, subagent), age. The kind icon and age are
  quiet and right-aligned, so titles share one left edge per level.
- **Monospace, 12px on 20px lines.** Size and line height are defined in one place, so 13/22 (nap's
  real size) is a one-line change.
- **5px gap** between projects; about **15px** per indent step, capped at 3 steps.
- **Bold only on the open thread**, which also has a tinted row and a 2px accent edge.
- **Project names:** full size, dimmed. Dark: `theme` panel 2. Light: `theme` panel 3.
- **Titles:** normal text when a thread needs the user or has a fresh result or a failure; dimmer when
  idle, working, waiting or woke.
- **The whole row is clickable.** Settle and snooze appear over the age on hover. Branch and PR lines
  move to the hover card and thread details.
- No animation: rows don't glide to a new place either, as they do in the other modes.
- **Settled** rows have the tree look, with dim titles and the time they settled. **Snoozed** keeps
  today's rows.
- **Context parents** are a dim title without mark, icon or age. They are links: focusable, and
  Ctrl- or Cmd-click opens a new tab.
- **Small icons** (pin, unsent draft, running terminal) sit before the kind icon when they apply.

## Marks

| Mark | State | Made as | Dark | Light |
|---|---|---|---|---|
| `?` | Question, guest request | Text, bold 13px | `#c792ff` | `#9333ea` |
| `?` | Approval | Text, bold 13px | `#ffb347` | `#d97706` |
| `∗` | Fresh result (finished, unread) | SVG (star s2) | `#4ade80` | `#16a34a` |
| `●` | Working, preparing, summarizing, goal | SVG | `#5aa9ff` | `#2563eb` |
| `○` | Waiting | SVG | muted | muted |
| `!` | Failed, summary failed, usage limit | Text, bold 13px | `#ff6b6b` | `#dc2626` |
| `↺` | Woke | SVG | `#2dd4cf` | `#0891b2` |
| `∗` | Idle and read: the calm default | SVG (star s2) | muted | muted |

- **The colours are one set for light and one for dark**, the same in every theme: themes have no
  roles for these states. Everything else uses theme colours (sidebar background, text, muted, row
  states), so it follows any theme.
- **Every mark has a tooltip and an accessible label** with the exact status. Question and approval
  differ only in colour. So do fresh and read stars, but a fresh title is also brighter.
- **The star (s2):** 13px box, stroke 1.05, flat ends, arms 3.1px from the centre:
  `M6.5 3.4v6.2 M3.82 4.95l5.36 3.1 M9.18 4.95l-5.36 3.1`. The other paths are in `mocks/star.html`.
- **The fork icon** at 65% opacity; the subagent icon is a small outlined diamond. A side chat has a
  small outlined bubble, not in the mocks: without it nothing says where a click will open.

## Setting

**Settings → Labs → Threads tree**, web and desktop, per device, off by default. Exclusive with the
Boring sidebar.
