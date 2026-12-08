import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = process.env.SVB_TEST_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = fs.readFileSync(path.join(root,'page-hook.js'),'utf8');
const boost = fs.readFileSync(path.join(root,'page-boost.js'),'utf8');
function setup(host='www.tiktok.com') {
  const ctx=vm.createContext({console, setTimeout, clearTimeout, URL, host});
  vm.runInContext(`
  const messages=[], media=[], contexts=[], claims=new WeakMap();
  let suspendNew=false, fullMediaScans=0;
  class Target {
    constructor(){this.listeners=new Map()}
    addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,[]);this.listeners.get(type).push(fn)}
    removeEventListener(type,fn){this.listeners.set(type,(this.listeners.get(type)||[]).filter(f=>f!==fn))}
    emit(type,event={}){for(const fn of this.listeners.get(type)||[])fn({target:this,type,...event})}
  }
  class Element extends Target {closest(){return this} querySelector(){return null}}
  class HTMLMediaElement extends Element {
    static HAVE_NOTHING=0; static HAVE_METADATA=1; static HAVE_CURRENT_DATA=2;
    constructor({muted=false,ready=4,paused=false}={}){super();this._muted=muted;this._volume=.23;this.readyState=ready;this.paused=paused;this.isConnected=true;this.currentSrc='blob:https://'+host+'/same';this.tagName='VIDEO';this.attrs=new Map();this.classList={contains:()=>false};media.push(this)}
    get volume(){return this._volume} set volume(v){this._volume=v}
    get muted(){return this._muted} set muted(v){this._muted=v}
    getBoundingClientRect(){return {width:400,height:600}}
    hasAttribute(k){return this.attrs.has(k)} setAttribute(k,v){this.attrs.set(k,v)}
    play(){this.paused=false;return Promise.resolve()}
  }
  class HTMLButtonElement extends Element{}; class HTMLInputElement extends Element{};
  class AudioNode {constructor(context){this.context=context;this.connections=[]} connect(d){this.connections.push(d);return d} disconnect(){this.connections=[]}}
  class AudioDestinationNode extends AudioNode{}
  class AudioContext {
    constructor(){this.state=suspendNew?'suspended':'running';this.destination=new AudioDestinationNode(this);this.resumeCalls=0;this.closed=0;contexts.push(this)}
    createMediaElementSource(e){if(claims.has(e))throw Error('already claimed');const n=new AudioNode(this);claims.set(e,n);return n}
    createGain(){const n=new AudioNode(this);n.gain={value:1};return n}
    createDynamicsCompressor(){const n=new AudioNode(this);for(const k of ['threshold','knee','ratio','attack','release'])n[k]={value:0};return n}
    resume(){this.resumeCalls++;if(this.state==='running')return Promise.resolve();return new Promise(r=>this.release=()=>{this.state='running';r()})}
    close(){this.closed++;this.state='closed';return Promise.resolve()}
  }
  const document=new Target();document.documentElement={};document.querySelectorAll=q=>{fullMediaScans++; return q==='*'?[]:media.filter(e=>e.isConnected)};
  const history={pushState(){},replaceState(){}};
  const location={hostname:host,origin:'https://'+host,href:'https://'+host+'/feed',pathname:'/feed'};
  const window=globalThis;window.top=window;const windowEvents=new Target();window.addEventListener=windowEvents.addEventListener.bind(windowEvents);
  window.postMessage=m=>messages.push(m);class MutationObserver{constructor(fn){this.fn=fn}observe(){}};
  function config(volume=355){windowEvents.emit('message',{source:window,origin:location.origin,data:{source:'safe-volume-booster',type:'configure',reason:'settings-changed',settings:{volume,useLimiter:false}}})}
  function apply(){windowEvents.emit('message',{source:window,origin:location.origin,data:{source:'safe-volume-booster',type:'apply',reason:'spa-scan',allowConnect:true}})}
  function event(type,e){document.emit(type,{target:e})}
  function snapshot(){windowEvents.emit('message',{source:window,origin:location.origin,data:{source:'safe-volume-booster',type:'get-debug-snapshot'}});return messages.at(-1).snapshot}
  `,ctx);
  vm.runInContext(hook,ctx);vm.runInContext(boost,ctx);
  return {run:code=>vm.runInContext(code,ctx),flush:async()=>{for(let i=0;i<4;i++)await new Promise(r=>setImmediate(r))}};
}
{
 const t=setup();t.run('const v=new HTMLMediaElement({muted:true,ready:0}); config(); for(let i=0;i<20;i++)apply()');await t.flush();
 assert.equal(t.run('contexts.length'),0,'muted preloader must not claim or create contexts');
 t.run('v.readyState=4; event("playing",v); apply()');await t.flush();assert.equal(t.run('contexts.length'),0,'muted ready autoplay remains native');
 t.run('v.muted=false; event("volumechange",v); for(let i=0;i<20;i++)apply()');await t.flush();
 assert.equal(t.run('contexts.length'),1);assert.equal(t.run('claims.has(v)'),true);assert.equal(t.run('claims.get(v).connections.length'),1);
 assert.equal(t.run('messages.filter(m=>m.type==="apply-summary").length')<=6,true,'burst coalesced');
 console.log('PASS TikTok muted preloader, unmute and concurrent requests');
}
{
 const t=setup();t.run('suspendNew=true; const v=new HTMLMediaElement(); config(); for(let i=0;i<20;i++)apply()');await t.flush();
 assert.equal(t.run('contexts.length'),1);assert.equal(t.run('claims.has(v)'),false);assert.equal(t.run('contexts[0].resumeCalls'),1);
 assert.ok(t.run('messages.some(m=>m.type==="apply-summary")'),'pending resume must not block scans');
 t.run('contexts[0].release(); apply()');await t.flush();assert.equal(t.run('claims.has(v)'),true);
 console.log('PASS suspended context does not claim media or block scheduler');
}
{
 const t=setup('www.twitch.tv');t.run('const v=new HTMLMediaElement(); config(); for(let i=0;i<15;i++)apply()');await t.flush();
 assert.equal(t.run('contexts.length'),1);assert.equal(t.run('claims.has(v)'),true);
 t.run('const original=claims.get(v); const other=new AudioContext(); const n=new AudioNode(other); n.connect(other.destination); apply()');await t.flush();
 assert.equal(t.run('contexts[0].closed'),0);assert.equal(t.run('claims.get(v)===original'),true);assert.equal(t.run('original.connections.length'),1);
 t.run('v.isConnected=false; apply()');await t.flush();t.run('v.isConnected=true; config(200)');await t.flush();
 assert.equal(t.run('contexts[0].closed'),0);assert.equal(t.run('claims.get(v)===original'),true);
 assert.ok(Math.abs(t.run('snapshot().media[0].gain')-.46)<1e-8);
 console.log('PASS MES survives destination hook takeover and SPA detach/reinsert');
}
{
 const t=setup('www.twitch.tv');t.run('suspendNew=true; const v=new HTMLMediaElement(); config(); for(let i=0;i<20;i++)apply()');await t.flush();
 assert.equal(t.run('contexts.length'),1);assert.equal(t.run('claims.has(v)'),false);assert.equal(t.run('contexts[0].resumeCalls'),1);
 t.run('contexts[0].release(); apply()');await t.flush();assert.equal(t.run('claims.has(v)'),true);
 console.log('PASS fallback route also waits without blocking or duplicate contexts');
}

{
 const t=setup('www.tiktok.com');
 t.run('const v=new HTMLMediaElement(); config(100); for(let i=0;i<20;i++){ apply(); event("playing",v); }');
 await t.flush();
 assert.equal(t.run('fullMediaScans'),0,'neutral new pages must not scan media or create a graph');
 assert.equal(t.run('contexts.length'),0);
 t.run('config(200)');
 await t.flush();
 assert.equal(t.run('claims.has(v)'),true,'the user can still boost on an already-open page');
 t.run('config(100)');
 await t.flush();
 assert.equal(t.run('v.volume'),.23,'reset keeps original player volume');
 console.log('PASS neutral startup skips scans; enable and reset still route audio');
}
