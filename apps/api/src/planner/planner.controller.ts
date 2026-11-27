import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import archiver from "archiver";
import { PlannerService } from "./planner.service";

@Controller("planner")
export class PlannerController {
  constructor(private readonly planner: PlannerService) {}

  @Get("calendar")
  listCalendar(@Query() query: Record<string, string | undefined>) {
    return this.planner.listCalendar(query);
  }

  @Get("exports")
  listExports() {
    return this.planner.listCompletedExports();
  }

  @Get("analytics")
  dashboard(@Query() query: Record<string, string | undefined>) {
    return this.planner.dashboard(query);
  }

  @Get("exports.csv")
  async csv(
    @Query() query: Record<string, string | undefined>,
    @Res() response: Response,
  ): Promise<void> {
    const content = await this.planner.csv(query);
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader(
      "Content-Disposition",
      'attachment; filename="reelforge-publishing-calendar.csv"',
    );
    response.setHeader("Cache-Control", "private, no-store");
    response.status(200).send(`\uFEFF${content}`);
  }

  @Post("calendar")
  create(@Body() body: unknown) {
    return this.planner.create(body);
  }

  @Get("calendar/:entryId")
  get(@Param("entryId") entryId: string) {
    return this.planner.get(entryId);
  }

  @Patch("calendar/:entryId")
  update(@Param("entryId") entryId: string, @Body() body: unknown) {
    return this.planner.update(entryId, body);
  }

  @Delete("calendar/:entryId")
  remove(@Param("entryId") entryId: string) {
    return this.planner.remove(entryId);
  }

  @Post("calendar/:entryId/analytics")
  saveAnalytics(@Param("entryId") entryId: string, @Body() body: unknown) {
    return this.planner.saveAnalytics(entryId, body);
  }

  @Get("calendar/:entryId/bundle")
  async bundle(
    @Param("entryId") entryId: string,
    @Res() response: Response,
  ): Promise<void> {
    const bundle = await this.planner.resolveBundle(entryId);
    response.setHeader("Content-Type", "application/zip");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="reelforge-post-${bundle.id}.zip"`,
    );
    response.setHeader("Cache-Control", "private, no-store");
    const archive = archiver("zip", { zlib: { level: 6 } });
    archive.on("error", (error) => response.destroy(error));
    response.on("close", () => {
      if (!response.writableEnded) void archive.abort();
    });
    archive.pipe(response);
    archive.file(bundle.videoPath, { name: "reel.mp4" });
    archive.file(bundle.coverPath, { name: bundle.coverFileName });
    archive.append(`${bundle.caption}\n`, { name: "caption.txt" });
    archive.append(`${JSON.stringify(bundle.metadata, null, 2)}\n`, {
      name: "post.json",
    });
    await archive.finalize();
  }
}
