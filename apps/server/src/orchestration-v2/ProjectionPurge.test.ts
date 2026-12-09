import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";

const layer = ProjectionMaintenance.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const now = "2026-11-01T00:00:00.000Z";
const threadId = "thread:purge";
const projectId = "project:purge";

const setProjectedSequence = (sql: SqlClient.SqlClient) =>
  sql`
    INSERT INTO orchestration_v2_projection_metadata (
      projection_name, schema_version, last_sequence, updated_at
    )
    VALUES (
      'thread-projections',
      1,
      (SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events),
      ${now}
    )
    ON CONFLICT(projection_name) DO UPDATE SET
      last_sequence = MAX(last_sequence, excluded.last_sequence)
  `;

const insertThread = (
  sql: SqlClient.SqlClient,
  id: string,
  project: string,
  options: { readonly deleted?: boolean; readonly forkedFrom?: string } = {},
) => {
  const deleted = options.deleted !== false;
  const payload = JSON.stringify({
    deletedAt: deleted ? now : null,
    ...(options.forkedFrom === undefined
      ? {}
      : { forkedFrom: { type: "run", threadId: options.forkedFrom } }),
  });
  return sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, provider_instance_id,
      runtime_mode, interaction_mode, created_at, updated_at, deleted_at, payload_json
    ) VALUES (
      ${id}, ${project}, 'Purge me', 'codex', 'codex',
      'full-access', 'default', ${now}, ${now}, ${deleted ? now : null},
      ${payload}
    )
  `;
};

/** One row in every v2 and legacy table that is scoped to the thread. */
const insertThreadChildRows = (sql: SqlClient.SqlClient, id: string) => {
  const runId = `run:${id}`;
  const nodeId = `node:${id}`;
  const providerThreadId = `provider-thread:${id}`;
  const providerSessionId = `provider-session:${id}`;
  const providerTurnId = `provider-turn:${id}`;
  const messageId = `message:${id}`;
  const turnItemId = `turn-item:${id}`;
  const scopeId = `scope:${id}`;
  const commandId = `command:${id}`;
  return Effect.gen(function* () {
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId}, ${id}, 1, 'codex', 'completed', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_run_attempts
        (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
         provider_thread_id, status, payload_json)
      VALUES (${`attempt:${id}`}, ${id}, ${runId}, 1, ${nodeId}, 'codex',
              ${providerThreadId}, 'completed', '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_nodes
        (node_id, thread_id, run_id, root_node_id, kind, status, payload_json)
      VALUES (${nodeId}, ${id}, ${runId}, ${nodeId}, 'root', 'completed', '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_sessions
        (provider_session_id, thread_id, provider, status, updated_at, payload_json)
      VALUES (${providerSessionId}, ${id}, 'codex', 'stopped', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_threads
        (provider_thread_id, thread_id, provider, status, updated_at, payload_json)
      VALUES (${providerThreadId}, ${id}, 'codex', 'stopped', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_turns
        (provider_turn_id, thread_id, provider_thread_id, node_id, ordinal, status, payload_json)
      VALUES (${providerTurnId}, ${id}, ${providerThreadId}, ${nodeId}, 1, 'completed', '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runtime_requests
        (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json)
      VALUES (${`runtime-request:${id}`}, ${id}, ${nodeId}, 'approval', 'resolved', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (${messageId}, ${id}, 'assistant', 0, ${now}, ${now},
              '{"text":"purge-needle in the search index"}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_plans
        (plan_id, thread_id, node_id, kind, status, payload_json)
      VALUES (${`plan:${id}`}, ${id}, ${nodeId}, 'plan', 'completed', '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${turnItemId}, ${id}, 1, 'command_execution', 'completed', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
      VALUES (${id}, ${turnItemId}, 1)
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_checkpoint_scopes
        (scope_id, thread_id, run_id, node_id, kind, ordinal_within_parent,
         advances_app_run_count, created_at, payload_json)
      VALUES (${scopeId}, ${id}, ${runId}, ${nodeId}, 'turn', 1, 0, ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_checkpoints
        (checkpoint_id, thread_id, scope_id, run_id, node_id, ordinal_within_scope,
         status, captured_at, payload_json)
      VALUES (${`checkpoint:${id}`}, ${id}, ${scopeId}, ${runId}, ${nodeId}, 1,
              'captured', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_handoffs
        (context_handoff_id, thread_id, target_run_id, to_provider_thread_id, strategy,
         status, updated_at, payload_json)
      VALUES (${`handoff:${id}`}, ${id}, ${runId}, ${providerThreadId}, 'compact',
              'delivered', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_transfers
        (context_transfer_id, source_thread_id, target_thread_id, type, status,
         updated_at, payload_json)
      VALUES (${`transfer:${id}`}, ${id}, ${`thread:target:${id}`}, 'summary', 'delivered',
              ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, origin, status,
         updated_at, payload_json)
      VALUES (${`subagent:${id}`}, ${id}, ${runId}, ${nodeId}, 'codex', 'app_owned',
              'completed', ${now}, '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_session_bindings
        (provider_session_id, thread_id)
      VALUES (${providerSessionId}, ${id})
    `;
    yield* sql`
      INSERT INTO orchestration_v2_thread_launch_workflows
        (command_id, thread_id, project_id, status, title, created_at, updated_at)
      VALUES (${commandId}, ${id}, ${projectId}, 'succeeded', 'Launch', ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO orchestration_v2_legacy_imports
        (thread_id, source_updated_at, shell_imported_at)
      VALUES (${id}, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO projection_threads
        (thread_id, project_id, title, created_at, updated_at, deleted_at)
      VALUES (${id}, ${projectId}, 'Purge me', ${now}, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO projection_thread_messages
        (message_id, thread_id, role, text, is_streaming, created_at, updated_at)
      VALUES (${`legacy-message:${id}`}, ${id}, 'assistant', 'legacy', 0, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO provider_session_runtime
        (thread_id, provider_name, adapter_key, status, last_seen_at)
      VALUES (${id}, 'codex', 'codex', 'stopped', ${now})
    `;
    yield* sql`
      INSERT INTO mcp_app_model_context (thread_id, item_id, server, tool, text, updated_at)
      VALUES (${id}, ${`item:${id}`}, 'server', 'tool', 'context', ${now})
    `;
  });
};

const insertThreadEvents = (sql: SqlClient.SqlClient, id: string) =>
  Effect.gen(function* () {
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`event:${id}`}, 'thread', ${id}, 1, 'thread.created',
        ${now}, 'server', '{}', '{}', 2
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_events (event_id, thread_id, event_type, occurred_at, payload_json)
      VALUES (${`v2-event:${id}`}, ${id}, 'thread.created', ${now}, '{}')
    `;
  });

const insertEffect = (sql: SqlClient.SqlClient, id: string, effectId: string, status: string) =>
  sql`
    INSERT INTO orchestration_v2_effect_outbox (
      effect_id, command_id, thread_id, effect_type, payload_json, status,
      attempt_count, available_at, created_at, updated_at
    ) VALUES (
      ${effectId}, 'command:purge', ${id}, 'terminal.cleanup', '{}', ${status},
      0, ${now}, ${now}, ${now}
    )
  `;

const countForThread = (sql: SqlClient.SqlClient, table: string, id: string) => {
  const queries: Record<
    string,
    () => Effect.Effect<ReadonlyArray<{ readonly count: number }>, SqlError.SqlError>
  > = {
    orchestration_v2_projection_messages: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_messages WHERE thread_id = ${id}`,
    orchestration_v2_projection_turn_items: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_turn_items WHERE thread_id = ${id}`,
    orchestration_v2_projection_runs: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs WHERE thread_id = ${id}`,
    orchestration_v2_projection_run_attempts: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_run_attempts WHERE thread_id = ${id}`,
    orchestration_v2_projection_nodes: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_nodes WHERE thread_id = ${id}`,
    orchestration_v2_projection_plans: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_plans WHERE thread_id = ${id}`,
    orchestration_v2_projection_checkpoints: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_checkpoints WHERE thread_id = ${id}`,
    orchestration_v2_projection_checkpoint_scopes: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_checkpoint_scopes WHERE thread_id = ${id}`,
    orchestration_v2_projection_context_handoffs: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_context_handoffs WHERE thread_id = ${id}`,
    orchestration_v2_projection_subagents: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_subagents WHERE thread_id = ${id}`,
    orchestration_v2_projection_provider_sessions: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_provider_sessions WHERE thread_id = ${id}`,
    orchestration_v2_projection_provider_threads: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${id}`,
    orchestration_v2_projection_provider_turns: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_provider_turns WHERE thread_id = ${id}`,
    orchestration_v2_projection_runtime_requests: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ${id}`,
    orchestration_v2_projection_turn_item_counts: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_turn_item_counts WHERE thread_id = ${id}`,
    orchestration_v2_projection_thread_item_counts: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_thread_item_counts WHERE thread_id = ${id}`,
    orchestration_v2_projection_provider_session_bindings: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_provider_session_bindings WHERE thread_id = ${id}`,
    orchestration_v2_turn_item_positions: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_turn_item_positions WHERE thread_id = ${id}`,
    orchestration_v2_thread_launch_workflows: () =>
      sql`SELECT COUNT(*) AS count FROM orchestration_v2_thread_launch_workflows WHERE thread_id = ${id}`,
    projection_thread_messages: () =>
      sql`SELECT COUNT(*) AS count FROM projection_thread_messages WHERE thread_id = ${id}`,
    projection_threads: () =>
      sql`SELECT COUNT(*) AS count FROM projection_threads WHERE thread_id = ${id}`,
    provider_session_runtime: () =>
      sql`SELECT COUNT(*) AS count FROM provider_session_runtime WHERE thread_id = ${id}`,
    mcp_app_model_context: () =>
      sql`SELECT COUNT(*) AS count FROM mcp_app_model_context WHERE thread_id = ${id}`,
  };
  return queries[table]!().pipe(Effect.map((rows) => rows[0]?.count ?? 0));
};

const THREAD_SCOPED_TABLES = [
  "orchestration_v2_projection_messages",
  "orchestration_v2_projection_turn_items",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_run_attempts",
  "orchestration_v2_projection_nodes",
  "orchestration_v2_projection_plans",
  "orchestration_v2_projection_checkpoints",
  "orchestration_v2_projection_checkpoint_scopes",
  "orchestration_v2_projection_context_handoffs",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_projection_provider_sessions",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_turns",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_turn_item_counts",
  "orchestration_v2_projection_thread_item_counts",
  "orchestration_v2_projection_provider_session_bindings",
  "orchestration_v2_turn_item_positions",
  "orchestration_v2_thread_launch_workflows",
  "projection_thread_messages",
  "provider_session_runtime",
  "mcp_app_model_context",
] as const;

it.effect("keeps a deleted thread while a cleanup effect is pending, then purges every row", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;

    yield* insertThread(sql, threadId, projectId);
    yield* insertThreadChildRows(sql, threadId);
    yield* insertThreadEvents(sql, threadId);
    yield* setProjectedSequence(sql);
    const [message] = yield* sql<{ readonly rowid: number }>`
      SELECT rowid FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}
    `;
    // Legacy indexes can still contain messages from already-deleted threads.
    yield* sql`
      INSERT INTO orchestration_v2_message_search (rowid, text)
      SELECT rowid, json_extract(payload_json, '$.text')
      FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}
    `;
    yield* insertEffect(sql, threadId, "effect:purge:pending", "pending");
    yield* insertEffect(sql, threadId, "effect:purge:settled", "succeeded");

    assert.deepEqual(yield* maintenance.purgeDeleted(), {
      deletedThreadCount: 0,
      deletedProjectCount: 0,
    });
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}`)[0]?.count,
      1,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_message_search
        WHERE rowid = ${message?.rowid ?? -1}`)[0]?.count,
      1,
    );

    yield* sql`
      UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'
      WHERE effect_id = 'effect:purge:pending'
    `;

    assert.deepEqual(yield* maintenance.purgeDeleted(), {
      deletedThreadCount: 1,
      deletedProjectCount: 0,
    });
    for (const table of THREAD_SCOPED_TABLES) {
      assert.equal(yield* countForThread(sql, table, threadId), 0, table);
    }
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}`)[0]?.count,
      0,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_events
        WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}`)[0]?.count,
      0,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_events
        WHERE thread_id = ${threadId}`)[0]?.count,
      0,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_message_search
        WHERE rowid = ${message?.rowid ?? -1}`)[0]?.count,
      0,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${threadId}`)[0]?.count,
      0,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM projection_threads
        WHERE thread_id = ${threadId}`)[0]?.count,
      0,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_legacy_imports
        WHERE thread_id = ${threadId}`)[0]?.count,
      0,
    );
    // Replay cursors below the purged events resync from a snapshot instead.
    assert.isAbove(
      (yield* sql<{
        readonly last_sequence: number;
      }>`SELECT last_sequence FROM orchestration_v2_projection_metadata
        WHERE projection_name = 'event-log-pruned-through'`)[0]?.last_sequence ?? 0,
      0,
    );
  }).pipe(Effect.provide(layer)),
);

const childThreadId = "thread:purge-child";

it.effect("purges a deleted project and every child thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;

    yield* sql`
      INSERT INTO projection_projects
        (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
      VALUES (${projectId}, 'Purge project', '/tmp/purge', '{}', ${now}, ${now}, ${now})
    `;
    for (const id of [threadId, childThreadId]) {
      yield* insertThread(sql, id, projectId);
      yield* insertThreadChildRows(sql, id);
      yield* insertThreadEvents(sql, id);
    }
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, last_run_status, run_count
      ) VALUES (
        'task:purge', 'Task', 'Prompt', 1, '{}', ${projectId}, NULL,
        '{}', '{}', 'full-access', 'default', 'user', 'web', ${now}, ${now}, 'succeeded', 0
      )
    `;
    yield* sql`
      INSERT INTO scheduled_task_webhook_deliveries (
        delivery_id, task_id, received_at, method, query, headers_json, body,
        body_bytes, body_truncated, outcome, signature_verified, missing_fields_json
      ) VALUES (
        'delivery:purge', 'task:purge', ${now}, 'POST', '', '{}', '{}',
        2, 0, 'accepted', 1, '[]'
      )
    `;
    yield* sql`
      INSERT INTO scheduled_task_webhook_pending (
        delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json
      ) VALUES ('pending:purge', 'task:purge', 'key', 0, '{}', '{}', '[]')
    `;
    yield* sql`
      INSERT INTO scheduled_task_webhook_replay_keys (task_id, replay_key, delivery_id, expires_at)
      VALUES ('task:purge', 'replay', 'delivery:purge', 0)
    `;
    yield* sql`
      INSERT INTO task_folders (
        root, real_root, project_id, project_root, anchor, project_path,
        project_is_worktree, created_at
      ) VALUES ('/task-folder', '/task-folder', ${projectId}, '/tmp/purge', 'a', 'p', 0, ${now})
    `;
    yield* sql`
      INSERT INTO issue_tracker_bindings (project_id, tracker, scope, updated_at)
      VALUES (${projectId}, 'linear', 'project', ${now})
    `;
    yield* setProjectedSequence(sql);
    // A pending child effect blocks the whole project purge.
    yield* insertEffect(sql, childThreadId, "effect:purge:child", "running");
    assert.equal((yield* maintenance.purgeDeleted()).deletedProjectCount, 0);

    yield* sql`
      UPDATE orchestration_v2_effect_outbox SET status = 'cancelled'
      WHERE effect_id = 'effect:purge:child'
    `;
    assert.deepEqual(yield* maintenance.purgeDeleted(), {
      deletedThreadCount: 1,
      deletedProjectCount: 1,
    });

    for (const id of [threadId, childThreadId]) {
      assert.equal(yield* countForThread(sql, "orchestration_v2_projection_messages", id), 0);
      assert.equal(yield* countForThread(sql, "orchestration_v2_projection_turn_items", id), 0);
      assert.equal(yield* countForThread(sql, "projection_threads", id), 0);
    }
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM projection_projects
        WHERE project_id = ${projectId}`)[0]?.count,
      0,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
        WHERE project_id = ${projectId}`)[0]?.count,
      0,
    );
    for (const table of ["scheduled_tasks", "task_folders", "issue_tracker_bindings"] as const) {
      assert.equal(
        (yield* sql`SELECT COUNT(*) AS count FROM ${sql.literal(table)}
          WHERE project_id = ${projectId}`)[0]?.count,
        0,
        table,
      );
    }
    for (const table of [
      "scheduled_task_webhook_deliveries",
      "scheduled_task_webhook_pending",
      "scheduled_task_webhook_replay_keys",
    ] as const) {
      assert.equal(
        (yield* sql`SELECT COUNT(*) AS count FROM ${sql.literal(table)}
          WHERE task_id = 'task:purge'`)[0]?.count,
        0,
        table,
      );
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("a failed cleanup effect blocks purge until it settles", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;

    yield* insertThread(sql, threadId, projectId);
    yield* insertThreadChildRows(sql, threadId);
    yield* insertThreadEvents(sql, threadId);
    yield* setProjectedSequence(sql);
    yield* insertEffect(sql, threadId, "effect:purge:failed", "failed");

    assert.deepEqual(yield* maintenance.purgeDeleted(), {
      deletedThreadCount: 0,
      deletedProjectCount: 0,
    });
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}`)[0]?.count,
      1,
    );
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox
        WHERE effect_id = 'effect:purge:failed'`)[0]?.count,
      1,
    );

    yield* sql`
      UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'
      WHERE effect_id = 'effect:purge:failed'
    `;
    assert.equal((yield* maintenance.purgeDeleted()).deletedThreadCount, 1);
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox
        WHERE effect_id = 'effect:purge:failed'`)[0]?.count,
      0,
    );
  }).pipe(Effect.provide(layer)),
);

const forkThreadId = "thread:purge-fork";

it.effect.each([
  { relation: "merge_back" as const, deletedProject: false, subject: "thread" },
  { relation: "merge_back" as const, deletedProject: true, subject: "project" },
  { relation: "subagent" as const, deletedProject: false, subject: "thread" },
  { relation: "subagent" as const, deletedProject: true, subject: "project" },
])(
  "keeps a deleted $subject and run-fork ancestors until its live $relation relation resolves",
  ({ relation, deletedProject }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const liveThreadId = "thread:purge-live-reference";

      if (deletedProject) {
        yield* sql`
              INSERT INTO projection_projects
                (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
              VALUES (${projectId}, 'Purge project', '/tmp/purge', '{}', ${now}, ${now}, ${now})
            `;
      }
      yield* insertThread(sql, threadId, projectId);
      yield* insertThread(sql, forkThreadId, projectId, { forkedFrom: threadId });
      yield* insertThread(sql, childThreadId, projectId, { forkedFrom: forkThreadId });
      yield* insertThread(sql, liveThreadId, "project:live", { deleted: false });
      for (const id of [threadId, forkThreadId, childThreadId]) {
        yield* insertThreadChildRows(sql, id);
        yield* insertThreadEvents(sql, id);
      }
      yield* setProjectedSequence(sql);
      if (relation === "merge_back") {
        yield* sql`
              INSERT INTO orchestration_v2_projection_context_transfers
                (context_transfer_id, source_thread_id, target_thread_id, type, status,
                 updated_at, payload_json)
              VALUES ('transfer:live', ${childThreadId}, ${liveThreadId}, 'merge_back', 'pending',
                      ${now}, '{}')
            `;
      } else {
        yield* sql`
              INSERT INTO orchestration_v2_projection_subagents
                (subagent_id, thread_id, run_id, parent_node_id, child_thread_id, provider,
                 origin, status, updated_at, payload_json)
              VALUES ('subagent:live', ${liveThreadId}, 'run:live', 'node:live', ${childThreadId},
                      'codex', 'app_owned', 'idle', ${now}, '{}')
            `;
      }

      for (const status of relation === "subagent"
        ? ["idle", "pending", "running", "waiting"]
        : ["pending"]) {
        if (relation === "subagent") {
          yield* sql`
                UPDATE orchestration_v2_projection_subagents SET status = ${status}
                WHERE subagent_id = 'subagent:live'
              `;
        }
        assert.deepEqual(yield* maintenance.purgeDeleted(), {
          deletedThreadCount: 0,
          deletedProjectCount: 0,
        });
        assert.equal(
          (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
                WHERE project_id = ${projectId}`)[0]?.count,
          3,
        );
        for (const id of [threadId, forkThreadId, childThreadId]) {
          assert.equal(yield* countForThread(sql, "orchestration_v2_projection_messages", id), 1);
          assert.equal(yield* countForThread(sql, "orchestration_v2_projection_runs", id), 1);
        }
        if (deletedProject) {
          assert.equal(
            (yield* sql`SELECT COUNT(*) AS count FROM projection_projects
                  WHERE project_id = ${projectId}`)[0]?.count,
            1,
          );
        }
      }

      if (relation === "merge_back") {
        yield* sql`
              UPDATE orchestration_v2_projection_context_transfers SET status = 'delivered'
              WHERE context_transfer_id = 'transfer:live'
            `;
      } else {
        yield* sql`
              UPDATE orchestration_v2_projection_subagents SET status = 'completed'
              WHERE subagent_id = 'subagent:live'
            `;
      }
      assert.deepEqual(yield* maintenance.purgeDeleted(), {
        deletedThreadCount: 3,
        deletedProjectCount: deletedProject ? 1 : 0,
      });
      assert.equal(
        (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
              WHERE project_id = ${projectId}`)[0]?.count,
        0,
      );
      for (const id of [threadId, forkThreadId, childThreadId]) {
        assert.equal(yield* countForThread(sql, "orchestration_v2_projection_messages", id), 0);
        assert.equal(yield* countForThread(sql, "orchestration_v2_projection_runs", id), 0);
      }
      assert.equal(
        (yield* sql`SELECT COUNT(*) AS count FROM projection_projects
              WHERE project_id = ${projectId}`)[0]?.count,
        0,
      );
      assert.equal(
        (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
              WHERE thread_id = ${liveThreadId} AND deleted_at IS NULL`)[0]?.count,
        1,
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps a deleted source thread while a live fork needs its history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;

    yield* insertThread(sql, threadId, projectId);
    yield* insertThread(sql, forkThreadId, projectId, { deleted: false, forkedFrom: threadId });
    yield* insertThreadChildRows(sql, threadId);
    yield* insertThreadEvents(sql, threadId);
    yield* setProjectedSequence(sql);

    assert.deepEqual(yield* maintenance.purgeDeleted(), {
      deletedThreadCount: 0,
      deletedProjectCount: 0,
    });
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}`)[0]?.count,
      1,
    );
    assert.equal(yield* countForThread(sql, "orchestration_v2_projection_messages", threadId), 1);

    // Deleting the last fork makes the whole chain eligible.
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET deleted_at = ${now}
      WHERE thread_id = ${forkThreadId}
    `;
    assert.equal((yield* maintenance.purgeDeleted()).deletedThreadCount, 2);
    assert.equal(yield* countForThread(sql, "orchestration_v2_projection_messages", threadId), 0);
    assert.equal(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
        WHERE thread_id IN (${threadId}, ${forkThreadId})`)[0]?.count,
      0,
    );
  }).pipe(Effect.provide(layer)),
);
