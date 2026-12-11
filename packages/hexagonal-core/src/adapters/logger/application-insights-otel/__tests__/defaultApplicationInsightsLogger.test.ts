import { AzureMonitorLogExporter } from "@azure/monitor-opentelemetry-exporter";
import { context, ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import { logs, SeverityNumber } from "@opentelemetry/api-logs";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import { SamplingExemptionsLogRecordProcessor } from "@pagopa/azure-tracing/azure-monitor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppInsightsSeverity } from "../../severity.js";
import {
  makeDefaultApplicationInsightsLogger,
  toOtelSeverityNumber,
} from "../index.js";

const SERVICE_NAME = "io-test-service";
const CUSTOM_EVENT_NAME_ATTRIBUTE = "microsoft.custom_event.name";

describe("toOtelSeverityNumber", () => {
  it.each([
    [AppInsightsSeverity.Verbose, SeverityNumber.DEBUG],
    [AppInsightsSeverity.Information, SeverityNumber.INFO],
    [AppInsightsSeverity.Warning, SeverityNumber.WARN],
    [AppInsightsSeverity.Error, SeverityNumber.ERROR],
    [AppInsightsSeverity.Critical, SeverityNumber.FATAL],
  ])("converts App Insights severity %i to OTel %i", (severity, expected) => {
    expect(toOtelSeverityNumber(severity)).toBe(expected);
  });
});

it("exports only the sampling-exempt event from a sampled-out span", async () => {
  const exporter = new InMemoryLogRecordExporter();
  const exportLogs = vi
    .spyOn(AzureMonitorLogExporter.prototype, "export")
    .mockImplementation((records, callback) => {
      exporter.export(records, callback);
      return Promise.resolve();
    });
  vi.stubEnv("APPLICATIONINSIGHTS_STATSBEAT_DISABLED", "true");

  const provider = new LoggerProvider({
    processors: [
      new SamplingExemptionsLogRecordProcessor({
        connectionString:
          "InstrumentationKey=00000000-0000-0000-0000-000000000001",
        disableOfflineStorage: true,
      }),
    ],
  });
  logs.setGlobalLoggerProvider(provider);

  const spanContext = {
    spanId: "1111111111111111",
    traceFlags: TraceFlags.NONE,
    traceId: "11111111111111111111111111111111",
  };
  const activeContext = vi
    .spyOn(context, "active")
    .mockReturnValue(trace.setSpanContext(ROOT_CONTEXT, spanContext));

  try {
    const logger = makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    });
    logger.trackEvent({ name: "RegularEvent" });
    logger.trackUnsampledEvent({ name: "ExemptEvent" });
    await provider.forceFlush();

    expect(exporter.getFinishedLogRecords()).toMatchObject([
      {
        attributes: {
          [CUSTOM_EVENT_NAME_ATTRIBUTE]: "ExemptEvent",
        },
        spanContext,
      },
    ]);
  } finally {
    activeContext.mockRestore();
    logs.disable();
    try {
      await provider.shutdown();
    } finally {
      exportLogs.mockRestore();
      vi.unstubAllEnvs();
    }
  }
});

describe("makeDefaultApplicationInsightsLogger", () => {
  let exporter: InMemoryLogRecordExporter;
  let provider: LoggerProvider;

  const records = () => exporter.getFinishedLogRecords();

  beforeEach(() => {
    exporter = new InMemoryLogRecordExporter();
    provider = new LoggerProvider({
      processors: [new SimpleLogRecordProcessor({ exporter })],
    });
    logs.setGlobalLoggerProvider(provider);
  });

  afterEach(async () => {
    logs.disable();
    await provider.shutdown();
    vi.restoreAllMocks();
  });

  it.each(["", " \t "])("rejects a blank service name %j", (serviceName) => {
    expect(() => makeDefaultApplicationInsightsLogger({ serviceName })).toThrow(
      new TypeError("serviceName must be a non-blank string."),
    );
  });

  it.each([
    ["debug", SeverityNumber.DEBUG],
    ["info", SeverityNumber.INFO],
    ["warn", SeverityNumber.WARN],
    ["error", SeverityNumber.ERROR],
  ] as const)(
    "emits %s() as a log record with OTel severity %i",
    (method, severityNumber) => {
      const logger = makeDefaultApplicationInsightsLogger({
        serviceName: SERVICE_NAME,
      });

      logger[method]("message", { count: 1, ok: true });

      expect(records()).toHaveLength(1);
      expect(records()[0]).toMatchObject({
        attributes: { count: "1", ok: "true" },
        body: "message",
        severityNumber,
      });
    },
  );

  it("uses the service name as logger name without adding it to the attributes", () => {
    makeDefaultApplicationInsightsLogger({ serviceName: SERVICE_NAME }).info(
      "message",
    );

    const [record] = records();
    expect(record.instrumentationScope.name).toBe(SERVICE_NAME);
    expect(Object.values(record.attributes)).not.toContain(SERVICE_NAME);
  });

  it("emits an exception with the attributes required by the exporter", () => {
    const cause = new Error("root cause");
    const error = new TypeError("boom", { cause });

    makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).trackException({
      error,
      properties: { operation: "login" },
    });

    expect(records()[0]).toMatchObject({
      attributes: {
        "exception.cause": cause.stack,
        "exception.message": "boom",
        "exception.stacktrace": error.stack,
        "exception.type": "TypeError",
        operation: "login",
      },
      body: "boom",
      severityNumber: SeverityNumber.ERROR,
    });
  });

  it("emits the original exception when its cause cannot be represented", () => {
    const error = new TypeError("boom", { cause: Object.create(null) });
    const logger = makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    });

    expect(() => logger.trackException({ error })).not.toThrow();

    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      attributes: {
        "exception.cause": "UNREPRESENTABLE CAUSE",
        "exception.message": "boom",
        "exception.stacktrace": error.stack,
        "exception.type": "TypeError",
      },
      body: "boom",
      severityNumber: SeverityNumber.ERROR,
    });
  });

  it.each([
    { hook: "toString", value: {} },
    { hook: Symbol.toPrimitive, value: () => undefined },
  ] as const)(
    "emits an exception without invoking its cause's $hook",
    ({ hook, value }) => {
      const convert = vi.fn(() => "converted cause");
      const cause = Object.assign(value, { [hook]: convert });
      const error = new Error("boom", { cause });
      const logger = makeDefaultApplicationInsightsLogger({
        serviceName: SERVICE_NAME,
      });

      logger.trackException({ error });

      expect(convert).not.toHaveBeenCalled();
      expect(records()).toHaveLength(1);
      expect(records()[0]).toMatchObject({
        attributes: {
          "exception.cause": "UNREPRESENTABLE CAUSE",
          "exception.message": "boom",
          "exception.stacktrace": error.stack,
        },
      });
    },
  );

  it("falls back to a non-empty stacktrace when the error has none", () => {
    const error = new Error("boom");
    error.stack = undefined;

    makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).trackException({
      error,
    });

    const { attributes } = records()[0];
    expect(attributes["exception.stacktrace"]).toBe("Error: boom");
    expect(attributes["exception.cause"]).toBe("UNKNOWN CAUSE");
  });

  it("emits trackEvent() as an Azure Monitor custom event", () => {
    makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).trackEvent({
      name: "UserCreated",
      properties: { plan: "free" },
    });

    const [record] = records();
    expect(record.instrumentationScope.name).toBe(SERVICE_NAME);
    expect(record.attributes).toEqual({
      [CUSTOM_EVENT_NAME_ATTRIBUTE]: "UserCreated",
      plan: "free",
    });
  });

  it("emits trackUnsampledEvent() as a custom event exempt from sampling", () => {
    makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).trackUnsampledEvent({
      name: "LoginCompleted",
    });

    expect(records()[0].attributes).toEqual({
      [CUSTOM_EVENT_NAME_ATTRIBUTE]: "LoginCompleted",
      samplingEnabled: "false",
    });
  });

  it("flush() forces the flush of the global logger provider", async () => {
    const forceFlush = vi.spyOn(provider, "forceFlush");

    await makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).flush();

    expect(forceFlush).toHaveBeenCalledTimes(1);
  });

  it("resolves and reports the failure when forceFlush() rejects", async () => {
    const error = new Error("timeout");
    vi.spyOn(provider, "forceFlush").mockRejectedValue(error);
    const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
    const logger = makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    });

    await expect(logger.flush()).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      "Failed to flush Application Insights telemetry.",
      error,
    );
  });
});
