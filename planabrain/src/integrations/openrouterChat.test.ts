import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_OPENROUTER_BASE_URL } from "../config/settings.js";
import { currentExecution, runExecution } from "../runtime/execution.js";
import { installFetch, jsonResponse } from "../testing/codex.js";
import { testSettings } from "../testing/settings.js";
import { invokeChatWithMetadata } from "./chat.js";
import { ProviderApiError } from "./providerError.js";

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
