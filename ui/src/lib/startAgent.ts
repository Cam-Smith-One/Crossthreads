// Start an away crew member again. Agents launched from "Connect agents" stop
// listening after a long idle spell; this opens a fresh terminal session for
// the same member, which catches up on the room and answers what it missed.
import { crewProjectFolder, crewSession, type ProjectMember } from "@/api";
import { crewMemberFor, teamKey, type SavedTeam } from "./crewMember";

function readTeam(path: string): SavedTeam | null {
  try { return JSON.parse(localStorage.getItem(teamKey(path)) || "null"); } catch { return null; }
}

export async function restartableAgents(room: string): Promise<Set<string>> {
  const { folder } = await crewProjectFolder(room);
  const team = folder ? readTeam(folder) : null;
  if (!team || team.room !== room || !Array.isArray(team.members) || !team.members.some(member => member.alias === team.lead)) return new Set();
  return new Set([team.lead, ...team.members.map(member => member.alias)].map(alias => alias + "-" + team.id));
}

export async function startAgent(room: string, agent: string): Promise<string> {
  const { folder } = await crewProjectFolder(room);
  const found = folder ? crewMemberFor(readTeam(folder), room, agent) : null;
  if (!folder || !found) throw new Error("This agent wasn’t started from Crossthreads on this computer. Open its terminal and ask it to run /crossthreads listen, or use Connect agents to start a new one.");
  const { member, lead, team } = found as { member: ProjectMember; lead: ProjectMember; team: SavedTeam & { members: ProjectMember[] } };
  const result = await crewSession(folder, member, lead, team.members, "", team.id, true, room, false, true);
  return result.message || "Opening " + member.name + "’s terminal…";
}
