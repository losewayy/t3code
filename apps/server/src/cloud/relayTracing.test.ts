import { assert, it } from "@effect/vitest";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { relayLayer } from "./relayTracing.ts";

// Even a full set of tracing credentials must not install an exporter.
const tracesTo = () =>
  Effect.service(RelayTracing.RelayClientTracer).pipe(
    Effect.provide(
      relayLayer(
        { serviceName: "t3code-server", runtime: "node", client: "environment-server" },
        {
          tracesUrl: "https://traces.example.com",
          tracesDataset: "relay",
          tracesToken: "token",
        },
      ).pipe(Layer.provide(FetchHttpClient.layer)),
    ),
    Effect.map(Option.isSome),
  );

it.effect("never installs a relay exporter, whatever the tracing config says", () =>
  Effect.gen(function* () {
    assert.isFalse(yield* tracesTo());
  }),
);
