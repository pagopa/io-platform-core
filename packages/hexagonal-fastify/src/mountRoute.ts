import type {
  ContextualInputMapper,
  DefaultSuccessOutput,
  EnsureErrorResponsePayloads,
  EnsureHttpMiddlewareSequence,
  EnsureResponseCoversErrors,
  EnsureValidationErrorDeclared,
  HttpMiddlewareContext,
  HttpMiddlewareErrors,
  HttpMiddlewareSequence,
  HttpRequestPayload,
  ParamObjectSchema,
  ResponseMap,
  RouteContract,
  RouteRequestSchemas,
  SuccessResponseFromMap,
  SuccessStatusFromMap,
  WireRequest,
} from "@pagopa/hexagonal-core/adapters";
import type { BaseError } from "@pagopa/hexagonal-core/domain/errors";
import type {
  InputValidator,
  Logger,
  UseCase,
} from "@pagopa/hexagonal-core/domain/ports";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodType } from "zod";

import {
  assertResponseCategories,
  assertSupportedResponseHeaders,
  createHttpRequestPayloadValidator,
  executeHttpRequestPipeline,
  getEntryHeaders,
  getEntrySchema,
  isNoBodyStatus,
  isRedirectEntry,
  isSuccessStatus,
} from "@pagopa/hexagonal-core/adapters";
import { GenericError } from "@pagopa/hexagonal-core/domain/errors";
import { validateHeaderName, validateHeaderValue } from "node:http";
import { z as zod } from "zod";

import {
  ErrorResponderConfig,
  sendContractErrorResponse,
} from "./errorResponder.js";
import {
  createHttpHandlerFromExecution,
  type ErrorResponder,
  type SuccessResponder,
} from "./httpHandlerBuilder.js";
import { fastifyExtractPayload } from "./validator/fastifyRequestValidator.js";
import { withUseCaseErrorLogging } from "./withUseCaseErrorLogging.js";

const fastifyMethod = {
  delete: "DELETE",
  get: "GET",
  patch: "PATCH",
  post: "POST",
  put: "PUT",
} as const;

const enum SuccessKind {
  Body = "body",
  NoContent = "no-content",
  Redirect = "redirect",
}

type DefaultOutput<R extends ResponseMap> = [SuccessStatusFromMap<R>] extends [
  never,
]
  ? unknown // Contracts without successes are rejected at mount time.
  : DefaultSuccessOutput<R>;

type EnsureDeclaredHeaders<R extends ResponseMap, M> =
  ExtraHeaderKeys<R, M> extends infer K extends PropertyKey
    ? [K] extends [never]
      ? unknown
      : Readonly<
          Record<
            `ERROR_TS: outputMapper returns undeclared response header ${K extends number | string ? K : "(symbol)"}`,
            never
          >
        >
    : never;

type ExtraHeaderKeys<R extends ResponseMap, M> = M extends {
  headers?: infer H;
  status: infer S;
}
  ? S extends SuccessStatusFromMap<R>
    ? H extends object
      ? Exclude<
          keyof H,
          keyof NonNullable<
            Extract<SuccessResponseFromMap<R>, { status: S }>["headers"]
          >
        >
      : never
    : never
  : never;

/** A declared success entry indexed by status. */
type ResolvedSuccessEntry = {
  hasDuplicateHeaders: boolean;
  headerNames: Map<string, string>;
  headerSchema: ParamObjectSchema | undefined;
  status: number;
} & (
  | { kind: SuccessKind.Body; schema: ZodType }
  | { kind: SuccessKind.NoContent }
  | { kind: SuccessKind.Redirect; locationKey: string }
);

interface RouteSpec<
  Req extends RouteRequestSchemas,
  Resp extends ResponseMap,
  I extends object,
  O,
  E extends BaseError,
  Middlewares extends HttpMiddlewareSequence,
> {
  contract: NoInfer<
    EnsureErrorResponsePayloads<Resp> & EnsureValidationErrorDeclared<Req, Resp>
  > &
    RouteContract<Req, Resp>;
  inputMapper: ContextualInputMapper<
    WireRequest<Req>,
    HttpMiddlewareContext<NoInfer<Middlewares>>,
    I
  >;
  logger?: Logger;
  middlewares?: Middlewares &
    NoInfer<EnsureHttpMiddlewareSequence<Middlewares>>;
  useCase: NoInfer<
    EnsureResponseCoversErrors<E | HttpMiddlewareErrors<Middlewares>, Resp>
  > &
    UseCase<I, O, E>;
}

type WithoutOutputMapper<R extends ResponseMap> = ([DefaultOutput<R>] extends [
  never,
]
  ? {
      readonly "ERROR_TS: outputMapper is required because this contract has no compatible default response": never;
    }
  : unknown) & {
  outputMapper?: never;
};

/**
 * Builds the Zod schema validated against the decomposed request. Missing parts
 * default to `unknown` so they impose no constraint.
 */
const buildWireSchema = (request: RouteRequestSchemas) =>
  zod.object({
    body: request.body ?? zod.unknown(),
    headers: request.headers ?? zod.unknown(),
    path: request.path ?? zod.unknown(),
    query: request.query ?? zod.unknown(),
  });

/** Converts an OpenAPI path (`/users/{id}`) to Fastify syntax (`/users/:id`). */
const toFastifyPath = (path: string): string =>
  path.replace(/\{([^{}]+)\}/g, ":$1");

/** Resolve all successes without selecting one by declaration order. */
const resolveSuccessEntries = (
  response: ResponseMap,
): Map<number, ResolvedSuccessEntry> => {
  const matches = new Map<number, ResolvedSuccessEntry>();
  for (const [key, entry] of Object.entries(response)) {
    const status = Number(key);
    if (isSuccessStatus(status)) {
      const headerSchema = getEntryHeaders(entry);
      const headerNames = new Map<string, string>();
      let hasDuplicateHeaders = false;
      for (const name of Object.keys(headerSchema?.shape ?? {})) {
        const lower = name.toLowerCase();
        if (headerNames.has(lower)) hasDuplicateHeaders = true;
        headerNames.set(lower, name);
      }
      matches.set(status, {
        hasDuplicateHeaders,
        headerNames,
        headerSchema,
        status,
        ...(isRedirectEntry(entry)
          ? {
              kind: SuccessKind.Redirect,
              locationKey: headerNames.get("location") ?? "location",
            }
          : isNoBodyStatus(status)
            ? { kind: SuccessKind.NoContent }
            : { kind: SuccessKind.Body, schema: getEntrySchema(entry) }),
      });
    }
  }
  if (matches.size === 0) {
    throw new Error(
      "mountFastifyRoute: no success entry found in response map.",
    );
  }
  return matches;
};

const normalizeHeaders = (entry: ResolvedSuccessEntry, raw: unknown) => {
  const isRedirect = entry.kind === SuccessKind.Redirect;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return undefined;
  const inputs: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(raw)) {
    const lower = key.toLowerCase();
    if (
      seen.has(lower) ||
      (!entry.headerNames.has(lower) && !(isRedirect && lower === "location"))
    )
      return undefined;
    seen.add(lower);
    inputs[entry.headerNames.get(lower) ?? "location"] = value;
  }
  const hasLocation = entry.headerNames.has("location");
  const implicitLocation =
    isRedirect && !hasLocation ? inputs.location : undefined;
  if (isRedirect && !hasLocation) delete inputs.location;
  return { hasLocation, implicitLocation, inputs };
};

const decodeHeaders = async (entry: ResolvedSuccessEntry, raw: unknown) => {
  if (entry.hasDuplicateHeaders) return undefined;
  const normalized = normalizeHeaders(entry, raw === undefined ? {} : raw);
  if (!normalized) return undefined;
  const { hasLocation, implicitLocation, inputs } = normalized;
  const schema = entry.headerSchema;
  let headers: Record<string, unknown> = inputs;
  if (schema) {
    const parsed = await schema.safeParseAsync(inputs);
    if (!parsed.success) return undefined;
    headers = parsed.data;
  }
  if (entry.kind === SuccessKind.Redirect) {
    if (!hasLocation) headers.location = implicitLocation;
    const location = Object.entries(headers).find(
      ([key]) => key.toLowerCase() === "location",
    )?.[1];
    if (typeof location !== "string" || location.length === 0) return undefined;
  }
  const validated: Record<string, number | string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (
      typeof value !== "string" &&
      typeof value !== "number" &&
      !(Array.isArray(value) && value.every((item) => typeof item === "string"))
    )
      return undefined;
    validateHeaderName(key);
    for (const item of Array.isArray(value) ? value : [value]) {
      validateHeaderValue(key, String(item));
    }
    validated[key] = value;
  }
  return validated;
};

const buildDefaultMapper = (entries: Map<number, ResolvedSuccessEntry>) => {
  const entry = entries.values().next().value;
  if (entries.size !== 1 || !entry) {
    throw new Error(
      "mountFastifyRoute: multiple success entries require an output mapper.",
    );
  }
  return (output: unknown) => {
    if (entry.kind === SuccessKind.Redirect) {
      if (typeof output !== "string" || output.length === 0) return undefined;
      return { headers: { [entry.locationKey]: output }, status: entry.status };
    }
    return entry.kind === SuccessKind.NoContent
      ? { status: entry.status }
      : { body: output, status: entry.status };
  };
};

const clearSuccessHeaders = (
  reply: FastifyReply,
  entries: Map<number, ResolvedSuccessEntry>,
): void => {
  for (const { headerNames, kind } of entries.values()) {
    for (const key of headerNames.keys()) reply.removeHeader(key);
    if (kind === SuccessKind.Redirect) reply.removeHeader("location");
  }
};

/** Validate every success component before mutating the Fastify reply. */
const buildSuccessResponder = <O>(
  entries: Map<number, ResolvedSuccessEntry>,
  outputMapper: ((output: O) => unknown) | undefined,
  onError: ErrorResponder,
  committedReplies: WeakSet<FastifyReply>,
): SuccessResponder<O> => {
  const mapOutput = outputMapper ?? buildDefaultMapper(entries);
  return async (output, reply) => {
    const invalid = () =>
      onError(reply, new GenericError("Output encoding failed."));
    try {
      const mapped = mapOutput(output);
      if (!mapped || typeof mapped !== "object" || Array.isArray(mapped))
        return invalid();
      const description = mapped as {
        body?: unknown;
        headers?: unknown;
        status?: unknown;
      };
      if (typeof description.status !== "number") return invalid();
      const selected = entries.get(description.status);
      if (!selected) return invalid();
      const hasBody = "body" in description;
      let body: unknown;
      if (selected.kind === SuccessKind.Body) {
        if (!hasBody) return invalid();
        const result = await selected.schema.safeParseAsync(description.body);
        if (!result.success) return invalid();
        body = result.data;
      } else if (hasBody) return invalid();

      let headers;
      if (
        selected.kind === SuccessKind.Redirect ||
        selected.headerSchema ||
        description.headers !== undefined
      ) {
        headers = await decodeHeaders(selected, description.headers);
        if (!headers) return invalid();
      }
      committedReplies.add(reply);
      reply.code(selected.status);
      if (headers) {
        for (const [key, value] of Object.entries(headers))
          reply.header(key, value);
      }
      return selected.kind === SuccessKind.Body
        ? reply.send(body)
        : reply.send();
    } catch {
      if (committedReplies.delete(reply)) clearSuccessHeaders(reply, entries);
      return invalid();
    }
  };
};

/**
 * Mounts a route contract with validated request and success responses.
 * An explicit output mapper returns a status-discriminated response; the
 * default is available only for one success without extra required headers.
 * All response components are validated before the reply is modified.
 *
 * The adapter checks use-case and middleware error statuses against the
 * contract in both directions, except for the adapter-owned validation status
 * (`400`). Requests with schemas must declare `400`. Other error responses
 * must also accept and return RFC 7807 Problem Details.
 * `inputMapper` receives the validated request and accumulated middleware context.
 *
 * Error logging: when `spec.logger` is provided, every error returned by the
 * use case is logged with `logDomainError` on a child logger carrying
 * `stage: "use-case"`: errors mapped to a `5xx` status are tracked as
 * exceptions, the others are logged as warnings. An
 * exception thrown by the use case is tracked with its original stack; the
 * response is unchanged (a generic `500`). Without a logger nothing is logged.
 *
 * @typeParam Req Request schemas declared by the contract.
 * @typeParam Resp Response map declared by the contract.
 * @typeParam UseCaseInput Input type accepted by the use case.
 * @typeParam O Use-case output type.
 * @typeParam E Domain error type the use case can return.
 * @param server The Fastify instance to mount the route on.
 * @param spec The route contract, input mapper, use case, optional output
 *   mapper and optional logger.
 * @param config Optional error responder configuration.
 */
export function mountFastifyRoute<
  Req extends RouteRequestSchemas,
  const Resp extends ResponseMap,
  UseCaseInput extends object,
  O,
  M extends SuccessResponseFromMap<Resp>,
  E extends BaseError = never,
  const Middlewares extends HttpMiddlewareSequence = readonly [],
>(
  server: FastifyInstance,
  spec: RouteSpec<Req, Resp, UseCaseInput, O, E, Middlewares> & {
    outputMapper: ((output: O) => M) & NoInfer<EnsureDeclaredHeaders<Resp, M>>;
  },
  config?: ErrorResponderConfig,
): void;
export function mountFastifyRoute<
  Req extends RouteRequestSchemas,
  const Resp extends ResponseMap,
  UseCaseInput extends object,
  E extends BaseError = never,
  const Middlewares extends HttpMiddlewareSequence = readonly [],
>(
  server: FastifyInstance,
  spec: NoInfer<WithoutOutputMapper<Resp>> &
    RouteSpec<
      Req,
      Resp,
      UseCaseInput,
      NoInfer<
        [DefaultOutput<Resp>] extends [never] ? unknown : DefaultOutput<Resp>
      >,
      E,
      Middlewares
    >,
  config?: ErrorResponderConfig,
): void;
export function mountFastifyRoute<
  Req extends RouteRequestSchemas,
  const Resp extends ResponseMap,
  UseCaseInput extends object,
  O,
  E extends BaseError,
  Middlewares extends HttpMiddlewareSequence = readonly [],
>(
  server: FastifyInstance,
  spec: {
    contract: RouteContract<Req, Resp>;
    inputMapper: ContextualInputMapper<
      WireRequest<Req>,
      HttpMiddlewareContext<NoInfer<Middlewares>>,
      UseCaseInput
    >;
    logger?: Logger;
    middlewares?: Middlewares &
      NoInfer<EnsureHttpMiddlewareSequence<Middlewares>>;
    outputMapper?: (output: NoInfer<O>) => unknown;
    useCase: UseCase<UseCaseInput, O, E>;
  },
  config?: ErrorResponderConfig,
): void {
  assertSupportedResponseHeaders(spec.contract.response);
  assertResponseCategories(spec.contract.response);
  const successEntries = resolveSuccessEntries(spec.contract.response);
  const committedReplies = new WeakSet<FastifyReply>();

  const useCase = spec.logger
    ? withUseCaseErrorLogging(
        spec.useCase,
        spec.logger.with({ stage: "use-case" }),
      )
    : spec.useCase;

  const wire = buildWireSchema(spec.contract.request);

  const validator = createHttpRequestPayloadValidator(
    wire as Parameters<typeof createHttpRequestPayloadValidator>[0],
  ) as InputValidator<HttpRequestPayload, WireRequest<Req>>;

  const onError: ErrorResponder = (reply, error) =>
    sendContractErrorResponse(reply, error, spec.contract.response, config);

  const onSuccess = buildSuccessResponder<O>(
    successEntries,
    spec.outputMapper,
    onError,
    committedReplies,
  );

  const execute = (request: FastifyRequest) => {
    const payload = fastifyExtractPayload(request);
    const inputMapper: ContextualInputMapper<
      WireRequest<Req>,
      HttpMiddlewareContext<Middlewares> | Record<never, never>,
      UseCaseInput
    > = (input, context) =>
      spec.inputMapper(
        input,
        context as Readonly<HttpMiddlewareContext<Middlewares>>,
      );

    return spec.middlewares
      ? executeHttpRequestPipeline(
          payload,
          validator,
          inputMapper,
          useCase,
          spec.middlewares,
        )
      : executeHttpRequestPipeline(payload, validator, inputMapper, useCase);
  };

  const handler = createHttpHandlerFromExecution(
    execute,
    onSuccess,
    onError,
    config,
  );

  server.route({
    errorHandler: (error, _request, reply) => {
      if (committedReplies.delete(reply))
        clearSuccessHeaders(reply, successEntries);
      if (!("serialization" in error)) return reply.send(error);
      return onError(reply, new GenericError("Output encoding failed."));
    },
    handler,
    method: fastifyMethod[spec.contract.method],
    url: toFastifyPath(spec.contract.path),
  });
}
