# Stocker brand assets

Source SVGs for the Stocker logo. The mark is a single rounded stroke that snakes
through three shelves: an "S" for Stocker, drawn like stock moving across shelves.

| File | Use |
| --- | --- |
| `stocker-icon.svg` | App icon (iOS, Android foreground, splash). Ink tile, white mark. |
| `stocker-icon-square.svg` | Full-bleed icon for iOS, which masks the corners itself. Source of `images/icon.png`. |
| `stocker-icon-flat.svg` | Same icon on solid `#1B1B1B`, for favicons and print. |
| `stocker-mark.svg` | Mark alone, `currentColor`: ink on light, white on dark. In-app headers, login screen. |
| `stocker-mark-mono.svg` | White mark on transparent, pre-scaled to the Android 66/108 safe zone. |
| `stocker-wordmark.svg` | Icon + "Stocker" (Manrope 800, or the platform sans). |
| `stocker-icon-alt-shoebox.svg` | Alternate concept, not in use. |

Geometry is on a 100-unit grid: tile corner 22, stroke 12, arc radius 13, mark 54 x 64.
Colours: brand ink `#1B1B1B`, gradient `#3B3B3B` to `#1B1B1B`, light surface `#F6F6F6`,
dark-mode mark `#E2E2E2`. The brand has no hue: colour in the app is reserved for
status, never for the mark.
