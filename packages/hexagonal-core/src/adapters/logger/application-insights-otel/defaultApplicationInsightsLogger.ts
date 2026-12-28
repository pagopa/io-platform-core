import type { Logger, LogLevel } from "../../../domain/ports/outbound/index.js";

import { makeApplicationInsightsLogger } from "../applicationInsightsLogger.js";
import { makeApplicationInsightsTelemetryClient } from "./telemetryClient.js";

/** Options for {@link makeDefaultApplicationInsightsLogger}. */
export interface DefaultApplicationInsightsLoggerOptions {
  /**
   * Least severe level exported; traces below it are discarded. Events and
   * exceptions are always exported. Defaults to `"info"`.
   */
  readonly minLevel?: LogLevel;
  /**
   * Non-blank service name, used as the OpenTelemetry logger name. It is NOT added to
   * the item properties: the Application Insights `cloud_RoleName` comes from
   * the `OTEL_SERVICE_NAME` environment variable.
   */
  readonly serviceName: string;
}

/**
 * Builds a ready-to-use {@link Logger} that sends telemetry to Azure Monitor
 * (Application Insights) through the corporate `@pagopa/azure-tracing`
 * library.
 *
 * The Azure Monitor SDK is NOT initialized here: call `initAzureMonitor` from
 * `@pagopa/azure-tracing/azure-monitor` in a module preloaded with
 * `node --import` before any application code runs.
 *
 * For a custom telemetry client use `makeApplicationInsightsLogger` from
 * `@pagopa/hexagonal-core/adapters/logger`.
 *
 * @param options The service name and the minimum level.
 * @returns A non-throwing {@link Logger}.
 * @throws {TypeError} If `serviceName` is not a non-blank string.
 */
export const makeDefaultApplicationInsightsLogger = ({
  minLevel,
  serviceName,
}: DefaultApplicationInsightsLoggerOptions): Logger => {
  if (typeof serviceName !== "string" || serviceName.trim().length === 0) {
    throw new TypeError("serviceName must be a non-blank string.");
  }

  return makeApplicationInsightsLogger({
    client: makeApplicationInsightsTelemetryClient(serviceName),
    minLevel,
  });
};
