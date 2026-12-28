import {join} from 'node:path';
import {homedir} from 'node:os';
import {inbound,allowed,phone,readMedia} from './inbound.js';
import {Queue} from './queue.js';
import {outboundReminder} from './reminder.js';
import {backend,gateway,step} from './worker.js';

const handled=(queued=false)=>({handled:true,queuedFinal:queued,counts:{final:Number(queued),block:0,tool:0}});
export default {
  id:'paisay-dou-relay',
  register(api){
    let queue,active,reminding;
    const state=process.env.OPENCLAW_STATE_DIR||join(homedir(),'.openclaw');
    const mediaRoot=join(state,'media','inbound');
    const queueDir=join(state,'paisay-dou-relay');
    const selected=sender=>!process.env.PD_RELAY_TEST_SENDER||process.env.PD_RELAY_TEST_SENDER.split(',').includes(phone(sender));
    api.on('before_agent_run',()=>({outcome:'block',reason:'dedicated-whatsapp-relay',message:'The relay is unavailable.'}));
    api.on('before_model_request',()=>{throw Error('Model requests are disabled on this relay.');});
    api.on('reply_dispatch',async(event,ctx)=>{
      const record=inbound(event,ctx.cfg);
      if(!record||!selected(record.meta.sender))return handled();
      try{
        let attachment;
        if(record.path&&!record.invalid){
          try{attachment=readMedia(record.path,mediaRoot);}catch{/* The staging worker checks again. */}
        }
        await ctx.turnAdoption?.adopt();
        ctx.turnAdoption?.assertCurrent();
        // The SDK can register the dispatch hook and background service in different
        // plugin instances. Both must use the same durable inbox.
        const inbox=queue??new Queue(queueDir);
        try{inbox.add(record,attachment);}finally{if(inbox!==queue)inbox.close();}
      }catch{
        let sent=false;
        try{sent=ctx.dispatcher.sendFinalReply({text:'Paisay Dou could not save this message. Please try again.'});}catch{}
        return handled(sent);
      }
      return handled();
    },{priority:10000});
    api.registerService({id:'paisay-dou-relay',apiVersion:2,start({scheduler,config}){
      const client=backend(process.env,fetch,scheduler.signal);
      queue=new Queue(queueDir);
      queue.recover();
      scheduler.schedule({id:'manual-reminders',delayMs:1000,everyMs:300000,run:()=>{
        if(reminding)return reminding;
        reminding=outboundReminder(queue,{api:client,transport:gateway,signal:scheduler.signal,
          permitted:n=>allowed(config,n)&&selected(n)}).catch(()=>api.logger.info('paisay-relay reminder check deferred')).finally(()=>{reminding=null;});
        return reminding;
      }});
      scheduler.schedule({id:'relay-worker',delayMs:0,everyMs:500,run:()=>active=step(queue,{
        api:client,transport:gateway,signal:scheduler.signal,mediaRoot,permitted:n=>allowed(config,n)&&selected(n),
        log:state=>api.logger.info('paisay-relay '+state)
      })});
    },async stop(){try{await Promise.all([active,reminding]);}finally{queue?.close();queue=null;}}});
  }
};
