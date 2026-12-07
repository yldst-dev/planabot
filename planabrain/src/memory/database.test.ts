import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { MemoryDatabase } from "./database.js";
import { chatContext } from "./types.js";

const require = createRequire(import.meta.url);

const dm = chatContext("u1", "chat_u1");
const group = chatContext("u1", "chat_-100");
const otherGroup = chatContext("u1", "chat_-200");
const stranger = chatContext("u2", "chat_-100");

function seed(): MemoryDatabase {
  const database = new MemoryDatabase(":memory:");
  database.applyOperations({ context: dm, operations: [{ op: "add", kind: "fact", content: "사용자는 병원에 다닌다", importance: 0.9 }], startedAt: Date.now(), maxMemoriesPerUser: 200 });
  database.applyOperations({ context: group, operations: [
    { op: "add", kind: "preference", content: "사용자는 매운 음식을 못 먹는다", importance: 0.7 },
  ], startedAt: Date.now(), maxMemoriesPerUser: 200 });
  database.applyOperations({ context: stranger, operations: [
    { op: "add", kind: "request", content: "사용자는 짧은 답을 원한다", importance: 0.8 },
  ], startedAt: Date.now(), maxMemoriesPerUser: 200 });
  return database;
}

test("direct-chat memories stay in the direct chat while group memories stay isolated per user", () => {
  const database = seed();
  assert.deepEqual(database.listVisibleMemories(dm).map((memory) => memory.content).sort(), ["사용자는 매운 음식을 못 먹는다", "사용자는 병원에 다닌다"]);
  assert.deepEqual(database.listVisibleMemories(group).map((memory) => memory.content), ["사용자는 매운 음식을 못 먹는다"]);
  assert.deepEqual(database.listVisibleMemories(otherGroup), []);
  assert.deepEqual(database.listVisibleMemories(stranger).map((memory) => memory.content), ["사용자는 짧은 답을 원한다"]);
  database.close();
});

test("legacy shared room memories are purged when opening an existing database", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "planabot-legacy-room-"));
  const dbPath = path.join(dir, "memory.sqlite");
  try {
    const initial = new MemoryDatabase(dbPath);
    initial.applyOperations({ context: group, operations: [{ op: "add", kind: "fact", content: "사용자는 대전에 산다", importance: 0.8 }], startedAt: Date.now(), maxMemoriesPerUser: 200 });
    initial.close();
    const { DatabaseSync: Sqlite } = require("node:sqlite") as { DatabaseSync: new (file: string) => DatabaseSync; };
    const raw = new Sqlite(dbPath);
    raw.prepare("INSERT INTO memories (subject_user_id, chat_id, direct, kind, content, importance, created_at, updated_at) VALUES (NULL, 'chat_-100', 0, 'room', '이 방은 오염된 말투를 쓴다', 0.9, 1, 1)").run();
    raw.close();

    const reopened = new MemoryDatabase(dbPath);
    assert.deepEqual(reopened.listVisibleMemories(group).map((memory) => memory.content), ["사용자는 대전에 산다"]);
    assert.deepEqual(reopened.listVisibleMemories(stranger), []);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("operations only touch memories visible in the current chat", () => {
  const database = seed();
  const privateId = database.listVisibleMemories(dm).find((memory) => memory.content.includes("병원"))?.id ?? 0;
  assert.equal(database.forget(group, privateId), false);
  assert.equal(database.applyOperations({ context: stranger, operations: [{ op: "update", id: privateId, content: "변조" }], startedAt: Date.now(), maxMemoriesPerUser: 200 }), 0);
  assert.equal(database.forget(dm, privateId), true);
  database.close();
});

test("writes that started before a reset are discarded", () => {
  const database = seed();
  const startedAt = Date.now() - 1000;
  assert.equal(database.resetUser("u1"), true);
  assert.equal(database.applyOperations({ context: dm, operations: [{ op: "add", kind: "fact", content: "사용자는 늦게 저장된 기억이다", importance: 0.5 }], startedAt, maxMemoriesPerUser: 200 }), 0);
  assert.deepEqual(database.listVisibleMemories(dm), []);
  assert.equal(database.listVisibleMemories(stranger).length, 1);
  database.close();
});

test("a full reset also discards writes that were already in flight", () => {
  const database = seed();
  const startedAt = Date.now() - 1000;
  assert.equal(database.resetAll(), true);
  assert.equal(database.applyOperations({ context: group, operations: [{ op: "add", kind: "fact", content: "사용자는 늦게 저장된 기억이다", importance: 0.5 }], startedAt, maxMemoriesPerUser: 200 }), 0);
  assert.equal(database.applyOperations({ context: group, operations: [{ op: "add", kind: "fact", content: "사용자는 새 기억을 남겼다", importance: 0.5 }], startedAt: Date.now() + 1, maxMemoriesPerUser: 200 }), 1);
  database.close();
});

test("per-user cap keeps the most important memories", () => {
  const database = new MemoryDatabase(":memory:");
  database.applyOperations({ context: dm, operations: [0.2, 0.9, 0.5].map((importance) => ({ op: "add" as const, kind: "fact" as const, content: `사용자 기억 ${importance}`, importance })), startedAt: Date.now(), maxMemoriesPerUser: 2 });
  assert.deepEqual(database.listVisibleMemories(dm).map((memory) => memory.importance).sort(), [0.5, 0.9]);
  database.close();
});

test("conversation turns are deduplicated by request and trimmed", () => {
  const database = new MemoryDatabase(":memory:");
  const now = Date.now();
  const record = (requestId: string, at: number) => database.recordExchange({
    requestId, chatId: "chat_u1", conversationId: "chat_u1", maxTurns: 3, cutoffAt: now - 10_000,
    turns: [{ role: "user", text: `질문 ${requestId}`, at, ownerUserId: "u1" }, { role: "assistant", text: `답 ${requestId}`, at: at + 1, ownerUserId: "u1", wireMessages: [{ role: "assistant", content: "원문" }], epoch: 2 }],
  });
  assert.equal(record("a", now), true);
  assert.equal(record("a", now), false);
  assert.equal(record("b", now + 10), true);
  const turns = database.listConversationTurns("chat_u1", "chat_u1", now - 10_000);
  assert.deepEqual(turns.map((turn) => turn.text), ["답 a", "질문 b", "답 b"]);
  assert.deepEqual(turns.at(-1)?.wireMessages, [{ role: "assistant", content: "원문" }]);
  assert.equal(turns.at(-1)?.epoch, 2);
  assert.equal(database.resetUser("u1"), true);
  assert.deepEqual(database.listConversationTurns("chat_u1", "chat_u1", 0), []);
  database.close();
});

test("a direct-chat edit of a group memory moves it out of the group", () => {
  const database = seed();
  const shared = database.listVisibleMemories(dm).find((memory) => memory.content.includes("매운"));
  database.applyOperations({ context: dm, operations: [{ op: "update", id: shared?.id ?? 0, content: "사용자는 위염 때문에 매운 음식을 못 먹는다" }], startedAt: Date.now(), maxMemoriesPerUser: 200 });
  assert.deepEqual(database.listVisibleMemories(group), []);
  assert.ok(database.listVisibleMemories(dm).some((memory) => memory.content.includes("위염")));
  database.close();
});

test("group conversation recall filters to the requester and reset clears unowned personal turns", () => {
  const database = new MemoryDatabase(":memory:");
  const now = Date.now();
  database.recordExchange({
    chatId: "chat_-100", conversationId: "reply_9", maxTurns: 24, cutoffAt: 0,
    turns: [{ role: "user", text: "B 지시", at: now, ownerUserId: "u2" }, { role: "assistant", text: "B 답", at: now + 1, ownerUserId: "u2" }],
  });
  database.recordExchange({
    chatId: "chat_-100", conversationId: "reply_9", maxTurns: 24, cutoffAt: 0,
    turns: [{ role: "user", text: "A 질문", at: now + 2, ownerUserId: "u1" }, { role: "assistant", text: "A 답", at: now + 3, ownerUserId: "u1" }],
  });
  database.recordExchange({
    chatId: "chat_-100", conversationId: "chat_-100_user_u1", maxTurns: 24, cutoffAt: 0,
    turns: [{ role: "user", text: "레거시 질문", at: now + 4 }, { role: "assistant", text: "레거시 답", at: now + 5 }],
  });
  assert.deepEqual(database.listConversationTurns("chat_-100", "reply_9", 0, "u1").map((turn) => turn.text), ["A 질문", "A 답"]);
  assert.deepEqual(database.listConversationTurns("chat_-100", "reply_9", 0, "u2").map((turn) => turn.text), ["B 지시", "B 답"]);
  assert.equal(database.resetUser("u1"), true);
  assert.deepEqual(database.listConversationTurns("chat_-100", "chat_-100_user_u1", 0), []);
  assert.deepEqual(database.listConversationTurns("chat_-100", "reply_9", 0, "u2").map((turn) => turn.text), ["B 지시", "B 답"]);
  database.close();
});

test("old turns expire in every conversation and a reset keeps other people's turns", () => {
  const database = new MemoryDatabase(":memory:");
  const now = Date.now();
  const record = (conversationId: string, userId: string, text: string, at: number, cutoffAt: number, replyOwner?: string) => database.recordExchange({
    chatId: "chat_-100", conversationId, maxTurns: 24, cutoffAt,
    turns: [{ role: "user", text, at, ownerUserId: userId }, { role: "assistant", text: `답 ${text}`, at: at + 1, ...(replyOwner ? { ownerUserId: replyOwner } : {}) }],
  });
  record("idle", "u3", "오래된 질문", now - 20_000, 0, "u3");
  record("shared", "u2", "B 질문", now, now - 10_000, "u2");
  assert.deepEqual(database.listConversationTurns("chat_-100", "idle", 0), []);
  record("shared", "u1", "A 질문", now + 10, now - 10_000);
  record("shared", "u2", "B 두 번째", now + 20, now - 10_000, "u2");
  assert.equal(database.resetUser("u1"), true);
  assert.deepEqual(database.listConversationTurns("chat_-100", "shared", 0).map((turn) => turn.text), ["B 질문", "답 B 질문", "B 두 번째", "답 B 두 번째"]);
  database.close();
});
