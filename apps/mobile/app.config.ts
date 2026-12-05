import type { ConfigContext, ExpoConfig } from 'expo/config';

/*
 * app.json is the app. This file only adds the development variant: the dev
 * client gets its own package id, name and link scheme, so it installs next to
 * the live APK and a dev-server QR code (`pnpm dev:mobile:client`, which passes
 * `--scheme stocker-dev`) opens it instead of the live app. `pnpm dev:mobile`
 * serves Expo Go instead and needs no build. Every other build,
 * and every EAS Update, uses app.json unchanged.
 *
 * Build the dev client with APP_VARIANT set on your machine (PowerShell):
 *   $env:APP_VARIANT="development"; eas build --profile development --platform android
 * EAS_BUILD_PROFILE exists only on the EAS server, so without APP_VARIANT the
 * local and server configs differ and the build stops with a runtime version
 * mismatch.
 *
 * The variant is not set in eas.json or the app's package.json scripts: both
 * feed the fingerprint runtime version, and changing either would cut the
 * installed live APKs off from EAS Updates.
 */
const isDevVariant =
  process.env.APP_VARIANT === 'development' || process.env.EAS_BUILD_PROFILE === 'development';

export default ({ config }: ConfigContext): ExpoConfig => {
  const app = config as ExpoConfig;
  if (!isDevVariant) return app;

  return {
    ...app,
    name: 'Stocker Dev',
    scheme: 'stocker-dev',
    ios: { ...app.ios, bundleIdentifier: 'com.stocker.app.dev' },
    android: { ...app.android, package: 'com.stocker.app.dev' },
  };
};
