import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";

const execute = promisify(execFile);
const helper = fileURLToPath(new URL("./loxberry-miniserver.pl", import.meta.url));

const MiniserverSchema = z.object({
  name: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  httpsPort: z.number().int().min(1).max(65535),
  preferHttps: z.boolean(),
  username: z.string().min(1),
  password: z.string().min(1),
  serial: z.string().regex(/^[0-9A-F]{12}$/u).optional(),
});

export type LoxberryMiniserver = z.infer<typeof MiniserverSchema>;

export async function readLoxberryMiniserver(number: number): Promise<LoxberryMiniserver> {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid Miniserver number.");
  let stdout: string;
  try {
    ({ stdout } = await execute("perl", [helper, String(number)], {
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 64_000,
    }));
  } catch {
    throw new Error("Could not read the selected Miniserver from the LoxBerry SDK.");
  }
  let data: unknown;
  try {
    data = JSON.parse(stdout) as unknown;
  } catch {
    throw new Error("The LoxBerry SDK returned an invalid Miniserver configuration.");
  }
  const parsed = MiniserverSchema.safeParse(data);
  if (!parsed.success) throw new Error("The LoxBerry Miniserver configuration is incomplete or invalid.");
  return parsed.data;
}
