import { Controller, Get } from "@nestjs/common";
import type { HealthResponse } from "@reelforge/shared-types" with { "resolution-mode": "import" };
import { DatabaseService } from "./database.service";
@Controller()
export class HealthController {
  constructor(private readonly database: DatabaseService) {}
  @Get("health")
  async health(): Promise<HealthResponse> {
    await this.database.$queryRaw`SELECT 1`;
    return { status: "ok", service: "api", database: "ready" };
  }
}
