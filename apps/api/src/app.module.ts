import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { HealthController } from "./health.controller";
import { DatabaseModule } from "./database.module";
import { ProjectsModule } from "./projects/projects.module";
import { AssetsModule } from "./assets/assets.module";
import { RenderQueueModule } from "./render-queue/render-queue.module";
import { TemplatesModule } from "./templates/templates.module";
import { AudioStudioModule } from "./audio-studio/audio-studio.module";
import { DiscoveryModule } from "./discovery/discovery.module";
import { BatchDirectorModule } from "./batches/batch-director.module";
import { PlannerModule } from "./planner/planner.module";
import { MaintenanceModule } from "./maintenance/maintenance.module";
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    ProjectsModule,
    AssetsModule,
    RenderQueueModule,
    TemplatesModule,
    AudioStudioModule,
    DiscoveryModule,
    BatchDirectorModule,
    PlannerModule,
    MaintenanceModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
