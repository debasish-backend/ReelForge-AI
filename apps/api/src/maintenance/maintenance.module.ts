import { Module } from "@nestjs/common";
import { AssetsModule } from "../assets/assets.module";
import { DatabaseModule } from "../database.module";
import { RenderQueueModule } from "../render-queue/render-queue.module";
import { MaintenanceController } from "./maintenance.controller";
import { MaintenanceService } from "./maintenance.service";

@Module({
  imports: [AssetsModule, DatabaseModule, RenderQueueModule],
  controllers: [MaintenanceController],
  providers: [MaintenanceService],
})
export class MaintenanceModule {}
