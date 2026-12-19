import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

function environment(initial = null) {
  const events = {}, session = initial ? {tabShareTarget:initial} : {};
  const calls = {created:0, localWrites:0, unmuted:[], removed:0};
  const base = "moz-extension://test/";
  const tabs = new Map([
    [42,{id:42,url:"https://example.test/video?private=1",title:"private title",windowId:1}],
    [43,{id:43,url:"https://other.test/",windowId:1}],
  ]);
  if (initial) tabs.set(90,{id:90,url:base+"capture/capture.html",windowId:9});
  const event = name => ({addListener(fn){events[name]=fn;}});
  const browser = {
    storage:{
      local:{get:async()=>({}),set:async()=>{calls.localWrites++;},remove:async()=>{calls.removed++;}},
      session:{get:async key=>({[key]:session[key]}),set:async value=>Object.assign(session,value),remove:async key=>{delete session[key];}},
      onChanged:event("storage")
    },
    runtime:{getURL:path=>base+path,onMessage:event("message"),onInstalled:event("installed"),onStartup:event("startup"),sendMessage:async()=>{}},
    tabs:{query:async query=>[...tabs.values()].filter(tab=>!query.url||tab.url===query.url),
      get:async id=>{if(!tabs.has(id))throw Error("missing");return tabs.get(id);},
      update:async(id,options)=>{if(options.muted===false)calls.unmuted.push(id);},
      onRemoved:event("tabRemoved"),onUpdated:event("tabUpdated")},
    windows:{create:async()=>{calls.created++;tabs.set(90,{id:90,url:base+"capture/capture.html",windowId:9});return{id:9};},
      update:async()=>{},onRemoved:event("windowRemoved")}
  };
  const ctx=vm.createContext({browser,URL,stopTabCapture:async()=>{},broadcastTabMessage:async()=>{}});
  vm.runInContext(read("lib/domain.js"),ctx);
  vm.runInContext(read("background.js"),ctx);
  const send=(action,fields={},page="popup/popup.html")=>events.message({action,...fields},{url:base+page});
  return {calls,events,session,tabs,send,ctx,settle:()=>vm.runInContext("shareOpenQueue",ctx)};
}

test("capture target uses session storage and cannot be silently retargeted",async()=>{
  const e=environment();
  assert.equal((await e.send("openTabShare",{tabId:42})).ok,true);
  assert.deepEqual(Object.keys(e.session.tabShareTarget).sort(),["active","hostname","tabId"]);
  assert.equal(e.session.tabShareTarget.hostname,"example.test");
  assert.equal(e.calls.localWrites,0);
  assert.equal(e.calls.unmuted.length,0);
  assert.equal((await e.send("openTabShare",{tabId:43})).ok,false);
  assert.equal(e.session.tabShareTarget.tabId,42);
  assert.equal(e.calls.created,1);
});

test("capture commands reject foreign senders and mismatched targets",async()=>{
  const e=environment();
  assert.equal((await e.events.message({action:"openTabShare",tabId:42},{url:"https://example.test/"})).ok,false);
  await e.send("openTabShare",{tabId:42});
  assert.equal((await e.events.message({action:"tabShareStarted",tabId:42},{url:"https://example.test/"})).ok,false);
  assert.equal((await e.send("tabShareStarted",{tabId:43},"capture/capture.html")).ok,false);
  assert.equal((await e.send("tabShareStarted",{tabId:42},"capture/capture.html")).ok,true);
  assert.equal(e.session.tabShareTarget.active,true);
  await e.send("tabShareStopped",{tabId:42},"capture/capture.html");
  assert.equal(e.session.tabShareTarget.active,false);
});

test("background restart restores valid binding and target navigation clears it",async()=>{
  const e=environment({tabId:42,hostname:"example.test",active:true});
  assert.equal((await e.send("getTabShareState")).active,true);
  e.tabs.get(42).url="https://other.test/";
  e.events.tabUpdated(42,{url:"https://other.test/"});
  await e.settle();
  assert.equal(e.session.tabShareTarget,undefined);
  assert.equal((await e.send("getTabShareState")).active,false);
});

test("legacy persistent target is removed on update",async()=>{
  const e=environment();
  e.events.installed();
  assert.equal(e.calls.removed,1);
});

test("Tab-Share opens with the exact source tab level and ignores foreign targets", async () => {
  const e = environment({tabId:42,hostname:"example.test",active:false});
  e.session["temporaryVolume:42"] = {hostname:"example.test",volume:145};
  const page = "capture/capture.html";
  const ask = (id, sender = page) => e.send("getTabShareSettings",{tabId:id},sender);
  assert.equal((await ask(42))?.volume,145);
  assert.equal(await ask(43),undefined);
  assert.equal(await ask(42, "popup/popup.html"),undefined);
  e.tabs.get(42).url = "https://other.test/";
  assert.equal(await ask(42),undefined);
});
