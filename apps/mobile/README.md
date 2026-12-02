# @stocker/mobile

The Stocker inventory app — Expo / React Native client, built with expo-router and NativeWind.

It is the app company users (ADMIN, MANAGER, STAFF) run the shop with: catalog, inventory and
transfers between Shop and Godown, purchasing, sales, reports, notifications, the audit log and
company administration, plus the screens a SUPER_ADMIN uses to manage companies. Barcode
scanning, an offline banner and role-based permissions are built in. Tests run on Jest with
React Native Testing Library.

## Stack

| Concern      | Choice                                         |
| ------------ | ---------------------------------------------- |
| Runtime      | Expo SDK 57, React Native 0.86, React 19.2     |
| Navigation   | expo-router 57 (file-based, typed routes on)   |
| Styling      | NativeWind 4 + Tailwind 3, `darkMode: 'class'` |
| Server state | TanStack Query v5                              |
| Client state | Zustand v5                                     |
| Forms        | react-hook-form + zod v4                       |
| HTTP         | axios                                          |
| Icons        | `@expo/vector-icons` → `Ionicons`              |
| Camera       | `expo-camera` 57 (barcode scanning only)       |
| Language     | TypeScript 6, strict                           |

`expo-camera` is the **only** native module added for scanning, and it is reached through
exactly one file — `features/scanner/camera.tsx`. Everything above that boundary depends on the
app's own `NormalizedBarcode` type, which is what makes the scanner testable without a camera
and replaceable without touching a business screen. Haptic feedback uses React Native's built-in
`Vibration` rather than a second dependency.

The React Compiler is **enabled** (`app.json` → `experiments.reactCompiler`). Do not add
`useCallback`, `useMemo`, or `React.memo` without a measured reason — the compiler handles
memoisation, and hand-written wrappers mostly add noise.

## Running it

Dependencies are installed once from the **repo root** (this is a pnpm workspace — do not run
`npm install` inside this folder):

```bash
pnpm install
```

Then start the dev server:

```bash
pnpm --filter @stocker/mobile start   # or, from the root: pnpm dev:mobile
```

Press `a` for an Android emulator, `i` for an iOS simulator, `w` for web, or scan the QR code
with Expo Go on a physical device.

Other scripts (run with `pnpm --filter @stocker/mobile <script>`):

| Script           | Does                                  |
| ---------------- | ------------------------------------- |
| `start`          | Start the Metro dev server            |
| `android`        | Start and open on an Android emulator |
| `ios`            | Start and open on an iOS simulator    |
| `web`            | Start and open in a browser           |
| `typecheck`      | `tsc --noEmit`                        |
| `lint`           | ESLint over the package               |
| `test`           | Jest, every spec                      |
| `check:contrast` | WCAG AA audit of the colour tokens    |
| `build`          | Export the web build to `dist/`       |

Formatting is repo-wide and runs from the root: `pnpm format` (or `pnpm format:check`).

## Environment

```bash
cp .env.example .env
```

`.env.example` documents every variable. The one you must set is `EXPO_PUBLIC_API_URL`, and its
correct value depends on where the app runs — `localhost` for an iOS simulator or web,
`10.0.2.2` for an Android emulator, your machine's LAN IP for a physical device. The file
explains why; read it before filing a "can't reach the API" bug.

Two things to remember:

- **`EXPO_PUBLIC_*` values are baked into the shipped bundle and are readable by anyone.** They
  are configuration, never secrets. Keys and tokens live server-side.
- Env values are inlined at bundle time, so **restart the dev server** after editing `.env`.

`.env` is ignored by the repo-root `.gitignore` (`.env` and `.env.*.local`), so it is never
committed; `.env.example` is the tracked template and must stay free of real values.

## Directory layout

```
app/          expo-router routes. File-based, so this tree IS the navigation graph.
              Route files default-export their screen component (the only place
              default exports are allowed). Keep screens thin: compose from
              features/ and components/, do not put business logic here.

components/   Shared, presentational, feature-agnostic UI. Split by role:
                ui/        Text, Button, IconButton, Card, Badge, Divider, Avatar,
                           Pressable, Chip, SegmentedButtons, Fab, ToggleRow,
                           Switch, RadioMark, ChoiceRow, SurfaceProvider
                form/      Field, FieldFrame, TextInput, SearchInput, FormField,
                           DateRangeCalendar
                layout/    Screen, Header
                feedback/  EmptyState, LoadingState, ErrorState, SuccessState,
                           Skeleton, ListSkeleton, ErrorBoundary, ToastProvider
                           and useToast, OfflineBanner, OfflineBannerHost,
                           OfflineEmptyState, StaleNotice, RefreshNotice,
                           UnknownResultNotice
                overlay/   Modal, BottomSheet, ConfirmDialog, OverlayHost
              Each folder has a barrel `index.ts` re-exporting its components and
              their prop types. Nothing here may know about a domain entity.

features/     Vertical slices, one folder per domain area. A slice owns its own
              components, hooks, and API calls, and exposes them through a barrel.
              Slices depend on components/, lib/, store/ and constants/, on the
              FOUNDATION slices below, and on each other only along the edges
              drawn under them.

                catalog/    products and variants. Everything sellable, orderable
                            or countable is one of its rows, so inventory, sales,
                            purchasing, reports, the scanner, the audit log and
                            notifications all read from it. It imports no slice.
                inventory/  stock positions, movements and transfers. Purchasing
                            and sales move stock with its location chips and
                            idempotency keys; reports read its locations and
                            movement types, and the scanner its positions.
                scanner/    barcode capture and resolution. Consumed by sales,
                            purchasing and the Inventory and Products tabs, always
                            through its barrel — never by importing the camera.

              The module graph is acyclic and stays that way (A <- B: B imports A):

                catalog        <-  inventory, scanner, purchasing, sales, reports,
                                   audit, notifications
                inventory      <-  scanner, purchasing, sales, reports
                scanner        <-  purchasing, sales
                reports        <-  purchasing, sales, inventory
                purchasing     <-  inventory
                notifications  <-  auth
                companies      <-  auth
                auth           <-  companies

              Three pairs of slices import each other: inventory and purchasing
              (the transfer form's VariantPicker), inventory and reports (a stock
              write invalidates the reports), and auth and companies. In each
              pair one side imports single modules, never the other's barrel:
              inventory takes `purchasing/variant-picker` and `reports/use-reports`,
              auth takes `companies/types`. Through the purchasing barrel, the
              transfer form would reach the receive, return and PO forms, which
              reach `inventory/` again: a require cycle at app start. `scanner/`
              imports `catalog/` (the one shared definition of a valid barcode)
              and `inventory/` (availability shown beside a scan result); neither
              imports `scanner/`, and neither may start to. `sales/` is imported
              by no other slice.

lib/          Cross-cutting infrastructure: the `cn` class merger, theming, env
              parsing, the HTTP client, the query client, token and session
              storage, network status, formatting, logging, the zod validation
              primitives and a few small hooks. No UI, no domain rules.

store/        Zustand stores for client state — the session and the active company
              as the UI renders them, and UI preferences. Tokens live in lib/auth;
              anything else the server owns belongs in TanStack Query, not here.

constants/    Design tokens in TypeScript, for native props and layout maths:
              colours and the spacing/radius/typography scales. They mirror
              `global.css` and `tailwind.config.js` (what the classes read);
              keep them in sync.

types/        Types shared beyond one slice: the API envelope (types, schemas and
              guards), mirrored from the backend and read by lib/api.
```

## Design system rules

The visual target is restrained business software — Linear or a Stripe dashboard, not a
colourful admin template. Borders and spacing carry the hierarchy; shadows barely feature, and
there are no gradients, decorative icons, or emoji in the UI.

Contributors must follow these:

1. **Semantic tokens only — never a raw hex value in a component.** Use `bg-surface`,
   `text-muted`, `border-border`, and so on. These map to CSS variables and swap for dark mode
   automatically; a hardcoded colour silently breaks theming. When a native prop needs a real
   colour value (`ActivityIndicator color`, `placeholderTextColor`, `selectionColor`, StatusBar,
   navigation themes), take it from `useThemeColors()` in `@/lib/theme` — never inline it.
2. **Use the 4pt spacing scale.** Tailwind's default spacing scale is rem-based: 4pt steps on
   web, where rem is 16px, but NativeWind inlines rem as 14px on iOS and Android, so on a phone
   every rem class is 14/16 of its web size (`gap-2` is 7pt there, 8px on web). Radius, type and
   the px aliases are exact everywhere. The standard screen gutter is 16px (`p-gutter`,
   `px-gutter`); `p-gutter-lg` is 20px. Where two sizes must line up on a phone, use a px value
   (`gap-[8px]`). Do not invent arbitrary offsets.
3. **44px minimum touch target** on anything interactive — `min-h-touch-min`, an explicit
   height, or a `hitSlop` that gets it there (on web too: `Pressable` from `@/components/ui`
   draws the slop, which react-native-web ignores). This is an accessibility floor, not a
   suggestion.
4. **Every interactive element needs an accessibility role and label**: `accessibilityRole`,
   plus an `accessibilityLabel` or readable text children, plus `accessibilityState` for
   disabled / busy / selected / checked. An icon-only control without a label is unusable with
   a screen reader.
5. **Pressed state must be visible.** Use `Pressable` and either NativeWind's `active:` variants
   or the `pressed` argument of the `className`/`style` callback.
6. **Compose classes with `cn`** from `@/lib/cn`: `cn(base, variantClass, className)`. Note that
   appending `className` last does **not** guarantee it wins — NativeWind resolves conflicting
   utilities by stylesheet order, not string order. So don't emit a utility callers are likely
   to override; expose a `variant`/`size` prop instead, and keep `className` for properties the
   base doesn't set (spacing, width, alignment).
7. **Use the accent colour sparingly** — primary actions, active states, links. Everything else
   stays neutral.
8. **React 19 conventions**: pass `ref` as an ordinary prop; do not use `React.forwardRef`.
9. **No `any`, no `@ts-ignore`.** `strict` is on, together with `noUncheckedIndexedAccess` and
   `noImplicitOverride`, so indexed access yields `T | undefined` — handle it rather than
   asserting it away.
10. Keep files small and single-purpose, use named exports (route files excepted), and give
    every exported component a typed props interface.

## Tooling

- **ESLint** — flat config in `eslint.config.js`, based on `eslint-config-expo/flat` with
  `eslint-config-prettier` last so formatting rules never conflict. Unused variables are an
  error unless prefixed `_`; `console.log` warns while `console.warn`/`console.error` are fine.
- **Prettier** — `.prettierrc`: single quotes, semicolons, 100-column width, trailing commas.
  `prettier-plugin-tailwindcss` sorts class strings into canonical Tailwind order, including
  those passed to `cn(...)`, so class ordering is never a review topic.
