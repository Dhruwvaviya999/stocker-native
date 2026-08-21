import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common';

import { PaginationQueryDto } from '../dto/pagination-query.dto';
import { ErrorCode } from '../enums/error-code.enum';
import { isValidationExceptionBody, validationPipeOptions } from './validation.options';

/**
 * Exercises the real global ValidationPipe configuration against the one generic
 * DTO the project ships. No endpoint consumes a DTO yet, so this is what proves
 * the validation architecture actually works end to end.
 */
describe('global validation configuration', () => {
  const pipe = new ValidationPipe(validationPipeOptions);
  const metadata: ArgumentMetadata = {
    type: 'query',
    metatype: PaginationQueryDto,
  };

  async function run(value: unknown): Promise<unknown> {
    return pipe.transform(value, metadata);
  }

  async function expectRejection(value: unknown): Promise<BadRequestException> {
    try {
      await run(value);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      return error as BadRequestException;
    }
    throw new Error('expected the pipe to reject, but it resolved');
  }

  it('applies defaults and coerces query strings to numbers', async () => {
    const result = await run({});

    expect(result).toBeInstanceOf(PaginationQueryDto);
    expect(result).toMatchObject({ page: 1, limit: 20, order: 'asc' });
  });

  it('coerces numeric strings, as they arrive on a real query string', async () => {
    const result = (await run({ page: '3', limit: '50' })) as PaginationQueryDto;

    expect(result.page).toBe(3);
    expect(result.limit).toBe(50);
    // `skip` is what a repository actually needs.
    expect(result.skip).toBe(100);
  });

  it('rejects out-of-range values with structured, wire-shaped details', async () => {
    const error = await expectRejection({ page: 0, limit: 500 });
    const body = error.getResponse();

    expect(isValidationExceptionBody(body)).toBe(true);
    if (!isValidationExceptionBody(body)) return;

    expect(body.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(body.message).toBe('Validation failed');

    const fields = body.details.map((detail) => detail.field);
    expect(fields).toContain('page');
    expect(fields).toContain('limit');

    for (const detail of body.details) {
      expect(detail.constraints.length).toBeGreaterThan(0);
    }
  });

  it('rejects unknown properties rather than silently dropping them', async () => {
    const error = await expectRejection({ page: 1, isAdmin: true });
    const body = error.getResponse();

    expect(isValidationExceptionBody(body)).toBe(true);
    if (!isValidationExceptionBody(body)) return;

    expect(body.details.map((detail) => detail.field)).toContain('isAdmin');
  });

  it('reports every broken constraint, not just the first', async () => {
    const error = await expectRejection({ order: 'sideways', limit: -1 });
    const body = error.getResponse();

    if (!isValidationExceptionBody(body)) throw new Error('unexpected body shape');
    expect(body.details.length).toBeGreaterThanOrEqual(2);
  });
});
