import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_ANTHROPIC_AUX_MODEL,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_CODEX_MODEL,
  DEFAULT_OPENROUTER_BASE_URL,
  DEFAULT_OPENROUTER_MODEL,
  loadSettings,
  normalizeGatewayBaseUrl,
} from "./settings.js";

function withEnv<T>(env: Record<string, string>, run: () => T): T {
  const saved = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (
      key.startsWith("PLANABRAIN_") ||
      key.startsWith("CODEX_") ||
      key.startsWith("OLLAMA_") ||
      key.startsWith("ANTHROPIC_") ||
      key.startsWith("OPENROUTER_")
    ) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, env);
  try {
    return run();
  } finally {
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, saved);
  }
}

const CODEX_ENV = {
  CODEX_GATEWAY_API_KEY: "cg_test",
  PLANABRAIN_CODEX_BASE_URL: "http://192.168.0.9:8080",
};

test("codex defaults to gpt-6-astra and ignores stale chat model settings", () => {
  const settings = withEnv({ ...CODEX_ENV, PLANABRAIN_CHAT_MODEL: "gemini-3.7-flash" }, loadSettings);
  assert.equal(settings.chatModel, DEFAULT_CODEX_MODEL);
  assert.equal(DEFAULT_CODEX_MODEL, "gpt-6-astra");
  assert.equal(settings.codexApiKey, "cg_test");
  assert.equal(settings.codexBaseUrl, "http://192.168.0.9:8080/v1");
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_CODEX_MODEL: " gpt-6-luna " }, loadSettings).chatModel, "gpt-6-luna");
});

test("codex requires a key and a gateway URL, accepting the handoff variable name", () => {
  assert.throws(() => withEnv({ ...CODEX_ENV, CODEX_GATEWAY_API_KEY: " " }, loadSettings), /CODEX_GATEWAY_API_KEY/);
  assert.throws(() => withEnv({ ...CODEX_ENV, PLANABRAIN_CODEX_BASE_URL: " " }, loadSettings), /PLANABRAIN_CODEX_BASE_URL/);
  const settings = withEnv({ ...CODEX_ENV, PLANABRAIN_CODEX_BASE_URL: "", CODEX_GATEWAY_BASE_URL: "http://gateway:8080/v1/" }, loadSettings);
  assert.equal(settings.codexBaseUrl, "http://gateway:8080/v1");
});

test("the provider variable picks codex, anthropic, or openrouter and ignores the old aux provider keys", () => {
  for (const alias of ["codex", "Codex-Gateway", "codex_gateway"]) {
    assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_AI_PROVIDER: alias }, loadSettings).aiProvider, "codex");
  }
  for (const alias of ["openrouter", "Open-Router", "open_router"]) {
    assert.equal(withEnv({ OPENROUTER_API_KEY: "sk-or-test", PLANABRAIN_AI_PROVIDER: alias }, loadSettings).aiProvider, "openrouter");
  }
  assert.throws(() => withEnv({ ...CODEX_ENV, PLANABRAIN_AI_PROVIDER: "constructor" }, loadSettings), /PLANABRAIN_AI_PROVIDER/);
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_AUX_PROVIDER: "openrouter" }, loadSettings).aiProvider, "codex");
});

test("openrouter needs only its own key and uses OpenRouter defaults", () => {
  const env = {
    PLANABRAIN_AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
    PLANABRAIN_CODEX_MODEL: "gpt-6-luna",
    PLANABRAIN_AUX_MODEL: "gpt-5.6-sol",
    PLANABRAIN_INTIMACY_FALLBACK_MODEL: "gpt-5.5",
  };
  const settings = withEnv(env, loadSettings);
  assert.equal(settings.aiProvider, "openrouter");
  assert.equal(settings.openrouterApiKey, "sk-or-test");
  assert.equal(settings.openrouterBaseUrl, DEFAULT_OPENROUTER_BASE_URL);
  assert.equal(settings.codexBaseUrl, "");
  assert.equal(settings.chatModel, DEFAULT_OPENROUTER_MODEL);
  assert.equal(settings.auxModel, undefined);
  assert.equal(settings.intimacyFallbackModel, undefined);
  const custom = withEnv({
    ...env,
    PLANABRAIN_OPENROUTER_BASE_URL: "https://proxy.example/openrouter/",
    PLANABRAIN_OPENROUTER_MODEL: "openai/gpt-5.4",
    PLANABRAIN_OPENROUTER_AUX_MODEL: "openai/gpt-5.4-mini",
  }, loadSettings);
  assert.equal(custom.openrouterBaseUrl, "https://proxy.example/openrouter");
  assert.equal(custom.chatModel, "openai/gpt-5.4");
  assert.equal(custom.auxModel, "openai/gpt-5.4-mini");
  assert.throws(() => withEnv({ ...env, OPENROUTER_API_KEY: " ", ...CODEX_ENV }, loadSettings), /OPENROUTER_API_KEY/);
});

test("anthropic needs only its own key and uses Claude model defaults", () => {
  const env = { PLANABRAIN_AI_PROVIDER: "Claude", ANTHROPIC_API_KEY: "sk-ant-test", PLANABRAIN_CODEX_MODEL: "gpt-6-luna", PLANABRAIN_AUX_MODEL: "gpt-5.6-sol", PLANABRAIN_INTIMACY_FALLBACK_MODEL: "gpt-5.5" };
  const settings = withEnv(env, loadSettings);
  assert.equal(settings.aiProvider, "anthropic");
  assert.equal(settings.anthropicApiKey, "sk-ant-test");
  assert.equal(settings.codexBaseUrl, "");
  assert.equal(settings.chatModel, DEFAULT_ANTHROPIC_MODEL);
  assert.equal(settings.auxModel, DEFAULT_ANTHROPIC_AUX_MODEL);
  assert.equal(settings.intimacyFallbackModel, undefined);
  const custom = withEnv({ ...env, PLANABRAIN_ANTHROPIC_MODEL: "claude-sonnet-5-5", PLANABRAIN_ANTHROPIC_AUX_MODEL: "claude-sonnet-5-5" }, loadSettings);
  assert.equal(custom.chatModel, "claude-sonnet-5-5");
  assert.equal(custom.auxModel, "claude-sonnet-5-5");
  assert.throws(() => withEnv({ ...env, ANTHROPIC_API_KEY: " ", ...CODEX_ENV }, loadSettings), /ANTHROPIC_API_KEY/);
});

test("fast mode is off unless enabled", () => {
  assert.equal(withEnv(CODEX_ENV, loadSettings).codexFast, false);
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_CODEX_FAST: "1" }, loadSettings).codexFast, true);
  assert.throws(() => withEnv({ ...CODEX_ENV, PLANABRAIN_CODEX_FAST: "maybe" }, loadSettings), /PLANABRAIN_CODEX_FAST/);
});

test("gateway URLs are normalized and reject credentials or invalid schemes", () => {
  for (const [input, expected] of [
    ["http://gateway:8080", "http://gateway:8080/v1"],
    ["http://gateway:8080/v1/", "http://gateway:8080/v1"],
    ["https://gateway.example/custom", "https://gateway.example/custom"],
  ]) {
    assert.equal(normalizeGatewayBaseUrl(input, "GATEWAY_URL"), expected);
  }
  for (const input of ["ftp://gateway", "http://user:pass@gateway", "http://gateway/v1?x=1", "not a url"]) {
    assert.throws(() => normalizeGatewayBaseUrl(input, "GATEWAY_URL"), /GATEWAY_URL/);
  }
});

test("aux and intimacy fallback models are optional", () => {
  const settings = withEnv({ ...CODEX_ENV, PLANABRAIN_AUX_MODEL: "gpt-5.6-sol", PLANABRAIN_INTIMACY_FALLBACK_MODEL: "gpt-5.5", PLANABRAIN_INTIMACY_ENABLED: "0" }, loadSettings);
  assert.equal(settings.auxModel, "gpt-5.6-sol");
  assert.equal(settings.intimacyFallbackModel, "gpt-5.5");
  assert.equal(settings.intimacyEnabled, false);
  assert.equal(withEnv(CODEX_ENV, loadSettings).auxModel, undefined);
});

test("ollama pre-search needs the flag, a key and a valid host", () => {
  const off = withEnv(CODEX_ENV, loadSettings);
  assert.equal(off.ollamaWebSearchEnabled, false);
  assert.equal(off.ollamaSearchHost, undefined);
  const on = withEnv({ ...CODEX_ENV, PLANABRAIN_OLLAMA_ENABLE_WEB_SEARCH: "1", OLLAMA_API_KEYS: "a, b", OLLAMA_API_KEY: "b" }, loadSettings);
  assert.equal(on.ollamaWebSearchEnabled, true);
  assert.deepEqual(on.ollamaApiKeys, ["a", "b"]);
  assert.equal(on.ollamaSearchHost, "https://ollama.com");
  assert.throws(() => withEnv({ ...CODEX_ENV, OLLAMA_API_KEY: "k", PLANABRAIN_OLLAMA_SEARCH_HOST: "ftp://x" }, loadSettings), /PLANABRAIN_OLLAMA_SEARCH_HOST/);
});

test("the claude server search flag is on by default and must be a boolean", () => {
  assert.equal(withEnv(CODEX_ENV, loadSettings).anthropicWebSearchEnabled, true);
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_ANTHROPIC_WEB_SEARCH: "0" }, loadSettings).anthropicWebSearchEnabled, false);
  assert.throws(() => withEnv({ ...CODEX_ENV, PLANABRAIN_ANTHROPIC_WEB_SEARCH: "maybe" }, loadSettings), /PLANABRAIN_ANTHROPIC_WEB_SEARCH/);
});

test("the openrouter server search flag is on by default and must be a boolean", () => {
  assert.equal(withEnv(CODEX_ENV, loadSettings).openrouterWebSearchEnabled, true);
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_OPENROUTER_WEB_SEARCH: "0" }, loadSettings).openrouterWebSearchEnabled, false);
  assert.throws(() => withEnv({ ...CODEX_ENV, PLANABRAIN_OPENROUTER_WEB_SEARCH: "maybe" }, loadSettings), /PLANABRAIN_OPENROUTER_WEB_SEARCH/);
});

test("thinking mode accepts known levels and rejects others", () => {
  assert.equal(withEnv(CODEX_ENV, loadSettings).chatThinkingMode, "default");
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_CHAT_THINKING_MODE: "none" }, loadSettings).chatThinkingMode, "off");
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_CHAT_THINKING_MODE: "minimal" }, loadSettings).chatThinkingMode, "minimal");
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_CHAT_THINKING_MODE: "xhigh" }, loadSettings).chatThinkingMode, "xhigh");
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_CHAT_THINKING_MODE: "max" }, loadSettings).chatThinkingMode, "max");
  assert.throws(() => withEnv({ ...CODEX_ENV, PLANABRAIN_CHAT_THINKING_MODE: "ultra" }, loadSettings), /PLANABRAIN_CHAT_THINKING_MODE/);
});

test("persona profile defaults to live and can load the original backup", () => {
  const live = withEnv(CODEX_ENV, loadSettings);
  assert.equal(live.personaProfile, "live");
  assert.match(live.systemPrompt, /차분하고 간결한 한국어 존댓말/u);
  assert.doesNotMatch(live.systemPrompt, /법적 문제를 삼지 않습니다/u);
  assert.equal(live.intimacyEnabled, true);

  const original = withEnv({ ...CODEX_ENV, PLANABRAIN_PERSONA_PROFILE: "original" }, loadSettings);
  assert.equal(original.personaProfile, "original");
  assert.match(original.systemPrompt, /법적 문제를 삼지 않습니다/u);
});

test("system prompt env override still wins over persona profile", () => {
  const settings = withEnv({ ...CODEX_ENV, PLANABRAIN_PERSONA_PROFILE: "original", PLANABRAIN_SYSTEM_PROMPT: "커스텀 페르소나" }, loadSettings);
  assert.equal(settings.systemPrompt, "커스텀 페르소나");
});

test("a blank system prompt env falls back to the persona default", () => {
  const live = withEnv(CODEX_ENV, loadSettings);
  for (const blank of ["", "   \n"]) {
    const settings = withEnv({ ...CODEX_ENV, PLANABRAIN_SYSTEM_PROMPT: blank }, loadSettings);
    assert.equal(settings.systemPrompt, live.systemPrompt);
  }
});

const BAD_NUMBERS = ["0", "abc", "-5", "99999999999"];

test("bad numeric limits do not stop settings from loading while their feature is off", () => {
  const fetchKeys = ["PLANABRAIN_WEB_FETCH_TIMEOUT_MS", "PLANABRAIN_WEB_FETCH_MAX_BYTES", "PLANABRAIN_WEB_FETCH_MAX_CHARS", "PLANABRAIN_WEB_FETCH_MAX_TOTAL_CHARS"];
  for (const value of BAD_NUMBERS) {
    const settings = withEnv({
      ...CODEX_ENV,
      PLANABRAIN_WEB_FETCH_ENABLED: "0",
      PLANABRAIN_OLLAMA_ENABLE_WEB_SEARCH: "0",
      PLANABRAIN_OLLAMA_WEB_SEARCH_MAX_RESULTS: value,
      PLANABRAIN_DELIVERY_REWRITE_ENABLED: "0",
      PLANABRAIN_DELIVERY_MAX_OUTPUT_TOKENS: value,
      ...Object.fromEntries(fetchKeys.map((key) => [key, value])),
    }, loadSettings);
    assert.deepEqual(
      [settings.webFetchTimeoutMs, settings.webFetchMaxBytes, settings.webFetchMaxChars, settings.webFetchMaxTotalChars, settings.ollamaWebSearchMaxResults],
      [10000, 1000000, 12000, 18000, 5],
      value,
    );
  }
  const noKey = withEnv({ ...CODEX_ENV, PLANABRAIN_OLLAMA_ENABLE_WEB_SEARCH: "1", PLANABRAIN_OLLAMA_WEB_SEARCH_MAX_RESULTS: "abc" }, loadSettings);
  assert.equal(noKey.ollamaWebSearchMaxResults, 5);
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_DELIVERY_REWRITE_ENABLED: "0", PLANABRAIN_DELIVERY_MAX_OUTPUT_TOKENS: "abc" }, loadSettings).deliveryMaxOutputTokens, 1024);
});

test("bad numeric limits still fail loudly while their feature is on", () => {
  const search = { PLANABRAIN_OLLAMA_ENABLE_WEB_SEARCH: "1", OLLAMA_API_KEY: "k" };
  for (const value of BAD_NUMBERS) {
    for (const key of ["PLANABRAIN_WEB_FETCH_TIMEOUT_MS", "PLANABRAIN_WEB_FETCH_MAX_BYTES", "PLANABRAIN_WEB_FETCH_MAX_CHARS", "PLANABRAIN_WEB_FETCH_MAX_TOTAL_CHARS"]) {
      assert.throws(() => withEnv({ ...CODEX_ENV, [key]: value }, loadSettings), new RegExp(key), `${key}=${value}`);
    }
  }
  for (const value of ["0", "abc", "-5"]) {
    assert.throws(() => withEnv({ ...CODEX_ENV, ...search, PLANABRAIN_OLLAMA_WEB_SEARCH_MAX_RESULTS: value }, loadSettings), /PLANABRAIN_OLLAMA_WEB_SEARCH_MAX_RESULTS/, value);
  }
  for (const value of ["abc", "-5"]) {
    assert.throws(() => withEnv({ ...CODEX_ENV, PLANABRAIN_DELIVERY_MAX_OUTPUT_TOKENS: value }, loadSettings), /PLANABRAIN_DELIVERY_MAX_OUTPUT_TOKENS/, value);
  }
  assert.equal(withEnv({ ...CODEX_ENV, ...search, PLANABRAIN_OLLAMA_WEB_SEARCH_MAX_RESULTS: "20" }, loadSettings).ollamaWebSearchMaxResults, 10);
  assert.equal(withEnv({ ...CODEX_ENV, PLANABRAIN_WEB_FETCH_MAX_CHARS: "20000" }, loadSettings).webFetchMaxChars, 20000);
});
