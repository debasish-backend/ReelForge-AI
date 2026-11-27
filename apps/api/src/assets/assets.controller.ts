import {
  Controller,
  BadRequestException,
  Body,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { HttpException, HttpStatus } from "@nestjs/common";
import type { Request, Response } from "express";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { assetPageSchema } from "./asset.schemas";
import { AssetsService } from "./assets.service";

@Controller("assets")
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Get()
  list(@Query() query: Record<string, string | undefined>) {
    const parsed = assetPageSchema.safeParse(query);
    if (!parsed.success)
      throw new BadRequestException({
        code: "INVALID_PAGINATION",
        message: "Asset query is invalid",
        details: parsed.error.issues,
      });
    return this.assets.list(parsed.data);
  }

  @Post("import")
  import(
    @Req() request: Request,
    @Query("kind") kind: string,
    @Query("name") name: string,
    @Query("license") license?: string,
    @Query("source") source?: string,
  ) {
    return this.assets.importStream(request, { kind, name, license, source });
  }

  @Get(":assetId")
  get(@Param("assetId") assetId: string) {
    return this.assets.get(assetId);
  }

  @Patch(":assetId")
  update(@Param("assetId") assetId: string, @Body() body: unknown) {
    return this.assets.update(assetId, body);
  }

  @Delete(":assetId")
  remove(@Param("assetId") assetId: string) {
    return this.assets.remove(assetId);
  }

  @Get(":assetId/thumbnail")
  async thumbnail(
    @Param("assetId") assetId: string,
    @Res() response: Response,
  ): Promise<void> {
    const { path } = await this.assets.resolveContent(assetId, true);
    await this.streamFile(path, response, undefined, "image/jpeg", "inline");
  }

  @Get(":assetId/proxy")
  async proxy(
    @Param("assetId") assetId: string,
    @Headers("range") range: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const { path } = await this.assets.resolveProxy(assetId);
    await this.streamFile(path, response, range, "video/mp4", "inline");
  }

  @Get(":assetId/content")
  async content(
    @Param("assetId") assetId: string,
    @Headers("range") range: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const { asset, path } = await this.assets.resolveContent(assetId);
    await this.streamFile(
      path,
      response,
      range,
      asset.mimeType,
      asset.kind === "font" ? "attachment" : "inline",
      asset.originalName,
    );
  }

  private async streamFile(
    path: string,
    response: Response,
    range: string | undefined,
    mimeType: string,
    disposition: "inline" | "attachment",
    filename = "thumbnail.jpg",
  ): Promise<void> {
    const details = await stat(path);
    const size = details.size;
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range) {
      const matched = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!matched || (!matched[1] && !matched[2]) || range.includes(",")) {
        response.setHeader("Content-Range", `bytes */${size}`);
        throw new HttpException(
          {
            code: "INVALID_RANGE",
            message: "Only one byte range is supported",
          },
          HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
        );
      }
      if (matched[1]) {
        start = Number(matched[1]);
        end = matched[2] ? Number(matched[2]) : size - 1;
      } else {
        const suffix = Number(matched[2]);
        if (suffix <= 0) {
          response.setHeader("Content-Range", `bytes */${size}`);
          throw new HttpException(
            {
              code: "INVALID_RANGE",
              message: "Requested byte range is not satisfiable",
            },
            HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
          );
        }
        start = Math.max(0, size - suffix);
      }
      end = Math.min(end, size - 1);
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start >= size ||
        end < start
      ) {
        response.setHeader("Content-Range", `bytes */${size}`);
        throw new HttpException(
          {
            code: "INVALID_RANGE",
            message: "Requested byte range is not satisfiable",
          },
          HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
        );
      }
      status = 206;
      response.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    response.status(status);
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Length", end - start + 1);
    response.setHeader("Content-Type", mimeType);
    response.setHeader(
      "Content-Disposition",
      `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    response.setHeader("Last-Modified", details.mtime.toUTCString());
    response.setHeader("Cache-Control", "private, max-age=3600");
    const file = createReadStream(path, { start, end });
    file.on("error", () => response.destroy());
    file.pipe(response);
  }
}
