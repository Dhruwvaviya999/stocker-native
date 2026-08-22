import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export enum SortOrder {
  ASC = 'asc',
  DESC = 'desc',
}

export const DEFAULT_PAGE = 1;
export const DEFAULT_LIMIT = 20;
export const MIN_LIMIT = 1;
export const MAX_LIMIT = 100;
const MAX_SORT_LENGTH = 64;

/**
 * Page and size only.
 *
 * Split out from {@link PaginationQueryDto} so an endpoint with its own closed
 * sort vocabulary can extend this and declare a `sort` of its own type.
 * Redeclaring an inherited decorated property is a TypeScript error and, worse,
 * silently drops the base class's validators — so the field simply is not
 * inherited when it is going to be replaced. `ProductQueryDto` is the case.
 *
 * `limit` is capped at MAX_LIMIT by the validator, not merely defaulted: an
 * unbounded page size is a denial-of-service vector against both the database
 * and the client that has to render the result.
 */
export class PageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = DEFAULT_PAGE;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_LIMIT)
  @Max(MAX_LIMIT)
  limit: number = DEFAULT_LIMIT;

  /** Documents to skip, derived from page/limit for direct use in a query. */
  get skip(): number {
    return (this.page - DEFAULT_PAGE) * this.limit;
  }
}

/**
 * Generic query parameters every list endpoint extends.
 * Defaults are applied here rather than in services so that a caller who omits
 * them still gets a fully populated, validated instance.
 *
 * `sort` is a free string here and is ALWAYS resolved through an allowlist
 * before it reaches the database — see `common/query-safety.ts`. It is never
 * interpolated into a sort specification directly.
 */
export class PaginationQueryDto extends PageQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SORT_LENGTH)
  sort?: string;

  @IsOptional()
  @IsEnum(SortOrder)
  order: SortOrder = SortOrder.ASC;
}
