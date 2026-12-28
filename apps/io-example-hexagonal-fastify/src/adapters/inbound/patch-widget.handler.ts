import type { Logger } from "@pagopa/hexagonal-core/domain/ports";
import type { FastifyInstance } from "fastify";

import { defineRoute } from "@pagopa/hexagonal-core/adapters";
import {
  type ErrorResponderConfig,
  mountFastifyRoute,
  ProblemJson,
} from "@pagopa/hexagonal-fastify";

import type { PatchWidgetUseCase } from "../../application/use-cases/patch-widget.use-case.js";

import { WidgetIdPathSchema } from "../../domain/entities/widget-id.entity.js";
import { PatchWidgetSchema } from "../../domain/entities/widget-mutation.entity.js";
import { WidgetSchema } from "../../domain/entities/widget.entity.js";

/**
 * Route contract for partially updating a widget by id.
 *
 * The adapter validates the widget id and partial body before the application
 * use case is invoked, documenting validation and generic errors as problem+json.
 */
export const patchWidgetContract = defineRoute({
  description:
    "Applies a partial update to the widget identified by the supplied id.",
  method: "patch",
  operationId: "patchWidget",
  path: "/api/v1/widgets/{id}",
  request: { body: PatchWidgetSchema, path: WidgetIdPathSchema },
  response: { 200: WidgetSchema, 400: ProblemJson, 500: ProblemJson },
  summary: "Patch a widget",
  tags: ["widgets"],
});

/**
 * Mounts the patch widget HTTP handler on the provided Fastify server.
 *
 * @param server Fastify instance that receives the route.
 * @param useCase Application use case invoked with the validated id and patch.
 */
export const mountPatchWidgetHandler = (
  server: FastifyInstance,
  useCase: PatchWidgetUseCase,
  config?: ErrorResponderConfig,
  logger?: Logger,
): void => {
  mountFastifyRoute(
    server,
    {
      contract: patchWidgetContract,
      inputMapper: (req) => ({
        description: req.body.description,
        id: req.path.id,
        name: req.body.name,
      }),
      logger: logger?.with({ component: "patchWidget" }),
      useCase,
    },
    config,
  );
};
