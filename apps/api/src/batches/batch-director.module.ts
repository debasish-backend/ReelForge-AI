import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database.module";
import { DiscoveryModule } from "../discovery/discovery.module";
import { ProjectsModule } from "../projects/projects.module";
import { RenderQueueModule } from "../render-queue/render-queue.module";
import { BatchDirectorController } from "./batch-director.controller";
import { BatchDirectorService } from "./batch-director.service";

@Module({
  imports: [DatabaseModule, DiscoveryModule, ProjectsModule, RenderQueueModule],
  controllers: [BatchDirectorController],
  providers: [BatchDirectorService],
})
export class BatchDirectorModule {}
