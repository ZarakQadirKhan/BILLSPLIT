import {useCallback,useLayoutEffect,useRef,useState} from 'react';
import {id,newBill,newRideBill} from '../shared/calculations.js';
import {deviceDrafts} from './drafts.js';
import {createNavigation,home} from './navigation.js';

export function useAppNavigation(state,flushEditor,setError) {
  const userId=state?.user?.id;
  const latest=useRef(state);latest.current=state;
  const controller=useRef(null), currentEditor=useRef(null);
  const transient=useRef(null), pendingModal=useRef(null);
  const [screen,setScreen]=useState({route:home,editor:null,modal:null});
  function freshBill(route){
    const {user,people,outings=[]}=latest.current;
    const group=outings.find(o=>o.id===route.outingId);
    const base=route.kind==='ride'?{...newRideBill(user.id),title:''}:{...newBill(user.id),entryMode:route.kind==='manual'?'manual':'choose'};
    return {...base,_localDraftId:route.id,outingId:group?.id||null,
      participants:route.kind==='ride' ? base.participants
        : people.filter(p=>p.claimed&&(!group||group.members.includes(p.id))).map(p=>p.id)};
  }

  const closeOverlay=useCallback(()=>{
    const nav=controller.current;
    if(nav?.route.overlay){
      const {overlay,...base}=nav.route;
      nav.back(base);
    }
  },[]);
  function openModal(value) {
    const nav=controller.current;
    if (!nav) {pendingModal.current=value;return;}
    if (!value) {closeOverlay();return;}
    let overlay;
    switch(value.type) {
      case 'navigation': case 'profile': case 'createOuting': case 'addFriend':
        overlay={type:value.type};break;
      case 'offsets':
        overlay={type:'offsets'};
        for(const field of ['offsetId','debt','friend']) if(value[field]) overlay[field]=value[field];
        break;
      case 'billType':
        overlay={type:'billType',outingId:value.outingId || null};break;
      default:
        // Payment forms, invitation links, recovery codes and scan consent
        // exist only while open. Forward must never replay a completed action.
        overlay={type:'transient',id:id()};
        transient.current={id:overlay.id,value};
    }
    nav.open({...nav.route,overlay});
  }
  useLayoutEffect(()=>{
    if (!userId) {currentEditor.current=null;transient.current=null;setScreen({route:home,editor:null,modal:null});return;}
    function display(route,data) {
      const editor=route.screen==='editor' ? data?.editor || currentEditor.current : null;
      const modal=route.overlay?.type==='transient' ? transient.current?.value : route.overlay;
      if (route.overlay?.type!=='transient') transient.current=null;
      currentEditor.current=editor;
      setScreen({route,editor,modal:modal || null,voice:data?.voice});
    }
    const nav=createNavigation(window,userId,{
      display,
      async save() {
        try {await flushEditor.current?.();return true;}
        catch {setError('Could not save this draft. Free device storage and try again.');return false;}
      },
      async restore(route) {
        if(route.screen==='assistant')return {route:home};
        if (route.overlay?.type==='transient' && route.overlay.id!==transient.current?.id) {
          const {overlay,...base}=route;route=base;
        }
        if (route.screen!=='editor') return {route};
        if (currentEditor.current?._localDraftId===route.id) return {route,editor:currentEditor.current};
        const local=(await deviceDrafts(userId)).find(d=>d.id===route.id);
        const remote=latest.current.bills.find(b=>b.id===(local?.bill.id || route.id));
        if(remote?.status==='published')return {route:{screen:'bill',id:remote.id}};
        let editor=local?.bill || (remote?.status==='draft' ? {...remote,_localDraftId:route.id} : null);
        if(editor&&!editor.id&&remote?.creatorId===userId)editor={...editor,id:remote.id,version:1};
        if(editor)return {route,editor};
        if(route.fresh)return {route,editor:freshBill(route)};
        return {route:home};
      }
    });
    controller.current=nav;
    if(pendingModal.current){const pending=pendingModal.current;pendingModal.current=null;openModal(pending);}
    return ()=>{nav.stop();controller.current=null;currentEditor.current=null;transient.current=null;};
  },[userId,flushEditor,setError]);

  function openEditor(value,{replace=false,voice}={}) {
    const editor={...value,_localDraftId:value._localDraftId || value.id || id()};
    controller.current?.open({screen:'editor',id:editor._localDraftId},{replace,data:{editor,voice}});
  }
  return {...screen,openModal,closeOverlay,openEditor,
    openFreshEditor(kind,outingId){
      const route={screen:'editor',id:id(),fresh:true,kind,...outingId?{outingId}:{}};
      controller.current?.open(route,{data:{editor:freshBill(route)}});
    },
    open:(route,options)=>controller.current?.open(route,options),
    back:(fallback)=>controller.current?.back(fallback)};
}
