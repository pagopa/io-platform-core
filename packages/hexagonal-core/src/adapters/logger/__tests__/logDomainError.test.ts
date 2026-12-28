import { describe, expect, it, vi } from "vitest";

import {
  AuthenticationError,
  BadGatewayError,
  type BaseError,
  ConflictError,
  ForbiddenError,
  GatewayTimeoutError,
  GenericError,
  GoneError,
  NotFoundError,
  PreconditionFailedError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnprocessableEntityError,
  ValidationError,
} from "../../../domain/errors/index.js";
import { errorMetadata } from "../../error-mapper/errorHttpMetadata.js";
import { validationErrorFromStandardIssues } from "../../validator/index.js";
import { logDomainError } from "../logDomainError.js";
import { noopLogger } from "../noopLogger.js";

const makeLogger = () => ({
  ...noopLogger,
  trackException: vi.fn(),
  warn: vi.fn(),
});

/** Every error mapped to a 5xx status. */
const serverErrors: readonly BaseError[] = [
  new GenericError("boom"),
  new BadGatewayError("upstream down"),
  new ServiceUnavailableError("maintenance"),
  new GatewayTimeoutError("upstream slow"),
];

/** Every error mapped to a 4xx status. */
const clientErrors: readonly BaseError[] = [
  new ValidationError("bad id"),
  new AuthenticationError("missing token"),
  new ForbiddenError("not allowed"),
  new NotFoundError("User", "1"),
  new ConflictError("duplicate"),
  new GoneError("deleted"),
  new PreconditionFailedError("etag mismatch"),
  new UnprocessableEntityError("invalid state"),
  new TooManyRequestsError("slow down"),
];

describe("logDomainError", () => {
  it("covers every error kind known to the error mapper", () => {
    expect(
      [...serverErrors, ...clientErrors].map((error) => error.kind).sort(),
    ).toEqual(Object.keys(errorMetadata).sort());
  });

  it.each(serverErrors.map((error) => [error.kind, error] as const))(
    "tracks a %s (5xx) as an exception",
    (kind, error) => {
      const logger = makeLogger();

      logDomainError(logger, error);

      expect(logger.trackException).toHaveBeenCalledExactlyOnceWith({
        error,
        properties: { errorKind: kind },
      });
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it.each(["CustomError", "toString", "constructor"])(
    "tracks an unknown kind (%s) as an exception (mapped to 500)",
    (kind) => {
      const logger = makeLogger();
      const error = Object.assign(new GenericError("x"), { kind }) as BaseError;

      logDomainError(logger, error);

      expect(logger.trackException).toHaveBeenCalledExactlyOnceWith({
        error,
        properties: { errorKind: kind },
      });
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it("classifies a subclass by the kind it inherits", () => {
    class ProfileLockedError extends ForbiddenError {
      override tag = "profile-locked";
    }
    const logger = makeLogger();
    const error = new ProfileLockedError();

    logDomainError(logger, error);

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      `ForbiddenError: ${error.message}`,
      { errorKind: "ForbiddenError" },
    );
    expect(logger.trackException).not.toHaveBeenCalled();
  });

  it.each(clientErrors.map((error) => [error.kind, error] as const))(
    "logs a %s (4xx) as a warning with its message",
    (kind, error) => {
      const logger = makeLogger();

      logDomainError(logger, error);

      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        `${kind}: ${error.message}`,
        { errorKind: kind },
      );
      expect(logger.trackException).not.toHaveBeenCalled();
    },
  );

  it("replaces issue codes not defined by Zod", () => {
    const logger = makeLogger();
    const issues = ["too_big", "secret", "toString"].map((code) => ({
      code,
      message: "bad",
      path: ["query"],
    }));

    logDomainError(logger, validationErrorFromStandardIssues(issues));

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      "ValidationError: schema validation failed",
      {
        errorKind: "ValidationError",
        issueCount: 3,
        issues: "query: too_big, query: invalid",
      },
    );
  });

  it("logs a summary of schema issues instead of the message", () => {
    const logger = makeLogger();
    const error = validationErrorFromStandardIssues([
      { message: "bad secret-1", path: ["body", "secret-1"] },
      { message: "bad secret-2", path: [{ key: "body" }, "secret-2"] },
      { message: "bad secret-3", path: ["secret-3"] },
    ]);

    logDomainError(logger, error);

    expect(error.message).toContain("secret-1");
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      "ValidationError: schema validation failed",
      {
        errorKind: "ValidationError",
        issueCount: 3,
        issues: "body: invalid, root: invalid",
      },
    );
  });
});
