import {
  type ModelCapabilities,
  type ProviderOptionChoice,
  type ProviderOptionDescriptor,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Predicate from "effect/Predicate";

// xhigh/max require per-model thinkingLevelMap opt-in; global advertising makes set_thinking_level fail.
const PI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

export function isPiThinkingLevel(value: string): value is PiThinkingLevel {
  return PI_THINKING_LEVELS.some((level) => level === value);
}

const PI_THINKING_LEVEL_LABELS: Record<PiThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

export const EMPTY_PI_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

export const PI_STANDARD_SERVICE_TIER = "default";

// Anthropic fast mode uses speed rather than service_tier.
export const PI_ANTHROPIC_FAST_MODE_MODELS = [
  "claude-fable-5-2",
  "claude-mythos-5-2",
  "claude-opus-5-5",
] as const;

// The built-in Pi catalog omits tiers. These models advertise priority in the Codex catalog.
export const PI_CODEX_FAST = {
  provider: "openai-codex",
  api: "openai-codex-responses",
  baseUrls: ["https://chatgpt.com/backend-api", "https://chatgpt.com/backend-api/"],
  modelIds: [
    "gpt-5.6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-6-astra",
    "gpt-6-luna",
    "gpt-6-sol",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6.2-astra",
    "gpt-6.2-sol",
  ],
  tier: { id: "priority", name: "Fast" },
} as const;

export function piModelCapabilities(
  model: unknown,
  defaultThinkingLevel: unknown,
): ModelCapabilities {
  const optionDescriptors = [
    thinkingDescriptor(model, defaultThinkingLevel),
    serviceTierDescriptor(model),
  ].filter(Predicate.isNotUndefined);
  return optionDescriptors.length === 0
    ? EMPTY_PI_MODEL_CAPABILITIES
    : createModelCapabilities({ optionDescriptors });
}

function thinkingDescriptor(
  model: unknown,
  defaultThinkingLevel: unknown,
): ProviderOptionDescriptor | undefined {
  const levels = supportedPiThinkingLevelsFromModel(model);
  if (levels.length === 0) return undefined;
  const defaultLevel = clampPiThinkingLevel(defaultThinkingLevel, levels);
  return {
    id: "thinking",
    label: "Thinking",
    type: "select",
    options: levels.map((level): ProviderOptionChoice => ({
      id: level,
      label: PI_THINKING_LEVEL_LABELS[level],
      ...(level === defaultLevel ? { isDefault: true } : {}),
    })),
  };
}

function serviceTierDescriptor(model: unknown): ProviderOptionDescriptor | undefined {
  const advertised = recordField(model, "serviceTiers");
  let tiers: ReadonlyArray<unknown>;
  if (Array.isArray(advertised)) {
    tiers = advertised;
  } else if (
    advertised == null &&
    recordField(model, "api") === "anthropic-messages" &&
    PI_ANTHROPIC_FAST_MODE_MODELS.some((id) => id === recordField(model, "id"))
  ) {
    tiers = [{ id: "fast", name: "Fast" }];
  } else {
    if (
      recordField(model, "provider") !== PI_CODEX_FAST.provider ||
      recordField(model, "api") !== PI_CODEX_FAST.api ||
      !PI_CODEX_FAST.baseUrls.some((url) => url === recordField(model, "baseUrl")) ||
      !PI_CODEX_FAST.modelIds.some((id) => id === recordField(model, "id"))
    ) {
      return undefined;
    }
    tiers = [PI_CODEX_FAST.tier];
  }
  const seen = new Set<string>([PI_STANDARD_SERVICE_TIER]);
  const options: Array<ProviderOptionChoice> = [];
  for (const tier of tiers) {
    const id = recordField(tier, "id");
    if (typeof id !== "string" || id.trim() === "" || seen.has(id)) continue;
    seen.add(id);
    const name = recordField(tier, "name");
    const description = recordField(tier, "description");
    options.push({
      id,
      label: typeof name === "string" && name.trim() !== "" ? name : id,
      ...(typeof description === "string" && description.trim() !== "" ? { description } : {}),
    });
  }
  if (options.length === 0) return undefined;
  return {
    id: "serviceTier",
    label: "Service Tier",
    type: "select",
    options: [{ id: PI_STANDARD_SERVICE_TIER, label: "Standard", isDefault: true }, ...options],
    currentValue: PI_STANDARD_SERVICE_TIER,
  };
}

function clampPiThinkingLevel(
  input: unknown,
  availableLevels: ReadonlyArray<PiThinkingLevel>,
): PiThinkingLevel | undefined {
  if (typeof input !== "string") return undefined;
  const requestedIndex = PI_THINKING_LEVELS.findIndex((level) => level === input);
  if (requestedIndex === -1) return undefined;
  const exact = availableLevels.find((level) => level === input);
  if (exact !== undefined) return exact;
  for (let index = requestedIndex + 1; index < PI_THINKING_LEVELS.length; index += 1) {
    const higher = availableLevels.find((level) => level === PI_THINKING_LEVELS[index]);
    if (higher !== undefined) return higher;
  }
  for (let index = requestedIndex - 1; index >= 0; index -= 1) {
    const lower = availableLevels.find((level) => level === PI_THINKING_LEVELS[index]);
    if (lower !== undefined) return lower;
  }
  return availableLevels[0];
}

function supportedPiThinkingLevelsFromModel(model: unknown): ReadonlyArray<PiThinkingLevel> {
  if (recordField(model, "reasoning") !== true) return [];
  const thinkingLevelMap = thinkingLevelMapFromModel(model);
  return PI_THINKING_LEVELS.filter((level) => {
    const mapped = thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

function thinkingLevelMapFromModel(model: unknown): Record<string, unknown> | undefined {
  const value = recordField(model, "thinkingLevelMap");
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function recordField(input: unknown, key: string): unknown {
  return Predicate.isObject(input) ? input[key] : undefined;
}
