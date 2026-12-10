import assert from "node:assert/strict";
import test from "node:test";
import { buildTurnMessages, buildMemoryContextMessage } from "./promptContext.js";
import { fitContextMessages, contextTokens, MAX_CONTEXT_TOKENS } from "./contextBudget.js";
import { buildReplay } from "./replay.js";
import { normalizeDeliveryText, finalizeAnswerForDelivery, removeModelSourceLines } from "./deliveryRewrite.js";
import { sanitizeAssistantOutput } from "./sanitizeOutput.js";
import { extractReplyContext, isCurrentInformationRequest, isExplicitSearchRequest, isSimpleSocialTurn, parseRewrittenQuery } from "./queryPolicy.js";
import { applySourceSelection } from "./sourceSelection.js";
import { buildSearchQuery } from "../integrations/search.js";
import { extractReadableContent, extractUrls } from "../integrations/webFetch.js";
import { looksAbruptlyTruncated } from "../integrations/continuation.js";
import { invokeChatWithMetadata } from "../integrations/chat.js";
import { testSettings } from "../testing/settings.js";
import { codexStream, installFetch } from "../testing/codex.js";
import { runExecution } from "../runtime/execution.js";
import type { ChatMessage } from "../integrations/contracts.js";

const parts = {
  systemContent: "시스템 규칙",
  history: [] as ChatMessage[],
  referenceContext: null,
  memoryContext: null,
  linkContext: null,
  searchContext: null,
  currentTurnText: "현재 질문",
};

test("budgeting protects current evidence and reference after dropping old pairs", () => {
  const messages = buildTurnMessages({
    ...parts,
    history: [{ role: "user", content: "가".repeat(25_000) }, { role: "assistant", content: "이전 답변" }],
    referenceContext: "답장한 원문",
    searchContext: "현재 검색 근거",
  });
  assert.deepEqual(messages.map((message) => message.content), ["시스템 규칙", "답장한 원문", "현재 검색 근거", "현재 질문"]);
  const trimmed = buildTurnMessages({ ...parts, linkContext: `${"나".repeat(18_000)}\n[WEB_FETCH_DATA_END]`, searchContext: "가".repeat(9_000) });
  assert.ok(contextTokens(trimmed) <= 24_000);
  assert.equal(trimmed.find((message) => message.content.startsWith("가"))?.content.length, 9_000);
  const link = trimmed.find((message) => message.content.startsWith("나"))?.content ?? "";
  assert.ok(link.length < 18_000);
  assert.ok(link.endsWith("[WEB_FETCH_DATA_END]"));
  assert.match(link, /\.\.\.\(생략\)/u);
  assert.throws(() => buildTurnMessages({ ...parts, currentTurnText: "가".repeat(25_000) }), /너무 깁니다/u);
  assert.throws(() => fitContextMessages([{ role: "user", content: "질문" }, { role: "developer", content: "가".repeat(25_000) }]), /너무 깁니다/u);
});

test("evidence trimming keeps emoji whole at both cuts", () => {
  const evidence = `${"😀".repeat(30_000)}x`;
  const trimmed = fitContextMessages([{ role: "user", content: evidence, contextKind: "evidence" }, { role: "user", content: "질문", contextKind: "current" }])[0]?.content ?? "";
  assert.ok(trimmed.length < evidence.length);
  assert.doesNotMatch(trimmed, /[\uD800-\uDFFF]/u);
});

test("memory deduplication preserves other speakers and facts when history was evicted", () => {
  const memory = buildMemoryContextMessage("memory_context:\nworking:\n- user: 여행 날짜는 10월 3일\n- user(other): 여행 날짜는 10월 3일\n- assistant: 확인했습니다.\nsemantic:\n- trip=10월 4일");
  const messages = buildTurnMessages({ ...parts, memoryContext: memory, history: [{ role: "user", content: "여행 날짜는 10월 3일" }, { role: "assistant", content: "확인했습니다." }] });
  const retained = messages.find((message) => message.contextKind === "memory")?.content ?? "";
  assert.doesNotMatch(retained, /- user: 여행/u);
  assert.doesNotMatch(retained, /- assistant: 확인/u);
  assert.match(retained, /user\(other\)/u);
  assert.match(retained, /10월 4일/u);
  const large = "가".repeat(25_000);
  const evicted = buildTurnMessages({ ...parts, memoryContext: buildMemoryContextMessage("memory_context:\n- assistant: 확인했습니다."), history: [{ role: "user", content: large }, { role: "assistant", content: "확인했습니다." }] });
  assert.match(evicted.find((message) => message.contextKind === "memory")?.content ?? "", /확인했습니다/u);
});

test("canonical replay avoids accumulated evidence and preserves delivered wording", () => {
  const turns = [
    { role: "user" as const, text: "안녕", epoch: 1 },
    { role: "assistant" as const, text: "선생님.\n안녕하세요.", epoch: 1, wireMessages: [{ role: "user" as const, content: "검색 본문".repeat(1000) }, { role: "assistant" as const, content: "잘못된 원문" }] },
  ];
  const canonical = buildReplay(turns);
  assert.deepEqual(canonical.messages.map((message) => message.content), ["안녕", "선생님.\n안녕하세요."]);
  assert.ok(contextTokens(canonical.messages) < contextTokens(turns[1]?.wireMessages?.map((wire) => ({ role: wire.role, content: wire.content })) ?? []) / 10);
});

test("delivery formatting is idempotent and preserves numbers and sentence meaning", () => {
  const formatted = normalizeDeliveryText("네, 선생님.\n\n가격은 519MB가 아니라 519원입니다. 날짜는 2026-09-14입니다.");
  assert.match(formatted, /^네, 선생님\.\n/u);
  assert.equal(normalizeDeliveryText("선생님, 여기 있습니다."), "선생님, 여기 있습니다.");
  assert.match(formatted, /519MB가 아니라 519원/u);
  assert.match(formatted, /2026-09-14/u);
  assert.equal(normalizeDeliveryText(formatted), formatted);
});

test("continuations record the complete sanitized answer instead of its last fragment", async () => {
  const mock = installFetch((_request, index) => codexStream(index === 1 ? "첫 문장." : "다음 문장.", { incomplete: index === 1 }));
  try {
    const result = await invokeChatWithMetadata({ settings: testSettings(), messages: [{ role: "user", content: "설명해줘" }] });
    assert.equal(mock.requests.length, 2);
    assert.equal(result.wireMessages.at(-1)?.content, result.content);
    assert.match(result.content, /첫 문장/u);
    assert.match(result.content, /다음 문장/u);
  } finally { mock.restore(); }
});

test("short answers and verified sources do not trigger an auxiliary rewrite", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("unexpected call"); }) as typeof fetch;
  try {
    const answer = await finalizeAnswerForDelivery({ settings: testSettings({ deliveryRewriteEnabled: true }), question: "좋은 밤이야", answer: "선생님.\n좋은 밤입니다." });
    assert.equal(answer, "선생님.\n좋은 밤입니다.");
  } finally { globalThis.fetch = original; }
});

test("canonical replay retains the delivered answer when long-term memory was summarized", () => {
  const replay = buildReplay([
    { role: "user", text: "어제 확인한 날씨는?", ownerUserId: "participant-a" },
    { role: "assistant", text: "시의성 정보 확인 응답 완료.", wireMessages: [{ role: "user", content: "어제 확인한 날씨는?" }, { role: "assistant", content: "선생님.\n당시 확인한 기온은 20도였습니다." }] },
  ]);
  assert.match(replay.messages[0].content, /participant-a/u);
  assert.match(replay.messages[1].content, /20도/u);
});

test("exhausted retry budgets return the original upstream failure without another call", async () => {
  const { withRateLimitRetry } = await import("../integrations/retry.js");
  const { ProviderApiError } = await import("../integrations/providerError.js");
  const { consumeCall } = await import("../runtime/execution.js");
  const original = new ProviderApiError({ kind: "rate_limited", status: 429 });
  let calls = 0;
  await assert.rejects(runExecution("bounded-retry", () => withRateLimitRetry(async () => { consumeCall(); calls += 1; throw original; }), { maxCalls: 1 }), (error) => error === original);
  assert.equal(calls, 1);
});

test("a rate limit that outlasts the retries keeps the upstream error as its cause", async () => {
  const { withRateLimitRetry, ProviderRateLimitError, RATE_LIMIT_MESSAGE } = await import("../integrations/retry.js");
  const { ProviderApiError, toStructuredError } = await import("../integrations/providerError.js");
  const original = new ProviderApiError({ kind: "rate_limited", provider: "codex", status: 429, apiMessage: "slow down" });
  original.retryAfterMs = 0;
  await assert.rejects(withRateLimitRetry(async () => { throw original; }), (error) => {
    assert.ok(error instanceof ProviderRateLimitError);
    assert.equal(error.cause, original);
    assert.equal(error.message, RATE_LIMIT_MESSAGE);
    assert.deepEqual(toStructuredError(error), { kind: "rate_limited", provider: "codex", status: 429, message: "slow down", retryable: true });
    return true;
  });
});

test("delivery rewriting rejects changed numbers and lost negation", async () => {
  const { preservesLiteralFacts } = await import("./deliveryRewrite.js");
  assert.equal(preservesLiteralFacts("519MB 업로드는 완료되지 않았습니다.", "519MB 업로드 완료."), false);
  assert.equal(preservesLiteralFacts("파일 크기는 519MB입니다.", "파일 크기는 591MB입니다."), false);
  assert.equal(preservesLiteralFacts("파일 크기는 519MB입니다.", "519MB 크기의 파일입니다."), true);
});

test("style checks flag the reported greeting failure and enforce requested sentence counts", async () => {
  const { styleChecks } = await import("../evaluation/prana.js");
  const bad = styleChecks("네, 선생님.\n좋은 밤이네요.\n(다가앉습니다)\n선생님은 잠은 잘 잡니다.\n쉬셔야 합니다.", true);
  assert.equal(bad.noUnsolicitedScene, false);
  assert.equal(bad.concise, false);
  assert.equal(bad.noKnownGrammarError, false);
  assert.ok(Object.values(styleChecks("선생님.\n좋은 밤입니다.", true)).every(Boolean));
  assert.equal(styleChecks("선생님.\n파일은 519MB이며 재생 시간은 23분 42초입니다.\n업로드는 완료되지 않았습니다.", false, "numbers").requestedSentences, false);
});

test("only plain social turns skip unrelated long-term context", async () => {
  const { answerTurn } = await import("./webSearchAnswer.js");
  const { isSimpleSocialTurn } = await import("./queryPolicy.js");
  assert.equal(isSimpleSocialTurn("프라나야 좋은 밤이야"), true);
  assert.equal(isSimpleSocialTurn("프라나, 있어?"), true);
  assert.equal(isSimpleSocialTurn("고마워. 그런데 환율도 알려줘"), false);
  const mock = installFetch(() => codexStream("선생님.\n좋은 밤입니다."));
  try {
    const settings = testSettings({ deliveryRewriteEnabled: true, ollamaWebSearchEnabled: false });
    await answerTurn({ settings, question: "프라나야 좋은 밤이야", memoryContext: "이전 여행 기록" });
    assert.doesNotMatch(JSON.stringify(mock.requests[0]?.body.input), /이전 여행 기록/u);
    await answerTurn({ settings, question: "반복문을 설명해줘", memoryContext: "이전 여행 기록" });
    assert.match(JSON.stringify(mock.requests[1]?.body.input), /이전 여행 기록/u);
    assert.equal(mock.requests.length, 2);
  } finally { mock.restore(); }
});

test("memory deduplication does not confuse equal text from different roles", () => {
  const messages = buildTurnMessages({ ...parts, history: [{ role: "user", content: "확인했습니다." }], memoryContext: buildMemoryContextMessage("memory_context:\n- assistant: 확인했습니다.") });
  assert.match(messages.find((message) => message.contextKind === "memory")?.content ?? "", /assistant: 확인했습니다/u);
});

test("source cleanup removes model source lines but keeps prose and code that mention a source", () => {
  assert.equal(removeModelSourceLines("답변입니다. 출처: 연합뉴스\n출처: https://a.example"), "답변입니다.");
  assert.equal(removeModelSourceLines("이 자료의 출처: 통계청이라고 적혀 있습니다."), "이 자료의 출처: 통계청이라고 적혀 있습니다.");
  assert.equal(removeModelSourceLines("resources:\n  limits: 1"), "resources:\n  limits: 1");
  assert.equal(removeModelSourceLines("const source: string = path;"), "const source: string = path;");
  assert.equal(removeModelSourceLines("1달러는 1,380원입니다 (출처: 연합뉴스)"), "1달러는 1,380원입니다");
  assert.equal(removeModelSourceLines("금리는 동결됐습니다 출처: https://fake.example/rate"), "금리는 동결됐습니다");
  assert.equal(removeModelSourceLines("환율은 1,380원입니다(출처: 연합뉴스). 전일보다 5원 올랐습니다."), "환율은 1,380원입니다. 전일보다 5원 올랐습니다.");
  assert.equal(removeModelSourceLines("금리는 동결됐습니다 출처: https://fake.example/rate 다음 회의는 11월입니다."), "금리는 동결됐습니다 다음 회의는 11월입니다.");
  assert.equal(removeModelSourceLines("답변입니다. 출처: 연합뉴스. 다음 문장입니다."), "답변입니다. 다음 문장입니다.");
  const code = "```ts\nconst config = { source: \"https://cdn.example.com/app.js\" };\nhttps://cdn.example.com\n```";
  assert.equal(removeModelSourceLines(code), code);
  assert.equal(removeModelSourceLines("let player = Player(source: URL(string: \"https://example.com/a.mp3\")!)"), "let player = Player(source: URL(string: \"https://example.com/a.mp3\")!)");
  assert.equal(removeModelSourceLines("환율은 1,380원입니다(출처: 한국은행(ECOS)). 전일보다 5원 올랐습니다."), "환율은 1,380원입니다. 전일보다 5원 올랐습니다.");
  assert.equal(removeModelSourceLines("```ts\nconst a = 1;\n\n출처: https://fake.example/x"), "```ts\nconst a = 1;");
  assert.equal(removeModelSourceLines("```bash npm install```\n출처: https://fake.example/x"), "```bash npm install```");
  assert.equal(removeModelSourceLines("답변입니다.\nhttps://maps.example/@37.5,127.0,15z\nhttps://a.example/x,"), "답변입니다.");
  assert.equal(removeModelSourceLines("답변입니다.\nhttps://example.com,참고하세요"), "답변입니다.\nhttps://example.com,참고하세요");
});

test("source cleanup and output checks stay fast on long adversarial lines", () => {
  const urls = Array.from({ length: 26 }, (_, index) => `https://e.example/p${index}`).join(",");
  const started = performance.now();
  assert.equal(removeModelSourceLines(`가${" ".repeat(50_000)}나`).length, 50_002);
  assert.equal(removeModelSourceLines(`${urls} 참고`), `${urls} 참고`);
  assert.ok(sanitizeAssistantOutput(`I should respond.\n\n- ${" ".repeat(20_000)}x\n\n선생님.`).length > 0);
  assert.equal(looksAbruptlyTruncated(`${"http://".repeat(7_000)} 끝`), false);
  assert.equal(isSimpleSocialTurn(`프라나야${"~".repeat(50_000)}x`), false);
  assert.ok(performance.now() - started < 1_000);
});

test("search, source number and link parsing stay fast on long adversarial text", () => {
  const started = performance.now();
  assert.equal(parseRewrittenQuery(`${"{ ".repeat(25_000)}가`), undefined);
  assert.equal(isExplicitSearchRequest(`${"서치".repeat(25_000)} `), true);
  assert.equal(extractReplyContext("참고 메시지:\n".repeat(6_000)), undefined);
  assert.equal(isCurrentInformationRequest(`${"지금".repeat(25_000)} ?`), false);
  assert.deepEqual(applySourceSelection(`출처 번호: 1${" ".repeat(50_000)}x`, []).citations, []);
  assert.equal(buildSearchQuery(`날씨 ${"한번".repeat(40)}x`), `날씨 ${"한번".repeat(40)}x`);
  assert.equal(buildSearchQuery(`${"좀".repeat(50_000)}x`).length, 50_001);
  assert.equal(buildSearchQuery(`${"?!".repeat(25_000)}x`).length, 50_001);
  assert.ok(Array.isArray(extractUrls(`https://a.com/${"?:".repeat(25_000)}x`)));
  assert.equal(typeof extractReadableContent(`<meta ${"a".repeat(50_000)}>`, "text/html").content, "string");
  assert.ok(performance.now() - started < 1_000);
});

test("delivery formatting leaves closed code blocks and markdown structures unsplit", () => {
  const code = "```js\nalert('Hello! World'); console.log('A. B');\n```";
  assert.equal(normalizeDeliveryText(`설명입니다. 다음입니다.\n${code}`), `설명입니다.\n다음입니다.\n${code}`);
  const structured = [
    "## 1. 비교 요약. 핵심 정리",
    "| 항목 | 설명 |",
    "| --- | --- |",
    "| 가격 | 10원입니다. 참고용입니다. |",
    "- 첫째 항목입니다. 부연입니다.",
    "1. 번호 항목입니다. 계속됩니다.",
    "> 인용문입니다. 다음 문장입니다.",
    "$$",
    "E = mc^2. x = 1.",
    "$$",
  ].join("\n");
  assert.equal(normalizeDeliveryText(structured), structured);
});

test("canonical replay matches turns sent with the call name or an image marker", () => {
  const replay = buildReplay([
    { role: "user", text: "오늘 달러 환율 얼마야?\n(이미지 1장 첨부)" },
    { role: "assistant", text: "시의성 정보 확인 응답 완료.", wireMessages: [{ role: "user", content: "프라나야, 오늘 달러 환율 얼마야?" }, { role: "assistant", content: "1달러는 1,380원입니다." }] },
  ]);
  assert.equal(replay.messages[1]?.content, "1달러는 1,380원입니다.");
});

test("a continuation that no longer fits keeps the answer already written", async () => {
  const image = { data: "aGk=", mimeType: "image/png" };
  const messages: ChatMessage[] = [
    { role: "system", content: "시스템" },
    { role: "user", content: "가".repeat(7000), contextKind: "history" },
    { role: "user", content: "이 사진들 설명해줘", images: [image, image, image, image], contextKind: "current" },
  ];
  assert.ok(contextTokens(messages) < MAX_CONTEXT_TOKENS);
  const partial = "나".repeat(1200);
  const mock = installFetch(() => codexStream(partial, { incomplete: true }));
  try {
    const result = await invokeChatWithMetadata({ settings: testSettings(), messages });
    assert.equal(mock.codexRequests().length, 1);
    assert.equal(result.content, partial);
  } finally { mock.restore(); }
});
