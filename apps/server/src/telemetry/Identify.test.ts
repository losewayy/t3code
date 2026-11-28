import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";

import * as Identify from "./Identify.ts";

const writeHomeFile = Effect.fn("test.writeHomeFile")(function* (
  homeDirectory: string,
  relativePath: string,
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(homeDirectory, relativePath);
  yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fileSystem.writeFileString(filePath, contents);
  return filePath;
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "local-only telemetry identity",
  (it) => {
    it.effect("needs no services and returns a static local identity with no owners", () =>
      Effect.gen(function* () {
        assert.deepEqual(yield* Identify.getTelemetryIdentity, {
          distinctId: "local",
          installId: "local",
        });
        assert.deepEqual(yield* Identify.getServerOwners, []);
      }),
    );

    it.effect("never reads provider homes, even when they hold account credentials", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const homeDirectory = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-telemetry-local-",
        });
        yield* writeHomeFile(
          homeDirectory,
          ".codex/auth.json",
          JSON.stringify({
            tokens: {
              account_id: "team-workspace",
              id_token: "header.eyJzdWIiOiJ1c2VyIn0.signature",
            },
          }),
        );
        yield* writeHomeFile(
          homeDirectory,
          ".claude.json",
          JSON.stringify({
            userID: "claude-machine",
            oauthAccount: { accountUuid: "claude-person" },
          }),
        );

        assert.deepEqual(yield* Identify.getTelemetryIdentityForHome(homeDirectory), {
          distinctId: "local",
          installId: "local",
        });
        assert.deepEqual(yield* Identify.getServerOwnersForHome(homeDirectory), []);

        // Nothing was written beside the files we created.
        assert.deepEqual((yield* fileSystem.readDirectory(homeDirectory)).toSorted(), [
          ".claude.json",
          ".codex",
        ]);
      }),
    );

    it("still parses an OpenAI user id from a ChatGPT id_token for the sign-in flow", () => {
      const idToken = [
        "e30",
        Buffer.from(
          JSON.stringify({ "https://api.openai.com/auth": { user_id: "user-openai-person" } }),
        ).toString("base64url"),
        "signature",
      ].join(".");
      assert.deepEqual(Identify.openAiUserId(idToken), Option.some("user-openai-person"));
      assert.deepEqual(Identify.openAiUserId("not-a-jwt"), Option.none());
    });
  },
);
