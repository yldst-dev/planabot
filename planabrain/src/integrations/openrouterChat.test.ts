import assert from "node:assert/strict";
import test from "node:test";

import { answerTurn } from "../chat/webSearchAnswer.js";
import { DEFAULT_OPENROUTER_BASE_URL } from "../config/settings.js";
import { currentExecution, runExecution } from "../runtime/execution.js";
import { installFetch, jsonResponse } from "../testing/codex.js";
import { testSettings } from "../testing/settings.js";
import { invokeChatWithMetadata } from "./chat.js";
import { ProviderApiError } from "./providerError.js";
import { buildOpenRouterPayload, OPENROUTER_WEB_SEARCH_TOOL } from "./providers/openrouter.js";

const settings = testSettings({
  aiProvider: "openrouter",
  openrouterApiKey: "sk-or-test",
  openrouterBaseUrl: DEFAULT_OPENROUTER_BASE_URL,
  chatModel: "anthropic/claude-sonnet-4.6",
  continuousChat: false,
});

function completion(content: unknown, extra: Record<string, unknown> = {}): Response {
  const { finish_reason = "stop", message = {}, ...rest } = extra;
  return jsonResponse({
    id: "gen-1",
    model: "anthropic/claude-sonnet-4.6",
    choices: [{ index: 0, finish_reason, message: { role: "assistant", content, ...asObject(message) } }],
    usage: {
      prompt_tokens: 40,
      completion_tokens: 12,
      cost: 0.0012,
      prompt_tokens_details: { cached_tokens: 15 },
      completion_tokens_details: { reasoning_tokens: 4 },
    },
    ...rest,
  });
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

test("openrouter sends chat completions with images, records usage and cost", async () => {
  const mock = installFetch(() => completion("확인 완료."));
  try {
    await runExecution("openrouter-test", async () => {
      const result = await invokeChatWithMetadata({
        settings,
        maxContinuations: 0,
        messages: [
          { role: "system", content: "프라나 말투로 답합니다." },
          { role: "user", content: "이전 질문" },
          { role: "assistant", content: "이전 답" },
          { role: "user", content: "" },
          { role: "user", content: "이 사진 뭐야", images: [{ data: "AAAA", mimeType: "image/png" }] },
        ],
      });
      assert.equal(result.content, "확인 완료.");
      assert.equal(currentExecution()?.inputTokens, 40);
      assert.equal(currentExecution()?.outputTokens, 12);
      assert.equal(currentExecution()?.cachedInputTokens, 15);
      assert.equal(currentExecution()?.reasoningTokens, 4);
      assert.equal(currentExecution()?.providerResponses[0]?.cost, 0.0012);
    });
    const [request] = mock.requests;
    assert.equal(request?.url, `${DEFAULT_OPENROUTER_BASE_URL}/chat/completions`);
    assert.equal(request?.headers.get("authorization"), "Bearer sk-or-test");
    assert.equal(request?.headers.get("x-title"), "planabot");
    assert.deepEqual(request?.body, {
      model: "anthropic/claude-sonnet-4.6",
      messages: [
        { role: "system", content: "프라나 말투로 답합니다." },
        { role: "user", content: "이전 질문" },
        { role: "assistant", content: "이전 답" },
        {
          role: "user",
          content: [
            { type: "text", text: "이 사진 뭐야" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          ],
        },
      ],
      reasoning: { enabled: false },
    });
  } finally { mock.restore(); }
});

test("openrouter maps thinking modes including xhigh and max to reasoning payload", async () => {
  const mock = installFetch(() => completion("응답"));
  try {
    const modes = ["default", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
    for (const mode of modes) {
      await invokeChatWithMetadata({
        settings: { ...settings, chatThinkingMode: mode },
        maxContinuations: 0,
        messages: [{ role: "user", content: "안녕" }],
      });
    }
    const bodies = mock.requests.map((request) => request.body);
    assert.equal("reasoning" in bodies[0]!, false);
    assert.deepEqual(bodies[1]?.reasoning, { enabled: false });
    assert.deepEqual(bodies[2]?.reasoning, { effort: "minimal" });
    assert.deepEqual(bodies[3]?.reasoning, { effort: "low" });
    assert.deepEqual(bodies[4]?.reasoning, { effort: "medium" });
    assert.deepEqual(bodies[5]?.reasoning, { effort: "high" });
    assert.deepEqual(bodies[6]?.reasoning, { effort: "xhigh" });
    assert.deepEqual(bodies[7]?.reasoning, { effort: "max" });
  } finally { mock.restore(); }
});

test("openrouter retries without reasoning when a mandatory reasoning model rejects disabling it", async () => {
  const rejected = jsonResponse({ error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled.", code: 400 } }, 400);
  const mock = installFetch((_request, index) => index === 1 ? rejected : completion("필수 추론 응답"));
  try {
    const result = await invokeChatWithMetadata({
      settings: { ...settings, chatThinkingMode: "off" },
      maxContinuations: 0,
      messages: [{ role: "user", content: "안녕" }],
    });
    assert.equal(result.content, "필수 추론 응답");
    assert.equal(mock.requests.length, 2);
    assert.deepEqual(mock.requests[0]?.body.reasoning, { enabled: false });
    assert.equal("reasoning" in mock.requests[1]!.body, false);
  } finally { mock.restore(); }
});

test("openrouter supports web_fetch tool calls and tool result round-trips", async () => {
  const toolTurn = completion(null, {
    finish_reason: "tool_calls",
    message: {
      tool_calls: [{ id: "call_1", type: "function", function: { name: "web_fetch", arguments: '{"url":"https://example.com"}' } }],
    },
  });
  const mock = installFetch((_request, index) => index === 1 ? toolTurn : completion([{ type: "text", text: "요약 완료." }]));
  try {
    const result = await invokeChatWithMetadata({
      settings: { ...settings, chatThinkingMode: "default" },
      maxContinuations: 0,
      messages: [{ role: "user", content: "https://example.com 읽어줘" }],
      webFetch: async (calls) => {
        assert.deepEqual(calls, [{ id: "call_1", name: "web_fetch", arguments: '{"url":"https://example.com"}' }]);
        return { outputs: [{ callId: "call_1", output: "페이지 본문" }], images: [] };
      },
    });
    assert.equal(result.content, "요약 완료.");
    assert.equal(mock.requests.length, 2);
    const secondMessages = mock.requests[1]?.body.messages as Array<Record<string, unknown>>;
    assert.equal(secondMessages.at(-1)?.role, "tool");
    assert.equal(secondMessages.at(-1)?.tool_call_id, "call_1");
    assert.equal(secondMessages.at(-1)?.content, "페이지 본문");
  } finally { mock.restore(); }
});

test("openrouter handles HTTP 200 error payloads, refusals, and length continuations", async () => {
  const error200 = installFetch(() => jsonResponse({ error: { code: 402, message: "Insufficient credits" } }, 200));
  try {
    await assert.rejects(
      invokeChatWithMetadata({ settings, maxContinuations: 0, messages: [{ role: "user", content: "안녕" }] }),
      (error: unknown) => error instanceof ProviderApiError && error.kind === "credit_exhausted" && error.status === 402,
    );
  } finally { error200.restore(); }

  const filtered = installFetch(() => completion("", { finish_reason: "content_filter" }));
  try {
    await assert.rejects(
      invokeChatWithMetadata({ settings, maxContinuations: 0, messages: [{ role: "user", content: "안녕" }] }),
      (error: unknown) => error instanceof ProviderApiError && error.kind === "empty_or_filtered" && !error.retryable && /content blocked/u.test(error.message),
    );
  } finally { filtered.restore(); }

  let calls = 0;
  const continued = installFetch(() => {
    calls += 1;
    return calls === 1 ? completion("첫 문장.", { finish_reason: "length" }) : completion("다음 문장.");
  });
  try {
    const result = await invokeChatWithMetadata({ settings, maxContinuations: 1, messages: [{ role: "user", content: "길게 말해줘" }] });
    assert.equal(continued.requests.length, 2);
    assert.match(result.content, /첫 문장\.[\s\S]*다음 문장\./u);
  } finally { continued.restore(); }
});

function searchCompletion(): Response {
  return completion("서울은 맑고 28도입니다.", {
    message: {
      annotations: [
        { type: "other", value: "ignored" },
        {
          type: "url_citation",
          url_citation: {
            url: "https://weather.example/seoul",
            title: "서울 날씨",
            content: "Seoul is clear and 28C.",
            start_index: 0,
            end_index: 14,
          },
        },
        {
          type: "url_citation",
          url_citation: {
            url: "https://weather.example/seoul#today",
          },
        },
        {
          type: "url_citation",
          url: "https://kma.example/forecast",
          title: "기상청 예보",
        },
      ],
    },
  });
}

test("openrouter attaches openrouter:web_search only when asked and extracts url_citation annotations", async () => {
  const mock = installFetch(() => searchCompletion());
  try {
    const result = await invokeChatWithMetadata({
      settings,
      maxContinuations: 0,
      webSearch: true,
      messages: [{ role: "user", content: "서울 날씨 알려줘" }],
    });
    assert.deepEqual(mock.requests[0]?.body.tools, [OPENROUTER_WEB_SEARCH_TOOL]);
    assert.equal("tool_choice" in mock.requests[0]!.body, false);
    assert.equal(result.content, "서울은 맑고 28도입니다.");
    assert.equal(result.searchUsed, true);
    assert.deepEqual(result.citations, [
      { url: "https://weather.example/seoul", title: "서울 날씨", evidence: "Seoul is clear and 28C." },
      { url: "https://kma.example/forecast", title: "기상청 예보" },
    ]);

    await invokeChatWithMetadata({
      settings,
      maxContinuations: 0,
      messages: [{ role: "user", content: "안녕" }],
    });
    assert.equal("tools" in mock.requests[1]!.body, false);

    const combined = buildOpenRouterPayload(settings, [{ role: "user", content: "링크 확인" }], "auto", true);
    assert.equal(combined.tool_choice, "auto");
    assert.deepEqual(
      (combined.tools as Array<{ type: string; }>).map((tool) => tool.type),
      ["function", "openrouter:web_search"],
    );

    const disabled = buildOpenRouterPayload(settings, [{ role: "user", content: "마무리" }], "none", true);
    assert.equal(disabled.tool_choice, "none");
    assert.deepEqual(
      (disabled.tools as Array<{ type: string; }>).map((tool) => tool.type),
      ["function"],
    );
  } finally { mock.restore(); }
});

test("openrouter retries without web search on 400 or 404 tool errors and preserves reasoning fallback", async () => {
  const rejected = (status: number, message: string): Response =>
    jsonResponse({ error: { code: status, message } }, status);

  const unsupported400 = installFetch((_request, index) =>
    index === 1 ? rejected(400, "openrouter:web_search is not supported for this model") : completion("검색 없이 답합니다."));
  try {
    const result = await invokeChatWithMetadata({
      settings,
      maxContinuations: 0,
      webSearch: true,
      messages: [{ role: "user", content: "서울 날씨 알려줘" }],
    });
    assert.equal(result.content, "검색 없이 답합니다.");
    assert.equal(unsupported400.requests.length, 2);
    assert.equal("tools" in unsupported400.requests[1]!.body, false);
  } finally { unsupported400.restore(); }

  const noToolEndpoint404 = installFetch((_request, index) => {
    if (index === 1) return rejected(400, "Reasoning is mandatory for this endpoint and cannot be disabled.");
    if (index === 2) return rejected(404, "No endpoints found that support tool use.");
    return completion("기본 설정으로 답합니다.");
  });
  try {
    const result = await invokeChatWithMetadata({
      settings: { ...settings, chatThinkingMode: "off" },
      maxContinuations: 0,
      webSearch: true,
      messages: [{ role: "user", content: "서울 날씨 알려줘" }],
    });
    assert.equal(result.content, "기본 설정으로 답합니다.");
    assert.equal(noToolEndpoint404.requests.length, 3);
    assert.equal("reasoning" in noToolEndpoint404.requests[1]!.body, false);
    assert.deepEqual(noToolEndpoint404.requests[1]?.body.tools, [OPENROUTER_WEB_SEARCH_TOOL]);
    assert.equal("tools" in noToolEndpoint404.requests[2]!.body, false);
  } finally { noToolEndpoint404.restore(); }

  const unrelated = installFetch(() => rejected(400, "max_tokens: too large"));
  try {
    await assert.rejects(
      invokeChatWithMetadata({
        settings,
        maxContinuations: 0,
        webSearch: true,
        messages: [{ role: "user", content: "서울 날씨 알려줘" }],
      }),
      ProviderApiError,
    );
    assert.equal(unrelated.requests.length, 1);
  } finally { unrelated.restore(); }
});

test("answerTurn uses openrouter:web_search, skips Ollama pre-search, and appends cited sources", async () => {
  const withSearch = {
    ...settings,
    openrouterWebSearchEnabled: true,
    ollamaWebSearchEnabled: true,
    ollamaApiKeys: ["ollama-should-not-be-called"],
    ollamaSearchHost: "https://ollama.com",
  };
  const completionsUrl = `${DEFAULT_OPENROUTER_BASE_URL}/chat/completions`;
  const mock = installFetch((request) => {
    if (request.url === completionsUrl) return searchCompletion();
    throw new Error(`unexpected fetch: ${request.url}`);
  });
  try {
    const { answer } = await answerTurn({
      question: "서울 날씨 알려줘",
      currentTurnText: "서울 날씨 알려줘",
      settings: withSearch,
    });
    assert.equal(mock.requests.length, 1);
    assert.deepEqual(mock.requests[0]?.body.tools, [OPENROUTER_WEB_SEARCH_TOOL]);
    assert.match(JSON.stringify(mock.requests[0]?.body.messages), /웹 검색 도구로 확인/u);
    assert.doesNotMatch(JSON.stringify(mock.requests[0]?.body.messages), /\[웹 검색 결과\]/u);
    assert.match(answer, /서울은 맑고 28도입니다\./u);
    assert.match(answer, /출처: \[서울 날씨\]\(https:\/\/weather\.example\/seoul\)/u);

    await answerTurn({ question: "안녕", currentTurnText: "안녕", settings: withSearch });
    assert.equal("tools" in mock.requests[1]!.body, false);
    assert.doesNotMatch(JSON.stringify(mock.requests[1]?.body.messages), /웹 검색 도구로 확인/u);
  } finally { mock.restore(); }
});
