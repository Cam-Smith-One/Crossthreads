import type { RoomView } from "../api";

export function pendingCalls(rooms: RoomView[]) {
  return rooms.flatMap(room => (room.tasks ?? []).flatMap(task => {
    const approval = room.asks_here?.includes(task.id);
    if (!approval && task.status !== "blocked") return [];
    const caller = (approval ? task.created_by : task.owner || task.created_by) || "Agent";
    return [{
      key: JSON.stringify([room.room, task.id, approval ? "launch" : "blocked", task.updated]),
      room: room.room,
      task: task.id,
      label: room.label || room.room,
      caller,
      title: task.title,
      reason: approval ? `Requests permission to start ${task.launch_tool || "an agent"}` : task.result || "Needs help with a blocked task",
      approval,
      updated: task.updated,
    }];
  })).sort((a, b) => Number(!!b.approval) - Number(!!a.approval) || b.updated - a.updated);
}
