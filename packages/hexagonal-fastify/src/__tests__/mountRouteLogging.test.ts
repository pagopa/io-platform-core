import type { Logger } from "@pagopa/hexagonal-core/domain/ports";

import {
  defineRoute,
  type EmptyHttpMiddlewareContext,
  type HttpRequestMiddleware,
  ProblemJson,
} from "@pagopa/hexagonal-core/adapters";
import { noopLogger } from "@pagopa/hexagonal-core/adapters/logger";
import {
  AuthenticationError,
  type BaseError,
  ConflictError,
  GenericError,
} from "@pagopa/hexagonal-core/domain/errors";
import Fastify, {
  type InjectOptions,
  type onRequestAsyncHookHandler,
} from "fastify";
import { err, ok, type Result } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { mountFastifyRoute } from "../mountRoute.js";

const SECRET = "RSSMRA80A01H501U";

const makeSpyLogger = () => {
  const debug = vi.fn<Logger["debug"]>();
  const trackException = vi.fn<Logger["trackException"]>();
  const warn = vi.fn<Logger["warn"]>();
  const withContext = vi.fn<Logger["with"]>(() => ({
    ...noopLogger,
    debug,
    trackException,
    warn,
  }));
  return {
    debug,
    logger: { ...noopLogger, with: withContext },
    trackException,
    warn,
    withContext,
  };
};

const contract = defineRoute({
  method: "post",
  path: "/items",
  request: { body: z.object({ id: z.string() }) },
  response: {
    200: {
      headers: z.object({ "x-count": z.number() }),
      schema: z.object({ id: z.string().max(3) }),
    },
    400: ProblemJson,
    401: ProblemJson,
    500: ProblemJson,
  },
});

interface RouteOptions {
  authenticated?: boolean;
  onRequest?: onRequestAsyncHookHandler;
  /** Returned as is, to let tests bypass the compile-time response checks. */
  outputMapper?: () => unknown;
  serializerFailure?: Error;
  useCase?: () => Promise<Result<unknown, BaseError>>;
}

const validResponse = {
  body: { id: "1" },
  headers: { "x-count": 1 },
  status: 200,
};

const send = async (
  options: RouteOptions,
  request: InjectOptions,
  logger?: Logger,
) => {
  const app = Fastify();
  const { onRequest, serializerFailure } = options;
  if (onRequest) app.addHook("onRequest", onRequest);
  if (serializerFailure) {
    app.setSerializerCompiler(() => () => {
      throw serializerFailure;
    });
    app.addHook("onRoute", (route) => {
      route.schema = { response: { 200: {} } };
    });
  }
  const authenticate: HttpRequestMiddleware<
    EmptyHttpMiddlewareContext,
    EmptyHttpMiddlewareContext,
    AuthenticationError
  > = async () =>
    options.authenticated === false ? err(new AuthenticationError()) : ok({});
  mountFastifyRoute(app, {
    contract,
    inputMapper: (req) => req.body,
    logger,
    middlewares: [authenticate],
    outputMapper: () =>
      (options.outputMapper?.() ?? validResponse) as typeof validResponse & {
        status: 200;
      },
    useCase: (options.useCase ?? (async () => ok({}))) as () => Promise<
      Result<unknown, GenericError>
    >,
  });
  try {
    const { body, headers, statusCode } = await app.inject({
      method: "POST",
      url: "/items",
      ...request,
    });
    return { body, contentType: headers["content-type"], statusCode };
  } finally {
    await app.close();
  }
};

const validRequest: InjectOptions = { payload: { id: "1" } };
const json = { "content-type": "application/json" };

/** Sends the request with and without a logger, checking the response matches. */
const sendLogged = async (options: RouteOptions, request = validRequest) => {
  const spies = makeSpyLogger();
  const response = await send(options, request, spies.logger);
  expect(response).toEqual(await send(options, request));
  return { ...spies, response };
};

describe("mountFastifyRoute stage logging", () => {
  it("does not log a successful request", async () => {
    const { response, withContext } = await sendLogged({});

    expect(response.statusCode).toBe(200);
    expect(withContext).not.toHaveBeenCalled();
  });

  it.each([
    {
      context: { middleware: "authenticate", stage: "middleware" },
      errorKind: "AuthenticationError",
      level: "debug",
      options: { authenticated: false },
      request: validRequest,
      status: 401,
      summary: {},
    },
    {
      context: { stage: "request-validation" },
      errorKind: "ValidationError",
      level: "warn",
      options: {},
      request: { payload: {} },
      status: 400,
      summary: { issueCount: 1, issues: "body: invalid_type" },
    },
  ] as const)(
    "logs a $status from $context.stage once at $level",
    async ({
      context,
      errorKind,
      level,
      options,
      request,
      status,
      summary,
    }) => {
      const { response, trackException, withContext, ...levels } =
        await sendLogged(options, request);

      expect(response.statusCode).toBe(status);
      expect(withContext).toHaveBeenCalledExactlyOnceWith(context);
      expect(levels[level]).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(errorKind),
        { errorKind, ...summary },
      );
      expect(trackException).not.toHaveBeenCalled();
    },
  );
});

describe("mountFastifyRoute logging of schema issues", () => {
  const counters = z.record(z.string(), z.number());
  const customCode = z.unknown().superRefine((_value, context) => {
    context.issues.push({
      code: SECRET as "custom",
      input: undefined,
      message: "rejected",
    });
  });

  it.each([
    {
      body: { [SECRET]: "x" },
      label: "a request record",
      request: counters,
      response: counters,
    },
    {
      body: { [SECRET]: 1 },
      label: "a request strict object",
      request: z.strictObject({}),
      response: counters,
    },
    {
      body: { [SECRET]: "x" },
      label: "a response record",
      request: z.unknown(),
      response: counters,
    },
    {
      body: {},
      label: "a request custom issue code",
      request: customCode,
      response: counters,
    },
    {
      body: {},
      label: "a response custom issue code",
      request: z.unknown(),
      response: customCode as unknown as typeof counters,
    },
  ])("does not log data from $label", async ({ body, request, response }) => {
    const spies = makeSpyLogger();
    const app = Fastify();
    mountFastifyRoute(app, {
      contract: defineRoute({
        method: "post",
        path: "/counters",
        request: { body: request as z.ZodType },
        response: { 200: response, 400: ProblemJson },
      }),
      inputMapper: () => ({}),
      logger: spies.logger,
      useCase: async () => ok(body as unknown as Record<string, number>),
    });

    await app.inject({ method: "POST", payload: body, url: "/counters" });
    await app.close();

    const logged = [
      ...spies.withContext.mock.calls,
      ...spies.warn.mock.calls,
      ...spies.trackException.mock.calls.map(([{ error, properties }]) => [
        error.message,
        properties,
      ]),
    ];
    expect(logged).toHaveLength(2);
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });
});

describe("mountFastifyRoute output-mapper logging", () => {
  it("tracks the original exception thrown by the mapper", async () => {
    const thrown = new Error("mapper exploded");
    const { response, trackException, withContext } = await sendLogged({
      outputMapper: () => {
        throw thrown;
      },
    });

    expect(response.statusCode).toBe(500);
    expect(withContext).toHaveBeenCalledExactlyOnceWith({
      stage: "output-mapper",
    });
    expect(trackException).toHaveBeenCalledExactlyOnceWith({ error: thrown });
  });

  it.each([
    {
      details: { reason: "invalid-mapper-result" },
      output: "not-an-object",
    },
    {
      details: { reason: "undeclared-status" },
      output: { ...validResponse, status: 201 },
    },
    { details: { reason: "missing-body" }, output: { status: 200 } },
    {
      details: {
        issueCount: 1,
        issues: "too_big",
        reason: "body-schema-mismatch",
      },
      output: { ...validResponse, body: { id: SECRET } },
    },
    {
      details: {
        issueCount: 1,
        issues: "invalid_type",
        reason: "headers-schema-mismatch",
      },
      output: { ...validResponse, headers: { "x-count": SECRET } },
    },
    {
      details: { reason: "invalid-headers" },
      output: { ...validResponse, headers: { "x-other": SECRET } },
    },
  ])(
    "reports $details.reason without the rejected value",
    async ({ details, output }) => {
      const { response, trackException, withContext } = await sendLogged({
        outputMapper: () => output,
      });

      expect(response.statusCode).toBe(500);
      expect(withContext).toHaveBeenCalledExactlyOnceWith({
        ...details,
        stage: "output-mapper",
      });
      expect(trackException).toHaveBeenCalledExactlyOnceWith({
        error: expect.any(GenericError),
        properties: { errorKind: "GenericError" },
      });
      expect(trackException.mock.calls[0]?.[0].error.message).not.toContain(
        SECRET,
      );
    },
  );
});

describe("mountFastifyRoute http-adapter logging", () => {
  it.each([
    {
      errorCode: "FST_ERR_CTP_INVALID_JSON_BODY",
      request: { headers: json, payload: `{"id": ${SECRET}` },
      statusCode: 400,
    },
    {
      errorCode: "FST_ERR_CTP_INVALID_MEDIA_TYPE",
      request: { headers: { "content-type": "foo/bar" }, payload: SECRET },
      statusCode: 415,
    },
  ])(
    "logs $errorCode as a warning without the request body",
    async ({ errorCode, request, statusCode }) => {
      const { response, trackException, warn, withContext } = await sendLogged(
        {},
        request,
      );

      expect(response.statusCode).toBe(statusCode);
      expect(withContext).toHaveBeenCalledExactlyOnceWith({
        stage: "http-adapter",
      });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `Request rejected by Fastify: ${errorCode}`,
        { errorCode, statusCode },
      );
      expect(trackException).not.toHaveBeenCalled();
    },
  );

  it("logs a hook rejection using the status set on the reply", async () => {
    const { response, trackException, warn } = await sendLogged({
      onRequest: async (_request, reply) =>
        reply.code(401).send(new Error(`denied for ${SECRET}`)),
    });

    expect(response.statusCode).toBe(401);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "Request rejected by Fastify: Error",
      { errorCode: "Error", statusCode: 401 },
    );
    expect(trackException).not.toHaveBeenCalled();
  });

  it("tracks an exception thrown by a Fastify hook", async () => {
    const thrown = new Error("hook exploded");
    const { response, trackException, withContext } = await sendLogged({
      onRequest: async () => {
        throw thrown;
      },
    });

    expect(response.statusCode).toBe(500);
    expect(withContext).toHaveBeenCalledExactlyOnceWith({
      stage: "http-adapter",
    });
    expect(trackException).toHaveBeenCalledExactlyOnceWith({ error: thrown });
  });

  it("tracks a response serialization failure", async () => {
    const thrown = new Error("serializer exploded");
    const { response, trackException, withContext } = await sendLogged({
      serializerFailure: thrown,
    });

    expect(response.statusCode).toBe(500);
    expect(withContext).toHaveBeenCalledExactlyOnceWith({
      stage: "http-adapter",
    });
    expect(trackException).toHaveBeenCalledExactlyOnceWith({ error: thrown });
  });

  it("tracks an error status missing from the contract, besides the original error", async () => {
    const { response, trackException, warn, withContext } = await sendLogged({
      useCase: async () => err(new ConflictError()),
    });

    expect(response.statusCode).toBe(500);
    expect(withContext.mock.calls).toEqual([
      [{ stage: "use-case" }],
      [
        {
          originalErrorKind: "ConflictError",
          reason: "error-contract-mismatch",
          stage: "http-adapter",
        },
      ],
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(trackException).toHaveBeenCalledExactlyOnceWith({
      error: expect.objectContaining({
        message: expect.stringContaining("409"),
      }),
      properties: { errorKind: "GenericError" },
    });
  });

  it("tracks a declared 500 schema that rejects the mapped error", async () => {
    const { logger, trackException, withContext } = makeSpyLogger();
    const app = Fastify();
    mountFastifyRoute(app, {
      contract: defineRoute({
        method: "get",
        path: "/strict-500",
        request: {},
        response: { 200: z.object({}), 500: ProblemJson.refine(() => false) },
      }),
      inputMapper: () => ({}),
      logger,
      useCase: async () => err(new GenericError("db down")),
    });

    const response = await app.inject({ method: "GET", url: "/strict-500" });
    await app.close();

    expect(response.statusCode).toBe(500);
    expect(withContext.mock.calls).toEqual([
      [{ stage: "use-case" }],
      [
        {
          originalErrorKind: "GenericError",
          reason: "error-contract-mismatch",
          stage: "http-adapter",
        },
      ],
    ]);
    expect(trackException).toHaveBeenCalledTimes(2);
  });

  it("does not report the contract fallback of an undeclared 500", async () => {
    const { logger, trackException, withContext } = makeSpyLogger();
    const app = Fastify();
    mountFastifyRoute(app, {
      contract: defineRoute({
        method: "get",
        path: "/no-500",
        request: {},
        response: { 200: z.object({}) },
      }),
      inputMapper: () => {
        throw new Error("boom");
      },
      logger,
      useCase: async () => ok({}),
    });

    const response = await app.inject({ method: "GET", url: "/no-500" });
    await app.close();

    expect(response.statusCode).toBe(500);
    expect(withContext).toHaveBeenCalledExactlyOnceWith({
      stage: "input-mapper",
    });
    expect(trackException).toHaveBeenCalledTimes(1);
  });
});
