import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

// This build keeps identity local: it never reads provider logins (~/.codex,
// ~/.claude), the T3 Connect account, or a persisted device id. Callers get a
// static identity and no owners, so nothing identifying can leave the machine.

/**
 * Who an install belongs to, from strongest to weakest. `connect` is the T3
 * Connect account. `openai` and `claude` are provider accounts. `device` is a
 * client device that connected.
 */
export const TelemetryOwnerSource = Schema.Literals(["connect", "openai", "claude", "device"]);
export type TelemetryOwnerSource = typeof TelemetryOwnerSource.Type;

export interface TelemetryOwner {
  readonly source: TelemetryOwnerSource;
  /** `hashTelemetryId` of the source's raw id. */
  readonly ownerId: string;
}

export const TelemetryIdentitySource = Schema.Literals(["codex", "claude", "anonymous"]);
export type TelemetryIdentitySource = typeof TelemetryIdentitySource.Type;

// `sub` names the login method (`google-oauth2|…`), so one person can have several.
// `user_id` (`user-…`) is the OpenAI account and is the same for every login.
const IdTokenClaims = Schema.Struct({
  "https://api.openai.com/auth": Schema.Struct({ user_id: Schema.NonEmptyString }),
});
const decodeIdTokenClaims = Schema.decodeUnknownOption(Schema.fromJsonString(IdTokenClaims));

/**
 * The OpenAI account id in a ChatGPT id_token, read without verifying it.
 * The Codex sign-in flow uses it, so the parser stays even though telemetry
 * no longer reads provider files.
 */
export const openAiUserId = (idToken: string) => {
  const payload = Base64Url.decodeString(idToken.split(".")[1] ?? "");
  return Result.isSuccess(payload)
    ? Option.map(
        decodeIdTokenClaims(payload.success),
        (claims) => claims["https://api.openai.com/auth"].user_id,
      )
    : Option.none<string>();
};

const localIdentity = { distinctId: "local", installId: "local" } as const;

/** Kept for callers that pass a home directory; the value is static and never read from it. */
export const getTelemetryIdentityForHome = (_homeDirectory: string) =>
  Effect.succeed(localIdentity);

export const getTelemetryIdentity = Effect.succeed(localIdentity);

/** Kept for callers that pass a home directory; this build never reads provider logins. */
export const getServerOwnersForHome = (_homeDirectory: string) =>
  Effect.succeed([] as ReadonlyArray<TelemetryOwner>);

export const getServerOwners = Effect.succeed([] as ReadonlyArray<TelemetryOwner>);
