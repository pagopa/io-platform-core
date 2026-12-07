import type { BaseError } from "@pagopa/hexagonal-core/domain/errors";
import type { Logger, UseCase } from "@pagopa/hexagonal-core/domain/ports";

import { logDomainError } from "@pagopa/hexagonal-core/adapters/logger";

/** Message used when a thrown value cannot be converted to a string. */
export const UNDESCRIBABLE_THROWN_VALUE_MESSAGE =
  "Use case threw a value that cannot be converted to a string.";

/**
 * Normalizes a thrown value into an `Error` to track. A non-`Error` value is
 * wrapped and kept as `cause`; if inspecting or stringifying it throws (e.g.
 * `Object.create(null)` or a throwing `toString`), a fallback message is used.
 */
const toTrackedError = (thrown: unknown): Error => {
  try {
    return thrown instanceof Error
      ? thrown
      : new Error(String(thrown), { cause: thrown });
  } catch {
    return new Error(UNDESCRIBABLE_THROWN_VALUE_MESSAGE, { cause: thrown });
  }
};

/**
 * Wraps a use case so that every error it returns is logged with
 * `logDomainError`, leaving the result untouched. A thrown exception is
 * tracked with its original stack and rethrown unchanged, so the HTTP response
 * is the same as without a logger.
 */
export const withUseCaseErrorLogging =
  <I extends object, O, E extends BaseError>(
    useCase: UseCase<I, O, E>,
    logger: Logger,
  ): UseCase<I, O, E> =>
  async (input) => {
    let result: Awaited<ReturnType<typeof useCase>>;
    try {
      result = await useCase(input);
    } catch (thrown) {
      logger.trackException({ error: toTrackedError(thrown) });
      throw thrown;
    }
    if (result.isErr()) logDomainError(logger, result.error);
    return result;
  };
