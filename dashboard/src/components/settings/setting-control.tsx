import { EyeIcon, EyeOffIcon, FileTextIcon, KeyRoundIcon, PencilLineIcon } from "lucide-react"
import { useState } from "react"

import { OpenRouterModelPicker } from "@/components/settings/openrouter-model-picker"
import { PromptEditor } from "@/components/settings/prompt-editor"
import { Button } from "@/components/ui/button"
import { FieldError } from "@/components/ui/field"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useOpenRouterModels, useSettings } from "@/hooks/use-dashboard"
import { truthy } from "@/lib/format"
import {
  resolveEffectiveOpenRouterModel,
  resolveEffectiveProvider,
  resolveOpenRouterThinking,
  STANDARD_THINKING_OPTIONS,
} from "@/lib/openrouter"
import type { Field } from "@/lib/types"
import { effectiveValue, isDirty, useChanges } from "@/stores/changes"

const UNSET = "__unset__"

const CHAT_ID = /^-?\d+$/

export function SettingControl({ field, id, invalid }: { field: Field; id: string; invalid?: boolean }) {
  const changes = useChanges((state) => state.changes)
  const edit = useChanges((state) => state.edit)
  const value = effectiveValue(changes, field)
  const dirty = isDirty(changes, field.key)

  if (field.key === "PLANABRAIN_OPENROUTER_MODEL" || field.key === "PLANABRAIN_OPENROUTER_AUX_MODEL") {
    return <OpenRouterModelPicker field={field} id={id} invalid={invalid} />
  }

  if (field.key === "PLANABRAIN_CHAT_THINKING_MODE") {
    return <ThinkingModeControl field={field} id={id} invalid={invalid} />
  }

  switch (field.kind) {
    case "bool": {
      const blank = !value?.trim()
      const on = truthy(blank ? field.placeholder : value)
      const unset = blank && !dirty
      const status = on ? "켬" : "끔"
      return (
        <div className="flex h-9 items-center gap-3">
          <Switch id={id} checked={on} onCheckedChange={(checked) => edit(field, checked ? "1" : "0")} />
          <span className="text-sm text-muted-foreground">{unset ? `기본값 ${status}` : status}</span>
        </div>
      )
    }
    case "select": {
      const options = value && !field.options.includes(value) ? [value, ...field.options] : field.options
      return (
        <Select value={value || UNSET} onValueChange={(next) => edit(field, next === UNSET ? "" : next)}>
          <SelectTrigger id={id} className="w-full" aria-invalid={invalid || undefined}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={UNSET}>
              <span className="text-muted-foreground">지정 안 함</span>
            </SelectItem>
            {options.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )
    }
    case "textarea":
      return <TextareaControl field={field} id={id} value={value} />
    case "secret":
      return <SecretControl field={field} id={id} invalid={invalid} />
    default: {
      const chatId = field.key.endsWith("_CHAT_ID")
      const text = (value ?? "").trim()
      const wrong = chatId && text !== "" && !CHAT_ID.test(text)
      return (
        <>
          <Input
            id={id}
            value={value ?? ""}
            placeholder={field.placeholder}
            inputMode={field.kind === "number" && !chatId ? "decimal" : undefined}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={invalid || wrong || undefined}
            onChange={(event) => edit(field, event.target.value)}
          />
          {wrong ? <FieldError>숫자 ID만 넣을 수 있습니다. 그룹과 채널은 -100으로 시작합니다.</FieldError> : null}
        </>
      )
    }
  }
}

function ThinkingModeControl({ field, id, invalid }: { field: Field; id: string; invalid?: boolean }) {
  const settings = useSettings()
  const changes = useChanges((state) => state.changes)
  const edit = useChanges((state) => state.edit)
  const fields = settings.data?.fields ?? []
  const provider = resolveEffectiveProvider(fields, changes)
  const openrouter = provider === "openrouter"
  const modelsQuery = useOpenRouterModels(openrouter)
  const value = effectiveValue(changes, field)?.trim() ?? ""

  const selectedModelId = openrouter ? resolveEffectiveOpenRouterModel(fields, changes) : ""
  const selectedModel = openrouter
    ? modelsQuery.data?.models.find((model) => model.id === selectedModelId)
    : undefined
  const profile = openrouter ? resolveOpenRouterThinking(selectedModel) : null

  const baseOptions = openrouter ? (profile?.options ?? field.options) : STANDARD_THINKING_OPTIONS
  const unsupportedCurrent = Boolean(openrouter && value && !baseOptions.includes(value))
  const options = value && !baseOptions.includes(value) ? [value, ...baseOptions] : baseOptions
  const disabled = Boolean(openrouter && profile?.disabled && (!value || value === "default"))

  const optionLabel = (option: string) => {
    if (option === "default" && profile?.defaultEffort) {
      return `default (모델 기본: ${profile.defaultEffort})`
    }
    if (unsupportedCurrent && option === value) {
      return `${option} (선택한 모델 미지원)`
    }
    return option
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Select
        value={value || UNSET}
        disabled={disabled}
        onValueChange={(next) => edit(field, next === UNSET ? "" : next)}
      >
        <SelectTrigger id={id} className="w-full" aria-invalid={invalid || undefined}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={UNSET}>
            <span className="text-muted-foreground">
              {profile?.defaultEffort ? `지정 안 함 (모델 기본: ${profile.defaultEffort})` : "지정 안 함"}
            </span>
          </SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {optionLabel(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {openrouter ? (
        modelsQuery.isPending ? (
          <p className="text-xs text-muted-foreground">선택한 OpenRouter 모델의 effort 정보를 불러오는 중입니다.</p>
        ) : modelsQuery.isError ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>모델 effort 정보를 불러오지 못해 전체 목록을 표시합니다.</span>
            <Button type="button" variant="link" size="sm" onClick={() => void modelsQuery.refetch()}>
              다시 시도
            </Button>
          </div>
        ) : profile?.note ? (
          <p className="text-xs text-muted-foreground">{profile.note}</p>
        ) : (
          <p className="text-xs text-muted-foreground">목록에 없는 모델이라 전체 effort 단계를 표시합니다.</p>
        )
      ) : null}
    </div>
  )
}

function SecretControl({ field, id, invalid }: { field: Field; id: string; invalid?: boolean }) {
  const changes = useChanges((state) => state.changes)
  const edit = useChanges((state) => state.edit)
  const [visible, setVisible] = useState(false)
  const change = changes[field.key]
  const typed = typeof change === "string" ? change : ""
  const hint = change === null ? field.env_hint : field.hint

  return (
    <InputGroup>
      <InputGroupAddon>
        <KeyRoundIcon />
      </InputGroupAddon>
      <InputGroupInput
        id={id}
        type={visible ? "text" : "password"}
        value={typed}
        autoComplete="new-password"
        spellCheck={false}
        aria-invalid={invalid || undefined}
        placeholder={hint ? `${hint}  새 값 입력` : "설정 안 됨"}
        onChange={(event) => edit(field, event.target.value === "" ? undefined : event.target.value)}
      />
      {typed ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={visible ? "입력값 숨기기" : "입력값 보기"}
            onClick={() => setVisible((current) => !current)}
          >
            {visible ? <EyeOffIcon /> : <EyeIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  )
}

function TextareaControl({ field, id, value }: { field: Field; id: string; value: string | null }) {
  const [open, setOpen] = useState(false)
  const preview = value ? value.replace(/\s+/g, " ").slice(0, 48) : "기본 프롬프트 사용"

  return (
    <>
      <Button id={id} variant="outline" className="w-full justify-start font-normal" onClick={() => setOpen(true)}>
        <FileTextIcon className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-left">{preview}</span>
        <PencilLineIcon className="text-muted-foreground" />
      </Button>
      <PromptEditor field={field} open={open} onOpenChange={setOpen} initial={value ?? ""} />
    </>
  )
}
