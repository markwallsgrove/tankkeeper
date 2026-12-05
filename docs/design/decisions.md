# Design decisions

Settled while defining the design philosophy. Review notes: [current/README.md](current/README.md).

## Round 1

1. **Main job**: a daily check first ("is the tank OK, what do I do today, how are the trends?"). Records sit one step away.
2. **Devices**: phone and desktop are equal. Layouts must work at both sizes.
3. **Look**: HA-native base (HA theme variables, light and dark) with a light TankKeeper accent: water tones and its own type scale.
4. **Density**: calm on daily areas (Overview, Plan), dense on record areas (Log, Products). Owner-configurable per area: [#61](https://github.com/markwallsgrove/tankkeeper/issues/61).
5. **Navigation**: free to change. The ten flat tabs can be regrouped, merged or removed.
6. **Overview**: only what changes day to day: status, today, waiting for you, trends, latest photo. Tank, Water, Light and Rule limits move off it.
7. **Internals**: entity IDs, file paths and raw URLs are hidden behind friendly names and links. Raw values stay in a details view.
8. **References**: Apple Health and HA's Energy dashboard: big glanceable numbers, clear status colour, detail on tap. More icons.
9. **Settings**: move into the panel as a setup area that shows current values and edits them in place. HA's options flow stays for first-time setup only.

## Round 2

10. **Areas**: five instead of ten tabs.
    - **Today**: status, tasks, waiting, trends, photo.
    - **Plan**: week and upcoming.
    - **Log**: everything recorded.
    - **Tank**: contents, products, lights, water, rules, camera; holds the settings.
    - **Claude**: chat with past conversations merged in, decisions, notes, reviews.
11. **Nav position**: bottom bar with icon and label on phone; top tabs with icons on desktop.
12. **Trends on Today**: tiles with the latest value, status colour and sparkline. The full chart opens on tap.
13. **Status**: OK green, Watch amber, Act red. Always with an icon and a word, never colour alone. The status card is tinted in its colour.
14. **Icons**: Material Design Icons, outlined, everywhere: nav, section headers, task and log types, product and content types.
15. **Row actions**: only the primary action shows. Edit, history and delete sit in a `⋮` menu. Delete always asks to confirm.
16. **Dates**: relative and friendly ("Today 12:00", "Tue 2 Dec", "3 days ago"), always 24-hour. The exact time shows on hover or long-press.
17. **Long AI text**: a one-line summary with "Read more". Each part of the camera analysis (Water, Algae, Plants, Water level) is a row with an icon and status.

## Round 3

18. **Concepts**: three directions per area: A Calm cards, B Dashboard, C Timeline (one chronological stream for Today, Plan and Log). Each shown at phone and desktop width.
19. **Accent**: teal, about `#0f9fa8`, for selected nav. Links and primary buttons use a darker teal, so white text on them passes WCAG AA.
20. **Type**: HA's theme font. Scale: 28 page title, 20 section, 16 body, 13 meta, 32–40 big numbers. Tabular numbers for values.
21. **Editing in Tank**: each settings group is a card with its current values. Edit turns it into a form in place (a full-screen sheet on phone), with Save and Cancel. One group at a time.
22. **Empty states**: an icon, one line on why it is empty, one action. Never full screen.

## Round 4

23. **Timeline images**: each action type has its own icon. An item that has an image in the system (a camera photo and its check, for example) shows the thumbnail in place of the icon. Photos are never attached to an action they did not record.

## Round 5: filter care

24. **Filters**: a tank has zero or more filters, in a Filters area on the Tank page next to Contents and Products. Each filter has inspect and service triggers; each medium, in flow order, has clean and replace triggers.
25. **Triggers**: every trigger has a due-after and a late-after day count, and each can be changed. Empty days take a general suggestion for the kind of media, marked as one; the maker's manual wins.
26. **Checks**: "Record filter care" ticks what was done, the flow at the outlet (normal, weaker, weak) and notes. It moves the dates and goes in the log.
27. **Today**: one card per filter with a date tile for the next job and a chip saying how far off it is, a summary beside it (jobs this week, next service, media, last flow), and a bar per other job with its due day, held jobs last. No plan tasks: the filter rule and this card are the reminders.

## Round 6: feeding

28. **Off until fish**: feeding reminders start off and turn on and off from the Feeding card. Off sends nothing and skips the feeding rule; the meals are kept.
29. **Timed from the light**: each meal is minutes after or before the light turns on or off, so changing the light moves the meals. Default: two meals, 30 minutes inside the light, Sunday a fast day.
30. **Each reminder asks what happened**: Fed, Food left or Skip, from the phone or the card. A meal recorded again replaces the answer.
31. **Too much food**: Watch only, from the nitrate slope since its last drop (not the raw value, as the tap water holds nitrate) and the meals with food left in 7 days. It suggests feeding less and never changes the amounts.
