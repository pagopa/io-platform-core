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
  zodToOpenAPIRegistry,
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
  outputDefinitions: Map<
    string,
    {
      definition: z.core.JSONSchema.JSONSchema;
      legacy: boolean;
      source: ZodType;
      target: undefined | z.core.JSONSchema.JSONSchema;
    }
  >;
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
    const candidates = collectSchemas(
      schema,
      (child) => readOutputSchemaId(child) !== undefined,
      true,
    );
    for (const named of candidates) {
      const id = readOutputSchemaId(named);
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
    assertSupportedResponseHeaders(contract.response);
    assertResponseCategories(contract.response);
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
    outputDefinitions: new Map(),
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

const readOutputSchemaId = (schema: z.core.$ZodType): string | undefined => {
  const nativeId = z.globalRegistry.get(schema)?.id;
  if (nativeId !== undefined) return nativeId;

  const id = zodToOpenAPIRegistry.get(schema)?._internal?.refId;
  if (id === undefined) return undefined;

  const { def, parent } = schema._zod;
  const carriesId = (related: z.core.$ZodType) =>
    z.globalRegistry.get(related)?.id === id ||
    zodToOpenAPIRegistry.get(related)?._internal?.refId === id;
  // The extension copies legacy IDs onto clones and modifiers whose source
  // Zod also converts. Keep the ID on the source, not on both instances.
  if (parent && carriesId(parent)) return undefined;
  if (
    (def.type === "optional" ||
      def.type === "nullable" ||
      def.type === "default") &&
    "innerType" in def &&
    carriesId(def.innerType as z.core.$ZodType)
  )
    return undefined;
  return id;
};

const outputAnnotationKeys = [
  "title",
  "description",
  "example",
  "deprecated",
  "readOnly",
  "writeOnly",
  "externalDocs",
] as const;

const readOutputMetadata = (
  schema: z.core.$ZodType,
): undefined | z.core.JSONSchemaMeta => {
  const native = z.globalRegistry.get(schema);
  const legacy = zodToOpenAPIRegistry.get(schema);
  if (legacy === undefined) return native;

  let annotations: Record<string, unknown> | undefined;
  for (const key of outputAnnotationKeys) {
    const value = legacy[key];
    if (value !== undefined && !(native && key in native)) {
      (annotations ??= {})[key] = value;
    }
  }
  const id = readOutputSchemaId(schema);
  if (annotations === undefined && id === native?.id) return native;
  return { ...annotations, ...native, ...(id === undefined ? {} : { id }) };
};

const createOutputMetadata = () => {
  const metadata = z.registry<z.core.JSONSchemaMeta>();
  const lazyAliases = new Map<
    z.core.$ZodType["_zod"]["def"],
    Map<string, z.core.$ZodType>
  >();
  metadata.get = (schema) => {
    const annotations = readOutputMetadata(schema);
    const id = annotations?.id;
    const { def } = schema._zod;
    if (
      def.type !== "lazy" ||
      id === undefined ||
      z.globalRegistry.get(schema)?.id !== undefined
    )
      return annotations;

    // The extension registers both the original lazy and its clone with the
    // same definition and ID. Keep one name for that alias group per output.
    let aliases = lazyAliases.get(def);
    if (!aliases) {
      aliases = new Map();
      lazyAliases.set(def, aliases);
    }
    const representative = aliases.get(id);
    if (representative === undefined) aliases.set(id, schema);
    else if (representative !== schema) {
      const unnamed = { ...annotations };
      delete unnamed.id;
      return unnamed;
    }
    return annotations;
  };
  return metadata;
};

const collectSchemas = (
  root: ZodType,
  select: (schema: ZodType) => boolean,
  includeOutputParents = false,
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
    if (includeOutputParents) visit(_zod?.parent);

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
  const { bag, def } = zodSchema._zod;
  if (def.type === "string") {
    omitStandardPattern(context);
    return;
  }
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

const definitionPrefix = "#/definitions/";
const definitionId = (ref: unknown) =>
  typeof ref === "string" && ref.startsWith(definitionPrefix)
    ? ref.slice(definitionPrefix.length)
    : undefined;

const outputSchemaOverride =
  (
    metadata: z.core.$ZodRegistry<z.core.JSONSchemaMeta>,
    onLazyRedirect: (id: string) => void,
  ): ResponseSchemaOverride =>
  (context) => {
    compactResponseSchema(context);
    const { jsonSchema, zodSchema } = context;
    if (zodSchema._zod.def.type !== "lazy") return;
    const id = readOutputSchemaId(zodSchema);
    if (id === undefined || metadata.get(zodSchema)?.id !== undefined) return;

    // An unnamed lazy alias must enter through the named representative, just
    // like recursive children of that representative do.
    onLazyRedirect(id);
    const $ref = `${definitionPrefix}${id}`;
    if (
      Object.keys(jsonSchema).every((key) => key === "allOf" || key === "$ref")
    ) {
      delete jsonSchema.allOf;
      jsonSchema.$ref = $ref;
    } else {
      delete jsonSchema.$ref;
      jsonSchema.allOf = [{ $ref }];
    }
  };

// Compare the concrete shape without changing the emitted component graph.
const comparableOutput = (
  definition: z.core.JSONSchema.JSONSchema,
  target: undefined | z.core.JSONSchema.JSONSchema,
) => {
  if (!target) return definition;
  const annotations = { ...definition };
  delete annotations.allOf;
  return { ...target, ...annotations };
};

const rememberLazyTarget = (
  targets: Map<string, undefined | z.core.JSONSchema.JSONSchema> | undefined,
  id: string,
  definition: z.core.JSONSchema.JSONSchema,
  named: ReadonlyMap<string | undefined, ZodType>,
  emitted: Readonly<Record<string, z.core.JSONSchema.JSONSchema>>,
): void => {
  if (!targets?.has(id) || definition.allOf?.length !== 1) return;
  const targetId = definitionId(definition.allOf[0]?.$ref);
  if (targetId !== undefined && !named.has(targetId))
    targets.set(id, emitted[targetId]);
};

const recordOutputDefinition = (
  outputDefinitions: ComponentNames["outputDefinitions"],
  name: string,
  definition: z.core.JSONSchema.JSONSchema,
  source: undefined | ZodType,
  target: undefined | z.core.JSONSchema.JSONSchema,
): "conflict" | "register" | "reuse" => {
  if (source === undefined) return "register";
  const legacy = z.globalRegistry.get(source)?.id === undefined;
  const previous = outputDefinitions.get(name);
  if (previous && (legacy || previous.legacy)) {
    // Re-converting the same recursive schema can allocate different
    // anonymous names without changing the component's meaning.
    if (
      previous.source !== source &&
      !isDeepStrictEqual(
        comparableOutput(previous.definition, previous.target),
        comparableOutput(definition, target),
      )
    )
      return "conflict";
    if (legacy) previous.legacy = true;
    return "reuse";
  }
  outputDefinitions.set(name, { definition, legacy, source, target });
  return "register";
};

const visitSchemaChildren = (
  schema: Record<string, unknown>,
  visit: (value: unknown) => void,
): void => {
  // Only schema-valued keywords can contain component references. Instance
  // values (e.g. examples and defaults) may themselves have a literal $ref.
  for (const key of ["properties", "patternProperties", "dependentSchemas"]) {
    const children = schema[key];
    if (typeof children === "object" && children !== null) {
      for (const child of Object.values(children)) visit(child);
    }
  }
  for (const key of ["allOf", "anyOf", "oneOf", "prefixItems", "items"]) {
    const children = schema[key];
    if (Array.isArray(children)) {
      for (const child of children) visit(child);
    } else if (key === "items") visit(children);
  }
  for (const key of [
    "additionalItems",
    "additionalProperties",
    "contains",
    "else",
    "if",
    "not",
    "propertyNames",
    "then",
    "unevaluatedItems",
    "unevaluatedProperties",
  ])
    visit(schema[key]);
};

/** Generate output JSON Schema without executing response decoders. */
const responseOutput = (
  schema: z.ZodObject,
  registry: OpenAPIRegistry,
  operationId: string,
  status: string,
  part: "body" | "headers",
  {
    inputNames,
    outputDefinitions,
    outputNames,
    outputRefs,
    reservedNames,
  }: ComponentNames,
) => {
  const metadata = createOutputMetadata();
  const lazy: {
    targets?: Map<string, undefined | z.core.JSONSchema.JSONSchema>;
  } = {};
  const output = (() => {
    try {
      return z.toJSONSchema(schema, {
        io: "output",
        metadata,
        override: outputSchemaOverride(metadata, (id) => {
          (lazy.targets ??= new Map()).set(id, undefined);
        }),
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

  const named = new Map(
    collectSchemas(
      schema,
      (child) => readOutputSchemaId(child) !== undefined,
      true,
    ).map((child) => [readOutputSchemaId(child), child] as const),
  );
  // Zod's shared JSON Schema type does not declare OpenAPI 3.0 definitions.
  const emitted = output.definitions as Readonly<
    Record<string, z.core.JSONSchema.JSONSchema>
  >;
  const definitions = Object.entries(emitted);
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
  const hasLegacyCompositionRef = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null) return false;
    const object = value as Record<string, unknown>;
    const id = definitionId(object.$ref);
    const source = id === undefined ? undefined : named.get(id);
    if (source && z.globalRegistry.get(source)?.id === undefined) return true;
    return [object.allOf, object.anyOf, object.oneOf].some(
      (branches) =>
        Array.isArray(branches) && branches.some(hasLegacyCompositionRef),
    );
  };
  const rewriteRefs = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const object = value as Record<string, unknown>;
    if (
      object.nullable === true &&
      object.type === undefined &&
      Array.isArray(object.allOf) &&
      object.allOf.some(hasLegacyCompositionRef)
    ) {
      // An untyped nullable does not let null through the referenced schema.
      // Retain every existing constraint in the non-null branch.
      const { allOf, anyOf, oneOf } = object;
      object.anyOf = [
        {
          allOf,
          ...(anyOf === undefined ? {} : { anyOf }),
          ...(oneOf === undefined ? {} : { oneOf }),
        },
        { enum: [null], nullable: true, type: "string" },
      ];
      delete object.allOf;
      delete object.oneOf;
      delete object.nullable;
    }
    const id = definitionId(object.$ref);
    const name = id === undefined ? undefined : names.get(id);
    if (name !== undefined) {
      object.$ref = `#/components/schemas/${name}`;
      const refs = outputRefs.get(name);
      if (refs) refs.push(object);
      else outputRefs.set(name, [object]);
    }
    visitSchemaChildren(object, rewriteRefs);
  };
  for (const [id, definition] of definitions) {
    rememberLazyTarget(lazy.targets, id, definition, named, emitted);
    rewriteRefs(definition);
  }
  for (const property of Object.values(properties)) rewriteRefs(property);
  for (const [id, definition] of definitions) {
    const name = names.get(id) ?? id;
    const registration = recordOutputDefinition(
      outputDefinitions,
      name,
      definition,
      named.get(id),
      lazy.targets?.get(id),
    );
    if (registration === "conflict") {
      throw new Error(
        `Cannot document output ${part} for ${operationId} (${status}): conflicting response component "${name}"`,
      );
    }
    if (registration === "register")
      registry.registerComponent("schemas", name, definition as never);
  }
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
