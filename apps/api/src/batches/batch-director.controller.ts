import { Body, Controller, Get, Param, Patch, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { BatchDirectorService } from "./batch-director.service";

@Controller("batches")
export class BatchDirectorController {
  constructor(private readonly batches: BatchDirectorService) {}

  @Post("preview") preview(@Body() body: unknown) {
    return this.batches.preview(body);
  }

  @Post("suggest-scenes") suggestScenes(@Body() body: unknown) {
    return this.batches.suggest(body);
  }

  @Get() list() {
    return this.batches.list();
  }

  @Post() create(@Body() body: unknown) {
    return this.batches.create(body);
  }

  @Get(":batchId") get(@Param("batchId") batchId: string) {
    return this.batches.get(batchId);
  }

  @Patch(":batchId/items/:reelId") updateItem(
    @Param("batchId") batchId: string,
    @Param("reelId") reelId: string,
    @Body() body: unknown,
  ) {
    return this.batches.updateItem(batchId, reelId, body);
  }

  @Post(":batchId/enqueue") enqueue(
    @Param("batchId") batchId: string,
    @Body() body: unknown,
  ) {
    return this.batches.enqueue(batchId, body);
  }

  @Post(":batchId/cancel") cancel(@Param("batchId") batchId: string) {
    return this.batches.cancel(batchId);
  }

  @Post(":batchId/retry") retry(@Param("batchId") batchId: string) {
    return this.batches.retry(batchId);
  }

  @Get(":batchId/items/:reelId/captions")
  async captions(
    @Param("batchId") batchId: string,
    @Param("reelId") reelId: string,
    @Res() response: Response,
  ): Promise<void> {
    const captions = await this.batches.captions(batchId, reelId);
    response.setHeader("Content-Type", "application/x-subrip; charset=utf-8");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${captions.fileName}"`,
    );
    response.setHeader("Cache-Control", "private, no-store");
    response.status(200).send(captions.content);
  }
}
