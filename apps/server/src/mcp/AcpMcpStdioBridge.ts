// Relay JSON-RPC verbatim; schema decoding would reject foreign payloads.
// oxlint-disable effecttsgo/global-json-in-effect
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";
import {
  MCP_TOOL_EXPOSURE_HEADER,
  type McpToolExposureMode,
  parseMcpToolExposureMode,
} from "@t3tools/provider-core/server/mcpSession";

/** ACP mandates stdio MCP support; HTTP/SSE support varies. */

const JsonRpcError = Schema.Struct({ code: Schema.Number, message: Schema.String });

export class AcpMcpBridgeError extends Schema.TaggedError<AcpMcpBridgeError>()(
  "AcpMcpBridgeError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    /** The JSON-RPC error the server answered with, when it answered. */
    rpcError: Schema.optional(JsonRpcError),
  },
) {}

const decodeRpcError = Schema.decodeUnknownOption(JsonRpcError);

const isAcpMcpBridgeError = Schema.is(AcpMcpBridgeError);

const bridgeError = (cause: unknown): AcpMcpBridgeError =>
  isAcpMcpBridgeError(cause)
    ? cause
    : new AcpMcpBridgeError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      });

const decodeJsonLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

interface JsonRpcEnvelope {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly error?: unknown;
  readonly result?: unknown;
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface AcpMcpConnectionTarget {
  readonly endpoint: string;
  readonly authorization: string;
}

export interface AcpMcpStdioBridgeOptions {
  readonly endpoint?: string;
  readonly authorization?: string;
  readonly toolExposure?: McpToolExposureMode | undefined;
  /** Re-resolves the server endpoint and credential when reconnecting after a server restart. */
  readonly resolveConnection?: (options: {
    readonly forceReissue: boolean;
  }) => Effect.Effect<AcpMcpConnectionTarget, AcpMcpBridgeError>;
  readonly input: NodeJS.ReadableStream;
  readonly output: { write(chunk: string): unknown };
  readonly fetchImplementation?: (url: string, init?: RequestInit) => Promise<Response>;
}

function asEnvelope(value: unknown): JsonRpcEnvelope | null {
  return typeof value === "object" && value !== null ? (value as JsonRpcEnvelope) : null;
}

function protocolVersionOf(entry: unknown): string | null {
  const result = asEnvelope(entry)?.result;
  const version =
    typeof result === "object" && result !== null
      ? (result as { readonly protocolVersion?: unknown }).protocolVersion
      : undefined;
  return typeof version === "string" && version.length > 0 ? version : null;
}

/** 2026-07-28 requests name their protocol in `_meta` instead of negotiating it with `initialize`. */
function protocolVersionClaimOf(envelope: JsonRpcEnvelope): string | null {
  const params = envelope.params;
  const meta =
    typeof params === "object" && params !== null
      ? (params as { readonly _meta?: unknown })._meta
      : undefined;
  const version =
    typeof meta === "object" && meta !== null
      ? (meta as Record<string, unknown>)["io.modelcontextprotocol/protocolVersion"]
      : undefined;
  return typeof version === "string" && version.length > 0 ? version : null;
}

const BASE64_HEADER_PREFIX = "=?base64?";
const BASE64_HEADER_SUFFIX = "?=";

// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports#custom-headers-from-tool-parameters
const routingHeaderValue = (value: string) =>
  /^[\x20-\x7e]*$/.test(value) &&
  value.trim() === value &&
  !(value.startsWith(BASE64_HEADER_PREFIX) && value.endsWith(BASE64_HEADER_SUFFIX))
    ? value
    : `${BASE64_HEADER_PREFIX}${Buffer.from(value, "utf8").toString("base64")}${BASE64_HEADER_SUFFIX}`;

/** The 2026-07-28 transport requires `Mcp-Method`, and `Mcp-Name` for named targets. */
function routingHeadersOf(envelope: JsonRpcEnvelope): Record<string, string> {
  const method = envelope.method;
  if (typeof method !== "string") return {};
  const params = envelope.params;
  const target =
    typeof params === "object" && params !== null
      ? (params as Record<string, unknown>)[method === "resources/read" ? "uri" : "name"]
      : undefined;
  const named = method === "tools/call" || method === "prompts/get" || method === "resources/read";
  return named && typeof target === "string"
    ? { "mcp-method": method, "mcp-name": routingHeaderValue(target) }
    : { "mcp-method": method };
}

function replyToServerRequest(envelope: JsonRpcEnvelope): unknown {
  return envelope.method === "ping"
    ? { jsonrpc: "2.0", id: envelope.id, result: {} }
    : { jsonrpc: "2.0", id: envelope.id, error: { code: -32601, message: "Method not found" } };
}

export interface McpToolSessionOptions {
  readonly endpoint: string;
  readonly authorization: string;
  readonly clientName: string;
  readonly fetchImplementation?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface McpToolSession {
  /** Resolves to the JSON-RPC `result` of `tools/call`, a `CallToolResult`. */
  readonly call: (
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<unknown, AcpMcpBridgeError>;
}

/**
 * One initialized MCP session over T3 Code's HTTP endpoint, terminated when
 * the scope closes. Used by the ACP terminal fallback and `t3 thread`.
 */
export const mcpToolSession = (
  options: McpToolSessionOptions,
): Effect.Effect<McpToolSession, AcpMcpBridgeError, Scope.Scope> => {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  let sessionId: string | null = null;
  let protocolVersion: string | null = null;
  let nextId = 0;

  const headers = () => ({
    accept: "application/json, text/event-stream",
    authorization: options.authorization,
    ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
    ...(protocolVersion === null ? {} : { "mcp-protocol-version": protocolVersion }),
  });

  const send = Effect.fn("AcpMcpStdioBridge.send")(function* (
    message: unknown,
  ): Effect.fn.Return<ReadonlyArray<unknown>, AcpMcpBridgeError> {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetchImplementation(options.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers() },
          body: JSON.stringify(message),
          signal,
        }),
      catch: bridgeError,
    });
    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    if (!response.ok) {
      yield* discardResponseBody(response);
      return yield* new AcpMcpBridgeError({
        message: `T3 Code MCP endpoint responded with HTTP ${response.status}.`,
      });
    }
    const payloads: Array<unknown> = [];
    yield* Stream.runForEach(responsePayloads(response, bridgeError), (payload) => {
      protocolVersion = protocolVersionOf(payload) ?? protocolVersion;
      const envelope = asEnvelope(payload);
      if (envelope?.id !== undefined && typeof envelope.method === "string") {
        return send(replyToServerRequest(envelope)).pipe(Effect.asVoid);
      }
      payloads.push(payload);
      return Effect.void;
    });
    return payloads;
  });

  const request = Effect.fn("AcpMcpStdioBridge.request")(function* (
    method: string,
    params: unknown,
  ): Effect.fn.Return<JsonRpcEnvelope, AcpMcpBridgeError> {
    const id = `t3-cli-${nextId++}`;
    const responses = yield* send({ jsonrpc: "2.0", id, method, params });
    const envelope = asEnvelope(responses.find((entry) => asEnvelope(entry)?.id === id));
    if (envelope === null || envelope.error !== undefined) {
      const rpcError = Option.getOrUndefined(decodeRpcError(envelope?.error));
      return yield* new AcpMcpBridgeError({
        message: `T3 Code MCP ${method} failed${envelope?.error === undefined ? "." : `: ${JSON.stringify(envelope.error)}`}`,
        ...(rpcError === undefined ? {} : { rpcError }),
      });
    }
    return envelope;
  });

  const terminate = Effect.suspend(() =>
    sessionId === null
      ? Effect.void
      : Effect.tryPromise({
          try: () =>
            fetchImplementation(options.endpoint, { method: "DELETE", headers: headers() }),
          catch: bridgeError,
        }).pipe(Effect.flatMap(discardResponseBody), Effect.ignore),
  );

  // Registered before the handshake so a session the server opened is ended
  // even when the handshake fails, and the handshake stays interruptible.
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() => terminate);
    yield* request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: options.clientName, version: "0.0.0" },
    });
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return {
      call: (tool, args) =>
        request("tools/call", { name: tool, arguments: args }).pipe(
          Effect.map((envelope) => envelope.result),
        ),
    } satisfies McpToolSession;
  });
};

/**
 * This is the terminal fallback for ACP agents that accept `mcpServers` in
 * `session/new` but fail to expose those tools to their model. Compliant ACP
 * agents continue to use the stdio bridge above.
 */
function callAcpMcpTool(options: {
  readonly endpoint: string;
  readonly authorization: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}): Effect.Effect<unknown, AcpMcpBridgeError> {
  return mcpToolSession({ ...options, clientName: "t3-code-acp-cli" }).pipe(
    Effect.flatMap((session) => session.call(options.tool, options.arguments)),
    Effect.scoped,
  );
}

export function runAcpMcpStdioBridge(options: AcpMcpStdioBridgeOptions): Effect.Effect<void> {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  return Effect.gen(function* () {
    let endpoint = options.endpoint ?? null;
    let authorization = options.authorization ?? null;
    let sessionId: string | null = null;
    let protocolVersion: string | null = null;
    let lastInitializeLine: string | null = null;
    let hasInitializedNotification = false;
    let recoveryEpoch = 0;
    const recoverySemaphore = yield* Semaphore.make(1);
    let sessionGeneration = 0;
    const running = new Set<Fiber.Fiber<void>>();
    // 2026-07-28 cancels a request by closing its HTTP stream; the server ignores `notifications/cancelled`.
    const sessionless = new Map<unknown, Fiber.Fiber<void>>();

    const writeMessage = (message: unknown): Effect.Effect<void> =>
      Effect.sync(() => {
        options.output.write(`${JSON.stringify(message)}\n`);
      });

    const handleServerPayload = Effect.fn("AcpMcpStdioBridge.handleServerPayload")(function* (
      payload: unknown,
      requestGeneration: number,
    ): Effect.fn.Return<void> {
      for (const entry of Array.isArray(payload) ? payload : [payload]) {
        if (requestGeneration === sessionGeneration) {
          protocolVersion = protocolVersionOf(entry) ?? protocolVersion;
        }
        yield* writeMessage(entry);
      }
    });

    const respondWithError = (
      requestId: unknown,
      message: string,
      code = -32603,
    ): Effect.Effect<void> =>
      writeMessage({
        jsonrpc: "2.0",
        id: requestId ?? null,
        error: { code, message },
      });

    const ensureConnection = Effect.fn("AcpMcpStdioBridge.ensureConnection")(function* (
      forceReissue: boolean,
    ): Effect.fn.Return<AcpMcpConnectionTarget, AcpMcpBridgeError> {
      if (options.resolveConnection !== undefined) {
        const resolved = yield* options.resolveConnection({ forceReissue });
        endpoint = resolved.endpoint;
        authorization = resolved.authorization;
        return resolved;
      }
      if (endpoint !== null && authorization !== null) {
        return { endpoint, authorization };
      }
      return yield* new AcpMcpBridgeError({
        message: "T3 Code MCP endpoint is not configured.",
      });
    });

    const postMessage = (
      target: AcpMcpConnectionTarget,
      body: string,
      currentSessionId: string | null,
      currentProtocolVersion: string | null,
      extraHeaders: Record<string, string> = {},
    ): Effect.Effect<Response, AcpMcpBridgeError> =>
      Effect.tryPromise({
        try: (signal) =>
          fetchImplementation(target.endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: target.authorization,
              ...(options.toolExposure === undefined
                ? {}
                : { [MCP_TOOL_EXPOSURE_HEADER]: options.toolExposure }),
              ...(currentSessionId === null ? {} : { "mcp-session-id": currentSessionId }),
              ...(currentProtocolVersion === null
                ? {}
                : { "mcp-protocol-version": currentProtocolVersion }),
              ...extraHeaders,
            },
            body,
            signal,
          }),
        catch: bridgeError,
      });

    const replayInitialize = Effect.fn("AcpMcpStdioBridge.replayInitialize")(function* (
      target: AcpMcpConnectionTarget,
      initLine: string,
    ): Effect.fn.Return<void, AcpMcpBridgeError> {
      const response = yield* postMessage(target, initLine, null, null);
      if (!response.ok) {
        yield* discardResponseBody(response);
        return yield* new AcpMcpBridgeError({
          message: `T3 Code MCP endpoint responded with HTTP ${response.status}.`,
        });
      }
      sessionId = response.headers.get("mcp-session-id");
      yield* Stream.runForEach(responsePayloads(response, bridgeError), (payload) => {
        protocolVersion = protocolVersionOf(payload) ?? protocolVersion;
        return Effect.void;
      });
      if (hasInitializedNotification) {
        const notifResponse = yield* postMessage(
          target,
          JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
          sessionId,
          protocolVersion,
        );
        const status = notifResponse.status;
        yield* discardResponseBody(notifResponse);
        if (!notifResponse.ok) {
          return yield* new AcpMcpBridgeError({
            message: `T3 Code MCP endpoint responded with HTTP ${status}.`,
          });
        }
      }
    });

    const recoverSession = Effect.fn("AcpMcpStdioBridge.recoverSession")(function* (
      failedEpoch: number,
      forceReissue: boolean,
    ): Effect.fn.Return<AcpMcpConnectionTarget, AcpMcpBridgeError> {
      return yield* recoverySemaphore.withPermit(
        Effect.gen(function* () {
          if (recoveryEpoch !== failedEpoch) {
            return yield* ensureConnection(false);
          }
          sessionId = null;
          protocolVersion = null;
          const target = yield* ensureConnection(forceReissue);
          if (lastInitializeLine !== null) {
            yield* replayInitialize(target, lastInitializeLine);
          }
          recoveryEpoch += 1;
          return target;
        }),
      );
    });

    const forward: (line: string, envelope: JsonRpcEnvelope) => Effect.Effect<void> = Effect.fn(
      "AcpMcpStdioBridge.forward",
    )(
      function* (line: string, envelope: JsonRpcEnvelope) {
        const requestHeaders = routingHeadersOf(envelope);
        if (envelope.method === "initialize") {
          sessionGeneration += 1;
          const requestGeneration = sessionGeneration;
          sessionId = null;
          protocolVersion = null;
          hasInitializedNotification = false;
          const initProtocolVersion = protocolVersionClaimOf(envelope);
          let target =
            endpoint !== null && authorization !== null
              ? { endpoint, authorization }
              : yield* ensureConnection(false);
          let attempt = yield* Effect.result(
            postMessage(target, line, null, initProtocolVersion, requestHeaders),
          );
          if (
            options.resolveConnection !== undefined &&
            ((Result.isFailure(attempt) && endpoint !== null) ||
              (Result.isSuccess(attempt) && attempt.success.status === 401))
          ) {
            const forceReissue = Result.isSuccess(attempt) && attempt.success.status === 401;
            if (Result.isSuccess(attempt)) {
              yield* discardResponseBody(attempt.success);
            }
            target = yield* ensureConnection(forceReissue);
            attempt = yield* Effect.result(
              postMessage(target, line, null, initProtocolVersion, requestHeaders),
            );
          }
          const response = Result.isSuccess(attempt) ? attempt.success : yield* attempt.failure;
          if (requestGeneration === sessionGeneration) {
            sessionId = response.headers.get("mcp-session-id") ?? sessionId;
          }
          if (!response.ok) {
            if (envelope.id !== undefined) {
              yield* respondWithError(
                envelope.id,
                `T3 Code MCP endpoint responded with HTTP ${response.status}.`,
              );
            }
            return yield* discardResponseBody(response);
          }
          lastInitializeLine = line;
          yield* Stream.runForEach(responsePayloads(response, bridgeError), (payload) =>
            handleServerPayload(payload, requestGeneration),
          );
          return;
        }

        if (envelope.method === "notifications/initialized") {
          hasInitializedNotification = true;
        }

        const requestGeneration = sessionGeneration;
        const requestProtocolVersion = protocolVersionClaimOf(envelope) ?? protocolVersion;
        const startEpoch = recoveryEpoch;
        let target =
          endpoint !== null && authorization !== null
            ? { endpoint, authorization }
            : yield* recoverSession(startEpoch, false);
        let attempt = yield* Effect.result(
          postMessage(target, line, sessionId, requestProtocolVersion, requestHeaders),
        );

        const canRecoverNetwork =
          Result.isFailure(attempt) &&
          lastInitializeLine !== null &&
          (options.resolveConnection !== undefined || sessionId !== null);
        const canRecoverStatus =
          Result.isSuccess(attempt) &&
          !attempt.success.ok &&
          lastInitializeLine !== null &&
          (attempt.success.status === 404 ||
            (attempt.success.status === 401 && options.resolveConnection !== undefined));

        if (canRecoverNetwork || canRecoverStatus) {
          const forceReissue = Result.isSuccess(attempt) && attempt.success.status === 401;
          if (Result.isSuccess(attempt)) {
            yield* discardResponseBody(attempt.success);
          }
          target = yield* recoverSession(startEpoch, forceReissue);
          attempt = yield* Effect.result(
            postMessage(
              target,
              line,
              sessionId,
              protocolVersionClaimOf(envelope) ?? protocolVersion,
              requestHeaders,
            ),
          );
        }

        const response = Result.isSuccess(attempt) ? attempt.success : yield* attempt.failure;
        if (requestGeneration === sessionGeneration) {
          sessionId = response.headers.get("mcp-session-id") ?? sessionId;
        }
        if (!response.ok) {
          if (envelope.id !== undefined) {
            yield* respondWithError(
              envelope.id,
              `T3 Code MCP endpoint responded with HTTP ${response.status}.`,
            );
          }
          return yield* discardResponseBody(response);
        }
        yield* Stream.runForEach(responsePayloads(response, bridgeError), (payload) =>
          handleServerPayload(payload, requestGeneration),
        );
      },
      (effect, _line, envelope) =>
        effect.pipe(
          Effect.catchCause((cause) => {
            if (envelope.id === undefined || Cause.hasInterruptsOnly(cause)) return Effect.void;
            const error = Cause.squash(cause);
            return respondWithError(
              envelope.id,
              `T3 Code MCP bridge request failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }),
        ),
    );

    // Order only session establishment; SSE responses must bypass it to avoid deadlock. Calls remain concurrent after initialization.
    let sessionBarrier: Effect.Effect<void> = Effect.void;
    let sessionBarrierPending = false;

    const launch = Effect.fn("AcpMcpStdioBridge.launch")(function* (
      task: Effect.Effect<void>,
      sessionlessId?: unknown,
    ): Effect.fn.Return<void> {
      const fiber = yield* Effect.forkChild(task);
      running.add(fiber);
      if (sessionlessId !== undefined) sessionless.set(sessionlessId, fiber);
      yield* Effect.forkChild(
        Fiber.await(fiber).pipe(
          Effect.andThen(
            Effect.sync(() => {
              running.delete(fiber);
              if (sessionless.get(sessionlessId) === fiber) sessionless.delete(sessionlessId);
            }),
          ),
        ),
      );
    });

    const dispatch = Effect.fn("AcpMcpStdioBridge.dispatch")(function* (
      line: string,
    ): Effect.fn.Return<void> {
      if (line.trim().length === 0) return;
      const parsed = decodeJsonLine(line);
      if (Option.isNone(parsed)) {
        return yield* respondWithError(null, "Parse error", -32700);
      }
      const envelope = asEnvelope(parsed.value);
      if (envelope === null) return;
      const isResponse = envelope.id !== undefined && ("result" in envelope || "error" in envelope);
      const isSessionHandshake =
        envelope.method === "initialize" || envelope.method === "notifications/initialized";
      if (isResponse) {
        return yield* launch(forward(line, envelope));
      }
      if (isSessionHandshake) {
        const prior = sessionBarrier;
        const fiber = yield* Effect.forkChild(prior.pipe(Effect.andThen(forward(line, envelope))));
        running.add(fiber);
        const barrier = Fiber.await(fiber).pipe(Effect.asVoid);
        sessionBarrier = barrier;
        sessionBarrierPending = true;
        yield* Effect.forkChild(
          Fiber.await(fiber).pipe(
            Effect.andThen(
              Effect.sync(() => {
                running.delete(fiber);
                if (sessionBarrier === barrier) sessionBarrierPending = false;
              }),
            ),
          ),
        );
        return;
      }
      if (envelope.method === "notifications/cancelled") {
        const params = envelope.params;
        const cancelled = sessionless.get(
          typeof params === "object" && params !== null
            ? (params as { readonly requestId?: unknown }).requestId
            : undefined,
        );
        if (cancelled !== undefined) return yield* Fiber.interrupt(cancelled);
      }
      const task = sessionBarrierPending
        ? sessionBarrier.pipe(Effect.andThen(forward(line, envelope)))
        : forward(line, envelope);
      return yield* launch(
        task,
        protocolVersionClaimOf(envelope) === null ? undefined : envelope.id,
      );
    });

    // node:readline also splits on U+2028/U+2029, which JSON.stringify leaves raw inside strings.
    yield* Stream.fromAsyncIterable(options.input, bridgeError).pipe(
      Stream.map((chunk) => (typeof chunk === "string" ? Buffer.from(chunk) : chunk)),
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(dispatch),
      Effect.ignoreCause,
    );
    yield* Fiber.awaitAll(running);
  });
}

async function readStdin(): Promise<string> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function runLocalAcpMcpStdioBridge(
  options: Pick<AcpMcpStdioBridgeOptions, "endpoint" | "authorization" | "resolveConnection">,
): Effect.Effect<void> {
  return runAcpMcpStdioBridge({
    ...options,
    input: process.stdin,
    output: process.stdout,
  });
}

/** Avoid heavy imports on the ACP first-message path. */
export async function runAcpMcpCliFastPath(
  command: "acp-mcp-bridge" | "acp-mcp-call",
  args: ReadonlyArray<string>,
): Promise<void> {
  const endpoint = process.env.T3_ACP_MCP_ENDPOINT;
  const authorization = process.env.T3_ACP_MCP_AUTHORIZATION;
  if (endpoint === undefined || authorization === undefined) {
    process.stderr.write(`${command} requires T3_ACP_MCP_ENDPOINT and T3_ACP_MCP_AUTHORIZATION.\n`);
    process.exitCode = 2;
    return;
  }
  if (command === "acp-mcp-bridge") {
    const toolExposure = parseMcpToolExposureMode(process.env.T3_ACP_MCP_TOOL_EXPOSURE);
    await Effect.runPromise(
      runAcpMcpStdioBridge({
        endpoint,
        authorization,
        ...(toolExposure === undefined ? {} : { toolExposure }),
        input: process.stdin,
        output: process.stdout,
      }),
    );
    return;
  }
  const [tool, argumentsArg] = args;
  if (tool === undefined || argumentsArg === undefined) {
    process.stderr.write(
      "acp-mcp-call requires <tool> and <arguments-json>, or - to read it from stdin.\n",
    );
    process.exitCode = 2;
    return;
  }
  // Windows PowerShell 5.1 strips the quotes from JSON passed as an argument; stdin keeps them.
  const argumentsJson = argumentsArg === "-" ? await readStdin() : argumentsArg;
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch {
    process.stderr.write("acp-mcp-call arguments must be valid JSON.\n");
    process.exitCode = 2;
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    process.stderr.write("acp-mcp-call arguments must be a JSON object.\n");
    process.exitCode = 2;
    return;
  }
  const outcome = await Effect.runPromise(
    Effect.result(
      callAcpMcpTool({
        endpoint,
        authorization,
        tool,
        arguments: parsed as Record<string, unknown>,
      }),
    ),
  );
  // Agents often pipe or truncate terminal output, so a failure is one line, never a stack.
  if (Result.isFailure(outcome)) {
    const { rpcError, message } = outcome.failure;
    // Effect's MCP server words an unknown or hidden tool exactly this way.
    const missing = rpcError?.code === -32602 && rpcError.message === `Tool '${tool}' not found`;
    process.stderr.write(
      missing
        ? `acp-mcp-call: Tool '${tool}' not found. This command reaches only T3 Code's own tools; tools of other MCP servers are not served here.\n`
        : `acp-mcp-call ${tool} failed: ${message.replaceAll(/\s*\n\s*/g, " ")}\n`,
    );
    process.exitCode = 1;
    return;
  }
  let result = outcome.success;
  // Terminal callers see both fields, unlike native MCP clients that choose one.
  if (
    typeof result === "object" &&
    result !== null &&
    "structuredContent" in result &&
    result.structuredContent !== undefined &&
    "content" in result &&
    Array.isArray(result.content)
  ) {
    const encoded = JSON.stringify(result.structuredContent);
    result = {
      ...result,
      content: result.content.filter(
        (part: unknown) =>
          !(
            typeof part === "object" &&
            part !== null &&
            "type" in part &&
            part.type === "text" &&
            "text" in part &&
            part.text === encoded
          ),
      ),
    };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
