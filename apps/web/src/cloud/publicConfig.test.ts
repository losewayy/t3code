import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  hasCloudPublicConfig,
  relayTelemetryEnabled,
  resolveCloudPublicConfig,
  resolveRelayTracingConfig,
} from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("cloud public config", () => {
  it("ignores environment variables and desktop defaults and reports no cloud configuration", () => {
    const connectConfig = {
      clerkPublishableKey: `pk_live_${btoa("clerk.example.com$")}`,
      clerkJwtTemplate: "desktop",
      relayUrl: "https://relay.example.test",
      relayTracing: { tracesUrl: null, tracesDataset: null, tracesToken: null },
    };
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `pk_live_${btoa("clerk.example.com$")}`);
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
    vi.stubEnv("VITE_RELAY_OTLP_TRACES_URL", "https://telemetry.example.test/v1/traces");
    vi.stubEnv("VITE_RELAY_OTLP_TRACES_DATASET", "relay-test");
    vi.stubEnv("VITE_RELAY_OTLP_TRACES_TOKEN", "test-token");
    vi.stubGlobal("window", {
      location: new URL("https://example.com"),
      desktopBridge: { connectConfig, getRelayTelemetryEnabled: () => true },
    });

    expect(resolveCloudPublicConfig()).toEqual({
      clerkPublishableKey: null,
      clerkJwtTemplate: null,
      relayUrl: null,
      relayTracing: {
        tracesUrl: null,
        tracesDataset: null,
        tracesToken: null,
      },
    });
    expect(hasCloudPublicConfig()).toBe(false);
    expect(hasCloudPublicConfig(connectConfig)).toBe(false);
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "");
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "");
    expect(resolveCloudPublicConfig().clerkPublishableKey).toBeNull();
    expect(resolveCloudPublicConfig().relayUrl).toBeNull();
    expect(hasCloudPublicConfig()).toBe(false);
    expect(relayTelemetryEnabled()).toBe(false);
    expect(resolveRelayTracingConfig()).toBeNull();
  });
});
