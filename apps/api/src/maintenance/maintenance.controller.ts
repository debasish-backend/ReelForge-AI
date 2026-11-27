import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { createReadStream } from "node:fs";
import { MaintenanceService } from "./maintenance.service";

@Controller("diagnostics")
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get()
  diagnostics() {
    return this.maintenance.diagnostics();
  }

  @Post("cleanup")
  cleanup() {
    return this.maintenance.cleanup();
  }

  @Get("backup")
  async backup(@Res() response: Response): Promise<void> {
    const backup = await this.maintenance.createBackup();
    response.setHeader("Content-Type", "application/gzip");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${backup.name}"`,
    );
    response.setHeader("Content-Length", backup.bytes);
    response.setHeader("Cache-Control", "no-store");
    const stream = createReadStream(backup.path);
    stream.on("error", () => response.destroy());
    response.on(
      "close",
      () => void this.maintenance.disposeBackup(backup.path),
    );
    stream.pipe(response);
  }

  @Post("restore")
  @HttpCode(HttpStatus.OK)
  restore(@Req() request: Request) {
    const contentType = request.headers["content-type"]?.split(";")[0];
    if (
      contentType !== "application/gzip" &&
      contentType !== "application/x-gzip"
    )
      throw new BadRequestException({
        code: "BACKUP_CONTENT_TYPE_INVALID",
        message: "Upload a ReelForge .tar.gz backup archive",
      });
    return this.maintenance.restoreBackup(request);
  }
}
