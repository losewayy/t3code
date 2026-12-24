import type {
  DesktopUpdateActionResult,
  DesktopUpdateChannel,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@t3tools/contracts/ipc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import { createInitialDesktopUpdateState } from "./updateMachine.ts";

interface DesktopPreparedUpdateInstallResult extends DesktopUpdateActionResult {
  readonly failed: boolean;
}

export class DesktopUpdates extends Context.Service<
  DesktopUpdates,
  {
    readonly getState: Effect.Effect<DesktopUpdateState>;
    readonly isActionActive: Effect.Effect<boolean>;
    readonly isInstallActive: Effect.Effect<boolean>;
    readonly subscribe: Effect.Effect<
      {
        readonly latest: DesktopUpdateState;
        readonly changes: Stream.Stream<DesktopUpdateState>;
      },
      never,
      Scope.Scope
    >;
    readonly emitState: Effect.Effect<void>;
    readonly disabledReason: Effect.Effect<Option.Option<string>>;
    readonly configure: Effect.Effect<void, never, Scope.Scope>;
    readonly setChannel: (
      channel: DesktopUpdateChannel,
      options?: { readonly minimumVersion?: string | undefined },
    ) => Effect.Effect<DesktopUpdateState>;
    readonly check: (
      reason: string,
      options?: { readonly allowDowngrade?: boolean },
    ) => Effect.Effect<DesktopUpdateCheckResult>;
    readonly download: Effect.Effect<DesktopUpdateActionResult>;
    readonly install: Effect.Effect<DesktopUpdateActionResult>;
    readonly installPrepared: (
      expectedVersion: string,
    ) => Effect.Effect<DesktopPreparedUpdateInstallResult>;
  }
>()("@t3tools/desktop/updates/DesktopUpdates") {}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopState = yield* DesktopState.DesktopState;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const policy = yield* DesktopUpdatePolicy.DesktopUpdatePolicy;

  const disabledMessage = m(msg("Updates are unavailable in this T3 Code build."));
  const settings = yield* desktopSettings.get;
  const initial = createInitialDesktopUpdateState(
    environment.appVersion,
    environment.runtimeInfo,
    settings.updateChannel,
  );
  const updateStateRef = yield* Ref.make<DesktopUpdateState>({
    ...initial,
    enabled: false,
    status: "disabled",
    message: disabledMessage,
  });
  const stateChanges = yield* PubSub.sliding<DesktopUpdateState>(16);

  const emitState = Ref.get(updateStateRef).pipe(
    Effect.flatMap((state) => electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state)),
  );

  const channelBlocked = (channel: DesktopUpdateChannel): boolean =>
    policy.mode === "off" || (channel === "nightly" && !policy.allowNightly);

  return DesktopUpdates.of({
    getState: Ref.get(updateStateRef),
    isActionActive: Effect.succeed(false),
    isInstallActive: Effect.succeed(false),
    subscribe: Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(stateChanges);
      const latest = yield* Ref.get(updateStateRef);
      return { latest, changes: Stream.fromSubscription(subscription) };
    }),
    emitState,
    disabledReason: Effect.succeedSome(disabledMessage),
    configure: Effect.gen(function* () {
      const current = yield* desktopSettings.get;
      yield* Ref.update(updateStateRef, (state) => ({
        ...state,
        channel: current.updateChannel,
        enabled: false,
        status: "disabled" as const,
        message: disabledMessage,
      }));
      yield* Ref.set(desktopState.canInstallUpdates, false);
      yield* emitState;
    }),
    setChannel: Effect.fn("DesktopUpdates.setChannel")(function* (channel: DesktopUpdateChannel) {
      const current = yield* Ref.get(updateStateRef);
      if (channelBlocked(channel) || current.channel === channel) return current;
      const persisted = yield* desktopSettings.setUpdateChannel(channel).pipe(Effect.option);
      if (Option.isNone(persisted)) return current;
      return yield* Ref.modify(updateStateRef, (state) => {
        const next = {
          ...state,
          channel,
          enabled: false,
          status: "disabled" as const,
          message: disabledMessage,
          availableVersion: null,
          downloadedVersion: null,
        };
        return [next, next] as const;
      }).pipe(Effect.tap(() => emitState));
    }),
    check: Effect.fn("DesktopUpdates.check")(function* (
      _reason: string,
      _options?: { readonly allowDowngrade?: boolean },
    ) {
      return { checked: false, state: yield* Ref.get(updateStateRef) };
    }),
    download: Effect.gen(function* () {
      return { accepted: false, completed: false, state: yield* Ref.get(updateStateRef) };
    }),
    install: Effect.gen(function* () {
      return { accepted: false, completed: false, state: yield* Ref.get(updateStateRef) };
    }),
    installPrepared: Effect.fn("DesktopUpdates.installPrepared")(function* () {
      return {
        accepted: false,
        completed: false,
        failed: false,
        state: yield* Ref.get(updateStateRef),
      };
    }),
  });
});

export const layer = Layer.effect(DesktopUpdates, make);
