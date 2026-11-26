import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();
    const requestId = randomUUID();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const payload =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    const body =
      typeof payload === "object" && payload !== null
        ? (payload as Record<string, unknown>)
        : { message: typeof payload === "string" ? payload : undefined };
    const statusCodes: Record<number, string> = {
      400: "BAD_REQUEST",
      404: "NOT_FOUND",
      409: "CONFLICT",
      413: "PAYLOAD_TOO_LARGE",
      415: "UNSUPPORTED_MEDIA_TYPE",
      422: "UNPROCESSABLE_ENTITY",
    };
    const message = Array.isArray(body.message)
      ? body.message.join("; ")
      : typeof body.message === "string"
        ? body.message
        : "The request could not be completed";
    response.setHeader("X-Request-Id", requestId);
    response.status(status).json({
      code:
        typeof body.code === "string"
          ? body.code
          : (statusCodes[status] ?? "INTERNAL_ERROR"),
      message,
      ...(body.details === undefined ? {} : { details: body.details }),
      requestId,
      path: request.path,
    });
  }
}
