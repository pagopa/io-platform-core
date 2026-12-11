import {
  type LoggerProvider,
  logs,
  SeverityNumber,
} from "@opentelemetry/api-logs";
import { emitCustomEvent } from "@pagopa/azure-tracing/logger";
import { isNativeError } from "node:util/types";

import type { AppInsightsTelemetryClient } from "../applicationInsightsLogger.js";

import { toOtelSeverityNumber } from "./otelSeverity.js";

/** Azure Monitor custom dimensions only carry strings. */
const stringify = (
  properties?: Record<string, unknown>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(properties ?? {}).map(([key, value]) => [
      key,
      String(value),
    ]),
  );

const describeCause = (cause: unknown): string => {
  if (cause === undefined) {
    return "UNKNOWN CAUSE";
  }
  if (isNativeError(cause)) {
    try {
      return cause.stack ?? cause.message;
    } catch {
      return "UNREPRESENTABLE CAUSE";
    }
  }
  return (typeof cause === "object" && cause !== null) ||
    typeof cause === "function"
    ? "UNREPRESENTABLE CAUSE"
    : String(cause);
};

/**
 * Builds the {@link AppInsightsTelemetryClient} backed by the global
 * OpenTelemetry `LoggerProvider` registered by `initAzureMonitor`
 * (`@pagopa/azure-tracing`).
 *
 * Exceptions carry the `exception.type` and `exception.stacktrace` attributes
 * the Azure Monitor exporter needs to classify a record as `ExceptionData`
 * (both must be non-empty), which also makes them eligible for the sampling
 * exemptions of `SamplingExemptionsLogRecordProcessor`.
 *
 * @param loggerName OpenTelemetry logger name (instrumentation scope).
 * @returns A non-throwing telemetry client.
 */
export const makeApplicationInsightsTelemetryClient = (
  loggerName: string,
): AppInsightsTelemetryClient => {
  const logger = logs.getLogger(loggerName);

  return {
    flush: async () => {
      // Only the SDK provider exposes `forceFlush`; the no-op one does not.
      const provider: LoggerProvider & { forceFlush?: () => Promise<void> } =
        logs.getLoggerProvider();
      await provider.forceFlush?.();
    },
    trackEvent: ({ name, properties }) =>
      emitCustomEvent(name, stringify(properties))(loggerName),
    trackException: ({ exception, properties }) => {
      const type = exception.name || "Error";
      logger.emit({
        attributes: {
          ...stringify(properties),
          "exception.cause": describeCause(exception.cause),
          "exception.message": exception.message,
          "exception.stacktrace":
            exception.stack || `${type}: ${exception.message}`,
          "exception.type": type,
        },
        body: exception.message,
        severityNumber: SeverityNumber.ERROR,
      });
    },
    trackTrace: ({ message, properties, severity }) =>
      logger.emit({
        attributes: stringify(properties),
        body: message,
        severityNumber: toOtelSeverityNumber(severity),
      }),
  };
};
