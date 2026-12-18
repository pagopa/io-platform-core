import type { Logger } from "@pagopa/hexagonal-core/domain/ports";
import type { ErrorResponderConfig } from "@pagopa/hexagonal-fastify";

import { noopLogger } from "@pagopa/hexagonal-core/adapters/logger";
import fastify, { type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";

import {
  mountArchiveWidgetHandler,
  mountAuthenticatedWidgetSummaryHandler,
  mountCreateWidgetHandler,
  mountDeleteWidgetHandler,
  mountGetWidgetAccessHandler,
  mountGetWidgetAuditHandler,
  mountGetWidgetHandler,
  mountGetWidgetSummaryHandler,
  mountListWidgetsHandler,
  mountPatchWidgetHandler,
  mountRefreshWidgetHandler,
  mountReplaceWidgetHandler,
  mountValidateFiscalCodeHandler,
} from "./adapters/inbound/index.js";
import { makeArchiveWidgetUseCase } from "./application/use-cases/archive-widget.use-case.js";
import { makeCreateWidgetUseCase } from "./application/use-cases/create-widget.use-case.js";
import { makeDeleteWidgetUseCase } from "./application/use-cases/delete-widget.use-case.js";
import { makeGetWidgetAccessUseCase } from "./application/use-cases/get-widget-access.use-case.js";
import { makeGetWidgetAuditUseCase } from "./application/use-cases/get-widget-audit.use-case.js";
import { makeGetWidgetSummaryUseCase } from "./application/use-cases/get-widget-summary.use-case.js";
import { makeGetWidgetUseCase } from "./application/use-cases/get-widget.use-case.js";
import { makeListWidgetsUseCase } from "./application/use-cases/list-widgets.use-case.js";
import { makePatchWidgetUseCase } from "./application/use-cases/patch-widget.use-case.js";
import { makeRefreshWidgetUseCase } from "./application/use-cases/refresh-widget.use-case.js";
import { makeReplaceWidgetUseCase } from "./application/use-cases/replace-widget.use-case.js";
import { makeValidateFiscalCodeUseCase } from "./application/use-cases/validate-fiscal-code.use-case.js";

const errorResponderConfig: ErrorResponderConfig = {
  typeBaseUrl: "https://example.pagopa.it/problems/",
};

/**
 * Creates the Fastify application and mounts all widget routes directly.
 *
 * The adapter is registry-free: route contracts are mounted on Fastify only, and
 * no OpenAPI registry is created or returned by this factory.
 *
 * @returns The configured Fastify server instance.
 */
export const createApp = (
  telemetryTestLogger: Logger = noopLogger,
): { server: FastifyInstance } => {
  const server = fastify();

  server.post("/_test/telemetry", async (_request, reply) => {
    const telemetryTestId = randomUUID();
    const logger = telemetryTestLogger.with({ telemetryTestId });

    logger.debug("Telemetry test: debug");
    logger.info("Telemetry test: info");
    logger.warn("Telemetry test: warn");
    logger.error("Telemetry test: error");
    logger.trackEvent({ name: "TelemetryTestEvent" });
    logger.trackUnsampledEvent({ name: "TelemetryTestUnsampledEvent" });
    logger.trackException({ error: new Error("Telemetry test: exception") });

    return reply.code(202).send({ telemetryTestId });
  });

  mountListWidgetsHandler(
    server,
    makeListWidgetsUseCase(),
    errorResponderConfig,
  );
  mountGetWidgetHandler(server, makeGetWidgetUseCase(), errorResponderConfig);
  mountCreateWidgetHandler(
    server,
    makeCreateWidgetUseCase(),
    errorResponderConfig,
  );
  mountReplaceWidgetHandler(
    server,
    makeReplaceWidgetUseCase(),
    errorResponderConfig,
  );
  mountPatchWidgetHandler(
    server,
    makePatchWidgetUseCase(),
    errorResponderConfig,
  );
  mountDeleteWidgetHandler(
    server,
    makeDeleteWidgetUseCase(),
    errorResponderConfig,
  );
  mountGetWidgetAuditHandler(
    server,
    makeGetWidgetAuditUseCase(),
    errorResponderConfig,
  );
  mountGetWidgetSummaryHandler(
    server,
    makeGetWidgetSummaryUseCase(),
    errorResponderConfig,
  );
  mountAuthenticatedWidgetSummaryHandler(
    server,
    makeGetWidgetSummaryUseCase(),
    errorResponderConfig,
  );
  mountGetWidgetAccessHandler(
    server,
    makeGetWidgetAccessUseCase(),
    errorResponderConfig,
  );
  mountRefreshWidgetHandler(
    server,
    makeRefreshWidgetUseCase(),
    errorResponderConfig,
  );
  mountArchiveWidgetHandler(
    server,
    makeArchiveWidgetUseCase(),
    errorResponderConfig,
  );

  mountValidateFiscalCodeHandler(
    server,
    makeValidateFiscalCodeUseCase(),
    errorResponderConfig,
  );

  return { server };
};
