import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("capture settings do not expose another tab's sharing state or identifiers", async () => {
  const event = { addListener() {} };
  const ctx = vm.createContext({
    browser: {
      storage: { local: { get: async () => ({}) }, onChanged: event },
      runtime: { onMessage: event },
      tabs: { onRemoved: event },
    },
    URL,
  });
  vm.runInContext(read("lib/domain.js"), ctx);
  vm.runInContext(read("background.js"), ctx);
  vm.runInContext('tabShareActive = true; tabShareTargetTabId = 42; tabShareLastError = "private error";', ctx);
  for (const [tabId, active] of [[42, true], [43, false], [null, false]]) {
    const settings = await vm.runInContext(`getSettings("example.test", ${JSON.stringify(tabId)})`, ctx);
    assert.deepEqual(Object.keys(settings.tabShare), ["active"]);
    assert.equal(settings.tabShare.active, active);
  }
  vm.runInContext("tabShareActive = false;", ctx);
  assert.equal((await vm.runInContext('getSettings("example.test", 42)', ctx)).tabShare.active, false);
});

test("page bridge shares only the local capture-active flag", () => {
  const source = read("content.js");
  const start = source.indexOf("function syncPageSettings(");
  const end = source.indexOf("function refreshKeyForSettings(", start);
  assert.ok(start >= 0 && end > start);
  const messages = [];
  const ctx = vm.createContext({
    settings: { volume: 200, useLimiter: true, debugEnabled: false,
      tabShare: { active: true, tabId: 42, lastError: "private error" } },
    shouldRunInFrame: () => true,
    usingTabCapture: false,
    postToPage: (type, payload) => messages.push({ type, payload }),
  });
  vm.runInContext(source.slice(start, end) + '\nsyncPageSettings("test");', ctx);
  assert.equal(messages.length, 1);
  assert.deepEqual(Object.keys(messages[0].payload.settings.tabShare), ["active"]);
  assert.equal(messages[0].payload.settings.tabShare.active, true);
});
