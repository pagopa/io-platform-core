---
"@pagopa/hexagonal-core": minor
"@pagopa/hexagonal-fastify": minor
---

Log use-case errors in `mountFastifyRoute`.

- `@pagopa/hexagonal-core`: add `logDomainError` to `@pagopa/hexagonal-core/adapters/logger`. It tracks domain errors mapped to a `5xx` status as exceptions, which log sampling never drops, and logs the others as warnings with their `errorKind`.
- `@pagopa/hexagonal-core`: `makeApplicationInsightsLogger` no longer propagates telemetry client failures. Synchronous errors and rejected promises are reported through `console.error`; tracking methods do not await the client.
- `@pagopa/hexagonal-core`: the OpenTelemetry telemetry client no longer converts object or function exception causes to strings and records them as `UNREPRESENTABLE CAUSE`. Native error causes keep their stack.
- `@pagopa/hexagonal-fastify`: `mountFastifyRoute` accepts an optional `logger`. Every error returned by the use case is logged with `logDomainError`, and an exception thrown by the use case is tracked with its original stack, both with `stage: "use-case"`. HTTP responses are unchanged. Use cases mounted this way no longer need a logging decorator.
