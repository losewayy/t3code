import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";

const unmanagedPolicy: DesktopUpdatePolicy.UpdatePolicy = {
  mode: "auto",
  feedUrl: undefined,
  allowNightly: true,
  message: null,
};

const layerServices = (
  policy: DesktopUpdatePolicy.UpdatePolicy = unmanagedPolicy,
  initialChannel: "latest" | "nightly" = "latest",
) =>
  Layer.mergeAll(
    Layer.succeed(
      DesktopEnvironment.DesktopEnvironment,
      DesktopEnvironment.DesktopEnvironment.of({
        appVersion: "1.0.0",
        runtimeInfo: {
          hostArch: "arm64",
          appArch: "arm64",
          runningUnderArm64Translation: false,
        },
        defaultDesktopSettings: { updateChannel: initialChannel },
      } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
    ),
    Layer.effect(
      DesktopState.DesktopState,
      Effect.gen(function* () {
        return DesktopState.DesktopState.of({
          quitting: yield* Ref.make(false),
          canInstallUpdates: yield* Ref.make(true),
        } as unknown as DesktopState.DesktopState["Service"]);
      }),
    ),
    Layer.succeed(ElectronWindow.ElectronWindow, {
      sendAll: () => Effect.void,
    } as unknown as ElectronWindow.ElectronWindow["Service"]),
    DesktopAppSettings.layerTest(),
    Layer.succeed(DesktopUpdatePolicy.DesktopUpdatePolicy, policy),
  );

describe("DesktopUpdates", () => {
  it.effect("reports updates disabled and persists the selected track", () =>
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      yield* updates.configure;

      const state = yield* updates.getState;
      assert.equal(state.status, "disabled");
      assert.isFalse(state.enabled);
      assert.include(state.message ?? "", "T3 Code");
      assert.isTrue(Option.isSome(yield* updates.disabledReason));

      const check = yield* updates.check("test");
      assert.isFalse(check.checked);
      assert.equal(check.state.status, "disabled");

      assert.isFalse((yield* updates.download).accepted);
      assert.isFalse((yield* updates.install).accepted);
      assert.isFalse((yield* updates.installPrepared("1.2.3")).accepted);
      assert.isFalse(yield* updates.isActionActive);
      assert.isFalse(yield* updates.isInstallActive);

      const changed = yield* updates.setChannel("nightly");
      assert.equal(changed.channel, "nightly");
      assert.equal(changed.status, "disabled");
      assert.isFalse(changed.enabled);
      assert.equal((yield* settings.get).updateChannel, "nightly");
    }).pipe(Effect.provide(DesktopUpdates.layer.pipe(Layer.provideMerge(layerServices())))),
  );

  it.effect("keeps the saved track when the managed policy blocks nightly", () =>
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      yield* updates.configure;

      const changed = yield* updates.setChannel("nightly");
      assert.equal(changed.channel, "latest");
      assert.equal((yield* settings.get).updateChannel, "latest");
    }).pipe(
      Effect.provide(
        DesktopUpdates.layer.pipe(
          Layer.provideMerge(
            layerServices({
              mode: "auto",
              feedUrl: undefined,
              allowNightly: false,
              message: null,
            }),
          ),
        ),
      ),
    ),
  );
});
