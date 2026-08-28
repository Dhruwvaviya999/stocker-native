import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { ErrorCode } from '@/common';
import { AuditService } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';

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
    audit: AuditService,
  ) {
    super(
      brandModel as unknown as Model<Brand>,
      { singular: 'Brand' },
      {
        notFound: ErrorCode.BRAND_NOT_FOUND,
        alreadyExists: ErrorCode.BRAND_ALREADY_EXISTS,
        inactive: ErrorCode.BRAND_INACTIVE,
      },
      audit,
      {
        targetType: AuditTargetType.BRAND,
        created: AuditAction.BRAND_CREATED,
        updated: AuditAction.BRAND_UPDATED,
        deactivated: AuditAction.BRAND_DEACTIVATED,
        reactivated: AuditAction.BRAND_REACTIVATED,
      },
    );
  }
}
