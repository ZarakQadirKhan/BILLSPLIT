import {money} from '../../shared/calculations.js';
import {isGuestId} from '../../shared/guests.js';

const transfers=rows=>rows.length?rows.map(r=>r.from+' → '+r.to+' '+money(r.amount)).join('\n'):'None';
export function renderResult(result){
  const next=result.needs?.[0];
  if(next){
    const options=(next.options||[]).map(([,label],i)=>`${i+1}. ${label}`);
    const instructions=options.length
      ? 'Reply ANSWER followed by the option number. To add a guest, type the full Create guest option.'
      : 'Reply ANSWER followed by the value.';
    return [[result.clarificationHint,next.label,...options,instructions,'Send CHANGE to revise the unfinished edit.'].filter(Boolean).join('\n')];
  }
  const lines=[result.reply],review=result.review;
  const bill=review?.kind==='publish'?review.summary:null;
  if(result.preview&&!review)lines.unshift(result.preview.title);
  if(bill){
    const d=bill.discountRule,t=bill.taxRule;
    lines.push(bill.title+' · '+bill.date,...bill.items.map(i=>i.quantity+' × '+i.name+' · '+money(i.total)+' · '+(i.assignments.join(', ')||'Unassigned')+(i.eligible?'':' (excluded from discount)')),
      'Subtotal '+money(bill.subtotal),'Discount '+money(bill.discount)+(d.type==='percent'?' ('+d.rate+'%)':'')+(d.eligibleCapCents!=null?' on first '+money(d.eligibleCapCents):'')+(d.maxDiscountCents!=null?' maximum saving '+money(d.maxDiscountCents):''),
      t.confirmed?'Tax '+money(bill.tax)+(t.type==='percent'?' ('+t.rate+'% '+t.basis+' discount)':''):'Tax still needed',
      ...Object.entries(bill.fees).filter(([,v])=>v).map(([k,v])=>k+' '+money(v)),'Total '+money(bill.total),
      'Paid by '+bill.payments.map(p=>(p.person||'Unknown')+' '+money(p.amount)).join(', '),
      'Shares '+bill.shares.map(p=>p.person+' '+money(p.amount)).join(', '),'Before Smart Offset',transfers(bill.transfers));
  }
  if(['repayment','received_payment'].includes(review?.kind)){
    const p=review.summary;
    lines.push(review.kind==='received_payment'?'Received '+money(p.amount)+' from '+p.payer:'Report '+money(p.amount)+' sent to '+p.recipient,
      ...p.allocations.filter(a=>a.amount).map(a=>a.title+' · '+money(a.amount)));
  }
  if(result.balance){
    const b=result.balance,t=b.totals;
    lines.push('You owe '+money(t.owe)+' · Owed to you '+money(t.owed),'Pending outgoing '+money(t.pendingOut)+' · Incoming '+money(t.pendingIn),
      ...b.rows.map(r=>(r.direction==='owe'?'To ':'From ')+r.person+' · '+r.title+' · '+money(r.payable)+' payable · '+money(r.pending)+' pending'));
    for(const p of b.reports||[])lines.push('Pending '+(p.direction==='owe'?'to ':'from ')+p.person+' · '+p.allocations.map(a=>a.title+' '+money(a.amount)).join(', '));
  }
  if(result.remaining)lines.push('Remaining after Smart Offset',transfers(result.remaining));
  for(const b of result.bills||[])lines.push(b.title+' · '+b.status+(b.status==='draft'?' · OPEN '+b.id:''));
  if(result.preview&&!review)lines.push('Reply here with the missing details or corrections.');
  if(result.canKeepDetails)lines.push('If you have checked the flagged details, send KEEP DETAILS.');
  if(review)lines.push({
    debt:'Use WhatsApp’s Reply on this message and send YES or ہاں to record this debt. Or describe a correction or send CANCEL.',
    publish:'Reply YES to send this bill. Use WhatsApp’s Reply on this message, or describe a change.',
    repayment:isGuestId(review.summary.recipientId)
      ?'Use WhatsApp’s Reply on this message and send YES to record the payment to the guest.'
      :'Reply YES to report this external payment, or describe a change.',
    received_payment:'Use WhatsApp’s Reply on this message and send YES to record the payment. If the amount is different, send the amount you actually received.'
  }[review.kind]);
  // Paginate on user demand. Confirmation becomes available only after Meta
  // acknowledges the final page, including all allocations.
  return paginateMessage(lines);
}

export function paginateMessage(lines){
  const chars=[...lines.filter(Boolean).join('\n')],pages=[];
  for(let start=0;start<chars.length;start+=3500)pages.push(chars.slice(start,start+3500).join(''));
  return pages.length?pages:['Open Paisay Dou to continue.'];
}
