import type { BaseError } from "../../domain/errors/index.js";
import type { Logger, LogLevel } from "../../domain/ports/outbound/index.js";

import {
  type ErrorKind,
  errorMetadata,
} from "../error-mapper/errorHttpMetadata.js";
import { getValidationIssueSummary } from "../validator/validationIssueSummary.js";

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
 * The message of an error built from schema issues can quote request data, so
 * it is replaced by the number of issues, their codes and the request parts
 * they belong to. Any other message is logged as is.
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

  const issueSummary = getValidationIssueSummary(error);
  logger[clientErrorLevel](
    `${error.kind}: ${issueSummary ? "schema validation failed" : error.message}`,
    { ...itemProperties, ...issueSummary },
  );
};
