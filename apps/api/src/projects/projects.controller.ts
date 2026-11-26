import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { paginationSchema } from "./project.schemas";
import { ProjectsService } from "./projects.service";

@Controller("projects")
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  list(@Query() query: Record<string, string | undefined>) {
    const page = paginationSchema.safeParse({
      page: query.page,
      pageSize: query.pageSize,
    });
    if (!page.success)
      throw new BadRequestException({
        code: "INVALID_PAGINATION",
        message: "Pagination values are invalid",
        details: page.error.issues,
      });
    const search = query.search?.trim();
    if (search && search.length > 100)
      throw new BadRequestException({
        code: "INVALID_SEARCH",
        message: "Search is limited to 100 characters",
      });
    return this.projects.list(
      page.data.page,
      page.data.pageSize,
      search || undefined,
    );
  }

  @Post()
  create(@Body() body: unknown) {
    return this.projects.create(body);
  }

  @Get(":projectId")
  get(@Param("projectId") projectId: string) {
    return this.projects.get(projectId);
  }

  @Patch(":projectId")
  update(@Param("projectId") projectId: string, @Body() body: unknown) {
    return this.projects.update(projectId, body);
  }

  @Delete(":projectId")
  remove(@Param("projectId") projectId: string) {
    return this.projects.remove(projectId);
  }

  @Get(":projectId/versions")
  versions(
    @Param("projectId") projectId: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    const page = paginationSchema.safeParse({
      page: query.page,
      pageSize: query.pageSize,
    });
    if (!page.success)
      throw new BadRequestException({
        code: "INVALID_PAGINATION",
        message: "Pagination values are invalid",
        details: page.error.issues,
      });
    return this.projects.listVersions(
      projectId,
      page.data.page,
      page.data.pageSize,
    );
  }

  @Post(":projectId/versions")
  createVersion(@Param("projectId") projectId: string, @Body() body: unknown) {
    return this.projects.createVersion(projectId, body);
  }
}
