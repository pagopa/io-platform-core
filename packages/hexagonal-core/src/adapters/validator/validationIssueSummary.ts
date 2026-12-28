import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { z } from "zod";

import type { LogProperties } from "../../domain/ports/outbound/index.js";

/**
 * Registered symbol, so a summary written by one copy of the package (e.g. the
 * CommonJS build) is still found by another one.
 */
const SUMMARY = Symbol.for("@pagopa/hexagonal-core/validation-issue-summary");

const REQUEST_PARTS: ReadonlySet<unknown> = new Set([
  "body",
  "headers",
  "path",
  "query",
]);

const KNOWN_CODES: Readonly<Record<z.core.$ZodIssueCode, true>> = {
  custom: true,
  invalid_element: true,
  invalid_format: true,
  invalid_key: true,
  invalid_type: true,
  invalid_union: true,
  invalid_value: true,
  not_multiple_of: true,
  too_big: true,
  too_small: true,
  unrecognized_keys: true,
};

/**
 * Returns the code of a schema issue when it is one defined by Zod, `invalid`
 * otherwise. Custom checks and other validators can set any string as code,
 * including request or response data.
 */
export const toLoggableIssueCode = (issue: object): string => {
  const { code } = issue as { code?: unknown };
  return typeof code === "string" && Object.hasOwn(KNOWN_CODES, code)
    ? code
    : "invalid";
};

/**
 * Describes an issue without its message and nested path: both can hold keys
 * sent by the caller, e.g. for records and strict objects.
 */
const describeIssue = (issue: StandardSchemaV1.Issue): string => {
  const [segment] = issue.path ?? [];
  const key = typeof segment === "object" ? segment.key : segment;
  const part = REQUEST_PARTS.has(key) ? String(key) : "root";
  return `${part}: ${toLoggableIssueCode(issue)}`;
};

/** Attaches to an error a summary of its schema issues that is safe to log. */
export const attachValidationIssueSummary = <E extends Error>(
  error: E,
  issues: readonly StandardSchemaV1.Issue[],
): E => {
  const summary: LogProperties = {
    issueCount: issues.length,
    issues: [...new Set(issues.map(describeIssue))].join(", "),
  };
  return Object.defineProperty(error, SUMMARY, { value: summary });
};

/** Reads the summary attached by {@link attachValidationIssueSummary}. */
export const getValidationIssueSummary = (
  error: Error,
): LogProperties | undefined =>
  (error as { [SUMMARY]?: LogProperties })[SUMMARY];
