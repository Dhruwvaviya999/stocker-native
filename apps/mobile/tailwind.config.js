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
        'inverse-surface': semantic('inverse-surface'),
        'inverse-foreground': semantic('inverse-foreground'),
        primary: {
          DEFAULT: semantic('primary'),
          foreground: semantic('primary-foreground'),
          subtle: semantic('primary-subtle'),
          'subtle-foreground': semantic('primary-subtle-foreground'),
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
      // 4pt base grid. Tailwind's default spacing scale is rem-based: 4pt steps on web,
      // where rem is 16px, but NativeWind inlines rem as 14px on iOS and Android, so on
      // a phone every rem class is 14/16 of its web size (`gap-2` is 7pt there, 8px on
      // web). These aliases are px, like the radius and type scales below, so they are
      // exact everywhere. We only add the few the design system relies on.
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
        // The Material 3 type scale: size, line height and tracking per role.
        // The names are the app's; the M3 role each one is sits beside it.
        display: ['28px', { lineHeight: '36px', letterSpacing: '0px' }], // Headline Medium
        title: ['22px', { lineHeight: '28px', letterSpacing: '0px' }], // Title Large
        heading: ['16px', { lineHeight: '24px', letterSpacing: '0.15px' }], // Title Medium
        subheading: ['14px', { lineHeight: '20px', letterSpacing: '0.1px' }], // Title Small
        body: ['16px', { lineHeight: '24px', letterSpacing: '0.5px' }], // Body Large
        'body-sm': ['14px', { lineHeight: '20px', letterSpacing: '0.25px' }], // Body Medium
        label: ['14px', { lineHeight: '20px', letterSpacing: '0.1px' }], // Label Large
        caption: ['12px', { lineHeight: '16px', letterSpacing: '0.4px' }], // Body Small
      },
    },
  },
  plugins: [],
};
