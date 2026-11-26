import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { HealthController } from "./health.controller";
import { DatabaseModule } from "./database.module";
import { ProjectsModule } from "./projects/projects.module";
import { AssetsModule } from "./assets/assets.module";
import { RenderQueueModule } from "./render-queue/render-queue.module";
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    ProjectsModule,
    AssetsModule,
    RenderQueueModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
