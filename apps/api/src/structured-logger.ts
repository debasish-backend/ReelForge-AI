import type { LoggerService } from "@nestjs/common";

type LogLevel = "log" | "warn" | "error" | "debug" | "verbose" | "fatal";

export class StructuredLogger implements LoggerService {
  private write(level: LogLevel, message: unknown, context?: string): void {
    const output = JSON.stringify({
      timestamp: new Date().toISOString(),
      level: level === "log" ? "info" : level,
      service: "reelforge-api",
      context: context ?? "Application",
      message: typeof message === "string" ? message : String(message),
    });
    if (level === "error" || level === "fatal")
      process.stderr.write(`${output}\n`);
    else process.stdout.write(`${output}\n`);
  }

  log(message: unknown, context?: string): void {
    this.write("log", message, context);
  }
  warn(message: unknown, context?: string): void {
    this.write("warn", message, context);
  }
  error(message: unknown, _stack?: string, context?: string): void {
    this.write("error", message, context);
  }
  debug(message: unknown, context?: string): void {
    this.write("debug", message, context);
  }
  verbose(message: unknown, context?: string): void {
    this.write("verbose", message, context);
  }
  fatal(message: unknown, context?: string): void {
    this.write("fatal", message, context);
  }
}
