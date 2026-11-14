import { pathToFileURL } from 'node:url';
import { openDatabase } from '../server/database.js';
import { applyMutualOffset } from '../server/mutual-offsets.js';
import { pairKey } from '../shared/offsets.js';

export async function backfillMutualOffsets(db,{confirm=false,clock}={}) {
  const debts=await db.many('debts',{}, {projection:{_id:0,debtor_id:1,creditor_id:1}});
  const pairs=new Map();
  for(const d of debts)if(typeof d.debtor_id==='string'&&typeof d.creditor_id==='string'&&d.debtor_id!==d.creditor_id)pairs.set(pairKey(d.debtor_id,d.creditor_id),[d.debtor_id,d.creditor_id]);
  const result={preview:!confirm,pairs: pairs.size,offsets:0,offsetPaisa:0};
  for(const key of [...pairs.keys()].sort()) {
    const row=await applyMutualOffset(db,...pairs.get(key),{preview:!confirm,trigger:'backfill',clock});
    if(row){result.offsets++;result.offsetPaisa+=row.amount;if(!Number.isSafeInteger(result.offsetPaisa))throw Error('Aggregate amount exceeds safe integer range.');}
  }
  return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  let db;
  try {
    if(process.argv.slice(2).some(arg=>arg!=='--confirm'))throw Error('Unsupported argument');
    db=await openDatabase();
    console.log(JSON.stringify(await backfillMutualOffsets(db,{confirm:process.argv.includes('--confirm')})));
  } catch { console.error('Backfill failed. Check private database configuration and retry; committed pairs are safe to retry.');process.exitCode=1; }
  finally{await db?.close();}
}
