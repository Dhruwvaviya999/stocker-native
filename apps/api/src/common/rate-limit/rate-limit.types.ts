/**
 * Rate-limit policy, as data.
 *
 * Kept separate from the guard so a policy can be asserted in a test without
 * standing up an execution context, and so the numbers live in one readable
 * place rather than scattered across decorators.
 */

export interface RateLimitPolicy {
  /** How many requests are allowed inside one window. */
  readonly limit: number;
  /** Window length in milliseconds. */
  readonly windowMs: number;
  /**
   * Whether a SUCCESSFUL request counts against the budget.
   *
   * `false` is for credential endpoints: only failures are counted, so somebody
   * signing in correctly on a shared office IP is never locked out by their
   * colleagues' successful logins. It is the failures that indicate guessing.
   */
  readonly countSuccesses: boolean;
  /** Short name used in the log line. Never returned to the client. */
  readonly name: string;
}

const MINUTE = 60_000;

/**
 * The policies, and the reasoning behind each number.
 *
 * The design constraint from the brief is worth restating: make credential
 * stuffing meaningfully harder WITHOUT creating a denial-of-service vector
 * against legitimate users. Every limit below is therefore generous compared
 * with what a person does, and stingy compared with what a script does.
 */
export const RATE_LIMITS = {
  /**
   * Sign-in. Ten FAILURES per five minutes from one address.
   *
   * A person who has forgotten which of their two passwords it is takes three
   * or four attempts; a credential-stuffing run wants thousands. Successes are
   * not counted, so a busy shop where six people sign in each morning from one
   * NAT address is unaffected.
   *
   * Deliberately NOT an account lockout. Locking an account by email would let
   * anybody lock any user out of the system by guessing at their address ten
   * times, which trades a hard attack for a trivial one.
   */
  login: { name: 'login', limit: 10, windowMs: 5 * MINUTE, countSuccesses: false },

  /**
   * Refresh. Thirty per five minutes.
   *
   * A healthy client refreshes roughly once per access-token lifetime — four an
   * hour. Thirty leaves room for several devices and a retry storm after a
   * network outage, and still bounds an attacker replaying stolen tokens.
   * Successes are counted here, unlike login: a client legitimately refreshing
   * thirty times in five minutes is itself a bug worth stopping.
   */
  refresh: { name: 'refresh', limit: 30, windowMs: 5 * MINUTE, countSuccesses: true },

  /**
   * Barcode lookup. Two hundred per minute.
   *
   * A person sweeping a shelf scans perhaps one item per second, so this is
   * roughly three times the fastest realistic human rate. It exists to stop a
   * script walking the barcode space to enumerate a competitor's catalog, not
   * to slow anybody down at a counter.
   */
  barcode: { name: 'barcode', limit: 200, windowMs: MINUTE, countSuccesses: true },

  /**
   * Push-token registration. Twenty per hour per address.
   *
   * Registration is already an upsert keyed by `(user, token)`, so repeating it
   * cannot accumulate rows — this limit is not about storage. It is about a
   * client bug, or a hostile caller, turning app launches into a write loop
   * against a collection whose contents are handed to a third-party service.
   *
   * Twenty leaves room for a device that legitimately re-registers on every
   * foreground during a bad network hour, and for several people sharing one
   * office address.
   */
  pushToken: { name: 'pushToken', limit: 20, windowMs: 60 * MINUTE, countSuccesses: true },

  /**
   * Product image upload tickets. One hundred and twenty per hour per address.
   *
   * Each ticket lets the holder store one file in the company's Cloudinary
   * account, so an unbounded loop here is a loop spending the storage quota.
   * A shop photographing a new delivery takes perhaps one picture a minute;
   * this is double that, with room for a second phone on the same address.
   */
  imageUpload: { name: 'imageUpload', limit: 120, windowMs: 60 * MINUTE, countSuccesses: true },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitName = keyof typeof RATE_LIMITS;
