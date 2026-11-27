const configuredOrigin = import.meta.env.VITE_API_ORIGIN?.trim();

export const API_ORIGIN = configuredOrigin || "http://127.0.0.1:3000";
export const API_BASE = `${API_ORIGIN}/api/v1`;
