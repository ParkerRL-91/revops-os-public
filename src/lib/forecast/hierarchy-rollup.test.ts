import { describe, it, expect } from "vitest";
import { rollupHierarchy } from "./hierarchy-rollup";
import { buildTeamHierarchy } from "./hierarchy";
import type { TeamHierarchy } from "./hierarchy";

describe("buildTeamHierarchy", () => {
  it("creates flat team when no team data", () => {
    const owners = [
      { hubspotId: "1", properties: { firstname: "Alice", lastname: "Smith", email: "alice@test.com" } },
      { hubspotId: "2", properties: { firstname: "Bob", lastname: "Jones", email: "bob@test.com" } },
    ];
    const hierarchy = buildTeamHierarchy(owners);
    expect(hierarchy.teams).toHaveLength(1);
    expect(hierarchy.teams[0].teamName).toBe("All Reps");
    expect(hierarchy.teams[0].members).toHaveLength(2);
  });

  it("groups by team property", () => {
    const owners = [
      { hubspotId: "1", properties: { firstname: "Alice", lastname: "Smith", team: "Enterprise" } },
      { hubspotId: "2", properties: { firstname: "Bob", lastname: "Jones", team: "SMB" } },
      { hubspotId: "3", properties: { firstname: "Carol", lastname: "Lee", team: "Enterprise" } },
    ];
    const hierarchy = buildTeamHierarchy(owners);
    expect(hierarchy.teams).toHaveLength(2);
    const enterprise = hierarchy.teams.find((t) => t.teamName === "Enterprise");
    expect(enterprise?.members).toHaveLength(2);
  });

  it("returns empty when no owners", () => {
    expect(buildTeamHierarchy([]).teams).toHaveLength(0);
  });

  it("extracts name from firstName/lastName", () => {
    const owners = [
      { hubspotId: "1", properties: { firstName: "Alice", lastName: "Smith" } },
    ];
    const hierarchy = buildTeamHierarchy(owners);
    expect(hierarchy.teams[0].members[0].name).toBe("Alice Smith");
  });
});

describe("rollupHierarchy", () => {
  const hierarchy: TeamHierarchy = {
    teams: [
      {
        teamName: "Team A",
        members: [
          { userId: "u1", hubspotId: "h1", name: "Rep 1", email: "r1@test.com" },
          { userId: "u2", hubspotId: "h2", name: "Rep 2", email: "r2@test.com" },
        ],
      },
      {
        teamName: "Team B",
        members: [
          { userId: "u3", hubspotId: "h3", name: "Rep 3", email: "r3@test.com" },
        ],
      },
    ],
  };

  it("rolls up rep → team → org", () => {
    const submissions = [
      { userId: "u1", submittedAmount: 100000, overrideAmount: null, forecastCategory: "COMMIT" },
      { userId: "u2", submittedAmount: 200000, overrideAmount: 180000, forecastCategory: "COMMIT" },
      { userId: "u3", submittedAmount: 150000, overrideAmount: null, forecastCategory: "COMMIT" },
    ];
    const wp = new Map([["u1", 50000], ["u2", 60000], ["u3", 70000]]);
    const targets = new Map([["u1", 120000], ["u2", 200000], ["u3", 160000]]);

    const result = rollupHierarchy(hierarchy, submissions, wp, targets);

    // Org totals
    expect(result.submitted).toBe(450000); // 100k + 200k + 150k
    expect(result.effective).toBe(430000); // 100k + 180k + 150k

    // Team A
    const teamA = result.teams.find((t) => t.teamName === "Team A")!;
    expect(teamA.submitted).toBe(300000);
    expect(teamA.effective).toBe(280000); // 100k + 180k (override applied)

    // Team B
    const teamB = result.teams.find((t) => t.teamName === "Team B")!;
    expect(teamB.submitted).toBe(150000);
  });

  it("calculates gap correctly", () => {
    const submissions = [
      { userId: "u1", submittedAmount: 80000, overrideAmount: null, forecastCategory: "COMMIT" },
    ];
    const targets = new Map([["u1", 120000]]);

    const result = rollupHierarchy(hierarchy, submissions, new Map(), targets);
    const rep = result.teams[0].reps[0];
    expect(rep.gap).toBe(40000); // 120k target - 80k effective
  });

  it("handles rep with no submission", () => {
    const result = rollupHierarchy(hierarchy, [], new Map(), new Map());
    expect(result.submitted).toBe(0);
    expect(result.teams[0].reps[0].submitted).toBe(0);
    expect(result.teams[0].reps[0].effective).toBe(0);
  });

  it("handles single team hierarchy", () => {
    const singleTeam: TeamHierarchy = {
      teams: [{ teamName: "All Reps", members: [{ userId: "u1", hubspotId: "h1", name: "Solo", email: "" }] }],
    };
    const submissions = [{ userId: "u1", submittedAmount: 50000, overrideAmount: null, forecastCategory: "COMMIT" }];
    const result = rollupHierarchy(singleTeam, submissions, new Map(), new Map());
    expect(result.teams).toHaveLength(1);
    expect(result.submitted).toBe(50000);
  });
});
