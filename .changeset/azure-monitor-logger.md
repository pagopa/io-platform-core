---
"@pagopa/hexagonal-core": minor
---

Add `@pagopa/hexagonal-core/adapters/logger/application-insights-otel` with `makeDefaultApplicationInsightsLogger({ serviceName })`, a ready-to-use Application Insights `Logger` built on `@pagopa/azure-tracing`: explicit OpenTelemetry severity mapping, exception attributes recognized by the Azure Monitor exporter (`exception.type`, `exception.message`, `exception.stacktrace`) and log flush. Export `toOtelSeverityNumber` for custom telemetry clients.

Add `trackUnsampledEvent` to the `Logger` port: it emits a custom event tagged `samplingEnabled: false`, which `SamplingExemptionsLogRecordProcessor` keeps even when the surrounding trace is sampled out.

Fix the Application Insights setup example in the README (severity conversion, exception attributes, service name, flush).

**Breaking**: custom `Logger` implementations (including test doubles) must implement `trackUnsampledEvent`. `@opentelemetry/api-logs` is a new optional peer dependency and the `@pagopa/azure-tracing` peer range is raised to `^0.5.13`.
