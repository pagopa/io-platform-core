import { noopLogger } from "@pagopa/hexagonal-core/adapters/logger";
import { makeDefaultApplicationInsightsLogger } from "@pagopa/hexagonal-core/adapters/logger/application-insights-otel";

import { createApp } from "./createApp.js";

const logger = process.env.APPLICATIONINSIGHTS_CONNECTION_STRING?.trim()
  ? makeDefaultApplicationInsightsLogger({
      // The telemetry test endpoint also emits a debug trace.
      minLevel: "debug",
      serviceName: "io-example-hexagonal-fastify",
    })
  : noopLogger;

const reportFailure = (phase: "shutdown" | "startup", failure: unknown) => {
  const error = failure instanceof Error ? failure : new Error(String(failure));
  logger.trackException({ error, properties: { phase } });
  if (logger === noopLogger) {
    process.stderr.write(`Server ${phase} failed: ${error.message}\n`);
  }
  process.exitCode = 1;
};

/** Starts the Fastify HTTP server for the example application. */
const main = async (): Promise<void> => {
  const { server } = createApp(logger);
  let stopping = false;

  const shutdown = async (): Promise<void> => {
    if (stopping) {
      return;
    }
    stopping = true;

    try {
      await server.close();
    } catch (error) {
      reportFailure("shutdown", error);
    } finally {
      await logger.flush();
    }
  };

  try {
    const address = await server.listen({ port: 7072 });
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());

    logger.info("Server listening", { address });
  } catch (error) {
    reportFailure("startup", error);
    await shutdown();
  }
};

await main();
