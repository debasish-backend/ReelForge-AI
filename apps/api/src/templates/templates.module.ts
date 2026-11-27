import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database.module";
import { ProjectsModule } from "../projects/projects.module";
import { TemplatesController } from "./templates.controller";
import { TemplatesService } from "./templates.service";

@Module({
  imports: [DatabaseModule, ProjectsModule],
  controllers: [TemplatesController],
  providers: [TemplatesService],
})
export class TemplatesModule {}
