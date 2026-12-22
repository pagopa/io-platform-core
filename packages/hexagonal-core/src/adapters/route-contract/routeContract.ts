import type { z, ZodObject, ZodType } from "zod";

import type { BaseError } from "../../domain/errors/index.js";
import type { ErrorKindToStatus } from "../error-mapper/errorHttpMetadata.js";
import type { ProblemDetails } from "../error-mapper/errorMapper.js";
import type { AdapterOnlyStatus, SuccessStatusCode } from "./httpStatus.js";

import {
  isNoBodyStatus,
  isRedirectStatus,
  isSuccessStatus,
  REDIRECT_STATUS_CODES,
  SUCCESS_NO_BODY_STATUS_CODES,
} from "./httpStatus.js";

/** HTTP methods supported by a route contract. */
export type HttpMethod = "delete" | "get" | "patch" | "post" | "put";

/**
 * Zod object schema acceptable as a parameter container (headers / path /
 * query). Each property of the object becomes a single OpenAPI parameter.
 */
export type ParamObjectSchema = ZodObject;

/** A body-less redirect. Location is required even when not declared explicitly. */
export interface RedirectEntry {
  description: string;
  headers?: ParamObjectSchema;
  redirect: true;
}

/**
 * A single entry in a {@link ResponseMap}: either a plain Zod schema (the
 * simple case), a wrapper with optional metadata (schema required except for
 * no-content statuses), or a redirect entry (no body).
 */
export type ResponseEntry =
  | RedirectEntry
  | ZodType
  | { description?: string; headers?: ParamObjectSchema; schema?: ZodType };

/** Returns true when the entry is a 3xx redirect (no body). */
export const isRedirectEntry = (entry: ResponseEntry): entry is RedirectEntry =>
  entry !== null &&
  (typeof entry === "object" || typeof entry === "function") &&
  !("~standard" in entry) &&
  "redirect" in entry &&
  (entry as RedirectEntry).redirect === true;

/**
 * Maps HTTP status codes to response entries. The map is the single source of
 * truth for both the OpenAPI generator (response documentation) and the adapter
 * runtime (success status / schema selection).
 *
 * @example
 * ```ts
 * {
 *   201: { description: "Created", schema: UserResponseSchema },
 *   400: ProblemJson,
 *   409: ProblemJson,
 * }
 * ```
 */
export type ResponseMap = Record<number, ResponseEntry>;

/**
 * Narrows a {@link ResponseEntry} to the underlying Zod schema. A plain
 * `ZodType` is returned as-is; a wrapper object exposes `.schema`.
 */
export const getEntrySchema = (
  entry: Exclude<ResponseEntry, RedirectEntry>,
): ZodType => {
  const schema = getOptionalEntrySchema(entry);
  if (!schema) throw new Error("Response entry must declare a body schema.");
  return schema;
};

export const getOptionalEntrySchema = (
  entry: Exclude<ResponseEntry, RedirectEntry>,
): undefined | ZodType => (isZodTypeEntry(entry) ? entry : entry.schema);

/** Returns the optional description override for a response entry. */
export const getEntryDescription = (
  entry: ResponseEntry,
): string | undefined =>
  isZodTypeEntry(entry) ? undefined : entry.description;

/** Returns the Zod response-header schema, if one is declared. */
export const getEntryHeaders = (
  entry: ResponseEntry,
): ParamObjectSchema | undefined =>
  isZodTypeEntry(entry) ? undefined : entry.headers;

/** Reject response header declarations that the error mapper cannot honor. */
export const assertSupportedResponseHeaders = (response: ResponseMap): void => {
  for (const [status, entry] of Object.entries(response)) {
    if (!isSuccessStatus(Number(status)) && getEntryHeaders(entry)) {
      throw new Error(`Response ${status} cannot declare error headers.`);
    }
  }
};

/** Reject redirect category mismatches and missing required body schemas. */
export const assertResponseCategories = (response: ResponseMap): void => {
  for (const [status, entry] of Object.entries(response)) {
    const code = Number(status);
    const redirect = isRedirectEntry(entry);
    if (isRedirectStatus(code) !== redirect) {
      throw new Error(
        `Response ${status} must match its redirect status category.`,
      );
    }
    if (!redirect && !isNoBodyStatus(code) && !getOptionalEntrySchema(entry)) {
      throw new Error(`Response ${status} must declare a body schema.`);
    }
  }
};

const isZodTypeEntry = (entry: ResponseEntry): entry is ZodType =>
  entry !== null &&
  entry !== undefined &&
  (typeof entry === "object" || typeof entry === "function") &&
  "~standard" in entry;

/** Default mapping is only available for one success without extra required headers. */
export type DefaultSuccessOutput<R extends ResponseMap> = [
  SuccessStatusFromMap<R>,
] extends [never]
  ? never
  : true extends IsUnion<SuccessStatusFromMap<R>>
    ? never
    : SuccessStatusFromMap<R> extends infer S extends SuccessStatusFromMap<R>
      ? EntryAt<R, S> extends RedirectEntry
        ? Exclude<
            RequiredKeys<HeaderInput<EntryAt<R, S>>>,
            LocationKeys<HeaderInput<EntryAt<R, S>>>
          > extends never
          ? [LocationKeys<HeaderInput<EntryAt<R, S>>>] extends [never]
            ? string
            : HeaderInput<EntryAt<R, S>>[LocationKeys<
                HeaderInput<EntryAt<R, S>>
              >] &
                string
          : never
        : RequiredKeys<HeaderInput<EntryAt<R, S>>> extends never
          ? S extends 204
            ? unknown
            : z.input<SchemaOf<EntryAt<R, S>>>
          : never
      : never;
/**
 * Ensures every declared non-success response can carry the RFC 7807 payload
 * emitted by the HTTP error mapper. The input check protects the adapter from
 * rejecting a mapped error; the output check prevents a schema transform from
 * changing the body into a non-Problem Details shape.
 */
export type EnsureErrorResponsePayloads<Resp extends ResponseMap> = ([
  ErrorResponsePayloadIssues<Resp>,
] extends [never]
  ? unknown
  : ErrorResponsePayloadIssues<Resp>) &
  EnsureResponseCategories<Resp> &
  EnsureSupportedResponseHeaders<Resp>;
/** Enforce the same status/entry categories used at runtime. */
export type EnsureResponseCategories<R extends ResponseMap> =
  number extends keyof R
    ? unknown
    : {
          [S in StatusKeys<R>]: [NumericStatus<S>] extends [never]
            ? S
            : NumericStatus<S> extends (typeof REDIRECT_STATUS_CODES)[number]
              ? Exclude<R[S], RedirectEntry> extends never
                ? never
                : S
              : Extract<R[S], RedirectEntry> extends never
                ? NumericStatus<S> extends (typeof SUCCESS_NO_BODY_STATUS_CODES)[number]
                  ? never
                  : [R[S]] extends [ZodType | { schema: ZodType }]
                    ? never
                    : S
                : S;
        }[StatusKeys<R>] extends never
      ? unknown
      : never;

/**
 * Reports missing or unexpected HTTP statuses for use-case and middleware errors.
 *
 * - **Forward** — every use-case error must have a response entry.
 * - **Backward** — every response key that is not a success status (2xx or a
 *   supported redirect) and not adapter-only (`400`) must correspond to a
 *   use-case error. `400` is excluded because the adapter always handles input
 *   validation failures regardless of what the use case declares.
 */
export type EnsureResponseCoversErrors<
  E extends BaseError,
  Resp extends ResponseMap,
> =
  ErrorCoverageIssue<
    ErrorKindToStatus<E["kind"]>,
    Resp
  > extends infer Issue extends string
    ? [Issue] extends [never]
      ? unknown
      : Readonly<Record<Issue, never>>
    : never;

/** Invariant equality check between two types. */
export type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/**
 * A pure description of an HTTP route. Carries no runtime behavior; the single
 * source of truth for the adapter that mounts the route on a framework. Only
 * the fields actually needed to mount/execute a route live here. OpenAPI
 * documentation metadata (`operationId`, `description`, `summary`, `tags`,
 * `security`) is not part of the runtime contract; importing
 * `@pagopa/hexagonal-openapi` augments this interface (via `declare module`)
 * to add those fields back for consumers who generate an OpenAPI document.
 */
export interface RouteContract<
  Req extends RouteRequestSchemas,
  Resp extends ResponseMap,
> {
  method: HttpMethod;
  path: string;
  request: Req;
  response: Resp;
}

/**
 * Wire-level Zod schemas for each request part. Every field is optional;
 * omitting it means "no validation / no OpenAPI parameters of that kind". Each
 * schema's output type (post-validation) is what `transformInput` receives.
 */
export interface RouteRequestSchemas {
  body?: ZodType;
  headers?: ParamObjectSchema;
  path?: ParamObjectSchema;
  query?: ParamObjectSchema;
}

/** Mapper response descriptions, correlated by the declared success status. */
export type SuccessResponseFromMap<R extends ResponseMap> = {
  [S in SuccessStatusFromMap<R>]: (EntryAt<R, S> extends RedirectEntry
    ? { body?: never; headers: RedirectHeaders<HeaderInput<EntryAt<R, S>>> }
    : S extends 204
      ? HeaderPart<HeaderInput<EntryAt<R, S>>> & { body?: never }
      : HeaderPart<HeaderInput<EntryAt<R, S>>> & {
          body: z.input<SchemaOf<EntryAt<R, S>>>;
        }) & {
    status: S;
  };
}[SuccessStatusFromMap<R>];

/**
 * Extracts the Zod success schema from a {@link ResponseMap}, i.e. the schema
 * associated with the 2xx status key.
 */
export type SuccessSchemaFromMap<R extends ResponseMap> = SchemaOf<
  EntryAt<R, SuccessStatusFromMap<R>>
>;

/**
 * Extracts the success status-code key from a {@link ResponseMap}. Besides the
 * 2xx codes, the supported redirects (`301`/`302`/`303`/`307`/`308`) are
 * treated as success so the adapter can mount them as a (body-less) successful
 * outcome. The success status set is defined once in {@link SuccessStatusCode}.
 */
export type SuccessStatusFromMap<R extends ResponseMap> = Extract<
  NumericStatus<StatusKeys<R>>,
  SuccessStatusCode
>;

type AllErrorResponseKeysOf<R extends ResponseMap> = Exclude<
  StatusKeys<R>,
  `${SuccessStatusCode}` | SuccessStatusCode
>;

type DeclaresHeaders<E> = E extends unknown
  ? "headers" extends keyof E
    ? true
    : false
  : never;

type EnsureSupportedResponseHeaders<R extends ResponseMap> =
  number extends keyof R
    ? unknown
    : {
          [S in AllErrorResponseKeysOf<R>]: true extends DeclaresHeaders<R[S]>
            ? `ERROR_TS: response ${S} cannot declare error headers`
            : never;
        }[AllErrorResponseKeysOf<R>] extends never
      ? unknown
      : never;

type EntryAt<R extends ResponseMap, S extends number> = R[Extract<
  keyof R,
  `${S}` | S
>];

type ErrorCoverageIssue<Expected extends number, Resp extends ResponseMap> =
  | `ERROR_TS: add response ${Exclude<Expected, NumericStatus<StatusKeys<Resp>>>} for a use-case or middleware error`
  | `ERROR_TS: remove response ${Exclude<ErrorResponseKeysOf<Resp>, Expected>}; no use-case or middleware error maps to it`;

/**
 * Extracts non-success, non-adapter-only numeric status keys from a response
 * map. These are the "pure domain-error" codes that must correspond 1-to-1 with
 * the use-case error union. Adapter-only statuses (`400`, see
 * {@link AdapterOnlyStatus}) are excluded because the adapter always handles
 * request validation regardless of what the use case declares.
 */
type ErrorResponseKeysOf<R extends ResponseMap> = Exclude<
  NumericStatus<StatusKeys<R>>,
  AdapterOnlyStatus | SuccessStatusCode
>;

type ErrorResponsePayloadIssue<Status extends number> = Readonly<
  Record<
    `ERROR_TS: response ${Status} schema must accept and return RFC 7807 ProblemDetails`,
    never
  >
>;

type ErrorResponsePayloadIssues<R extends ResponseMap> = {
  [Status in AllErrorResponseKeysOf<R>]: R[Status] extends RedirectEntry
    ? ErrorResponsePayloadIssue<NumericStatus<Status>>
    : SchemaOf<R[Status]> extends infer Schema
      ? Schema extends ZodType
        ? [ProblemDetailsForStatus<NumericStatus<Status>>] extends [
            z.input<Schema>,
          ]
          ? [z.output<Schema>] extends [ProblemDetails]
            ? never
            : ErrorResponsePayloadIssue<NumericStatus<Status>>
          : ErrorResponsePayloadIssue<NumericStatus<Status>>
        : ErrorResponsePayloadIssue<NumericStatus<Status>>
      : ErrorResponsePayloadIssue<NumericStatus<Status>>;
}[AllErrorResponseKeysOf<R>];

type HeaderInput<E> = E extends { headers: infer H extends ZodObject }
  ? {
      [K in keyof z.input<H>]: K extends keyof H["shape"]
        ? H["shape"][K] extends ZodType
          ? HeaderValue<H["shape"][K]>
          : z.input<H>[K]
        : z.input<H>[K];
    }
  : Record<never, never>;

type HeaderPart<H> = keyof H extends never
  ? { headers?: never }
  : Record<never, never> extends H
    ? { headers?: H }
    : { headers: H };
type HeaderValue<S extends ZodType> =
  NonNullable<z.output<S>> extends { [z.$brand]: unknown }
    ? z.output<S> extends z.input<S>
      ? z.output<S>
      : z.input<S>
    : z.input<S>;

type IsUnion<T, Whole = T> = T extends Whole
  ? [Whole] extends [T]
    ? false
    : true
  : never;

type LocationKeys<H> = {
  [K in keyof H]-?: K extends string
    ? Lowercase<K> extends "location"
      ? K
      : never
    : never;
}[keyof H];

type NumericStatus<K> = K extends number
  ? K
  : K extends `${infer N extends number}`
    ? number extends N
      ? never
      : K extends `${N}`
        ? N
        : never
    : never;

type ProblemDetailsForStatus<Status extends number> = Omit<
  ProblemDetails,
  "status"
> & { readonly status: Status };

type RedirectHeaders<H> = [LocationKeys<H>] extends [never]
  ? H & { location: string }
  : H & { [K in LocationKeys<H>]-?: H[K] };

type RequiredKeys<T> = {
  [K in keyof T]-?: Record<never, never> extends Pick<T, K> ? never : K;
}[keyof T];

type SchemaOf<E extends ResponseEntry> = E extends ZodType
  ? E
  : E extends { schema: infer S extends ZodType }
    ? S
    : never;

type StatusKeys<R extends ResponseMap> = Extract<keyof R, `${number}` | number>;

/**
 * Identity helper that preserves the literal types of method, path and the
 * response-map status-code keys, required for the compile-time checks performed
 * by the adapter mount functions.
 *
 * The contract is typed as {@link RouteContract} directly, so the compiler's
 * excess-property check rejects any field not declared on the interface. A team
 * that needs extra fields must extend the contract through an explicit type
 * override — e.g. the `declare module` augmentation shipped by
 * `@pagopa/hexagonal-openapi`, which adds the OpenAPI metadata. This keeps
 * contract extensions visible and prevents hidden, arbitrary property
 * injection.
 */
export const defineRoute = <
  Req extends RouteRequestSchemas,
  const Resp extends ResponseMap,
>(
  contract: NoInfer<
    EnsureResponseCategories<Resp> & EnsureSupportedResponseHeaders<Resp>
  > &
    RouteContract<Req, Resp>,
): RouteContract<Req, Resp> => {
  assertSupportedResponseHeaders(contract.response);
  assertResponseCategories(contract.response);
  return contract;
};

/**
 * Type-level guard meant to be intersected into the `contract` parameter of a
 * mount function. Requires the `400` response (see {@link AdapterOnlyStatus})
 * to be declared whenever `Req` validates any part of the incoming request:
 * the adapter always emits `400` on a validation failure regardless of what
 * the use case declares, so a validating contract that omits `400` would
 * leave the declared API (and any generated OpenAPI document) inconsistent
 * with the adapter's actual runtime behavior.
 *
 * Resolves to `unknown` (a no-op) when there is nothing to validate, or when
 * `400` is already declared; otherwise resolves to
 * {@link MissingValidationErrorResponse}, which fails the intersection.
 */
export type EnsureValidationErrorDeclared<
  Req extends RouteRequestSchemas,
  Resp extends ResponseMap,
> = [HasRequestValidation<Req>] extends [true]
  ? [AdapterOnlyStatus] extends [NumericStatus<StatusKeys<Resp>>]
    ? unknown
    : MissingValidationErrorResponse
  : unknown;

/**
 * True when a {@link RouteRequestSchemas} validates at least one request part
 * (body/headers/path/query). Reuses {@link WireRequest}'s own
 * `Req[K] extends ZodType` predicate — i.e. "has validation" and "produces a
 * wire key" are the same condition — so the two can never drift apart.
 */
export type HasRequestValidation<Req extends RouteRequestSchemas> =
  keyof WireRequest<Req> extends never ? false : true;

/**
 * Compile-time failure surfaced when a contract validates part of the request
 * (body/headers/path/query) but its response map omits the `400` entry — the
 * status the adapter always emits for validation failures (see
 * {@link AdapterOnlyStatus}). The property name doubles as the compiler
 * diagnostic: intersecting this into the `contract` parameter turns a missing
 * `400` into a "missing property" error that names the fix.
 */
export interface MissingValidationErrorResponse {
  readonly "add a 400 (ValidationError) response entry to this contract": never;
}

/** Use-case output accepted by the default mapper for this contract. */
export type UseCaseOutputOf<
  C extends RouteContract<RouteRequestSchemas, ResponseMap>,
> =
  C extends RouteContract<RouteRequestSchemas, infer R>
    ? DefaultSuccessOutput<R>
    : never;

/**
 * Type-level shape of the validated request, given a {@link RouteRequestSchemas}.
 * Only the keys whose schema was provided are present.
 */
export type WireRequest<Req extends RouteRequestSchemas> = {
  [K in keyof Req as Req[K] extends ZodType ? K : never]: Req[K] extends ZodType
    ? z.output<Req[K]>
    : never;
};

/** Convenience: the wire request type for a given contract. */
export type WireRequestOf<
  C extends RouteContract<RouteRequestSchemas, ResponseMap>,
> = C extends RouteContract<infer R, ResponseMap> ? WireRequest<R> : never;
