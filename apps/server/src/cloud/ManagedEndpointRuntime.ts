import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

export type CloudManagedEndpointRuntimeStatus =
  | {
      readonly status: "disabled";
    }
  | {
      readonly status: "failed";
      readonly providerKind: RelayManagedEndpointRuntimeConfig["providerKind"];
      readonly failure: "unsupported-platform" | "not-installed" | "spawn-failed";
      readonly reason: string;
      readonly tunnelId?: string;
      readonly tunnelName?: string;
    }
  | {
      readonly status: "running";
      readonly providerKind: "cloudflare_tunnel";
      readonly pid: number;
      readonly tunnelId?: string;
      readonly tunnelName?: string;
    }
  | {
      readonly status: "unsupported";
      readonly providerKind: RelayManagedEndpointRuntimeConfig["providerKind"];
    };

/** What the running cloudflared reports about itself. `null` fields are not known yet. */
export interface ConnectorFacts {
  readonly pid: number;
  readonly readyConnections: number | null;
  /** The public tunnel hostname from the remote config cloudflared receives once it connects. */
  readonly hostname: string | null;
  /** The local origin that remote config routes the public hostname to. */
  readonly origin: string | null;
  readonly protocol: string | null;
}

export const RELAY_CLIENT_LOG_FILE = "relay-client.ndjson";

export function classifyRelayClientOutput(
  line: string,
): "connected" | "unregistered" | "warning" | "debug" {
  if (/\bRegistered tunnel connection\b/iu.test(line)) {
    return "connected";
  }
  // cloudflared logs a browser closing its request mid-stream as ERR; the tunnel itself is fine.
  if (
    /\bERR\s+(?:Request failed\s+)?error="Incoming request ended abruptly: context canceled"(?:\s|$)/u.test(
      line,
    )
  ) {
    return "debug";
  }
  // cloudflared uses zerolog FTL/PNC for fatal/panic; classify them above debug too.
  if (/\b(?:ERR|WRN|FTL|PNC)\b/u.test(line)) {
    return "warning";
  }
  return /\bINF\b.*\bUnregistered tunnel connection\b/u.test(line) ? "unregistered" : "debug";
}

/** Edge rejection wording varies; any Unauthorized registration error counts. */
export function isRejectedRelayClientTunnelOutput(line: string): boolean {
  return (
    /\bRegister tunnel error from server side\b/iu.test(line) &&
    /error="(?:Unauthorized:[^"]*|Failed to get tunnel|Tunnel not found|Record for tunnel not found|Invalid tunnel secret)"/iu.test(
      line,
    )
  );
}

export interface CloudManagedEndpointRecoveryRequest {
  readonly config: RelayManagedEndpointRuntimeConfig;
  readonly tunnelRejected: boolean;
  readonly nextRejection: Effect.Effect<void>;
}

export class CloudManagedEndpointRuntime extends Context.Service<
  CloudManagedEndpointRuntime,
  {
    readonly applyConfig: (
      config: RelayManagedEndpointRuntimeConfig | null,
    ) => Effect.Effect<CloudManagedEndpointRuntimeStatus>;
    /** `null` when no connector is running. */
    readonly inspectConnector: Effect.Effect<ConnectorFacts | null>;
    /** Emits when a connector registers a connection or its readiness changes. */
    readonly readinessChanged: Stream.Stream<void>;
    readonly recoveryRequests: Stream.Stream<CloudManagedEndpointRecoveryRequest>;
    readonly requestRecovery: (config: RelayManagedEndpointRuntimeConfig) => Effect.Effect<void>;
    /**
     * Restarts the connector if it still runs as `pid` and `stillDead` holds once it has
     * the lock. Returns whether it sent the restart.
     */
    readonly restartConnector: (
      pid: number,
      stillDead: Effect.Effect<boolean>,
    ) => Effect.Effect<boolean>;
    readonly tunnelConnected: Stream.Stream<void>;
    readonly tunnelWanted: Stream.Stream<boolean>;
    readonly withLinkStateLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/cloud/ManagedEndpointRuntime/CloudManagedEndpointRuntime") {}

// This build never installs, hashes, or spawns cloudflared. The service keeps
// its shape but reports no connector and a disabled runtime.
const make = Effect.succeed(
  CloudManagedEndpointRuntime.of({
    applyConfig: Effect.fn("CloudManagedEndpointRuntime.applyConfig")(() =>
      Effect.succeed({ status: "disabled" as const }),
    ),
    inspectConnector: Effect.succeed(null),
    readinessChanged: Stream.empty,
    recoveryRequests: Stream.empty,
    requestRecovery: Effect.fn("CloudManagedEndpointRuntime.requestRecovery")(() => Effect.void),
    restartConnector: Effect.fn("CloudManagedEndpointRuntime.restartConnector")(() =>
      Effect.succeed(false),
    ),
    tunnelConnected: Stream.empty,
    tunnelWanted: Stream.make(false),
    withLinkStateLock: Effect.fn("CloudManagedEndpointRuntime.withLinkStateLock")(
      <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
    ),
  }),
);

export const layer = Layer.effect(CloudManagedEndpointRuntime, make);
