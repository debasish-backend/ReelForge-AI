import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { DiscoveryService } from "./discovery.service";

@Controller()
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Get("content/providers") providersList() {
    return this.discovery.providerList();
  }
  @Get("content/ideas") ideas() {
    return this.discovery.listIdeas();
  }
  @Post("content/ideas") createIdea(@Body() body: unknown) {
    return this.discovery.createIdea(body);
  }
  @Post("content/ideas/generate") generateIdea(@Body() body: unknown) {
    return this.discovery.generateIdea(body);
  }
  @Patch("content/ideas/:id") updateIdea(
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.discovery.updateIdea(id, body);
  }
  @Delete("content/ideas/:id") deleteIdea(@Param("id") id: string) {
    return this.discovery.removeIdea(id);
  }
  @Get("stock/search") stock(
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.discovery.searchStock(query);
  }
  @Post("stock/:mediaId/import") importStock(
    @Param("mediaId") mediaId: string,
  ) {
    return this.discovery.importStock(mediaId);
  }
}
