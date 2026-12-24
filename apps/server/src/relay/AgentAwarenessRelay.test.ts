import { it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";

it.effect("publishes nothing and starts without a relay connection", () =>
  Effect.gen(function* () {
    const relay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
    yield* relay.publishThread(ThreadId.make("thread:local-only"));
    yield* relay.requestCatchUp();
    yield* relay.drain;
    yield* Effect.scoped(relay.start());
  }).pipe(Effect.provide(AgentAwarenessRelay.layer)),
);
