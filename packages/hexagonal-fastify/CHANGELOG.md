# @pagopa/hexagonal-fastify

## 0.5.0

### Minor Changes

- 9c13ef6: Route contracts now support multiple success statuses and status-specific response bodies and headers validated by Zod.

  Declare a no-content response as `204: {}`, with optional `description` and `headers`. Existing 204 declarations with a schema remain valid; the schema is still ignored.

  Fastify route mounts report missing or unexpected error statuses and undeclared mapper headers in TypeScript diagnostics. Routes without a compatible default response report that they need an explicit output mapper.

  OpenAPI success responses preserve component names and descriptive annotations declared with `.openapi()`. Named recursive outputs retain their shape and reference the public component from both the response and recursive children, even when the shape is defined through composition.

  **Breaking changes:**

  - **Core:** Replace raw OpenAPI redirect header declarations with Zod objects. Use redirect entries for redirect statuses (301, 302, 303, 307 and 308) and only for those statuses.
  - **Fastify:** Migrate explicit output mappers from returning a body, a redirect URL or `undefined` to returning `{ status, body?, headers? }`. For redirects without a declared Location schema, put the URL in `headers.location`; with a declared schema, use its exact key (for example, `headers.Location`). Runtime header matching remains case-insensitive. Routes with multiple success statuses or additional required success headers need an explicit mapper.
  - **OpenAPI:** Success response schemas describe Zod output in OpenAPI 3.0 rather than input. An opaque `.transform(...)` now fails document generation; pipe it into a schema that can be represented as JSON Schema. Specs document success headers and required redirect `Location`. When a named schema is shared by requests and responses, equivalent generated schemas reuse the request component. Different response schemas use a separate output component. Response schemas omit standard format patterns, the implicit safe-integer upper bound, and the implicit closure of objects that strip extra properties. Explicit strict objects remain closed.

### Patch Changes

- Updated dependencies [9c13ef6]
  - @pagopa/hexagonal-core@0.9.0

## 0.4.0

### Minor Changes

- 3043cde: Log use-case errors in `mountFastifyRoute`.

  - `@pagopa/hexagonal-core`: add `logDomainError` to `@pagopa/hexagonal-core/adapters/logger`. It tracks domain errors mapped to a `5xx` status as exceptions, which log sampling never drops, and logs the others as warnings with their `errorKind`.
  - `@pagopa/hexagonal-core`: `makeApplicationInsightsLogger` no longer propagates telemetry client failures. Synchronous errors and rejected promises are reported through `console.error`; tracking methods do not await the client.
  - `@pagopa/hexagonal-core`: the OpenTelemetry telemetry client no longer converts object or function exception causes to strings and records them as `UNREPRESENTABLE CAUSE`. Native error causes keep their stack.
  - `@pagopa/hexagonal-fastify`: `mountFastifyRoute` accepts an optional `logger`. Every error returned by the use case is logged with `logDomainError`, and an exception thrown by the use case is tracked with its original stack, both with `stage: "use-case"`. HTTP responses are unchanged. Use cases mounted this way no longer need a logging decorator.

### Patch Changes

- Updated dependencies [3043cde]
  - @pagopa/hexagonal-core@0.8.0

## 0.3.2

### Patch Changes

- Updated dependencies [f5fadf4]
  - @pagopa/hexagonal-core@0.7.0

## 0.3.1

### Patch Changes

- Updated dependencies [77f2486]
  - @pagopa/hexagonal-core@0.6.0

## 0.3.0

### Minor Changes

- a254a2f: Integrate transport-neutral pre-validation HTTP middleware into `mountFastifyRoute`, running middleware after Fastify parsing and before request-schema validation, and pass the accumulated context to the route's `inputMapper`. Wire optional `ErrorResponderConfig` (including the RFC 7807 problem type base URL) through the top-level route mount so all handlers share the same configuration, defaulting to `about:blank` when omitted. Add `sendContractErrorResponse` to validate mapped errors against the route contract before writing the response.

### Patch Changes

- Updated dependencies [a254a2f]
  - @pagopa/hexagonal-core@0.5.0

## 0.2.0

### Minor Changes

- a079d19: Enforce, at compile time, that a route contract declares the `400` (ValidationError) response whenever its `request` validates any part of the incoming request (body/headers/path/query).

  - `@pagopa/hexagonal-fastify`'s `mountFastifyRoute` now intersects `EnsureValidationErrorDeclared<Req, Resp>` into its `contract` parameter. Mounting a contract that validates part of the request but omits `400` from `response` is now a compile error (previously this was only checked at runtime, via the adapter's request validator).

  This closes a gap left by `EnsureResponseCoversErrors`, which intentionally excludes `400` from its coverage check since the adapter always emits it on validation failure. Existing contracts that validate the request must now add a `400` entry (e.g. `400: ProblemJson`) to their `response` map.

### Patch Changes

- Updated dependencies [a079d19]
  - @pagopa/hexagonal-core@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [f77022a]
  - @pagopa/hexagonal-core@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [29c3a9a]
  - @pagopa/hexagonal-core@0.2.0

## 0.1.0

### Minor Changes

- 21d4ea8: Create the package/library `@pagopa/hexagonal-fastify` that provides helpers to implement the adapters using the fastify web framework for the hexagonal architecture proposal for IO.
  Refactor and extend error mapper in `@pagopa/hexagonal-core` to support the new error handling strategy in the IO platform.

### Patch Changes

- Updated dependencies [21d4ea8]
  - @pagopa/hexagonal-core@0.1.1
