# Design system

The vocabulary every Stocker screen is built from. Live examples are in the app
itself: **Settings → Components** (`app/(app)/(tabs)/design-system.tsx`), which
renders each primitive in the current theme rather than describing it.

---

## Colour

Semantic names only. **No screen contains a hex literal**, and the two that
look like exceptions are not: `OVERLAY_INK` is chrome sitting on a live camera
preview, where the surface behind it is neither theme (see
`features/scanner/overlay-ink.ts`).

| Group | Tokens |
| --- | --- |
| Surfaces | `background`, `surface`, `surface-secondary` |
| Ink | `foreground`, `muted`, `subtle` |
| Lines | `border`, `border-strong` |
| Overlay | `scrim` |
| Accents | `primary`, `info`, `success`, `warning`, `destructive` — each with `-foreground` and `-subtle`; `primary` and `destructive` also have `-pressed` |

Values live twice, deliberately: as CSS variables in `global.css` (what
NativeWind classes read) and as TypeScript in `constants/colors.ts` (for the
native props that cannot take a className — `ActivityIndicator.color`,
`StatusBar`, `selectionColor`, navigation themes). **Keep them in sync.**

`scripts/check-contrast.mjs` checks all 50 meaningful pairs against WCAG 2.1 AA
in both themes. It currently passes 50/50; run it after any palette change.

### Violet is the brand, never a status

`primary` is the brand violet (`#6B47BB` light, `#D0BCFF` dark): the action a
screen exists for, the active tab, links, selection. It is **never** used to
colour a state. A live, neutral state — an order placed, a sale confirmed, a
location — uses `info` (azure). The status hues are taken: green adds, red
removes or warns of danger, blue moves, amber needs attention. Violet is the
one hue left that none of them use, so the brand is never mistaken for a state.

### Material 3 colour

Every value is a Material 3 tone from an HCT tonal palette
(`@material/material-color-utilities`), so lightness steps are perceptually
even across hues. Accents are tone 40 in light and tone 80 in dark, with ink
at 100 / 20. `-pressed` is the M3 pressed state layer. Neutrals carry a faint
violet tint (hue 300, chroma 3). The `-subtle` fills are softer than M3
containers (chroma 22, primary 32) so a list full of status badges stays calm.
The full recipe is in the comment above `--color-primary` in `global.css`.

### Dark mode is designed, not inverted

Both palettes are authored. Dark accents are lighter, less saturated tones
(`primary` `#6B47BB` → `#D0BCFF`, `info` `#00639A` → `#96CCFF`), because a
saturated colour that reads as confident on white reads as a hole on
near-black. Solid fills take dark ink in dark mode.

---

## Type

Eight sizes, and that is the whole ramp. Each is a `[size, lineHeight]` pair in
`tailwind.config.js` and a `variant` on `<Text>`.

| Variant | Size / line | Used for |
| --- | --- | --- |
| `display` | 28 / 34 | one number a screen exists to show — a stock quantity |
| `title` | 22 / 28 | a screen title in a large header |
| `heading` | 17 / 22 | a card or section heading |
| `subheading` | — | a secondary heading inside a card |
| `body` | 15 / 21 | ordinary prose |
| `bodySm` | 14 / 20 | dense rows, secondary lines |
| `label` | 13 / 16 | form labels, small captions with weight |
| `caption` | 12 / 16 | metadata, timestamps, explanatory notes |

Tone is separate from size: `default`, `muted`, `subtle`, `primary`, `info`,
`success`, `warning`, `destructive`, `inverse`, `onDestructive`.

**Not every heading is large and bold.** A screen with three `display` figures
has no hierarchy at all.

---

## Spacing

A 4pt grid, plus three semantic aliases:

| Alias | Value | Meaning |
| --- | --- | --- |
| `gutter` | 16px | the screen's horizontal margin |
| `gutter-lg` | 20px | a dialog or sheet's inner margin |
| `touch-min` | 44px | the smallest a tappable control may be |

Vertical rhythm is `gap-2` (8) inside a group, `gap-3`/`gap-4` between groups,
`gap-6` between sections. There are no 13s, 17s or 23s.

---

## Radius

The Material 3 shape scale. Each component takes the corner its M3
counterpart uses, so shape tells you what a thing is before you read it.

| Token | Value | M3 name | Used on |
| --- | --- | --- | --- |
| `xs` | 4 | extra small | text fields and the pickers that look like them, toasts, skeleton text bars |
| `sm` | 8 | small | chips (filters and option choices), thumbnails |
| `md` | 12 | medium | cards, notices, bordered list boxes, picker rows, product images |
| `lg` | 16 | large | reserved (M3 uses it for FABs and side sheets) |
| `xl` | 28 | extra large | dialogs, the top corners of bottom sheets |
| `full` | pill | full | buttons, icon buttons, search, segmented choices, badges, avatars, the active-tab pill |

**Pills mean "press me" or "one of these".** Every button and icon button is a
pill, and so is a segmented choice (equal-width options in a row, e.g. the
transfer direction). **Chips are not pills**: a row of 8px filter chips never
reads as a row of buttons. The text input's focus ring is `rounded-[6px]`, the
4px field plus the 2px ring, so the two curves stay concentric.

---

## Elevation

Used sparingly and on purpose: bottom sheets, dialogs and the offline banner.
**Cards are flat** — a list of twelve shadowed cards is visual noise that makes
the one card that matters no easier to find.

---

## Icons

Ionicons, outline style, throughout. No emoji, no second icon set, no ad-hoc
SVG. Sizes: 16 (inline), 18–20 (row and button), 22–26 (empty states, dialogs).

Every icon-only control has an `accessibilityLabel` and a 44pt target — use
`IconButton`, which enforces both.

---

## Buttons

Five variants, three sizes, one component (`components/ui/button.tsx`).

| Variant | For |
| --- | --- |
| `primary` | the one action a screen exists for |
| `secondary` | a supporting action of equal weight |
| `outline` | an alternative that is not the expected path |
| `ghost` | dismissal, cancellation, tertiary navigation |
| `destructive` | removes, cancels or reverses something |

`destructive` is **tinted, not solid** (red ink on `destructive-subtle` with a
red hairline). The brand accent is red too, so a solid red "Delete" would be
indistinguishable from a solid red "Save"; the fill style carries the
difference.

**Loading behaviour is part of the component**, not of each screen: `loading`
disables the button, announces `busy` to assistive technology, and keeps the
label mounted so the width does not jump. Every mutation button uses it.

---

## Status semantics

The same five tones carry every status in the app. A status that means the same
thing in two domains looks the same in both — a purchase order and a sale both
start as `DRAFT`, and moving between those screens should not require relearning
a colour.

| Meaning | Tone | Statuses |
| --- | --- | --- |
| Draft, not yet committed | `neutral` | `DRAFT` |
| A live commitment | `info` | `PENDING`, `CONFIRMED` |
| Needs attention | `warning` | `PARTIALLY_RECEIVED`, `LOW`, `RETURNED` |
| Complete | `success` | `RECEIVED`, `FULFILLED`, `NORMAL` |
| Undone or empty | `destructive` | `CANCELLED`, `OUT_OF_STOCK` |

**The words carry the status; the tone reinforces it.** Nothing in this app is
distinguishable by colour alone.

`NORMAL` stock is deliberately not badged in a list — the absence of a badge is
the clearest possible "nothing to see here", and a badge on every healthy row
would bury the rows that need somebody.

---

## Formatting

One layer, `lib/format`, for everything a person reads that is not prose.

| Function | Output |
| --- | --- |
| `formatPaise` | `₹4,999` / `₹199.50` — whole rupees drop the decimals |
| `paiseToInput` / `inputToPaise` | round-trip through a text field without float drift |
| `formatDate` | `28 Aug 2026` — documents, where the year matters |
| `formatDateTime` | `28 Aug, 14:32` — records where the hour is part of the fact |
| `formatTime` | `14:32` — a row under a dated heading |
| `formatShortDate` | `28 Aug` |
| `formatDayHeading` | `Today` / `Yesterday` / `28 Aug 2026` |
| `formatRelativeTime` | `now` / `5m` / `3h` / `2d`, then a date |
| `formatQuantity` | `1 unit` / `12 units` |
| `formatProgress` | `3 of 10 units` |
| `formatCount` | `1,24,000` — Indian grouping |

Two rules behind it:

- **Relative for recent, absolute for the record.** "2h ago" belongs on a feed
  somebody is scanning. It does not belong on a purchase order, which is read
  against paperwork months later.
- **The device decides the format.** Every function passes `undefined` as the
  locale. The API speaks UTC ISO-8601; conversion happens at the edge.

---

## Lists

Standard shape: a virtualised `FlatList`, a memoised row component, a stable
`keyExtractor`, and a `ListEmptyComponent` that distinguishes *nothing yet* from
*nothing matching*.

While loading, a **`ListSkeleton`** — the shape of the rows that are coming, not
a spinner in the middle of an empty area. It announces itself as a
`progressbar` with the same label the spinner used, and hides its placeholder
bars from assistive technology.

Detail screens keep `LoadingState`: a detail is one object, not a repeating
shape, so there is nothing honest to draw ahead of it.

---

## States

| State | Component | Rule |
| --- | --- | --- |
| Loading a list | `ListSkeleton` | draw the shape, not a spinner |
| Loading a detail | `LoadingState` | with a label saying what |
| Nothing yet | `EmptyState` | plus a permission-gated next action where one exists |
| Nothing matching | `EmptyState` | different copy, and a way to clear the filters |
| Failed | `ErrorState` | a human message and a retry — never a raw framework error |
| Offline, nothing cached | `OfflineEmptyState` | not an error; a network fact |
| Showing cached data | `StaleNotice` | says how old it is rather than hiding it |
| Result unknown | `UnknownResultNotice` | neither success nor failure is claimed |
| Done, otherwise silent | `useToast().success` | a save that navigates away, a status change; not for flows that end on a result screen, never for form errors |

---

## Overlays

- **`Modal`** — a centred dialog for a focused task with its own footer actions.
- **`BottomSheet`** — pickers and editors; keyboard-aware, safe-area aware.
- **`ConfirmDialog`** — stands between a tap and something not easily undone.

`ConfirmDialog` requires a `description`, not just a title: "Are you sure?"
moves a decision without informing it. The backdrop does not dismiss it — a
stray tap outside is the same accident the dialog exists to prevent — while the
close button and the Android back button both cancel.

It is used for cancelling a sale or an order, removing a member, and
deactivating a product, supplier or customer. **Not** for ordinary saves: a
dialog on every action teaches people to dismiss dialogs.

Avoid stacking. One overlay at a time.

---

## Motion

Fast, subtle, and never required to understand anything. `Skeleton` reads the
platform's reduce-motion setting and stays still when it is on.

---

## Accessibility

- Every interactive control has a role and an accessible name.
- Nothing is distinguishable by colour alone.
- Touch targets are at least 44pt (`min-h-touch-min`).
- Decorative icons are hidden from the accessibility tree.
- A row that reads as one thing is labelled as one thing, rather than being
  announced as four loose text nodes.
