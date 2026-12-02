import { describe, it, expect } from "vitest";
import { REMEDIATIONS, findRemediation, getRemediationById } from "./remediations";
import { BUILT_IN_CHECKS } from "./built-in-checks";

describe("Remediation Registry", () => {
  describe("REMEDIATIONS", () => {
    it("has at least 10 built-in remediations", () => {
      expect(REMEDIATIONS.length).toBeGreaterThanOrEqual(10);
    });

    it("all remediations have required fields", () => {
      for (const rem of REMEDIATIONS) {
        expect(rem.id).toBeTruthy();
        expect(rem.checkKeys.length).toBeGreaterThan(0);
        expect(rem.description).toBeTruthy();
        expect(rem.fixLabel).toBeTruthy();
        expect(typeof rem.previewFn).toBe("function");
        expect(typeof rem.applyFn).toBe("function");
      }
    });

    it("all remediations have unique IDs", () => {
      const ids = REMEDIATIONS.map((r) => r.id);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size).toBe(ids.length);
    });

    it("no two remediations share the same check key", () => {
      const allKeys: string[] = [];
      for (const rem of REMEDIATIONS) {
        allKeys.push(...rem.checkKeys);
      }
      const uniqueKeys = new Set(allKeys);
      expect(uniqueKeys.size).toBe(allKeys.length);
    });

    // every remediation's checkKeys must reference a real
    // BUILT_IN_CHECKS key, or the "Fix" button on the Data Quality page
    // silently never renders (REMEDIATION_MAP[check.checkConfig.check] misses).
    it("every remediation checkKey exists in BUILT_IN_CHECKS", () => {
      const validKeys = new Set(BUILT_IN_CHECKS.map((c) => c.key));
      for (const rem of REMEDIATIONS) {
        for (const key of rem.checkKeys) {
          expect(validKeys.has(key), `checkKey "${key}" on remediation "${rem.id}" is not a real BUILT_IN_CHECKS key`).toBe(true);
        }
      }
    });
  });

  describe("findRemediation", () => {
    it("finds remediation for deal_missing_close_date", () => {
      const rem = findRemediation("deal_missing_close_date");
      expect(rem).toBeDefined();
      expect(rem!.id).toBe("fix_missing_close_date");
    });

    it("finds remediation for deal_missing_owner", () => {
      const rem = findRemediation("deal_missing_owner");
      expect(rem).toBeDefined();
      expect(rem!.id).toBe("fix_missing_deal_owner");
    });

    it("returns undefined for unknown check key", () => {
      const rem = findRemediation("nonexistent_check");
      expect(rem).toBeUndefined();
    });
  });

  describe("getRemediationById", () => {
    it("finds remediation by ID", () => {
      const rem = getRemediationById("fix_missing_amount");
      expect(rem).toBeDefined();
      expect(rem!.fixLabel).toBe("Set amount to 0");
    });

    it("returns undefined for unknown ID", () => {
      const rem = getRemediationById("nonexistent_id");
      expect(rem).toBeUndefined();
    });

    it("returns the same object as findRemediation for matching check key", () => {
      const byKey = findRemediation("deal_missing_stage");
      const byId = getRemediationById("fix_missing_stage");
      expect(byKey).toBe(byId);
    });
  });
});
