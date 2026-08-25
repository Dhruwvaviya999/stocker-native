import type { ReportPeriodQueryDto } from './dto/reports-request.dto';
import {
  makePeriod,
  RangePreset,
  resolvePreset,
  type ReportPeriod,
} from './report-period';

/** The period a request gets when it asks for none. A month is a useful default. */
const DEFAULT_PRESET = RangePreset.LAST_30_DAYS;

/**
 * Turns a validated query into the one period every pipeline will use.
 *
 * PRECEDENCE, applied in this order and documented on the DTO:
 *
 *   1. `from` AND `to`   explicit UTC instants, used as given
 *   2. `preset`          resolved against `tzOffsetMinutes` and `now`
 *   3. neither           LAST_30_DAYS
 *
 * `preset=CUSTOM` with no instants is a contradiction — custom means "I am
 * supplying the dates" and none were supplied — so it falls through to the
 * default rather than being refused. A refusal would be defensible; a default is
 * kinder and cannot produce a wrong number, only a differently-scoped one that
 * the response then echoes back.
 *
 * ONE INSTANT WITHOUT THE OTHER is treated as absent. A half-specified range has
 * no sensible completion: `from` alone might mean "since then" (to now? to the
 * end of time?) and guessing would silently answer a question nobody asked.
 */
export function resolvePeriodFromQuery(
  query: Pick<ReportPeriodQueryDto, 'from' | 'to' | 'preset' | 'tzOffsetMinutes'>,
  now: Date,
): ReportPeriod {
  const tzOffsetMinutes = query.tzOffsetMinutes ?? 0;

  if (query.from !== undefined && query.to !== undefined) {
    // `makePeriod` is what refuses a reversed, empty, unparseable or over-long
    // range — every validation of the interval itself lives there.
    return makePeriod(new Date(query.from), new Date(query.to), tzOffsetMinutes);
  }

  const preset = query.preset;
  if (preset !== undefined && preset !== RangePreset.CUSTOM) {
    return resolvePreset(preset, now, tzOffsetMinutes);
  }

  return resolvePreset(DEFAULT_PRESET, now, tzOffsetMinutes);
}
