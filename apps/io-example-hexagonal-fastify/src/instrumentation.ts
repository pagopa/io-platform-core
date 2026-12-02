import { FastifyOtelInstrumentation } from "@fastify/otel";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import {
  initAzureMonitor,
  SamplingExemptionsLogRecordProcessor,
} from "@pagopa/azure-tracing/azure-monitor";

if (process.env.APPLICATIONINSIGHTS_CONNECTION_STRING?.trim()) {
  initAzureMonitor(
    [
      new FastifyOtelInstrumentation({
        instrumentHandler: false,
        instrumentHooks: false,
        registerOnInitialization: true,
      }),
      new RuntimeNodeInstrumentation(),
    ],
    {
      enableTraceBasedSamplingForLogs: true,
      logRecordProcessors: [new SamplingExemptionsLogRecordProcessor()],
    },
  );
}
