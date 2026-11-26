import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { validateRuntimeConfig } from "./runtime-config";
import { ApiExceptionFilter } from "./api-exception.filter";
import { Server } from "socket.io";
import { RenderEventsService } from "./render-queue/render-events.service";
import { RenderQueueService } from "./render-queue/render-queue.service";

async function bootstrap(): Promise<void> {
  const config = validateRuntimeConfig();
  const app = await NestFactory.create(AppModule, {
    logger: ["error", "warn", "log"],
  });
  app.useGlobalFilters(new ApiExceptionFilter());
  app.setGlobalPrefix("api/v1");
  app.enableCors({
    origin: "http://127.0.0.1:5173",
    methods: ["GET", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Range"],
  });
  const server = app.getHttpServer();
  const sockets = new Server(server, {
    cors: { origin: "http://127.0.0.1:5173", methods: ["GET", "POST"] },
  });
  app.get(RenderEventsService).attach(sockets);
  app.enableShutdownHooks();
  server.requestTimeout = 15 * 60 * 1000;
  await app.listen(config.apiPort, config.apiHost);
  app.get(RenderQueueService).start();
}
void bootstrap();
