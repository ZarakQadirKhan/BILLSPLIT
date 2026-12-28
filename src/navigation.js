import {id} from '../shared/calculations.js';

// Browser history contains only an opaque entry key, stack key and position.
// The tab's private route table stores screen names and record IDs, scoped to
// the signed-in profile. Bill contents and dialog payloads never belong here.
export const home = { screen: 'overview' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const marker = 'paisayNavigation';

export function linkedRoute(hash, currentScreen = home) {
  const query = new URLSearchParams(hash.slice(1));
  const {overlay, ...base} = currentScreen;
  const route = query.get('bill') ? {screen:'bill', id:query.get('bill')} : base;
  if (query.get('profile')) return {...route, overlay:{type:'profile'}};
  if (query.get('offset')) return {...route, overlay:{type:'offsets',offsetId:query.get('offset')}};
  return query.get('bill') ? route : null;
}

export function createNavigation(win, owner, { display, save, restore }) {
  const history = win.history;
  const memory = new Map();
  const prefix = 'paisay-route:' + owner + ':';
  let current, generation = 0, active = true, correcting = false, pendingBack = false;
  function read(entry) {
    if (!entry?.key) return null;
    if (memory.has(entry.key)) return memory.get(entry.key);
    try { return JSON.parse(win.sessionStorage.getItem(prefix + entry.key)); }
    catch { return null; }
  }
  function write(route, entry, method, consumeLink = false) {
    memory.set(entry.key, route);
    try { win.sessionStorage.setItem(prefix + entry.key, JSON.stringify(route)); } catch { /* Memory still supports navigation in this tab. */ }
    const url = consumeLink || method==='pushState' ? win.location.pathname + win.location.search : win.location.href;
    history[method]({[marker]:entry}, '', url);
  }
  const existing = history.state?.[marker];
  const link = linkedRoute(win.location.hash);
  const remembered = read(existing);
  current = remembered ? existing : {stack:id(),key:id(),index:0};
  let route = link || remembered || home;
  write(route, current, 'replaceState', !!link);

  async function showRestored(target, entry, version) {
    const restored = await restore(target);
    if (!active || version !== generation) return;
    current = entry;
    route = restored.route;
    if (!same(route,target)) write(route,current,'replaceState');
    display(route, restored);
  }
  async function traverse() {
    pendingBack=false;
    let entry = history.state?.[marker];
    const hashRoute = linkedRoute(win.location.hash,route);
    // A fragment navigation has already created a native entry. Adopt that
    // entry, including its real distance from the editor for save rollback.
    if (hashRoute && (!entry || entry.key===current.key)) {
      entry = {stack:current.stack,key:id(),index:current.index+1};
      write(hashRoute,entry,'replaceState',true);
    }
    const target = read(entry);
    if (!target || entry.stack!==current.stack) {
      // This entry predates this profile or belongs to an earlier session.
      // Adopt only the physical entry. Never restore another profile's screen.
      ++generation;
      current={stack:id(),key:id(),index:0};
      route=home;
      correcting=false;
      write(route,current,'replaceState');
      display(route);
      return;
    }
    if (entry.key===current.key) {
      ++generation;
      correcting=false;
      return;
    }
    const version=++generation;
    if (correcting) {
      history.go(current.index-entry.index);
      return;
    }
    if (route.screen==='editor' && (target.screen!=='editor' || target.id!==route.id)) {
      const saved=await save();
      if (!active || version!==generation) return;
      if (!saved) {
        correcting=true;
        history.go(current.index-entry.index);
        return;
      }
    }
    await showRestored(target,entry,version);
  }
  function back(fallback=home) {
    if (correcting || pendingBack) return;
    if (current.index>0) {pendingBack=true;history.back();}
    else open(fallback,{replace:true});
  }
  async function open(next,{replace=false, skipSave=false, data}={}) {
    if (correcting || pendingBack || same(route,next)) return;
    if (history.state?.[marker]?.key!==current.key) return;
    const version=++generation;
    if (!skipSave && route.screen==='editor' && (next.screen!=='editor' || next.id!==route.id)) {
      const saved=await save();
      if (!active || version!==generation) return;
      if (!saved) {
        if (['navigation','activity'].includes(route.overlay?.type)) back();
        return;
      }
    }
    const {overlay,...underneath}=route;
    if (overlay && same(underneath,next) && current.index>0) {back(next);return;}
    // Choosing a destination consumes the menu entry, so Back skips the menu.
    // An offset breakdown is content: a bill opened from it should lead
    // back to that breakdown. Menus and creation forms are launchers.
    const replaceEntry=replace || (!!overlay && (overlay.type!=='offsets' || !!next.overlay));
    const entry=replaceEntry ? current : {stack:current.stack,key:id(),index:current.index+1};
    write(next,entry,replaceEntry?'replaceState':'pushState');
    current=entry;
    route=next;
    display(route,data);
  }
  win.addEventListener('popstate',traverse);
  // Older WebKit fragment changes can arrive as hashchange alone.
  const onHash=()=>{if(linkedRoute(win.location.hash))traverse();};
  win.addEventListener('hashchange',onHash);
  if (remembered || link) showRestored(route,current,generation);
  else display(route);
  return {
    get route(){return route;}, open, back,
    stop(){active=false;++generation;win.removeEventListener('popstate',traverse);win.removeEventListener('hashchange',onHash);}
  };
}
