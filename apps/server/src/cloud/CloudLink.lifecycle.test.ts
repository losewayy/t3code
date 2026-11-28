import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as CloudLink from "./CloudLink.ts";

// The service used to pull in HttpClient, the endpoint runtime, reachability, and the
// token manager. This build must build and answer from local state alone.
it.effect("starts unlinked and builds without any relay, HTTP, or endpoint service", () =>
  Effect.gen(function* () {
    const link = yield* CloudLink.CloudLink;
    expect(yield* link.linkState()).toMatchObject({ linked: false });
  }).pipe(Effect.provide(CloudLink.layer)),
);
