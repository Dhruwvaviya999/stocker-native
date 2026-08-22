import { Controller, Get } from '@nestjs/common';

import { Public } from '../auth/decorators/public.decorator';
import type { HealthResponseDto } from './dto/health-response.dto';
import { HealthService } from './health.service';

/**
 * Liveness/readiness probe.
 *
 * Deliberately unauthenticated and unversioned: orchestrators and uptime
 * monitors expect a stable, credential-free `GET /health`. `main.ts` excludes
 * this route from the `api/v1` global prefix to keep it at the root, so the
 * controller path alone is the final path.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  /**
   * Returns the raw payload only — the global ResponseInterceptor adds the
   * `{ success, data, timestamp, path }` envelope around it.
   */
  // A liveness probe must never require credentials — it has to answer even
  // when the auth layer or the token issuer is exactly what is broken.
  @Public()
  @Get()
  getHealth(): HealthResponseDto {
    return this.healthService.getHealth();
  }
}
