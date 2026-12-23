import test from "node:test";
import assert from "node:assert/strict";
import {
  fitAliceText,
  safeHistory,
  safeMemory,
  isSearchIntent,
  searchPlan,
  extractSaveCommand,
  handleMemoryCommand
} from "../api/index.js";

const byteLength = value => new TextEncoder().encode(value).length;

test("fitAliceText respects Alice's 1024-character response limit", () => {
  const output = fitAliceText("слово ".repeat(300));
  assert.ok(output.length <= 1024);
});

test("safeHistory keeps a compact state below 1 KB", () => {
  const history = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 ? "model" : "user",
    text: "Очень длинное сообщение для проверки размера состояния. ".repeat(15)
  }));
  const safe = safeHistory(history);
  assert.ok(safe.length <= 4);
  assert.ok(byteLength(JSON.stringify({ history: safe })) <= 900);
});

test("safeMemory fits the Yandex state limit", () => {
  const safe = safeMemory(Array.from({ length: 20 }, (_, i) => `Факт номер ${i}: ` + "я люблю полезные ответы. ".repeat(6)));
  assert.ok(byteLength(JSON.stringify({ memory: safe })) <= 900);
});

test("search intent recognises current and recommendation queries", () => {
  assert.equal(isSearchIntent("Какие сегодня главные новости?"), true);
  assert.equal(isSearchIntent("Сравни лучшие OLED-мониторы 2026 года"), true);
  assert.equal(isSearchIntent("Сколько стоит TCL 27P3A сейчас?"), true);
  assert.equal(isSearchIntent("Почему небо голубое?"), false);
});

test("save memory command extracts the requested fact", () => {
  assert.equal(extractSaveCommand("Запомни, что я предпочитаю короткие ответы"), "я предпочитаю короткие ответы");
});

test("memory can be saved, listed, selectively removed and cleared", () => {
  const saved = handleMemoryCommand("Запомни, что моя машина — Range Rover Evoque", []);
  assert.equal(saved.handled, true);
  assert.deepEqual(saved.update.memory, ["моя машина — Range Rover Evoque"]);

  const listed = handleMemoryCommand("Что ты обо мне помнишь?", saved.update.memory);
  assert.match(listed.text, /Range Rover Evoque/);

  const forgotten = handleMemoryCommand("Забудь Range Rover Evoque", saved.update.memory);
  assert.deepEqual(forgotten.update.memory, []);

  const cleared = handleMemoryCommand("Очисти память", ["факт 1"]);
  assert.deepEqual(cleared.update, { memory: null });
});

test("webhook returns user_state_update for explicit save requests", async () => {
  const { default: handler } = await import("../api/index.js");
  const req = { method: "POST", body: { request: { command: "Запомни, что я люблю развёрнутые объяснения" }, state: {} } };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.payload = value; return this; },
    setHeader() {}
  };
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.payload.user_state_update.memory, ["я люблю развёрнутые объяснения"]);
  assert.match(res.payload.response.text, /запомнила/i);
});

test("release questions trigger a current search and retain the prior show title", () => {
  const prior = [{ role: "user", text: "Когда выйдет третий сезон сериала Paradise?" }, { role: "model", text: "26 апреля 2027 года" }];
  assert.equal(searchPlan(prior[0].text).needed, true);
  assert.equal(searchPlan(prior[0].text).requireCurrentEvidence, true);
  const plan = searchPlan("А второй сезон вышел и когда?", prior);
  assert.equal(plan.needed, true);
  assert.equal(plan.requireCurrentEvidence, true);
  assert.match(plan.query, /второй сезон/i);
  assert.match(plan.query, /Paradise/i);
  assert.doesNotMatch(plan.query, /третий сезон/i);
  const short = searchPlan("А второй?", prior);
  assert.equal(short.needed, true);
  assert.match(short.query, /Paradise/i);
  assert.equal(searchPlan("Сколько будет два плюс два?").needed, false);
});

test("release-date query without web evidence does not hallucinate an answer", async () => {
  const { default: handler } = await import("../api/index.js");
  const saved = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  try {
    const req = { method: "POST", body: { request: { command: "Когда выйдет третий сезон сериала Paradise?" }, state: {} } };
    const res = { status(code) { this.statusCode = code; return this; }, json(value) { this.payload = value; return this; } };
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.match(res.payload.response.text, /Не удалось проверить актуальную дату/);
    assert.equal(res.payload.response.end_session, false);
  } finally {
    if (saved !== undefined) process.env.TAVILY_API_KEY = saved;
  }
});
