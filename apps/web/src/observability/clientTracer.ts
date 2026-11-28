import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";

import { randomUUID } from "../lib/utils";

/** `service.instance.id` for this page load, shared by every resource the UI exports. */
export const serviceInstanceId = randomUUID();

// This local build exports no spans; keep the native tracer so spans stay local.
export const layer = Layer.succeed(Tracer.Tracer, Tracer.nativeTracer);
