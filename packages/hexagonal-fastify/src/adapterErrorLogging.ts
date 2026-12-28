import type { Logger } from "@pagopa/hexagonal-core/domain/ports";

import { logThrownValue } from "@pagopa/hexagonal-core/adapters/logger";

/**
 * Computes the status Fastify answers with: the one carried by the error, then
 * the one already set on the reply, `500` when neither is an error status.
 */
const effectiveStatusOf = (error: object, replyStatus: number): number => {
  const { status, statusCode } = error as {
    status?: unknown;
    statusCode?: unknown;
  };
  return (
    [statusCode, status, replyStatus].find(
      (candidate): candidate is number =>
        typeof candidate === "number" && candidate >= 400,
    ) ?? 500
  );
};

/**
 * Logs an error received by the Fastify error handler of a route: requests
 * rejected before the handler (malformed body, unsupported media type, hooks),
 * response serialization failures and errors that escaped the handler.
 *
 * Errors answered with a 4xx status are warnings, all the others are tracked as
 * exceptions. The message of a 4xx error is omitted because JSON parsers can
 * quote the request body in it.
 *
 * @param logger Logger to write to.
 * @param error The error received by the handler.
 * @param replyStatus Status set on the reply before the error was raised.
 */
export const logAdapterError = (
  logger: Logger,
  error: unknown,
  replyStatus: number,
): void => {
  const stageLogger = logger.with({ stage: "http-adapter" });
  const statusCode =
    typeof error === "object" && error !== null && !("serialization" in error)
      ? effectiveStatusOf(error, replyStatus)
      : 500;

  if (statusCode >= 500) {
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
