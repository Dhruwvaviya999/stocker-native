/// <reference types="nativewind/types" />

/**
 * Declares the side-effect CSS import in `app/_layout.tsx`.
 *
 * Expo's generated `expo-env.d.ts` also covers this, but that file is generated
 * on the first `expo start`/`expo export` and is gitignored — so without this
 * declaration `pnpm typecheck` fails on a fresh clone with TS2882.
 */
declare module '*.css' {
  const content: string;
  export default content;
}
