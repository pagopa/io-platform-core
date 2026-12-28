import type {
  DomainEvent,
  Logger,
  LogLevel,
  LogProperties,
  TrackedException,
} from "../../domain/ports/outbound/index.js";

import { type AppInsightsSeverity, toAppInsightsSeverity } from "./severity.js";

/**
 * Custom-event attribute that `SamplingExemptionsLogRecordProcessor`
 * (`@pagopa/azure-tracing`) reads to keep an event whose trace was sampled out.
 */
const SAMPLING_ENABLED_ATTRIBUTE = "samplingEnabled";

/**
 * Minimal structural surface consumed from the corporate tracing library
 * (Tech Radar `pagopa-azure-tracing`, npm `@pagopa/azure-tracing`). Depending
 * on this seam — rather than the full vendor client — keeps the adapter
 * testable and decoupled.
 */
export interface AppInsightsTelemetryClient {
  /** Flush buffered telemetry (optional on the vendor client). */
  flush?(): Promise<void> | void;
  trackEvent(telemetry: {
    name: string;
    properties?: Record<string, unknown>;
  }): void;
  trackException(telemetry: {
    exception: Error;
    properties?: Record<string, unknown>;
  }): void;
  trackTrace(telemetry: {
    message: string;
    properties?: Record<string, unknown>;
    severity: AppInsightsSeverity;
  }): void;
}

/** Dependencies for {@link makeApplicationInsightsLogger} (Dependency Injection). */
export interface ApplicationInsightsLoggerDeps {
  /**
   * Properties merged into every emitted item (env, region, …).
   * Call-site / child-context properties take precedence over these.
   */
  readonly baseProperties?: LogProperties;
  /** Pre-initialized telemetry client from the corporate tracing library. */
  readonly client: AppInsightsTelemetryClient;
  /**
   * Least severe level sent to the client; traces below it are discarded.
   * Events and exceptions are always sent. Defaults to `"info"`.
   */
  readonly minLevel?: LogLevel;
}

/**
 * Builds a {@link Logger} backed by Azure Application Insights through the
 * corporate `@pagopa/azure-tracing` library.
 *
 * SDK *initialization* (connection string, sampling, live metrics) is a
 * composition-root concern and is intentionally NOT performed here: an already
 * configured `client` is injected.
 *
 * Telemetry client failures are reported through `console.error` without
 * propagating them to the caller. Tracking methods do not await asynchronous
 * client implementations.
 *
 * @param deps Injected client, base properties and minimum level.
 * @returns A non-throwing {@link Logger}.
 */
export const makeApplicationInsightsLogger = (
  deps: ApplicationInsightsLoggerDeps,
): Logger => {
  const { baseProperties, client, minLevel = "info" } = deps;
  const minSeverity = toAppInsightsSeverity(minLevel);

  /** Merge base + call-site properties (call-site wins). */
  const merge = (properties?: LogProperties): Record<string, unknown> => ({
    ...baseProperties,
    ...properties,
  });

  const sendTelemetrySafely = (
    operation: "trackEvent" | "trackException" | "trackTrace",
    send: () => unknown,
  ): void => {
    const reportFailure = () =>
      console.error(
        `Failed to send Application Insights telemetry (${operation}).`,
      );

    try {
      // A client method typed as returning void can still return a promise.
      const result = send();
      if (result !== undefined) {
        void Promise.resolve(result).catch(reportFailure);
      }
    } catch {
      reportFailure();
    }
  };

  const trace = (
    level: LogLevel,
    message: string,
    properties?: LogProperties,
  ): void => {
    const severity = toAppInsightsSeverity(level);
    if (severity < minSeverity) return;

    sendTelemetrySafely("trackTrace", () =>
      client.trackTrace({ message, properties: merge(properties), severity }),
    );
  };

  const logger: Logger = {
    debug: (message, properties) => trace("debug", message, properties),
    error: (message, properties) => trace("error", message, properties),
    flush: async () => {
      try {
        await client.flush?.();
      } catch (err) {
        console.error("Failed to flush Application Insights telemetry.", err);
      }
    },
    info: (message, properties) => trace("info", message, properties),
    trackEvent: (event: DomainEvent) =>
      sendTelemetrySafely("trackEvent", () =>
        client.trackEvent({
          name: event.name,
          properties: merge(event.properties),
        }),
      ),
    trackException: (exception: TrackedException) =>
      sendTelemetrySafely("trackException", () =>
        client.trackException({
          exception: exception.error,
          properties: merge(exception.properties),
        }),
      ),
    trackUnsampledEvent: (event: DomainEvent) =>
      sendTelemetrySafely("trackEvent", () =>
        client.trackEvent({
          name: event.name,
          properties: {
            ...merge(event.properties),
            // Set last so callers cannot re-enable sampling by accident.
            [SAMPLING_ENABLED_ATTRIBUTE]: false,
          },
        }),
      ),
    warn: (message, properties) => trace("warn", message, properties),
    with: (context: LogProperties) =>
      // Child logger: fold the new context into baseProperties.
      makeApplicationInsightsLogger({
        baseProperties: { ...baseProperties, ...context },
        client,
        minLevel,
      }),
  };

  return logger;
};
