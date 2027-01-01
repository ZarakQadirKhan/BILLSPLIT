import {randomUUID} from 'node:crypto';
import {calculate,money} from '../shared/calculations.js';
import {isGuestId} from '../shared/guests.js';
import {assignedQuantity} from '../shared/allocations.js';

export const ready=bill=>bill.items.length>0&&bill.items.every(i=>Math.abs(i.quantity-assignedQuantity(i))<=1e-6);
export const locked=(row,user)=>row.claimed_by?.includes(user);
export function ownItems(data,user){
  return data.items.flatMap(item=>{
    const quantity=item.allocations.find(a=>a.personId===user)?.quantity;
    return quantity?[{name:item.name,quantity}]:[];
  });
}
export function receipt(data,user){
  return {title:data.title,share:calculate(data).shares[user],selected:ownItems(data,user),confirmed:true};
}

// Called in the same transaction as the bill write. Only transitions to
// complete enqueue a notification, including after an assignment is reopened.
export async function assignmentEvents(db,row,data,actor,clock=()=>new Date(),{starting=false,publishing=false}={}){
  const events=[];
  function add(user,message,notify=true){
    events.push({id:randomUUID(),bill_id:row.id,user_id:user,message,created_at:clock().toISOString(),
      is_read:!notify,...notify?{category:'bills'}:{}});
  }
  if(!publishing&&ready(data)&&!ready(row.data))
    add(row.creator_id,data.title+' · All items assigned. Review and finalize.');
  if(actor===row.creator_id||starting){
    const before=starting?[]:row.data.participants;
    const previous=starting?{}:calculate(row.data).shares;
    const current=calculate(data).shares;
    for(const user of new Set([...before,...data.participants])){
      if(isGuestId(user)||user===row.creator_id)continue;
      if(!before.includes(user)){
        if(!publishing)add(user,data.title+' · Choose your items.');
      }else if(!data.participants.includes(user)){
        add(user,row.data.title+' · The creator removed you from this split.');
      }else if(JSON.stringify(ownItems(row.data,user))!==JSON.stringify(ownItems(data,user))||
          previous[user].total!==current[user].total){
        add(user,data.title+' · The creator updated your share from '+money(previous[user].total)+' to '+money(current[user].total)+'.');
      }
    }
  }
  if(!starting){
    // Keep an assignment history without pushing every claim to the creator.
    const changes=[];
    for(const user of new Set([...row.data.participants,...data.participants])){
      const before=ownItems(row.data,user),after=ownItems(data,user);
      if(row.data.participants.includes(user)!==data.participants.includes(user)||JSON.stringify(before)!==JSON.stringify(after))changes.push({user,before,after});
    }
    if(changes.length) add(row.creator_id,data.title+' · '+(actor===row.creator_id?'You updated assignments':'Items claimed'),false);
    if(changes.length)events.at(-1).assignmentChanges=changes;
  }
  if(events.length)await db.insertMany('events',events);
}

export async function commitSelection(db,row,data,user,clock){
  const write=await db.update('bills',{id:row.id,status:'draft',version:row.version,claimed_by:{$ne:user}},
    {$set:{data},$addToSet:{claimed_by:user},$inc:{version:1}});
  if(!write.matchedCount)throw Object.assign(Error('This selection has changed. Refresh to review it.'),{status:409});
  await assignmentEvents(db,row,data,user,clock);
}
