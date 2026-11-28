<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
</p>

<h1 align="center">T3 Code</h1>

<p align="center">
  A local-first desktop and web workbench for coding agents.<br />
  <sub>An unofficial MIT-licensed fork derived from the T3 Code source code. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.</sub>
</p>

## Overview

**T3 Code** keeps the local Electron desktop app, Node server, and web UI for running and coordinating coding agents on your own machine, while removing cloud relays, telemetry, auto-updaters, and unprompted filesystem or network background activity.

### Preserved local capabilities

- **Multi-provider orchestration**: Codex, Claude Code, Antigravity, ACP adapters, and user-configured local providers (with dynamic CLI model discovery).
- **Bidirectional MCP coordination**: `delegate_task`, `t3_thread_send`, `t3_thread_wait`, `t3_background_wait`, and `schedule_task`.
- **Workspace tooling**: Git worktree management, integrated local terminals, checkpoints, and user-triggered browser preview/import.

### Fork changes

- **Isolated state & branding**: Stores local state under `~/.t3` (override with `T3CODE_HOME`) with separate Chromium profile storage and `T3 Code` assets.
- **No telemetry or cloud relay**: Disables OTLP tracing/metrics forwarding, analytics delivery, Clerk authentication, T3 Connect cloud relay/`cloudflared`, mobile surfaces, and desktop auto-updaters.
- **Bounded local scanning & network**: Stops scanning unconfigured CLI home directories and disables background GitHub manifest and LiteLLM pricing fetches (manual model catalog refresh remains opt-in behind `enableProviderUpdateChecks`).
- **Windows resource monitoring**: Enables two-stage targeted process inspection in `native/resource-monitor` instead of whole-machine process refresh.
- **SQLite physical purge**: Runs orphaned projection/FTS5 tombstones cleanup after storage/worktree cleanup checks while preserving active Git fork chains.

## Connect a local MCP client

Open **Use T3 Code in another app (MCP)** in Sharing & access and copy the
`t3 mcp-stdio` configuration into your agent. It uses your local system account.
Remove the configuration from that agent to stop it connecting. Apps that connect
via URL have their own permission settings under **Connect via URL**.

## Requirements

- **Node.js** (see `package.json` `engines`)
- **pnpm** (`corepack enable` or matching `packageManager`)
- **Rust / Cargo** (optional, required to build `native/resource-monitor`)
- Any coding agent CLIs you choose to enable locally

## Development & Build

```bash
pnpm install
pnpm run typecheck
pnpm run build
```

Run the desktop app or server locally:

```bash
pnpm run build:resource-monitor
pnpm run start:desktop
```

Or run development mode:

```bash
pnpm run dev
```

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks

This project is an **unofficial** derivative fork based on the MIT-licensed T3 Code source code and is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The MIT License applies only to the source code and grants no trademark rights. See [TRADEMARK.md](./TRADEMARK.md) for T3 Tools, Inc.'s trademark and branding policy.
