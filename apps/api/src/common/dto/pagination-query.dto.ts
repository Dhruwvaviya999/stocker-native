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
 * Generic query parameters every list endpoint extends.
 * Defaults are applied here rather than in services so that a caller who omits
 * them still gets a fully populated, validated instance.
 */
export class PaginationQueryDto {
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

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SORT_LENGTH)
  sort?: string;

  @IsOptional()
  @IsEnum(SortOrder)
  order: SortOrder = SortOrder.ASC;

  /** Documents to skip, derived from page/limit for direct use in a query. */
  get skip(): number {
    return (this.page - DEFAULT_PAGE) * this.limit;
  }
}
