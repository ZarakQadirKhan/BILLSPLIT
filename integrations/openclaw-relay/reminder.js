// Cross the Gateway send boundary at most once per backend-authorized handoff.
// A failed result POST is replayable. Its message is never sent again.
export async function outboundReminder(queue,{api,transport,permitted,signal}){
  const pending=queue.reminderResult();
  if(pending){
    await api.reminder('result',pending);
    queue.forgetReminder(pending.id);
  }
  const {job}=await api.reminder('next');
  if(!job||!await transport.ready(signal))return;
  const packet=await api.reminder('take',{id:job});
  if(packet.done)return;
  if(!/^[a-f0-9]{64}$/.test(job)||packet.id!==job||typeof packet.receipt!=='string')throw Error('Invalid reminder handoff');
  if(!queue.reserveReminder(job,packet.receipt))return;
  let status='failed',outbound=null;
  if(/^\+[1-9]\d{6,14}$/.test(packet.to)&&permitted(packet.to)&&typeof packet.text==='string'&&
      packet.text.length>0&&packet.text.length<=3500&&Number.isFinite(packet.validUntil)&&Date.now()<=packet.validUntil&&!signal?.aborted){
    try{
      outbound=await transport.send({accountId:'default',conversationId:packet.to},packet.text,'reminder-'+job,signal);
      if(typeof outbound==='string'&&outbound.length>0&&outbound.length<=300)status='accepted';
      else {outbound=null;status='uncertain';}
    }catch(e){status=e.code==='ENOENT'?'failed':'uncertain';}
  }
  queue.finishReminder(job,status,outbound);
  await api.reminder('result',{id:job,receipt:packet.receipt,status,outboundId:outbound});
  queue.forgetReminder(job);
}
