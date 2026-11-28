import { it } from "@effect/vitest";

import * as DesktopRemoteUpdates from "./DesktopRemoteUpdates.ts";

it.effect(
  "serves no remote update requests in this local build",
  () => DesktopRemoteUpdates.listen,
);
