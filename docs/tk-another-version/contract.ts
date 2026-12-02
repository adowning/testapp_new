// Thunderkick vendor edge contract (Shark Park server-settled spins).
// Response shape is derived from the object literal in
// src/providers/thunderkick/thunderkick.ts; money is integer cents everywhere.
import { oc } from "@orpc/contract";
import { z } from "zod";
import { withCommonErrors } from "../../core/contracts/errors";
import { SettleOutcomeSchema } from "../../core/contracts/schemas/vendor";

export const thunderkickContract = withCommonErrors({
  thunderkickSpin: oc
    .route({ method: "POST", path: "/thunderkick/spin" })
    .input(z.object({ stakeCents: z.number().int().optional(), roundId: z.string().optional() }))
    .output(SettleOutcomeSchema.extend({ roundId: z.string() })),
});
