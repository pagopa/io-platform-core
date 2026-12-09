---
"@pagopa/hexagonal-core": minor
"@pagopa/hexagonal-fastify": minor
"@pagopa/hexagonal-openapi": minor
---

Route contracts now support multiple success statuses and status-specific response bodies and headers validated by Zod.

Fastify route mounts report missing or unexpected error statuses and undeclared mapper headers in TypeScript diagnostics. Routes without a compatible default response report that they need an explicit output mapper.

**Breaking changes:**

- **Core:** Replace raw OpenAPI redirect header declarations with Zod objects. Use redirect entries for redirect statuses (301, 302, 303, 307 and 308) and only for those statuses.
- **Fastify:** Migrate explicit output mappers from returning a body, a redirect URL or `undefined` to returning `{ status, body?, headers? }`. For redirects, put the URL in `headers.Location`. Routes with multiple success statuses or additional required success headers need an explicit mapper.
- **OpenAPI:** Success response schemas describe Zod output rather than input. An opaque `.transform(...)` now fails document generation; pipe it into a schema that can be represented as JSON Schema. Generated specs also document success headers and required redirect `Location`, and omit redundant output constraints.
