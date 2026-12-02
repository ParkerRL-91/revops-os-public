/**
 * Quoting teams for the TEAMS access mode, stored in
 * quoting_teams / quoting_team_members. Members must be users of the same org.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { quotingTeamMembers, quotingTeams } from "@/lib/db/quoting-schema";

export type FieldErrors = Record<string, string[]>;

export interface NormalizedTeamInput {
  name: string;
  memberIds: string[];
}

export interface TeamSummary {
  id: string;
  name: string;
  members: { id: string; name: string; email: string }[];
  createdAt: string;
}

export async function validateTeamInput(
  orgId: string,
  body: unknown
): Promise<{ value?: NormalizedTeamInput; errors: FieldErrors }> {
  const errors: FieldErrors = {};
  const input = (body ?? {}) as Record<string, unknown>;

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) errors.name = ["Team name is required."];
  else if (name.length > 80) errors.name = ["Keep the team name under 80 characters."];

  const rawIds = Array.isArray(input.memberIds) ? input.memberIds : [];
  const memberIds = [...new Set(rawIds.filter((id): id is string => typeof id === "string"))];
  if (memberIds.length > 0) {
    const found = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, orgId), inArray(users.id, memberIds)));
    if (found.length !== memberIds.length) errors.memberIds = ["One or more selected users no longer exist."];
  }

  if (Object.keys(errors).length) return { errors };
  return { value: { name, memberIds }, errors };
}

export async function listTeams(orgId: string): Promise<TeamSummary[]> {
  const [teams, members] = await Promise.all([
    db.select().from(quotingTeams).where(eq(quotingTeams.orgId, orgId)).orderBy(asc(quotingTeams.name)),
    db
      .select({ teamId: quotingTeamMembers.teamId, id: users.id, name: users.name, email: users.email })
      .from(quotingTeamMembers)
      .innerJoin(users, eq(users.id, quotingTeamMembers.userId))
      .where(eq(quotingTeamMembers.orgId, orgId)),
  ]);
  return teams.map((team) => ({
    id: team.id,
    name: team.name,
    members: members
      .filter((m) => m.teamId === team.id)
      .map((m) => ({ id: m.id, name: m.name || m.email, email: m.email })),
    createdAt: team.createdAt.toISOString(),
  }));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// quoting_team_members.user_id is a single-column FK, so the database accepts any org's user.
async function allOrgUsers(tx: Tx, orgId: string, userIds: string[]): Promise<boolean> {
  if (!userIds.length) return true;
  const found = await tx.select({ id: users.id }).from(users).where(and(eq(users.orgId, orgId), inArray(users.id, userIds)));
  return found.length === new Set(userIds).size;
}

/** Returns null, writing nothing, when a member is not a user of this org. */
export async function createTeam(orgId: string, input: NormalizedTeamInput): Promise<{ id: string } | null> {
  return db.transaction(async (tx) => {
    if (!(await allOrgUsers(tx, orgId, input.memberIds))) return null;
    const [team] = await tx.insert(quotingTeams).values({ orgId, name: input.name }).returning({ id: quotingTeams.id });
    if (input.memberIds.length) {
      await tx.insert(quotingTeamMembers).values(input.memberIds.map((userId) => ({ orgId, teamId: team.id, userId })));
    }
    return team;
  });
}

/** Replaces the team's name and members. Writes nothing unless the team and every member are this org's. */
export async function updateTeam(
  orgId: string,
  teamId: string,
  input: NormalizedTeamInput
): Promise<"ok" | "not_found" | "invalid_members"> {
  return db.transaction(async (tx) => {
    if (!(await allOrgUsers(tx, orgId, input.memberIds))) return "invalid_members";
    const updated = await tx
      .update(quotingTeams)
      .set({ name: input.name, updatedAt: new Date() })
      .where(and(eq(quotingTeams.orgId, orgId), eq(quotingTeams.id, teamId)))
      .returning({ id: quotingTeams.id });
    if (!updated.length) return "not_found";
    await tx.delete(quotingTeamMembers).where(and(eq(quotingTeamMembers.orgId, orgId), eq(quotingTeamMembers.teamId, teamId)));
    if (input.memberIds.length) {
      await tx.insert(quotingTeamMembers).values(input.memberIds.map((userId) => ({ orgId, teamId, userId })));
    }
    return "ok";
  });
}

export async function deleteTeam(orgId: string, teamId: string): Promise<boolean> {
  const deleted = await db
    .delete(quotingTeams)
    .where(and(eq(quotingTeams.orgId, orgId), eq(quotingTeams.id, teamId)))
    .returning({ id: quotingTeams.id });
  return deleted.length > 0;
}

/** HubSpot owner ids of every user sharing a team with `userId` in this org (caller included when on a team). */
export async function teammateOwnerIds(orgId: string, userId: string): Promise<string[]> {
  const own = await db
    .select({ teamId: quotingTeamMembers.teamId })
    .from(quotingTeamMembers)
    .where(and(eq(quotingTeamMembers.orgId, orgId), eq(quotingTeamMembers.userId, userId)));
  if (!own.length) return [];
  const rows = await db
    .select({ ownerId: users.hubspotOwnerId })
    .from(quotingTeamMembers)
    .innerJoin(users, and(eq(users.id, quotingTeamMembers.userId), eq(users.orgId, orgId)))
    .where(and(eq(quotingTeamMembers.orgId, orgId), inArray(quotingTeamMembers.teamId, own.map((m) => m.teamId))));
  return [...new Set(rows.map((r) => r.ownerId).filter((id): id is string => !!id))];
}
