// Thunderkick routes — thin delegates to src/providers/thunderkick/thunderkick.ts.
import { implement } from "@orpc/server";
import { authMiddleware, errorMapper } from "../../base";
import type { Context } from "../../context";
import { providersErrorMap } from "../../core/kernel/provider-error-map";
import { thunderkickContract } from "./contract";
import { thunderkick } from "./thunderkick";

const os = implement(thunderkickContract).$context<Context>().use(errorMapper(providersErrorMap));

export const thunderkickRouter = os.router({
  thunderkickSpin: os.thunderkickSpin
    .use(authMiddleware)
    .handler(async ({ context, input }) => thunderkick.spin(context.user!.id, input.stakeCents, input.roundId)),
});
