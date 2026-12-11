import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppInsightsTelemetryClient } from "../applicationInsightsLogger.js";

import { makeApplicationInsightsLogger } from "../applicationInsightsLogger.js";
import { AppInsightsSeverity } from "../severity.js";

const makeClientMock = (): AppInsightsTelemetryClient => ({
  flush: vi.fn(async () => undefined),
  trackEvent: vi.fn(),
  trackException: vi.fn(),
  trackTrace: vi.fn(),
});

describe("makeApplicationInsightsLogger", () => {
  let client: AppInsightsTelemetryClient;

  beforeEach(() => {
    client = makeClientMock();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
    const logger = makeApplicationInsightsLogger({ client });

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

  it("does not propagate a client.trackTrace failure from warn()", () => {
    const trackTrace = vi.spyOn(client, "trackTrace").mockImplementation(() => {
      throw new Error("trackTrace failed");
    });
    const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
    const logger = makeApplicationInsightsLogger({ client });

    expect(() => logger.warn("User not found")).not.toThrow();
    expect(trackTrace).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      "Failed to send Application Insights telemetry (trackTrace).",
    );
  });

  it("does not propagate a client.trackException failure from trackException()", () => {
    const trackException = vi
      .spyOn(client, "trackException")
      .mockImplementation(() => {
        throw new Error("trackException failed");
      });
    const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
    const logger = makeApplicationInsightsLogger({ client });

    expect(() =>
      logger.trackException({ error: new Error("use case failed") }),
    ).not.toThrow();
    expect(trackException).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      "Failed to send Application Insights telemetry (trackException).",
    );
  });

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
