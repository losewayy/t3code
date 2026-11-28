import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/**
 * Upstream profile migration is disabled in this fork: it must never read another install's
 * Chromium Local Storage. The service keeps its shape for the IPC and preload startup handshake.
 */
export class DesktopLegacyLocalStorage extends Context.Service<
  DesktopLegacyLocalStorage,
  {
    readonly load: (userDataPath: string) => Effect.Effect<void>;
    readonly take: Effect.Effect<Option.Option<Readonly<Record<string, string>>>>;
    readonly complete: Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopLegacyLocalStorage") {}

export const layer = Layer.succeed(
  DesktopLegacyLocalStorage,
  DesktopLegacyLocalStorage.of({
    load: Effect.fn("DesktopLegacyLocalStorage.load")(() => Effect.void),
    take: Effect.succeedNone,
    complete: Effect.void,
  }),
);
