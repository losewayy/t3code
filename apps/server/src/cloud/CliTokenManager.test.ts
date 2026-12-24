import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as CliTokenManager from "./CliTokenManager.ts";

const TEST_ENV = {
  T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==",
  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_client_test",
  T3CODE_HOSTED_APP_URL: "https://hosted.example.test",
};

const storedToken = new TextEncoder().encode(
  JSON.stringify({
    accessToken: "stored-access",
    refreshToken: "stored-refresh",
    expiresAtEpochMs: 0,
  }),
);

const layerWith = (
  get: ServerSecretStore.ServerSecretStore["Service"]["get"],
  requests: Array<string>,
) =>
  CliTokenManager.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requests.push(request.url);
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(null, { status: 200 })),
            );
          }),
        ),
        Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get,
            set: () => Effect.void,
            create: () => Effect.succeed(false),
            getOrCreateRandom: () => Effect.succeed(new Uint8Array(32)),
            remove: () => Effect.void,
          }),
        ),
        ExternalLauncher.layer,
      ).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
    ),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env: TEST_ENV }))),
  );

it.effect("device authorization fails without opening a browser or touching the network", () => {
  const requests: Array<string> = [];
  return Effect.gen(function* () {
    const error = yield* CliTokenManager.deviceAuthorizationLogin(() => Effect.void).pipe(
      Effect.flip,
    );
    assert.instanceOf(error, CliTokenManager.CloudCliAuthorizationError);
    assert.deepEqual(requests, []);
  }).pipe(Effect.provide(layerWith(() => Effect.succeedNone, requests)));
});

it.effect("get asks the caller to sign in instead of starting a flow", () => {
  const requests: Array<string> = [];
  return Effect.gen(function* () {
    const manager = yield* CliTokenManager.CloudCliTokenManager;
    const result = yield* manager.get;
    assert.equal(result._tag, "HeadlessRequested");
    assert.deepEqual(requests, []);
  }).pipe(Effect.provide(layerWith(() => Effect.succeedNone, requests)));
});

it.effect("getExisting returns a stored credential as-is, even when expired", () => {
  const requests: Array<string> = [];
  return Effect.gen(function* () {
    const manager = yield* CliTokenManager.CloudCliTokenManager;
    const token = Option.getOrThrow(yield* manager.getExisting);
    assert.equal(token.accessToken, "stored-access");
    assert.equal(token.refreshToken, "stored-refresh");
    assert.deepEqual(requests, []);
  }).pipe(Effect.provide(layerWith(() => Effect.succeedSome(storedToken), requests)));
});

it.effect("hasCredential reads only the local store", () => {
  const requests: Array<string> = [];
  return Effect.gen(function* () {
    const manager = yield* CliTokenManager.CloudCliTokenManager;
    assert.isTrue(yield* manager.hasCredential);
    assert.deepEqual(requests, []);
  }).pipe(Effect.provide(layerWith(() => Effect.succeedSome(storedToken), requests)));
});
