import type {
  HouseInventory,
  HouseRoom,
  LoxoneInventory,
  LoxoneRoom,
  MappingDecision,
} from "@houseviewer/contracts";

export type MatchReason = "exact-name" | "synonym" | "fuzzy-name";
export type MatchLink = {
  loxoneRoomId: string;
  houseRoomIds: string[];
  confidence: "confirmed" | "automatic";
  reason: string;
};
export type MatchCandidate = {
  houseRoomId: string;
  score: number;
  reason: string;
};
type ScoredCandidate = MatchCandidate & { floorConflict: boolean; reasonCode: MatchReason };
export type AutomaticMapping = {
  loxoneRoomId: string;
  houseRoomIds: string[];
  revisionLastVerified: string;
};
export type ReviewItem = {
  loxoneRoomId: string;
  reason: string;
  candidates: MatchCandidate[];
};
export type MatchResult = {
  confirmed: MatchLink[];
  automatic: MatchLink[];
  review: ReviewItem[];
  unmatchedHouseRooms: string[];
  unmatchedLoxoneRooms: string[];
  preservedDecisions: MappingDecision[];
};

const synonymGroups = [
  ["kitchen", "keuken"],
  ["living room", "living", "woonkamer"],
  ["entrance hall", "hallway", "hal", "inkom hal", "inkomhal", "gang"],
  ["bathroom", "badkamer"],
  ["bedroom", "slaapkamer"],
  ["dining room", "dining", "eetkamer", "eethoek"],
  ["toilet", "wc"],
] as const;

function normalize(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("und")
    .replace(/[’']/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function canonical(value: string): string {
  const normalized = normalize(value);
  for (const group of synonymGroups) {
    if (group.some((entry) => normalize(entry) === normalized)) return `syn:${group[0]}`;
  }
  return `name:${normalized}`;
}

function editSimilarity(left: string, right: string): number {
  if (!left || !right) return 0;
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const old = previous[j]!;
      previous[j] = Math.min(previous[j]! + 1, previous[j - 1]! + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1));
      diagonal = old;
    }
  }
  return 1 - previous[right.length]! / Math.max(left.length, right.length);
}

function floor(value: string | undefined): string | undefined {
  const label = normalize(value);
  if (/\b(kelder|basement|souterrain)\b/u.test(label)) return "basement";
  if (/\b(gelijkvloers|beneden|ground floor|begane grond)\b/u.test(label)) return "ground";
  if (/\b(boven|upstairs|eerste verdieping|first floor|1e verdieping|1ste verdieping|1st floor|verdieping 1)\b/u.test(label)) return "first";
  if (/\b(tweede verdieping|second floor|2e verdieping|2de verdieping|2nd floor|verdieping 2)\b/u.test(label)) return "second";
  return undefined;
}

function withoutFloor(value: string): string {
  return value.replace(/\b(?:boven|beneden|upstairs|gelijkvloers|begane grond|ground floor|first floor|second floor|eerste verdieping|tweede verdieping|[12](?:e|ste|de|st|nd) verdieping|verdieping [12]|[12](?:st|nd) floor)\b/gu, "").trim().replace(/\s+/gu, " ");
}

function relatedNames(left: string, right: string): boolean {
  const aliases = [["berging", "wasplaats", "wasruimte", "laundry", "utility room"]];
  const parts = (value: string) => value.split(/\s*(?:\/|&|\+|\ben\b)\s*/iu).map((part) => withoutFloor(normalize(part))).filter(Boolean);
  return parts(left).some((a) => parts(right).some((b) =>
    canonical(a) === canonical(b) || aliases.some((group) => group.includes(a) && group.includes(b)),
  ));
}

function compareRooms(left: LoxoneRoom, right: HouseRoom): {
  score: number;
  reason: MatchReason;
  floorConflict: boolean;
} | undefined {
  const leftName = withoutFloor(normalize(left.name));
  const rightName = withoutFloor(normalize(right.label));
  if (!leftName || !rightName) return undefined;

  const sourceFloor = floor(left.floorLabel) ?? floor(`${left.name ?? ""} ${left.description ?? ""}`);
  const targetFloor = floor(right.floorLabel);
  const explicitConflict = left.floorLabel && right.floorLabel &&
    normalize(left.floorLabel) !== normalize(right.floorLabel);
  const floorConflict = Boolean(sourceFloor && targetFloor ? sourceFloor !== targetFloor : explicitConflict);
  const floorBonus = sourceFloor && targetFloor && !floorConflict ? 10
    : left.floorLabel && right.floorLabel && normalize(left.floorLabel) === normalize(right.floorLabel) ? 10 : 0;
  if (leftName === rightName) return { score: 100 + floorBonus, reason: "exact-name", floorConflict };
  if (canonical(leftName) === canonical(rightName)) return { score: 90 + floorBonus, reason: "synonym", floorConflict };

  const numbers = (value: string) => value.match(/\b\d+\b/gu)?.join(",") ?? "";
  if (numbers(leftName) && numbers(rightName) && numbers(leftName) !== numbers(rightName)) return undefined;
  if (relatedNames(left.name ?? "", right.label ?? "") ||
    (left.description && relatedNames(left.description, right.label ?? ""))) {
    return { score: 65 + floorBonus, reason: "fuzzy-name", floorConflict };
  }
  // Floor names improve ranking only when known; they never erase a known conflict.
  const similarity = editSimilarity(leftName, rightName);
  if (similarity >= 0.72) return { score: Math.round(similarity * 70) + floorBonus, reason: "fuzzy-name", floorConflict };
  return undefined;
}

function humanReason(reason: MatchReason): string {
  if (reason === "exact-name") return "The normalized room names are identical.";
  if (reason === "synonym") return "The names are a known Dutch/English room synonym.";
  return "The names or description are a possible spelling match or related room; confirm before linking.";
}

function stableSortRooms<T extends { id: string }>(rooms: T[]): T[] {
  return [...rooms].sort((a, b) => a.id.localeCompare(b.id, "en"));
}

export function matchRooms(
  house: HouseInventory,
  loxone: LoxoneInventory,
  decisions: MappingDecision[] = [],
  previousAutomaticMappings: AutomaticMapping[] = [],
): MatchResult {
  const houseById = new Map(house.rooms.map((room) => [room.id, room]));
  const loxoneById = new Map(loxone.rooms.map((room) => [room.id, room]));
  const validDecisions: MappingDecision[] = [];
  const links: MatchLink[] = [];
  const reviewReasons = new Map<string, string>();
  const consumedLoxone = new Set<string>();
  const claimedHouse = new Set<string>();
  const persistedByLoxone = new Map(decisions.map((decision) => [decision.loxoneRoomId, decision]));

  for (const decision of [...decisions].sort((a, b) => a.loxoneRoomId.localeCompare(b.loxoneRoomId, "en"))) {
    const source = loxoneById.get(decision.loxoneRoomId);
    if (!source) continue;
    if (decision.kind === "leave-unlinked" || decision.kind === "exclude") {
      validDecisions.push(decision);
      consumedLoxone.add(decision.loxoneRoomId);
      continue;
    }
    const targets = decision.houseRoomIds.map((id) => houseById.get(id));
    if (
      targets.length > 0 &&
      targets.every((room): room is HouseRoom => Boolean(room?.identityIsDurable)) &&
      targets.every((room) => !claimedHouse.has(room.id))
    ) {
      validDecisions.push(decision);
      targets.forEach((room) => claimedHouse.add(room.id));
      consumedLoxone.add(decision.loxoneRoomId);
      links.push({
        loxoneRoomId: decision.loxoneRoomId,
        houseRoomIds: [...decision.houseRoomIds].sort(),
        confidence: "confirmed",
        reason: "Preserved user-confirmed mapping.",
      });
    } else {
      reviewReasons.set(
        decision.loxoneRoomId,
        "A previously linked HouseViewer room is missing, ambiguous, or no longer has a durable identity.",
      );
    }
  }

  for (const mapping of [...previousAutomaticMappings].sort((a, b) => a.loxoneRoomId.localeCompare(b.loxoneRoomId, "en"))) {
    if (consumedLoxone.has(mapping.loxoneRoomId) || !loxoneById.has(mapping.loxoneRoomId)) continue;
    const targets = mapping.houseRoomIds.map((id) => houseById.get(id));
    if (
      targets.length > 0 &&
      targets.every((room): room is HouseRoom => Boolean(room?.identityIsDurable)) &&
      targets.every((room) => !claimedHouse.has(room.id))
    ) {
      targets.forEach((room) => claimedHouse.add(room.id));
      consumedLoxone.add(mapping.loxoneRoomId);
      links.push({
        loxoneRoomId: mapping.loxoneRoomId,
        houseRoomIds: [...mapping.houseRoomIds].sort(),
        confidence: "automatic",
        reason: "Preserved automatic binding by stable room identity.",
      });
    } else {
      if (!reviewReasons.has(mapping.loxoneRoomId)) {
        reviewReasons.set(
          mapping.loxoneRoomId,
          `A previous automatic binding cannot be preserved because its target is missing, has uncertain identity, or conflicts with another mapping (last verified in ${mapping.revisionLastVerified}).`,
        );
      }
    }
  }

  const candidateMap = new Map<string, ScoredCandidate[]>();
  for (const loxoneRoom of stableSortRooms(loxone.rooms)) {
    if (consumedLoxone.has(loxoneRoom.id)) continue;
    const candidates = stableSortRooms(house.rooms).flatMap((houseRoom) => {
      if (claimedHouse.has(houseRoom.id)) return [];
      const comparison = compareRooms(loxoneRoom, houseRoom);
      if (!comparison) return [];
      return [{
        houseRoomId: houseRoom.id,
        score: comparison.score,
        reason: `${humanReason(comparison.reason)}${comparison.floorConflict ? " Known floor labels conflict; automatic linking is blocked." : ""}`,
        floorConflict: comparison.floorConflict,
        reasonCode: comparison.reason,
      }];
    }).sort((a, b) => b.score - a.score || a.houseRoomId.localeCompare(b.houseRoomId, "en"));
    candidateMap.set(loxoneRoom.id, candidates);
  }

  const proposed = new Map<string, Array<{ loxoneRoom: LoxoneRoom; candidate: ScoredCandidate }>>();
  const reviews: ReviewItem[] = [];
  for (const loxoneRoom of stableSortRooms(loxone.rooms)) {
    if (consumedLoxone.has(loxoneRoom.id)) continue;
    const candidates = candidateMap.get(loxoneRoom.id) ?? [];
    const previousIssue = reviewReasons.get(loxoneRoom.id);
    if (previousIssue) {
      reviews.push({
        loxoneRoomId: loxoneRoom.id,
        reason: previousIssue,
        candidates: candidates.map(({ houseRoomId, score, reason: why }) => ({ houseRoomId, score, reason: why })),
      });
      continue;
    }
    const eligible = candidates.filter((candidate) => !candidate.floorConflict);
    const topScore = eligible[0]?.score;
    const top = topScore === undefined ? [] : eligible.filter((candidate) => candidate.score === topScore);
    if (top.length === 1 && top[0]!.score >= 90 && top[0]!.reasonCode !== "fuzzy-name") {
      const current = proposed.get(top[0]!.houseRoomId) ?? [];
      current.push({ loxoneRoom, candidate: top[0]! });
      proposed.set(top[0]!.houseRoomId, current);
    } else if (candidates.length > 0 || reviewReasons.has(loxoneRoom.id) || !persistedByLoxone.has(loxoneRoom.id)) {
      const explicitReason = reviewReasons.get(loxoneRoom.id);
      let reason = explicitReason ?? "More than one plausible room remains; choose a candidate or leave it unlinked.";
      if (candidates.some((candidate) => candidate.floorConflict) && !eligible.length) {
        reason = "The available candidates have known floor conflicts; confirm the intended room.";
      } else if (top.length > 1) {
        reason = "Several HouseViewer rooms have the same best evidence; choose the right floor or shared zone.";
      } else if (candidates.length === 0 && !explicitReason) {
        reason = "No comparable named HouseViewer room was found.";
      }
      reviews.push({
        loxoneRoomId: loxoneRoom.id,
        reason,
        candidates: candidates.map(({ houseRoomId, score, reason: why }) => ({ houseRoomId, score, reason: why })),
      });
    }
  }

  for (const [houseRoomId, claims] of [...proposed.entries()].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const rankedClaims = [...claims].sort((a, b) =>
      b.candidate.score - a.candidate.score ||
      a.loxoneRoom.id.localeCompare(b.loxoneRoom.id, "en"),
    );
    const topScore = rankedClaims[0]?.candidate.score;
    const topClaims = rankedClaims.filter((claim) => claim.candidate.score === topScore);
    if (topClaims.length === 1) {
      const { loxoneRoom, candidate } = topClaims[0]!;
      links.push({
        loxoneRoomId: loxoneRoom.id,
        houseRoomIds: [houseRoomId],
        confidence: "automatic",
        reason: candidate.reason,
      });
      consumedLoxone.add(loxoneRoom.id);
      claimedHouse.add(houseRoomId);
      for (const { loxoneRoom: contestedRoom } of rankedClaims.slice(1)) {
        if (reviews.some((entry) => entry.loxoneRoomId === contestedRoom.id)) continue;
        reviews.push({
          loxoneRoomId: contestedRoom.id,
          reason: "A clearer Loxone room match already claims this HouseViewer room; choose another room or a shared zone.",
          candidates: (candidateMap.get(contestedRoom.id) ?? []).map(({ houseRoomId: id, score, reason }) => ({
            houseRoomId: id,
            score,
            reason,
          })),
        });
      }
    } else {
      for (const { loxoneRoom } of rankedClaims) {
        if (!reviews.some((entry) => entry.loxoneRoomId === loxoneRoom.id)) {
          reviews.push({
            loxoneRoomId: loxoneRoom.id,
            reason: "Several Loxone rooms are claiming the same HouseViewer room; none was auto-assigned.",
            candidates: (candidateMap.get(loxoneRoom.id) ?? []).map(({ houseRoomId: id, score, reason }) => ({
              houseRoomId: id,
              score,
              reason,
            })),
          });
        }
      }
    }
  }

  const reviewedIds = new Set(reviews.map((item) => item.loxoneRoomId));
  for (const [loxoneRoomId, reason] of reviewReasons) {
    if (reviewedIds.has(loxoneRoomId)) continue;
    reviews.push({
      loxoneRoomId,
      reason,
      candidates: (candidateMap.get(loxoneRoomId) ?? []).map(({ houseRoomId, score, reason: why }) => ({
        houseRoomId,
        score,
        reason: why,
      })),
    });
  }

  const linkedHouse = new Set(links.flatMap((link) => link.houseRoomIds));
  const linkedLoxone = new Set(links.map((link) => link.loxoneRoomId));
  const loxoneWithCandidates = new Set([...candidateMap].filter(([, values]) => values.length > 0).map(([id]) => id));
  return {
    confirmed: links.filter((link) => link.confidence === "confirmed"),
    automatic: links.filter((link) => link.confidence === "automatic"),
    review: reviews.sort((a, b) => a.loxoneRoomId.localeCompare(b.loxoneRoomId, "en")),
    unmatchedHouseRooms: stableSortRooms(house.rooms)
      .filter((room) => !linkedHouse.has(room.id))
      .map((room) => room.id),
    unmatchedLoxoneRooms: stableSortRooms(loxone.rooms)
      .filter((room) => !linkedLoxone.has(room.id) && !loxoneWithCandidates.has(room.id) && !reviewReasons.has(room.id))
      .map((room) => room.id),
    preservedDecisions: validDecisions,
  };
}
