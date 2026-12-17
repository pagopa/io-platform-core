# @pagopa/hexagonal-openapi

Code-first OpenAPI toolkit for the IO platform. Declare HTTP routes as
framework-agnostic **contracts** built from [Zod](https://zod.dev) schemas, then
generate an OpenAPI 3.0.3 document from them. Framework adapters (e.g.
`@pagopa/hexagonal-fastify`) consume the contract types but never generate the
spec; pass the same contracts to this package to produce the OpenAPI document.

## Installation

```sh
pnpm add @pagopa/hexagonal-openapi zod
```

`zod` is a peer dependency. `defineRoute` and the minimal, runtime-only
`RouteContract`, plus the RFC 7807 `ProblemJson` schema, live in
`@pagopa/hexagonal-core/adapters`.

## What's inside

- **Contracts** — `defineRoute`, `RouteContract`, `ResponseMap`, `WireRequest`,
  `EnsureResponseCoversErrors`, `SuccessSchemaFromMap`, … live in
  [`@pagopa/hexagonal-core/adapters`](../hexagonal-core); this package consumes
  them (compile-time safety). Importing this package **augments** core's
  minimal `RouteContract` (via `declare module`) with the OpenAPI-only
  documentation metadata: `operationId` (required) plus optional `description`,
  `summary`, `tags` and `security`. So the extra fields become available on
  every contract in a project that generates an OpenAPI document, while a
  project that only mounts routes keeps the minimal contract. `defineRoute`
  stays strict either way — properties not declared on the (possibly augmented)
  contract are a compile-time error.
- **Generator** — `buildOpenApiDocument` produces an OpenAPI 3.0.3 document from a
  list of route contracts. Schemas carrying `.meta({ id })` are auto-registered
  as reusable components and referenced via `$ref`.
- **Component escape hatch** — `registerComponents` gives you the underlying
  `OpenAPIRegistry` from `@asteasolutions/zod-to-openapi` for advanced cases
  such as security schemes, parameters, or explicit named-schema registration.
- **YAML** — `openApiToYaml` serializes a document to YAML;
  `writeOpenApiYaml` writes it to disk (or checks it in CI with `check: true`).

## Usage

```ts
import { defineRoute, ProblemJson } from "@pagopa/hexagonal-core/adapters";
import { buildOpenApiDocument, openApiToYaml } from "@pagopa/hexagonal-openapi";
import { z } from "zod";

const UserSchema = z.object({ id: z.string(), name: z.string() }).meta({
  id: "User",
});

const getUser = defineRoute({
  method: "get",
  operationId: "getUser",
  path: "/users/{id}",
  request: { path: z.object({ id: z.string() }) },
  response: {
    200: UserSchema,
    404: ProblemJson,
  },
});

const document = buildOpenApiDocument({
  document: { info: { title: "Users API", version: "1.0.0" } },
  routes: [getUser],
});

console.log(openApiToYaml(document));
```

### Response headers and body-less responses

Response wrappers accept `headers: z.object({ ... })`. Reuse the same named,
symbol-branded value-object schema in the use case, body and header; `.meta({
id: "TaskId" })` makes it a reusable OpenAPI component. The Fastify adapter
validates the mapper's values and sends the decoded output.

Success body and header documentation is generated from Zod's **output** JSON
Schema, without executing the decoder or synchronous optionality probes. Request
schemas continue to describe decoder input. When a named schema is shared by
requests and responses, the request component retains its original name and
responses use a separate component with an `Output` base suffix; a numeric suffix
may be appended to avoid collisions. A pipe ending in a representable schema
(including an async transform followed by `.pipe(...)`)
documents that final schema, not the input constraints. The final schema is also
checked by Zod at runtime. An opaque `.transform(...)` has no introspectable
output schema: document generation fails with the operation and status rather
than publishing the input schema. Use the existing value object itself as the
pipe's final schema when transformation is needed. Zod JSON Schema cannot express
arbitrary refinement functions or infer the image of a transform; documented
constraints are the representable output schema, not a proof that every described
value is reachable. Optionality follows Zod's output schema representation.

Output documentation omits redundant built-in format patterns, implicit safe
integer limits, and the default object-stripping policy. Explicit regexes,
numeric bounds, strict objects, and catchall schemas remain documented. These
choices affect the OpenAPI representation only; Zod still validates and decodes
the original schemas at runtime.

Supported redirect statuses (301, 302, 303, 307 and 308) must use redirect
entries such as `{ description: "Moved", redirect: true, headers: z.object({ Location: z.string().min(1) }) }`;
redirect entries cannot be used with other statuses. Location is always documented
as required and nonempty, even when omitted from the declared headers. Responses
with status `204` and redirects have no OpenAPI content. Plain Zod schemas remain
shorthand for responses without custom headers.
Custom header declarations apply only to success responses. Error response
headers come from the existing RFC 7807 mapper and cannot be declared in a
response wrapper.

### Registering additional components

Use `registerComponents` when you need to register security schemes, parameters,
or schemas that are not reachable from any route response:

```ts
import {
  buildOpenApiDocument,
  OpenAPIRegistry,
} from "@pagopa/hexagonal-openapi";

const document = buildOpenApiDocument({
  document: {
    info: { title: "Users API", version: "1.0.0" },
  },
  registerComponents: (registry: OpenAPIRegistry) => {
    registry.registerComponent("securitySchemes", "bearerAuth", {
      scheme: "bearer",
      type: "http",
    });
  },
  routes: [getUser],
});
```

### Writing YAML to disk

```ts
import { writeOpenApiYaml } from "@pagopa/hexagonal-openapi";

const result = await writeOpenApiYaml({
  doc: document,
  path: "./openapi.yaml",
});

// result.kind is "ok" | "unchanged" | "check-failed"
```

In CI, use `check: true` to fail when the committed spec is out of date:

```ts
const result = await writeOpenApiYaml({
  check: true,
  doc: document,
  path: "./openapi.yaml",
});

if (result.kind === "check-failed") {
  console.error(result.diff);
  process.exit(1);
}
```

## API reference

### `buildOpenApiDocument(options: GenerateOptions)`

Builds an OpenAPI 3.0.3 document from route contracts for compatibility with Azure API Management.

```ts
interface GenerateOptions {
  document: OpenApiTopLevelConfig;
  registerComponents?: (registry: OpenAPIRegistry) => void;
  routes: readonly AnyRouteContract[];
}
```

- `document` — top-level metadata (`info`, `servers`, …). `openapi: "3.0.3"` is
  set automatically.
- `routes` — the route contracts to expose.
- `registerComponents` — optional hook to register extra components on the
  underlying `OpenAPIRegistry`.

### `openApiToYaml(doc: unknown): string`

Serializes a document to a stable YAML string.

### `writeOpenApiYaml(options: WriteOptions): Promise<WriteResult>`

Writes YAML to disk, or checks it when `check: true`.

```ts
interface WriteOptions {
  check?: boolean;
  doc: unknown;
  path: string;
}

type WriteResult =
  | { diff: string; kind: "check-failed"; path: string }
  | { kind: "ok"; path: string }
  | { kind: "unchanged"; path: string };
```

### `collectNamedSchemas(root: ZodType): readonly ZodType[]`

Recursively collects every Zod schema that carries `.meta({ id })` from a schema
tree. Useful with `registerComponents` to register named components explicitly.

### `readSchemaId(schema: ZodType): string | undefined`

Reads the `.meta({ id })` annotation of a schema, if any.

### `AnyRouteContract`

A type alias for a `RouteContract` with erased generic parameters. Heterogeneous
arrays of contracts can be typed as `readonly AnyRouteContract[]`.

### `OpenAPIRegistry`

Re-exported from `@asteasolutions/zod-to-openapi`. Use it inside
`registerComponents` for advanced component registration.

## Scripts

| Command              | Description                    |
| -------------------- | ------------------------------ |
| `pnpm build`         | Dual ESM + CJS build (tsdown)  |
| `pnpm typecheck`     | Type-check without emitting    |
| `pnpm lint`          | ESLint autofix                 |
| `pnpm test`          | Run tests with Vitest          |
| `pnpm test:coverage` | Run tests with coverage report |
| `pnpm clean`         | Remove `dist/`                 |
