import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

export class AgentAwarenessRelay extends Context.Service<
  AgentAwarenessRelay,
  {
    readonly publishThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly requestCatchUp: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/relay/AgentAwarenessRelay") {}

// This build never uploads thread, project, or session awareness to a relay.
const make = Effect.succeed(
  AgentAwarenessRelay.of({
    publishThread: Effect.fn("AgentAwarenessRelay.publishThread")(function* () {}),
    drain: Effect.void,
    requestCatchUp: Effect.fn("AgentAwarenessRelay.requestCatchUp")(function* () {}),
    start: Effect.fn("AgentAwarenessRelay.start")(function* () {}),
  }),
);

export const layer = Layer.effect(AgentAwarenessRelay, make);
