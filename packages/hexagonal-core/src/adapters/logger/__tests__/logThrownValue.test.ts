import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

import type { Logger } from "../../../domain/ports/outbound/index.js";

import {
  logThrownValue,
  UNDESCRIBABLE_THROWN_VALUE_MESSAGE,
} from "../logThrownValue.js";
import { noopLogger } from "../noopLogger.js";

/** Logs `thrown` and returns the error handed to `trackException`. */
const trackedErrorOf = (thrown: unknown): Error | undefined => {
  const trackException = vi.fn<Logger["trackException"]>();
  logThrownValue({ ...noopLogger, trackException }, thrown);
  expect(trackException).toHaveBeenCalledTimes(1);
  return trackException.mock.calls[0]?.[0].error;
};

describe("logThrownValue", () => {
  it.each([
    { label: "an Error", thrown: new Error("boom") },
    {
      label: "an Error from another VM realm",
      thrown: runInNewContext('new Error("boom")') as unknown,
    },
  ])("tracks $label as is", ({ thrown }) => {
    expect(trackedErrorOf(thrown)).toBe(thrown);
  });

  it("wraps a thrown string, keeping it as message and cause", () => {
    const tracked = trackedErrorOf("boom");

    expect(tracked).toBeInstanceOf(Error);
    expect(tracked?.message).toBe("boom");
    expect(tracked?.cause).toBe("boom");
  });

  it.each([
    { label: "an object", value: {} },
    { label: "a function", value: () => undefined },
  ])("wraps $label without calling its toString", ({ value }) => {
    const toString = vi.fn(() => "boom");
    const thrown = Object.assign(value, { toString });

    const tracked = trackedErrorOf(thrown);

    expect(toString).not.toHaveBeenCalled();
    expect(tracked?.message).toBe(UNDESCRIBABLE_THROWN_VALUE_MESSAGE);
    expect(tracked?.cause).toBe(thrown);
  });

  it.each([
    {
      label: "an object without prototype",
      thrown: Object.create(null) as unknown,
    },
    {
      label: "a proxy whose prototype lookup throws",
      thrown: new Proxy(
        {},
        {
          getPrototypeOf: () => {
            throw new Error("getPrototypeOf exploded");
          },
        },
      ),
    },
  ])("wraps $label with a fallback message", ({ thrown }) => {
    const tracked = trackedErrorOf(thrown);

    expect(tracked?.message).toBe(UNDESCRIBABLE_THROWN_VALUE_MESSAGE);
    expect(tracked?.cause).toBe(thrown);
  });
});
