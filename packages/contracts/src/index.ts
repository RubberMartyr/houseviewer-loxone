import { z } from "zod";

export const HouseRoomSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  floorId: z.string().min(1).optional(),
  floorLabel: z.string().optional(),
  identityIsDurable: z.boolean(),
  identityNote: z.string().optional(),
  polygon: z.array(z.object({ x: z.number(), z: z.number() })).optional(),
});

export const HouseInventorySchema = z.object({
  schemaVersion: z.literal(1),
  source: z.literal("houseviewer"),
  projectId: z.string().min(1),
  revisionId: z.string().min(1),
  rooms: z.array(HouseRoomSchema),
});

export const LoxoneControlSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  type: z.string().optional(),
  roomId: z.string().optional(),
  format: z.string().optional(),
  energyFlow: z.object({
    nodes: z.array(z.object({
      title: z.string(),
      nodeType: z.string(),
      actualEfmState: z.string().optional(),
      ctrlUuid: z.string().optional(),
    })),
    rest: z.boolean(),
    restName: z.string().optional(),
    storageFormat: z.string().optional(),
  }).optional(),
  storageFormat: z.string().optional(),
  storageMax: z.number().positive().optional(),
  actionUuid: z.string().optional(),
  stateIds: z.record(z.string(), z.string()),
  capabilities: z.array(z.enum(["temperature", "switch"])),
  actionIds: z.object({ on: z.string().optional(), off: z.string().optional() }),
});

export const LoxoneRoomSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  description: z.string().optional(),
  floorLabel: z.string().optional(),
});

export const LoxoneInventorySchema = z.object({
  schemaVersion: z.literal(1),
  source: z.literal("loxone"),
  inventoryVersion: z.string().min(1),
  rooms: z.array(LoxoneRoomSchema),
  controls: z.array(LoxoneControlSchema),
});

export const MappingDecisionSchema = z.object({
  loxoneRoomId: z.string().min(1),
  kind: z.enum(["link", "leave-unlinked", "exclude"]),
  houseRoomIds: z.array(z.string()).default([]),
  origin: z.literal("user"),
  updatedAt: z.string(),
  revisionLastVerified: z.string().optional(),
});

export const PairingRequestSchema = z.object({ projectId: z.string().min(1) });
export const PairingResponseSchema = z.object({
  code: z.string().min(6),
  expiresAt: z.string(),
  projectId: z.string(),
});

export type HouseRoom = z.infer<typeof HouseRoomSchema>;
export type HouseInventory = z.infer<typeof HouseInventorySchema>;
export type LoxoneRoom = z.infer<typeof LoxoneRoomSchema>;
export type LoxoneControl = z.infer<typeof LoxoneControlSchema>;
export type LoxoneInventory = z.infer<typeof LoxoneInventorySchema>;
export type MappingDecision = z.infer<typeof MappingDecisionSchema>;
