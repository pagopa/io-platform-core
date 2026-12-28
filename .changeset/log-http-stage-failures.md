---
"@pagopa/hexagonal-core": minor
"@pagopa/hexagonal-fastify": minor
---

Log the failures of every HTTP request stage, not only the use case.

- `@pagopa/hexagonal-core`: `executeHttpMiddlewareSequence` and `executeHttpRequestPipeline` accept an optional `logger` as last argument. The failure that ends the request is logged with a `stage` property: `middleware`, `request-validation`, `input-mapper` or `use-case`. `401`, `403` and `429` errors returned by a middleware are logged at `debug`.
- `@pagopa/hexagonal-core`: **behaviour change** — `makeApplicationInsightsLogger` and `makeDefaultApplicationInsightsLogger` accept a `minLevel` option that defaults to `info`, so `debug` traces are no longer exported. Set `minLevel: "debug"` to keep them. Events and exceptions are never filtered.
- `@pagopa/hexagonal-core`: `logDomainError` accepts the level of client-side errors as optional third argument, `warn` by default. Validation errors built from schema issues are logged as a summary (request part, issue codes and count), because their message can quote request data.
- `@pagopa/hexagonal-core`: add `logThrownValue` to `@pagopa/hexagonal-core/adapters/logger` to track caught values as exceptions, keeping the original stack of native errors.
- `@pagopa/hexagonal-core`: add `toLoggableIssueCode` to `@pagopa/hexagonal-core/adapters`. It returns the code of a schema issue when it is defined by Zod and `invalid` otherwise, so custom codes cannot leak data into the logs.
- `@pagopa/hexagonal-fastify`: the `logger` passed to `mountFastifyRoute` now covers all those stages, plus `output-mapper` (thrown values and responses that do not match the contract) and `http-adapter` (requests rejected by Fastify, serialization failures and error responses that do not match the contract). `sendContractErrorResponse` accepts an optional `logger` as last argument.

HTTP responses are unchanged, and nothing is logged without a `logger`. Routes that already pass one will emit more items after the upgrade, mostly warnings for `400` responses. Middleware logging decorators can be removed to avoid duplicates.
