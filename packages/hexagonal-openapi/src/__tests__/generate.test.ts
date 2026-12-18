import { defineRoute, ProblemJson } from "@pagopa/hexagonal-core/adapters";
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
});
