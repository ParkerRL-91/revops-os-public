import { describe, it, expect } from "vitest";
import { z } from "zod";
import { describeObjectSchema, describeSectionSchema } from "./json-schema-lite";
import { CONFIG_REGISTRY } from "./registry";

describe("describeObjectSchema — the ~6 supported field kinds", () => {
  const schema = z
    .object({
      name: z.string().default("acme"),
      cap: z.number().min(12).max(120).default(36),
      count: z.number().int().min(1).max(12).default(1),
      enabled: z.boolean().default(true),
      mode: z.enum(["a", "b", "c"]).default("a"),
      tags: z.array(z.string()).default([]),
      overrides: z.record(z.string(), z.string()).default({}),
    })
    .strip();

  const { fields } = describeObjectSchema(schema);
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));

  it("describes a string field", () => {
    expect(byKey.name).toEqual({ key: "name", kind: "string", default: "acme" });
  });

  it("describes a number field with min/max bounds", () => {
    expect(byKey.cap).toEqual({ key: "cap", kind: "number", default: 36, min: 12, max: 120, isInt: false });
  });

  it("marks an integer-constrained number field isInt", () => {
    expect(byKey.count.isInt).toBe(true);
    expect(byKey.count.min).toBe(1);
    expect(byKey.count.max).toBe(12);
  });

  it("describes a boolean field", () => {
    expect(byKey.enabled).toEqual({ key: "enabled", kind: "boolean", default: true });
  });

  it("describes an enum field with its options", () => {
    expect(byKey.mode).toEqual({ key: "mode", kind: "enum", default: "a", options: ["a", "b", "c"] });
  });

  it("describes an array field as itemKind string", () => {
    expect(byKey.tags).toEqual({ key: "tags", kind: "array", default: [], itemKind: "string" });
  });

  it("describes a record field as itemKind string", () => {
    expect(byKey.overrides).toEqual({ key: "overrides", kind: "record", default: {}, itemKind: "string" });
  });

  it("never throws on a schema with an unsupported nested-object field — it is silently omitted", () => {
    const withNested = z.object({
      plain: z.string().default("x"),
      nested: z.object({ inner: z.string().default("y") }).default({ inner: "y" }),
    });
    expect(() => describeObjectSchema(withNested)).not.toThrow();
    const described = describeObjectSchema(withNested);
    expect(described.fields.map((f) => f.key)).toEqual(["plain"]);
  });

  it("returns an empty field list, never throws, for a non-object input", () => {
    expect(describeObjectSchema(z.string())).toEqual({ fields: [] });
    expect(() => describeObjectSchema(undefined)).not.toThrow();
    expect(() => describeObjectSchema(null)).not.toThrow();
  });
});

describe("describeSectionSchema — live registry sections stay describable", () => {
  it("describes the features section (a bare record schema) as a single whole-section field", () => {
    const { fields } = describeSectionSchema("features", CONFIG_REGISTRY.features.schema);
    expect(fields).toEqual([{ key: "features", kind: "record", default: expect.any(Object), itemKind: "string" }]);
  });

  it("describes arrConfig's fields including its enum and bounded numbers", () => {
    const { fields } = describeSectionSchema("arrConfig", CONFIG_REGISTRY.arrConfig.schema);
    const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
    expect(byKey.methodology.kind).toBe("enum");
    expect(byKey.methodology.options).toEqual(["hs_arr", "net_amount", "hybrid"]);
    expect(byKey.termCapMonths.kind).toBe("number");
    expect(byKey.termCapMonths.min).toBe(12);
    expect(byKey.termCapMonths.max).toBe(120);
  });

  it("every registered section is describable without throwing", () => {
    for (const def of Object.values(CONFIG_REGISTRY)) {
      expect(() => describeSectionSchema(def.key, def.schema)).not.toThrow();
    }
  });
});
