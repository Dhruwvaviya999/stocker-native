import { Controller, Get, Param, Query } from '@nestjs/common';

import type { PaginatedResult } from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { CurrentCompany } from '@/modules/authz/decorators/current-company.decorator';
import { RequirePermissions } from '@/modules/authz/decorators/require-permissions.decorator';

import { AuditQueryService } from './audit-query.service';
import { AuditQueryDto } from './dto/audit-request.dto';
import type { AuditLogView } from './dto/audit-response.dto';

/**
 * The audit trail, read-only.
 *
 * ==================== TWO ROUTES, AND NO MORE ====================
 * There is no `POST /audit-logs` — records are written by the services that
 * perform the operations, never by a client, because a client-writable audit
 * trail records what a client is willing to admit to.
 *
 * There is no `PATCH /audit-logs/:id` and no `DELETE /audit-logs/:id`, and
 * adding either would be a defect rather than a feature. An action recorded in
 * error is answered by the corrective operation, which writes its own record;
 * both then stand, and the sequence is the history. A trail that can be edited
 * is not evidence of anything.
 *
 * Nest returns 404 for a method with no handler, so those verbs are refused by
 * the router with nothing for a caller to probe. `audit.e2e.spec.ts` asserts it
 * rather than assuming it.
 * ================================================================
 *
 * Both routes require `audit:read`, which MANAGER and ADMIN hold and STAFF does
 * not. The company comes from the verified context — never from a parameter —
 * so there is no company id in either path for a caller to change.
 *
 * @see docs/audit.md
 */
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly auditQuery: AuditQueryService) {}

  @RequirePermissions('audit:read')
  @Get()
  async list(
    @CurrentCompany() company: CompanyContext,
    @Query() query: AuditQueryDto,
  ): Promise<PaginatedResult<AuditLogView>> {
    return this.auditQuery.list(company, query);
  }

  @RequirePermissions('audit:read')
  @Get(':id')
  async findOne(
    @CurrentCompany() company: CompanyContext,
    @Param('id') id: string,
  ): Promise<AuditLogView> {
    return this.auditQuery.findById(company, id);
  }
}
