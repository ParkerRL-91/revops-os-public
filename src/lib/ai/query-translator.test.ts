import { describe, it, expect } from "vitest";
import { validateQuery } from "./query-translator";

describe("validateQuery", () => {
  it("accepts valid SELECT with org_id param", () => {
    const result = validateQuery("SELECT * FROM crm_objects WHERE org_id = $1 LIMIT 10");
    expect(result.valid).toBe(true);
  });

  it("rejects INSERT statement", () => {
    const result = validateQuery("INSERT INTO crm_objects VALUES ($1, 'test')");
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("SELECT");
  });

  it("rejects DELETE statement", () => {
    const result = validateQuery("DELETE FROM crm_objects WHERE org_id = $1");
    expect(result.valid).toBe(false);
  });

  it("rejects UPDATE statement", () => {
    const result = validateQuery("UPDATE crm_objects SET properties = '{}' WHERE org_id = $1");
    expect(result.valid).toBe(false);
  });

  it("rejects DROP TABLE", () => {
    const result = validateQuery("DROP TABLE crm_objects");
    expect(result.valid).toBe(false);
  });

  it("rejects query without $1 parameter", () => {
    const result = validateQuery("SELECT * FROM crm_objects WHERE org_id = 'hardcoded'");
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("$1");
  });

  it("rejects multi-statement queries (semicolon)", () => {
    const result = validateQuery("SELECT * FROM crm_objects WHERE org_id = $1; DROP TABLE users");
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("Multi-statement");
  });

  it("rejects queries with SQL comments (--)", () => {
    const result = validateQuery("SELECT * FROM crm_objects WHERE org_id = $1 -- AND admin = true");
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("Comments");
  });

  it("rejects queries with block comments", () => {
    const result = validateQuery("SELECT * FROM crm_objects WHERE org_id = $1 /* AND admin = true */");
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("Comments");
  });

  it("accepts complex valid query", () => {
    const result = validateQuery(
      `SELECT co.properties->>'dealname' AS name, (co.properties->>'amount')::numeric AS amount
       FROM crm_objects co
       WHERE co.org_id = $1 AND co.object_type = 'deals'
       ORDER BY amount DESC
       LIMIT 10`
    );
    expect(result.valid).toBe(true);
  });

  it("accepts query with JOIN", () => {
    const result = validateQuery(
      `SELECT co.properties->>'dealname', dsh.to_stage_label
       FROM crm_objects co
       JOIN deal_stage_history dsh ON dsh.deal_hubspot_id = co.hubspot_id
       WHERE co.org_id = $1 AND dsh.org_id = $1`
    );
    expect(result.valid).toBe(true);
  });
});
