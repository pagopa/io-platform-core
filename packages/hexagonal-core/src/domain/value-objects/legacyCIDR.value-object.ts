import { z } from "zod";

/** Unique symbol used to distinguish legacy CIDR values from other strings. */
export const LegacyCIDRBrand = Symbol("LegacyCIDR");

/**
 * Mirrors the pattern in the OpenAPI source used to generate API schemas:
 * https://github.com/pagopa/io-functions-commons/blob/b94217612748c8c068c3a1f9b1e0817aa22d0cd5/openapi/definitions_v2.yaml#L1362
 */
const cidrRegex =
  /^([0-9]{1,3}[.]){3}[0-9]{1,3}(\/([0-9]|[1-2][0-9]|3[0-2]))?$/;

/**
 * Explicitly typing the schema preserves its Zod brand in the exported API.
 */
export type LegacyCIDRSchemaType = z.core.$ZodBranded<
  z.ZodString,
  typeof LegacyCIDRBrand,
  "out"
>;

/** Zod schema for the legacy IPv4 CIDR format (the prefix length is optional). */
export const LegacyCIDRSchema: LegacyCIDRSchemaType = z
  .string()
  .regex(cidrRegex, "Invalid CIDR format")
  .brand(LegacyCIDRBrand);

/** A string matching the legacy CIDR format (branded `string`). */
export type LegacyCIDR = z.infer<typeof LegacyCIDRSchema>;
