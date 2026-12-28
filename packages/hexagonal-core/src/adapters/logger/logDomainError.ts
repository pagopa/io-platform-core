import type { BaseError } from "../../domain/errors/index.js";
import type { Logger, LogLevel } from "../../domain/ports/outbound/index.js";

import {
  type ErrorKind,
  errorMetadata,
} from "../error-mapper/errorHttpMetadata.js";

/** Status assumed for a `kind` the error mapper does not know (as it does). */
const UNKNOWN_KIND_STATUS = 500;

const statusOf = (kind: string): number =>
  Object.hasOwn(errorMetadata, kind)
    ? errorMetadata[kind as ErrorKind].status
    : UNKNOWN_KIND_STATUS;

/**
 * Logs a domain error returned through a `Result` error channel, choosing the
 * telemetry item from the HTTP status associated with its `kind` in
 * `errorMetadata` (the same table used by the core error mapper):
 *
 *  - server-side failures (status `>= 500`, e.g. `GenericError`,
 *    `BadGatewayError` or an unknown `kind`) are tracked as exceptions, which
 *    trace-based log sampling never drops;
 *  - client-side failures (status `< 500`, e.g. `ValidationError`,
 *    `NotFoundError`) are logged as warnings, or at `clientErrorLevel`, and
 *    follow the trace sampling.
 *
 * Both items carry the `errorKind` property; bind any other context to the
 * logger with `logger.with(...)`.
 *
 * @param logger Logger to write to (typically a child bound to a component).
 * @param error The domain error to log.
 * @param clientErrorLevel Level used for client-side failures.
 */
export const logDomainError = (
  logger: Logger,
  error: BaseError,
  clientErrorLevel: LogLevel = "warn",
): void => {
  const itemProperties = { errorKind: error.kind };

  if (statusOf(error.kind) >= 500) {
    logger.trackException({ error, properties: itemProperties });
    return;
  }

  logger[clientErrorLevel](`${error.kind}: ${error.message}`, itemProperties);
};
