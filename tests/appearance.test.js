import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

test("Appearance defaults to dark and respects saved choices before React mounts", () => {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  function start(pref, darkSystem = true) {
    const dom = new JSDOM(page, {
      url: "https://example.test",
      runScripts: "outside-only",
    });
    const { window } = dom;
    const media = new window.EventTarget();
    media.matches = darkSystem;
    window.matchMedia = () => media;
    if (pref) window.localStorage.setItem("paisay-appearance", pref);
    window.eval(window.document.querySelector("script").textContent);
    return { window, media, root: window.document.documentElement };
  }
  const first = start(null, false);
  assert.equal(first.root.dataset.appearance, "dark");
  assert.equal(first.root.dataset.theme, "dark");
  first.window.close();
  const { window, media, root } = start("system");
  assert.equal(root.dataset.theme, "dark");
  media.matches = false;
  media.dispatchEvent(new window.Event("change"));
  assert.equal(root.dataset.theme, "light");
  window.dispatchEvent(
    new window.CustomEvent("paisay-appearance", { detail: "dark" }),
  );
  media.dispatchEvent(new window.Event("change"));
  assert.equal(root.dataset.theme, "dark");
  const reload = start("light");
  assert.equal(reload.root.dataset.theme, "light");
  window.close();
  reload.window.close();
});

test('startup overlaps a one-use session request with animation, and allows early dismissal',async()=>{
  const page=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  for(const mode of ['normal','skip','reduced','slow','stalled']){
    const {window:w}=new JSDOM(page,{url:'https://example.test',runScripts:'outside-only'});
    const media=new w.EventTarget();
    media.matches=mode==='reduced';
    w.matchMedia=()=>media;
    w.localStorage.setItem('tab-together-session','sample');
    w.AbortSignal=AbortSignal;
    const calls=[],timers=[];
    let resolve;
    const response=new Promise(r=>{resolve=r;});
    w.fetch=(...args)=>{calls.push(args);return response;};
    w.requestAnimationFrame=fn=>fn();
    w.setTimeout=(fn,ms)=>timers.push({fn,ms});
    const [init,launch]=w.document.querySelectorAll('script:not([type])');
    w.eval(init.textContent);
    assert.equal(calls.length,1);
    assert.equal(calls[0][0],'/api/state');
    assert.equal(calls[0][1].cache,'no-store');
    const pending=w.takeLaunchState(mode==='skip'?'new-session':'sample');
    if(mode==='skip')assert.equal(pending,undefined);
    if(mode==='normal'){
      resolve('response');
      assert.equal(await pending,'response');
    }
    assert.equal(w.takeLaunchState,undefined);
    w.eval(launch.textContent);
    w.dispatchEvent(new w.Event('paisay-ready'));
    if(mode!=='reduced'){
      assert.ok(w.document.querySelector('#root[inert]'));
      if(mode==='skip')w.document.querySelector('#launch').click();
      else {
        timers.find(t=>t.ms===3000).fn();
        if(mode==='slow'||mode==='stalled'){
          assert.ok(w.document.querySelector('#root[inert]'));
          if(mode==='slow'){resolve('response');await pending;}
          else timers.find(t=>t.ms===5000).fn();
        }
      }
    }
    assert.equal(w.document.querySelector('#root[inert]'),null);
    assert.equal(w.document.documentElement.hasAttribute('data-launch'),false);
    w.close();
  }
});
