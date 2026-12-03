/**
 * The pure logic the whole scanner rests on: normalisation, the scan gate, the
 * state machine and the small type helpers.
 *
 * No React, no rendering, no network — every function here is a function of its
 * arguments, including the clock, which `createScanGate` takes as a parameter
 * precisely so three seconds of camera frames can be replayed in a microsecond.
 *
 * These are the rules that decide whether holding a label in front of a lens
 * costs one request or ninety, and whether scanning the same shoe three times
 * on a sale adds three or adds one. They are worth pinning hard.
 */

import {
  ACCEPT_COOLDOWN_MS,
  createScanGate,
  isValidBarcode,
  normalizeBarcode,
  readBarcode,
  SAME_CODE_QUIET_MS,
} from './barcode';
import {
  INITIAL_SCANNER_STATE,
  isBlocking,
  scannedBarcode,
  scannerReducer,
  shouldRunCamera,
  type ScannerEvent,
  type ScannerState,
  type ScannerStatus,
} from './scanner-machine';
import {
  describeScan,
  isOperable,
  isScanContext,
  PRODUCT_BARCODE_FORMATS,
  SCAN_CONTEXTS,
  toScanResult,
  type BarcodeLookup,
  type ScanContext,
} from './types';

/* ========================================================================= */
/* Fixtures                                                                  */
/* ========================================================================= */

const BARCODE = '8901234567890';
/** A second, unrelated retail code. Used wherever "a different item" matters. */
const OTHER = '4006381333931';

/**
 * The transport artefacts a decoder can wrap a payload in.
 *
 * Written by code point rather than pasted, because a test whose subject is
 * invisible characters must not itself contain invisible characters.
 */
const ZWSP = String.fromCharCode(0x200b);
const ZWNJ = String.fromCharCode(0x200c);
const ZWJ = String.fromCharCode(0x200d);
const BOM = String.fromCharCode(0xfeff);
const NUL = String.fromCharCode(0x0000);
const NBSP = String.fromCharCode(0x00a0);
/** Arabic-Indic "123456": digits to a human, and not to the regex's `\d`. */
const ARABIC_INDIC_DIGITS = String.fromCharCode(0x0661, 0x0662, 0x0663, 0x0664, 0x0665, 0x0666);

function lookup(overrides?: {
  variant?: Partial<BarcodeLookup['variant']>;
  product?: Partial<BarcodeLookup['product']>;
}): BarcodeLookup {
  return {
    variant: {
      id: 'var-1',
      sku: 'AIR-1024-9-BLK',
      sizeType: 'BIG',
      barcode: BARCODE,
      size: '9',
      color: 'Black',
      effectiveSellingPricePaise: 450000,
      effectivePurchasePricePaise: 300000,
      isActive: true,
      ...overrides?.variant,
    },
    product: {
      id: 'prod-1',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      unit: 'PIECE',
      primaryImage: null,
      isActive: true,
      ...overrides?.product,
    },
  };
}

const LOOKUP = lookup();

/* ========================================================================= */
/* normalizeBarcode                                                          */
/* ========================================================================= */

describe('normalizeBarcode', () => {
  it('trims spaces, tabs, newlines and carriage returns from both ends', () => {
    // A keyboard-wedge decoder sends the "enter" it would have typed.
    expect(normalizeBarcode(`  ${BARCODE}  `)).toBe(BARCODE);
    expect(normalizeBarcode(`\t${BARCODE}\t`)).toBe(BARCODE);
    expect(normalizeBarcode(`\n${BARCODE}\n`)).toBe(BARCODE);
    expect(normalizeBarcode(`${BARCODE}\r\n`)).toBe(BARCODE);
    expect(normalizeBarcode(`\r\n\t ${BARCODE} \t\r\n`)).toBe(BARCODE);
  });

  it('strips zero-width characters and a BOM from the ends', () => {
    expect(normalizeBarcode(`${ZWSP}${BARCODE}${ZWSP}`)).toBe(BARCODE);
    expect(normalizeBarcode(`${ZWNJ}${BARCODE}${ZWJ}`)).toBe(BARCODE);
    expect(normalizeBarcode(`${BOM}${BARCODE}`)).toBe(BARCODE);
    expect(normalizeBarcode(`${BARCODE}${BOM}`)).toBe(BARCODE);
    expect(normalizeBarcode(`${NUL}${BARCODE}${NUL}`)).toBe(BARCODE);
    expect(normalizeBarcode(`${NBSP}${BARCODE}${NBSP}`)).toBe(BARCODE);
    expect(normalizeBarcode(`${BOM} ${ZWSP}${BARCODE}${ZWJ}\r\n`)).toBe(BARCODE);
  });

  it('leaves a clean code exactly as it was', () => {
    expect(normalizeBarcode(BARCODE)).toBe(BARCODE);
    expect(normalizeBarcode('')).toBe('');
  });

  it('does NOT strip leading zeros', () => {
    // `0123456789012` and `123456789012` are different identifiers. A barcode
    // that lost its zero resolves to the wrong product, or to nothing at all.
    expect(normalizeBarcode('0123456789012')).toBe('0123456789012');
    expect(normalizeBarcode('  0123456789012  ')).toBe('0123456789012');
    expect(normalizeBarcode('0123456789012')).not.toBe('123456789012');
    expect(normalizeBarcode('000000')).toBe('000000');
    expect(readBarcode('  0123456789012 ')).not.toBe(readBarcode('  123456789012 '));
  });

  it('does NOT coerce to a number', () => {
    const twentyDigits = '12345678901234567890';
    const normalized = normalizeBarcode(` ${twentyDigits} `);

    expect(typeof normalized).toBe('string');
    // Byte-identical. Past 2^53 a float cannot hold this, and the proof is that
    // the numeric round trip does not survive.
    expect(normalized).toBe(twentyDigits);
    expect(normalized).toHaveLength(20);
    expect(normalized).not.toBe(String(Number(twentyDigits)));
    expect(String(Number(twentyDigits))).not.toBe(twentyDigits);
  });

  it('does NOT change case', () => {
    // Digits have no case, so an upper-casing rule could only ever apply to a
    // symbology nobody has agreed to support. The letters must survive
    // untouched — and then be REJECTED, rather than silently repaired.
    const letters = 'ab12cd34ef';

    expect(normalizeBarcode(`  ${letters}  `)).toBe(letters);
    expect(normalizeBarcode(`  ${letters}  `)).not.toBe(letters.toUpperCase());
    expect(isValidBarcode(normalizeBarcode(`  ${letters}  `))).toBe(false);
    expect(normalizeBarcode(' CODE39 ')).toBe('CODE39');
  });

  it('does not touch interior spaces, so a broken read stays broken', () => {
    // `890 123` is a misread, not a code with a stray space in it. Repairing it
    // would send a fabricated identifier to the server.
    expect(normalizeBarcode('890 123')).toBe('890 123');
    expect(isValidBarcode(normalizeBarcode('890 123'))).toBe(false);
    expect(normalizeBarcode('  890 123  ')).toBe('890 123');
    expect(normalizeBarcode('890\t123')).toBe('890\t123');
    expect(readBarcode(' 890 123 ')).toBeNull();
  });
});

/* ========================================================================= */
/* isValidBarcode                                                            */
/* ========================================================================= */

describe('isValidBarcode', () => {
  it('accepts exactly six digits and exactly sixty-four digits', () => {
    expect(isValidBarcode('123456')).toBe(true);
    expect(isValidBarcode('0'.repeat(6))).toBe(true);
    expect(isValidBarcode('1'.repeat(64))).toBe(true);
    expect(isValidBarcode(BARCODE)).toBe(true);
    expect(isValidBarcode('12345678')).toBe(true);
  });

  it('rejects five digits and sixty-five digits', () => {
    expect(isValidBarcode('12345')).toBe(false);
    expect(isValidBarcode('1'.repeat(5))).toBe(false);
    expect(isValidBarcode('1'.repeat(65))).toBe(false);
    expect(isValidBarcode('1'.repeat(128))).toBe(false);
  });

  it('rejects empty, letters, mixed alphanumerics and symbols', () => {
    expect(isValidBarcode('')).toBe(false);
    expect(isValidBarcode('   ')).toBe(false);
    expect(isValidBarcode('abcdef')).toBe(false);
    expect(isValidBarcode('ABCDEF')).toBe(false);
    expect(isValidBarcode('AB12')).toBe(false);
    expect(isValidBarcode('12345a')).toBe(false);
    expect(isValidBarcode('a12345')).toBe(false);
    expect(isValidBarcode('123-456')).toBe(false);
    expect(isValidBarcode('123.456')).toBe(false);
    expect(isValidBarcode('+123456')).toBe(false);
    expect(isValidBarcode('123456\n')).toBe(false);
    expect(isValidBarcode(ARABIC_INDIC_DIGITS)).toBe(false);
    // Validation runs on the NORMALISED value; the raw one still fails.
    expect(isValidBarcode(`${BARCODE}${ZWSP}`)).toBe(false);
  });

  it('rejects a payload that is trying to be something other than a barcode', () => {
    // The camera only reads seven retail symbologies, but the manual-entry
    // field takes free text and the value ends up in a URL path.
    expect(isValidBarcode('{"$ne":null}')).toBe(false);
    expect(isValidBarcode('$ne')).toBe(false);
    expect(isValidBarcode('../../admin')).toBe(false);
    expect(isValidBarcode('123456/../789')).toBe(false);
    expect(isValidBarcode('https://example.com')).toBe(false);
  });
});

/* ========================================================================= */
/* readBarcode                                                               */
/* ========================================================================= */

describe('readBarcode', () => {
  it('returns the normalised string for valid input', () => {
    expect(readBarcode(BARCODE)).toBe(BARCODE);
    expect(readBarcode(`  ${BARCODE}\r\n`)).toBe(BARCODE);
    expect(readBarcode(`${BOM}0123456789012${ZWSP}`)).toBe('0123456789012');
    expect(typeof readBarcode(BARCODE)).toBe('string');
  });

  it('returns null for anything the catalog could not hold', () => {
    // Not merely an optimisation: a code the pattern rejects cannot be in the
    // database, so the request would be a guaranteed 400 that cost a person a
    // second of standing still.
    expect(readBarcode('AB12')).toBeNull();
    expect(readBarcode('')).toBeNull();
    expect(readBarcode('12345')).toBeNull();
    expect(readBarcode('1'.repeat(65))).toBeNull();
    expect(readBarcode('{"$ne":null}')).toBeNull();
  });

  it('decides only after trimming, in both directions', () => {
    // Valid ONLY once trimmed: the raw string contains whitespace, which the
    // pattern forbids.
    expect(isValidBarcode('   123456   ')).toBe(false);
    expect(readBarcode('   123456   ')).toBe('123456');

    // Still invalid after trimming: five digits is five digits.
    expect(readBarcode('   12345   ')).toBeNull();
    expect(readBarcode('\n\tAB12 \r')).toBeNull();

    // Whitespace-only collapses to empty, which is not a barcode.
    expect(readBarcode('   ')).toBeNull();
    expect(readBarcode(`${ZWSP}${BOM}`)).toBeNull();
  });
});

/* ========================================================================= */
/* createScanGate — the request-storm / deliberate-rescan rule               */
/* ========================================================================= */

describe('createScanGate', () => {
  it('exports a cooldown shorter than the quiet window', () => {
    // A global cooldown as long as the per-code quiet window would swallow the
    // deliberate rescan the quiet window exists to allow.
    expect(ACCEPT_COOLDOWN_MS).toBeGreaterThan(0);
    expect(SAME_CODE_QUIET_MS).toBeGreaterThan(0);
    expect(ACCEPT_COOLDOWN_MS).toBeLessThan(SAME_CODE_QUIET_MS);
  });

  it('accepts the first sighting of a code', () => {
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
  });

  it('accepts a three-second burst of the same code exactly once', () => {
    // THE REQUEST-STORM RULE. `onBarcodeScanned` fires roughly per frame while
    // a label is visible; thirty a second for three seconds is ninety requests
    // for one scan.
    const gate = createScanGate();
    let offered = 0;
    let accepted = 0;

    for (let at = 0; at <= 3_000; at += 33) {
      offered += 1;
      if (gate.offer(BARCODE, at)) accepted += 1;
    }

    expect(offered).toBeGreaterThan(90);
    expect(accepted).toBe(1);
  });

  it('accepts the same code again once it has been out of frame for the quiet window', () => {
    // THE SCAN-IT-TWICE-ON-PURPOSE RULE. This is what makes a sale increment.
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(BARCODE, SAME_CODE_QUIET_MS)).toBe(true);
  });

  it('does not accept the same code that has been absent for slightly less', () => {
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(BARCODE, SAME_CODE_QUIET_MS - 1)).toBe(false);

    // And that rejected sighting REFRESHED the clock: the gate measures time
    // since the code was last SEEN, not since it was last accepted, so a label
    // held motionless can never age its way through.
    expect(gate.offer(BARCODE, SAME_CODE_QUIET_MS)).toBe(false);
    expect(gate.offer(BARCODE, SAME_CODE_QUIET_MS * 2)).toBe(true);
  });

  it('accepts a DIFFERENT code as soon as the short cooldown has passed', () => {
    // Scanning item A then item B is instant — the whole point of scanning a
    // basket. B waits out the cooldown, not the quiet window.
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(OTHER, ACCEPT_COOLDOWN_MS)).toBe(true);
  });

  it('rejects a different code inside the cooldown, then accepts it once it elapses', () => {
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(OTHER, 1)).toBe(false);
    expect(gate.offer(OTHER, ACCEPT_COOLDOWN_MS - 1)).toBe(false);
    expect(gate.offer(OTHER, ACCEPT_COOLDOWN_MS)).toBe(true);
  });

  it('handles two labels in one frame: A once, B not starved, neither twice', () => {
    // THE CASE A NAIVE IMPLEMENTATION GETS WRONG IN BOTH DIRECTIONS.
    //
    // A decoder shown two labels alternates between them. With a single "most
    // recent sighting" slot, each code's own previous sighting reads as
    // absence, and A re-fires every cooldown from a phone nobody moved — a
    // double-add on a sale. Gate on SIGHTINGS instead of ACCEPTANCES and B,
    // rejected once for the cooldown, keeps refreshing its own clock and can
    // never be scanned at all. Hence the separate `seenAt` / `accepted` fields.
    const gate = createScanGate();
    const acceptedA: number[] = [];
    const acceptedB: number[] = [];

    for (let frame = 0; frame < 200; frame += 1) {
      const at = frame * 33;
      const code = frame % 2 === 0 ? BARCODE : OTHER;
      if (gate.offer(code, at)) {
        (code === BARCODE ? acceptedA : acceptedB).push(at);
      }
    }

    // ~100 detections each, over a span several times the quiet window — yet
    // neither code is ever ABSENT, so neither re-arms.
    expect(199 * 33).toBeGreaterThan(SAME_CODE_QUIET_MS * 4);

    expect(acceptedA).toEqual([0]);

    // B is NOT starved: it lands as soon as A's cooldown has elapsed.
    expect(acceptedB).toHaveLength(1);
    const firstB = acceptedB[0] ?? -1;
    expect(firstB).toBeGreaterThanOrEqual(ACCEPT_COOLDOWN_MS);
    expect(firstB).toBeLessThan(SAME_CODE_QUIET_MS);

    // And neither is accepted a second time while the alternation continues.
    expect(acceptedA.length + acceptedB.length).toBe(2);
  });

  it('produces three acceptances for three genuine scans of the same item', () => {
    // The sale-increment sequence: hold the shoe up, scan, take it away, bring
    // it back, scan again, and again. Each pass is a burst; between passes the
    // label is out of frame and NO detections arrive at all.
    const gate = createScanGate();
    const gap = SAME_CODE_QUIET_MS * 2;
    let accepted = 0;

    for (let pass = 0; pass < 3; pass += 1) {
      const start = pass * gap;
      for (let at = start; at < start + 500; at += 33) {
        if (gate.offer(BARCODE, at)) accepted += 1;
      }
    }

    expect(accepted).toBe(3);
  });

  it('accepts a code held in frame immediately after a reset', () => {
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(BARCODE, 33)).toBe(false);
    expect(gate.offer(BARCODE, 66)).toBe(false);

    gate.reset();

    // The camera stopped and started; whatever it saw before is not this scan.
    expect(gate.offer(BARCODE, 99)).toBe(true);

    // The global cooldown is cleared too, not only the per-code sightings.
    gate.reset();
    expect(gate.offer(OTHER, 100)).toBe(true);
  });

  /* ------------------------------------------------------------------ */
  /* A clock that is not monotonic                                        */
  /* ------------------------------------------------------------------ */

  it('recovers when the device clock jumps backwards', () => {
    // `Date.now()` is wall-clock, not monotonic: Android corrects it after an
    // NTP sync — routine just after a boot, or when a device rejoins a network
    // — and a person can set it by hand. Left alone, every remembered
    // timestamp would sit in the future, every gap would be negative, and the
    // gate would refuse every scan until real time caught up. Silently, and
    // possibly for hours.
    const gate = createScanGate();

    const now = 1_000_000;
    expect(gate.offer(BARCODE, now)).toBe(true);
    expect(gate.offer(BARCODE, now + 33)).toBe(false);

    // The clock is corrected an hour backwards.
    const corrected = now - 3_600_000;
    expect(gate.offer(BARCODE, corrected)).toBe(true);

    // And the gate is coherent again from that point, not merely unstuck: the
    // burst rule applies to the new timeline, including the part of it that
    // makes a rejected sighting push its own re-arm forward.
    expect(gate.offer(BARCODE, corrected + 33)).toBe(false);
    // Measured from that REJECTED sighting, not from the acceptance — a probe
    // in between would refresh the clock and push the re-arm out again, which
    // is exactly the property that stops a held label re-firing.
    expect(gate.offer(BARCODE, corrected + 33 + SAME_CODE_QUIET_MS)).toBe(true);
  });

  it('does not treat a backwards jump as licence to double-count everything', () => {
    const gate = createScanGate();

    expect(gate.offer(BARCODE, 1_000_000)).toBe(true);
    expect(gate.offer(OTHER, 1_000_500)).toBe(true);

    // One jump, one fresh start — not one acceptance per remembered code.
    const corrected = 500_000;
    expect(gate.offer(BARCODE, corrected)).toBe(true);
    // OTHER is now subject to the ordinary cooldown on the new timeline.
    expect(gate.offer(OTHER, corrected + 10)).toBe(false);
    expect(gate.offer(OTHER, corrected + ACCEPT_COOLDOWN_MS)).toBe(true);
  });

  it('is unmoved by a clock that stands still', () => {
    // Two detections reported with the identical timestamp — a coarse clock, or
    // two frames decoded in the same millisecond.
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 5_000)).toBe(true);
    expect(gate.offer(BARCODE, 5_000)).toBe(false);
    expect(gate.offer(OTHER, 5_000)).toBe(false);
  });

  it('honours custom quiet and cooldown windows', () => {
    const gate = createScanGate({ sameCodeQuietMs: 100, acceptCooldownMs: 10 });

    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(BARCODE, 99)).toBe(false);
    // Well inside the DEFAULT quiet window, and past the custom one.
    expect(199).toBeLessThan(SAME_CODE_QUIET_MS);
    expect(gate.offer(BARCODE, 199)).toBe(true);

    const other = createScanGate({ sameCodeQuietMs: 100, acceptCooldownMs: 10 });
    expect(other.offer(BARCODE, 0)).toBe(true);
    expect(other.offer(OTHER, 9)).toBe(false);
    expect(other.offer(OTHER, 10)).toBe(true);
  });

  it('honours each option independently of the other', () => {
    // A long cooldown with a short quiet window, to prove the two numbers are
    // not secretly the same number.
    const gate = createScanGate({ sameCodeQuietMs: 50, acceptCooldownMs: 500 });

    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(OTHER, 100)).toBe(false);
    expect(gate.offer(OTHER, 499)).toBe(false);
    expect(gate.offer(OTHER, 500)).toBe(true);
  });

  it('does not grow without bound as distinct codes go by', () => {
    // `forgetStale` is internal and the sighting Map is not exposed, so the
    // pruning ITSELF cannot be observed through the public API. That is by
    // design — the doc comment promises the pruning changes no decision, since
    // an entry past the quiet window would have satisfied the absence rule
    // anyway. So what is asserted here is the behavioural consequence: after
    // five hundred distinct codes, a long-ago code is accepted again
    // immediately, and the well-used gate decides exactly as a brand-new one.
    const gate = createScanGate();
    const farApart = SAME_CODE_QUIET_MS * 3;
    const code = (index: number): string => `9${String(index).padStart(12, '0')}`;
    let accepted = 0;

    for (let index = 0; index < 500; index += 1) {
      if (gate.offer(code(index), index * farApart)) accepted += 1;
    }
    expect(accepted).toBe(500);

    const after = 500 * farApart;
    const fresh = createScanGate();

    // The very first code, five hundred codes ago, is a brand-new sighting.
    expect(gate.offer(code(0), after)).toBe(true);
    expect(fresh.offer(code(0), after)).toBe(true);

    // ...and the well-used gate goes on agreeing with the fresh one.
    expect(gate.offer(code(0), after + 33)).toBe(fresh.offer(code(0), after + 33));
    expect(gate.offer(OTHER, after + 33)).toBe(fresh.offer(OTHER, after + 33));
    expect(gate.offer(OTHER, after + ACCEPT_COOLDOWN_MS)).toBe(
      fresh.offer(OTHER, after + ACCEPT_COOLDOWN_MS),
    );
  });
});

/* ========================================================================= */
/* ScanGate.touch — the resume-after-a-pause rule                            */
/* ========================================================================= */

describe('ScanGate.touch', () => {
  /**
   * While a result is on screen the camera is given no handler, so the gate
   * hears nothing. A label that never left the frame therefore looks, by the
   * time scanning restarts, exactly like one taken away and brought back.
   * `touch` restarts the absence clock at the moment of resume.
   */
  const PAUSE = SAME_CODE_QUIET_MS * 10;

  it('stops a label that never left the frame counting again after a resume', () => {
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);

    // ...result sheet up, no detections at all for ten quiet windows...
    gate.touch(PAUSE);

    // The very next frame still shows the same untouched carton.
    expect(gate.offer(BARCODE, PAUSE + 33)).toBe(false);
    expect(gate.offer(BARCODE, PAUSE + 66)).toBe(false);
  });

  it('is the difference between one unit on the bill and two', () => {
    // The same pause WITHOUT the touch is exactly the bug: a phone put down
    // still pointing at a carton counts it again every quiet window.
    const untouched = createScanGate();
    expect(untouched.offer(BARCODE, 0)).toBe(true);
    expect(untouched.offer(BARCODE, PAUSE + 33)).toBe(true);

    const touched = createScanGate();
    expect(touched.offer(BARCODE, 0)).toBe(true);
    touched.touch(PAUSE);
    expect(touched.offer(BARCODE, PAUSE + 33)).toBe(false);
  });

  it('still allows a deliberate rescan, one full quiet window after the resume', () => {
    // The cost of the rule, and the safe direction to be wrong in: an extra
    // second beats an invented unit.
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    gate.touch(PAUSE);

    expect(gate.offer(BARCODE, PAUSE + SAME_CODE_QUIET_MS - 1)).toBe(false);
    expect(gate.offer(BARCODE, PAUSE + SAME_CODE_QUIET_MS * 2)).toBe(true);
  });

  it('preserves whether each code had been accepted', () => {
    // A code that was only ever SEEN — the second label sharing the frame,
    // rejected for the cooldown — must stay eligible across a resume.
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    expect(gate.offer(OTHER, 1)).toBe(false);

    gate.touch(PAUSE);

    expect(gate.offer(OTHER, PAUSE + 33)).toBe(true);
    // ...while the accepted one is still held back.
    expect(gate.offer(BARCODE, PAUSE + 66)).toBe(false);
  });

  it('does not clear the global cooldown, and does nothing on an empty gate', () => {
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    gate.touch(1);
    expect(gate.offer(OTHER, ACCEPT_COOLDOWN_MS - 1)).toBe(false);

    const empty = createScanGate();
    expect(() => {
      empty.touch(0);
    }).not.toThrow();
    expect(empty.offer(BARCODE, 1)).toBe(true);
  });

  it('is undone by reset, like everything else', () => {
    const gate = createScanGate();
    expect(gate.offer(BARCODE, 0)).toBe(true);
    gate.touch(PAUSE);
    gate.reset();
    expect(gate.offer(BARCODE, PAUSE + 33)).toBe(true);
  });
});

/* ========================================================================= */
/* scannerReducer                                                            */
/* ========================================================================= */

/**
 * Every status, pinned at compile time.
 *
 * `Record<ScannerStatus, true>` means adding a status to the union without
 * adding it here is a type error, so the exhaustive loops below cannot quietly
 * stop being exhaustive.
 */
const STATUS_KEYS: Readonly<Record<ScannerStatus, true>> = {
  idle: true,
  checking_permission: true,
  requesting_permission: true,
  permission_denied: true,
  camera_error: true,
  scanning: true,
  resolving: true,
  invalid: true,
  not_found: true,
  failed: true,
  resolved: true,
};

const ALL_STATUSES = Object.keys(STATUS_KEYS) as readonly ScannerStatus[];

/** One representative state per status, in the same order. */
const ALL_STATES: readonly ScannerState[] = [
  { status: 'idle' },
  { status: 'checking_permission' },
  { status: 'requesting_permission' },
  { status: 'permission_denied', canAskAgain: true },
  { status: 'camera_error', message: 'Camera unavailable' },
  { status: 'scanning' },
  { status: 'resolving', barcode: BARCODE },
  { status: 'invalid', barcode: 'AB12' },
  { status: 'not_found', barcode: BARCODE },
  { status: 'failed', barcode: BARCODE, message: 'You are offline', offline: true },
  { status: 'resolved', barcode: BARCODE, lookup: LOOKUP },
];

/** Every event type, pinned the same way. */
const EVENT_KEYS: Readonly<Record<ScannerEvent['type'], true>> = {
  CHECK_PERMISSION: true,
  REQUEST_PERMISSION: true,
  PERMISSION_GRANTED: true,
  PERMISSION_REFUSED: true,
  CAMERA_FAILED: true,
  DETECTED: true,
  MANUAL_SUBMITTED: true,
  REJECTED_INVALID: true,
  MANUAL_INVALID: true,
  RESOLVED: true,
  NOT_FOUND: true,
  LOOKUP_FAILED: true,
  RESUME: true,
  STOPPED: true,
  RETRY_CAMERA: true,
};

const ALL_EVENTS: readonly ScannerEvent[] = [
  { type: 'CHECK_PERMISSION' },
  { type: 'REQUEST_PERMISSION' },
  { type: 'PERMISSION_GRANTED' },
  { type: 'PERMISSION_REFUSED', canAskAgain: false },
  { type: 'CAMERA_FAILED', message: 'Mount error' },
  { type: 'DETECTED', barcode: BARCODE },
  { type: 'MANUAL_SUBMITTED', barcode: BARCODE },
  { type: 'REJECTED_INVALID', barcode: 'AB12' },
  { type: 'MANUAL_INVALID', barcode: 'AB12' },
  { type: 'RESOLVED', barcode: BARCODE, lookup: LOOKUP },
  { type: 'NOT_FOUND', barcode: BARCODE },
  { type: 'LOOKUP_FAILED', barcode: BARCODE, message: 'You are offline', offline: true },
  { type: 'RESUME' },
  { type: 'STOPPED' },
  { type: 'RETRY_CAMERA' },
];

describe('scannerReducer', () => {
  /* -------------------------------------------------------------------- */
  /* Recovering a camera that failed                                      */
  /* -------------------------------------------------------------------- */

  it('lets a deliberate retry out of camera_error, and nothing else does', () => {
    const broken: ScannerState = { status: 'camera_error', message: 'In use' };

    // `RESUME` refuses on purpose — dismissing a result must not silently
    // re-enter a preview that could not start.
    expect(scannerReducer(broken, { type: 'RESUME' })).toBe(broken);
    // And backgrounding keeps the explanation rather than erasing it.
    expect(scannerReducer(broken, { type: 'STOPPED' })).toBe(broken);

    // The button that says "try again" is the one thing that does.
    expect(scannerReducer(broken, { type: 'RETRY_CAMERA' })).toEqual({ status: 'scanning' });
  });

  it('ignores a retry from every state that is not a camera failure', () => {
    for (const state of ALL_STATES) {
      if (state.status === 'camera_error') continue;
      expect(scannerReducer(state, { type: 'RETRY_CAMERA' })).toBe(state);
    }
  });


  /* -------------------------------------------------------------------- */
  /* Typed barcodes are not detections                                    */
  /* -------------------------------------------------------------------- */

  it('accepts a TYPED barcode from every state a person can be looking at', () => {
    // The whole reason `MANUAL_SUBMITTED` exists. `DETECTED` is honoured only
    // while `scanning`, which is right for a camera and wrong for a keyboard —
    // routing typed codes through it made the fallback swallow its own answer
    // in exactly the states it was built for: camera refused, camera broken,
    // and a result still on screen.
    for (const state of ALL_STATES) {
      if (state.status === 'resolving') continue;
      expect(scannerReducer(state, { type: 'MANUAL_SUBMITTED', barcode: BARCODE })).toEqual({
        status: 'resolving',
        barcode: BARCODE,
      });
    }
  });

  it('will not let a second typed barcode orphan a lookup already in flight', () => {
    const inFlight: ScannerState = { status: 'resolving', barcode: BARCODE };
    expect(scannerReducer(inFlight, { type: 'MANUAL_SUBMITTED', barcode: OTHER })).toBe(inFlight);
  });

  it('reports a typed code the catalog could not hold, from any state', () => {
    for (const state of ALL_STATES) {
      if (state.status === 'resolving') continue;
      expect(scannerReducer(state, { type: 'MANUAL_INVALID', barcode: 'AB12' })).toEqual({
        status: 'invalid',
        barcode: 'AB12',
      });
    }
  });

  it('resolves a typed barcode submitted with the camera refused', () => {
    // End to end through the reducer: refused -> typed -> resolving -> resolved.
    const refused: ScannerState = { status: 'permission_denied', canAskAgain: false };
    const resolving = scannerReducer(refused, { type: 'MANUAL_SUBMITTED', barcode: BARCODE });
    expect(resolving.status).toBe('resolving');

    const resolved = scannerReducer(resolving, {
      type: 'RESOLVED',
      barcode: BARCODE,
      lookup: LOOKUP,
    });
    expect(resolved).toEqual({ status: 'resolved', barcode: BARCODE, lookup: LOOKUP });
  });


  it('covers every status and every event in the exhaustive fixtures', () => {
    expect(ALL_STATES.map((state) => state.status)).toEqual(ALL_STATUSES);
    expect(ALL_EVENTS.map((event) => event.type)).toEqual(Object.keys(EVENT_KEYS));
    expect(ALL_STATUSES).toHaveLength(11);
    expect(ALL_EVENTS).toHaveLength(15);
  });

  it('starts idle', () => {
    expect(INITIAL_SCANNER_STATE).toEqual({ status: 'idle' });
    expect(INITIAL_SCANNER_STATE.status).toBe('idle');
  });

  it('ignores a DETECTED event in every state except scanning', () => {
    // THE GUARD THE WHOLE DUPLICATE-SCAN DEFENCE HANGS FROM. Everything
    // downstream of the camera — the request, the haptic, the sale line —
    // depends on this single check, which is why holding a label in front of
    // the lens cannot produce a second request even before the gate has an
    // opinion.
    for (const state of ALL_STATES) {
      const next = scannerReducer(state, { type: 'DETECTED', barcode: OTHER });

      if (state.status === 'scanning') {
        expect(next).toEqual({ status: 'resolving', barcode: OTHER });
      } else {
        // Identity, not merely equality: the same object is handed back, so
        // nothing downstream re-renders.
        expect(next).toBe(state);
      }
    }
  });

  it('ignores a REJECTED_INVALID event in every state except scanning', () => {
    // A detection that failed the format check is still a detection, so it is
    // subject to the same guard as one that passed.
    for (const state of ALL_STATES) {
      const next = scannerReducer(state, { type: 'REJECTED_INVALID', barcode: 'AB12' });

      if (state.status === 'scanning') {
        expect(next).toEqual({ status: 'invalid', barcode: 'AB12' });
      } else {
        expect(next).toBe(state);
      }
    }
  });

  it('carries a detection through to each of the three outcomes', () => {
    const resolving = scannerReducer(
      { status: 'scanning' },
      { type: 'DETECTED', barcode: BARCODE },
    );
    expect(resolving).toEqual({ status: 'resolving', barcode: BARCODE });

    expect(
      scannerReducer(resolving, { type: 'RESOLVED', barcode: BARCODE, lookup: LOOKUP }),
    ).toEqual({ status: 'resolved', barcode: BARCODE, lookup: LOOKUP });
    expect(scannerReducer(resolving, { type: 'NOT_FOUND', barcode: BARCODE })).toEqual({
      status: 'not_found',
      barcode: BARCODE,
    });
    expect(
      scannerReducer(resolving, {
        type: 'LOOKUP_FAILED',
        barcode: BARCODE,
        message: 'Offline',
        offline: true,
      }),
    ).toEqual({ status: 'failed', barcode: BARCODE, message: 'Offline', offline: true });
  });

  it('drops a late answer that belongs to a different barcode', () => {
    // The user pressed "Scan again" and scanned something else while the first
    // lookup was still in flight. Showing its answer would replace a live
    // viewfinder with a result for a code nobody is waiting for.
    const resolving: ScannerState = { status: 'resolving', barcode: BARCODE };

    expect(scannerReducer(resolving, { type: 'RESOLVED', barcode: OTHER, lookup: LOOKUP })).toBe(
      resolving,
    );
    expect(scannerReducer(resolving, { type: 'NOT_FOUND', barcode: OTHER })).toBe(resolving);
    expect(
      scannerReducer(resolving, {
        type: 'LOOKUP_FAILED',
        barcode: OTHER,
        message: 'Offline',
        offline: true,
      }),
    ).toBe(resolving);
  });

  it('drops an answer that arrives when nothing is being resolved', () => {
    for (const state of ALL_STATES) {
      if (state.status === 'resolving') continue;

      expect(scannerReducer(state, { type: 'RESOLVED', barcode: BARCODE, lookup: LOOKUP })).toBe(
        state,
      );
      expect(scannerReducer(state, { type: 'NOT_FOUND', barcode: BARCODE })).toBe(state);
      expect(
        scannerReducer(state, {
          type: 'LOOKUP_FAILED',
          barcode: BARCODE,
          message: 'Offline',
          offline: true,
        }),
      ).toBe(state);
    }
  });

  it('resumes to scanning from a result, but never out of a permission or camera failure', () => {
    const resumable: readonly ScannerStatus[] = [
      'idle',
      'scanning',
      'resolving',
      'invalid',
      'not_found',
      'failed',
      'resolved',
    ];

    for (const state of ALL_STATES) {
      const next = scannerReducer(state, { type: 'RESUME' });

      if (resumable.includes(state.status)) {
        expect(next).toEqual({ status: 'scanning' });
      } else {
        // Trying again does not grant a permission or fix a broken camera, and
        // pretending otherwise shows a dead viewfinder.
        expect(next).toBe(state);
      }
    }

    expect(
      scannerReducer({ status: 'permission_denied', canAskAgain: false }, { type: 'RESUME' }),
    ).toEqual({ status: 'permission_denied', canAskAgain: false });
    expect(scannerReducer({ status: 'camera_error', message: 'x' }, { type: 'RESUME' })).toEqual({
      status: 'camera_error',
      message: 'x',
    });
    expect(scannerReducer({ status: 'checking_permission' }, { type: 'RESUME' })).toEqual({
      status: 'checking_permission',
    });
    expect(scannerReducer({ status: 'requesting_permission' }, { type: 'RESUME' })).toEqual({
      status: 'requesting_permission',
    });
  });

  it('stops to idle everywhere except a permission or camera failure', () => {
    // Backgrounding the app must not erase "you need to enable this in
    // Settings" and send the user round the loop again.
    for (const state of ALL_STATES) {
      const next = scannerReducer(state, { type: 'STOPPED' });

      if (state.status === 'permission_denied' || state.status === 'camera_error') {
        expect(next).toBe(state);
      } else {
        expect(next).toEqual({ status: 'idle' });
      }
    }

    expect(
      scannerReducer({ status: 'permission_denied', canAskAgain: false }, { type: 'STOPPED' }),
    ).toEqual({ status: 'permission_denied', canAskAgain: false });
    expect(
      scannerReducer({ status: 'camera_error', message: 'No camera' }, { type: 'STOPPED' }),
    ).toEqual({ status: 'camera_error', message: 'No camera' });
  });

  it('grants permission only from a permission state or idle', () => {
    const grantable: readonly ScannerStatus[] = [
      'idle',
      'checking_permission',
      'requesting_permission',
    ];

    for (const state of ALL_STATES) {
      const next = scannerReducer(state, { type: 'PERMISSION_GRANTED' });

      if (grantable.includes(state.status)) {
        expect(next).toEqual({ status: 'scanning' });
      } else {
        // A grant re-reported by the OS while a result is on screen must not
        // wipe it out from under a thumb reaching for a button.
        expect(next).toBe(state);
      }
    }

    expect(
      scannerReducer(
        { status: 'resolved', barcode: BARCODE, lookup: LOOKUP },
        { type: 'PERMISSION_GRANTED' },
      ),
    ).toEqual({ status: 'resolved', barcode: BARCODE, lookup: LOOKUP });
  });

  it('moves to a permission or camera state from anywhere', () => {
    // These four describe the world rather than a transition, so they are
    // unconditional.
    for (const state of ALL_STATES) {
      expect(scannerReducer(state, { type: 'CHECK_PERMISSION' })).toEqual({
        status: 'checking_permission',
      });
      expect(scannerReducer(state, { type: 'REQUEST_PERMISSION' })).toEqual({
        status: 'requesting_permission',
      });
      expect(scannerReducer(state, { type: 'PERMISSION_REFUSED', canAskAgain: true })).toEqual({
        status: 'permission_denied',
        canAskAgain: true,
      });
      expect(scannerReducer(state, { type: 'CAMERA_FAILED', message: 'Mount error' })).toEqual({
        status: 'camera_error',
        message: 'Mount error',
      });
    }
  });

  it('carries canAskAgain and the camera message through unchanged', () => {
    // `canAskAgain` decides between "Allow" and "Open Settings"; losing it
    // shows the button that cannot work.
    expect(
      scannerReducer({ status: 'scanning' }, { type: 'PERMISSION_REFUSED', canAskAgain: false }),
    ).toEqual({ status: 'permission_denied', canAskAgain: false });
    expect(
      scannerReducer({ status: 'idle' }, { type: 'CAMERA_FAILED', message: 'Hardware in use' }),
    ).toEqual({ status: 'camera_error', message: 'Hardware in use' });
  });

  it('is TOTAL: every state and event pair returns a state and never throws', () => {
    // Several events arrive from outside React's control — a camera reporting
    // one tick after the screen blurred, a lookup settling after the user
    // backed out. Those must be no-ops, not crashes.
    let pairs = 0;

    for (const state of ALL_STATES) {
      for (const event of ALL_EVENTS) {
        expect(() => scannerReducer(state, event)).not.toThrow();

        const next = scannerReducer(state, event);
        expect(next).toBeDefined();
        expect(ALL_STATUSES).toContain(next.status);
        pairs += 1;
      }
    }

    expect(pairs).toBe(ALL_STATUSES.length * ALL_EVENTS.length);
    expect(pairs).toBe(165);
  });
});

/* ========================================================================= */
/* Derived questions the UI asks                                             */
/* ========================================================================= */

describe('shouldRunCamera', () => {
  const RUNNING: Readonly<Record<ScannerStatus, boolean>> = {
    idle: false,
    checking_permission: false,
    requesting_permission: false,
    permission_denied: false,
    camera_error: false,
    scanning: true,
    resolving: true,
    invalid: true,
    // The viewfinder stays live behind a result in the fast contexts, so the
    // next item can be scanned without a remount.
    not_found: true,
    failed: true,
    resolved: true,
  };

  it('answers for every status', () => {
    for (const state of ALL_STATES) {
      expect(shouldRunCamera(state)).toBe(RUNNING[state.status]);
    }
  });

  it('never holds the hardware for a screen nobody can scan from', () => {
    // `CameraView`'s `active` prop is documented iOS-only, so unmounting is the
    // only portable release. These must be false rather than "mounted but idle".
    expect(shouldRunCamera({ status: 'permission_denied', canAskAgain: true })).toBe(false);
    expect(shouldRunCamera({ status: 'camera_error', message: 'x' })).toBe(false);
    expect(shouldRunCamera({ status: 'idle' })).toBe(false);
  });
});

describe('isBlocking', () => {
  const BLOCKING: Readonly<Record<ScannerStatus, boolean>> = {
    idle: false,
    checking_permission: false,
    requesting_permission: false,
    permission_denied: true,
    camera_error: true,
    scanning: false,
    resolving: false,
    invalid: true,
    not_found: true,
    failed: true,
    resolved: true,
  };

  it('answers for every status', () => {
    for (const state of ALL_STATES) {
      expect(isBlocking(state)).toBe(BLOCKING[state.status]);
    }
  });

  it('does not block while the machine is still working', () => {
    expect(isBlocking({ status: 'scanning' })).toBe(false);
    expect(isBlocking({ status: 'resolving', barcode: BARCODE })).toBe(false);
  });
});

describe('scannedBarcode', () => {
  const CARRIES: Readonly<Record<ScannerStatus, boolean>> = {
    idle: false,
    checking_permission: false,
    requesting_permission: false,
    permission_denied: false,
    camera_error: false,
    scanning: false,
    resolving: true,
    invalid: true,
    not_found: true,
    failed: true,
    resolved: true,
  };

  it('returns the barcode exactly where the state is about one, and null elsewhere', () => {
    for (const state of ALL_STATES) {
      if (CARRIES[state.status]) {
        expect(scannedBarcode(state)).toBe(state.status === 'invalid' ? 'AB12' : BARCODE);
        expect(typeof scannedBarcode(state)).toBe('string');
      } else {
        expect(scannedBarcode(state)).toBeNull();
      }
    }
  });

  it('reports the code the state actually carries', () => {
    expect(scannedBarcode({ status: 'not_found', barcode: OTHER })).toBe(OTHER);
    // Including one that was never a valid barcode — `invalid` exists to show
    // the user what was read.
    expect(scannedBarcode({ status: 'invalid', barcode: '890 123' })).toBe('890 123');
  });
});

/* ========================================================================= */
/* types.ts helpers                                                          */
/* ========================================================================= */

describe('isScanContext', () => {
  it('accepts the four real contexts', () => {
    expect(SCAN_CONTEXTS).toHaveLength(4);
    expect([...SCAN_CONTEXTS]).toEqual(['inventory', 'sale', 'purchase', 'lookup']);
    for (const context of SCAN_CONTEXTS) {
      expect(isScanContext(context)).toBe(true);
    }
  });

  it('rejects anything else, including undefined', () => {
    // The value arrives from a route param, which is a string a link can carry.
    // An unrecognised one must not fall through to a default handler.
    expect(isScanContext(undefined)).toBe(false);
    expect(isScanContext('')).toBe(false);
    expect(isScanContext('stock')).toBe(false);
    expect(isScanContext('Sale')).toBe(false);
    expect(isScanContext('INVENTORY')).toBe(false);
    expect(isScanContext('inventory ')).toBe(false);
    expect(isScanContext('sale,purchase')).toBe(false);
    expect(isScanContext('toString')).toBe(false);
    expect(isScanContext('constructor')).toBe(false);
  });
});

describe('isOperable', () => {
  it('is true only when BOTH the variant and the product are active', () => {
    // The server enforces this independently; this exists so the screen does
    // not offer a button whose only outcome is a refusal.
    expect(isOperable(lookup({ variant: { isActive: true }, product: { isActive: true } }))).toBe(
      true,
    );
    expect(isOperable(lookup({ variant: { isActive: false }, product: { isActive: true } }))).toBe(
      false,
    );
    expect(isOperable(lookup({ variant: { isActive: true }, product: { isActive: false } }))).toBe(
      false,
    );
    expect(isOperable(lookup({ variant: { isActive: false }, product: { isActive: false } }))).toBe(
      false,
    );
  });
});

describe('describeScan', () => {
  it('joins size and colour with a slash, after a middot', () => {
    expect(describeScan(LOOKUP)).toBe('Nike Air Max · 9 · Black · BIG');
  });

  it('omits an absent attribute', () => {
    expect(describeScan(lookup({ variant: { color: undefined } }))).toBe('Nike Air Max · 9 · BIG');
    expect(describeScan(lookup({ variant: { size: undefined } }))).toBe('Nike Air Max · Black · BIG');
  });

  it('returns the bare article name when both attributes are absent', () => {
    // No trailing middot pointing at nothing.
    expect(describeScan(lookup({ variant: { size: undefined, color: undefined } }))).toBe(
      'Nike Air Max',
    );
  });

  it('treats an empty-string attribute as absent', () => {
    // Rendering "Nike Air Max ·  / Black" would be worse than dropping it.
    expect(describeScan(lookup({ variant: { size: '' } }))).toBe('Nike Air Max · Black · BIG');
    expect(describeScan(lookup({ variant: { color: '' } }))).toBe('Nike Air Max · 9 · BIG');
    expect(describeScan(lookup({ variant: { size: '', color: '' } }))).toBe('Nike Air Max');
    expect(describeScan(lookup({ variant: { size: '', color: undefined } }))).toBe('Nike Air Max');
    expect(describeScan(lookup({ variant: { size: undefined, color: '' } }))).toBe('Nike Air Max');
  });

  it('keeps the order size-then-colour whatever the values are', () => {
    expect(describeScan(lookup({ variant: { size: 'XL', color: 'Red' } }))).toBe(
      'Nike Air Max · XL · Red · BIG',
    );
  });
});

describe('toScanResult', () => {
  it('copies the ids across from the lookup', () => {
    const result = toScanResult(BARCODE, 'sale', LOOKUP);

    expect(result.barcode).toBe(BARCODE);
    expect(result.context).toBe('sale');
    expect(result.variantId).toBe('var-1');
    expect(result.productId).toBe('prod-1');
    expect(result.variantId).toBe(LOOKUP.variant.id);
    expect(result.productId).toBe(LOOKUP.product.id);
    // The resolved record travels too, so the result sheet does not refetch it.
    expect(result.lookup).toBe(LOOKUP);
  });

  it('does not confuse the variant id with the product id', () => {
    const swapped = lookup({ variant: { id: 'PRODUCT-LOOKING-ID' }, product: { id: 'var-2' } });
    const result = toScanResult(BARCODE, 'lookup', swapped);

    expect(result.variantId).toBe('PRODUCT-LOOKING-ID');
    expect(result.productId).toBe('var-2');
  });

  it('keeps the barcode that was scanned, not the one on the variant', () => {
    const result = toScanResult(OTHER, 'inventory', LOOKUP);

    expect(result.barcode).toBe(OTHER);
    expect(result.lookup.variant.barcode).toBe(BARCODE);
  });

  it('builds a result for every context', () => {
    const contexts: readonly ScanContext[] = SCAN_CONTEXTS;

    for (const context of contexts) {
      expect(toScanResult(BARCODE, context, LOOKUP).context).toBe(context);
    }
  });
});

describe('PRODUCT_BARCODE_FORMATS', () => {
  it('is the seven retail symbologies', () => {
    expect([...PRODUCT_BARCODE_FORMATS]).toEqual([
      'ean13',
      'ean8',
      'upc_a',
      'upc_e',
      'code128',
      'code39',
      'itf14',
    ]);
    expect(PRODUCT_BARCODE_FORMATS).toHaveLength(7);
    expect(new Set(PRODUCT_BARCODE_FORMATS).size).toBe(7);
  });

  it('deliberately EXCLUDES the arbitrary-payload symbologies', () => {
    // QR, Aztec, PDF417 and DataMatrix carry a URL, a vCard or a command. A
    // product scanner that read them would be a scanner that can be handed a
    // payload it was never designed to interpret. This assertion exists so a
    // future "let's support more formats" commit has to argue with a red test
    // rather than quietly widen the list.
    const formats: readonly string[] = PRODUCT_BARCODE_FORMATS;

    expect(formats).not.toContain('qr');
    expect(formats).not.toContain('aztec');
    expect(formats).not.toContain('pdf417');
    expect(formats).not.toContain('datamatrix');

    for (const excluded of ['qr', 'aztec', 'pdf417', 'datamatrix', 'codabar']) {
      expect(formats.includes(excluded)).toBe(false);
    }
  });
});
