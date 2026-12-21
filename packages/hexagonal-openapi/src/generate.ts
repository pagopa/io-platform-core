import type {
  ResponseConfig,
  RouteConfig,
  ZodRequestBody,
} from "@asteasolutions/zod-to-openapi";
import type {
  HttpMethod,
  ResponseEntry,
  ResponseMap,
  RouteContract,
  RouteRequestSchemas,
} from "@pagopa/hexagonal-core/adapters";

import {
  extendZodWithOpenApi,
  getRefId,
  OpenApiGeneratorV3,
  OpenAPIRegistry,
} from "@asteasolutions/zod-to-openapi";
import {
  assertResponseCategories,
  assertSupportedResponseHeaders,
  getEntryDescription,
  getEntryHeaders,
  getEntrySchema,
  isNoBodyStatus,
  isRedirectEntry,
} from "@pagopa/hexagonal-core/adapters";
import { isDeepStrictEqual } from "node:util";
import { z, type ZodType } from "zod";

// Enable the `.openapi()` extension on every Zod schema. Idempotent.
extendZodWithOpenApi(z);

/**
 * A contract erased of its precise generic parameters. Useful to store a
 * heterogeneous list of contracts in a single array for the generator.
 */
export type AnyRouteContract = RouteContract<RouteRequestSchemas, ResponseMap>;

/** Options accepted by {@link buildOpenApiDocument}. */
export interface GenerateOptions {
  /** OpenAPI top-level document configuration (title, version, servers, …). */
  document: OpenApiTopLevelConfig;
  /**
   * Hook to register additional components (security schemes, parameters, …)
   * on the underlying registry before generation runs.
   */
  registerComponents?: (registry: OpenAPIRegistry) => void;
  /** Route contracts to expose in the spec. */
  routes: readonly AnyRouteContract[];
}

interface ComponentNames {
  inputNames: Set<string>;
  outputNames: Map<string, string>;
  outputRefs: Map<string, Record<string, unknown>[]>;
  reservedNames: Set<string>;
}

/** Top-level config accepted by the v3.0 generator (excluding `openapi`). */
type OpenApiTopLevelConfig = Omit<
  Parameters<OpenApiGeneratorV3["generateDocument"]>[0],
  "openapi"
>;

const reserveComponentNames = (
  routes: GenerateOptions["routes"],
  registry: OpenAPIRegistry,
): ComponentNames => {
  const inputNames = new Set<string>();
  const reservedNames = new Set<string>();
  const reserveInput = (schema: ZodType) => {
    const candidates = collectSchemas(
      schema,
      (child) => (getRefId(child) ?? readSchemaId(child)) !== undefined,
    );
    for (const child of candidates) {
      const id = getRefId(child) ?? readSchemaId(child);
      if (id !== undefined) inputNames.add(id);
    }
  };
  const reserveOutput = (schema: ZodType) => {
    for (const named of collectNamedSchemas(schema)) {
      const id = readSchemaId(named);
      if (id !== undefined) reservedNames.add(id);
    }
  };
  for (const definition of registry.definitions) {
    if (
      definition.type === "component" &&
      definition.componentType === "schemas"
    )
      inputNames.add(definition.name);
    if (definition.type === "schema" || definition.type === "parameter")
      reserveInput(definition.schema);
  }
  for (const contract of routes) {
    for (const schema of Object.values(contract.request))
      if (schema) reserveInput(schema);
    for (const [key, entry] of Object.entries(contract.response)) {
      const status = Number(key);
      const headers = getEntryHeaders(entry);
      if (headers) reserveOutput(headers);
      if (isRedirectEntry(entry) || isNoBodyStatus(status)) continue;
      const schema = getEntrySchema(entry);
      if (status >= 200 && status < 300) reserveOutput(schema);
      else reserveInput(schema);
    }
  }
  for (const name of inputNames) reservedNames.add(name);
  return {
    inputNames,
    outputNames: new Map(),
    outputRefs: new Map(),
    reservedNames,
  };
};

const allocateName = (base: string, reservedNames: Set<string>): string => {
  let name = base;
  for (let n = 1; reservedNames.has(name); n++) name = `${base}_${n}`;
  reservedNames.add(name);
  return name;
};

/**
 * Builds an OpenAPI 3.0.3 document from a list of route contracts plus top-level
 * metadata. Pure function: the same input always yields the same output.
 *
 * @param options Document metadata, routes and optional named schemas.
 * @returns The generated OpenAPI 3.0.3 document.
 */
export const buildOpenApiDocument = (
  options: GenerateOptions,
): ReturnType<OpenApiGeneratorV3["generateDocument"]> => {
  const registry = new OpenAPIRegistry();

  // Optional escape hatch for advanced registration (security schemes, …).
  options.registerComponents?.(registry);
  const names = reserveComponentNames(options.routes, registry);

  // Register each route. Schemas carrying `.meta({ id })` — including the
  // shared `ProblemDetails` — are auto-registered as reusable components and
  // referenced via `$ref`, so no explicit per-schema registration is needed.
  for (const contract of options.routes) {
    assertSupportedResponseHeaders(contract.response);
    assertResponseCategories(contract.response);
    registry.registerPath(toRouteConfig(contract, registry, names));
  }

  const document = new OpenApiGeneratorV3(registry.definitions, {
    unionPreferredType: "oneOf",
  }).generateDocument({
    ...options.document,
    openapi: "3.0.3",
  });
  const schemas = document.components?.schemas;
  if (schemas) {
    // Compare resolved component names as well as schema keywords. Revisit
    // parents when an equivalent child has been redirected to its input name.
    let changed: boolean;
    do {
      changed = false;
      for (const [input, output] of names.outputNames) {
        if (input === output || !names.inputNames.has(input)) continue;
        if (
          !schemas[input] ||
          !isDeepStrictEqual(schemas[input], schemas[output])
        )
          continue;
        for (const ref of names.outputRefs.get(output) ?? []) {
          ref.$ref = `#/components/schemas/${input}`;
        }
        Reflect.deleteProperty(schemas, output);
        names.outputNames.delete(input);
        changed = true;
      }
    } while (changed);
  }
  return document;
};

/** Reads the `.meta({ id })` annotation of a schema, if any. */
export const readSchemaId = (schema: ZodType): string | undefined => {
  const meta = (
    schema as { meta?: () => undefined | { id?: string } }
  ).meta?.();
  return meta?.id;
};

/**
 * Recursively collects every Zod schema that carries a `.meta({ id })`
 * annotation from the given schema tree. Useful when you want to register
 * named component schemas explicitly through the `registerComponents` hook.
 *
 * Traversal covers common Zod v4 constructs (object, optional/nullable/default,
 * pipe/transform, array, union, intersection) and uses a visited-set to avoid
 * infinite loops.
 *
 * @param root The schema tree to scan.
 * @returns Every named schema discovered (the root included, if named).
 */
export const collectNamedSchemas = (root: ZodType): readonly ZodType[] =>
  collectSchemas(root, (schema) => readSchemaId(schema) !== undefined);

const collectSchemas = (
  root: ZodType,
  select: (schema: ZodType) => boolean,
): readonly ZodType[] => {
  const result: ZodType[] = [];
  const visited = new Set<object>();

  const visit = (schema: unknown): void => {
    if (!isZodLike(schema) || visited.has(schema as object)) return;
    visited.add(schema as object);

    if (select(schema as ZodType)) result.push(schema as ZodType);

    // Access Zod v4 internal `_zod.def`.
    const _zod = (schema as Record<string, unknown>)._zod as
      | Record<string, unknown>
      | undefined;
    const def = _zod?.def as Record<string, unknown> | undefined;
    if (!def) return;

    // ZodObject – traverse shape properties. Zod v4 exposes `shape` as a plain
    // object; some builds expose it as a getter function, so handle both.
    const shape =
      typeof def.shape === "function"
        ? (def.shape as () => Record<string, unknown>)()
        : (def.shape as Record<string, unknown> | undefined);
    if (shape !== undefined && typeof shape === "object") {
      for (const child of Object.values(shape)) visit(child);
    }
    for (const key of [
      "catchall",
      "in",
      "out",
      "innerType",
      "element",
      "rest",
      "keyType",
      "valueType",
      "left",
      "right",
    ])
      visit(def[key]);
    if (def.type === "lazy") visit(_zod?.innerType);
    if (Array.isArray(def.items)) for (const item of def.items) visit(item);
    if (Array.isArray(def.options))
      for (const option of def.options) visit(option);
  };

  visit(root);
  return result;
};

const isZodLike = (value: unknown): boolean =>
  typeof value === "object" && value !== null && "~standard" in value;

const methodToOpenApi: Record<HttpMethod, RouteConfig["method"]> = {
  delete: "delete",
  get: "get",
  patch: "patch",
  post: "post",
  put: "put",
};

const HTTP_STATUS_TEXTS: Partial<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  412: "Precondition Failed",
  422: "Unprocessable Entity",
  500: "Internal Server Error",
};

const responseDescription = (
  status: number,
  entry: ResponseEntry,
  operationId: string,
): string => {
  const override = getEntryDescription(entry);
  if (override !== undefined && override.length > 0) return override;
  if (status >= 200 && status < 300) {
    return status === 204
      ? "No Content"
      : `Successful response for ${operationId}`;
  }
  return HTTP_STATUS_TEXTS[status] ?? `HTTP ${status}`;
};

const standardPatterns: Record<string, RegExp> = {
  date: z.core.regexes.date,
  "date-time": z.core.regexes.datetime({}),
  email: z.core.regexes.email,
  ipv4: z.core.regexes.ipv4,
  ipv6: z.core.regexes.ipv6,
  uuid: z.core.regexes.uuid(),
};

type ResponseSchemaOverride = NonNullable<
  z.core.ToJSONSchemaParams["override"]
>;

const omitStandardPattern: ResponseSchemaOverride = ({
  jsonSchema,
  zodSchema,
}) => {
  const { bag, def } = zodSchema._zod;
  if (
    def.type !== "string" ||
    !jsonSchema.format ||
    z.globalRegistry.get(zodSchema)?.pattern !== undefined
  )
    return;
  const standard = standardPatterns[jsonSchema.format];
  const patterns = (bag as z.core.$ZodString["_zod"]["bag"]).patterns;
  if (
    !standard ||
    jsonSchema.pattern !== standard.source ||
    patterns?.size !== 1
  )
    return;
  const pattern = patterns.values().next().value;
  if (
    pattern?.flags === standard.flags &&
    !def.checks?.some(
      ({ _zod: { def: check } }) =>
        "format" in check && check.format === "regex",
    )
  )
    delete jsonSchema.pattern;
};

const compactResponseSchema: ResponseSchemaOverride = (context) => {
  const { jsonSchema, zodSchema } = context;
  if (zodSchema._zod.def.type === "string") {
    omitStandardPattern(context);
    return;
  }
  const { bag, def } = zodSchema._zod;
  const metadata = z.globalRegistry.get(zodSchema);
  // OpenAPI defaults to allowing extra properties. Omit Zod's implicit
  // closure for strip objects, but keep explicit strictness and catchalls.
  if (
    jsonSchema.additionalProperties === true ||
    (jsonSchema.additionalProperties === false &&
      def.type === "object" &&
      !def.catchall &&
      metadata?.additionalProperties === undefined)
  )
    delete jsonSchema.additionalProperties;

  if (
    def.type === "number" &&
    bag.format === "safeint" &&
    jsonSchema.maximum === Number.MAX_SAFE_INTEGER &&
    jsonSchema.exclusiveMaximum !== true &&
    metadata?.maximum === undefined &&
    !def.checks?.some((check) => check._zod.def.check === "less_than")
  )
    delete jsonSchema.maximum;
};

/** Generate output JSON Schema without executing response decoders. */
const responseOutput = (
  schema: z.ZodObject,
  registry: OpenAPIRegistry,
  operationId: string,
  status: string,
  part: "body" | "headers",
  { inputNames, outputNames, outputRefs, reservedNames }: ComponentNames,
) => {
  const output = (() => {
    try {
      return z.toJSONSchema(schema, {
        io: "output",
        override: compactResponseSchema,
        target: "openapi-3.0",
      });
    } catch (error) {
      throw new Error(
        `Cannot document output ${part} for ${operationId} (${status}): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  })();
  const required = new Set(output.required ?? []);
  const properties = output.properties ?? {};
  if (!output.definitions) return { properties, required };

  const named = new Set(collectNamedSchemas(schema).map(readSchemaId));
  const definitions = Object.entries(output.definitions);
  const names = new Map<string, string>();
  for (const [id] of definitions) {
    if (!named.has(id)) {
      names.set(id, allocateName(id, reservedNames));
      continue;
    }
    let name = outputNames.get(id);
    if (name === undefined) {
      name = inputNames.has(id)
        ? allocateName(`${id}Output`, reservedNames)
        : id;
      outputNames.set(id, name);
    }
    names.set(id, name);
  }
  const prefix = "#/definitions/";
  const rewriteRefs = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) rewriteRefs(item);
    } else if (typeof value === "object" && value !== null) {
      const object = value as Record<string, unknown>;
      for (const [key, child] of Object.entries(object)) {
        if (
          key === "$ref" &&
          typeof child === "string" &&
          child.startsWith(prefix)
        ) {
          const name = names.get(child.slice(prefix.length));
          if (name !== undefined) {
            object[key] = `#/components/schemas/${name}`;
            const refs = outputRefs.get(name);
            if (refs) refs.push(object);
            else outputRefs.set(name, [object]);
          }
        } else rewriteRefs(child);
      }
    }
  };
  for (const [id, definition] of definitions) {
    rewriteRefs(definition);
    registry.registerComponent(
      "schemas",
      names.get(id) ?? id,
      definition as never,
    );
  }
  rewriteRefs(properties);
  return { properties, required };
};

const responseHeaders = (
  schema: z.ZodObject,
  registry: OpenAPIRegistry,
  operationId: string,
  status: string,
  names: ComponentNames,
): Exclude<ResponseConfig["headers"], undefined | z.ZodObject> => {
  const { properties, required } = responseOutput(
    schema,
    registry,
    operationId,
    status,
    "headers",
    names,
  );
  return Object.fromEntries(
    Object.entries(properties).map(([name, property]) => [
      name,
      { required: required.has(name), schema: property as never },
    ]),
  );
};

const routeRequest = (
  contract: AnyRouteContract,
): NonNullable<RouteConfig["request"]> => {
  const request: NonNullable<RouteConfig["request"]> = {};
  if (contract.request.body) {
    request.body = {
      content: { "application/json": { schema: contract.request.body } },
      required: true,
    } satisfies ZodRequestBody;
  }
  if (contract.request.headers) request.headers = contract.request.headers;
  if (contract.request.path) request.params = contract.request.path;
  if (contract.request.query) request.query = contract.request.query;
  return request;
};

const toRouteConfig = (
  contract: AnyRouteContract,
  registry: OpenAPIRegistry,
  names: ComponentNames,
): RouteConfig => {
  const responses: RouteConfig["responses"] = {};

  for (const [statusStr, entry] of Object.entries(contract.response)) {
    const status = Number(statusStr);
    const typedEntry = entry as ResponseEntry;

    const declaredHeaders = getEntryHeaders(typedEntry);
    const redirect = isRedirectEntry(typedEntry);
    const headers = declaredHeaders
      ? responseHeaders(
          declaredHeaders,
          registry,
          contract.operationId,
          statusStr,
          names,
        )
      : undefined;
    const description = responseDescription(
      status,
      typedEntry,
      contract.operationId,
    );
    if (redirect) {
      const redirectHeaders = headers ?? {};
      const key =
        Object.keys(redirectHeaders).find(
          (name) => name.toLowerCase() === "location",
        ) ?? "location";
      const declared = redirectHeaders[key];
      const nonEmpty = { minLength: 1, type: "string" } as const;
      redirectHeaders[key] = {
        required: true,
        schema:
          declared && "schema" in declared && declared.schema
            ? { allOf: [declared.schema, nonEmpty] as never }
            : nonEmpty,
      };
      responses[statusStr] = { description, headers: redirectHeaders };
      continue;
    }
    if (isNoBodyStatus(status)) {
      responses[statusStr] = { description, ...(headers ? { headers } : {}) };
      continue;
    }
    const schema = getEntrySchema(typedEntry);
    const bodySchema =
      status >= 200 && status < 300
        ? responseOutput(
            z.object({ body: schema }),
            registry,
            contract.operationId,
            statusStr,
            "body",
            names,
          ).properties.body
        : schema;
    responses[statusStr] = {
      content: {
        [status >= 200 && status < 300
          ? "application/json"
          : "application/problem+json"]: { schema: bodySchema as never },
      },
      description,
      ...(headers ? { headers } : {}),
    };
  }

  return {
    description: contract.description,
    method: methodToOpenApi[contract.method],
    operationId: contract.operationId,
    path: contract.path,
    request: routeRequest(contract),
    responses,
    security: contract.security?.map((s) =>
      Object.fromEntries(Object.entries(s).map(([k, v]) => [k, [...v]])),
    ),
    summary: contract.summary,
    tags: contract.tags ? [...contract.tags] : undefined,
  };
};
