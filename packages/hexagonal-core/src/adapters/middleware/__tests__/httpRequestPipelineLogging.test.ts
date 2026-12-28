import { err, ok, type Result } from "neverthrow";
import { describe, expect, it, vi } from "vitest";

import type { Logger } from "../../../domain/ports/outbound/index.js";
import type { EmptyHttpMiddlewareContext } from "../index.js";

import {
  AuthenticationError,
  type BaseError,
  ConflictError,
  ForbiddenError,
  GenericError,
  NotFoundError,
  TooManyRequestsError,
  ValidationError,
} from "../../../domain/errors/index.js";
import { noopLogger } from "../../logger/index.js";
import {
  executeHttpMiddlewareSequence,
  executeHttpRequestPipeline,
  type HttpRequestMiddleware,
} from "../index.js";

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

const makeStages = () => {
  const authenticate: HttpRequestMiddleware<
    EmptyHttpMiddlewareContext,
    { actorId: string },
    AuthenticationError
  > = async () => ok({ actorId: "actor-1" });

  return {
    inputMapper: (input: { id: string }) => input,
    middleware: authenticate,
    useCase: async (input: {
      id: string;
    }): Promise<Result<{ id: string }, BaseError>> => ok(input),
    validator: async (): Promise<Result<{ id: string }, ValidationError>> =>
      ok({ id: "1" }),
  };
};

type Stages = ReturnType<typeof makeStages>;

const run = (overrides: Partial<Stages>, logger?: Logger) => {
  const { inputMapper, middleware, useCase, validator } = {
    ...makeStages(),
    ...overrides,
  };
  return executeHttpRequestPipeline(
    {},
    validator,
    inputMapper,
    useCase,
    [middleware] as const,
    logger,
  );
};

const thrown = new Error("boom");
const reject = async () => {
  throw thrown;
};

describe("executeHttpRequestPipeline logging", () => {
  it("does not log a successful request", async () => {
    const { logger, withContext } = makeSpyLogger();

    const result = await run({}, logger);

    expect(result.isOk()).toBe(true);
    expect(withContext).not.toHaveBeenCalled();
  });

  const conflictError = new ConflictError();
  const validationError = new ValidationError("[path.id]: Required");
  const notFoundError = new NotFoundError("User", "1");

  it.each<{ context: object; error: BaseError; overrides: Partial<Stages> }>([
    {
      context: { middleware: "authenticate", stage: "middleware" },
      error: conflictError,
      overrides: {
        middleware: async function authenticate() {
          return err(conflictError);
        } as unknown as Stages["middleware"],
      },
    },
    {
      context: { stage: "request-validation" },
      error: validationError,
      overrides: { validator: async () => err(validationError) },
    },
    {
      context: { stage: "use-case" },
      error: notFoundError,
      overrides: { useCase: async () => err(notFoundError) },
    },
  ])(
    "logs once the error returned by $context.stage",
    async ({ context, error, overrides }) => {
      const { logger, trackException, warn, withContext } = makeSpyLogger();

      const result = await run(overrides, logger);

      expect(result._unsafeUnwrapErr()).toBe(error);
      expect(withContext).toHaveBeenCalledExactlyOnceWith(context);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `${error.kind}: ${error.message}`,
        { errorKind: error.kind },
      );
      expect(trackException).not.toHaveBeenCalled();
    },
  );

  it.each<{ context: object; overrides: Partial<Stages> }>([
    {
      context: { middleware: "reject", stage: "middleware" },
      overrides: { middleware: reject },
    },
    {
      context: { stage: "request-validation" },
      overrides: { validator: reject },
    },
    {
      context: { stage: "input-mapper" },
      overrides: {
        inputMapper: () => {
          throw thrown;
        },
      },
    },
    { context: { stage: "use-case" }, overrides: { useCase: reject } },
  ])(
    "tracks once the value thrown by $context.stage and rethrows it",
    async ({ context, overrides }) => {
      const { logger, trackException, warn, withContext } = makeSpyLogger();

      await expect(run(overrides, logger)).rejects.toBe(thrown);

      expect(withContext).toHaveBeenCalledExactlyOnceWith(context);
      expect(trackException).toHaveBeenCalledExactlyOnceWith({ error: thrown });
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it.each([
    new AuthenticationError(),
    new ForbiddenError(),
    new TooManyRequestsError(),
  ])("logs a middleware $kind at debug", async (error) => {
    const { debug, logger, warn } = makeSpyLogger();
    const middleware = (async () =>
      err(error)) as unknown as Stages["middleware"];

    await run({ middleware }, logger);

    expect(debug).toHaveBeenCalledExactlyOnceWith(
      `${error.kind}: ${error.message}`,
      { errorKind: error.kind },
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps a ForbiddenError returned by the use case as a warning", async () => {
    const { debug, logger, warn } = makeSpyLogger();

    await run({ useCase: async () => err(new ForbiddenError()) }, logger);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(debug).not.toHaveBeenCalled();
  });

  it("logs without middlewares", async () => {
    const { logger, withContext } = makeSpyLogger();
    const { inputMapper, useCase } = makeStages();

    await executeHttpRequestPipeline(
      {},
      async () => err(validationError),
      inputMapper,
      useCase,
      undefined,
      logger,
    );

    expect(withContext).toHaveBeenCalledExactlyOnceWith({
      stage: "request-validation",
    });
  });
});

describe("executeHttpMiddlewareSequence logging", () => {
  it("logs a duplicate context key, naming an anonymous middleware by position", async () => {
    const { logger, trackException, withContext } = makeSpyLogger();
    const { middleware } = makeStages();
    const middlewares = [
      middleware,
      async () => ok({ actorId: "actor-2" } as object),
    ] as const;

    const result = await executeHttpMiddlewareSequence({}, middlewares, logger);

    const error = result._unsafeUnwrapErr() as BaseError;
    expect(error).toBeInstanceOf(GenericError);
    expect(withContext).toHaveBeenCalledExactlyOnceWith({
      middleware: "1",
      stage: "middleware",
    });
    expect(trackException).toHaveBeenCalledExactlyOnceWith({
      error,
      properties: { errorKind: "GenericError" },
    });
  });

  it("tracks a context getter that throws, naming its middleware", async () => {
    const { logger, trackException, withContext } = makeSpyLogger();
    const brokenContext = async () =>
      ok({
        get actorId(): string {
          throw thrown;
        },
      });

    await expect(
      executeHttpMiddlewareSequence({}, [brokenContext] as const, logger),
    ).rejects.toBe(thrown);

    expect(withContext).toHaveBeenCalledExactlyOnceWith({
      middleware: "brokenContext",
      stage: "middleware",
    });
    expect(trackException).toHaveBeenCalledExactlyOnceWith({ error: thrown });
  });
});
