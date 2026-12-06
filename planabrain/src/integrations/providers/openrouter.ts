import { WEB_FETCH_TOOL, type ChatInvocationResult, type ChatMessage, type ToolCall, type ToolMode } from "../contracts.js";
import { fetchWithTimeout, ProviderApiError } from "../providerError.js";
import { readUsage, recordProviderResponse } from "../responseMetadata.js";
import { consumeCall } from "../../runtime/execution.js";
import { withRateLimitRetry } from "../retry.js";
import { buildProviderApiError, hasErrorPayload, readJsonOrText } from "../transport/httpError.js";
import { asRecord, stringifyWellFormed } from "../value.js";
import { type Settings } from "../../config/settings.js";

export type OpenRouterReasoning = { enabled: false } | { effort: "minimal" | "low" | "medium" | "high" | "xhigh" | "max" };

export async function invokeOpenRouterChat(
  settings: Settings,
  messages: ChatMessage[],
  toolMode?: ToolMode,
): Promise<ChatInvocationResult> {
  if (!settings.openrouterApiKey || !settings.openrouterBaseUrl) {
    throw new Error("OPENROUTER_API_KEY and PLANABRAIN_OPENROUTER_BASE_URL are required when using openrouter");
  }
  return withRateLimitRetry(async () => {
    const payload = buildOpenRouterPayload(settings, messages, toolMode);
    let response: Response;
    let body: unknown;
    try {
      ({ response, body } = await postCompletions(settings, payload));
    } catch (error) {
      if (!rejectsReasoning(error, payload)) throw error;
      console.error(`[planabrain] OpenRouter가 reasoning 설정을 거절해 기본값으로 다시 보냅니다: ${error.apiMessage}`);
      const retryPayload = { ...payload };
      delete retryPayload.reasoning;
      ({ response, body } = await postCompletions(settings, retryPayload));
    }
    return readOpenRouterResponse(body, response, toolMode === "auto");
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

export function resolveOpenRouterReasoning(mode: Settings["chatThinkingMode"]): OpenRouterReasoning | undefined {
  if (mode === "default") return undefined;
  if (mode === "off") return { enabled: false };
  return { effort: mode };
}

export function buildOpenRouterPayload(
  settings: Settings,
  messages: ChatMessage[],
  toolMode?: ToolMode,
): Record<string, unknown> {
  const reasoning = resolveOpenRouterReasoning(settings.chatThinkingMode);
  return {
    model: settings.chatModel,
    messages: messages.flatMap(toOpenRouterMessages),
    ...(toolMode
      ? {
        tools: [{
          type: "function",
          function: {
            name: WEB_FETCH_TOOL.name,
            description: WEB_FETCH_TOOL.description,
            parameters: WEB_FETCH_TOOL.parameters,
          },
        }],
        tool_choice: toolMode,
      }
      : {}),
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
  const toolCalls: ToolCall[] = acceptToolCalls ? readToolCalls(message?.tool_calls) : [];
  if (toolCalls.length > 0) {
    return { content, finishReason, toolCalls };
  }
  if (!content) {
    const refusal = typeof message?.refusal === "string" && message.refusal.trim().length > 0;
    throw finishReason === "content_filter" || refusal
      ? emptyResponse("openrouter refusal: content blocked", false)
      : emptyResponse("openrouter 응답에 본문이 없습니다.", true);
  }
  return { content, finishReason };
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
