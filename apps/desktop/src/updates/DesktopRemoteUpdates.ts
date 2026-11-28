import * as Effect from "effect/Effect";

/** Remote update requests are not served in this local build. */
export const listen: Effect.Effect<void> = Effect.void;
