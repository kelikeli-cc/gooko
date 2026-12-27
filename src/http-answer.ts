// JSON answers over HTTPS, and errors in the shape a request's response has them.
import type { ServerResponse } from "node:http";
import type { ErrorCode, WireError } from "./shared/error-codes.ts";

const STATUS: Record<ErrorCode, number> = {
  invalid_params: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  too_large: 413,
  rate_limited: 429,
  restarting: 503,
  not_configured: 409,
  unavailable: 503,
  timeout: 504,
  failed: 500,
};

export function sendJson(response: ServerResponse, status: number, body: unknown, closeConnection = false): void {
  if (response.headersSent || response.writableEnded || response.destroyed || response.closed) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(closeConnection ? { connection: "close" } : {}),
  });
  response.end(JSON.stringify(body));
}

export const sendError = (response: ServerResponse, error: WireError, closeConnection = false): void =>
  sendJson(response, STATUS[error.code], { error }, closeConnection);
