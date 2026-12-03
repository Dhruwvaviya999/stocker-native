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
| Surfaces | `background`, `surface`, `surface-secondary`, and `inverse-surface` with its `inverse-foreground` ink (the snackbar) |
| Ink | `foreground`, `muted`, `subtle` |
| Lines | `border`, `border-strong` |
| Overlay | `scrim` |
| Accents | `primary`, `info`, `success`, `warning`, `destructive` — each with `-foreground` and `-subtle`; `primary` and `destructive` also have `-pressed`, and `primary` has `-subtle-foreground`, the ink on its tonal fill |

Values live twice, deliberately: as CSS variables in `global.css` (what
NativeWind classes read) and as TypeScript in `constants/colors.ts` (for the
native props that cannot take a className — `ActivityIndicator.color`,
`StatusBar`, `selectionColor`, navigation themes). **Keep them in sync.**

`scripts/check-contrast.mjs` checks all 62 meaningful pairs against WCAG 2.1 AA
in both themes, pressed states among them: the destructive button's pressed
tint on iOS and web, and the label under the Android ripple on the destructive
button, the solid primary button and the tonal primary fill. It currently
passes 62/62; run it after any palette change.

### Ink is the brand, never a status

`primary` is neutral ink (`#1B1B1B` light, `#E2E2E2` dark): the action a
screen exists for, the active tab, links, selection. It is **never** used to
colour a state, and never as a data colour. A live, neutral state — an order
placed, a sale confirmed, a location — uses `info` (azure). So do transfers
(their icon, and the quantity on a transfer row or line) and chart data: a
chart's main series is `info`, and a comparison series beside it is neutral
(`border-strong`). A transfer's number is `info` only on the stock form's
Recorded screen; the transfer list and the transfer's own header show it in
default ink. The status hues are taken: green adds, red removes or warns
of danger, blue moves, amber needs attention. The brand carries no hue at all, so any colour on
screen is a state and never an action.

### Two palettes, one rule

Settings offers Monochrome (the default, above) and Phone theme: the phone's
Material You accent, Android 12 and newer, read by `modules/material-you` and
run through the same token recipe in `lib/theme/dynamic-palette.ts`. Only the
accent and the neutrals follow the wallpaper; the status colours are copied from
the static palette, so a badge means the same thing under every wallpaper. The
palette and the light/dark choice are independent. The dynamic palette is
audited by `dynamic-palette.spec.ts` over the whole hue wheel, with the same
pairs as the static one.

### Material 3 colour

Every value is a Material 3 tone from an HCT tonal palette
(`@material/material-color-utilities`), so lightness steps are perceptually
even across hues. Accents are tone 40 in light and tone 80 in dark, with ink
at 100 / 20. `-pressed` is the M3 pressed state layer (10% of the ink over
the fill). `primary-subtle-foreground` is M3's on-primary-container: the
primary palette at tone 10 in light and 90 in dark. Neutrals are pure grey
(chroma 0), and so is `primary`: tone 10 / 90, its tonal fill tone 85 / 30. The `-subtle` fills are softer than M3
containers (chroma 22) so a list full of status badges stays calm.
The full recipe is in the comment above `--color-primary` in `global.css`.

### Dark mode is designed, not inverted

Both palettes are authored. Dark accents are lighter, less saturated tones
(`primary` `#1B1B1B` → `#E2E2E2`, `info` `#00639A` → `#96CCFF`), because a
saturated colour that reads as confident on white reads as a hole on
near-black. Solid fills take dark ink in dark mode.

---

## Type

The Material 3 type scale. Eight steps, each a `variant` on `<Text>` and a
size, line height and letter spacing in `tailwind.config.js` (mirrored in
`constants/theme.ts` for native props). The names are the app's; the M3 role
each one is follows. The font is the system's: Roboto on Android, SF on iOS.

| Variant | M3 role | Size / line | Weight | Used for |
| --- | --- | --- | --- | --- |
| `display` | Headline Medium | 28 / 36 | 400 | a screen title in a large header (the tabs) or on Login and Choose a company; one number a screen exists to show — a stock quantity |
| `title` | Title Large | 22 / 28 | 400 | a screen title in a compact header (pushed screens); the figure in a card or row |
| `heading` | Title Medium | 16 / 24 | 500 | a card or section heading |
| `subheading` | Title Small | 14 / 20 | 500 | a secondary heading inside a card |
| `body` | Body Large | 16 / 24 | 400 | ordinary prose, field values |
| `bodySm` | Body Medium | 14 / 20 | 400 | dense rows, secondary lines |
| `label` | Label Large | 14 / 20 | 500 | button labels, chips, small captions with weight |
| `caption` | Body Small | 12 / 16 | 400 | metadata, timestamps, explanatory notes |

Tab labels use M3 Label Medium (12 / 16, 500). Tone is separate from size:
`default`, `muted`, `subtle`, `primary`, `info`, `success`, `warning`,
`destructive`, `inverse`, `onPrimarySubtle`, `onDestructive`. `primary` text is
never a value: a transfer quantity is `info`. On the tonal primary fill (the
FAB, selected chips and segments) text and icons are `onPrimarySubtle`, not
`primary`.

**Not every heading is large and bold.** A screen with three `display` figures
has no hierarchy at all. Weights beyond the scale's are a deliberate `weight`.

---

## Text fields and date picking

**`TextInput` is the M3 outlined text field**: a 56px box with a 1px outline,
the label resting inside it and floating onto the outline when the field is
focused or holds a value. Focus thickens the outline to 2px `primary` without
moving anything; an error makes the outline, label and supporting text
`destructive`. A `prefix` ("₹") appears once the label has floated. Hint and
error sit below as M3 supporting text (from `Field`, 4px under the field,
aligned with its content). The frame itself is `FieldFrame`, and the pickers
that open a list (category, brand, supplier, customer) render their value in
the same frame with a chevron, so a form reads as one set of fields.

**The notch.** The floating label hides the outline under it with its own
background, painted in the colour of whatever the field sits on. Screens are
`background`; `Card`, `Modal` and `BottomSheet` tell the fields inside them
through `SurfaceProvider` (`useSurface`), so a form never has to say where it
lives. Wrap any new tinted container in a `SurfaceProvider`.

**Dates are picked, never typed.** `DateRangeCalendar` is the M3 range picker:
a month grid where the first tap picks the first day and the second the last,
the days between sit on a tonal band, today is outlined and days after
`maxDate` are disabled. Every day is a button named with its full date.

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

Those `gap-*` sizes are web pixels. Tailwind's spacing scale is rem-based, and
NativeWind inlines `rem` as 14px on iOS and Android (16px on web), so on a phone
every rem spacing class is 14/16 of its web size: `gap-2` is 7pt there and 8px
on web, `p-4` is 14pt and 16px. Radius, type and the three aliases above are px,
so they are exact everywhere. Where two measurements must line up, use a px
value (`gap-[8px]`) rather than a rem class.

---

## Radius

The Material 3 shape scale. Each component takes the corner its M3
counterpart uses, so shape tells you what a thing is before you read it.

| Token | Value | M3 name | Used on |
| --- | --- | --- | --- |
| `xs` | 4 | extra small | text fields and pickers, the snackbar, skeleton text bars |
| `sm` | 8 | small | chips (filters and option choices), thumbnails |
| `md` | 12 | medium | cards, notices, bordered list boxes, picker rows, product images |
| `lg` | 16 | large | the floating action button |
| `xl` | 28 | extra large | dialogs, the top corners of bottom sheets |
| `full` | pill | full | buttons, icon buttons, search, segmented choices, badges, avatars, the active-tab pill |

**Pills mean "press me" or "one of these".** Every button and icon button is a
pill, and so is a segmented choice (equal-width options in a row, e.g. the
transfer direction). **Chips are not pills**: a row of 8px filter chips never
reads as a row of buttons. A text field's outline has 4px corners, drawn as a
layer under the content so going from the 1px line to the 2px focus stroke
never shifts anything, and an error makes the outline `destructive`, focused
or not.

---

## Elevation

Used sparingly and on purpose, for the two things that float over the content:
the floating action button and the snackbar. Bottom sheets and dialogs sit on a
scrim instead, and the offline banner is a band in the layout, not a layer.
**Cards are flat** — a list of twelve shadowed cards is visual noise that makes
the one card that matters no easier to find.

The one allowed exception is the KPI tile (`Card variant="elevated"`) on the
dashboard and the reports: a handful of headline figures, not a list.

---

## Icons

Ionicons, outline style, throughout. No emoji, no second icon set, no ad-hoc
SVG. Sizes: 16 (inline), 18–20 (row and button), 22–26 (empty states, dialogs,
the FAB).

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
red hairline). A destructive action must never out-shout the action the screen
exists for, so the difference is carried by the shape of the fill, not only by
its hue. Pressed on iOS and web, its fill is `destructive/15`, which keeps the
label at AA 4.5:1 over both the page background and a card in both themes;
`scripts/check-contrast.mjs` reads that opacity from `button.tsx` and checks it.

**Loading behaviour is part of the component**, not of each screen: `loading`
disables the button, announces `busy` to assistive technology, and keeps the
label mounted so the width does not jump. Every mutation button uses it.

---

## Pressed state

Every tap answers. `Pressable` from `@/components/ui` wraps React Native's and
adds the Material 3 ripple on Android, drawn in the content colour of the
surface at 10% (M3's pressed state layer): `primaryForeground` on a solid
primary fill, `primarySubtleForeground` on the tonal one (selected chips and
segments, the FAB), `primary` on a ghost button, `destructive` on a destructive
control, and the default `foreground` on plain surfaces. Scrims and backdrops pass `ripple="none"`: they dismiss
rather than act. Camera chrome uses `OVERLAY_RIPPLE`, white, because the scrim
behind it does not flip with the theme.

The ripple eats into the label's contrast while it lasts, so
`check-contrast.mjs` checks the label under it on the destructive button, the
solid primary button and the tonal primary fill (12% put the destructive label
at 4.45:1). The tonal fill is why its label is `primary-subtle-foreground`:
`primary` there was 5.00:1 at rest and 4.38:1 under the ripple in light (5.46
and 4.44 in dark). The on-container ink is 13.29:1 and 10.74:1 in light, 7.20:1
and 5.63:1 in dark.

On Android the wrapper also does three things for you:

- **Rounded corners clip the ripple.** React Native draws the ripple as a
  rectangle, so a view with a `rounded-*` class gets `overflow: hidden` and a
  foreground ripple, which the corner clip applies to. Don't give such a view
  children that deliberately hang over its edge.
- **The ripple is the pressed state.** `active:` classes are dropped while a
  ripple is drawn, so the state layer is not painted twice. iOS and web have no
  ripple; there the `active:` classes are the pressed state.
- **A 100 ms press delay** (Android's tap timeout), so a touch that starts a
  scroll does not flash a ripple on the row under the finger.

On web it does one: **`hitSlop` works there too.** react-native-web ignores the
prop, so the wrapper draws it as an invisible box reaching that far past each
edge, and a click on the box presses the control. A 28px icon button is a 44px
target on every platform, and nothing visible changes.

Importing `Pressable` from `react-native` anywhere else is an error: ESLint
flags it, and `components/pressable-guard.spec.ts` checks it from the tests.

---

## Chips and segmented buttons

Two controls, two jobs:

| Control | For | Example |
| --- | --- | --- |
| `Chip` | filters that can be switched off again (none selected is a valid state, even when only one can be on), or one-of-a-set picks inside a form (`role="radio"`) | stock state, order status, supplier status, product unit |
| `SegmentedButtons` | exactly one of two to five options, always one selected, that switches a view or sets a value | All / Active / Inactive, transfer direction, report sort and grouping |

Both follow M3: a **chip** is at least 32px tall with 8px corners; 6px of slop
above and below makes its touch target 44px on iOS and Android. It sits in its
own 44px box so the slop has room in any row (a scroll view cuts a touch area
off at its own bounds). A chip is outlined when off and tonal with a leading
checkmark when on. **Segmented buttons** are one pill-shaped outline split
into segments, equal widths by default (`width="hug"` sizes them to their
labels, for compact slots); the selected one is tonal, with a checkmark when
there are three segments or fewer. Neither has a line limit or a fixed height,
so labels wrap and grow with the system text size rather than being cut off.
Selection is always announced (`selected`, and `checked` for radios), never
shown in colour alone.

---

## Switches and radios

Both are the M3 controls, drawn by us, never the platform's own (Android's
native `Switch` is the M2 thumb-on-a-line).

- **`ToggleRow`** — a setting that is on or off: a label and the M3 switch
  (52 x 32 track, the handle grows from 16 to 24 with a check when on). The
  whole row is the `switch`, so the label is a target and a screen reader
  reads it once. `Switch` is the bare control for a row we do not own.
- **`RadioMark`** — the 20px radio of a one-of-N list in a sheet (theme, role,
  sort, a picker's options). It leads the row; the row is the `radio`. The
  selected row is not tinted or bolded, the filled dot says it.

---

## App bars and search

- **Top app bar** (`Header`): no divider. Space, not a hairline, separates it
  from the content, so a search bar under it never meets a line.
- **Navigation bar** (the tabs): 80dp, 24px icons, a 32px tall active pill,
  64 wide where it fits and narrower on a 360dp phone with six tabs. No divider.
- **Search bar** (`SearchInput`): the 56px M3 pill on `surface-secondary`, with
  a 24px leading search icon and a clear button once there is text. A list with
  filters puts its filter icon at the bar's end (`filter`), with the count of
  filters on; the filters themselves open in a sheet, so no chip rows sit
  between the bar and the list.

---

## Floating action button

A list screen's one create action (New product, New order, New sale, New
customer, New supplier, New transfer, New category, New brand, Create user) is
a `Fab`: the M3 extended FAB, tonal, bottom right, with its label, so it reads
as an action rather than a bare plus.
Render it as the last child of the screen's root view, pass `aboveTabBar` on a
tab screen, and add `FAB_CLEARANCE` to the list's bottom padding so the last
row can scroll clear of it. Show it only to roles that may create (the screen's
`canCreate`). It hides while the keyboard is up.

The FAB sits in a layer that starts just below the top of the screen, so screen
readers reach it right after the header and before the list. Empty states on
these screens do not repeat the create action; the FAB is always there.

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
| Needs attention | `warning` | `PARTIAL`, `LOW`, `RETURNED` |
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

**Rows on the Inventory tab** carry compact + / − quick actions (Stock in over
Stock out) beside the quantity, each shown only to callers who hold that
permission and never on a row whose variant has left the catalog. They are
outline `IconButton`s at the `xs` size: 28px circles 16px apart, each a 44pt
touch target on every platform (on web, `Pressable` draws the slop that
react-native-web ignores). The row and each action name the item, its variant (size,
colour and size type, or the SKU when it has neither) and the location: "Stock
in, Nike Air Max, size 9, Black, BIG at Shop".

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

**Toasts** are the M3 snackbar: one or two lines on the inverse surface
(`inverse-surface`, dark in the light theme and light in the dark one), 4px
corners, no status icon, at the bottom of the screen above the safe area (and
above the keyboard on iOS). A FAB on the screen moves up out of its way and back
down when it goes. One at a time: a new one replaces the last. It dismisses
itself after 4 s, M3's shortest (a replacement gets its own full 4 s), and a
tap dismisses it sooner. Screen readers hear it once: a one-shot announcement
on iOS and Android (queued on iOS, so the next screen being read does not cut
it off), and a polite live region on web.

---

## Overlays

- **`Modal`** — the M3 dialog: 28px corners, a Title Large heading, actions
  under the content with no divider.
- **`BottomSheet`** — pickers, filters and editors. The M3 modal bottom sheet.
- **`ConfirmDialog`** — stands between a tap and something not easily undone.

`BottomSheet` follows the finger: drag the handle or the content to move it,
flick or drag it down to dismiss, and the scrim fades with it. It sizes itself
to its content, up to just below the status bar, then scrolls inside, so its
children never scroll on their own (no `ScrollView` or `FlatList` in a sheet).
A tap on the scrim, the Android back button and the parent setting `visible`
to false all close it with the same animation. Built on `@gorhom/bottom-sheet`.

Sheets and dialogs are drawn by `OverlayHost` at the root, in the app's own
window, not in a native modal: Android reports the keyboard only for the app's
window, so a field in a modal window of its own ended up under the keyboard.
On Android, `KeyboardRoom` at the root shrinks the whole app to the space above
the keyboard, the resize edge to edge took away: screens, sheets and dialogs all
fit above it, and a scroll view brings the field being typed in into view. The
tab bar steps aside while typing. On iOS screens avoid the keyboard themselves
(`Screen`), a sheet rises with it (`SheetTextInput`), and a dialog centres above
it. While
one is open the screens below are hidden from screen readers, and the Android
back button (Escape on web) closes it.

`ConfirmDialog` requires a `description`, not just a title: "Are you sure?"
moves a decision without informing it. The backdrop does not dismiss it — a
stray tap outside is the same accident the dialog exists to prevent — while its
cancel button and the Android back button both cancel (so does Escape on web).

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
- Touch targets are at least 44pt (`min-h-touch-min`). A smaller control may
  get there through `hitSlop`, on web too: `Pressable` draws the slop there,
  because react-native-web ignores the prop.
- Decorative icons are hidden from the accessibility tree.
- A row or card that reads as one thing is one element (pressable, or
  `accessible`) labelled as one thing, rather than being announced as four
  loose text nodes.
