import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { ErrorCode } from '@/common';

import { Brand, type BrandDocument } from './schemas/brand.schema';
import { TaxonomyService } from './taxonomy.service';

/**
 * Product brands, scoped to one company. See {@link CategoriesService} — the
 * two are the same service with a different collection and different codes.
 */
@Injectable()
export class BrandsService extends TaxonomyService<Brand> {
  constructor(
    @InjectModel(Brand.name)
    brandModel: Model<BrandDocument>,
  ) {
    super(
      brandModel as unknown as Model<Brand>,
      { singular: 'Brand' },
      {
        notFound: ErrorCode.BRAND_NOT_FOUND,
        alreadyExists: ErrorCode.BRAND_ALREADY_EXISTS,
        inactive: ErrorCode.BRAND_INACTIVE,
      },
    );
  }
}
