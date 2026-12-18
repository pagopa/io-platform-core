import type { UseCase } from "@pagopa/hexagonal-core/domain/ports";
import type { FiscalCode } from "@pagopa/hexagonal-core/domain/value-objects";

import { ok } from "neverthrow";

export type ValidateFiscalCodeUseCase = UseCase<
  ValidateFiscalCodeInput,
  ValidateFiscalCodeInput,
  never
>;

interface ValidateFiscalCodeInput {
  fiscalCode: FiscalCode;
}

export const makeValidateFiscalCodeUseCase =
  (): ValidateFiscalCodeUseCase => async (input) =>
    ok(input);
