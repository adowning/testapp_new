// Thunderkick edge — Shark Park spins, settled through the shared settle core
// (src/providers/hacksaw/shared.ts). Server-side 2.2x multiplier; money moves
// through the ledger, spin-log enqueue strictly after settle.
import { settleCore } from "../hacksaw/shared";

export const thunderkick = {
  spin: (userId: string, stakeCents?: number, roundId?: string) =>
    settleCore(userId, "shark-park", "thunderkick", stakeCents ?? 100, 2.2).then((r) => ({ ...r, roundId: roundId ?? "r1" })),
};
