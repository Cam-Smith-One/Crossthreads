// Which saved crew member a room agent is. Kept free of imports so tests can load it.
export type CrewMemberRef = { tool: string; alias: string; name: string };
export type SavedTeam = { members: CrewMemberRef[]; lead: string; room: string; id: string };

export const teamKey = (path: string) => "ct-project-team:" + path;

/** The saved crew a room agent belongs to, if this browser launched it. */
export function crewMemberFor(team: SavedTeam | null, room: string, agent: string) {
  if (!team || team.room !== room || !Array.isArray(team.members)) return null;
  const member = team.members.find(m => m.alias + "-" + team.id === agent);
  const lead = team.members.find(m => m.alias === team.lead);
  return member && lead ? { member, lead, team } : null;
}
