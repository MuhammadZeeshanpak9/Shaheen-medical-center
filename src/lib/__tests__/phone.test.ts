import { describe, expect, it } from "vitest";
import { normalizePkPhone, PHONE_FIXTURES } from "@/lib/phone";

describe("normalizePkPhone", () => {
  for (const { input, expected } of PHONE_FIXTURES) {
    it(`normalizes ${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, () => {
      expect(normalizePkPhone(input)).toBe(expected);
    });
  }
});
