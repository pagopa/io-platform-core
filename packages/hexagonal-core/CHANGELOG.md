# @pagopa/hexagonal-core

## 0.8.1

### Patch Changes

- 69f556f: **Bugfix** FiscalCodeSchema now rejects lowercase and mixed-case fiscal codes instead of accepting them unchanged. Uppercase codes matching the legacy format remain accepted.

## 0.8.0

### Minor Changes

- 3043cde: Log use-case errors in `mountFastifyRoute`.

  - `@pagopa/hexagonal-core`: add `logDomainError` to `@pagopa/hexagonal-core/adapters/logger`. It tracks domain errors mapped to a `5xx` status as exceptions, which log sampling never drops, and logs the others as warnings with their `errorKind`.
  - `@pagopa/hexagonal-core`: `makeApplicationInsightsLogger` no longer propagates telemetry client failures. Synchronous errors and rejected promises are reported through `console.error`; tracking methods do not await the client.
  - `@pagopa/hexagonal-core`: the OpenTelemetry telemetry client no longer converts object or function exception causes to strings and records them as `UNREPRESENTABLE CAUSE`. Native error causes keep their stack.
  - `@pagopa/hexagonal-fastify`: `mountFastifyRoute` accepts an optional `logger`. Every error returned by the use case is logged with `logDomainError`, and an exception thrown by the use case is tracked with its original stack, both with `stage: "use-case"`. HTTP responses are unchanged. Use cases mounted this way no longer need a logging decorator.

## 0.7.0

### Minor Changes

- f5fadf4: Add `@pagopa/hexagonal-core/adapters/logger/application-insights-otel` with `makeDefaultApplicationInsightsLogger({ serviceName })`, a ready-to-use Application Insights `Logger` built on `@pagopa/azure-tracing`: explicit OpenTelemetry severity mapping, exception attributes recognized by the Azure Monitor exporter (`exception.type`, `exception.message`, `exception.stacktrace`) and log flush. Export `toOtelSeverityNumber` for custom telemetry clients.

  Add `trackUnsampledEvent` to the `Logger` port: it emits a custom event tagged `samplingEnabled: false`, which `SamplingExemptionsLogRecordProcessor` keeps even when the surrounding trace is sampled out.

  Fix the Application Insights setup example in the README (severity conversion, exception attributes, service name, flush).

  **Breaking**: custom `Logger` implementations (including test doubles) must implement `trackUnsampledEvent`. `@opentelemetry/api-logs` is a new optional peer dependency and the `@pagopa/azure-tracing` peer range is raised to `^0.5.13`.

## 0.6.0

### Minor Changes

- 77f2486: Make `message` parameter optional with sensible defaults across domain error classes and add optional `message` to `TooManyRequestsError`

## 0.5.1

### Patch Changes

- f5edcf1: Fix: expose explicit schema types for branded value objects to avoid TS2527 for consumers

## 0.5.0

### Minor Changes

- a254a2f: Add transport-neutral pre-validation HTTP middleware as ordered tuples of reusable functions, with typed context propagation and canonical `HttpRequestPayload` snapshots. Introduce `executeHttpMiddlewareSequence`, `executeHttpRequestPipeline`, and `createHttpRequestPayloadValidator` so adapters can run middleware before validation and forward the accumulated context to the input mapper. Strengthen shared value-object nominal typing with exported runtime `unique symbol` brands passed directly to Zod, keeping schemas assertion-free and deriving public types through inference. Add contract-aware RFC 7807 helpers (`EnsureErrorResponsePayloads`, `mapErrorToHttpResponseAgainstContract`) that verify declared error response schemas accept and return valid Problem Details. Make the RFC 7807 problem type base URL configurable in the error mapper, defaulting to `about:blank` when omitted.

## 0.4.0

### Minor Changes

- a079d19: Enforce, at compile time, that a route contract declares the `400` (ValidationError) response whenever its `request` validates any part of the incoming request (body/headers/path/query).

  - `@pagopa/hexagonal-core` exports two new type helpers from `adapters`: `HasRequestValidation<Req>` and `EnsureValidationErrorDeclared<Req, Resp>`, plus the `MissingValidationErrorResponse` failure type they surface.

  This closes a gap left by `EnsureResponseCoversErrors`, which intentionally excludes `400` from its coverage check since the adapter always emits it on validation failure. Existing contracts that validate the request must now add a `400` entry (e.g. `400: ProblemJson`) to their `response` map.

## 0.3.0

### Minor Changes

To support this, `@pagopa/hexagonal-core`'s `RouteContract` now only declares the fields needed to mount a route at runtime: `method`, `path`, `request`, `response`. The OpenAPI-only documentation fields (`operationId`, `description`, `summary`, `tags`, `security`) have been removed from it. `defineRoute` types its argument directly as `RouteContract`, so the compiler's excess-property check rejects any field not declared on the interface — contracts can no longer accumulate hidden, arbitrary properties. Extending the contract now requires an explicit type override, such as the augmentation shipped by `@pagopa/hexagonal-openapi`.

## 0.2.0

### Minor Changes

- 29c3a9a: Add a technology-agnostic `Logger` outbound port (`domain/ports/outbound`) and an
  opt-in Application Insights adapter (`@pagopa/hexagonal-core/adapters/logger`)
  that wraps the corporate `@pagopa/azure-tracing` library behind a narrow
  `AppInsightsTelemetryClient` seam. Ships `makeApplicationInsightsLogger`,
  `noopLogger` and the `LogLevel` → App Insights severity mapping. The corporate
  library is an optional peer dependency, so consumers that don't use App Insights
  never load it; the generic `./adapters` barrel stays vendor-free.

## 0.1.2

### Patch Changes

- ce3031b: Document middleware patterns in the README: use case decorator and use case composition.

## 0.1.1

### Patch Changes

- 21d4ea8: Create the package/library `@pagopa/hexagonal-fastify` that provides helpers to implement the adapters using the fastify web framework for the hexagonal architecture proposal for IO.
  Refactor and extend error mapper in `@pagopa/hexagonal-core` to support the new error handling strategy in the IO platform.

## 0.1.0

### Minor Changes

- 89cae65: Initial release of `@pagopa/hexagonal-core`: framework-agnostic hexagonal building
  blocks for the IO platform. Bundles the shared domain layer (typed errors,
  branded value objects, inbound port contracts) and the framework-agnostic adapter
  layer (RFC 7807 error mapper with `mapErrorToProblemDetails` / `mapErrorToHttpResponse`,
  a Standard Schema output formatter and Standard Schema input-validation helpers).
  Published as a dual ESM + CommonJS build via tsdown.

  Initial release of `@pagopa/io-platform-typescript-config-node`: TS configuration for monorepo project
