import { Injectable, OnModuleDestroy } from "@nestjs/common";
import type { Server } from "socket.io";

export type RenderEvent = {
  jobId: string;
  attempt: number;
  sequence: number;
  progress: number;
  status: string;
};

@Injectable()
export class RenderEventsService implements OnModuleDestroy {
  private server?: Server;

  attach(server: Server): void {
    this.server = server;
  }

  emitStatus(event: RenderEvent): void {
    this.server?.emit("render.status", event);
  }

  emitProgress(event: RenderEvent): void {
    this.server?.emit("render.progress", event);
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.server) return;
    const current = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => current.close(() => resolve()));
  }
}
