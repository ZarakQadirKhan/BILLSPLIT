import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createNavigation,home} from '../src/navigation.js';

function fixture(t,url='https://paisay.test/',options={}) {
  const dom=new JSDOM('',{url}), win=dom.window;
  let shown, owner='local-user', nav;
  function start() {
    nav=createNavigation(win,owner,{
      display(route){shown=route;},
      async save(){return true;},
      async restore(route){return {route};},
      ...options
    });
  }
  start();
  t.after(()=>{nav.stop();win.close();});
  async function go(delta) {
    const event=new Promise(resolve=>win.addEventListener('popstate',resolve,{once:true}));
    win.history.go(delta);
    await event;
    await new Promise(resolve=>setImmediate(resolve));
    return shown;
  }
  return {win,get nav(){return nav;},get shown(){return shown;},go,
    reload(nextOwner=owner){nav.stop();owner=nextOwner;start();}};
}

test('activity selections consume their entry and Back and Forward retrace bills and outings',async t=>{
  const f=fixture(t), activity={type:'activity'};
  const bills={screen:'bills'},bill={screen:'bill',id:'dinner'},outings={screen:'outings'},outing={screen:'outing',id:'trip'};
  assert.equal(f.win.history.length,1);
  await f.nav.open({...home,overlay:activity});
  assert.deepEqual(await f.go(-1),home);
  assert.deepEqual(await f.go(1),{...home,overlay:activity});
  await f.nav.open(bills);
  await f.nav.open(bills);
  assert.equal(f.win.history.length,2);
  await f.nav.open(bill);
  assert.deepEqual(await f.go(-1),bills);
  assert.deepEqual(await f.go(-1),home);
  assert.deepEqual(await f.go(1),bills);
  assert.deepEqual(await f.go(1),bill);
  await f.go(-1);
  await f.nav.open({...bills,overlay:activity});
  await f.nav.open(outings);
  await f.nav.open(outing);
  assert.deepEqual(await f.go(-1),outings);
  assert.deepEqual(await f.go(-1),bills);
});

test('payments restore their selected tabs, including after reloading the current entry',async t=>{
  const f=fixture(t);
  for(const tab of ['owe','owed']){
    const payment={screen:'payments',tab};
    await f.nav.open(payment);
    assert.deepEqual(await f.go(-1),home);
    assert.deepEqual(await f.go(1),payment);
    const length=f.win.history.length;
    f.reload();await Promise.resolve();
    assert.equal(f.win.history.length,length);
    assert.deepEqual(f.shown,payment);
    await f.go(-1);
  }
});

test('direct links use the existing root and survive reload without leaking their identifiers into history',async t=>{
  for(const [hash,expected] of [
    ['bill=private-id',{screen:'bill',id:'private-id'}],
    ['offset=private-id',{...home,overlay:{type:'offsets',offsetId:'private-id'}}],
    ['profile=1',{...home,overlay:{type:'profile'}}]
  ]){
    const f=fixture(t,'https://paisay.test/?source=mail#'+hash);
    await Promise.resolve();
    const original=f.win.history.state;
    assert.deepEqual(f.shown,expected);
    assert.equal(f.win.history.length,1);
    assert.equal(f.win.location.href,'https://paisay.test/?source=mail');
    assert.doesNotMatch(JSON.stringify(original),/private-id|profile|offset|bill/);
    f.reload();await Promise.resolve();
    assert.deepEqual(f.shown,expected);
    assert.deepEqual(f.win.history.state,original);
    f.reload('another-user');await Promise.resolve();
    assert.deepEqual(f.shown,home);
  }
});

test('failed Back rolls back the actual history position without losing the forward branch',async t=>{
  let succeeds=true,saves=0;
  const f=fixture(t,undefined,{async save(){saves++;return succeeds;}});
  const editor={screen:'editor',id:'draft'},bill={screen:'bill',id:'receipt'};
  await f.nav.open(editor);
  await f.nav.open(bill);
  await f.go(-1);
  const entry=f.win.history.state, length=f.win.history.length;
  succeeds=false;
  const restored=new Promise(resolve=>{
    function listener(){if(f.win.history.state.paisayNavigation.key===entry.paisayNavigation.key){f.win.removeEventListener('popstate',listener);resolve();}}
    f.win.addEventListener('popstate',listener);
  });
  await f.go(-1);
  await restored;
  assert.deepEqual(f.shown,editor);
  assert.equal(f.win.history.length,length);
  assert.deepEqual(f.win.history.state,entry);
  succeeds=true;
  assert.deepEqual(await f.go(1),bill);
  assert.equal(saves,3);
});

test('same-document deep links adopt one entry and closing activity on the current destination retraces to it',async t=>{
  const f=fixture(t);
  const bills={screen:'bills'};
  await f.nav.open(bills);
  const event=new Promise(resolve=>f.win.addEventListener('hashchange',resolve,{once:true}));
  f.win.location.hash='offset=ledger-record';
  await event;
  await new Promise(resolve=>setImmediate(resolve));
  const breakdown={...bills,overlay:{type:'offsets',offsetId:'ledger-record'}};
  assert.deepEqual(f.shown,breakdown);
  assert.equal(f.win.history.length,3);
  assert.equal(f.win.location.hash,'');
  await f.nav.open({screen:'bill',id:'dinner'});
  assert.deepEqual(await f.go(-1),breakdown);
  assert.deepEqual(await f.go(-1),bills);

  await f.nav.open({...bills,overlay:{type:'activity'}});
  const closed=new Promise(resolve=>f.win.addEventListener('popstate',resolve,{once:true}));
  await f.nav.open(bills);
  await closed;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.shown,bills);
  assert.deepEqual(await f.go(-1),home);
});
