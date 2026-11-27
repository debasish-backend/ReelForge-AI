import { Module } from "@nestjs/common";
import { AssetsModule } from "../assets/assets.module";
import { DatabaseModule } from "../database.module";
import { RenderQueueModule } from "../render-queue/render-queue.module";
import { PlannerController } from "./planner.controller";
import { PlannerService } from "./planner.service";

@Module({
  imports: [DatabaseModule, AssetsModule, RenderQueueModule],
  controllers: [PlannerController],
  providers: [PlannerService],
})
export class PlannerModule {}
