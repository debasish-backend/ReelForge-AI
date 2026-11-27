import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { validateRuntimeConfig } from "./runtime-config";
import { ApiExceptionFilter } from "./api-exception.filter";
import { Server } from "socket.io";
import { RenderEventsService } from "./render-queue/render-events.service";
import { RenderQueueService } from "./render-queue/render-queue.service";
import { maintenanceLockActive } from "./maintenance/maintenance-lock";
import { StructuredLogger } from "./structured-logger";
import type { NextFunction, Request, Response } from "express";

async function bootstrap(): Promise<void> {
  const config = validateRuntimeConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new StructuredLogger(),
    bodyParser: false,
  });
  app.use((request: Request, response: Response, next: NextFunction) => {
    if (
      maintenanceLockActive() &&
      !request.path.startsWith("/api/v1/diagnostics") &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
    ) {
      response.status(503).json({
        code: "MAINTENANCE_IN_PROGRESS",
        message:
          "Local data is being backed up or restored. Try again shortly.",
      });
      return;
    }
    next();
  });
  app.useBodyParser("json", { limit: "2mb" });
  app.useGlobalFilters(new ApiExceptionFilter());
  app.setGlobalPrefix("api/v1");
  app.enableCors({
    origin: config.webOrigin,
    methods: ["GET", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Range"],
  });
  const server = app.getHttpServer();
  const sockets = new Server(server, {
    cors: { origin: config.webOrigin, methods: ["GET", "POST"] },
  });
  app.get(RenderEventsService).attach(sockets);
  app.enableShutdownHooks();
  server.requestTimeout = 15 * 60 * 1000;
  await app.listen(config.apiPort, config.apiHost);
  app.get(RenderQueueService).start();
}
void bootstrap();
