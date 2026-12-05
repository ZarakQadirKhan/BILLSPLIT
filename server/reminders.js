import {payableAmount,pendingAmount} from '../shared/payments.js';
import {money} from '../shared/calculations.js';
import {reminderQuotes} from './reminder-quotes.js';

const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'});
const hourFormat=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',hour:'2-digit',hourCycle:'h23'});
export const reminderDay=now=>dateFormat.format(now);
export const isReminderHour=now=>hourFormat.format(now)==='00';
export function reminderQuote(index,name,amount) {
  const quote=reminderQuotes[index]??reminderQuotes[0];
  // Callback replacement treats names containing $ or braces as literal text.
  return quote.replace(/\{(name|amount)\}/g,(_,key)=>key==='name'?name:money(amount));
}
export async function reminderBalance(db,userId) {
  const debts=await db.many('debts',{debtor_id:userId,status:{$ne:'confirmed'}});
  const groups=new Map();let total=0,pending=0;
  for(const debt of debts) {
    pending+=pendingAmount(debt);
    const amount=payableAmount(debt);
    if(amount<=0)continue;
    total+=amount;groups.set(debt.creditor_id,(groups.get(debt.creditor_id)||0)+amount);
  }
  return {total,groups,pending};
}

// Compatibility for older callers. The scheduled email producer is retired.
export async function queueDailyReminders(){return {queued:0,skipped:true};}
