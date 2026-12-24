import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopUserData from "./DesktopUserData.ts";

export class DesktopClerk extends Context.Service<
  DesktopClerk,
  {
    readonly configure: (options?: {
      readonly relaunch?: (
        reason: string,
        execPath: string,
        reportFailure: Effect.Effect<void>,
      ) => Effect.Effect<void>;
      readonly awaitLanguageReady?: Effect.Effect<void>;
    }) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopClerk") {}

/** This local fork never configures a Clerk frontend. */
export const desktopClerkFrontendApiHostname: string | undefined = undefined;

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;

  // The profile path must be set before Electron becomes ready.
  const userDataPath = yield* DesktopUserData.resolveUserDataPath(environment);
  yield* electronApp.setPath("userData", userDataPath);

  // Clerk skipped the profile lock on macOS; this build keeps the single-instance guarantee.
  if (
    !(yield* electronApp.requestSingleInstanceLock({
      stageLabel: environment.branding.stageLabel,
      execPath: process.execPath,
    }))
  ) {
    yield* electronApp.quit;
    return yield* Effect.interrupt;
  }
  // Chromium opens these caches at the first event-loop turn, before ready.
  yield* DesktopUserData.clearStaleGpuCaches({
    userDataPath,
    electronVersion: process.versions.electron,
  });

  return DesktopClerk.of({
    configure: Effect.fn("DesktopClerk.configure")(() => Effect.void),
  });
});

export const layer = Layer.effect(DesktopClerk, make);
