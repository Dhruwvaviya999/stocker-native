import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

/**
 * The phone's Material You accent — Android's `system_accent1_500`, the
 * wallpaper-derived colour every Google app themes itself with.
 *
 * Android 12 and newer only. Everywhere else — iOS, older Android, Expo Go, a
 * build made before this module existed — the native module is absent and
 * every function here answers "no colour", so a caller falls back without
 * checking the platform itself.
 */
interface MaterialYouNativeModule {
  getSystemAccent(): string | null;
}

const HEX_COLOR = /^#[0-9A-F]{6}$/;

function loadNativeModule(): MaterialYouNativeModule | null {
  if (Platform.OS !== 'android') return null;
  try {
    return requireOptionalNativeModule<MaterialYouNativeModule>('MaterialYou');
  } catch {
    return null;
  }
}

const native = loadNativeModule();

/** `#RRGGBB` of the wallpaper accent, or null where the device has none. */
export function getSystemAccent(): string | null {
  if (native === null) return null;
  try {
    const value = native.getSystemAccent();
    if (typeof value !== 'string') return null;
    const hex = value.toUpperCase();
    return HEX_COLOR.test(hex) ? hex : null;
  } catch {
    return null;
  }
}
