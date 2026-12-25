import { describe, expect, it } from "vitest";

import { LegacyCIDRSchema } from "../legacyCIDR.value-object.js";

describe("LegacyCIDRSchema", () => {
  it.each([
    "192.168.1.1",
    "10.0.0.0/8",
    "0.0.0.0/0",
    "255.255.255.255/32",
    "256.0.0.1",
    // the following are still accepted due to legacy CIDR format not enforcing IPv4 range
    "999.999.999.999/32",
    "010.00.032.025/32",
  ])("accepts %j unchanged", (input) => {
    expect(LegacyCIDRSchema.parse(input)).toBe(input);
  });

  it.each([
    "192.168.1.1/33",
    "192.168.1.1/-1",
    "192.168.1/24",
    "2001:db8::1/32",
    "",
  ])("rejects %j", (input) => {
    expect(LegacyCIDRSchema.safeParse(input).success).toBe(false);
  });
});
