import type {
  Logger,
  LogProperties,
} from "@pagopa/hexagonal-core/domain/ports";
import type { InjectOptions, LightMyRequestResponse } from "fastify";

import { noopLogger } from "@pagopa/hexagonal-core/adapters/logger";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../../../createApp.js";

const ID = "11111111-1111-4111-8111-111111111111";

const expectProblemJson = (
  res: LightMyRequestResponse,
  statusCode: number,
): void => {
  expect(res.statusCode).toBe(statusCode);
  expect(String(res.headers["content-type"])).toContain(
    "application/problem+json",
  );
};

describe("createApp telemetry", () => {
  it("accepts telemetry test requests with the default logger", async () => {
    const { server } = createApp();
    try {
      const response = await server.inject({
        method: "POST",
        url: "/_test/telemetry",
      });
      expect(response.statusCode).toBe(202);
      expect(
        response.json<{ telemetryTestId: string }>().telemetryTestId,
      ).toBeTruthy();
    } finally {
      await server.close();
    }
  });

  it("emits every telemetry type with the same test ID", async () => {
    const child = {
      ...noopLogger,
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      trackEvent: vi.fn(),
      trackException: vi.fn(),
      trackUnsampledEvent: vi.fn(),
      warn: vi.fn(),
    };
    const withContext = vi.fn(() => child);
    const { server } = createApp({ ...noopLogger, with: withContext });

    try {
      const response = await server.inject({
        method: "POST",
        url: "/_test/telemetry",
      });
      const { telemetryTestId } = response.json<{ telemetryTestId: string }>();

      expect(response.statusCode).toBe(202);
      expect(telemetryTestId).toBeTruthy();
      expect(withContext).toHaveBeenLastCalledWith({ telemetryTestId });
      expect(child.debug).toHaveBeenCalledExactlyOnceWith(
        "Telemetry test: debug",
      );
      expect(child.info).toHaveBeenCalledExactlyOnceWith(
        "Telemetry test: info",
      );
      expect(child.warn).toHaveBeenCalledExactlyOnceWith(
        "Telemetry test: warn",
      );
      expect(child.error).toHaveBeenCalledExactlyOnceWith(
        "Telemetry test: error",
      );
      expect(child.trackEvent).toHaveBeenCalledExactlyOnceWith({
        name: "TelemetryTestEvent",
      });
      expect(child.trackUnsampledEvent).toHaveBeenCalledExactlyOnceWith({
        name: "TelemetryTestUnsampledEvent",
      });
      expect(child.trackException).toHaveBeenCalledExactlyOnceWith({
        error: new Error("Telemetry test: exception"),
      });
    } finally {
      await server.close();
    }
  });

  it("logs a rejected request with its component and stage", async () => {
    const debug = vi.fn<Logger["debug"]>();
    const makeLogger = (context: LogProperties): Logger => ({
      ...noopLogger,
      debug: (message, properties) =>
        debug(message, { ...context, ...properties }),
      with: (added) => makeLogger({ ...context, ...added }),
    });
    const { server } = createApp(makeLogger({}));

    try {
      const response = await server.inject({
        method: "GET",
        url: `/api/v1/widgets/${ID}/access`,
      });

      expectProblemJson(response, 401);
      expect(debug).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("AuthenticationError"),
        {
          component: "getWidgetAccess",
          errorKind: "AuthenticationError",
          middleware: "authenticateRequest",
          stage: "middleware",
        },
      );
    } finally {
      await server.close();
    }
  });
});

describe("createApp routes", () => {
  const routes = [
    { method: "GET", url: "/api/v1/widgets" },
    { method: "GET", url: `/api/v1/widgets/${ID}` },
    {
      method: "PUT",
      payload: { name: "x" },
      url: `/api/v1/widgets/${ID}`,
    },
    { method: "PATCH", payload: {}, url: `/api/v1/widgets/${ID}` },
    { method: "DELETE", url: `/api/v1/widgets/${ID}` },
    {
      headers: { "x-request-id": "req-1" },
      method: "GET",
      url: `/api/v1/widgets/${ID}/audit`,
    },
  ] satisfies readonly InjectOptions[];

  it.each(routes)(
    "mounts $method $url and maps the not implemented use case to 500",
    async (request) => {
      const { server } = createApp();

      try {
        const res = await server.inject(request);

        expectProblemJson(res, 500);
        expect(res.json().title).toBe("Internal Server Error");
        expect(res.json().type).toBe(
          "https://example.pagopa.it/problems/generic-error",
        );
      } finally {
        await server.close();
      }
    },
  );

  it("applies the shared problem type base URL to adapter errors", async () => {
    const { server } = createApp();

    try {
      const validationResponse = await server.inject({
        method: "GET",
        url: "/api/v1/widgets/not-a-uuid",
      });
      const authenticationResponse = await server.inject({
        method: "GET",
        url: `/api/v1/widgets/${ID}/authenticated-summary`,
      });

      expectProblemJson(validationResponse, 400);
      expect(validationResponse.json().type).toBe(
        "https://example.pagopa.it/problems/validation-error",
      );
      expectProblemJson(authenticationResponse, 401);
      expect(authenticationResponse.json().type).toBe(
        "https://example.pagopa.it/problems/authentication-error",
      );
    } finally {
      await server.close();
    }
  });

  it("maps a duplicate widget to its custom problem type", async () => {
    const { server } = createApp();

    try {
      const res = await server.inject({
        method: "POST",
        payload: { name: "Existing widget" },
        url: "/api/v1/widgets",
      });

      expectProblemJson(res, 409);
      expect(res.json().title).toBe("Conflict");
      expect(res.json().type).toMatch(/\/widget-already-exists$/);
    } finally {
      await server.close();
    }
  });

  it("returns 404 for unknown routes", async () => {
    const { server } = createApp();

    try {
      const res = await server.inject({ method: "GET", url: "/nope" });

      expect(res.statusCode).toBe(404);
    } finally {
      await server.close();
    }
  });
});

describe("createApp fiscal code", () => {
  const fiscalCodeUrl = "/api/v1/examples/fiscal-code/validate";

  it.each(["RSSMRA85T10A562S", "RSSMRAURTMLARSNZ"])(
    "returns the validated fiscal code %s unchanged",
    async (fiscalCode) => {
      const { server } = createApp();
      const payload = { fiscalCode };

      try {
        const response = await server.inject({
          method: "POST",
          payload,
          url: fiscalCodeUrl,
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toStrictEqual(payload);
      } finally {
        await server.close();
      }
    },
  );

  it.each([
    { fiscalCode: "rssmra85t10a562s" },
    { fiscalCode: "RSSMRA85t10A562S" },
    {},
    undefined,
  ])("rejects invalid fiscal code payload %j", async (payload) => {
    const { server } = createApp();

    try {
      const response = await server.inject({
        method: "POST",
        ...(payload === undefined ? {} : { payload }),
        url: fiscalCodeUrl,
      });

      expect(response.statusCode).toBe(400);
      expect(String(response.headers["content-type"])).toContain(
        "application/problem+json",
      );
    } finally {
      await server.close();
    }
  });
});

describe("createApp success routes", () => {
  const successRoutes = [
    {
      expectedStatus: 200,
      method: "GET",
      url: `/api/v1/widgets/${ID}/summary`,
    },
    {
      expectedStatus: 202,
      method: "POST",
      url: `/api/v1/widgets/${ID}/refresh`,
    },
    {
      expectedStatus: 204,
      method: "POST",
      url: `/api/v1/widgets/${ID}/archive`,
    },
  ] as const;

  it.each(successRoutes)(
    "mounts $method $url and returns $expectedStatus from the implemented use case",
    async ({ expectedStatus, method, url }) => {
      const { server } = createApp();

      try {
        const res = await server.inject({ method, url });

        expect(res.statusCode).toBe(expectedStatus);
      } finally {
        await server.close();
      }
    },
  );
});
