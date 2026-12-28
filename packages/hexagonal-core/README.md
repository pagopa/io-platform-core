# @pagopa/hexagonal-core

Framework-agnostic hexagonal building blocks (shared **domain** + **adapter**
primitives) for the IO platform ecosystem.

## Overview

`@pagopa/hexagonal-core` bundles the reusable pieces of a hexagonal
(ports & adapters) application so they don't have to be re-implemented in every
service:

- the common **domain** layer — typed errors, branded value objects and the
  inbound port contracts (`UseCase`, `InputValidator`, `OutputFormatter`);
- the framework-agnostic **adapter** layer — an RFC 7807 error mapper, a
  Standard Schema output formatter and Standard Schema input-validation helpers.

It deliberately **excludes** any framework-specific code: concrete adapters for
web frameworks (e.g. fastify, Azure Functions) live in their own packages and
build on top of these primitives.

## Install

```sh
pnpm add @pagopa/hexagonal-core
```

## Module formats

The package ships a dual **ESM + CommonJS** build with per-format type
declarations (built with [tsdown](https://tsdown.dev)), so it can be consumed
from either module system.

## Structure

```
src/
├── domain/
│   ├── errors/          # BaseError + typed domain errors
│   ├── value-objects/   # zod branded value objects (EmailAddress, FiscalCode, …)
│   └── ports/inbound/   # UseCase, InputValidator, OutputFormatter contracts
└── adapters/
    ├── error-mapper/    # mapErrorToProblemDetails, mapErrorToHttpResponse (RFC 7807)
    ├── formatter/       # createHttpResponseFormatter, identityFormatter
    ├── logger/          # makeApplicationInsightsLogger, noopLogger
    │   └── application-insights-otel/  # makeDefaultApplicationInsightsLogger
    └── validator/       # createHttpRequestValidator, emptyValidator, …
```

## Entry points

| Import path                                                        | Contents                                                                                                                     |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `@pagopa/hexagonal-core`                                           | Everything (domain + adapters)                                                                                               |
| `@pagopa/hexagonal-core/domain/errors`                             | Domain errors                                                                                                                |
| `@pagopa/hexagonal-core/domain/value-objects`                      | Branded value objects                                                                                                        |
| `@pagopa/hexagonal-core/domain/ports`                              | Inbound + outbound port types                                                                                                |
| `@pagopa/hexagonal-core/adapters`                                  | Framework-agnostic adapter helpers                                                                                           |
| `@pagopa/hexagonal-core/adapters/logger`                           | Application Insights logger adapter for custom telemetry clients, `noopLogger` (opt-in)                                      |
| `@pagopa/hexagonal-core/adapters/logger/application-insights-otel` | Default Application Insights logger via OpenTelemetry (opt-in, requires `@opentelemetry/api-logs` + `@pagopa/azure-tracing`) |

## Usage

### Domain errors

```ts
import { NotFoundError } from "@pagopa/hexagonal-core/domain/errors";

const error = new NotFoundError("User", "id-123");
error.kind; // "NotFoundError"
error.tag; //  "not-found"
```

### Value objects

```ts
import { EmailAddressSchema } from "@pagopa/hexagonal-core/domain/value-objects";

const parsed = EmailAddressSchema.safeParse("User@Example.com");
// parsed.success === true, parsed.data === "user@example.com"
```

Define branded value objects with an exported runtime symbol, pass that symbol
to Zod, and infer the public type from the schema:

```ts
import { z } from "zod";

export const OrderIdBrand = Symbol("OrderId");

export const OrderIdSchema = z.string().uuid().brand(OrderIdBrand);

export type OrderId = z.infer<typeof OrderIdSchema>;
```

Using a dedicated `unique symbol` makes each value object nominally distinct,
even when two schemas share the same primitive validation. Passing the runtime
symbol to `.brand(...)` keeps schema and type inference lean: do not recreate
brands with string literals, `declare const`, manual `z.core.$brand`
intersections, or schema type assertions.

### Inbound ports

```ts
import type { UseCase } from "@pagopa/hexagonal-core/domain/ports";
import { ConflictError } from "@pagopa/hexagonal-core/domain/errors";

type CreateUser = UseCase<{ email: string }, { id: string }, ConflictError>;
```

### Map a domain error to an HTTP response (in any framework adapter)

```ts
import { mapErrorToHttpResponse } from "@pagopa/hexagonal-core/adapters";
import { NotFoundError } from "@pagopa/hexagonal-core/domain/errors";

const { status, headers, jsonBody } = mapErrorToHttpResponse({
  typeBaseUrl: "https://example.pagopa.it/problems/",
})(new NotFoundError("User", "id-123"));
// status === 404
// headers["content-type"] === "application/problem+json"
// jsonBody.type === "https://example.pagopa.it/problems/not-found"
// jsonBody is an RFC 7807 Problem Details object
```

When `typeBaseUrl` is omitted, `jsonBody.type` defaults to `about:blank`.

### Validate a request with a Standard Schema

`createHttpRequestValidator` is framework-agnostic: you provide an `extractPayload`
function that maps your framework's request object into the canonical
`HttpRequestPayload` (`body` / `headers` / `path` / `query`).

```ts
import {
  createHttpRequestValidator,
  type HttpRequestPayload,
} from "@pagopa/hexagonal-core/adapters";
import { z } from "zod";

const schema = z.object({ path: z.object({ id: z.string() }) });

const validate = createHttpRequestValidator(
  schema,
  (request: MyFrameworkRequest): HttpRequestPayload => ({
    path: request.params,
  }),
);

const result = await validate(request); // Result<{ path: { id: string } }, ValidationError>
```

### Logging & telemetry (Application Insights)

The `Logger` port is technology-agnostic; the concrete adapters wrap the
corporate **`@pagopa/azure-tracing`** library (Tech Radar `pagopa-azure-tracing`)
— never the raw `applicationinsights` client. Depend on the **port** in your
application layer, and wire the adapter only in the composition root.

#### 1. Bootstrap Azure Monitor (once, before any application code)

The sampling setup below requires `@pagopa/azure-tracing` 0.5.13 or later,
which provides `SamplingExemptionsLogRecordProcessor`. Version 0.5.13 uses
`@azure/monitor-opentelemetry` 1.21.0 as a transitive dependency; no separate
installation is needed.

The Azure Monitor SDK must be initialized before the modules it instruments are
loaded. In an ESM service, put the bootstrap in its own module and preload it
with `node --import`:

```ts
// src/instrumentation.ts
import {
  initAzureMonitor,
  SamplingExemptionsLogRecordProcessor,
} from "@pagopa/azure-tracing/azure-monitor";

initAzureMonitor([], {
  // Drop the logs of sampled-out traces…
  enableTraceBasedSamplingForLogs: true,
  // …but keep errors, exceptions and unsampled events (see below).
  logRecordProcessors: [new SamplingExemptionsLogRecordProcessor()],
});
```

```jsonc
// package.json
"scripts": {
  "start": "node --import ./dist/instrumentation.js dist/main.js"
}
```

| Environment variable                        | Purpose                                                         |
| ------------------------------------------- | --------------------------------------------------------------- |
| `APPLICATIONINSIGHTS_CONNECTION_STRING`     | Target Application Insights resource                            |
| `APPLICATIONINSIGHTS_ENTRA_ID_AUTH_ENABLED` | `true` to authenticate with Microsoft Entra ID (recommended)    |
| `APPINSIGHTS_SAMPLING_PERCENTAGE`           | Trace sampling percentage (`0`–`100`, default `5`)              |
| `OTEL_SERVICE_NAME`                         | Service name, shown as `cloud_RoleName` in Application Insights |

See the [`@pagopa/azure-tracing` README](https://github.com/pagopa/dx/tree/main/packages/azure-tracing)
for every option. Register `SamplingExemptionsLogRecordProcessor` **only**
together with `enableTraceBasedSamplingForLogs: true`, otherwise exempt records
are exported twice.

##### Recommended optional instrumentations

The logger does not require these packages. Install the ones that fit your
service and pass their instances in the first argument to `initAzureMonitor`
instead of `[]`.

- **Fastify HTTP request names (`@fastify/otel`):** register
  `new FastifyOtelInstrumentation({ registerOnInitialization: true })`.
  Application Insights uses the matched route template as `requests.name`
  (for example, `GET /api/v1/widgets/:id/summary` instead of just `GET`).
  Group by this stable name to measure volume, latency and failures per endpoint
  without splitting metrics by ID. The name omits path parameter values and
  query parameters, but does not redact the separate `requests.url` field.
- **Node.js event loop metrics (`@opentelemetry/instrumentation-runtime-node`):**
  register `new RuntimeNodeInstrumentation()` to monitor process-level metrics
  such as `nodejs.eventloop.utilization` and `nodejs.eventloop.delay.max`,
  without adding spans to individual requests.

The [Fastify example preload](../../apps/io-example-hexagonal-fastify/src/instrumentation.ts)
shows both instrumentations wired together.

#### 2. Create the logger

`makeDefaultApplicationInsightsLogger` (requires `@opentelemetry/api-logs` and
`@pagopa/azure-tracing` ≥ 0.5.13) returns a ready-to-use `Logger`:

```ts
import { makeDefaultApplicationInsightsLogger } from "@pagopa/hexagonal-core/adapters/logger/application-insights-otel";

const logger = makeDefaultApplicationInsightsLogger({
  minLevel: "debug", // defaults to "info", which discards debug traces
  serviceName: "io-user-profile",
});

// Traces at each supported severity
logger.debug("Looking up profile", { userId: "u1" });
logger.info("Profile fetched", { userId: "u1" });
logger.warn("Profile cache unavailable");
logger.error("Profile lookup failed");

// Custom events and exceptions
logger.trackEvent({ name: "UserProfileCreated" });
logger.trackUnsampledEvent({
  name: "LoginCompleted",
  properties: { idp: "spid" },
});
logger.trackException({ error: new Error("Profile store unavailable") });

// Bind request context once instead of passing it to every call
const requestLogger = logger.with({ correlationId: "c-123" });
requestLogger.info("Request completed", { statusCode: 200 });

// Flush buffered log records on shutdown, not after each request
await logger.flush();
```

`logger.with(...)` returns a lightweight child logger: it creates a new wrapper
with merged properties, leaving the parent unchanged. It reuses the same
telemetry client and OpenTelemetry provider, without initializing another SDK
or creating a separate exporter, connection, or buffer. Child context overrides
parent properties with the same key, and properties passed to an individual
call take precedence over both. A child logger's `flush()` flushes the same
provider as the parent's, not just that child's records.

- `minLevel` is the least severe level exported and defaults to `info`. It
  applies to `debug`, `info`, `warn` and `error`, also on child loggers; events
  and exceptions are always exported. `makeApplicationInsightsLogger` accepts
  the same option. Custom `Logger` implementations must filter on their own.
- Severities are converted to the OpenTelemetry scale (`debug` → `DEBUG`,
  `info` → `INFO`, `warn` → `WARN`, `error` → `ERROR`).
- Exceptions carry `exception.type`, `exception.message` and
  `exception.stacktrace`, so Application Insights stores them as `exceptions`,
  not as plain traces. `exception.cause` is always included and defaults to
  `"UNKNOWN CAUSE"` when the error has no cause.
- The service name is the OpenTelemetry logger name. Empty or whitespace-only
  names are rejected when creating the logger. The name is **not** added to the
  properties, since `cloud_RoleName` already comes from `OTEL_SERVICE_NAME`.
- Property values are sent as strings (custom dimensions).

#### 3. Unsampled events

**Breaking change for custom loggers:** `Logger` implementations and test
doubles must now implement `trackUnsampledEvent(event: DomainEvent): void`.
A no-op is acceptable if they do not need to retain these events. The built-in
adapters already implement the method.

With trace-based log sampling enabled, the custom events of sampled-out traces
are dropped. Use `trackUnsampledEvent`, as shown above, for events you want to
retain even when the surrounding trace is sampled out (e.g. business KPIs).

The event is tagged `samplingEnabled: "false"`, which
`SamplingExemptionsLogRecordProcessor` uses to re-export it. Without
trace-based log sampling every event is exported anyway, so the call behaves
like `trackEvent`.

#### 4. Flush on shutdown

`logger.flush()` attempts to export buffered **log records** (traces,
exceptions, custom events). The Application Insights adapter reports failures
via `console.error()` without rejecting, including when using a custom client.
Awaiting it confirms that the attempt finished, not that telemetry was delivered.
Call it before the process exits:

```ts
process.on("SIGTERM", async () => {
  await server.close();
  await logger.flush();
  process.exit(0);
});
```

#### Custom telemetry client (advanced)

When the default logger does not fit, build the port from
`@pagopa/hexagonal-core/adapters/logger` with your own client. The adapter
consumes a narrow structural seam (`AppInsightsTelemetryClient`), so the shim
must map App Insights severities and exceptions explicitly:

```ts
import { logs, SeverityNumber } from "@opentelemetry/api-logs";
import { emitCustomEvent } from "@pagopa/azure-tracing/logger";
import {
  type AppInsightsTelemetryClient,
  makeApplicationInsightsLogger,
} from "@pagopa/hexagonal-core/adapters/logger";
import { toOtelSeverityNumber } from "@pagopa/hexagonal-core/adapters/logger/application-insights-otel";

const serviceName = "io-user-profile";
const aiLogger = logs.getLogger(serviceName);
const stringify = (p?: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(p ?? {}).map(([k, v]) => [k, String(v)]));

const client: AppInsightsTelemetryClient = {
  // Convert at runtime: the App Insights and OpenTelemetry scales differ.
  trackTrace: ({ message, severity, properties }) =>
    aiLogger.emit({
      body: message,
      severityNumber: toOtelSeverityNumber(severity),
      attributes: stringify(properties),
    }),
  trackEvent: ({ name, properties }) =>
    emitCustomEvent(name, stringify(properties))(serviceName),
  // Type and a non-empty stack trace make the record an `ExceptionData`.
  trackException: ({ exception, properties }) =>
    aiLogger.emit({
      body: exception.message,
      severityNumber: SeverityNumber.ERROR,
      attributes: {
        ...stringify(properties),
        "exception.type": exception.name,
        "exception.message": exception.message,
        "exception.stacktrace":
          exception.stack || `${exception.name}: ${exception.message}`,
      },
    }),
  // Without `flush`, `logger.flush()` is a no-op.
  flush: async () => {
    const provider: ReturnType<typeof logs.getLoggerProvider> & {
      forceFlush?: () => Promise<void>;
    } = logs.getLoggerProvider();
    await provider.forceFlush?.();
  },
};

const logger = makeApplicationInsightsLogger({ client });
```

Depend on the **port**, not the adapter, in your application layer:

```ts
import type { Logger } from "@pagopa/hexagonal-core/domain/ports";

const makeCreateUserProfileUseCase =
  (deps: { logger: Logger }) => async (input: { fiscalCode: string }) => {
    deps.logger.debug("creating profile", { fiscalCode: input.fiscalCode });
    // …
  };
```

For testing, use the bundled null object:

```ts
import { noopLogger } from "@pagopa/hexagonal-core/adapters/logger";

const useCase = makeCreateUserProfileUseCase({ logger: noopLogger });
```

To log a domain error returned by a `Result`, use `logDomainError`. Errors
mapped to a `5xx` status (including unknown kinds) are tracked as exceptions,
which trace-based log sampling never drops; the others are logged as warnings
and follow the trace sampling. An optional third argument changes the level of
the latter. Both carry the `errorKind` property; bind any other context to the
logger with `logger.with(...)`. The message of a `ValidationError` built from
schema issues can quote request data, so it is replaced by a summary of the
issues, with codes not defined by Zod reported as `invalid`; any other message is logged as is:

```ts
import { logDomainError } from "@pagopa/hexagonal-core/adapters/logger";

const result = await useCase(input);
if (result.isErr()) {
  logDomainError(logger.with({ component: "createUserProfile" }), result.error);
}
```

To log a value caught by a `catch` clause, use `logThrownValue`. It tracks native
errors with their original stack and wraps any other value as the `cause` of a
new error.

`executeHttpMiddlewareSequence` and `executeHttpRequestPipeline` accept an
optional `logger` as last argument. When given, they log the failure that ends
the request on a child logger whose `stage` is `middleware`,
`request-validation`, `input-mapper` or `use-case`, then propagate it unchanged.
`401`, `403` and `429` errors returned by a middleware are logged at `debug`,
because their volume depends on the callers.
Routes mounted with `mountFastifyRoute` (`@pagopa/hexagonal-fastify`) use the
same mechanism and also log output mapping and adapter failures.

## Middleware and cross-cutting concerns

Cross-cutting concerns — logging, tracing, metrics, audit logging, idempotency,
authorization, reusable business rules — must not leak into the domain or use
cases as direct dependencies, nor be re-implemented for every primary adapter
(Fastify, Azure Functions). `@pagopa/hexagonal-core` supports three
framework-agnostic middleware patterns:

- **HTTP request middleware** — inspect a parsed request and short-circuit
  before request-schema validation.
- **Use case decorator** — wrap a `UseCase` to add infrastructural behaviour.
- **Use case composition** — orchestrate smaller, reusable use cases as
  first-class business steps.

All follow the same guiding principles:

1. **Cross-cutting dependencies enter as outbound ports** (`ILogger`, `IClock`,
   `IAuditLog`, `IPolicy`, …), injected through the `makeXxxUseCase(deps)`
   factory. A use case never imports a concrete logger or HTTP client.
2. **Everything stays `Result<_, BaseError>`.** Each decorator or orchestrated
   step returns the same error channel, so the single RFC 7807 error mapper
   (`mapErrorToHttpResponse`) keeps handling every response. Any new error type
   must be added to the route contract's `response` map.
3. **Context stays transport-neutral.** HTTP middleware receives the canonical
   `body` / `headers` / `path` / `query` payload and an append-only context. It
   never receives a native `FastifyRequest`, Azure request, raw stream or
   generic `meta` object. The same sequence serves Fastify and Azure Functions.
4. **The mechanism follows the nature of the concern**, not convenience: an
   infrastructural detail is decorated, a reusable business rule is composed.

### HTTP request middleware

HTTP middleware are standalone functions assembled into an ordered readonly
tuple. The sequence runs after the adapter has parsed the request and before the
declared request schemas run. Each function declares the minimum context it
requires and returns only the new context fragment it owns. TypeScript verifies
the tuple order and unique context keys, then derives its final context and
error union. An `err` stops the sequence immediately, so later middleware,
request validation, the input mapper and the use case do not run.

```ts
import {
  defineRoute,
  type EmptyHttpMiddlewareContext,
  type HttpRequestMiddleware,
  ProblemJson,
} from "@pagopa/hexagonal-core/adapters";
import { AuthenticationError } from "@pagopa/hexagonal-core/domain/errors";
import { mountFastifyRoute } from "@pagopa/hexagonal-fastify";
import { err, ok } from "neverthrow";
import { z } from "zod";

interface ActorContext {
  actorId: string;
}

const authenticate: HttpRequestMiddleware<
  EmptyHttpMiddlewareContext,
  ActorContext,
  AuthenticationError
> = async ({ payload }) => {
  const headers = payload.headers as { authorization?: string } | undefined;
  return headers?.authorization
    ? ok({ actorId: headers.authorization })
    : err(new AuthenticationError());
};

const resolveTenant: HttpRequestMiddleware<
  Pick<ActorContext, "actorId">,
  { tenantId: string },
  never
> = async ({ context }) => ok({ tenantId: `tenant-for-${context.actorId}` });

const middlewares = [authenticate, resolveTenant] as const;

mountFastifyRoute(app, {
  contract: defineRoute({
    method: "post",
    path: "/users",
    request: {
      body: z.object({ name: z.string() }),
      headers: z.object({ authorization: z.string() }),
    },
    response: { 200: UserSchema, 400: ProblemJson, 401: ProblemJson },
  }),
  middlewares,
  inputMapper: (request, context) => ({
    actorId: context.actorId,
    name: request.body.name,
    tenantId: context.tenantId,
  }),
  useCase,
});
```

The payload is an eager, readonly snapshot with only `body`, `headers`,
`path`, and `query`. The adapter owns extraction, so a future Azure Functions
adapter can reuse the same sequence by supplying its own extractor. A stored
middleware sequence uses `as const` to retain tuple order; a tuple literal
passed directly to `mountFastifyRoute` is inferred as a tuple automatically.
Error response statuses must be declared in the route contract, and every
declared error schema must accept and return the RFC 7807 `ProblemDetails`
shape. The mount also validates the mapped error response at runtime and falls
back to `500` if an invalid contract is bypassed.

Use HTTP middleware for authentication, correlation extraction, rate limiting
and other concerns that must run before validation. Use a use-case decorator
when the concern needs validated input or application dependencies instead.

### Use case decorator

Because `UseCase<Input, Output, Error>` is a function type, it can be wrapped by
a higher-order function: `withTiming(logger)(useCase)`,
`withAuthorization(policy)(useCase)`. Decorators live in the `application/`
layer and are composed at wiring time in `createApp.ts`; their dependencies are
injected as outbound ports.

An infrastructural decorator preserves the use-case error type `E` untouched:

```ts
import type { BaseError } from "@pagopa/hexagonal-core/domain/errors";
import type { UseCase } from "@pagopa/hexagonal-core/domain/ports";

// `ILogger` is an outbound port you define and inject.
const withTiming =
  (logger: ILogger) =>
  <I extends object, O, E extends BaseError>(
    useCase: UseCase<I, O, E>,
  ): UseCase<I, O, E> =>
  async (input) => {
    const startedAt = Date.now();
    const result = await useCase(input);
    logger.info({ ok: result.isOk(), ms: Date.now() - startedAt });
    return result;
  };
```

A decorator that adds a failure mode **widens the error channel** — the route
contract must then declare the corresponding status (e.g. `403`):

```ts
import type { BaseError } from "@pagopa/hexagonal-core/domain/errors";
import { ForbiddenError } from "@pagopa/hexagonal-core/domain/errors";
import type { UseCase } from "@pagopa/hexagonal-core/domain/ports";
import { err } from "neverthrow";

// `IPolicy` is an outbound port; `Actor` is your caller identity type.
const withAuthorization =
  (policy: IPolicy) =>
  <I extends { actor: Actor }, O, E extends BaseError>(
    useCase: UseCase<I, O, E>,
  ): UseCase<I, O, E | ForbiddenError> =>
  async (input) =>
    (await policy.allows(input.actor))
      ? useCase(input)
      : err(new ForbiddenError());
```

Compose decorators explicitly at wiring time (`createApp.ts`):

```ts
const getWidget = withTiming(logger)(
  withAuthorization(policy)(makeGetWidgetUseCase(deps)),
);
```

**Recommended for:** logging, tracing, metrics, audit logging (emit),
idempotency, and application-level authorization — infrastructural concerns that
wrap a use case without being part of the business logic itself.

- ✅ Stays in the application layer; framework-agnostic (identical for Fastify
  and Azure Functions); operates on typed input; preserves the `Result`.
- ⚠️ Runs **after** input validation (it wraps the use case): it cannot
  short-circuit before validation, concerns needing raw headers must model them
  in the input, and the composition order is manual.

### Use case composition

An **orchestrator** use case calls smaller, reusable use cases internally — each
encapsulating a slice of business logic — and stops at the first `err`:

```ts
import { err, ok } from "neverthrow";

// `checkEntitlement`, `saveWidget`, `emitAudit` are themselves `UseCase`s.
const makePublishWidgetUseCase =
  (deps: {
    checkEntitlement: CheckEntitlementUseCase; // reusable domain rule
    saveWidget: SaveWidgetUseCase;
    emitAudit: EmitWidgetEventUseCase;
  }): PublishWidgetUseCase =>
  async (input) => {
    const entitled = await deps.checkEntitlement({
      actor: input.actor,
      id: input.id,
    });
    if (entitled.isErr()) return err(entitled.error);

    const saved = await deps.saveWidget({ id: input.id, patch: input.patch });
    if (saved.isErr()) return err(saved.error);

    const audited = await deps.emitAudit({
      event: "WidgetPublished",
      id: saved.value.id,
    });
    return audited.isErr() ? err(audited.error) : ok(saved.value);
  };
```

The same sequencing can be written fluently with `neverthrow`'s `ResultAsync`
and chained `.andThen(...)` calls.

**Recommended for:** reusable business rules and entitlement checks, enforcement
of domain preconditions, and audit recorded as a _domain event_ — concerns that
are part of the ubiquitous language.

- ✅ Keeps business-relevant steps as first-class, testable, reusable units; no
  new framework concept (just functions returning `Result`); fully
  transport-agnostic.
- ⚠️ Suited **only** to business logic: forcing infrastructural concerns
  (generic logging, tracing) here pollutes the domain and duplicates code in
  every orchestrator. Watch for "god object" orchestrators; atomicity across
  inner use cases requires a shared transaction (unit-of-work) port.

### Choosing a mechanism

| Concern                               | Nature                | Mechanism                                      | Port                          |
| ------------------------------------- | --------------------- | ---------------------------------------------- | ----------------------------- |
| Logging / tracing / metrics           | Infrastructure        | Decorator                                      | `ILogger`, `ITracer`          |
| Security audit log                    | Infra or domain event | Decorator (emit) or Composition (domain event) | `IAuditLog`                   |
| Application authorization             | Application           | Decorator (widens `ForbiddenError`)            | `IPolicy`                     |
| Entitlement / reusable business rules | Business              | Composition                                    | ports of the involved domains |
| Preconditions enforcement             | Business              | Composition                                    | precondition port             |

**Rule of thumb:** infrastructure _around_ the use case → decorator; reusable
_business_ logic → composition. Both leave the domain pure, keep errors as
values.

## Scripts

| Command              | Description                          |
| -------------------- | ------------------------------------ |
| `pnpm build`         | Build dual ESM + CJS bundle (tsdown) |
| `pnpm typecheck`     | Type-check without emitting          |
| `pnpm lint`          | Run ESLint with autofix              |
| `pnpm lint:check`    | Run ESLint without fixing            |
| `pnpm test`          | Run unit tests (Vitest)              |
| `pnpm test:coverage` | Run tests with a coverage report     |
| `pnpm clean`         | Remove `dist/`                       |
