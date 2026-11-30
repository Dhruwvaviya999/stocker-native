/** @type {import('tailwindcss').Config} */

// Semantic colours are driven by CSS variables declared in `global.css`.
// Components must only ever reference these semantic names (bg-surface,
// text-muted, border-border, ...) so that light/dark themes and any future
// re-skin are a single-file change.
const semantic = (name) => `rgb(var(--color-${name}) / <alpha-value>)`;

module.exports = {
  darkMode: 'class',
  content: [
    './app/**/*.{js,jsx,ts,tsx}',
    './components/**/*.{js,jsx,ts,tsx}',
    './features/**/*.{js,jsx,ts,tsx}',
  ],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        background: semantic('background'),
        surface: semantic('surface'),
        'surface-secondary': semantic('surface-secondary'),
        foreground: semantic('foreground'),
        muted: semantic('muted'),
        subtle: semantic('subtle'),
        border: semantic('border'),
        'border-strong': semantic('border-strong'),
        scrim: semantic('scrim'),
        primary: {
          DEFAULT: semantic('primary'),
          foreground: semantic('primary-foreground'),
          subtle: semantic('primary-subtle'),
          pressed: semantic('primary-pressed'),
        },
        info: {
          DEFAULT: semantic('info'),
          foreground: semantic('info-foreground'),
          subtle: semantic('info-subtle'),
        },
        success: {
          DEFAULT: semantic('success'),
          foreground: semantic('success-foreground'),
          subtle: semantic('success-subtle'),
        },
        warning: {
          DEFAULT: semantic('warning'),
          foreground: semantic('warning-foreground'),
          subtle: semantic('warning-subtle'),
        },
        destructive: {
          DEFAULT: semantic('destructive'),
          foreground: semantic('destructive-foreground'),
          subtle: semantic('destructive-subtle'),
          pressed: semantic('destructive-pressed'),
        },
      },
      // 4pt base grid. Tailwind's default scale is already 4pt-based; we only
      // add the few semantic aliases the design system relies on.
      spacing: {
        gutter: '16px',
        'gutter-lg': '20px',
        'touch-min': '44px',
      },
      // The Material 3 shape scale: extra-small, small, medium, large,
      // extra-large. `rounded-full` is M3's "full" (pill). See the Radius
      // section of docs/design-system.md for which component takes which.
      borderRadius: {
        xs: '4px',
        sm: '8px',
        md: '12px',
        lg: '16px',
        xl: '28px',
      },
      fontSize: {
        // [size, lineHeight] — a deliberately small, readable type ramp.
        display: ['28px', '34px'],
        title: ['22px', '28px'],
        heading: ['17px', '22px'],
        body: ['15px', '21px'],
        'body-sm': ['14px', '20px'],
        label: ['13px', '16px'],
        caption: ['12px', '16px'],
      },
    },
  },
  plugins: [],
};
