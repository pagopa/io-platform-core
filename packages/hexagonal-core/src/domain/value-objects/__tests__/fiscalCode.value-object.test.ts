import { describe, expect, it } from "vitest";

import { FiscalCodeSchema } from "../fiscalCode.value-object.js";

describe("FiscalCodeSchema", () => {
  it.each(["RSSMRA85T10A562S", "RSSMRAU5T10A562S", "RSSMRAURTMLARSNZ"])(
    "accepts %j unchanged",
    (input) => {
      expect(FiscalCodeSchema.parse(input)).toBe(input);
    },
  );

  it.each([
    "rssmra85t10a562s",
    "RSSMRA85t10A562S",
    "RSSMRAurTMLARSNZ",
    "RSSMRAI5T10A562S",
    "RSSMRA85F10A562S",
    "RSSMRA85T10A562",
    "INVALID",
    "",
  ])("rejects %j", (input) => {
    expect(FiscalCodeSchema.safeParse(input).success).toBe(false);
  });
});
