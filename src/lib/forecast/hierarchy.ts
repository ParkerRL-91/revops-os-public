/**
 * Team Hierarchy Builder — RevOps OS
 *
 * Derives sales team hierarchy from HubSpot owner data stored as crm_objects.
 * Used by for hierarchy rollup & drill-down.
 */

// ─── Types ──────────────────────────────────────────────────────

export interface TeamMember {
  userId: string;
  hubspotId: string;
  name: string;
  email: string;
}

export interface Team {
  teamName: string;
  members: TeamMember[];
}

export interface TeamHierarchy {
  teams: Team[];
}

interface OwnerProperties {
  email?: string;
  firstname?: string;
  firstName?: string;
  lastname?: string;
  lastName?: string;
  teams?: string; // JSON array or comma-separated
  team?: string;
  userId?: string;
  [key: string]: unknown;
}

// ─── Builder ────────────────────────────────────────────────────

/**
 * Build team hierarchy from HubSpot owner objects.
 * If no team data exists, returns a single "All Reps" team.
 */
export function buildTeamHierarchy(
  owners: Array<{ hubspotId: string; properties: OwnerProperties }>
): TeamHierarchy {
  if (!owners || owners.length === 0) {
    return { teams: [] };
  }

  const teamMap = new Map<string, TeamMember[]>();

  for (const owner of owners) {
    const props = owner.properties;
    const name = [
      props.firstname || props.firstName || "",
      props.lastname || props.lastName || "",
    ]
      .filter(Boolean)
      .join(" ") || props.email || owner.hubspotId;

    const member: TeamMember = {
      userId: props.userId || owner.hubspotId,
      hubspotId: owner.hubspotId,
      name,
      email: props.email || "",
    };

    // Extract team name from properties
    let teamName = "All Reps"; // default
    if (props.teams) {
      try {
        const parsed = JSON.parse(props.teams);
        if (Array.isArray(parsed) && parsed.length > 0) {
          teamName = String(parsed[0].name || parsed[0] || "All Reps");
        }
      } catch {
        teamName = String(props.teams).split(",")[0]?.trim() || "All Reps";
      }
    } else if (props.team) {
      teamName = String(props.team);
    }

    const list = teamMap.get(teamName) ?? [];
    list.push(member);
    teamMap.set(teamName, list);
  }

  const teams: Team[] = Array.from(teamMap.entries()).map(([teamName, members]) => ({
    teamName,
    members: members.sort((a, b) => a.name.localeCompare(b.name)),
  }));

  return { teams: teams.sort((a, b) => a.teamName.localeCompare(b.teamName)) };
}
