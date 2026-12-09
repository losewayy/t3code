import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as CloudLink from "./CloudLink.ts";

const provideLayer = Effect.provide(CloudLink.layer);

describe("CloudLink (local-only build)", () => {
  it.effect("reports unlinked and never emits a relay configuration", () =>
    Effect.gen(function* () {
      const link = yield* CloudLink.CloudLink;

      expect(yield* link.linkState()).toMatchObject({
        linked: false,
        cloudUserId: null,
        relayUrl: null,
        relayIssuer: null,
        publishAgentActivity: false,
      });
      expect(yield* link.applyRelayConfig({} as never)).toEqual({
        ok: false,
        endpointRuntimeStatus: "disabled",
      });
      expect(yield* link.unlink()).toEqual({ ok: false, endpointRuntimeStatus: "disabled" });
      expect(yield* link.updatePreferences({ publishAgentActivity: false })).toMatchObject({
        linked: false,
      });
      expect(yield* link.updateLiveActivityPreference(true)).toEqual({ ok: false });
      expect(yield* link.reconcileDesiredLinkIfStillDesired("http://127.0.0.1:1")).toBeNull();
      expect(
        yield* link.linkFromHostRequest("http://127.0.0.1:1", {
          relayUrl: "https://relay.example.test",
          requestId: "request",
          challenge: "challenge",
        }),
      ).toBe(false);
      expect(yield* link.registerManagedTunnelRecovery("http://127.0.0.1:1")).toEqual({
        status: "not_linked",
      });
      expect(yield* link.recoverManagedTunnel("http://127.0.0.1:1")).toBe(false);
      expect(yield* link.startManagedTunnelIfOriginConfirmed("http://127.0.0.1:1")).toBe(false);
      expect(yield* link.releaseManagedTunnelOnShutdown()).toBe(false);
    }).pipe(provideLayer),
  );

  it.effect("rejects link and relay proof requests without contacting any relay", () =>
    Effect.gen(function* () {
      const link = yield* CloudLink.CloudLink;

      const linkError = yield* link.linkProof({} as never).pipe(Effect.flip);
      expect(linkError._tag).toBe("CloudLinkInternalError");

      const healthError = yield* link.answerHealthRequest({} as never).pipe(Effect.flip);
      expect(healthError._tag).toBe("CloudLinkProofRejectedError");

      const mintError = yield* link.mintCredential({} as never).pipe(Effect.flip);
      expect(mintError._tag).toBe("CloudLinkProofRejectedError");
    }).pipe(provideLayer),
  );
});
