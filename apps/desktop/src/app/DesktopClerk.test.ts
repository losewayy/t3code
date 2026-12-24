import * as NodePathLayer from "@effect/platform-node/NodePath";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopClerk from "./DesktopClerk.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

let lockHeld = true;

const layerDesktopClerk = (
  isDevelopment = true,
  events: string[] = [],
  platform: NodeJS.Platform = "darwin",
) => {
  const environment = DesktopEnvironment.DesktopEnvironment.of({
    stateDir: "/tmp/state",
    isDevelopment,
    appDataDirectory: "/tmp/app-data",
    platform,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

  const electronApp = {
    setPath: (name: string, value: string) =>
      Effect.sync(() => {
        events.push(`setPath:${name}:${value}`);
      }),
    requestSingleInstanceLock: () =>
      Effect.sync(() => {
        events.push("requestSingleInstanceLock");
        return lockHeld;
      }),
    quit: Effect.sync(() => {
      events.push("quit");
    }),
    on: () => Effect.void,
  } as unknown as ElectronApp.ElectronApp["Service"];

  return DesktopClerk.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodePathLayer.layerPosix,
        FileSystem.layerNoop({}),
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
        Layer.succeed(ElectronApp.ElectronApp, electronApp),
      ),
    ),
  );
};

describe("DesktopClerk", () => {
  it.each([
    {
      name: "packaged macOS",
      isDevelopment: false,
      platform: "darwin" as const,
      userData: "/tmp/app-data/t3code-v2",
    },
    {
      name: "development",
      isDevelopment: true,
      platform: "win32" as const,
      userData: "/tmp/app-data/t3code-dev",
    },
  ])(
    "sets an isolated profile and takes the single-instance lock before startup can yield ($name)",
    ({ isDevelopment, platform, userData }) => {
      lockHeld = true;
      const events: string[] = [];
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- The assertion IS that the layer builds synchronously; it.effect would mask a regression to async.
      Effect.runSync(
        Effect.scoped(Layer.build(layerDesktopClerk(isDevelopment, events, platform))),
      );

      assert.deepEqual(events, [`setPath:userData:${userData}`, "requestSingleInstanceLock"]);
    },
  );

  it.effect.each(["darwin", "win32", "linux"] as const)(
    "quits a second launch before initializing the application runtime on %s",
    (platform) =>
      Effect.gen(function* () {
        lockHeld = false;
        const events: string[] = [];
        const runtime = layerDesktopClerk(false, events, platform).pipe(
          Layer.flatMap(() =>
            Layer.effectDiscard(
              Effect.sync(() => {
                events.push("initializeApplicationRuntime");
              }),
            ),
          ),
        );
        const exit = yield* Effect.exit(Effect.scoped(Layer.build(runtime)));

        assert.isTrue(Exit.hasInterrupts(exit));
        assert.deepEqual(events, [
          "setPath:userData:/tmp/app-data/t3code-v2",
          "requestSingleInstanceLock",
          "quit",
        ]);
      }),
  );

  it.effect("never initializes a Clerk bridge or reads a token store", () => {
    lockHeld = true;
    const events: string[] = [];
    return Effect.gen(function* () {
      const clerk = yield* DesktopClerk.DesktopClerk;
      const before = events.length;
      yield* clerk.configure();
      assert.equal(events.length, before);
      assert.isUndefined(DesktopClerk.desktopClerkFrontendApiHostname);
    }).pipe(Effect.provide(layerDesktopClerk(true, events, "darwin")));
  });
});
