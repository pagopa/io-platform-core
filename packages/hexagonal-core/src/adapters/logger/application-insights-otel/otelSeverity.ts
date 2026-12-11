import { SeverityNumber } from "@opentelemetry/api-logs";

import { AppInsightsSeverity } from "../severity.js";

const otelSeverityByAppInsightsSeverity: Readonly<
  Record<AppInsightsSeverity, SeverityNumber>
> = {
  [AppInsightsSeverity.Critical]: SeverityNumber.FATAL,
  [AppInsightsSeverity.Error]: SeverityNumber.ERROR,
  [AppInsightsSeverity.Information]: SeverityNumber.INFO,
  [AppInsightsSeverity.Verbose]: SeverityNumber.DEBUG,
  [AppInsightsSeverity.Warning]: SeverityNumber.WARN,
};

/**
 * Converts an Application Insights severity into the OpenTelemetry
 * `SeverityNumber` expected by the Azure Monitor exporter.
 *
 * The two scales do not overlap (e.g. App Insights `Information` is `1`, OTel
 * `INFO` is `9`), so a type cast is not enough: the value must be converted at
 * runtime.
 */
export const toOtelSeverityNumber = (
  severity: AppInsightsSeverity,
): SeverityNumber => otelSeverityByAppInsightsSeverity[severity];
