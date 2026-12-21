import { FiscalCodeSchema } from "@pagopa/hexagonal-core/domain/value-objects";
import { z } from "zod";

export const FiscalCodeValidationSchema = z.object({
  fiscalCode: FiscalCodeSchema.meta({
    example: "RSSMRA85T10A562S",
    id: "FiscalCode",
  }),
});
