import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as AnalyticsService from "./AnalyticsService.ts";

/** Telemetry is switched on with a key and host, yet the service must stay silent. */
const layerWithTelemetryOn = AnalyticsService.layer.pipe(
  Layer.provide(
    ConfigProvider.layer(
      ConfigProvider.fromUnknown({
        T3CODE_TELEMETRY_ENABLED: true,
        T3CODE_POSTHOG_KEY: "phc_test_key",
        T3CODE_POSTHOG_HOST: "http://localhost",
      }),
    ),
  ),
);

const recordingClient = (requests: Array<HttpClientRequest.HttpClientRequest>) =>
  HttpClient.make((request) => {
    requests.push(request);
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })));
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AnalyticsService test", (it) => {
  it.effect("records nothing and makes no HTTP request even when telemetry is enabled", () => {
    const requests: Array<HttpClientRequest.HttpClientRequest> = [];

    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const analytics = yield* AnalyticsService.AnalyticsService;
        assert.isFalse(yield* analytics.record("test.event", { index: 1 }));
        yield* analytics.recordOwners([{ source: "connect", ownerId: "a".repeat(64) }], "server");
        yield* analytics.flush;
        // Run the clock well past the old background flush interval.
        yield* TestClock.adjust("1 hour");
        yield* analytics.flush;
      }).pipe(
        Effect.provide(layerWithTelemetryOn),
        Effect.provideService(HttpClient.HttpClient, recordingClient(requests)),
      );

      assert.equal(requests.length, 0);
    });
  });

  it.effect("never queues owners or events", () =>
    Effect.gen(function* () {
      const analytics = yield* AnalyticsService.AnalyticsService;
      const sent = yield* analytics.record("test.disabled", { index: 1 });
      assert.isFalse(sent);
      yield* analytics.recordOwners([{ source: "device", ownerId: "b".repeat(64) }], "client");
      yield* analytics.flush;
    }).pipe(Effect.provide(AnalyticsService.layer)),
  );
});

it("reports a WSL distro by its family, never by a name its user chose", () => {
  assert.equal(AnalyticsService.wslDistroFamily("Ubuntu-24.04"), "Ubuntu");
  assert.equal(AnalyticsService.wslDistroFamily("openSUSE-Tumbleweed"), "openSUSE");
  assert.equal(AnalyticsService.wslDistroFamily("Acme-Client-Secret-Ubuntu"), "other");
  assert.equal(AnalyticsService.wslDistroFamily("  "), undefined);
});
