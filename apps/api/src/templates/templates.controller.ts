import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { TemplatesService } from "./templates.service";

@Controller()
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}
  @Get("templates") list() {
    return this.templates.list();
  }
  @Post("templates/:slug/instantiate") instantiate(
    @Param("slug") slug: string,
    @Body() body: unknown,
  ) {
    return this.templates.instantiate(slug, body);
  }
  @Get("brand-profiles") brands() {
    return this.templates.listBrands();
  }
  @Post("brand-profiles") createBrand(@Body() body: unknown) {
    return this.templates.saveBrand(body);
  }
  @Patch("brand-profiles/:id") updateBrand(
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.templates.saveBrand(body, id);
  }
  @Delete("brand-profiles/:id") removeBrand(@Param("id") id: string) {
    return this.templates.removeBrand(id);
  }
}
