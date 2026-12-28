import { isNativeError } from "node:util/types";

import type { Logger } from "../../domain/ports/outbound/index.js";

/** Message used for thrown objects and functions that are not native errors. */
export const UNDESCRIBABLE_THROWN_VALUE_MESSAGE =
  "A value that cannot be safely described was thrown.";

const toTrackedError = (thrown: unknown): Error => {
  if (isNativeError(thrown)) return thrown;

  // Object coercion can run user code before the caller sees the value.
  const message =
    (typeof thrown === "object" && thrown !== null) ||
    typeof thrown === "function"
      ? UNDESCRIBABLE_THROWN_VALUE_MESSAGE
      : String(thrown);
  return new Error(message, { cause: thrown });
};

/**
 * Tracks a value caught by a `catch` clause as an exception. Native errors,
 * including those from another VM context, keep their original stack; any other
 * value becomes the `cause` of a new error, without calling its string
 * conversion.
 *
 * @param logger Logger to write to (typically a child bound to a component).
 * @param thrown The caught value.
 */
export const logThrownValue = (logger: Logger, thrown: unknown): void =>
  logger.trackException({ error: toTrackedError(thrown) });
