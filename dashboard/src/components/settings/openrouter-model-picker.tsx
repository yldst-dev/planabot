import { CheckIcon, ChevronsUpDownIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react"
import { useMemo, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command"
import { Spinner } from "@/components/ui/spinner"
import { useOpenRouterModels, useRefreshOpenRouterModels, useSettings } from "@/hooks/use-dashboard"
import {
  DEFAULT_OPENROUTER_MODEL,
  describeModelReasoning,
  formatContextLength,
  resolveOpenRouterThinking,
} from "@/lib/openrouter"
import type { Field, OpenRouterModel } from "@/lib/types"
import { effectiveValue, useChanges } from "@/stores/changes"

const MAX_VISIBLE_MODELS = 100
const EMPTY_MODELS: OpenRouterModel[] = []

export function OpenRouterModelPicker({
  field,
  id,
  invalid,
}: {
  field: Field
  id: string
  invalid?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const settings = useSettings()
  const modelsQuery = useOpenRouterModels(true)
  const refresh = useRefreshOpenRouterModels()
  const changes = useChanges((state) => state.changes)
  const edit = useChanges((state) => state.edit)
  const value = effectiveValue(changes, field)?.trim() ?? ""
  const models = modelsQuery.data?.models ?? EMPTY_MODELS

  const selectedModel = useMemo(() => {
    const targetId = value || (field.key === "PLANABRAIN_OPENROUTER_MODEL" ? DEFAULT_OPENROUTER_MODEL : "")
    return targetId ? models.find((model) => model.id === targetId) : undefined
  }, [field.key, models, value])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return models
    const terms = needle.split(/\s+/).filter(Boolean)
    return models.filter((model) => {
      const haystack = `${model.id} ${model.name}`.toLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
  }, [models, query])

  const visible = filtered.slice(0, MAX_VISIBLE_MODELS)
  const trimmedQuery = query.trim()
  const exactMatch = trimmedQuery ? models.some((model) => model.id === trimmedQuery) : false

  const syncThinkingForModel = (model: OpenRouterModel | undefined) => {
    if (field.key !== "PLANABRAIN_OPENROUTER_MODEL" || !settings.data) return
    const thinkingField = settings.data.fields.find((item) => item.key === "PLANABRAIN_CHAT_THINKING_MODE")
    if (!thinkingField) return
    const currentThinking = effectiveValue(changes, thinkingField)?.trim() ?? ""
    if (!currentThinking || currentThinking === "default") return
    const profile = resolveOpenRouterThinking(model)
    if (!profile.options.includes(currentThinking)) {
      edit(thinkingField, "default")
      toast.info("사고 수준을 모델 기본값으로 맞췄습니다.")
    }
  }

  const pickModel = (nextId: string, model?: OpenRouterModel) => {
    edit(field, nextId)
    syncThinkingForModel(model ?? models.find((item) => item.id === nextId))
    setOpen(false)
    setQuery("")
  }

  const clearModel = () => {
    edit(field, "")
    if (field.key === "PLANABRAIN_OPENROUTER_MODEL") {
      syncThinkingForModel(models.find((item) => item.id === DEFAULT_OPENROUTER_MODEL))
    }
    setOpen(false)
    setQuery("")
  }

  const handleRefresh = () => {
    refresh.mutate(undefined, {
      onError: (error) => toast.error("모델 목록 갱신 불가.", { description: error.message }),
    })
  }

  const triggerText = value
    ? selectedModel?.name || value
    : field.placeholder
      ? `기본값 ${field.placeholder}`
      : "지정 안 함 (주 모델과 같음)"

  const reasoningLabel = selectedModel ? describeModelReasoning(selectedModel) : null
  const contextLabel = selectedModel ? formatContextLength(selectedModel.context_length) : null

  return (
    <div className="flex flex-col gap-1.5">
      <Button
        id={id}
        type="button"
        variant="outline"
        className="w-full justify-between"
        aria-invalid={invalid || undefined}
        onClick={() => setOpen(true)}
      >
        <span className="min-w-0 flex-1 truncate text-left">{triggerText}</span>
        {modelsQuery.isPending ? <Spinner /> : <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />}
      </Button>

      {selectedModel ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span className="truncate">{selectedModel.id}</span>
          {contextLabel ? <span>문맥 {contextLabel}</span> : null}
          {reasoningLabel ? <span>{reasoningLabel}</span> : null}
        </div>
      ) : modelsQuery.isError ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>OpenRouter 모델 목록을 불러오지 못했습니다.</span>
          <Button type="button" variant="link" size="sm" onClick={() => void modelsQuery.refetch()}>
            다시 시도
          </Button>
        </div>
      ) : null}

      <CommandDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setQuery("")
        }}
        title="OpenRouter 모델 선택"
        description="모델 이름이나 ID로 검색해 고릅니다"
      >
        <Command shouldFilter={false}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder="모델 이름 또는 ID 검색 (예: claude, gpt, gemini)"
          />
          <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
            <span>
              {modelsQuery.isPending
                ? "모델 목록을 불러오는 중입니다."
                : modelsQuery.isError
                  ? "목록 조회 실패"
                  : filtered.length > visible.length
                    ? `검색 결과 ${visible.length}/${filtered.length}개 표시`
                    : `모델 ${filtered.length}개`}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={refresh.isPending || modelsQuery.isFetching}
              onClick={handleRefresh}
            >
              {refresh.isPending || modelsQuery.isFetching ? <Spinner /> : <RefreshCwIcon />}
              새로고침
            </Button>
          </div>

          <CommandList className="max-h-96">
            {modelsQuery.isPending ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <Spinner />
                <span>OpenRouter 모델 목록을 불러오는 중입니다.</span>
              </div>
            ) : (
              <>
                {visible.length === 0 && !trimmedQuery ? (
                  <CommandEmpty>불러온 모델이 없습니다.</CommandEmpty>
                ) : null}

                {value ? (
                  <>
                    <CommandGroup heading="선택 해제">
                      <CommandItem value="__clear__" onSelect={clearModel}>
                        <RotateCcwIcon />
                        <span>
                          {field.placeholder ? `기본값 사용 (${field.placeholder})` : "지정 안 함 (주 모델과 같음)"}
                        </span>
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator />
                  </>
                ) : null}

                {trimmedQuery && !exactMatch ? (
                  <>
                    <CommandGroup heading="직접 입력">
                      <CommandItem value={`custom-${trimmedQuery}`} onSelect={() => pickModel(trimmedQuery)}>
                        <span className="min-w-0 flex-1 truncate">{trimmedQuery} 직접 사용</span>
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator />
                  </>
                ) : null}

                {visible.length > 0 ? (
                  <CommandGroup heading="OpenRouter 모델">
                    {visible.map((model) => {
                      const active = value === model.id
                      const ctx = formatContextLength(model.context_length)
                      const reasoning = describeModelReasoning(model)
                      return (
                        <CommandItem
                          key={model.id}
                          value={model.id}
                          data-checked={active ? "true" : undefined}
                          onSelect={() => pickModel(model.id, model)}
                        >
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate font-medium">{model.name}</span>
                            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                              <span className="truncate">{model.id}</span>
                              {ctx ? <span>{ctx}</span> : null}
                              {reasoning ? <span>{reasoning}</span> : null}
                            </div>
                          </div>
                          {active ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                ) : null}
              </>
            )}
          </CommandList>
        </Command>
      </CommandDialog>
    </div>
  )
}
