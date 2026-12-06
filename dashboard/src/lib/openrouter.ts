import type { Changes, Field, OpenRouterModel } from "@/lib/types"
import { effectiveValue } from "@/stores/changes"

export const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-sonnet-4.6"

export const STANDARD_THINKING_OPTIONS = ["default", "off", "minimal", "low", "medium", "high"]
export const ALL_THINKING_OPTIONS = ["default", "off", "minimal", "low", "medium", "high", "xhigh", "max"]

export function resolveEffectiveProvider(fields: Field[], changes: Changes): "codex" | "anthropic" | "openrouter" {
  const providerField = fields.find((field) => field.key === "PLANABRAIN_AI_PROVIDER")
  const raw = providerField ? effectiveValue(changes, providerField)?.trim().toLowerCase() : ""
  if (raw === "anthropic" || raw === "claude") return "anthropic"
  if (raw === "openrouter" || raw === "open-router" || raw === "open_router") return "openrouter"
  return "codex"
}

export function resolveEffectiveOpenRouterModel(fields: Field[], changes: Changes): string {
  const modelField = fields.find((field) => field.key === "PLANABRAIN_OPENROUTER_MODEL")
  const value = modelField ? effectiveValue(changes, modelField)?.trim() : ""
  return value || DEFAULT_OPENROUTER_MODEL
}

export interface OpenRouterThinkingProfile {
  options: string[]
  disabled: boolean
  defaultEffort: string | null
  note: string | null
}

export function resolveOpenRouterThinking(model: OpenRouterModel | undefined): OpenRouterThinkingProfile {
  if (!model) {
    return {
      options: ALL_THINKING_OPTIONS,
      disabled: false,
      defaultEffort: null,
      note: null,
    }
  }
  const { reasoning } = model
  if (!reasoning.supported) {
    return {
      options: ["default"],
      disabled: true,
      defaultEffort: null,
      note: "선택한 모델은 사고 수준(effort)을 지원하지 않습니다.",
    }
  }
  if (reasoning.supported_efforts.length > 0) {
    const defaultNote = reasoning.default_effort
      ? ` 기본값은 ${reasoning.default_effort}입니다.`
      : reasoning.default_enabled === false
        ? " 기본 상태는 끔입니다."
        : ""
    return {
      options: ["default", ...reasoning.supported_efforts],
      disabled: false,
      defaultEffort: reasoning.default_effort,
      note: `모델 지원 effort ${reasoning.supported_efforts.length}단계를 불러왔습니다.${defaultNote}`,
    }
  }
  if (reasoning.mandatory) {
    return {
      options: ["default"],
      disabled: true,
      defaultEffort: null,
      note: "추론이 필수인 모델이며 별도 effort 단계를 지원하지 않습니다.",
    }
  }
  return {
    options: ["default", "off"],
    disabled: false,
    defaultEffort: null,
    note: "추론 켜기와 끄기만 지원하는 모델입니다.",
  }
}

export function formatContextLength(length: number | null): string | null {
  if (!length || length <= 0) return null
  if (length >= 1_000_000) {
    const millions = Math.round(length / 100_000) / 10
    return `${millions}M`
  }
  if (length >= 1_000) {
    return `${Math.round(length / 1_000)}K`
  }
  return `${length}`
}

export function describeModelReasoning(model: OpenRouterModel): string | null {
  if (!model.reasoning.supported) return null
  if (model.reasoning.supported_efforts.length > 0) {
    return `effort ${model.reasoning.supported_efforts.length}단계`
  }
  return model.reasoning.mandatory ? "추론 필수" : "추론 지원"
}
