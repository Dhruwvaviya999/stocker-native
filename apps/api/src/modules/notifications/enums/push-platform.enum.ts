/**
 * Which client a push token came from.
 *
 * Recorded for diagnostics only — Expo's push service resolves the transport
 * itself from the token, so nothing branches on this. It is here because "a
 * user's Android device stopped receiving alerts" is a question somebody will
 * eventually ask, and the answer needs the platform.
 */
export enum PushPlatform {
  IOS = 'ios',
  ANDROID = 'android',
  WEB = 'web',
}
