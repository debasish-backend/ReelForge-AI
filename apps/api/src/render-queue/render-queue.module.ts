import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database.module";
import { RenderQueueController } from "./render-queue.controller";
import { RenderEventsService } from "./render-events.service";
import { RenderQueueService } from "./render-queue.service";

@Module({
  imports: [DatabaseModule],
  controllers: [RenderQueueController],
  providers: [RenderQueueService, RenderEventsService],
  exports: [RenderQueueService, RenderEventsService],
})
export class RenderQueueModule {}
