import { describe, expect, it } from "vitest";
import { parseEventTable } from "./loxone-events.js";

const ID = "01234567-89ab-cdef-0123456789abcdef";

function putId(buffer: Buffer, offset = 0): void {
  buffer.writeUInt32LE(0x01234567, offset);
  buffer.writeUInt16LE(0x89ab, offset + 4);
  buffer.writeUInt16LE(0xcdef, offset + 6);
  Buffer.from("0123456789abcdef", "hex").copy(buffer, offset + 8);
}

describe("Loxone binary event tables", () => {
  it("reads multiple value events and Loxone UUID byte order", () => {
    const table = Buffer.alloc(48);
    putId(table);
    putId(table, 24);
    table.writeDoubleLE(21.75, 16);
    table.writeDoubleLE(-4.5, 40);
    expect(parseEventTable(2, table)).toEqual([
      { type: "value", id: ID, value: 21.75 },
      { type: "value", id: ID, value: -4.5 },
    ]);
  });

  it("reads UTF-8 text with its icon and four-byte padding", () => {
    const table = Buffer.alloc(44);
    putId(table);
    putId(table, 16);
    const text = Buffer.from("café");
    table.writeUInt32LE(text.length, 32);
    text.copy(table, 36);
    expect(parseEventTable(3, table)).toEqual([{ type: "text", id: ID, icon: ID, value: "café" }]);
  });

  it("reads daytimer and weather records", () => {
    const day = Buffer.alloc(52);
    putId(day);
    day.writeDoubleLE(3, 16);
    day.writeInt32LE(1, 24);
    [2, 60, 120, 1].forEach((value, index) => day.writeInt32LE(value, 28 + index * 4));
    day.writeDoubleLE(4.5, 44);
    expect(parseEventTable(4, day)).toEqual([{
      type: "daytimer", id: ID, defaultValue: 3,
      entries: [{ mode: 2, from: 60, to: 120, needActivate: 1, value: 4.5 }],
    }]);

    const weather = Buffer.alloc(92);
    putId(weather);
    weather.writeUInt32LE(1234, 16);
    weather.writeInt32LE(1, 20);
    [1, 2, 3, 4, 5].forEach((value, index) => weather.writeInt32LE(value, 24 + index * 4));
    [6, 7, 8, 9, 10, 11].forEach((value, index) => weather.writeDoubleLE(value, 44 + index * 8));
    expect(parseEventTable(7, weather)).toEqual([{
      type: "weather", id: ID, lastUpdate: 1234,
      entries: [{
        timestamp: 1, weatherType: 2, windDirection: 3, solarRadiation: 4,
        relativeHumidity: 5, temperature: 6, perceivedTemperature: 7, dewPoint: 8,
        precipitation: 9, windSpeed: 10, barometricPressure: 11,
      }],
    }]);
  });

  it("rejects malformed or truncated tables instead of returning partial data", () => {
    const day = Buffer.alloc(28);
    day.writeInt32LE(1, 24);
    const text = Buffer.alloc(36);
    text.writeUInt32LE(5, 32);
    expect(() => parseEventTable(2, Buffer.alloc(25))).toThrow();
    expect(() => parseEventTable(3, text)).toThrow();
    expect(() => parseEventTable(4, day)).toThrow();
    expect(() => parseEventTable(7, Buffer.alloc(23))).toThrow();
    expect(() => parseEventTable(1, Buffer.alloc(0))).toThrow();
  });
});
