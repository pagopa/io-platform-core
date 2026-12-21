import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import {
  defineRoute,
  ProblemJson,
  type ResponseMap,
} from "@pagopa/hexagonal-core/adapters";
import { strictEqual } from "node:assert";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  buildOpenApiDocument,
  collectNamedSchemas,
  readSchemaId,
} from "../generate.js";

// The compiled schemas must be constructed after the generator extends Zod.
// eslint-disable-next-line perfectionist/sort-imports
import { FiscalCodeSchema } from "@pagopa/hexagonal-core/domain/value-objects";

const ThingSchema = z.object({ id: z.string() }).meta({ id: "Thing" });

describe("readSchemaId", () => {
  it("returns the meta id when present", () => {
    expect(readSchemaId(ThingSchema)).toBe("Thing");
  });

  it("returns undefined when absent", () => {
    expect(readSchemaId(z.string())).toBeUndefined();
  });
});

describe("collectNamedSchemas", () => {
  it("collects nested named schemas", () => {
    const root = z.object({
      items: z.array(ThingSchema),
      thing: ThingSchema,
    });

    const ids = collectNamedSchemas(root).map(readSchemaId);

    expect(ids).toContain("Thing");
  });
});

describe("buildOpenApiDocument", () => {
  const doc = buildOpenApiDocument({
    document: { info: { title: "Test API", version: "1.0.0" } },
    registerComponents: (registry) => {
      registry.register("FiscalCode", FiscalCodeSchema);
    },
    routes: [
      defineRoute({
        method: "get",
        operationId: "getThing",
        path: "/things/{id}",
        request: { path: z.object({ id: z.string() }) },
        response: { 200: ThingSchema, 404: ProblemJson },
      }),
    ],
  });

  it("emits an OpenAPI 3.0.3 document", () => {
    expect(doc.openapi).toBe("3.0.3");
  });

  it("registers the route path", () => {
    expect(Object.keys(doc.paths ?? {})).toContain("/things/{id}");
  });

  it("registers the reusable ProblemDetails component", () => {
    expect(doc.components?.schemas?.["ProblemDetails"]).toBeDefined();
  });

  it("registers named component schemas", () => {
    expect(doc.components?.schemas?.["Thing"]).toBeDefined();
  });

  it("publishes the same uppercase fiscal code pattern enforced by Zod", () => {
    const component = doc.components?.schemas?.["FiscalCode"];
    const pattern =
      component && "pattern" in component ? component.pattern : undefined;

    strictEqual(
      pattern,
      "^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$",
    );

    const regex = new RegExp(pattern);
    for (const [input, accepted] of [
      ["RSSMRA85T10A562S", true],
      ["RSSMRAU5T10A562S", true],
      ["RSSMRAURTMLARSNZ", true],
      ["rssmra85t10a562s", false],
      ["RSSMRA85t10A562S", false],
      ["RSSMRAurTMLARSNZ", false],
      ["RSSMRAI5T10A562S", false],
      ["RSSMRA85F10A562S", false],
      ["RSSMRA85T10A562", false],
      ["INVALID", false],
      ["", false],
    ] as const) {
      expect(
        regex.test(input),
        `OpenAPI pattern for ${JSON.stringify(input)}`,
      ).toBe(accepted);
      expect(
        FiscalCodeSchema.safeParse(input).success,
        `Zod schema for ${JSON.stringify(input)}`,
      ).toBe(accepted);
    }
  });
  it("falls back to a non-empty description when a redirect entry omits one", () => {
    const redirectDoc = buildOpenApiDocument({
      document: { info: { title: "Test API", version: "1.0.0" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "legacyRedirect",
          path: "/legacy",
          request: {},
          response: { 301: { description: "", redirect: true } },
        }),
      ],
    });

    const redirectResponse = (
      redirectDoc.paths?.["/legacy"] as
        | undefined
        | { get?: { responses?: Record<string, { description?: string }> } }
    )?.get?.responses?.["301"];

    expect(redirectResponse).toHaveProperty("description");
    expect(redirectResponse?.description).toBe("HTTP 301");
  });

  it("documents Zod response headers and omits content for 204 and redirects", () => {
    const document = buildOpenApiDocument({
      document: { info: { title: "Test API", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "responseHeaders",
          path: "/headers",
          request: {},
          response: {
            200: {
              headers: z.object({
                "x-job": z.string().min(1),
                "x-optional": z.string().optional(),
              }),
              schema: ThingSchema,
            },
            204: {
              description: "Archived",
              headers: z.object({ "x-version": z.string() }),
            },
            302: {
              description: "Moved",
              headers: z.object({
                Location: z.string().max(80),
                "x-version": z.string(),
              }),
              redirect: true,
            },
          },
        }),
      ],
    });
    const responseSchema = z.object({
      content: z.unknown().optional(),
      headers: z
        .record(
          z.string(),
          z.object({
            required: z.boolean().optional(),
            schema: z.unknown().optional(),
          }),
        )
        .optional(),
    });
    const path = z
      .object({
        get: z.object({ responses: z.record(z.string(), responseSchema) }),
      })
      .parse(document.paths?.["/headers"]);
    const responses = path.get.responses;
    expect(responses["200"]?.content).toBeDefined();
    expect(responses["200"]?.headers?.["x-job"]).toMatchObject({
      required: true,
      schema: { minLength: 1, type: "string" },
    });
    expect(responses["200"]?.headers?.["x-optional"]?.required).not.toBe(true);
    const noContent = document.paths?.["/headers"]?.get?.responses["204"];
    expect(noContent).toMatchObject({
      description: "Archived",
      headers: { "x-version": { required: true, schema: { type: "string" } } },
    });
    expect(noContent).not.toHaveProperty("content");
    expect(responses["302"]?.content).toBeUndefined();
    expect(responses["302"]?.headers?.["x-version"]).toMatchObject({
      required: true,
      schema: { type: "string" },
    });
    expect(responses["302"]?.headers?.Location).toMatchObject({
      required: true,
      schema: {
        allOf: [
          { maxLength: 80, type: "string" },
          { minLength: 1, type: "string" },
        ],
      },
    });
  });
});

describe("response header documentation", () => {
  it("documents refined redirect headers without response content", () => {
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "refinedRedirect",
          path: "/refined-redirect",
          request: {},
          response: {
            302: {
              description: "Moved",
              headers: z
                .object({ "x-token": z.string().min(1) })
                .refine((headers) => headers["x-token"] !== "blocked"),
              redirect: true,
            },
          },
        }),
      ],
    });
    const response =
      document.paths?.["/refined-redirect"]?.get?.responses?.["302"];
    expect(response).toMatchObject({
      headers: {
        location: { required: true, schema: { minLength: 1, type: "string" } },
        "x-token": { required: true, schema: { minLength: 1, type: "string" } },
      },
    });
    expect(response).not.toHaveProperty("content");
  });

  it("documents decoded asynchronous pipe output and required redirect Location", () => {
    const target = z
      .string()
      .transform(async (value) => `/${value}`)
      .pipe(z.string().regex(/^\/tasks\//));
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "asyncOutput",
          path: "/async-output",
          request: {},
          response: {
            200: {
              headers: z.object({
                "x-id": z
                  .string()
                  .min(9)
                  .transform(async () => "ok")
                  .pipe(z.string().max(2)),
              }),
              schema: z.string(),
            },
            302: {
              description: "Moved",
              headers: z.object({ Location: target.optional() }),
              redirect: true,
            },
          },
        }),
      ],
    });
    const responses = document.paths?.["/async-output"]?.get?.responses;
    expect(responses?.["200"]).toMatchObject({
      headers: {
        "x-id": { required: true, schema: { maxLength: 2, type: "string" } },
      },
    });
    expect(responses?.["302"]).toMatchObject({
      headers: {
        Location: {
          required: true,
          schema: {
            allOf: [
              { pattern: "^\\/tasks\\/", type: "string" },
              { minLength: 1, type: "string" },
            ],
          },
        },
      },
    });
  });
});

describe("numeric redirect documentation", () => {
  it("documents the string wire output of a numeric Location input", () => {
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "numericLocation",
          path: "/numeric-location",
          request: {},
          response: {
            302: {
              description: "Moved",
              headers: z.object({
                Location: z
                  .number()
                  .int()
                  .transform((id) => `/tasks/${id}`)
                  .pipe(z.string().regex(/^\/tasks\//)),
              }),
              redirect: true,
            },
          },
        }),
      ],
    });
    expect(
      document.paths?.["/numeric-location"]?.get?.responses?.["302"],
    ).toMatchObject({
      headers: {
        Location: {
          required: true,
          schema: {
            allOf: [
              { pattern: "^\\/tasks\\/", type: "string" },
              { minLength: 1, type: "string" },
            ],
          },
        },
      },
    });
  });
});

describe("response header documentation constraints", () => {
  it("rejects opaque output transforms instead of documenting their input", () => {
    const contract = defineRoute({
      method: "get",
      operationId: "opaque",
      path: "/opaque",
      request: {},
      response: {
        200: {
          headers: z.object({
            "x-id": z
              .string()
              .min(3)
              .transform(async () => "x"),
          }),
          schema: z.string(),
        },
      },
    });
    expect(() =>
      buildOpenApiDocument({
        document: { info: { title: "Test", version: "1" } },
        routes: [contract],
      }),
    ).toThrow(
      /Cannot document output headers for opaque \(200\).*Transforms cannot be represented/,
    );
  });

  it("documents explicit optional and unconstrained Location as required and nonempty", () => {
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "locations",
          path: "/locations",
          request: {},
          response: {
            301: {
              description: "Moved",
              headers: z.object({
                Location: z.string().regex(/^\//).optional(),
              }),
              redirect: true,
            },
            302: {
              description: "Moved",
              headers: z.object({ location: z.string() }),
              redirect: true,
            },
          },
        }),
      ],
    });
    const path = z
      .object({
        get: z.object({
          responses: z.record(
            z.string(),
            z.object({ headers: z.record(z.string(), z.unknown()) }),
          ),
        }),
      })
      .parse(document.paths?.["/locations"]);
    expect(path.get.responses["301"]?.headers.Location).toMatchObject({
      required: true,
      schema: {
        allOf: [
          { pattern: "^\\/", type: "string" },
          { minLength: 1, type: "string" },
        ],
      },
    });
    expect(path.get.responses["302"]?.headers.location).toMatchObject({
      required: true,
      schema: { allOf: [{ type: "string" }, { minLength: 1, type: "string" }] },
    });
  });

  it("rejects error header declarations at compile time and document generation", () => {
    const response = {
      200: ThingSchema,
      404: {
        headers: z.object({ "x-error": z.string() }),
        schema: ProblemJson,
      },
    };
    const invalid = () =>
      // @ts-expect-error error response headers are unsupported
      defineRoute({
        method: "get",
        operationId: "invalid",
        path: "/invalid",
        request: {},
        response,
      });
    expect(invalid).toThrow(/404 cannot declare error headers/);
    expect(() =>
      buildOpenApiDocument({
        document: { info: { title: "Test", version: "1" } },
        routes: [
          {
            method: "get",
            operationId: "invalidBypass",
            path: "/invalid",
            request: {},
            response: response as ResponseMap,
          },
        ],
      }),
    ).toThrow(/404 cannot declare error headers/);
  });
});

describe("response output and status categories", () => {
  it("keeps independent recursive definitions distinct and named outputs canonical", () => {
    const shared = z.string().meta({ id: "CanonicalValue" });
    const first: z.ZodType = z.lazy(() =>
      z.object({
        kind: z.literal("first"),
        next: first.optional(),
        value: shared,
      }),
    );
    const second: z.ZodType = z.lazy(() =>
      z.object({
        kind: z.literal("second"),
        next: second.optional(),
        value: shared,
      }),
    );
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "recursive",
          path: "/recursive",
          request: {},
          response: { 200: first, 201: second },
        }),
      ],
    });
    const responses = document.paths?.["/recursive"]?.get?.responses as Record<
      string,
      { content: { "application/json": { schema: { $ref: string } } } }
    >;
    const firstRef =
      responses["200"]?.content["application/json"].schema.$ref ?? "";
    const secondRef =
      responses["201"]?.content["application/json"].schema.$ref ?? "";
    expect(firstRef).not.toBe(secondRef);
    const components = document.components?.schemas as Record<string, unknown>;
    for (const [ref, kind] of [
      [firstRef, "first"],
      [secondRef, "second"],
    ] as const) {
      const { properties } = z
        .object({
          properties: z.object({
            kind: z.unknown(),
            next: z.union([
              z.object({ $ref: z.string() }),
              z.object({ allOf: z.array(z.object({ $ref: z.string() })) }),
            ]),
            value: z.unknown(),
          }),
        })
        .parse(components[ref.split("/").at(-1) ?? ""]);
      expect(properties.kind).toMatchObject({ enum: [kind] });
      expect(properties.value).toMatchObject({
        $ref: "#/components/schemas/CanonicalValue",
      });
      expect(
        "$ref" in properties.next
          ? [properties.next.$ref]
          : properties.next.allOf.map((entry) => entry.$ref),
      ).toContain(ref);
    }
    expect(components.CanonicalValue).toMatchObject({ type: "string" });

    const refs: string[] = [];
    const checkPublishedSchema = (schema: unknown): void => {
      if (typeof schema !== "object" || schema === null) return;
      for (const [key, value] of Object.entries(schema)) {
        expect(["$schema", "$defs", "definitions"]).not.toContain(key);
        if (key === "$ref") refs.push(String(value));
        else checkPublishedSchema(value);
      }
    };
    checkPublishedSchema(components);
    for (const response of Object.values(responses)) {
      checkPublishedSchema(response.content["application/json"].schema);
    }
    const componentRefs = Object.keys(components).map(
      (key) => `#/components/schemas/${key}`,
    );
    for (const ref of refs) expect(componentRefs).toContain(ref);
  });
});

describe("shared request and response components", () => {
  it("preserves reusable request references and separates shared output", () => {
    const shared = z
      .string()
      .regex(/^[A-Z]+$/)
      .transform((v) => v.toLowerCase())
      .pipe(z.string().regex(/^[a-z]+$/))
      .meta({ id: "SharedParameterValue" });
    const filter = new OpenAPIRegistry().registerParameter(
      "ReusableFilter",
      z
        .object({ value: shared })
        .openapi({ param: { in: "query", name: "filter" } }),
    );
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      registerComponents: (registry) => {
        registry.registerParameter("ReusableFilter", filter);
        registry.registerComponent("requestBodies", "ReusableBody", {
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SharedParameterValue" },
            },
          },
        });
      },
      routes: [
        defineRoute({
          method: "get",
          operationId: "parameter",
          path: "/parameter",
          request: { query: z.object({ filter }) },
          response: { 200: z.object({ value: shared }), 400: ProblemJson },
        }),
      ],
    });
    expect(document.paths?.["/parameter"]?.get?.parameters).toContainEqual({
      $ref: "#/components/parameters/ReusableFilter",
    });
    expect(document.components?.parameters?.ReusableFilter).toMatchObject({
      schema: { $ref: "#/components/schemas/ReusableFilter" },
    });
    expect(document.components?.schemas?.ReusableFilter).toMatchObject({
      properties: {
        value: { $ref: "#/components/schemas/SharedParameterValue" },
      },
    });
    expect(document.components?.requestBodies?.ReusableBody).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/SharedParameterValue" },
        },
      },
    });
    expect(document.components?.schemas?.SharedParameterValue).toMatchObject({
      pattern: "^[A-Z]+$",
    });
    expect(
      document.components?.schemas?.SharedParameterValueOutput,
    ).toMatchObject({ pattern: "^[a-z]+$" });
    expect(
      document.paths?.["/parameter"]?.get?.responses?.["200"],
    ).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              value: {
                $ref: "#/components/schemas/SharedParameterValueOutput",
              },
            },
          },
        },
      },
    });
  });

  it("keeps request defaults optional and avoids reserved output names", () => {
    const shared = z
      .object({ name: z.string().default("anonimo") })
      .meta({ id: "Shared" });
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      registerComponents: (registry) => {
        registry.registerComponent("schemas", "SharedOutput", {
          format: "uuid",
          type: "string",
        });
      },
      routes: [
        defineRoute({
          method: "post",
          operationId: "sharedDefaults",
          path: "/shared-defaults",
          request: { body: shared },
          response: { 200: shared },
        }),
      ],
    });
    const operation = document.paths?.["/shared-defaults"]?.post;
    const schemas = document.components?.schemas;
    expect(operation?.requestBody).toMatchObject({
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/Shared" } },
      },
    });
    expect(schemas?.Shared).toMatchObject({
      properties: { name: { default: "anonimo", type: "string" } },
    });
    expect(schemas?.Shared).not.toHaveProperty(
      "required",
      expect.arrayContaining(["name"]),
    );
    expect(operation?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/SharedOutput_1" },
        },
      },
    });
    expect(schemas?.SharedOutput_1).toMatchObject({
      properties: { name: { type: "string" } },
      required: ["name"],
    });
    expect(schemas?.SharedOutput).toEqual({ format: "uuid", type: "string" });
  });
});

const responseRoute = (name: string, schema: z.ZodType) =>
  defineRoute({
    method: "get",
    operationId: name,
    path: `/${name}`,
    request: {},
    response: { 200: schema },
  });

const buildResponseDocument = (
  routes: Parameters<typeof buildOpenApiDocument>[0]["routes"],
) =>
  buildOpenApiDocument({
    document: { info: { title: "Test", version: "1" } },
    routes,
  });

const jsonResponse = (schema: unknown) => ({
  content: { "application/json": { schema } },
});

describe("legacy OpenAPI response annotations", () => {
  it("preserves OpenAPI names and annotations on response bodies", () => {
    const response = z
      .object({ id: z.string().openapi({ example: "example-123" }) })
      .openapi("AnExampleResponse", { description: "An example response" });
    const document = buildResponseDocument([
      responseRoute("example", response),
    ]);

    expect(document.paths?.["/example"]?.get?.responses?.["200"]).toMatchObject(
      jsonResponse({ $ref: "#/components/schemas/AnExampleResponse" }),
    );
    expect(document.components?.schemas?.AnExampleResponse).toMatchObject({
      description: "An example response",
      properties: { id: { example: "example-123", type: "string" } },
      required: ["id"],
      type: "object",
    });
  });

  it("rewrites schema references without changing literal example values", () => {
    const example = { $ref: "#/definitions/RefPayload" };
    const child = z.string().openapi("ExampleField");
    const payload = z
      .object({ $ref: z.literal(example.$ref), example: child.optional() })
      .openapi("RefPayload", { example });
    const document = buildResponseDocument([
      responseRoute("ref-payload", payload),
    ]);

    expect(
      document.paths?.["/ref-payload"]?.get?.responses?.["200"],
    ).toMatchObject(jsonResponse({ $ref: "#/components/schemas/RefPayload" }));
    expect(document.components?.schemas).toMatchObject({
      ExampleField: { type: "string" },
      RefPayload: {
        example,
        properties: {
          $ref: { enum: [example.$ref] },
          example: { allOf: [{ $ref: "#/components/schemas/ExampleField" }] },
        },
      },
    });
  });

  it("keeps OpenAPI-annotated request and response shapes separate", () => {
    const shared = z
      .object({ name: z.string().default("anonimo") })
      .openapi("SharedLegacy", { description: "Shared schema" });
    const document = buildResponseDocument([
      defineRoute({
        method: "post",
        operationId: "sharedLegacy",
        path: "/shared-legacy",
        request: { body: shared },
        response: { 200: shared },
      }),
    ]);
    const operation = document.paths?.["/shared-legacy"]?.post;
    const schemas = document.components?.schemas;
    expect(operation?.requestBody).toMatchObject(
      jsonResponse({ $ref: "#/components/schemas/SharedLegacy" }),
    );
    expect(schemas?.SharedLegacy).toMatchObject({
      properties: { name: { default: "anonimo", type: "string" } },
    });
    expect(schemas?.SharedLegacy).not.toHaveProperty(
      "required",
      expect.arrayContaining(["name"]),
    );
    expect(operation?.responses?.["200"]).toMatchObject(
      jsonResponse({ $ref: "#/components/schemas/SharedLegacyOutput" }),
    );
    expect(schemas?.SharedLegacyOutput).toMatchObject({
      description: "Shared schema",
      properties: { name: { type: "string" } },
      required: ["name"],
    });
  });

  it("rejects different responses that claim the same component name", () => {
    const first = responseRoute(
      "first-claim",
      z.object({ id: z.string() }).openapi("ConflictingResponse"),
    );
    const second = responseRoute(
      "second-claim",
      z.object({ id: z.number() }).openapi("ConflictingResponse"),
    );
    expect(() => buildResponseDocument([first, second])).toThrow(
      /ConflictingResponse/,
    );
    expect(() => buildResponseDocument([second, first])).toThrow(
      /ConflictingResponse/,
    );
  });
});

describe("wrapped legacy response schemas", () => {
  it("preserves named wrapper and clone annotations at their use sites", () => {
    const item = z.string().openapi("Item");
    const annotated = z
      .string()
      .openapi("AnnotatedItem", { description: "legacy" })
      .meta({ description: "native" });
    const refined = z
      .string()
      .openapi("RefinedItem", { description: "Minimum length" })
      .min(3);
    const document = buildResponseDocument([
      responseRoute(
        "wrapped-items",
        z.object({
          annotated,
          defaultNullable: item.default("fallback").nullable(),
          direct: item,
          nullable: item.nullable(),
          optional: item.optional(),
          optionalNullable: item.optional().nullable(),
          readonlyNullable: item.readonly().nullable(),
          refined,
        }),
      ),
    ]);
    const itemRef = { $ref: "#/components/schemas/Item" };
    const nullableItem = {
      anyOf: expect.arrayContaining([
        { allOf: [itemRef] },
        { enum: [null], nullable: true, type: "string" },
      ]),
    };
    const response =
      document.paths?.["/wrapped-items"]?.get?.responses?.["200"];
    expect(response).toMatchObject(
      jsonResponse({
        properties: {
          annotated: {
            allOf: [{ $ref: "#/components/schemas/AnnotatedItem" }],
            description: "native",
          },
          defaultNullable: { ...nullableItem, default: "fallback" },
          direct: itemRef,
          nullable: nullableItem,
          optional: { allOf: [itemRef] },
          optionalNullable: nullableItem,
          readonlyNullable: { ...nullableItem, readOnly: true },
          refined: {
            allOf: [{ $ref: "#/components/schemas/RefinedItem" }],
            minLength: 3,
          },
        },
        required: expect.arrayContaining(["direct"]),
      }),
    );
    for (const field of ["optional", "optionalNullable"]) {
      expect(response).not.toMatchObject(
        jsonResponse({ required: expect.arrayContaining([field]) }),
      );
    }
    const schemas = document.components?.schemas;
    expect(schemas).toMatchObject({
      AnnotatedItem: { description: "legacy", type: "string" },
      RefinedItem: { description: "Minimum length", type: "string" },
    });
    expect(schemas?.Item).toEqual({ type: "string" });
    expect(schemas?.RefinedItem).not.toHaveProperty("minLength");
  });
});

describe("legacy recursive response schemas", () => {
  const prefix = "#/components/schemas/";
  const ref = z.object({
    $ref: z
      .string()
      .startsWith(prefix)
      .min(prefix.length + 1),
  });
  const shape = (items: { $ref: string }) => ({
    properties: {
      children: { items, type: "array" },
      label: { type: "string" },
    },
    required: ["children", "label"],
    type: "object",
  });
  const schemaPath = ["content", "application/json", "schema"];
  const bareRef = ref.strict();
  const alias = z.union([
    bareRef,
    z.strictObject({ allOf: z.tuple([bareRef]) }),
  ]);
  const resolve = (
    start: { $ref: string },
    components: Record<string, unknown> | undefined,
  ) => {
    const visited = new Set<string>();
    let current = start;
    while (true) {
      const component = current.$ref.slice(prefix.length);
      strictEqual(/^[A-Za-z0-9._-]+$/.test(component), true);
      strictEqual(visited.has(component), false, `Alias cycle at ${component}`);
      visited.add(component);
      strictEqual(
        components && Object.hasOwn(components, component),
        true,
        `Missing schema component: ${component}`,
      );
      const schema = components?.[component];
      const link = alias.safeParse(schema);
      if (!link.success) {
        return { ref: current, schema };
      }
      current = "$ref" in link.data ? link.data : link.data.allOf[0];
    }
  };

  it("resolves repeated and public recursive response references", () => {
    const child: z.ZodType = z.lazy(() =>
      z.object({ children: z.array(child), label: z.string() }),
    );
    const repeated = z.object({ root: child }).openapi("RecursiveResponse");
    const node: z.ZodType = z.lazy(() =>
      z.object({ children: z.array(node), label: z.string() }),
    );
    const namedNode = node.openapi("Node");
    const directNode: z.ZodType = z
      .lazy(() =>
        z.object({ children: z.array(directNode), label: z.string() }),
      )
      .openapi("DirectNode");
    const description = "A recursively composed node";
    const anonymous: z.ZodType = z.lazy(() => target);
    const composed: z.ZodType = z
      .lazy(() => target)
      .openapi("ComposedNode", { description });
    const target = z.object({
      children: z.array(composed),
      label: z.string(),
      self: anonymous.optional(),
    });
    const document = buildResponseDocument([
      responseRoute("first-tree", repeated),
      responseRoute("second-tree", repeated),
      responseRoute("named-node", namedNode),
      responseRoute("direct-node", directNode),
      responseRoute("first-composed-node", composed),
      responseRoute("second-composed-node", composed),
    ]);
    const schemas = document.components?.schemas;
    for (const [path, name] of Object.entries({
      "/direct-node": "DirectNode",
      "/first-composed-node": "ComposedNode",
      "/first-tree": "RecursiveResponse",
      "/named-node": "Node",
      "/second-composed-node": "ComposedNode",
      "/second-tree": "RecursiveResponse",
    })) {
      expect(document.paths?.[path]?.get?.responses?.["200"]).toHaveProperty(
        schemaPath,
        { $ref: `${prefix}${name}` },
      );
    }
    const {
      properties: { root },
    } = z
      .object({ properties: z.object({ root: ref }) })
      .parse(schemas?.RecursiveResponse);
    expect(schemas?.RecursiveResponse).toEqual({
      properties: { root },
      required: ["root"],
      type: "object",
    });
    expect(schemas?.[root.$ref.slice(prefix.length)]).toEqual(shape(root));

    for (const name of ["Node", "DirectNode"]) {
      const nodeRef = { $ref: `${prefix}${name}` };
      expect(resolve(nodeRef, schemas).schema).toEqual(shape(nodeRef));
    }

    const composedRef = { $ref: `${prefix}ComposedNode` };
    const {
      allOf: [targetRef],
    } = z
      .strictObject({
        allOf: z.tuple([bareRef]),
        description: z.literal(description),
      })
      .parse(schemas?.ComposedNode);
    const resolved = resolve(targetRef, schemas);
    const concrete = shape(composedRef);
    expect(resolved.schema).toEqual({
      ...concrete,
      properties: {
        ...concrete.properties,
        self: { allOf: [resolved.ref] },
      },
    });
  });

  it("reuses equivalent recursive response components and rejects conflicts", () => {
    const makeSharedNode = (label: z.ZodType) => {
      const original: z.ZodType = z.lazy(() => sharedShape);
      const sharedShape = z.object({ children: z.array(original), label });
      return original.openapi("SharedNode");
    };
    const shared = buildResponseDocument([
      responseRoute("first-shared-node", makeSharedNode(z.string())),
      responseRoute("second-shared-node", makeSharedNode(z.string())),
    ]);
    const sharedRef = { $ref: `${prefix}SharedNode` };
    for (const path of ["/first-shared-node", "/second-shared-node"]) {
      expect(shared.paths?.[path]?.get?.responses?.["200"]).toHaveProperty(
        schemaPath,
        sharedRef,
      );
    }
    expect(resolve(sharedRef, shared.components?.schemas).schema).toEqual(
      shape(sharedRef),
    );
    expect(() =>
      buildResponseDocument([
        responseRoute("first-shared-node", makeSharedNode(z.string())),
        responseRoute("second-shared-node", makeSharedNode(z.number())),
      ]),
    ).toThrow('conflicting response component "SharedNode"');
  });
});

describe("output and redirect category regressions", () => {
  it("generates quoted numeric statuses and rejects quoted invalid redirects", () => {
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "quoted",
          path: "/quoted",
          request: {},
          response: {
            "200": z.string(),
            "302": { description: "Moved", redirect: true },
          },
        }),
      ],
    });
    expect(document.paths?.["/quoted"]?.get?.responses).toMatchObject({
      "200": {
        content: { "application/json": { schema: { type: "string" } } },
      },
      "302": {
        headers: {
          location: {
            required: true,
            schema: { minLength: 1, type: "string" },
          },
        },
      },
    });
    expect(() =>
      buildOpenApiDocument({
        document: { info: { title: "Test", version: "1" } },
        routes: [
          {
            method: "get",
            operationId: "invalidQuoted",
            path: "/invalid-quoted",
            request: {},
            response: { "200": z.string(), "302": z.string() } as ResponseMap,
          },
        ],
      }),
    ).toThrow(/redirect status category/);
  });

  it("shares transformed output components between body and headers without probing async optionality", () => {
    const shared = z
      .string()
      .regex(/^[A-Z]+$/)
      .transform((v) => v.toLowerCase())
      .pipe(z.string().regex(/^[a-z]+$/))
      .meta({ id: "LowercaseValue" });
    const optional = z
      .string()
      .optional()
      .transform(async (v) => v?.toLowerCase())
      .pipe(
        z
          .string()
          .regex(/^[a-z]+$/)
          .optional(),
      )
      .meta({ id: "OptionalValue" });
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "post",
          operationId: "sharedOutput",
          path: "/shared-output",
          request: {
            body: z
              .object({
                input: z
                  .string()
                  .min(7)
                  .transform((v) => v.length),
                shared,
              })
              .meta({ id: "InputEnvelope" }),
          },
          response: {
            200: {
              headers: z.object({ "x-optional": optional, "x-value": shared }),
              schema: z.object({ optional, value: shared }),
            },
            400: ProblemJson,
          },
        }),
      ],
    });
    const operation = document.paths?.["/shared-output"]?.post;
    expect(operation?.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/InputEnvelope" },
        },
      },
    });
    expect(document.components?.schemas?.InputEnvelope).toMatchObject({
      properties: {
        input: { minLength: 7, type: "string" },
        shared: { $ref: "#/components/schemas/LowercaseValue" },
      },
    });
    expect(document.components?.schemas?.LowercaseValue).toMatchObject({
      pattern: "^[A-Z]+$",
      type: "string",
    });
    expect(operation?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              optional: { $ref: "#/components/schemas/OptionalValue" },
              value: { $ref: "#/components/schemas/LowercaseValueOutput" },
            },
            required: ["value"],
          },
        },
      },
      headers: {
        "x-optional": {
          required: false,
          schema: { $ref: "#/components/schemas/OptionalValue" },
        },
        "x-value": {
          required: true,
          schema: { $ref: "#/components/schemas/LowercaseValueOutput" },
        },
      },
    });
    expect(document.components?.schemas?.LowercaseValueOutput).toMatchObject({
      pattern: "^[a-z]+$",
      type: "string",
    });
    expect(document.components?.schemas?.OptionalValue).toMatchObject({
      pattern: "^[a-z]+$",
      type: "string",
    });
    expect(operation?.responses?.["400"]).toMatchObject({
      content: {
        "application/problem+json": {
          schema: { $ref: "#/components/schemas/ProblemDetails" },
        },
      },
    });
  });

  it("rejects redirect category mismatches when types are bypassed", () => {
    const responses: ResponseMap[] = [
      { 200: z.string(), 302: z.string() },
      { 200: { description: "Moved", redirect: true } },
      { 304: { description: "Moved", redirect: true } },
    ];
    for (const response of responses) {
      expect(() =>
        buildOpenApiDocument({
          document: { info: { title: "Test", version: "1" } },
          routes: [
            {
              method: "get",
              operationId: "invalidCategory",
              path: "/invalid-category",
              request: {},
              response,
            },
          ],
        }),
      ).toThrow(/must match its redirect status category/);
    }
  });

  it("rejects opaque body output transforms rather than documenting input", () => {
    const contract = defineRoute({
      method: "get",
      operationId: "opaqueBody",
      path: "/opaque-body",
      request: {},
      response: {
        200: z.object({ value: z.string().transform((v) => v.length) }),
      },
    });
    expect(() =>
      buildOpenApiDocument({
        document: { info: { title: "Test", version: "1" } },
        routes: [contract],
      }),
    ).toThrow(
      /Cannot document output body for opaqueBody \(200\).*Transforms cannot be represented/,
    );
  });
});

describe("OpenAPI 3.0 response output", () => {
  it("emits OpenAPI 3.0 constraints and omits selected response defaults", () => {
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "get",
          operationId: "responseDialect",
          path: "/response-dialect",
          request: {},
          response: {
            200: z.object({
              exclusive: z.number().gt(1).lt(10),
              explicitMax: z.int().max(Number.MAX_SAFE_INTEGER),
              explicitPattern: z.uuid().regex(z.core.regexes.uuid()),
              formatted: z.uuid(),
              integer: z.int().min(0),
              nested: z.object({ key: z.string() }),
              nullable: z.string().nullable(),
              open: z
                .looseObject({ key: z.string() })
                .meta({ additionalProperties: true }),
              status: z.literal("accepted"),
              strict: z.strictObject({ key: z.string() }),
              versioned: z.uuidv4(),
            }),
          },
        }),
      ],
    });
    const response = document.paths?.["/response-dialect"]?.get?.responses?.[
      "200"
    ] as { content: { "application/json": { schema: unknown } } };
    const { properties } = z
      .object({ properties: z.record(z.string(), z.unknown()) })
      .parse(response.content["application/json"].schema);
    expect(properties.status).toMatchObject({
      enum: ["accepted"],
      type: "string",
    });
    expect(properties.status).not.toHaveProperty("const");
    expect(properties.exclusive).toMatchObject({
      exclusiveMaximum: true,
      exclusiveMinimum: true,
      maximum: 10,
      minimum: 1,
      type: "number",
    });
    expect(properties.nullable).toMatchObject({
      nullable: true,
      type: "string",
    });
    expect(properties.nested).toHaveProperty("type", "object");
    expect(properties.nested).not.toHaveProperty("additionalProperties");
    expect(properties.open).not.toHaveProperty("additionalProperties");
    expect(properties.strict).toHaveProperty("additionalProperties", false);
    expect(properties.integer).toMatchObject({ minimum: 0, type: "integer" });
    expect(properties.integer).not.toHaveProperty("maximum");
    expect(properties.explicitMax).toHaveProperty(
      "maximum",
      Number.MAX_SAFE_INTEGER,
    );
    expect(properties.formatted).toHaveProperty("format", "uuid");
    expect(properties.formatted).not.toHaveProperty("pattern");
    expect(properties.versioned).toHaveProperty(
      "pattern",
      z.core.regexes.uuid(4).source,
    );
    expect(properties.explicitPattern).toMatchObject({
      allOf: expect.arrayContaining([
        { pattern: z.core.regexes.uuid().source, type: "string" },
      ]),
    });
  });
});

describe("transformed response output", () => {
  it("preserves shared input names and documents async transformed outputs without executing them", () => {
    const shared = z
      .string()
      .regex(/^[0-9A-F-]+$/)
      .transform((value) => value.toLowerCase())
      .pipe(z.string().uuid())
      .meta({ description: "Shared output", id: "CompactShared" });
    const asyncOutput = z
      .string()
      .transform(async (): Promise<{ id: string; size: number }> => {
        throw new Error("decoder must not execute during documentation");
      })
      .pipe(z.object({ id: z.uuid(), size: z.number().int().max(100) }));
    const document = buildOpenApiDocument({
      document: { info: { title: "Test", version: "1" } },
      routes: [
        defineRoute({
          method: "post",
          operationId: "compactShared",
          path: "/compact-shared",
          request: { body: z.object({ value: shared }) },
          response: {
            200: {
              headers: z.object({ "x-value": shared }),
              schema: z.object({ nested: asyncOutput, value: shared }),
            },
          },
        }),
      ],
    });
    const operation = document.paths?.["/compact-shared"]?.post;
    expect(operation?.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              value: { $ref: "#/components/schemas/CompactShared" },
            },
          },
        },
      },
    });
    expect(document.components?.schemas?.CompactShared).toMatchObject({
      pattern: "^[0-9A-F-]+$",
      type: "string",
    });
    expect(document.components?.schemas?.CompactSharedOutput).toMatchObject({
      description: "Shared output",
      format: "uuid",
      type: "string",
    });
    expect(operation?.responses?.["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              nested: {
                properties: {
                  id: { format: "uuid", type: "string" },
                  size: { maximum: 100, type: "integer" },
                },
                type: "object",
              },
              value: { $ref: "#/components/schemas/CompactSharedOutput" },
            },
          },
        },
      },
      headers: {
        "x-value": {
          schema: { $ref: "#/components/schemas/CompactSharedOutput" },
        },
      },
    });
  });
});
