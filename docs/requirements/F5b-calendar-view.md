# F5b: calendar view for Dates

**Status:** APPROVED by the owner on 2026-12-22 (own build, month and year views, no new packages)

Follow-up to F5. Web only. No API, schema or package change.

## Idea

The dates come out of the reader's own contracts, are all-day, and are often months apart. So this is not a
meeting planner. It answers "when does something need me?" and shows the proof.

Two things carry the design; everything else stays quiet:

1. **Zoom.** Year and month are one object at two distances. Choosing a small month grows it into the full grid;
   "Year" shrinks it back into its place.
2. **The highlighted date.** Opening an event shows the document's own sentence in Literata, and the date in it is
   swiped with the peach highlighter that DocLens already uses in PDFs.

## Rules of taste

- Existing tokens and fonts only. No gradients, glow, new shadows, emoji, all-caps labels, or a legend box.
- One surface: the grid is a single sheet with hairlines, not 42 cards.
- Events are highlighter marks: square-ish (4px radius), soft fill, 3px left rule in the type colour, title in
  the foreground colour. Not pills. The type is also in the accessible name and the card, never colour alone.
- Type colours: renewal `verified`, expiry `warn`, payment `chart-4`, notice `brand`, other `muted-foreground`.
- Today: the number in a filled `brand-strong` circle, the only solid red in the grid.
- Past events: muted, no strike-through (a passed date is not "done").
- Days outside the month: number only, muted; their events are not repeated.
- Tabular numerals. Month name 22px semibold, year beside it in regular muted weight.

## Layout

```
Dates                                    [List | Calendar]  [Add to calendar]
Renewals, expiries, ...

January 2027                         [Today] [Next date]  [<] [>]  [Month | Year]
--------------------------------------------------------------------------------
Sun     Mon     Tue     Wed     Thu     Fri     Sat
                                        1       2
3       4       5                 ...
                | Second premium
...
--------------------------------------------------------------------------------
No exact date  2      (existing rows, unchanged)
```

- Month: rows min 112px on desktop, 5 or 6 weeks as needed. Up to 2 events per day, then "2 more".
- Week starts by locale (`Intl.Locale().getWeekInfo`, fallback Sunday).
- Year: rolling 12 months from the shown month's January; 4 columns desktop, 3 tablet, 2 phone. A day with dates
  has a filled mark in its type colour; months without dates are quieter, not hidden. Each month states its count.
- Phone month: compact grid with up to 3 marks under the number. The chosen day's events are listed directly below;
  on open, the next upcoming day is chosen, so the list is never blank when dates exist.
- Empty month: one line in the grid header: "Nothing in March 2027. Next: 30 April 2027." The date is a button.
- Opens on the month of the next upcoming date, else the current month.
- View (list or calendar) is remembered in localStorage; list is the default.

## Event card

Desktop: popover anchored to the event. Phone: bottom sheet. Same content component.

```
30 April 2027                         in 129 days
Policy expires                        [Expiry]
"This policy starts on 1 April 2026 and expires on
 [30 April 2027] at midnight."
health-policy, page 1
[View source]                         [Open document]
```

"2 more" opens the same card with that day's events as a list; choosing one swaps the content in place, with Back.
"View source" opens the existing source panel. Focus returns to the event when either closes.

## Motion

- Month change: grid slides 24px in the direction of travel with a fade, 200ms, `cubic-bezier(0.2, 0, 0, 1)`.
  Fast repeated clicks never queue; the last one wins.
- Year to month: View Transitions API on the month (native; instant where unsupported), 280ms.
- Card: scale 0.98 to 1 from its anchor, 140ms; highlighter swipe 400ms once, after it opens.
- List/calendar switch: 150ms crossfade, no layout jump in the header.
- No entrance animation on load. Reduced motion: all instant.

## Accessibility

- Real table semantics with weekday headers. Events are buttons: "Expiry, Policy expires, 30 April 2027, health-policy".
- Arrow keys move by day and week, PageUp/PageDown by month, Home/End within the week; one tab stop for the grid.
- Month heading is a polite live region. Targets at least 24px, 44px on phone. AA contrast in both themes.

## Done when

- Date math is pure (UTC, no time zone shift) and checked: leap February, 6-week months, year edges, week starts.
- Screenshots reviewed at 1280, 768 and 360px, light and dark, with 0, 1, 2, 5 and 50 dates and long titles.
- Keyboard-only and reduced-motion runs pass; no console errors; no horizontal overflow; list view unchanged.
