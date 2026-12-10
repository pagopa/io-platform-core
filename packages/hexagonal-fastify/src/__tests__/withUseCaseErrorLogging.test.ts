import type { Logger } from "@pagopa/hexagonal-core/domain/ports";

import { noopLogger } from "@pagopa/hexagonal-core/adapters/logger";
import {
  GenericError,
  NotFoundError,
} from "@pagopa/hexagonal-core/domain/errors";
import { err, ok } from "neverthrow";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

import {
  UNDESCRIBABLE_THROWN_VALUE_MESSAGE,
  withUseCaseErrorLogging,
} from "../withUseCaseErrorLogging.js";

const makeLogger = () => {
  const trackException = vi.fn<Logger["trackException"]>();
  const warn = vi.fn<Logger["warn"]>();
  return {
    logger: { ...noopLogger, trackException, warn },
    trackException,
    warn,
  };
};

/**
 * Runs a wrapped use case that throws `thrown`. Returns the rejection reason
 * and the logger spies.
 */
const runThrowingUseCase = async (thrown: unknown) => {
  const spies = makeLogger();
  const useCase = withUseCaseErrorLogging<object, never, never>(async () => {
    throw thrown;
  }, spies.logger);

  const rejection = await useCase({}).then(
    () => expect.unreachable("the use case should reject"),
    (reason: unknown) => reason,
  );

  return { ...spies, rejection };
};

// Values whose conversion to a string throws.
const objectWithoutPrototype: unknown = Object.create(null);
const objectWithThrowingToString = {
  toString: () => {
    throw new Error("toString exploded");
  },
};
// `instanceof` itself throws on this value.
const proxyWithThrowingPrototype = new Proxy(
  {},
  {
    getPrototypeOf: () => {
      throw new Error("getPrototypeOf exploded");
    },
  },
);

const undescribableValues = [
  { label: "an object without prototype", thrown: objectWithoutPrototype },
  {
    label: "an object with a throwing toString",
    thrown: objectWithThrowingToString,
  },
  {
    label: "a proxy whose prototype lookup throws",
    thrown: proxyWithThrowingPrototype,
  },
];

describe("withUseCaseErrorLogging", () => {
  describe("when the use case returns a result", () => {
    it("returns an ok result untouched without logging", async () => {
      const { logger, trackException, warn } = makeLogger();
      const result = ok("value");

      await expect(
        withUseCaseErrorLogging(async () => result, logger)({}),
      ).resolves.toBe(result);
      expect(trackException).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("logs an err result with logDomainError and returns it untouched", async () => {
      const { logger, trackException, warn } = makeLogger();
      const error = new NotFoundError("User", "1");
      const result = err(error);

      await expect(
        withUseCaseErrorLogging(async () => result, logger)({}),
      ).resolves.toBe(result);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `NotFoundError: ${error.message}`,
        { errorKind: "NotFoundError" },
      );
      expect(trackException).not.toHaveBeenCalled();
    });
  });

  describe("when the use case throws", () => {
    it.each([
      { label: "an Error", thrown: new GenericError("boom") },
      { label: "a string", thrown: "boom" },
      ...undescribableValues,
    ])("rethrows $label unchanged", async ({ thrown }) => {
      const { rejection, warn } = await runThrowingUseCase(thrown);

      expect(rejection).toBe(thrown);
      expect(warn).not.toHaveBeenCalled();
    });

    it("tracks a thrown Error as is", async () => {
      const thrown = new GenericError("boom");

      const { trackException } = await runThrowingUseCase(thrown);

      expect(trackException).toHaveBeenCalledExactlyOnceWith({ error: thrown });
    });

    it("tracks and rethrows the original Error from another VM realm", async () => {
      const thrown: unknown = runInNewContext('new Error("boom")');

      const { rejection, trackException } = await runThrowingUseCase(thrown);

      expect(rejection).toBe(thrown);
      expect(trackException.mock.calls).toHaveLength(1);
      expect(trackException.mock.calls[0]?.[0].error).toBe(thrown);
    });

    it.each([
      { label: "an object", value: {} },
      { label: "a function", value: () => undefined },
    ])("tracks $label without calling its toString", async ({ value }) => {
      const toString = vi.fn(() => "boom");
      const thrown = Object.assign(value, { toString });

      const { rejection, trackException } = await runThrowingUseCase(thrown);

      expect(rejection).toBe(thrown);
      expect(toString).not.toHaveBeenCalled();
      expect(trackException.mock.calls).toHaveLength(1);
      const tracked = trackException.mock.calls[0]?.[0].error;
      expect(tracked?.message).toBe(UNDESCRIBABLE_THROWN_VALUE_MESSAGE);
      expect(tracked?.cause).toBe(thrown);
    });

    it("tracks a thrown string wrapped in an Error with the string as message and cause", async () => {
      const { trackException } = await runThrowingUseCase("boom");

      expect(trackException.mock.calls).toHaveLength(1);
      const tracked = trackException.mock.calls[0]?.[0].error;
      expect(tracked).toBeInstanceOf(Error);
      expect(tracked?.message).toBe("boom");
      expect(tracked?.cause).toBe("boom");
    });

    it.each(undescribableValues)(
      "tracks $label with a fallback message and the value as cause",
      async ({ thrown }) => {
        const { trackException } = await runThrowingUseCase(thrown);

        expect(trackException.mock.calls).toHaveLength(1);
        const tracked = trackException.mock.calls[0]?.[0].error;
        expect(tracked).toBeInstanceOf(Error);
        expect(tracked?.message).toBe(UNDESCRIBABLE_THROWN_VALUE_MESSAGE);
        expect(tracked?.cause).toBe(thrown);
      },
    );
  });
});
