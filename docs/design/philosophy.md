# Design philosophy

TankKeeper answers three questions, in this order: **Is the tank OK? What do I do today? How are the trends?** Everything else is one step away. Reasons for each rule: [decisions.md](decisions.md).

## Principles

1. **Status first.** Every area opens with the one thing that matters most. On Today that is the tank's status, shown large and tinted in its colour.
2. **Group, then separate.** Related things sit close and unrelated things sit far apart. Spacing does the grouping before borders do. Cards hold one topic each.
3. **One clear action per row.** Show the primary action (tick, apply). Edit, history and delete go into the `⋮` menu. Delete always asks to confirm.
4. **Numbers before words.** Values show as big tabular numbers with a status colour and a sparkline. Prose is a one-line summary with "Read more".
5. **Speak the owner's language.** Show names, not internals: no entity IDs, file paths or raw URLs. Use friendly dates ("Today 12:00", "Tue 2 Dec") in 24-hour time, with the exact time on hover or long-press.
6. **Icons carry meaning.** Every area, section, action type and content type has an icon. A real image (a camera photo) replaces the icon when one exists.
7. **Never colour alone.** Status is always colour plus icon plus word.
8. **Calm by default, dense on request.** Daily areas are spacious and record areas are compact. The owner can change each area ([#61](https://github.com/markwallsgrove/tankkeeper/issues/61)).
9. **Fit Home Assistant.** Use HA theme variables, light and dark, with a teal accent and its own type scale on top.

## Areas

| Area | Holds |
| --- | --- |
| Today | Status, today's tasks, waiting for you, trend tiles, latest photo |
| Plan | The week and what comes next |
| Log | Everything recorded: doses, tests, water changes, events, photos |
| Tank | Contents, products, lights, tap water, rules, camera, reminders, Claude setup. Settings are edited here |
| Claude | Chat (past conversations included), decisions, notes, reviews |

Navigation: a bottom bar with icon and label on phone; top tabs with icons on desktop.

## Tokens

Use HA variables where one exists (`--primary-text-color`, `--secondary-text-color`, `--card-background-color`, `--divider-color`, `--primary-background-color`). TankKeeper adds the `--tk-*` tokens below. Light values come first; dark values follow the slash.

### Spacing (4px base)

| Token | px | Use |
| --- | --- | --- |
| `--tk-space-1` | 4 | icon to label |
| `--tk-space-2` | 8 | inside a row |
| `--tk-space-3` | 12 | between rows |
| `--tk-space-4` | 16 | card padding (phone), between cards in a group |
| `--tk-space-5` | 24 | card padding (desktop), between sections |
| `--tk-space-6` | 32 | between groups of sections |
| `--tk-space-7` | 48 | page top and bottom (desktop) |

### Type (HA theme font, tabular numbers for values)

| Token | Size / weight | Use |
| --- | --- | --- |
| `--tk-type-display` | 36 / 600 | big numbers in tiles and status |
| `--tk-type-title` | 28 / 600 | area title |
| `--tk-type-section` | 20 / 600 | section heading |
| `--tk-type-body` | 16 / 400 | body, rows |
| `--tk-type-label` | 14 / 500 | labels, buttons |
| `--tk-type-meta` | 13 / 400 | times, sources, hints |

### Colour

| Token | Light / dark | Use |
| --- | --- | --- |
| `--tk-accent` | `#0f9fa8` / `#3cc4cc` | selected nav underline, focus ring. White text on it is only 3.2:1, so never use it as a button fill |
| `--tk-accent-text` | `#0a747c` / `#5fd3da` | links, accent text and primary button fill (5.5:1 with white, 4.9:1 on the tint) |
| `--tk-on-accent` | `#ffffff` / `#06282a` | text on a primary button |
| `--tk-accent-tint` | `#e3f5f6` / `#12393c` | selected backgrounds |
| `--tk-ok` | `#18783a` / `#5cc27a` | OK (4.9:1 on its tint) |
| `--tk-ok-tint` | `#e6f4ea` / `#173322` | OK card |
| `--tk-watch` | `#9a5800` / `#f0a43a` | Watch |
| `--tk-watch-tint` | `#fff3e0` / `#3a2a12` | Watch card |
| `--tk-act` | `#c5221f` / `#f28b82` | Act |
| `--tk-act-tint` | `#fdecea` / `#3d1a19` | Act card |

### Shape

- Radius: 12px for cards, 8px for buttons and inputs, 999px for chips.
- Cards: HA card background, no shadow, 1px divider border. A status card swaps the border for its tint.
- Touch targets: at least 44px.
- Icons: Material Design Icons, outlined, 20px in rows and 24px in nav.

## Components

- **Status card**: tint, icon, word (OK, Watch or Act), one-line reason, one-line action, "checked 09:47".
- **Trend tile**: label, latest value (display size), unit, status dot and word, 7-day sparkline with Watch and Act lines. Opens the full chart on tap.
- **Task row**: type icon, time, name and amount, primary tick. Skip sits in `⋮`.
- **Timeline item**: icon in a circle, or a photo thumbnail when one exists, then the title, values as chips, time, and a one-line why.
- **Settings card**: icon, title, current values as label and value pairs, Edit. Edit opens a form in place on desktop and a full-screen sheet on phone.
- **Empty state**: icon, one line on why it is empty, one action. Never full screen.

## Concepts

The canvas holds every concept: https://claude.ai/artifact/C1ft4QhaHzWw8BAGDvdwen. `concepts/` keeps the source of each board (`<Area>-A` calm cards, `-B` dashboard, `-C` timeline). The boards run only inside the canvas; read them as a reference for layout, data and copy. Where a board breaks a rule above (44px touch targets, the type scale, never colour alone, Edit in `⋮`), the rule wins.

Chosen per area:

| Area | Concept | Build |
|---|---|---|
| Today | A · Calm cards | Status card, today's tasks and what is waiting, then trend tiles. One clear action per row. |
| Plan | C · Timeline | Day-by-day agenda on a rail. Today is marked; the fish check ends the plan. |
| Log | C · Timeline, plus B's totals and tests | The timeline is the default view. Photos replace the action icon. A Trends view holds B's product totals, test table and events table. |
| Tank | A · Calm cards, B's side nav on desktop | Phone: photo hero, then "In the tank" and Settings lists. Desktop: B's side nav with A's settings cards; contents use B's table. |
| Claude | A · Calm cards | Question box and suggestions first, then Waiting for you, Conversations, Decisions and Notes. Tell conversations with the same title apart by time. Reviews is a page of the Claude area, though the board leaves it out. |
