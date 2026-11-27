import { Module } from "@nestjs/common";
import { AudioStudioController } from "./audio-studio.controller";
import { AudioStudioService } from "./audio-studio.service";

@Module({
  controllers: [AudioStudioController],
  providers: [AudioStudioService],
})
export class AudioStudioModule {}
