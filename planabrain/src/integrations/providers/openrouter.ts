import { WEB_FETCH_TOOL, type ChatInvocationResult, type ChatMessage, type ToolCall, type ToolMode, type WebCitation } from "../contracts.js";
import { mergeWebCitations } from "../evidence.js";
import { fetchWithTimeout, ProviderApiError } from "../providerError.js";
import { readUsage, recordProviderResponse } from "../responseMetadata.js";
import { consumeCall } from "../../runtime/execution.js";
import { withRateLimitRetry } from "../retry.js";
import { buildProviderApiError, hasErrorPayload, readJsonOrText } from "../transport/httpError.js";
import { asRecord, stringifyWellFormed } from "../value.js";
import { type Settings } from "../../config/settings.js";

export type OpenRouterReasoning = { enabled: false } | { effort: "minimal" | "low" | "medium" | "high" | "xhigh" | "max" };

export const OPENROUTER_WEB_SEARCH_TOOL = {
  type: "openrouter:web_search",
  parameters: {
    engine: "auto",
    max_results: 5,
    max_total_results: 15,
  },
} as const;

export async function invokeOpenRouterChat(
  settings: Settings,
  messages: ChatMessage[],
  toolMode?: ToolMode,
  webSearch = false,
): Promise<ChatInvocationResult> {
  if (!settings.openrouterApiKey || !settings.openrouterBaseUrl) {
    throw new Error("OPENROUTER_API_KEY and PLANABRAIN_OPENROUTER_BASE_URL are required when using openrouter");
  }
  return withRateLimitRetry(async () => {
    let allowReasoning = true;
    let allowWebSearch = webSearch;
    for (;;) {
      const payload = buildOpenRouterPayload(settings, messages, toolMode, allowWebSearch, allowReasoning);
      try {
        const { response, body } = await postCompletions(settings, payload);
        return readOpenRouterResponse(body, response, toolMode === "auto");
      } catch (error) {
        if (allowReasoning && rejectsReasoning(error, payload)) {
          console.error(`[planabrain] OpenRouter가 reasoning 설정을 거절해 기본값으로 다시 보냅니다: ${error.apiMessage}`);
          allowReasoning = false;
          continue;
        }
        if (allowWebSearch && rejectsWebSearch(error, payload)) {
          console.error(`[planabrain] OpenRouter가 웹 검색 도구를 거절해 검색 없이 다시 보냅니다: ${error.apiMessage}`);
          allowWebSearch = false;
          continue;
        }
        throw error;
      }
    }
  });
}

async function postCompletions(
  settings: Settings,
  payload: Record<string, unknown>,
): Promise<{ response: Response; body: unknown }> {
  consumeCall();
  const response = await fetchWithTimeout(`${settings.openrouterBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${settings.openrouterApiKey}`,
      "content-type": "application/json",
      "x-title": "planabot",
    },
    body: stringifyWellFormed(payload),
  });
  const body = await readJsonOrText(response);
  if (!response.ok || hasErrorPayload(body)) {
    throw buildProviderApiError("openrouter", body, response);
  }
  return { response, body };
}

function rejectsReasoning(error: unknown, payload: Record<string, unknown>): error is ProviderApiError {
  return error instanceof ProviderApiError && error.status === 400 && /reasoning|effort/iu.test(error.apiMessage) && "reasoning" in payload;
}

function rejectsWebSearch(error: unknown, payload: Record<string, unknown>): error is ProviderApiError {
  return (
    error instanceof ProviderApiError &&
    (error.status === 400 || error.status === 404) &&
    /web[_ ]?search|openrouter:web_search|tool/iu.test(error.apiMessage) &&
    Array.isArray(payload.tools) &&
    payload.tools.some((tool) => asRecord(tool)?.type === OPENROUTER_WEB_SEARCH_TOOL.type)
  );
}

export function resolveOpenRouterReasoning(mode: Settings["chatThinkingMode"]): OpenRouterReasoning | undefined {
  if (mode === "default") return undefined;
  if (mode === "off") return { enabled: false };
  return { effort: mode };
}

export function buildOpenRouterPayload(
  settings: Settings,
  messages: ChatMessage[],
  toolMode?: ToolMode,
  webSearch = false,
  includeReasoning = true,
): Record<string, unknown> {
  const reasoning = includeReasoning ? resolveOpenRouterReasoning(settings.chatThinkingMode) : undefined;
  const includeSearch = webSearch && toolMode !== "none";
  const tools: unknown[] = [
    ...(toolMode
      ? [{
        type: "function",
        function: {
          name: WEB_FETCH_TOOL.name,
          description: WEB_FETCH_TOOL.description,
          parameters: WEB_FETCH_TOOL.parameters,
        },
      }]
      : []),
    ...(includeSearch ? [OPENROUTER_WEB_SEARCH_TOOL] : []),
  ];
  return {
    model: settings.chatModel,
    messages: messages.flatMap(toOpenRouterMessages),
    ...(tools.length > 0 ? { tools } : {}),
    ...(toolMode ? { tool_choice: toolMode } : {}),
    ...(reasoning ? { reasoning } : {}),
  };
}

function toOpenRouterMessages(message: ChatMessage): Array<Record<string, unknown>> {
  if (message.toolCallId) {
    return [{ role: "tool", tool_call_id: message.toolCallId, content: message.content }];
  }
  if (message.role === "system" || message.role === "developer") {
    return message.content.trim() ? [{ role: "system", content: message.content }] : [];
  }
  if (message.role === "assistant") {
    const calls = (message.toolCalls ?? []).map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }));
    if (calls.length > 0) {
      return [{ role: "assistant", content: message.content.trim() ? message.content : null, tool_calls: calls }];
    }
    return message.content.trim() ? [{ role: "assistant", content: message.content }] : [];
  }
  if (message.images?.length) {
    return [{
      role: "user",
      content: [
        ...(message.content.trim() ? [{ type: "text", text: message.content }] : []),
        ...message.images.map((image) => ({
          type: "image_url",
          image_url: { url: `data:${image.mimeType};base64,${image.data}` },
        })),
      ],
    }];
  }
  return message.content.trim() ? [{ role: "user", content: message.content }] : [];
}

export function readOpenRouterResponse(
  body: unknown,
  response: Response,
  acceptToolCalls = false,
): ChatInvocationResult {
  if (hasErrorPayload(body)) {
    throw buildProviderApiError("openrouter", body, response);
  }
  const root = asRecord(body);
  readUsage(root);
  recordProviderResponse(root, "openrouter");
  const choices = Array.isArray(root?.choices) ? root.choices : [];
  const choice = asRecord(choices[0]);
  const finishReason = typeof choice?.finish_reason === "string" ? choice.finish_reason : undefined;
  if (finishReason === "error") {
    throw new ProviderApiError({
      kind: "provider_unavailable",
      provider: "openrouter",
      status: 502,
      apiMessage: "openrouter upstream error",
      retryable: true,
      message: "openrouter API error: upstream error",
    });
  }
  const message = asRecord(choice?.message);
  const content = extractContent(message?.content);
  const citations = readSearchCitations(message?.annotations);
  const found = citations.length > 0 ? { citations, searchUsed: true } : {};
  if (citations.length > 0) {
    console.error(`[planabrain] OpenRouter 서버 검색 출처=${citations.length}`);
  }
  const toolCalls: ToolCall[] = acceptToolCalls ? readToolCalls(message?.tool_calls) : [];
  if (toolCalls.length > 0) {
    return { content, finishReason, toolCalls, ...found };
  }
  if (!content) {
    const refusal = typeof message?.refusal === "string" && message.refusal.trim().length > 0;
    throw finishReason === "content_filter" || refusal
      ? emptyResponse("openrouter refusal: content blocked", false)
      : emptyResponse("openrouter 응답에 본문이 없습니다.", true);
  }
  return { content, finishReason, ...found };
}

function readSearchCitations(annotations: unknown): WebCitation[] {
  if (!Array.isArray(annotations)) return [];
  const found: WebCitation[] = [];
  for (const raw of annotations) {
    const item = asRecord(raw);
    if (item?.type !== "url_citation") continue;
    const citation = asRecord(item.url_citation) ?? item;
    if (typeof citation.url !== "string" || !citation.url.trim()) continue;
    found.push({
      url: citation.url.trim(),
      ...(typeof citation.title === "string" && citation.title.trim() ? { title: citation.title.trim() } : {}),
      ...(typeof citation.content === "string" && citation.content.trim() ? { evidence: citation.content.trim() } : {}),
    });
  }
  return mergeWebCitations(found);
}

function extractContent(raw: unknown): string {
  if (typeof raw === "string") {
    return raw.trim();
  }
  if (!Array.isArray(raw)) {
    return "";
  }
  return raw
    .map((part) => {
      const record = asRecord(part);
      return record?.type === "text" && typeof record.text === "string" ? record.text : "";
    })
    .join("")
    .trim();
}

function readToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ToolCall[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const fn = asRecord(record?.function);
    if (typeof record?.id === "string" && typeof fn?.name === "string") {
      calls.push({
        id: record.id,
        name: fn.name,
        arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
      });
    }
  }
  return calls;
}

function emptyResponse(message: string, retryable: boolean): ProviderApiError {
  return new ProviderApiError({
    kind: "empty_or_filtered",
    provider: "openrouter",
    status: 200,
    apiMessage: message,
    retryable,
    message,
  });
}
