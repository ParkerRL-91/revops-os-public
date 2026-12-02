/**
 * Hierarchy Rollup — RevOps OS
 *
 * Aggregates forecast data at rep, team, and org levels.
 * Combines submissions, overrides, weighted pipeline, and targets.
 */

import type { TeamHierarchy } from "./hierarchy";
import { getEffectiveAmount } from "./submissions";

// ─── Types ──────────────────────────────────────────────────────

export interface RepForecast {
  userId: string;
  name: string;
  submitted: number;
  overridden: number;
  effective: number;
  weightedPipeline: number;
  target: number;
  gap: number;
}

export interface TeamForecast {
  teamName: string;
  reps: RepForecast[];
  submitted: number;
  overridden: number;
  effective: number;
  weightedPipeline: number;
  target: number;
  gap: number;
}

export interface OrgForecast {
  submitted: number;
  overridden: number;
  effective: number;
  weightedPipeline: number;
  target: number;
  gap: number;
  teams: TeamForecast[];
}

interface SubmissionRow {
  userId: string;
  submittedAmount: number;
  overrideAmount: number | null;
  forecastCategory: string;
}

// ─── Rollup ─────────────────────────────────────────────────────

/**
 * Roll up forecast data from rep → team → org.
 *
 * @param hierarchy - Team structure from buildTeamHierarchy()
 * @param submissions - All submissions for the scenario + period
 * @param weightedPipelineByUser - Map of userId → weighted pipeline amount
 * @param targetByUser - Map of userId → quarterly target amount
 */
export function rollupHierarchy(
  hierarchy: TeamHierarchy,
  submissions: SubmissionRow[],
  weightedPipelineByUser: Map<string, number>,
  targetByUser: Map<string, number>
): OrgForecast {
  // Group submissions by user: sum across categories
  const submissionsByUser = new Map<string, { submitted: number; overridden: number; effective: number }>();
  for (const s of submissions) {
    const existing = submissionsByUser.get(s.userId) ?? { submitted: 0, overridden: 0, effective: 0 };
    existing.submitted += s.submittedAmount;
    const eff = getEffectiveAmount(s);
    existing.effective += eff;
    existing.overridden += s.overrideAmount ?? s.submittedAmount;
    submissionsByUser.set(s.userId, existing);
  }

  const teams: TeamForecast[] = hierarchy.teams.map((team) => {
    const reps: RepForecast[] = team.members.map((member) => {
      const sub = submissionsByUser.get(member.userId) ?? { submitted: 0, overridden: 0, effective: 0 };
      const wp = weightedPipelineByUser.get(member.userId) ?? 0;
      const target = targetByUser.get(member.userId) ?? 0;
      const gap = target - sub.effective;

      return {
        userId: member.userId,
        name: member.name,
        submitted: sub.submitted,
        overridden: sub.overridden,
        effective: sub.effective,
        weightedPipeline: wp,
        target,
        gap,
      };
    });

    const teamSubmitted = reps.reduce((s, r) => s + r.submitted, 0);
    const teamOverridden = reps.reduce((s, r) => s + r.overridden, 0);
    const teamEffective = reps.reduce((s, r) => s + r.effective, 0);
    const teamWP = reps.reduce((s, r) => s + r.weightedPipeline, 0);
    const teamTarget = reps.reduce((s, r) => s + r.target, 0);

    return {
      teamName: team.teamName,
      reps,
      submitted: teamSubmitted,
      overridden: teamOverridden,
      effective: teamEffective,
      weightedPipeline: teamWP,
      target: teamTarget,
      gap: teamTarget - teamEffective,
    };
  });

  const orgSubmitted = teams.reduce((s, t) => s + t.submitted, 0);
  const orgOverridden = teams.reduce((s, t) => s + t.overridden, 0);
  const orgEffective = teams.reduce((s, t) => s + t.effective, 0);
  const orgWP = teams.reduce((s, t) => s + t.weightedPipeline, 0);
  const orgTarget = teams.reduce((s, t) => s + t.target, 0);

  return {
    submitted: orgSubmitted,
    overridden: orgOverridden,
    effective: orgEffective,
    weightedPipeline: orgWP,
    target: orgTarget,
    gap: orgTarget - orgEffective,
    teams,
  };
}
