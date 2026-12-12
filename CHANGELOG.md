# Changelog

All notable changes in this unofficial fork are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and version numbers follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.16] - 2026-12-13

- Merged upstream through `93dba8261` from `2d4fe8905`, including thread groups, terminal search, file selection quotes, larger direct uploads, and dictation improvements.
- Kept Pi's Standard and Fast choices for supported Codex models alongside upstream Anthropic fast mode. Next-prompt suggestions remain opt-in to avoid extra provider requests.
- Preserved the fork's local diagnostics, MCP recovery, SQLite cleanup, Windows monitoring, Chinese defaults, and privacy exclusions.

## [0.1.15] - 2026-12-09

- Merged upstream through `2d4fe8905`, using `fcfe62c99` as the previous synchronization baseline, including the new subagent panel and detached thread windows.
- Kept local MCP recovery, physical SQLite cleanup, targeted Windows resource monitoring, Chinese defaults, and Pi Standard/Fast model choices.
- Kept telemetry, OTLP exports, Clerk, cloud relay, automatic updates, and mobile/marketing targets disabled or excluded.

## [0.1.13] - 2026-12-02

- Synced upstream changes through `fcfe62c9` (from review watermark `46f558a4`) across server, web, desktop, providers, client-runtime, shared packages, and docs.
- Preserved all local fork customizations: `t3 mcp-stdio` bridge recovery, physical SQLite purge, Windows two-stage resource monitor, `zh` locale defaults, and Pi Standard/Fast choices for official Codex models.
- Preserved all fork exclusions: telemetry/analytics exports, OTLP export, Clerk auth, T3 Connect/cloud relay, mobile/marketing targets, and automatic updates.

## [0.1.12] - 2026-11-30

- Added Standard and Fast choices in Pi for supported models on the official Codex endpoint.
- Selectively imported upstream fixes for session recovery, Codex and ACP providers, content search, Git worktrees, local MCP, desktop connections, and the web UI.
- Reviewed upstream through `46f558a4` (after `b651c65a`). This is a review watermark, not a merge base. See the cherry-pick trailers for imported commits. Keep telemetry, cloud relay, Clerk, mobile and marketing targets, and automatic updates excluded in future syncs.

## [0.1.11] - 2026-11-28

### Added

- Local `t3 mcp-stdio` CLI bridge for external MCP clients with automatic reconnection across server restarts.
- Second-instance Electron window activation on desktop launch.

### Changed

- Removed telemetry ingestion, OTLP export, Clerk authentication, cloud relay tunneling, mobile app targets, and background auto-updaters; kept diagnostics and agent feedback reports local to the server.
- Separated local MCP setup from external client authorization and kept browser/MCP thread links pointed at the connected local server.
- Bounded provider session/usage scanning to explicitly configured providers and disabled automatic background pricing/manifest fetches.
- Defaulted desktop/web locale detection toward Simplified Chinese (`zh`) when appropriate while retaining existing language catalogs.
- Set Windows packaged payload limit to accommodate staged local dependencies.

### Fixed

- Physical SQLite cleanup for deleted threads/projects and orphaned projection/FTS5 tombstones without breaking active Git worktree fork chains.
- Targeted two-stage Windows process inspection in `native/resource-monitor` to reduce polling overhead.
- Cherry-picked upstream bug fixes and stability improvements across Antigravity, ACP, Windows desktop paths, worktree approvals, agent recovery, and workflow handling.

### Upstream Sync Baseline

- Git base commit: `8b70e733` (2026-11-24).
- Selective upstream review watermark for this release: `b651c65a` (2026-11-28).
