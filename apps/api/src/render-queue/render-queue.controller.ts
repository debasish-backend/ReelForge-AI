import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { renderJobPageSchema } from "./render-job.schemas";
import { RenderQueueService } from "./render-queue.service";

@Controller("render-jobs")
export class RenderQueueController {
  constructor(private readonly queue: RenderQueueService) {}

  @Get()
  list(@Query() query: Record<string, string | undefined>) {
    const parsed = renderJobPageSchema.safeParse(query);
    if (!parsed.success)
      throw new BadRequestException({
        code: "INVALID_PAGINATION",
        message: "Render queue query is invalid",
        details: parsed.error.issues,
      });
    return this.queue.list(parsed.data);
  }

  @Post()
  create(@Body() body: unknown) {
    return this.queue.create(body);
  }

  @Get(":jobId/export")
  async download(
    @Param("jobId") jobId: string,
    @Headers("range") range: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const { export: exportRecord, path } =
      await this.queue.resolveExport(jobId);
    const details = await stat(path);
    let start = 0;
    let end = details.size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match || (!match[1] && !match[2]) || range.includes(",")) {
        response.setHeader("Content-Range", `bytes */${details.size}`);
        response.status(416).end();
        return;
      }
      if (match[1]) {
        start = Number(match[1]);
        end = match[2] ? Number(match[2]) : end;
      } else {
        const suffixLength = Number(match[2]);
        if (suffixLength < 1) {
          response.setHeader("Content-Range", `bytes */${details.size}`);
          response.status(416).end();
          return;
        }
        start = Math.max(0, details.size - suffixLength);
      }
      end = Math.min(end, details.size - 1);
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start >= details.size ||
        end < start
      ) {
        response.setHeader("Content-Range", `bytes */${details.size}`);
        response.status(416).end();
        return;
      }
      response.status(206);
      response.setHeader(
        "Content-Range",
        `bytes ${start}-${end}/${details.size}`,
      );
    } else {
      response.status(200);
    }
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Length", end - start + 1);
    response.setHeader("Content-Type", "video/mp4");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="reelforge-${jobId}.mp4"`,
    );
    response.setHeader("ETag", `"${exportRecord.checksum}"`);
    response.setHeader("Cache-Control", "private, no-cache");
    const file = createReadStream(path, { start, end });
    file.on("error", () => response.destroy());
    file.pipe(response);
  }

  @Get(":jobId")
  get(@Param("jobId") jobId: string) {
    return this.queue.get(jobId);
  }

  @Post(":jobId/cancel")
  cancel(@Param("jobId") jobId: string) {
    return this.queue.cancel(jobId);
  }

  @Post(":jobId/retry")
  retry(@Param("jobId") jobId: string) {
    return this.queue.retry(jobId);
  }
}
