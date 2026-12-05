import {randomUUID} from 'node:crypto';
import {MongoClient} from 'mongodb';

const [operation,selector,value]=process.argv.slice(2);
if(!['grant','revoke'].includes(operation)||!value||
   !(selector==='--verified-email'||operation==='revoke'&&selector==='--id')||!process.env.MONGODB_DB||!process.env.MONGODB_URI)
  throw Error('Set MONGODB_DB and MONGODB_URI. Use grant|revoke --verified-email ADDRESS, or revoke --id PROFILE_ID.');
const client=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:8000});
try{
  const db=client.db(process.env.MONGODB_DB);
  const profile=await client.withSession(session=>session.withTransaction(async()=>{
    const filter=selector==='--id'?{id:value}:{email:value.trim().toLowerCase(),email_verified:true,claimed:true};
    const matches=await db.collection('users').find(filter,{session,projection:{id:1,_id:0},limit:2}).toArray();
    if(matches.length!==1)throw Object.assign(Error('Expected exactly one matching profile.'),{lookup:true});
    const {id}=matches[0];
    await db.collection('users').updateOne({...filter,id},{$set:{is_admin:operation==='grant'}},{session});
    await db.collection('admin_audit').insertOne({id:randomUUID(),at:new Date(),actor:'database operator',action:'role '+operation,subject:id},{session});
    return id;
  },{writeConcern:{w:'majority'}}));
  console.log('Completed role '+operation+' for profile '+profile);
}catch(e){
  console.error(e.lookup?e.message:'Role change could not be verified. Check database connectivity and database operator permissions.');
  process.exitCode=1;
}finally{await client.close();}
