import {linkTestProfiles} from './linked-profiles.js';
import express from 'express';
import {createHash} from 'node:crypto';
import {MongoMemoryReplSet} from 'mongodb-memory-server-core';
import {createApi} from '../../server/api.js';
import {billWithTax} from './bills.js';
export async function offlineServer({staticRoot,port=0,push,voice,assistant,whatsapp,cronSecret,clock}={}){
 const replica=await MongoMemoryReplSet.create({replSet:{count:1}}),sent=[];
 const {api,db,pilot}=await createApi(null,{push,voice,assistant,whatsapp,cronSecret,clock,uri:replica.getUri(),databaseName:'isolated_offline_test',mail:{enabled:true,from:'sender@example.test',baseUrl:'http://localhost',transport:{async sendMail(m){sent.push(m);}}}});
 const app=express();app.use('/api',api);
 if(staticRoot){app.use('/sw.js',(req,res,next)=>{res.set('Cache-Control','no-cache');res.set('Service-Worker-Allowed','/');next();});app.use(express.static(staticRoot));app.get('/{*path}',(req,res)=>res.sendFile(staticRoot+'/index.html'));}
 let server,base;
 async function online(){server=app.listen(port,'127.0.0.1');await new Promise(r=>server.once('listening',r));port=server.address().port;base=`http://127.0.0.1:${port}`;return base;}
 async function offline(){const closing=new Promise(r=>server.close(r));server.closeAllConnections();await closing;}
 await online();
 const hash=x=>createHash('sha256').update(x).digest('hex');
 async function user(id,{linked=true}={}){await db.insert('users',{id,name:id==='alice'?'Alice':id==='bob'?'Bob':id,username:id,claimed:true,email:id+'@example.test',email_verified:true,recovery_hash:hash('offline-test-'+id)});await db.insert('sessions',{id:hash(id),user_id:id});if(linked)await linkTestProfiles(db,id);return id;}
 async function link(a,b){for(const [owner_id,person_id] of [[a,b],[b,a]])await db.insert('contacts',{id:owner_id+':'+person_id,owner_id,person_id});}
 async function call(path,user,body){const response=await fetch(base+'/api'+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${user}`,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});return {status:response.status,data:await response.json()};}
 const bill=(creator,debtor,amount=50000)=>({...billWithTax(creator),title:'Offline dinner',participants:[creator,debtor],items:[{id:'meal',name:'Dinner',quantity:1,unitPriceCents:amount,allocations:[{personId:debtor,quantity:1}]}]});
 async function publish(creator,debtor,amount){const saved=await call('/bills',creator,{bill:bill(creator,debtor,amount)});if(saved.status!==201)throw Error('Fixture draft failed');const result=await call(`/bills/${saved.data.id}/publish`,creator,{version:saved.data.version});if(result.status!==200)throw Error('Fixture publication failed');return result.data;}
 return {uri:replica.getUri(),db,pilot,sent,call,user,link,bill,publish,online,offline,get base(){return base;},async close(){if(server.listening)await offline();await db.close();await replica.stop();}};
}
