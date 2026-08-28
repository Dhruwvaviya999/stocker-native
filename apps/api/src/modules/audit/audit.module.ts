import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuditQueryService } from './audit-query.service';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { AuditLog, AuditLogSchema } from './schemas/audit-log.schema';

/**
 * The audit trail.
 *
 * ==================== WHY THIS ONE IS `@Global` ====================
 * Almost every other module writes to it. Companies, catalog, inventory,
 * purchasing and sales each record their own events, and the alternative is
 * five `imports: [AuditModule]` entries plus the import-cycle risk that comes
 * with a module that already sits underneath several of them.
 *
 * `@Global` is used sparingly in this codebase and the bar for it is: the thing
 * is infrastructure, it is stateless, and it points at nothing. This qualifies
 * on all three. `AuditService` depends only on its own model, so it introduces
 * no edge into the dependency graph and cannot create a cycle — the same
 * argument `SequenceModule` makes for document numbering.
 *
 * DEPENDS ON NOTHING, and that direction is load-bearing. If this module
 * imported the modules it audits, every one of them would be importing a module
 * that imports them back.
 * ==================================================================
 */
@Global()
@Module({
  imports: [MongooseModule.forFeature([{ name: AuditLog.name, schema: AuditLogSchema }])],
  controllers: [AuditController],
  providers: [AuditService, AuditQueryService],
  // The WRITE service is exported; the query service is not. Reading the audit
  // trail is what the controller is for, and a domain service that read it
  // would be building behaviour on top of history — which is how an audit trail
  // stops being a record and becomes a data source that must not be wrong.
  exports: [AuditService],
})
export class AuditModule {}
