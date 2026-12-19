import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));

// Run the actual popup and background in separate lifetimes. Closing a popup
// drops its pending timers, while messages already sent keep running.
function environment() {
  const local = { globalVolume: 110, domains: {} }, session = {};
  const tabs = [{ id: 1, url: "https://www.one.test/a" }, { id: 2, url: "https://two.test/" }];
  const events = {}, sent = [], writes = [], pending = new Set();
  const event = name => ({ addListener(fn) { events[name] = fn; } });
  const area = (data, name) => ({
    async get(keys) {
      const fields = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(fields.filter(key => key in data).map(key => [key, data[key]])));
    },
    async set(values) {
      await tick();
      const changes = {};
      for (const [k,v] of Object.entries(values)) changes[k] = { oldValue: data[k], newValue: v };
      Object.assign(data, structuredClone(values));
      if (name === "local") writes.push(values);
      events.storage(changes, name);
    },
    async remove(key) { delete data[key]; }
  });
  const browser = {
    storage: { local: area(local,"local"), session: area(session,"session"), onChanged: event("storage") },
    tabs: { query: async () => tabs, get: async id => tabs.find(tab => tab.id === id),
      sendMessage: async () => 1, onUpdated: event("updated"), onRemoved: event("removed") },
    runtime: { getURL: path => "moz-extension://test/" + path, onMessage: event("message") }
  };
  const ctx = vm.createContext({ browser, URL, setTimeout, clearTimeout,
    broadcastTabMessage: async (id, message) => { sent.push({ id, settings: message.settings }); } });
  for (const path of ["lib/domain.js", "background.js"]) vm.runInContext(read(path), ctx, {filename: path});
  const send = (message, url = browser.runtime.getURL("popup/popup.html")) => {
    const result = Promise.resolve(events.message(structuredClone(message), {url}));
    pending.add(result);
    result.then(() => pending.delete(result), () => pending.delete(result));
    return result;
  };
  async function settle() {
    for (let i=0; i<5; i++) {
      await tick();
      await Promise.all([...pending]);
    }
  }
  async function popup(index = 0) {
    const fields = new Map(), timers = new Set();
    function field(id) {
      if (!fields.has(id)) fields.set(id, {
        checked:false, value:"100", min:"0", max:"500", dataset:{}, listeners:{},
        addEventListener(type, fn) { this.listeners[type] = fn; }
      });
      return fields.get(id);
    }
    const document = { body:{dataset:{}}, querySelector: () => null, querySelectorAll: () => [],
      getElementById: id => ["volume-presets","domain-volume-list","preset-form"].includes(id) ? null : field(id) };
    const popupApi = { ...browser, runtime:{...browser.runtime, sendMessage:send},
      tabs:{...browser.tabs, query:async () => [structuredClone(tabs[index])]} };
    const view = vm.createContext({ document, browser:popupApi, URL, setDebugEnabled() {},
      window:{setInterval(){}}, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout:fn => timers.delete(fn) });
    for (const path of ["lib/domain.js","popup/popup.js"]) vm.runInContext(read(path), view, {filename:path});
    await settle();
    return {
      field, close: () => timers.clear(),
      slide(value) { const el=field("volume"); el.value=String(value); el.listeners.input({target:el}); },
      toggle(id, checked) { const el=field(id); el.checked=checked; el.listeners.change({target:el}); },
      async flush() {
        await settle();
        for (const fn of timers) await fn();
        timers.clear();
        await settle();
      }
    };
  }
  return { local, session, tabs, events, writes, sent, send, settle, popup };
}

test("closing the popup after a drag saves the last value once and only updates matching tabs", async () => {
  const e = environment();
  const p = await e.popup();
  for (let value=120; value<=210; value+=5) p.slide(value);
  p.close();
  await e.settle();
  assert.equal(e.local.domains["one.test"]?.volume, 210);
  assert.equal(e.writes.length, 1);
  assert.deepEqual(e.sent.map(item => item.id), [1]);
  assert.equal(e.sent[0].settings.volume, 210);
});

test("a domain drag followed immediately by the global switch cannot rewrite the global level", async () => {
  const e = environment();
  const p = await e.popup();
  p.slide(190);
  p.toggle("use-global", true);
  await p.flush();
  assert.equal(e.local.globalVolume,110);
  assert.deepEqual(e.local.domains["one.test"], {volume:190,useGlobal:true});
  assert.equal(p.field("volume").value,"110");
  p.toggle("use-global", false);
  await p.flush();
  assert.equal(p.field("volume").value,"190");
});

test("switching off a temporary level never leaks its pending value into saved domains", async () => {
  const e = environment();
  e.local.domains["one.test"] = {volume:140,useGlobal:false};
  e.session["temporaryVolume:1"] = {hostname:"one.test",volume:160};
  const p = await e.popup();
  p.slide(0);
  p.toggle("temporary-volume", false);
  await p.flush();
  assert.equal(e.session["temporaryVolume:1"], undefined);
  assert.equal(e.local.domains["one.test"].volume,140);
  assert.equal(p.field("volume").value,"140");
});

test("two windows saving their own domains preserve both edits", async () => {
  const e = environment();
  const a = await e.popup(0), b = await e.popup(1);
  a.slide(125);
  b.slide(170);
  await Promise.all([a.flush(), b.flush()]);
  assert.deepEqual(e.local.domains, {
    "one.test":{volume:125,useGlobal:false}, "two.test":{volume:170,useGlobal:false}
  });
});

test("a pending edit cannot follow a tab across a domain change", async () => {
  const e = environment();
  const p = await e.popup();
  p.slide(230);
  e.tabs[0].url = "https://other.test/";
  await p.flush();
  assert.deepEqual(e.local.domains,{});
  assert.equal(e.local.globalVolume,110);
});
