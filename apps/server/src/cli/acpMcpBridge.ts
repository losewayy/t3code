import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { runAcpMcpCliFastPath, runLocalAcpMcpStdioBridge } from "../mcp/AcpMcpStdioBridge.ts";
import { baseDirFlag } from "./config.ts";
import { reportThreadErrors, withLocalMcpBridge } from "./thread.ts";

/** The credential stays in the environment, never on the command line. */
export const acpMcpBridgeCommand = Command.make("acp-mcp-bridge").pipe(
  Command.withDescription("Bridge T3 Code's MCP endpoint to stdio for ACP agents."),
  Command.unlisted,
  Command.withHandler(() => Effect.promise(() => runAcpMcpCliFastPath("acp-mcp-bridge", []))),
);

export const acpMcpCallCommand = Command.make("acp-mcp-call", {
  tool: Argument.String("tool"),
  argumentsJson: Argument.String("arguments-json"),
}).pipe(
  Command.withDescription("Call one T3 Code MCP tool from an ACP agent terminal."),
  Command.unlisted,
  Command.withHandler(({ tool, argumentsJson }) =>
    Effect.promise(() => runAcpMcpCliFastPath("acp-mcp-call", [tool, argumentsJson])),
  ),
);

/** Bridge local stdio MCP clients (such as external IDEs) to the running local server. */
export const mcpStdioCommand = Command.make("mcp-stdio", {
  baseDir: baseDirFlag,
  label: Flag.String("label").pipe(
    Flag.withDescription("Optional label recorded for the local MCP client session."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Bridge local stdio MCP traffic to the running T3 Code server."),
  Command.unlisted,
  Command.withHandler(({ baseDir, label }) =>
    reportThreadErrors(
      withLocalMcpBridge(
        {
          baseDir,
          json: true,
          clientLabel: Option.getOrElse(label, () => "local stdio mcp"),
        },
        (resolveConnection) =>
          runLocalAcpMcpStdioBridge({
            resolveConnection,
          }),
      ),
    ),
  ),
);
