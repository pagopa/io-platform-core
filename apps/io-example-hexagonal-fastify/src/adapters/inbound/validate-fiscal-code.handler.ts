import type { Logger } from "@pagopa/hexagonal-core/domain/ports";
import type { FastifyInstance } from "fastify";

import { defineRoute } from "@pagopa/hexagonal-core/adapters";
import {
  type ErrorResponderConfig,
  mountFastifyRoute,
  ProblemJson,
} from "@pagopa/hexagonal-fastify";

import type { ValidateFiscalCodeUseCase } from "../../application/use-cases/validate-fiscal-code.use-case.js";

import { FiscalCodeValidationSchema } from "../../domain/entities/fiscal-code-validation.entity.js";

export const validateFiscalCodeContract = defineRoute({
  description:
    "Validates the fiscal code format and returns the input unchanged. Does not verify the checksum.",
  method: "post",
  operationId: "validateFiscalCode",
  path: "/api/v1/examples/fiscal-code/validate",
  request: { body: FiscalCodeValidationSchema },
  response: { 200: FiscalCodeValidationSchema, 400: ProblemJson },
  summary: "Validate a fiscal code",
  tags: ["examples"],
});

export const mountValidateFiscalCodeHandler = (
  server: FastifyInstance,
  useCase: ValidateFiscalCodeUseCase,
  config?: ErrorResponderConfig,
  logger?: Logger,
): void => {
  mountFastifyRoute(
    server,
    {
      contract: validateFiscalCodeContract,
      inputMapper: (req) => req.body,
      logger: logger?.with({ component: "validateFiscalCode" }),
      useCase,
    },
    config,
  );
};
