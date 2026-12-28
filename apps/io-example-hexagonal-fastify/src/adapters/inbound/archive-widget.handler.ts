import type { Logger } from "@pagopa/hexagonal-core/domain/ports";
import type { FastifyInstance } from "fastify";

import { defineRoute } from "@pagopa/hexagonal-core/adapters";
import {
  type ErrorResponderConfig,
  mountFastifyRoute,
  ProblemJson,
} from "@pagopa/hexagonal-fastify";

import type { ArchiveWidgetUseCase } from "../../application/use-cases/archive-widget.use-case.js";

import { WidgetIdPathSchema } from "../../domain/entities/widget-id.entity.js";

export const archiveWidgetContract = defineRoute({
  description:
    "Archives the widget and returns 204 No Content. The use case still returns a value, but the contract strips the body.",
  method: "post",
  operationId: "archiveWidget",
  path: "/api/v1/widgets/{id}/archive",
  request: { path: WidgetIdPathSchema },
  response: { 204: {}, 400: ProblemJson, 500: ProblemJson },
  summary: "Archive a widget",
  tags: ["widgets"],
});

export const mountArchiveWidgetHandler = (
  server: FastifyInstance,
  useCase: ArchiveWidgetUseCase,
  config?: ErrorResponderConfig,
  logger?: Logger,
): void => {
  mountFastifyRoute(
    server,
    {
      contract: archiveWidgetContract,
      inputMapper: (req) => ({ id: req.path.id }),
      logger: logger?.with({ component: "archiveWidget" }),
      useCase,
    },
    config,
  );
};
