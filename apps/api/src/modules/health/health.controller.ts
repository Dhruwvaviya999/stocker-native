import { Controller, Get } from '@nestjs/common';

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
  @Get()
  getHealth(): HealthResponseDto {
    return this.healthService.getHealth();
  }
}
