import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  SequenceCounter,
  sequenceCounterId,
  type SequenceCounterDocument,
} from './schemas/sequence-counter.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

/**
 * How many times to retry a counter increment that lost an upsert race.
 *
 * Two callers upserting the SAME counter for the very first time can both find
 * nothing and both try to insert it; one wins and the other gets a duplicate key
 * on `_id`. That is not an error worth surfacing — the document now exists, so a
 * single retry finds it and increments normally. Bounded anyway, because an
 * unbounded retry on a persistent failure is a hang.
 */
const MAX_UPSERT_RETRIES = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/**
 * Hands out the next number in a per-company, per-purpose, per-year sequence.
 *
 * WHY THIS EXISTS. Purchase orders and sales both need a human-readable number,
 * and the obvious implementation — count the existing documents and add one — is
 * WRONG under concurrency: two requests that count at the same moment both get N
 * and both try to write N+1. That is not a rare race; it is the normal outcome
 * of two people pressing the button together.
 *
 * `$inc` on a single document is atomic in MongoDB, so an upserting
 * `findOneAndUpdate` hands each caller a distinct value with no lock and no
 * coordination. That is the whole mechanism.
 *
 * SHARED rather than duplicated per module, because "how this application
 * numbers things" is one decision. Purchasing and sales differ only in the
 * `purpose` they pass.
 *
 * @see docs/purchasing.md and docs/sales.md
 */
@Injectable()
export class SequenceService {
  constructor(
    @InjectModel(SequenceCounter.name)
    private readonly counterModel: Model<SequenceCounterDocument>,
  ) {}

  /**
   * The next value for `<companyId>:<purpose>:<year>`, starting at 1.
   *
   * Called OUTSIDE any transaction, deliberately. Holding the counter inside the
   * caller's transaction would serialise every concurrent creation on one hot
   * document to buy contiguity nobody needs — and an aborted transaction would
   * roll the counter back, which sounds tidy but means two callers can then be
   * handed the same number. A burned number leaving a gap is the cheaper defect,
   * and gaps are normal in commercial numbering.
   */
  async next(companyId: string, purpose: string, year: number): Promise<number> {
    const _id = sequenceCounterId(companyId, purpose, year);

    for (let attempt = 1; attempt <= MAX_UPSERT_RETRIES; attempt += 1) {
      try {
        const counter = await this.counterModel
          .findOneAndUpdate(
            { _id },
            { $inc: { seq: 1 } },
            { upsert: true, returnDocument: 'after' },
          )
          .exec();

        return counter?.seq ?? 1;
      } catch (error: unknown) {
        // Only the first-ever upsert of a given counter can collide, and only
        // with another first-ever upsert. The document exists by the time we
        // look again, so the retry takes the ordinary path.
        if (!isDuplicateKeyError(error) || attempt === MAX_UPSERT_RETRIES) {
          throw error;
        }
      }
    }

    // Unreachable: the loop either returns or rethrows on its last attempt.
    throw new Error(`Could not allocate a sequence number for ${_id}.`);
  }
}
