export function visibleLoxoneRoomIds(
  rooms: Array<{ id: string }>,
  controlsByRoom: Record<string, unknown[]>,
  hideEmpty: boolean,
): Set<string> {
  return new Set(rooms.filter((room) => !hideEmpty || (controlsByRoom[room.id]?.length ?? 0) > 0).map((room) => room.id));
}
