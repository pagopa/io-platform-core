import type { Logger } from "@pagopa/hexagonal-core/domain/ports";

import { logThrownValue } from "@pagopa/hexagonal-core/adapters/logger";

/** Reads the 4xx status Fastify would answer with, if the error has one. */
const clientStatusOf = (error: object): number | undefined => {
  const { status, statusCode } = error as {
    status?: unknown;
    statusCode?: unknown;
  };
  const candidate = statusCode || status;
  return typeof candidate === "number" && candidate >= 400 && candidate < 500
    ? candidate
    : undefined;
};

/**
 * Logs an error received by the Fastify error handler of a route: requests
 * rejected before the handler (malformed body, unsupported media type, hooks),
 * response serialization failures and errors that escaped the handler.
 *
 * Errors carrying a 4xx status are warnings, all the others are tracked as
 * exceptions. The message of a 4xx error is omitted because JSON parsers can
 * quote the request body in it.
 */
export const logAdapterError = (logger: Logger, error: unknown): void => {
  const stageLogger = logger.with({ stage: "http-adapter" });
  const isObject = typeof error === "object" && error !== null;
  const statusCode =
    isObject && !("serialization" in error) ? clientStatusOf(error) : undefined;

  if (!isObject || statusCode === undefined) {
    logThrownValue(stageLogger, error);
    return;
  }

  const { code, name } = error as { code?: unknown; name?: unknown };
  const errorCode = String(
    [code, name].find((value) => typeof value === "string") ?? "UNKNOWN",
  );
  stageLogger.warn(`Request rejected by Fastify: ${errorCode}`, {
    errorCode,
    statusCode,
  });
};
