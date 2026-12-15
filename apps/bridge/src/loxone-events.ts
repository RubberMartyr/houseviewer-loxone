type ValueEvent = { type: "value"; id: string; value: number };
type TextEvent = { type: "text"; id: string; icon: string; value: string };
type DaytimerEvent = {
  type: "daytimer";
  id: string;
  defaultValue: number;
  entries: Array<{ mode: number; from: number; to: number; needActivate: number; value: number }>;
};
type WeatherEvent = {
  type: "weather";
  id: string;
  lastUpdate: number;
  entries: Array<{
    timestamp: number;
    weatherType: number;
    windDirection: number;
    solarRadiation: number;
    relativeHumidity: number;
    temperature: number;
    perceivedTemperature: number;
    dewPoint: number;
    precipitation: number;
    windSpeed: number;
    barometricPressure: number;
  }>;
};

export type LoxoneEvent = ValueEvent | TextEvent | DaytimerEvent | WeatherEvent;

function uuid(buffer: Buffer, offset: number): string {
  const first = buffer.readUInt32LE(offset).toString(16).padStart(8, "0");
  const second = buffer.readUInt16LE(offset + 4).toString(16).padStart(4, "0");
  const third = buffer.readUInt16LE(offset + 6).toString(16).padStart(4, "0");
  return `${first}-${second}-${third}-${buffer.subarray(offset + 8, offset + 16).toString("hex")}`;
}

function requireBytes(buffer: Buffer, offset: number, length: number): void {
  if (length < 0 || offset < 0 || length > buffer.length - offset) {
    throw new Error("Truncated or invalid Loxone event table.");
  }
}

/** Parse one complete binary event table, not a WebSocket header or partial frame. */
export function parseEventTable(identifier: number, buffer: Buffer): LoxoneEvent[] {
  if (![2, 3, 4, 7].includes(identifier)) throw new Error("Unsupported Loxone event table type.");
  const events: LoxoneEvent[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    if (identifier === 2) {
      requireBytes(buffer, offset, 24);
      events.push({ type: "value", id: uuid(buffer, offset), value: buffer.readDoubleLE(offset + 16) });
      offset += 24;
    } else if (identifier === 3) {
      requireBytes(buffer, offset, 36);
      const length = buffer.readUInt32LE(offset + 32);
      const paddedLength = Math.ceil(length / 4) * 4;
      requireBytes(buffer, offset + 36, paddedLength);
      const value = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(offset + 36, offset + 36 + length));
      events.push({ type: "text", id: uuid(buffer, offset), icon: uuid(buffer, offset + 16), value });
      offset += 36 + paddedLength;
    } else if (identifier === 4) {
      requireBytes(buffer, offset, 28);
      const count = buffer.readInt32LE(offset + 24);
      if (count < 0) throw new Error("Invalid Loxone daytimer entry count.");
      requireBytes(buffer, offset + 28, count * 24);
      const entries: DaytimerEvent["entries"] = [];
      for (let index = 0; index < count; index += 1) {
        const entry = offset + 28 + index * 24;
        entries.push({
          mode: buffer.readInt32LE(entry),
          from: buffer.readInt32LE(entry + 4),
          to: buffer.readInt32LE(entry + 8),
          needActivate: buffer.readInt32LE(entry + 12),
          value: buffer.readDoubleLE(entry + 16),
        });
      }
      events.push({ type: "daytimer", id: uuid(buffer, offset), defaultValue: buffer.readDoubleLE(offset + 16), entries });
      offset += 28 + count * 24;
    } else {
      requireBytes(buffer, offset, 24);
      const count = buffer.readInt32LE(offset + 20);
      if (count < 0) throw new Error("Invalid Loxone weather entry count.");
      requireBytes(buffer, offset + 24, count * 68);
      const entries: WeatherEvent["entries"] = [];
      for (let index = 0; index < count; index += 1) {
        const entry = offset + 24 + index * 68;
        entries.push({
          timestamp: buffer.readInt32LE(entry),
          weatherType: buffer.readInt32LE(entry + 4),
          windDirection: buffer.readInt32LE(entry + 8),
          solarRadiation: buffer.readInt32LE(entry + 12),
          relativeHumidity: buffer.readInt32LE(entry + 16),
          temperature: buffer.readDoubleLE(entry + 20),
          perceivedTemperature: buffer.readDoubleLE(entry + 28),
          dewPoint: buffer.readDoubleLE(entry + 36),
          precipitation: buffer.readDoubleLE(entry + 44),
          windSpeed: buffer.readDoubleLE(entry + 52),
          barometricPressure: buffer.readDoubleLE(entry + 60),
        });
      }
      events.push({ type: "weather", id: uuid(buffer, offset), lastUpdate: buffer.readUInt32LE(offset + 16), entries });
      offset += 24 + count * 68;
    }
  }
  return events;
}
