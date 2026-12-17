import {guestName,isGuestId} from '../shared/guests.js';
export const guestProfile = ({id,name}) => ({id,name,guest:true,claimed:false});
export const activeGuests = {removed_at:{$exists:false}};

export async function deleteGuest(db,owner,id){
  const removed=await db.update('guests',{id,owner_id:owner,...activeGuests},{$set:{removed_at:new Date()}});
  if(!removed.matchedCount&&!await db.one('guests',{id,owner_id:owner}))
    throw Object.assign(Error('Guest unavailable.'),{status:404});
}

// Serialize adding guests to a bill with removal from the guest list.
export async function lockNewBillGuests(db,owner,audience,previous=[]){
  const ids=audience.filter(id=>isGuestId(id)&&!previous.includes(id));
  if(!ids.length)return;
  const rows=await db.updateMany('guests',{id:{$in:ids},owner_id:owner,...activeGuests},{$inc:{bill_revision:1}});
  if(rows.matchedCount!==ids.length)
    throw Object.assign(Error('A guest is no longer available. Remove them from this bill or choose another guest.'),{status:409,category:'friend_changed'});
}

export async function saveGuest(db, owner, input) {
  const id=input?.id;
  if(typeof id!=='string'||!/^guest-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw Object.assign(Error('Invalid guest ID.'),{status:400});
  let name;
  try { name=guestName(input.name); } catch(e){throw Object.assign(e,{status:400});}
  // Same ID and payload can be replayed after a lost response.
  await db.update('guests',{id},{$setOnInsert:{id,owner_id:owner,name,created_at:new Date()}},{upsert:true});
  const row=await db.one('guests',{id});
  if(row.owner_id!==owner||row.name!==name)throw Object.assign(Error('This guest ID is unavailable.'),{status:409});
  return row.removed_at?{...guestProfile(row),removed:true}:guestProfile(row);
}
