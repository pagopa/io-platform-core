import type { BaseError } from "@pagopa/hexagonal-core/domain/errors";
import type { Logger, UseCase } from "@pagopa/hexagonal-core/domain/ports";

import { logDomainError } from "@pagopa/hexagonal-core/adapters/logger";
import { isNativeError } from "node:util/types";

export const UNDESCRIBABLE_THROWN_VALUE_MESSAGE =
  "Use case threw a value that cannot be safely described.";

const toTrackedError = (thrown: unknown): Error => {
  if (isNativeError(thrown)) return thrown;

  // Object coercion can run user code before the HTTP handler sees the value.
  const message =
    (typeof thrown === "object" && thrown !== null) ||
    typeof thrown === "function"
      ? UNDESCRIBABLE_THROWN_VALUE_MESSAGE
      : String(thrown);
  return new Error(message, { cause: thrown });
};

/**
 * Wraps a use case so that every error it returns is logged with
 * `logDomainError`, leaving the result untouched. Thrown native errors are
 * tracked with their original stack; other values are tracked as the cause of
 * a new error. The original value is always rethrown unchanged.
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
