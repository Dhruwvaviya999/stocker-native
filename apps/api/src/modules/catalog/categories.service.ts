import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { ErrorCode } from '@/common';
import { AuditService } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';

import { Category, type CategoryDocument } from './schemas/category.schema';
import { TaxonomyService } from './taxonomy.service';

/**
 * Product categories, scoped to one company.
 *
 * The behaviour lives in {@link TaxonomyService} — categories and brands are
 * the same shape with the same invariants. This class supplies only what
 * differs: the collection, the noun used in messages, and the error codes a
 * client distinguishes on.
 */
@Injectable()
export class CategoriesService extends TaxonomyService<Category> {
  constructor(
    @InjectModel(Category.name)
    categoryModel: Model<CategoryDocument>,
    audit: AuditService,
  ) {
    super(
      categoryModel as unknown as Model<Category>,
      { singular: 'Category' },
      {
        notFound: ErrorCode.CATEGORY_NOT_FOUND,
        alreadyExists: ErrorCode.CATEGORY_ALREADY_EXISTS,
        inactive: ErrorCode.CATEGORY_INACTIVE,
      },
      audit,
      {
        targetType: AuditTargetType.CATEGORY,
        created: AuditAction.CATEGORY_CREATED,
        updated: AuditAction.CATEGORY_UPDATED,
        deactivated: AuditAction.CATEGORY_DEACTIVATED,
        reactivated: AuditAction.CATEGORY_REACTIVATED,
      },
    );
  }
}
