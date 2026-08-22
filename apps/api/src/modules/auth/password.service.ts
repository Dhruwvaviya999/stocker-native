import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { compare as bcryptCompare, hash as bcryptHash } from 'bcryptjs';

import type { AppConfig } from '@/config';

/**
 * The single place bcrypt is referenced. Keeping it behind a service means the
 * cost factor comes from configuration in exactly one spot, and swapping the
 * algorithm later touches one file.
 *
 * Only the promise-returning bcryptjs APIs are used: `hashSync`/`compareSync`
 * occupy the event loop for the full cost of the hash, which under concurrent
 * logins stalls every other request in the process.
 */
@Injectable()
export class PasswordService {
  private readonly rounds: number;

  constructor(configService: ConfigService) {
    this.rounds = configService.getOrThrow<AppConfig['auth']>('auth').bcryptRounds;
  }

  /** Returns a bcrypt digest that embeds its own salt and cost. */
  hash(plain: string): Promise<string> {
    return bcryptHash(plain, this.rounds);
  }

  /**
   * Constant-time comparison against a stored digest. Resolves `false` for a
   * wrong password; it does not throw, so callers branch on the boolean.
   */
  compare(plain: string, hash: string): Promise<boolean> {
    return bcryptCompare(plain, hash);
  }
}
