import * as Effect from "effect/Effect";

/** Local builds never stage or hand off self-update runtimes. */
export const pendingServiceUpdateExists = Effect.succeed(false);
export const pendingUpdateHandoffExists = Effect.succeed(false);
export const desktopUpdateRestartPending = Effect.succeed(false);
