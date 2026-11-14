import { offsetAllocations, pairKey } from '../shared/offsets.js';

async function visibleBills(db,userId) {
  const outings=await db.many('outings',{members:userId});
  return db.many('bills',{status:'published',$or:[{creator_id:userId},{participants:userId},{'data.outingId':{$in:outings.map(o=>o.id)}}]});
}
export function mountOffsetRoutes(api,db) {
  api.get('/offsets',async(req,res)=>{
    const page=await db.transaction(async()=>{
      const bills=await visibleBills(db,req.user.id),ids=bills.map(b=>b.id);
      const filter={$and:[{$or:[{user_a_id:req.user.id},{user_b_id:req.user.id}]},
        {a_to_b_allocations:{$not:{$elemMatch:{billId:{$nin:ids}}}}},
        {b_to_a_allocations:{$not:{$elemMatch:{billId:{$nin:ids}}}}}]};
      if(req.query.friend)filter.pair_key=pairKey(req.user.id,String(req.query.friend));
      if(req.query.debt)filter.$and.push({$or:[{'a_to_b_allocations.debtId':String(req.query.debt)},{'b_to_a_allocations.debtId':String(req.query.debt)}]});
      if(req.query.before){
        let cursor;try{cursor=JSON.parse(Buffer.from(String(req.query.before),'base64url').toString());}catch{}
        if(!Array.isArray(cursor)||cursor.length!==2||!Number.isFinite(Date.parse(cursor[0]))||typeof cursor[1]!=='string'||cursor[1].length>100)return {error:true};
        filter.$and.push({$or:[{created_at:{$lt:cursor[0]}},{created_at:cursor[0],id:{$lt:cursor[1]}}]});
      }
      const rows=await db.many('mutual_offsets',filter,{sort:{created_at:-1,id:-1},limit:21});
      const items=rows.slice(0,20).map(row=>({...row,billTitles:Object.fromEntries(offsetAllocations(row).map(a=>[a.billId,bills.find(b=>b.id===a.billId)?.data.title||'Shared bill']))}));
      return {items,nextCursor:rows.length>20?Buffer.from(JSON.stringify([items.at(-1).created_at,items.at(-1).id])).toString('base64url'):null};
    });
    if(page.error)return res.status(400).json({error:'Invalid history cursor.'});res.json(page);
  });
  api.get('/offsets/:id',async(req,res)=>{
    const row=await db.transaction(async()=>{
      const row=await db.one('mutual_offsets',{id:req.params.id,$or:[{user_a_id:req.user.id},{user_b_id:req.user.id}]});
      if(!row)return null;
      const bills=await visibleBills(db,req.user.id);
      if(offsetAllocations(row).some(a=>!bills.some(b=>b.id===a.billId)))return null;
      return {...row,billTitles:Object.fromEntries(offsetAllocations(row).map(a=>[a.billId,bills.find(b=>b.id===a.billId).data.title]))};
    });
    if(!row)return res.status(404).json({error:'Settlement not found.'});res.json(row);
  });
}
