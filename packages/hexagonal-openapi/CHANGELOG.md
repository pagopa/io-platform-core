# @pagopa/hexagonal-openapi

## 0.2.0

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

## 0.1.6

### Patch Changes

- Updated dependencies [3043cde]
  - @pagopa/hexagonal-core@0.8.0

## 0.1.5

### Patch Changes

- Updated dependencies [f5fadf4]
  - @pagopa/hexagonal-core@0.7.0

## 0.1.4

### Patch Changes

- 464f288: Downgrade OpenAPI generator to be compatible with APIM OpenAPI v3.0.x

## 0.1.3

### Patch Changes

- Updated dependencies [77f2486]
  - @pagopa/hexagonal-core@0.6.0

## 0.1.2

### Patch Changes

- Updated dependencies [a254a2f]
  - @pagopa/hexagonal-core@0.5.0

## 0.1.1

### Patch Changes

- Updated dependencies [a079d19]
  - @pagopa/hexagonal-core@0.4.0

## 0.1.0

### Minor Changes

- Updated dependencies [a079d19]
  - @pagopa/hexagonal-core@0.4.0
  - @pagopa/hexagonal-fastify@0.2.0

### Patch Changes

- Updated dependencies [f77022a]
  - @pagopa/hexagonal-core@0.3.0
