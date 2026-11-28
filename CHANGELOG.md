# Changelog

All notable changes in this unofficial fork are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and version numbers follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
- Selective upstream review watermark: `b651c65a` (2026-11-28); subsequent syncs can inspect `b651c65a..upstream/main`, continuing to exclude telemetry, Clerk authentication, T3 Connect relay, mobile/marketing targets, and background auto-updaters.
