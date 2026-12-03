# Stocker brand assets

Source SVGs for the Stocker logo: an amber carton on an ink tile. Stock, at a glance.

| File | Use |
| --- | --- |
| `stocker-icon.svg` | App icon with the rounded tile. Splash, favicon, store listing. |
| `stocker-icon-square.svg` | Full-bleed tile for iOS, which masks the corners itself. Source of `images/icon.png`. |
| `stocker-icon-flat.svg` | Same icon on solid `#1B1B1B`, for print. |
| `stocker-icon-foreground.svg` | Android adaptive-icon foreground: the carton alone, in the 66/108 safe zone. Pairs with `images/android-icon-background.png`. |
| `stocker-mark.svg` | The carton in one colour (`currentColor`), faces by opacity. In-app headers, login screen. |
| `stocker-mark-mono.svg` | White carton on transparent, Android's themed-icon layer. |
| `stocker-wordmark.svg` | Icon + "Stocker" (Manrope 800, or the platform sans). |

Geometry is on a 100-unit grid: tile corner 22, carton 56 x 62 centred, corners rounded
by a 4-unit stroke. Colours: tile `#3B3B3B` to `#1B1B1B`, carton faces `#FFC97A` (top),
`#F2A33A` (left), `#C97A12` (right). The amber is the logo's own and is not an app token:
the app's `primary` is neutral ink, or the phone's Material You accent when the user
picks "Phone theme".

To regenerate the PNGs in `../images`, render each SVG with a browser at 1024 px
(the icon and the Android background opaque, the rest on a transparent ground).
