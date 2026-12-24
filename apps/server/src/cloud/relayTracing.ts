import { nodeProcessRuntimeAttributes } from "@t3tools/shared/observability";
import * as RelayTracing from "@t3tools/shared/relayTracing";

// Relay spans would leave the machine for T3 Connect, so this build never
// exports them. A `null` config makes the shared layer install no exporter.

export const allowedFor = (..._args: ReadonlyArray<unknown>): boolean => false;

export const relayLayer = (
  resource: Omit<RelayTracing.RelayClientTracingResource, "serviceInstanceId">,
  _tracingConfig?: unknown,
  _options?: unknown,
) => RelayTracing.layer(null, { ...resource, serviceInstanceId: "local" });

export const layerHeadlessRelayClient = relayLayer({
  serviceName: "t3code-server",
  runtime: "node",
  attributes: nodeProcessRuntimeAttributes(),
  client: "headless-cli",
});

export const layerServerRelayBroker = relayLayer({
  serviceName: "t3code-server",
  runtime: "node",
  attributes: nodeProcessRuntimeAttributes(),
  client: "environment-server",
  component: "relay-broker",
});
