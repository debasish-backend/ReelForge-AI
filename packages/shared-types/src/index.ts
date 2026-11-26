export type LocalService = "web" | "api" | "worker";

export interface HealthResponse {
  status: "ok";
  service: "api" | "worker";
  database?: "ready";
}

export interface ApiErrorResponse {
  code: string;
  message: string;
  details?: unknown;
  requestId: string;
}
