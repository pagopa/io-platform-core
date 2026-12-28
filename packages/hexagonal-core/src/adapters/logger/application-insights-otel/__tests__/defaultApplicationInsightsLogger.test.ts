import { AzureMonitorLogExporter } from "@azure/monitor-opentelemetry-exporter";
import { context, ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import { logs, SeverityNumber } from "@opentelemetry/api-logs";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import { SamplingExemptionsLogRecordProcessor } from "@pagopa/azure-tracing/azure-monitor";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppInsightsSeverity } from "../../severity.js";
import {
  makeDefaultApplicationInsightsLogger,
  toOtelSeverityNumber,
} from "../index.js";

const SERVICE_NAME = "io-test-service";
const CUSTOM_EVENT_NAME_ATTRIBUTE = "microsoft.custom_event.name";

const errorFromAnotherRealm = runInNewContext(
  'new Error("root cause")',
) as Error;
const errorWithoutStack = new Error("root cause");
errorWithoutStack.stack = undefined;
const errorWithThrowingStack = new Error("root cause");
Object.defineProperty(errorWithThrowingStack, "stack", {
  get: () => {
    throw new Error("stack getter exploded");
  },
});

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

/** Registers an in-memory SDK provider as the global one around each test. */
const useInMemoryLoggerProvider = () => {
  let exporter: InMemoryLogRecordExporter;
  let provider: LoggerProvider;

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

  return {
    provider: () => provider,
    records: () => exporter.getFinishedLogRecords(),
  };
};

describe("makeDefaultApplicationInsightsLogger", () => {
  const { provider, records } = useInMemoryLoggerProvider();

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
        minLevel: "debug",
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
    const forceFlush = vi.spyOn(provider(), "forceFlush");

    await makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).flush();

    expect(forceFlush).toHaveBeenCalledTimes(1);
  });

  it("resolves and reports the failure when forceFlush() rejects", async () => {
    const error = new Error("timeout");
    vi.spyOn(provider(), "forceFlush").mockRejectedValue(error);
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

describe("makeDefaultApplicationInsightsLogger exceptions", () => {
  const { records } = useInMemoryLoggerProvider();

  it.each([
    { cause: "timeout", expected: "timeout", label: "a string" },
    { cause: 42, expected: "42", label: "a number" },
    {
      cause: errorFromAnotherRealm,
      expected: errorFromAnotherRealm.stack,
      label: "a native error from another VM realm",
    },
    {
      cause: errorWithoutStack,
      expected: "root cause",
      label: "a native error without stack",
    },
    {
      cause: errorWithThrowingStack,
      expected: "UNREPRESENTABLE CAUSE",
      label: "a native error whose stack getter throws",
    },
  ])("describes $label cause", ({ cause, expected }) => {
    makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).trackException({ error: new Error("boom", { cause }) });

    expect(records()).toHaveLength(1);
    expect(records()[0].attributes["exception.cause"]).toBe(expected);
  });

  it("falls back to the Error type when the error has an empty name", () => {
    const error = new Error("boom");
    error.name = "";
    error.stack = undefined;

    makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).trackException({ error });

    expect(records()[0].attributes).toMatchObject({
      "exception.stacktrace": "Error: boom",
      "exception.type": "Error",
    });
  });

  it("does not let properties override the exception attributes", () => {
    const error = new TypeError("boom");

    makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    }).trackException({
      error,
      properties: {
        "exception.message": "spoofed",
        "exception.stacktrace": "spoofed",
        "exception.type": "Spoofed",
      },
    });

    expect(records()[0].attributes).toMatchObject({
      "exception.message": "boom",
      "exception.stacktrace": error.stack,
      "exception.type": "TypeError",
    });
  });

  it("reports an exception that cannot be read without throwing or emitting", () => {
    const error = new Error("boom");
    Object.defineProperty(error, "message", {
      get: () => {
        throw new Error("message getter exploded");
      },
    });
    const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
    const logger = makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    });

    expect(() => logger.trackException({ error })).not.toThrow();
    expect(records()).toHaveLength(0);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      "Failed to send Application Insights telemetry (trackException).",
    );
  });
});

describe("makeDefaultApplicationInsightsLogger setup and lifecycle", () => {
  const { provider, records } = useInMemoryLoggerProvider();

  it.each([undefined, 42])(
    "rejects a non-string service name %j",
    (serviceName) => {
      expect(() =>
        makeDefaultApplicationInsightsLogger({
          serviceName: serviceName as unknown as string,
        }),
      ).toThrow(new TypeError("serviceName must be a non-blank string."));
    },
  );

  it("adds the with() context to the attributes as strings", () => {
    makeDefaultApplicationInsightsLogger({ serviceName: SERVICE_NAME })
      .with({ attempt: 2, correlationId: "c-1" })
      .trackEvent({ name: "UserCreated", properties: { premium: true } });

    expect(records()[0].attributes).toEqual({
      attempt: "2",
      correlationId: "c-1",
      [CUSTOM_EVENT_NAME_ATTRIBUTE]: "UserCreated",
      premium: "true",
    });
  });

  it("emits through a provider registered after the logger was created", () => {
    logs.disable();
    const logger = makeDefaultApplicationInsightsLogger({
      serviceName: SERVICE_NAME,
    });
    logs.setGlobalLoggerProvider(provider());

    logger.info("message");

    expect(records()).toHaveLength(1);
    expect(records()[0].instrumentationScope.name).toBe(SERVICE_NAME);
  });

  it("flush() resolves without errors when no SDK provider is registered", async () => {
    logs.disable();
    const reportError = vi.spyOn(console, "error").mockReturnValue(undefined);
    const forceFlush = vi.spyOn(provider(), "forceFlush");

    await expect(
      makeDefaultApplicationInsightsLogger({
        serviceName: SERVICE_NAME,
      }).flush(),
    ).resolves.toBeUndefined();
    expect(forceFlush).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });
});
