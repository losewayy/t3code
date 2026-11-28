import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";

describe("classifyRelayClientOutput", () => {
  it("classifies Cloudflare connection and warning output", () => {
    expect(
      ManagedEndpointRuntime.classifyRelayClientOutput(
        "2026-06-17T02:00:00Z INF Registered tunnel connection connIndex=0",
      ),
    ).toBe("connected");
    expect(
      ManagedEndpointRuntime.classifyRelayClientOutput(
        "2026-06-17T02:00:00Z ERR Failed to serve tunnel connection",
      ),
    ).toBe("warning");
    expect(
      ManagedEndpointRuntime.classifyRelayClientOutput(
        "2026-06-17T02:00:00Z INF Starting metrics server",
      ),
    ).toBe("debug");
    expect(
      ManagedEndpointRuntime.classifyRelayClientOutput("2026-06-17T02:00:00Z PNC runtime panic"),
    ).toBe("warning");
    for (const prefix of ["", "Request failed "]) {
      expect(
        ManagedEndpointRuntime.classifyRelayClientOutput(
          `2026-06-17T02:00:00Z ERR ${prefix}error="Incoming request ended abruptly: context canceled" connIndex=0`,
        ),
      ).toBe("debug");
    }
  });

  it("classifies connection unregistration apart from registration and routine output", () => {
    expect(
      ManagedEndpointRuntime.classifyRelayClientOutput(
        "2026-10-06T00:00:00Z INF Unregistered tunnel connection connIndex=0 event=0 ip=198.41.200.23",
      ),
    ).toBe("unregistered");
    for (const level of ["ERR", "WRN", "FTL", "PNC"]) {
      expect(
        ManagedEndpointRuntime.classifyRelayClientOutput(
          `2026-10-06T00:00:00Z ${level} Unregistered tunnel connection connIndex=0`,
        ),
      ).toBe("warning");
    }
    for (const line of [
      "2026-10-06T00:00:00Z INF Initiating graceful shutdown due to signal terminated ...",
      "2026-10-06T00:00:00Z INF Starting metrics server on 127.0.0.1:20241/metrics",
      "2026-10-06T00:00:00Z DBG Unregistered tunnel connection connIndex=0",
    ]) {
      expect(ManagedEndpointRuntime.classifyRelayClientOutput(line)).toBe("debug");
    }
  });

  it("recognizes tunnel authorization failures without matching ordinary transport errors", () => {
    for (const line of [
      '2026-09-15T06:30:43Z ERR Register tunnel error from server side error="Failed to get tunnel" connIndex=0',
      '2026-06-17T02:00:00Z ERR Register tunnel error from server side error="Unauthorized: Record for tunnel not found" connIndex=0',
      '2026-06-17T02:00:00Z ERR Register tunnel error from server side error="Unauthorized: Invalid tunnel secret" connIndex=0',
      '2026-10-06T12:00:00Z ERR Register tunnel error from server side error="Tunnel not found" connIndex=0',
    ]) {
      expect(ManagedEndpointRuntime.isRejectedRelayClientTunnelOutput(line)).toBe(true);
    }
    for (const line of [
      '2026-06-17T02:00:00Z ERR Register tunnel error from server side error="connection timed out" connIndex=0',
      '2026-06-17T02:00:00Z ERR Failed to serve tunnel connection error="Unauthorized: Tunnel not found" connIndex=0',
    ]) {
      expect(ManagedEndpointRuntime.isRejectedRelayClientTunnelOutput(line)).toBe(false);
    }
  });
});

describe("CloudManagedEndpointRuntime (local-only build)", () => {
  it.effect("never starts a connector and reports a disabled runtime", () =>
    Effect.gen(function* () {
      const runtime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
      expect(yield* runtime.applyConfig(null)).toEqual({ status: "disabled" });
      expect(yield* runtime.inspectConnector).toBeNull();
      expect(yield* runtime.restartConnector(1, Effect.succeed(true))).toBe(false);
      expect((yield* Stream.runCollect(runtime.readinessChanged)).length).toBe(0);
      expect((yield* Stream.runCollect(runtime.recoveryRequests)).length).toBe(0);
      expect((yield* Stream.runCollect(runtime.tunnelConnected)).length).toBe(0);
      expect(yield* runtime.withLinkStateLock(Effect.succeed(7))).toBe(7);
    }).pipe(Effect.provide(ManagedEndpointRuntime.layer)),
  );
});
