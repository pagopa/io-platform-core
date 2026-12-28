import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Logger } from "../../../domain/ports/outbound/index.js";
import type { AppInsightsTelemetryClient } from "../applicationInsightsLogger.js";

import { makeApplicationInsightsLogger } from "../applicationInsightsLogger.js";
import { AppInsightsSeverity } from "../severity.js";

const makeClientMock = (): AppInsightsTelemetryClient => ({
  flush: vi.fn(async () => undefined),
  trackEvent: vi.fn(),
  trackException: vi.fn(),
  trackTrace: vi.fn(),
});

// Each logger method and the client method it delegates to.
const telemetryCalls = [
  {
    method: "warn",
    operation: "trackTrace",
    send: (logger: Logger) => logger.warn("User not found"),
  },
  {
    method: "trackException",
    operation: "trackException",
    send: (logger: Logger) =>
      logger.trackException({ error: new Error("use case failed") }),
  },
  {
    method: "trackEvent",
    operation: "trackEvent",
    send: (logger: Logger) => logger.trackEvent({ name: "UserCreated" }),
  },
  {
    method: "trackUnsampledEvent",
    operation: "trackEvent",
    send: (logger: Logger) =>
      logger.trackUnsampledEvent({ name: "LoginCompleted" }),
  },
] as const;

describe("makeApplicationInsightsLogger", () => {
  let client: AppInsightsTelemetryClient;

  beforeEach(() => {
    client = makeClientMock();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { expected: ["info", "warn", "error"], minLevel: undefined },
    { expected: ["debug", "info", "warn", "error"], minLevel: "debug" },
    { expected: ["error"], minLevel: "error" },
  ] as const)(
    "sends only $expected with minLevel $minLevel, also from child loggers",
    ({ expected, minLevel }) => {
      const root = makeApplicationInsightsLogger({ client, minLevel });

      for (const logger of [root, root.with({ stage: "s" })]) {
        vi.mocked(client.trackTrace).mockClear();
        for (const level of ["debug", "info", "warn", "error"] as const) {
          logger[level](level);
        }
        expect(
          vi.mocked(client.trackTrace).mock.calls.map(([item]) => item.message),
        ).toEqual(expected);
      }
    },
  );

  it("sends events and exceptions whatever the minLevel", () => {
    const logger = makeApplicationInsightsLogger({ client, minLevel: "error" });

    logger.trackEvent({ name: "UserCreated" });
    logger.trackException({ error: new Error("boom") });

    expect(client.trackEvent).toHaveBeenCalledTimes(1);
    expect(client.trackException).toHaveBeenCalledTimes(1);
  });

  it("maps info() to trackTrace with Information severity + merged props", () => {
    const logger = makeApplicationInsightsLogger({
      baseProperties: { service: "svc" },
      client,
    });

    logger.info("hello", { userId: "u1" });

    expect(client.trackTrace).toHaveBeenCalledWith({
      message: "hello",
      properties: { service: "svc", userId: "u1" },
      severity: AppInsightsSeverity.Information,
    });
  });

  it.each([
    ["debug", AppInsightsSeverity.Verbose],
    ["warn", AppInsightsSeverity.Warning],
    ["error", AppInsightsSeverity.Error],
  ] as const)("maps %s() to severity %s", (method, severity) => {
    const logger = makeApplicationInsightsLogger({ client, minLevel: "debug" });

    logger[method]("m");

    expect(client.trackTrace).toHaveBeenCalledWith(
      expect.objectContaining({ severity }),
    );
  });

  it("forwards trackEvent and trackException", () => {
    const logger = makeApplicationInsightsLogger({ client });
    const error = new Error("boom");

    logger.trackEvent({ name: "UserCreated", properties: { plan: "free" } });
    logger.trackException({ error, properties: { kind: "GenericError" } });

    expect(client.trackEvent).toHaveBeenCalledWith({
      name: "UserCreated",
      properties: { plan: "free" },
    });
    expect(client.trackException).toHaveBeenCalledWith({
      exception: error,
      properties: { kind: "GenericError" },
    });
  });

  it("trackUnsampledEvent() forwards a custom event with sampling disabled that callers cannot override", () => {
    const logger = makeApplicationInsightsLogger({
      baseProperties: { env: "dev" },
      client,
    }).with({ correlationId: "c-1" });

    logger.trackUnsampledEvent({
      name: "LoginCompleted",
      properties: { plan: "free", samplingEnabled: true },
    });

    expect(client.trackEvent).toHaveBeenCalledWith({
      name: "LoginCompleted",
      properties: {
        correlationId: "c-1",
        env: "dev",
        plan: "free",
        samplingEnabled: false,
      },
    });
  });

  it("with() returns a child logger that merges context (call-site wins)", () => {
    const logger = makeApplicationInsightsLogger({
      baseProperties: { service: "svc" },
      client,
    }).with({ correlationId: "c-1" });

    logger.info("x", { service: "override" });

    expect(client.trackTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: { correlationId: "c-1", service: "override" },
      }),
    );
  });

  it.each(telemetryCalls)(
    "does not propagate a client.$operation failure from $method()",
    ({ operation, send }) => {
      const track = vi.spyOn(client, operation).mockImplementation(() => {
        throw new Error(`${operation} failed`);
      });
      const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
      const logger = makeApplicationInsightsLogger({ client });

      expect(() => send(logger)).not.toThrow();
      expect(track).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledExactlyOnceWith(
        `Failed to send Application Insights telemetry (${operation}).`,
      );
    },
  );

  it.each(telemetryCalls)(
    "reports a rejected client.$operation from $method() without waiting for telemetry",
    async ({ operation, send }) => {
      const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
      const { promise, reject } = Promise.withResolvers<undefined>();
      const track = vi
        .spyOn(client, operation)
        .mockImplementation(() => promise);

      expect(send(makeApplicationInsightsLogger({ client }))).toBeUndefined();
      expect(track).toHaveBeenCalledTimes(1);
      expect(reportError).not.toHaveBeenCalled();

      reject(new Error("export failed"));
      await promise.catch(() => undefined);

      expect(reportError).toHaveBeenCalledExactlyOnceWith(
        `Failed to send Application Insights telemetry (${operation}).`,
      );
    },
  );

  it("flush() awaits client.flush and tolerates its absence", async () => {
    const logger = makeApplicationInsightsLogger({ client });

    await expect(logger.flush()).resolves.toBeUndefined();
    expect(client.flush).toHaveBeenCalledTimes(1);

    const noFlush = makeApplicationInsightsLogger({
      client: { ...makeClientMock(), flush: undefined },
    });

    await expect(noFlush.flush()).resolves.toBeUndefined();
  });

  it.each(["throws", "rejects"] as const)(
    "reports a flush failure without rejecting when the client %s",
    async (failure) => {
      const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
      const error = new Error("export failed");
      client.flush =
        failure === "throws"
          ? () => {
              throw error;
            }
          : () => Promise.reject(error);
      const logger = makeApplicationInsightsLogger({ client });

      await expect(logger.flush()).resolves.toBeUndefined();
      expect(reportError).toHaveBeenCalledExactlyOnceWith(
        "Failed to flush Application Insights telemetry.",
        error,
      );
    },
  );
});
