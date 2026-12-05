import {guestName} from '../shared/guests.js';
export const guestProfile = ({id,name}) => ({id,name,guest:true,claimed:false});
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
  return guestProfile(row);
}
