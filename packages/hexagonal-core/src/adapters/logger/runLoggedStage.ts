import type { Result } from "neverthrow";

import type { BaseError } from "../../domain/errors/index.js";
import type {
  Logger,
  LogLevel,
  LogProperties,
} from "../../domain/ports/outbound/index.js";

import { logDomainError } from "./logDomainError.js";
import { logThrownValue } from "./logThrownValue.js";

/** Properties identifying the request stage that failed. */
export type StageContext = LogProperties & { readonly stage: string };

/**
 * Runs one stage of a request and logs its failure, if any, on a child logger
 * carrying `context`. The result is returned as is and a thrown value is
 * rethrown unchanged, so logging never alters the control flow.
 * `clientErrorLevelOf` can lower the level of expected client-side errors.
 */
export const runLoggedStage = async <T, E extends BaseError>(
  logger: Logger | undefined,
  context: StageContext,
  run: () => Promise<Result<T, E>> | Result<T, E>,
  clientErrorLevelOf?: (error: E) => LogLevel,
): Promise<Result<T, E>> => {
  let result: Result<T, E>;
  try {
    result = await run();
  } catch (error) {
    if (logger) logThrownValue(logger.with(context), error);
    throw error;
  }
  if (logger && result.isErr()) {
    logDomainError(
      logger.with(context),
      result.error,
      clientErrorLevelOf?.(result.error),
    );
  }
  return result;
};
