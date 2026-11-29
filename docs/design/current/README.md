# Current design review

Screenshots of the live panel on 2026-11-29 (v0.12.2, 1466×812, cycling stage). They show the panel before the design work.

## Across every page

- One look for everything: white card, bold 16px title, plain rows. Nothing says what matters most.
- Two text sizes, little weight contrast. Labels, values, metadata and prose look alike.
- Gaps between cards, sections and rows are about the same, so related things do not group.
- Ten flat tabs, all equal. Daily pages (Overview, Plan, Log) sit next to reference pages (Decisions, Claude) and archives (Conversations).
- Actions differ from page to page: icon buttons on rows, outlined buttons, a lone `+`, `<select>` filters, native checkboxes and inputs.
- Edit, history and delete icons on every row add noise and put delete next to edit.
- Raw internals show: `conversation.claude_conversation`, `ai_task.clod_claude_ai_task`, `decisions/0010-bio-co2-syringe-dose.md`, `products.md`, full URLs.
- Status colour shows only as small orange "Watch" text.
- Dates are ISO everywhere (`2026-11-28 21:18`), mixed with "yesterday" in Chat.
- The content column stays at ~980px, with empty space either side on wide screens.

## Per page

- **Overview** (`01-overview-*`): 13 stacked cards, about six screens long. Status, today's tasks and alerts sit beside settings-like cards (Tank, Water, Rule limits) of equal weight. "Analyse tank now" shows disabled with two lines of small print. The Cycle chart is mostly empty space and squashes two points. Water parameters has six small charts with tiny labels. The Light card has a 24-row bar grid with no labels. The camera photo comes last, with its analysis as a wall of text.
- **Chat** (`02-chat.jpg`): the list is narrow, and edit/delete icons on each item take up more space than the titles. The chat pane is empty, with no start state or suggested questions. Duplicate titles cannot be told apart.
- **Plan** (`03-plan.jpg`): the week strip is mostly empty boxes. Each task shows three icons and a long "Why" line full of file paths. Date headings and task rows look alike.
- **Log** (`04-log.jpg`): one long run of prose rows. Doses, tank tests, tap tests and top-ups look the same. Test values are buried in sentences instead of shown as numbers.
- **Contents** (`05-contents.jpg`): the tank map is empty because nothing is placed, so it fills the top with blank cells. Then there are numbered chips, then the same items again as a list.
- **Products** (`06-products.jpg`): dense paragraphs. Label dose, "your dose", notes and URLs run together, so the key fact (your dose) does not stand out.
- **Decisions** (`07-decisions.jpg`): a collapsed list with large padding. Status ("replaced", "accepted") is grey text, not a badge.
- **Notes** (`08-notes.jpg`): the type ("question:", "assumption:") is a text prefix in the title. It could be a tag, which would also allow grouping.
- **Conversations** (`09-conversations.jpg`): overlaps with the Chat list. The search box has no label or placeholder.
- **Claude** (`10-claude.jpg`): a settings table of entity IDs, then a list of reviews that repeat nearly the same text.
- **Settings** (`11-settings-menu.jpg`, `12-settings-form.jpg`): HA's options flow, reached by the panel's cog, which leaves the panel. A flat menu of 12 items (Tank, Tap water, Products, Contents, Reminders, Rules and status, Claude, Camera, four light actions). Each item opens a long one-column form in a modal. You cannot see the current values without opening a form, and saving drops you back out of the panel.
