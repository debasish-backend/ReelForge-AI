import { Body, Controller, Get, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { AudioStudioService } from "./audio-studio.service";

@Controller("audio-studio")
export class AudioStudioController {
  constructor(private readonly audio: AudioStudioService) {}

  @Get("voices")
  voices(@Query("language") language?: string) {
    return this.audio.voices(language);
  }

  @Post("speech")
  async speech(
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const audio = await this.audio.synthesize(body);
    response
      .status(200)
      .set({
        "Content-Type": "audio/wav",
        "Content-Length": String(audio.byteLength),
        "Content-Disposition": "attachment; filename=narration.wav",
        "Cache-Control": "no-store",
      })
      .send(Buffer.from(audio));
  }
}
