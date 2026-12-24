import type {
  ServerSetTelemetryTierInput,
  ServerTelemetryStatus,
  TelemetryLockedError,
} from "@t3tools/contracts/server";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { TelemetryOwner } from "./Identify.ts";

// This build never sends analytics anywhere and has no ingest endpoint or key.
// The service keeps its shape so callers compile, but every operation is a
// local no-op that makes no HTTP request, even when telemetry is enabled.

export interface AnalyticsErrorReport {
  readonly runtime: "server" | "web" | "desktop";
  readonly source: string;
  readonly errorTag: string;
  readonly appFrames?: ReadonlyArray<string> | undefined;
  readonly provider?: string | undefined;
  readonly rawModel?: string | undefined;
}

const OFF_STATUS: ServerTelemetryStatus = {
  effectiveTier: "off",
  configuredTier: "off",
};

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    readonly status: Effect.Effect<ServerTelemetryStatus>;
    readonly statusChanges: Stream.Stream<ServerTelemetryStatus>;
    /** Whether the event was queued to send; false when telemetry is off. */
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
      options?: { readonly anonymous?: boolean },
    ) => Effect.Effect<boolean>;
    readonly recordError: (report: AnalyticsErrorReport) => Effect.Effect<boolean>;
    readonly setTier: (
      input: ServerSetTelemetryTierInput,
    ) => Effect.Effect<ServerTelemetryStatus, TelemetryLockedError | ServerSettingsError>;
    readonly flush: Effect.Effect<void>;
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
    readonly watchOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/telemetry/AnalyticsService") {}

const record: AnalyticsService["Service"]["record"] = () => Effect.succeed(false);
const recordError: AnalyticsService["Service"]["recordError"] = () => Effect.succeed(false);
const setTier: AnalyticsService["Service"]["setTier"] = () => Effect.succeed(OFF_STATUS);
const flush: AnalyticsService["Service"]["flush"] = Effect.void;
const recordOwners: AnalyticsService["Service"]["recordOwners"] = () => Effect.void;
const watchOwners: AnalyticsService["Service"]["watchOwners"] = () => Effect.void;

export const make = Effect.succeed(
  AnalyticsService.of({
    status: Effect.succeed(OFF_STATUS),
    statusChanges: Stream.empty,
    record,
    recordError,
    setTier,
    flush,
    recordOwners,
    watchOwners,
  }),
);

export const layer = Layer.effect(AnalyticsService, make);
