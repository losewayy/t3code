import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as RelayClient from "./relayClient.ts";

describe("RelayClient (local-only build)", () => {
  it.effect("never downloads, hashes, or exposes a runnable cloudflared", () =>
    Effect.gen(function* () {
      const client = yield* RelayClient.makeCloudflaredRelayClient({ baseDir: "." });

      expect(yield* client.resolve).toMatchObject({ status: "unsupported" });

      const error = yield* client.install.pipe(Effect.flip);
      expect(error).toBeInstanceOf(RelayClient.RelayClientInstallError);
      expect(error.reason).toBe("unsupported_platform");

      const progress: Array<unknown> = [];
      const withProgressError = yield* client
        .installWithProgress((event) => Effect.sync(() => progress.push(event)))
        .pipe(Effect.flip);
      expect(withProgressError.reason).toBe("unsupported_platform");
      expect(progress).toEqual([]);

      yield* client.pruneManagedVersions;
    }),
  );

  it("orders and parses cloudflared versions", () => {
    expect(RelayClient.compareCloudflaredVersions("2026.10.4", "2026.10.3")).toBeGreaterThan(0);
    expect(RelayClient.compareCloudflaredVersions("2026.10.3", "2026.10.4")).toBeLessThan(0);
    expect(RelayClient.compareCloudflaredVersions("2026.10.4", "2026.10.4")).toBe(0);
    expect(
      RelayClient.parseCloudflaredVersionOutput("cloudflared version 2026.10.4 (built 2026-10-01)"),
    ).toBe("2026.10.4");
  });
});
