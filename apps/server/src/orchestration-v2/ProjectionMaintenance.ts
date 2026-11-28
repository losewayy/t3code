import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  EVENT_LOG_PRUNE_MARK,
  EVENT_LOG_PRUNED_THROUGH,
} from "../persistence/OrchestrationEventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class ProjectionMaintenanceError extends Schema.TaggedError<ProjectionMaintenanceError>()(
  "ProjectionMaintenanceError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface ProjectionMaintenanceV2Shape {
  /** Deletes events the projections already cover once they are older than the retained history. */
  readonly pruneEventStore: (betweenPages?: Effect.Effect<void>) => Effect.Effect<
    {
      readonly deletedEventCount: number;
      readonly deletedReceiptCount: number;
      readonly reclaimableBytes: number;
    },
    ProjectionMaintenanceError
  >;
  /**
   * Physically removes deleted threads and projects once their outbox effects settle,
   * including child projection rows, the search index, and their event history.
   */
  readonly purgeDeleted: () => Effect.Effect<
    {
      readonly deletedThreadCount: number;
      readonly deletedProjectCount: number;
    },
    ProjectionMaintenanceError
  >;
}

export class ProjectionMaintenanceV2 extends Context.Service<
  ProjectionMaintenanceV2,
  ProjectionMaintenanceV2Shape
>()("t3/orchestration-v2/ProjectionMaintenance/ProjectionMaintenanceV2") {}

// Reconnect replay and command-id retries read this tail; older cursors resync from a snapshot.
const RETAINED_EVENT_HISTORY = Duration.days(1);
// Small pages bound work on the reader worker and synchronous fallback.
const PAGE_SIZE = 50;
const REFERENCE_SCAN_WINDOW = 1000;

type MetadataRow = {
  readonly projection_name: string;
  readonly last_sequence: number;
  readonly updated_at: string;
};

export const layer: Layer.Layer<ProjectionMaintenanceV2, never, SqlClient.SqlClient> = Layer.effect(
  ProjectionMaintenanceV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const writeMetadata = (name: string, sequence: number, at: DateTime.Utc) => sql`
      INSERT INTO orchestration_v2_projection_metadata (
        projection_name, schema_version, last_sequence, updated_at
      )
      VALUES (
        ${name},
        ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
        ${sequence},
        ${DateTime.formatIso(at)}
      )
      ON CONFLICT(projection_name) DO UPDATE SET
        last_sequence = MAX(last_sequence, excluded.last_sequence),
        updated_at = excluded.updated_at
    `;

    // Collects anchors whose prompt later rows borrow through promptSequence.
    const readPromptReferences = Effect.fnUntraced(function* (
      afterSequence: number,
      throughSequence: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = new Set<number>();
      for (let cursor = afterSequence; cursor < throughSequence;) {
        const windowEnd = Math.min(cursor + REFERENCE_SCAN_WINDOW, throughSequence);
        const rows = yield* sql<{ readonly prompt_sequence: number }>`
          SELECT json_extract(payload_json, '$.promptSequence') AS prompt_sequence
          FROM orchestration_events
          WHERE sequence > ${cursor}
            AND sequence <= ${windowEnd}
            AND event_type IN ('subagent.updated', 'turn-item.updated')
            AND json_type(payload_json, '$.promptSequence') = 'integer'
        `.pipe(NodeSqliteClient.readOnly);
        for (const row of rows) referenced.add(row.prompt_sequence);
        cursor = windowEnd;
        yield* betweenPages;
      }
      return referenced;
    });

    const pruneEvents = Effect.fnUntraced(function* (
      throughSequence: number,
      head: number,
      betweenPages: Effect.Effect<void>,
    ) {
      const referenced = yield* readPromptReferences(throughSequence, head, betweenPages);
      // Stream heads at or below the boundary are kept, so the anchors they borrow must stay too.
      const keptHeadReferences = yield* sql<{ readonly prompt_sequence: number }>`
        SELECT json_extract(event.payload_json, '$.promptSequence') AS prompt_sequence
        FROM (
          SELECT MAX(sequence) AS sequence FROM orchestration_events
          GROUP BY aggregate_kind, stream_id
        ) AS heads
        JOIN orchestration_events AS event ON event.sequence = heads.sequence
        WHERE heads.sequence <= ${throughSequence}
          AND event.event_type IN ('subagent.updated', 'turn-item.updated')
          AND json_type(event.payload_json, '$.promptSequence') = 'integer'
      `.pipe(NodeSqliteClient.readOnly);
      for (const row of keptHeadReferences) referenced.add(row.prompt_sequence);
      yield* betweenPages;
      let referencesThrough = head;
      let deleted = 0;
      let cursor = 0;
      while (cursor < throughSequence) {
        const rows = yield* sql<{ readonly sequence: number; readonly prunable: number }>`
          SELECT
            event.sequence,
            CASE
              WHEN event.application_event_version = 1 THEN 0
              -- The legacy importer treats a thread without thread.created as not yet imported.
              WHEN event.event_type = 'thread.created' THEN 0
              -- Codex usage history reads the selection a run attempt started with.
              WHEN event.event_type = 'run.updated'
                AND json_extract(event.payload_json, '$.status') = 'running' THEN 0
              -- The newest row keeps each stream's high water, stream_version, and snapshot sequence.
              WHEN event.sequence = (
                SELECT MAX(newer.sequence) FROM orchestration_events AS newer
                WHERE newer.aggregate_kind = event.aggregate_kind
                  AND newer.stream_id = event.stream_id
              ) THEN 0
              ELSE 1
            END AS prunable
          FROM orchestration_events AS event
          WHERE event.sequence > ${cursor}
            AND event.sequence <= ${throughSequence}
          ORDER BY event.sequence ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const candidates = rows.filter((row) => row.prunable === 1).map((row) => row.sequence);
        // Never hold a transaction or the reader lock across a yield or a rest.
        yield* Effect.yieldNow;
        if (candidates.length > 0) {
          deleted += yield* sql.withTransaction(
            Effect.gen(function* () {
              // Rows appended since the reference scan may borrow a prompt from a candidate.
              const appended = yield* sql<{
                readonly sequence: number;
                readonly prompt_sequence: number | null;
              }>`
                SELECT
                  sequence,
                  CASE
                    WHEN event_type IN ('subagent.updated', 'turn-item.updated')
                      AND json_type(payload_json, '$.promptSequence') = 'integer'
                    THEN json_extract(payload_json, '$.promptSequence')
                  END AS prompt_sequence
                FROM orchestration_events
                WHERE sequence > ${referencesThrough}
              `;
              for (const row of appended) {
                if (row.prompt_sequence !== null) referenced.add(row.prompt_sequence);
                referencesThrough = Math.max(referencesThrough, row.sequence);
              }
              const obsolete = candidates.filter((sequence) => !referenced.has(sequence));
              if (obsolete.length === 0) return 0;
              yield* sql`DELETE FROM orchestration_events WHERE sequence IN ${sql.in(obsolete)}`;
              return obsolete.length;
            }),
          );
          yield* Effect.yieldNow;
        }
        // Rest after every page, including the last, so the next loop starts a fresh slice.
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? throughSequence;
      }
      return deleted;
    });

    // Imported legacy threads are served from v2 rows; their v1 events and receipts have no reader.
    const pruneImportedLegacyHistory = Effect.fnUntraced(function* (
      throughSequence: number,
      throughReceiptRowId: number,
      betweenPages: Effect.Effect<void>,
    ) {
      let deletedEventCount = 0;
      let deletedReceiptCount = 0;
      for (let cursor = 0; ;) {
        const rows = yield* sql<{ readonly sequence: number; readonly imported: number }>`
          SELECT
            event.sequence,
            event.aggregate_kind = 'thread' AND EXISTS (
              SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
              WHERE legacy_import.thread_id = event.stream_id
                AND legacy_import.transcript_imported_at IS NOT NULL
            ) AS imported
          FROM orchestration_events AS event
            INDEXED BY idx_orchestration_events_application_sequence
          WHERE event.application_event_version = 1
            AND event.sequence > ${cursor}
            AND event.sequence <= ${throughSequence}
          ORDER BY event.sequence ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const obsolete = rows.filter((row) => row.imported === 1).map((row) => row.sequence);
        yield* Effect.yieldNow;
        if (obsolete.length > 0) {
          yield* sql`DELETE FROM orchestration_events WHERE sequence IN ${sql.in(obsolete)}`;
          deletedEventCount += obsolete.length;
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.sequence ?? cursor;
      }
      for (let cursor = 0; ;) {
        const rows = yield* sql<{
          readonly row_id: number;
          readonly command_id: string;
          readonly imported: number;
        }>`
          SELECT
            receipt.rowid AS row_id,
            receipt.command_id,
            receipt.command_type = 'legacy' AND receipt.aggregate_kind = 'thread' AND EXISTS (
              SELECT 1 FROM orchestration_v2_legacy_imports AS legacy_import
              WHERE legacy_import.thread_id = receipt.aggregate_id
                AND legacy_import.transcript_imported_at IS NOT NULL
            ) AS imported
          FROM orchestration_command_receipts AS receipt
          WHERE receipt.rowid > ${cursor} AND receipt.rowid <= ${throughReceiptRowId}
          ORDER BY receipt.rowid ASC
          LIMIT ${PAGE_SIZE}
        `.pipe(NodeSqliteClient.readOnly);
        const obsolete = rows.filter((row) => row.imported === 1).map((row) => row.command_id);
        yield* Effect.yieldNow;
        if (obsolete.length > 0) {
          yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id IN ${sql.in(obsolete)}`;
          deletedReceiptCount += obsolete.length;
          yield* Effect.yieldNow;
        }
        yield* betweenPages;
        if (rows.length < PAGE_SIZE) break;
        cursor = rows.at(-1)?.row_id ?? cursor;
      }
      return { deletedEventCount, deletedReceiptCount };
    });

    // A pass prunes through the mark the previous pass left once that mark is a day old, so
    // at least RETAINED_EVENT_HISTORY of events always remains. Receipts stay for idempotency.
    const pruneEventStore = Effect.fn("ProjectionMaintenance.pruneEventStore")(
      function* (betweenPages: Effect.Effect<void> = Effect.void) {
        const now = yield* DateTime.now;
        const metadata = yield* sql<MetadataRow>`
          SELECT projection_name, last_sequence, updated_at
          FROM orchestration_v2_projection_metadata
          WHERE projection_name IN (
            'thread-projections', ${EVENT_LOG_PRUNE_MARK}, ${EVENT_LOG_PRUNED_THROUGH}
          )
        `.pipe(NodeSqliteClient.readOnly);
        const read = (name: string) => metadata.find((row) => row.projection_name === name);
        const projected = read("thread-projections")?.last_sequence ?? 0;
        const mark = read(EVENT_LOG_PRUNE_MARK);
        const prunedThrough = read(EVENT_LOG_PRUNED_THROUGH)?.last_sequence ?? 0;
        // Fixed bounds: foreground commits during the pass wait for the next one.
        const bounds = yield* sql<{ readonly sequence: number; readonly receipt_row_id: number }>`
          SELECT
            COALESCE((SELECT MAX(sequence) FROM orchestration_events), 0) AS sequence,
            COALESCE((SELECT MAX(rowid) FROM orchestration_command_receipts), 0) AS receipt_row_id
        `.pipe(NodeSqliteClient.readOnly);
        const head = bounds[0]?.sequence ?? 0;

        let deletedEventCount = 0;
        const markIsDue =
          mark !== undefined &&
          DateTime.toEpochMillis(now) - Date.parse(mark.updated_at) >=
            Duration.toMillis(RETAINED_EVENT_HISTORY);
        if (mark !== undefined && markIsDue) {
          const throughSequence = Math.max(Math.min(mark.last_sequence, projected), prunedThrough);
          if (throughSequence > prunedThrough) {
            // Publish the boundary first so resuming clients take a snapshot, never a partial replay.
            yield* writeMetadata(EVENT_LOG_PRUNED_THROUGH, throughSequence, now);
          }
          deletedEventCount += yield* pruneEvents(throughSequence, head, betweenPages);
        }
        if (mark === undefined || markIsDue) yield* writeMetadata(EVENT_LOG_PRUNE_MARK, head, now);

        const legacy = yield* pruneImportedLegacyHistory(
          head,
          bounds[0]?.receipt_row_id ?? 0,
          betweenPages,
        );
        deletedEventCount += legacy.deletedEventCount;

        const freelistRows = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        const pageSizeRows = yield* sql<{ readonly page_size: number }>`PRAGMA page_size`;
        const reclaimableBytes =
          (freelistRows[0]?.freelist_count ?? 0) * (pageSizeRows[0]?.page_size ?? 0);

        return {
          deletedEventCount,
          deletedReceiptCount: legacy.deletedReceiptCount,
          reclaimableBytes,
        };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "prune event store", cause }),
      ),
    );

    const projectedSequence = sql<{ readonly last_sequence: number }>`
      SELECT last_sequence FROM orchestration_v2_projection_metadata
      WHERE projection_name = 'thread-projections'
    `.pipe(Effect.map((rows) => rows[0]?.last_sequence ?? 0));

    /** Keeps every reconnecting cursor that could miss a purged event resync from a snapshot. */
    const advancePrunedThrough = Effect.fn("ProjectionMaintenance.advancePrunedThrough")(function* (
      sequence: number,
    ) {
      const now = yield* DateTime.now;
      const [current] = yield* sql<{ readonly last_sequence: number }>`
          SELECT last_sequence FROM orchestration_v2_projection_metadata
          WHERE projection_name = ${EVENT_LOG_PRUNED_THROUGH}
        `;
      const next = Math.max(current?.last_sequence ?? 0, sequence);
      yield* writeMetadata(EVENT_LOG_PRUNED_THROUGH, next, now);
    });

    const deleteThreadScopedRows = Effect.fn("ProjectionMaintenance.deleteThreadScopedRows")(
      function* (threadId: string, hasSearchIndex: boolean) {
        if (hasSearchIndex) {
          // Delete before the messages trigger so a contentless index without triggers still empties.
          yield* sql`
            DELETE FROM orchestration_v2_message_search
            WHERE rowid IN (
              SELECT rowid FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}
            )
          `;
        }
        yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_run_attempts WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_plans WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_checkpoints WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_checkpoint_scopes WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_context_handoffs WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_provider_sessions WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_provider_turns WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_turn_item_counts WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_thread_item_counts WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_provider_session_bindings WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_thread_launch_workflows WHERE thread_id = ${threadId}`;
        yield* sql`
          DELETE FROM orchestration_v2_projection_context_transfers
          WHERE source_thread_id = ${threadId} OR target_thread_id = ${threadId}
        `;
        yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;
        // Both event stores: replay reads `orchestration_events`, and the legacy importer
        // resurrects a `projection_threads` row that has no `thread.created` event.
        yield* sql`
          DELETE FROM orchestration_events
          WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
        `;
        yield* sql`DELETE FROM orchestration_v2_events WHERE thread_id = ${threadId}`;
        // Only settled effects that may not retry: a pending, running, or failed cleanup
        // must still run (or keep its diagnostics) before its thread disappears.
        yield* sql`
          DELETE FROM orchestration_v2_effect_outbox
          WHERE thread_id = ${threadId}
            AND status IN ('succeeded', 'cancelled')
        `;
        // Legacy tables can re-import or re-scan a purged thread, so they go with it.
        yield* sql`DELETE FROM projection_thread_messages WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM projection_thread_sessions WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM projection_thread_pull_requests WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM provider_session_runtime WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM mcp_app_model_context WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM agent_feedback WHERE thread_id = ${threadId}`;
        yield* sql`
          DELETE FROM scheduled_task_webhook_deliveries
          WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE thread_id = ${threadId})
        `;
        yield* sql`
          DELETE FROM scheduled_task_webhook_pending
          WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE thread_id = ${threadId})
        `;
        yield* sql`
          DELETE FROM scheduled_task_webhook_replay_keys
          WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE thread_id = ${threadId})
        `;
        yield* sql`DELETE FROM scheduled_tasks WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM projection_threads WHERE thread_id = ${threadId}`;
        yield* sql`DELETE FROM orchestration_v2_legacy_imports WHERE thread_id = ${threadId}`;
      },
    );

    /**
     * Purges one thread inside the caller's transaction. Returns 0 while a deletion effect is
     * pending or an event for the thread has not been projected yet, so a later pass retries.
     */
    const purgeThreadRows = Effect.fn("ProjectionMaintenance.purgeThreadRows")(function* (
      threadId: string,
      hasSearchIndex: boolean,
      projected: number,
    ) {
      // A live fork displays its source's inherited history after that source is deleted.
      // Keep every thread reachable from a non-deleted fork (directly or transitively).
      const [retained] = yield* sql<{ readonly count: number }>`
          WITH RECURSIVE retained_checkpoint_threads(thread_id) AS (
            SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
            UNION
            SELECT json_extract(t.payload_json, '$.forkedFrom.threadId')
            FROM orchestration_v2_projection_threads t
            JOIN retained_checkpoint_threads retained ON retained.thread_id = t.thread_id
            WHERE json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
          )
          SELECT COUNT(*) AS count FROM retained_checkpoint_threads
          WHERE thread_id = ${threadId}
        `;
      if ((retained?.count ?? 0) > 0) return 0;

      const [pending] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox
          WHERE thread_id = ${threadId} AND status IN ('pending', 'running', 'failed')
        `;
      if ((pending?.count ?? 0) > 0) return 0;

      const [maxEvent] = yield* sql<{ readonly maxSequence: number | null }>`
          SELECT MAX(sequence) AS maxSequence FROM orchestration_events
          WHERE aggregate_kind = 'thread'
            AND stream_id = ${threadId}
            AND application_event_version = 2
        `;
      const maxSequence = maxEvent?.maxSequence ?? null;
      // Purge only what the projection has applied; otherwise a replay could move backwards.
      if (maxSequence !== null && maxSequence > projected) return 0;

      yield* deleteThreadScopedRows(threadId, hasSearchIndex);
      if (maxSequence !== null) yield* advancePrunedThrough(maxSequence);
      return 1;
    });

    const purgeThread = (threadId: string, hasSearchIndex: boolean) =>
      sql.withTransaction(
        Effect.gen(function* () {
          return yield* purgeThreadRows(threadId, hasSearchIndex, yield* projectedSequence);
        }),
      );

    const purgeProject = (projectId: string, hasSearchIndex: boolean) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const projected = yield* projectedSequence;
          const threads = yield* sql<{ readonly thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads WHERE project_id = ${projectId}
          `;
          const threadIds = threads.map((thread) => thread.thread_id);
          if (threadIds.length > 0) {
            // A project whose child thread is still live is not finished deleting.
            const [live] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM orchestration_v2_projection_threads
              WHERE project_id = ${projectId} AND deleted_at IS NULL
            `;
            if ((live?.count ?? 0) > 0) return 0;
            // A live fork in another project keeps its source thread, and the project
            // row that anchors that thread, until every fork is deleted too.
            const retained = yield* sql<{ readonly thread_id: string }>`
              WITH RECURSIVE retained_checkpoint_threads(thread_id) AS (
                SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL
                UNION
                SELECT json_extract(t.payload_json, '$.forkedFrom.threadId')
                FROM orchestration_v2_projection_threads t
                JOIN retained_checkpoint_threads retained ON retained.thread_id = t.thread_id
                WHERE json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
              )
              SELECT thread_id FROM retained_checkpoint_threads
              WHERE thread_id IN ${sql.in(threadIds)}
            `;
            if (retained.length > 0) return 0;
            const [pending] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM orchestration_v2_effect_outbox
              WHERE status IN ('pending', 'running', 'failed') AND thread_id IN ${sql.in(threadIds)}
            `;
            if ((pending?.count ?? 0) > 0) return 0;
            const [threadMax] = yield* sql<{ readonly maxSequence: number | null }>`
              SELECT MAX(sequence) AS maxSequence FROM orchestration_events
              WHERE aggregate_kind = 'thread'
                AND application_event_version = 2
                AND stream_id IN ${sql.in(threadIds)}
            `;
            const maxThreadSequence = threadMax?.maxSequence ?? null;
            if (maxThreadSequence !== null && maxThreadSequence > projected) return 0;
          }

          const [projectEvent] = yield* sql<{ readonly maxSequence: number | null }>`
            SELECT MAX(sequence) AS maxSequence FROM orchestration_events
            WHERE aggregate_kind = 'project' AND stream_id = ${projectId}
          `;
          const maxProjectSequence = projectEvent?.maxSequence ?? null;
          if (maxProjectSequence !== null && maxProjectSequence > projected) return 0;

          let maxDeleted = maxProjectSequence ?? 0;
          for (const threadId of threadIds) {
            const [threadEvent] = yield* sql<{ readonly maxSequence: number | null }>`
              SELECT MAX(sequence) AS maxSequence FROM orchestration_events
              WHERE aggregate_kind = 'thread'
                AND application_event_version = 2
                AND stream_id = ${threadId}
            `;
            maxDeleted = Math.max(maxDeleted, threadEvent?.maxSequence ?? 0);
            yield* deleteThreadScopedRows(threadId, hasSearchIndex);
          }
          // Legacy rows for threads the v2 projection never listed.
          const legacyThreadsOfProject = sql`
            SELECT thread_id FROM projection_threads WHERE project_id = ${projectId}
          `;
          yield* sql`DELETE FROM projection_thread_messages WHERE thread_id IN (${legacyThreadsOfProject})`;
          yield* sql`DELETE FROM projection_thread_sessions WHERE thread_id IN (${legacyThreadsOfProject})`;
          yield* sql`DELETE FROM projection_thread_pull_requests WHERE thread_id IN (${legacyThreadsOfProject})`;
          yield* sql`DELETE FROM provider_session_runtime WHERE thread_id IN (${legacyThreadsOfProject})`;
          yield* sql`DELETE FROM mcp_app_model_context WHERE thread_id IN (${legacyThreadsOfProject})`;
          yield* sql`DELETE FROM agent_feedback WHERE thread_id IN (${legacyThreadsOfProject})`;
          yield* sql`DELETE FROM orchestration_v2_legacy_imports WHERE thread_id IN (${legacyThreadsOfProject})`;
          // Webhook rows reference scheduled task ids, so they go before their tasks.
          yield* sql`
            DELETE FROM scheduled_task_webhook_deliveries
            WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE project_id = ${projectId})
          `;
          yield* sql`
            DELETE FROM scheduled_task_webhook_pending
            WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE project_id = ${projectId})
          `;
          yield* sql`
            DELETE FROM scheduled_task_webhook_replay_keys
            WHERE task_id IN (SELECT task_id FROM scheduled_tasks WHERE project_id = ${projectId})
          `;
          yield* sql`DELETE FROM task_folders WHERE project_id = ${projectId}`;
          yield* sql`DELETE FROM issue_tracker_bindings WHERE project_id = ${projectId}`;
          yield* sql`DELETE FROM scheduled_tasks WHERE project_id = ${projectId}`;
          yield* sql`DELETE FROM projection_threads WHERE project_id = ${projectId}`;
          yield* sql`DELETE FROM projection_projects WHERE project_id = ${projectId}`;
          yield* sql`
            DELETE FROM orchestration_events
            WHERE aggregate_kind = 'project' AND stream_id = ${projectId}
          `;
          if (maxDeleted > 0) yield* advancePrunedThrough(maxDeleted);
          return 1;
        }),
      );

    const purgeDeleted = Effect.fn("ProjectionMaintenance.purgeDeleted")(
      function* () {
        const hasSearchIndex =
          (yield* sql`
              SELECT 1 FROM sqlite_master
              WHERE type = 'table' AND name = 'orchestration_v2_message_search'
            `.pipe(NodeSqliteClient.readOnly)).length > 0;
        const deletedThreads = yield* sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NOT NULL
        `.pipe(NodeSqliteClient.readOnly);
        let deletedThreadCount = 0;
        for (const thread of deletedThreads) {
          deletedThreadCount += yield* purgeThread(thread.thread_id, hasSearchIndex);
        }

        const deletedProjects = yield* sql<{ readonly project_id: string }>`
          SELECT project_id FROM projection_projects WHERE deleted_at IS NOT NULL
        `.pipe(NodeSqliteClient.readOnly);
        let deletedProjectCount = 0;
        for (const project of deletedProjects) {
          deletedProjectCount += yield* purgeProject(project.project_id, hasSearchIndex);
        }

        if (deletedThreadCount > 0 || deletedProjectCount > 0) {
          // Passive checkpoint never waits on readers; the reclaim pass frees the pages.
          yield* sql`PRAGMA wal_checkpoint(PASSIVE)`.pipe(Effect.ignoreCause);
        }
        return { deletedThreadCount, deletedProjectCount };
      },
      Effect.mapError(
        (cause) => new ProjectionMaintenanceError({ operation: "purge deleted", cause }),
      ),
    );

    return ProjectionMaintenanceV2.of({ pruneEventStore, purgeDeleted });
  }),
);
