import {isGuestId} from '../shared/guests.js';
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { money } from '../shared/calculations.js';
import { offsetRelationship } from '../shared/offsets.js';
import { remainingAmount, payableAmount } from '../shared/payments.js';

// Never serialize an SMTP error: its message/response can contain private data.
export function emailDiagnostic(error) {
  const codes = ['EAUTH', 'ETIMEDOUT', 'EDNS', 'ECONNECTION', 'ESOCKET', 'ETLS', 'EENVELOPE', 'EMESSAGE'];
  const code = codes.includes(error?.code) ? error.code : 'UNKNOWN';
  const responseCode = Number.isInteger(error?.responseCode) && error.responseCode >= 400 && error.responseCode <= 599 ? error.responseCode : null;
  const category = code === 'EAUTH' || responseCode === 535 ? 'authentication' : ['ETIMEDOUT', 'EDNS', 'ECONNECTION', 'ESOCKET', 'ETLS'].includes(code) ? 'connection' : responseCode === 421 || responseCode === 450 || responseCode === 454 ? 'temporary_rejection' : code === 'EENVELOPE' ? 'recipient_rejected' : 'delivery_failed';
  return { category, code, responseCode };
}

export function createEmailService(db, options = {}) {
  const from = options.from ?? process.env.GMAIL_USER;
  const password = process.env.GMAIL_APP_PASSWORD;
  const baseUrl = options.baseUrl ?? process.env.APP_BASE_URL;
  const enabled = options.enabled ?? !!(from && (options.transport || password) && baseUrl);
  let transport, running, retiredRemindersCleared=false;
  const report = options.report || ((event, diagnostic) => console.info('Email diagnostic:', JSON.stringify({ event, ...diagnostic })));
  if (enabled) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw Error('Email links require an HTTPS APP_BASE_URL.');
    transport = options.transport || nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: from, pass: password }, connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000, dnsTimeout: 5000, disableFileAccess: true, disableUrlAccess: true });
  }
  const link = billId => `${baseUrl || ''}/#${billId ? `bill=${encodeURIComponent(billId)}` : 'profile=1'}`;
  const queuedMessage = doc => ({ id: randomUUID(), ...doc, status: 'pending', attempts: 0, created_at: new Date(), retry_at: new Date() });
  const queue = doc => db.insert('email_outbox', queuedMessage(doc));
  // Owed email text is generated from the current balance immediately before delivery.
  async function queueBillShares(debts) {
    const payable = debts.filter(d => !isGuestId(d.debtor_id) && payableAmount(d) > 0);
    if (!payable.length) return;
    const recipients = await db.many('users', {id: {$in: payable.map(d => d.debtor_id)}, email_verified: true, email_notifications: {$ne:false}}, {projection:{id:1,email:1}});
    const addresses = new Map(recipients.map(r => [r.id, r.email]));
    const messages = payable.filter(d => addresses.get(d.debtor_id)).map(d => queuedMessage({
      kind:'owed', user_id:d.debtor_id, to:addresses.get(d.debtor_id), debt_id:d.id, bill_id:d.bill_id,
      expected_status:['assigned','accepted','disputed']
    }));
    if (messages.length) await db.insertMany('email_outbox', messages);
  }
  async function queueDebt(kind, debt, recipientId) {
    if(isGuestId(recipientId)||kind==='owed'&&payableAmount(debt)<=0)return;
    const recipient = await db.one('users', { id: recipientId });
    if (!recipient?.email_verified || !recipient.email || recipient.email_notifications === false) return;
    const row = await db.one('bills', { id: debt.bill_id });
    const debtor = await db.one('users', { id: debt.debtor_id }), creditor = await db.one('users', { id: debt.creditor_id });
    const title = row?.data.title || 'Shared bill', amount = money(kind==='confirmed'?debt.amount:kind==='owed'?payableAmount(debt):remainingAmount(debt));
    const content = {
      owed: ['You have a new bill share', `You owe ${creditor.name} (@${creditor.username}) ${amount} for ${title}. Review the bill and transfer details in the app. Pay outside the app, then press “I’ve paid”.`],
      approval: ['Payment reported — please confirm receipt', `${debtor.name} (@${debtor.username}) says they paid you ${amount} for ${title}. Check your bank, wallet or cash receipt first, then open the app and choose “Confirm received” or “Not received”. This payment is pending approval.`],
      confirmed: ['Payment confirmed', `${creditor.name} confirmed receiving ${amount} from ${debtor.name} for ${title}. This payment is now marked paid for both people.`],
      rejected: ['Payment not yet confirmed', `${creditor.name} could not confirm your ${amount} payment for ${title}. It is still unpaid. Open the bill to read their note.`],
    }[kind];
    await queue({ kind, user_id: recipientId, to: recipient.email, debt_id: debt.id, bill_id: debt.bill_id, subject: content[0], text: content[1], expected_status: kind === 'owed' ? ['assigned','accepted','disputed'] : kind === 'approval' ? ['marked_paid'] : kind === 'confirmed' ? ['confirmed'] : ['accepted'] });
  }
  async function queueRepayment(kind,payment,recipientId) {
    if(isGuestId(recipientId))return;
    const recipient=await db.one('users',{id:recipientId});
    if(!recipient?.email_verified||!recipient.email||recipient.email_notifications===false) return;
    const debtor=await db.one(isGuestId(payment.debtor_id)?'guests':'users',{id:payment.debtor_id}),creditor=await db.one('users',{id:payment.creditor_id});
    const lines=[];
    for(const a of payment.allocations) {
      const bill=await db.one('bills',{id:a.billId}),debt=await db.one('debts',{id:a.debtId});
      lines.push(`${bill?.data.title||'Shared bill'}: ${money(a.amount)}; remaining payable after settlements and pending reservations: ${money(payableAmount(debt))}.`);
    }
    const amount=money(payment.amount);
    const content={
      approval:['Payment reported — please confirm receipt',`${debtor.name} says they paid you ${amount}. Check your bank, wallet or cash before confirming this complete payment report. It is pending approval.`],
      confirmed:['Payment confirmed',`${payment.recorded_by_guest_owner?'The bill creator recorded that '+creditor.name+' received':creditor.name+' confirmed receiving'} ${amount} from ${debtor.name}. Only this amount is confirmed; any remaining balance is still owed.`],
      rejected:['Payment not yet confirmed',`${creditor.name} could not confirm the ${amount} payment. The pending reservation was released. Check the updated balance before paying again; Smart Offset may have reduced it. Note: ${payment.note||'Check with the recipient.'}`],
    }[kind];
    await queue({kind,user_id:recipientId,to:recipient.email,repayment_id:payment.id,bill_id:payment.allocations[0].billId,subject:content[0],text:`${content[1]}\n\n${lines.join('\n')}`,expected_status:[kind==='approval'?'pending':kind==='confirmed'?'confirmed':'rejected']});
  }
  async function queueOffset(row,recipientId) {
    const recipient=await db.one('users',{id:recipientId});
    if(!recipient?.claimed||!recipient.email_verified||!recipient.email||recipient.email_notifications===false)return;
    const friend=await db.one('users',{id:recipientId===row.user_a_id?row.user_b_id:row.user_a_id});
    const lines=[];
    for(const [debtor,allocations] of [[row.user_a_id,row.a_to_b_allocations],[row.user_b_id,row.b_to_a_allocations]]) {
      for(const a of allocations) {
        const bill=await db.one('bills',{id:a.billId});
        lines.push(`${debtor===recipientId?'You owed '+friend.name:friend.name+' owed you'}: ${bill?.data.title||'Shared bill'} — ${money(a.amount)} automatically settled.`);
      }
    }
    await queue({kind:'offset',user_id:recipientId,to:recipient.email,offset_id:row.id,subject:'Smart Offset settled mutual balances',text:`${money(row.amount)} was automatically offset with ${friend.name}. ${offsetRelationship(row,recipientId,friend.name)}\n\n${lines.join('\n')}\n\nNo money was transferred. Original bills are unchanged. No approval is needed.`});
  }
  async function owedContent(message) {
    const d=await db.one('debts',{id:message.debt_id});
    if(!d||payableAmount(d)<=0)return null;
    const bill=await db.one('bills',{id:d.bill_id}),friend=await db.one('users',{id:d.creditor_id});
    if(bill?.status!=='published'||!friend)return null;
    return {subject:'You have a new bill share',text:`You owe ${friend.name} (@${friend.username||''}) ${money(payableAmount(d))} for ${bill.data.title||'Shared bill'}. This is the current payable amount after confirmed settlements and pending reservations. Review the bill in the app. Pay outside the app, then press “I’ve paid”.`};
  }
  async function flush({ limit = 50 } = {}) {
    if (!enabled) return;
    if (running) return running;
    running = (async () => {
      if(!retiredRemindersCleared){
        await db.updateMany('email_outbox',{kind:'reminder',status:{$in:['pending','failed','sending']}},{$set:{status:'canceled',delete_after:new Date(Date.now()+86400000)},$unset:{text:''}});
        retiredRemindersCleared=true;
      }
      const deadline = Date.now() + 240000;
      for (let i = 0; i < limit && Date.now() < deadline; i++) {
        const message = await db.claimEmail();
        if (!message) break;
        const recipient = await db.one('users', { id: message.user_id });
        const valid = recipient?.email === message.to && (message.kind === 'reminder' ? false : message.kind === 'offset'
          ? recipient?.claimed&&recipient.email_verified&&recipient.email_notifications!==false&&!!(await db.one('mutual_offsets',{id:message.offset_id,$or:[{user_a_id:recipient.id},{user_b_id:recipient.id}]}))
          : message.kind === 'verification'
          ? !recipient.email_verified && recipient.email_code_hash === message.code_hash && new Date(recipient.email_code_expires) > new Date()
          : recipient.email_verified && recipient.email_notifications !== false && message.expected_status.includes((await db.one(message.repayment_id?'repayments':'debts', { id: message.repayment_id||message.debt_id }))?.status));
        if (!valid) { await db.update('email_outbox', { id: message.id }, { $set: { status: 'canceled', delete_after: new Date(Date.now() + 86400000) }, $unset: { text: '' } }); continue; }
        // Conservative cap below Gmail's published personal-account limit. Never buy overages.
        if (!await db.reserveEmailAttempt(100)) {
          await db.update('email_outbox', { id: message.id }, { $set: { status: 'pending', retry_at: new Date(Date.now() + 3600000) } });
          break;
        }
        try {
          const current=await db.one('email_outbox',{id:message.id});
          const content=current?.status!=='sending'?null:message.kind==='owed'?await owedContent(message):message;
          if(!content){await db.update('email_outbox',{id:message.id},{$set:{status:'canceled',delete_after:new Date(Date.now()+86400000)},$unset:{text:''}});continue;}
          await transport.sendMail({ from: { name: 'Paisay dou $', address: from }, to: message.to, subject: `Paisay dou $: ${content.subject}`, messageId: `<${message.id}@${new URL(baseUrl).hostname}>`, text: `${content.text}\n\nOpen Paisay dou $: ${message.kind==='offset'?`${baseUrl}/#offset=${encodeURIComponent(message.offset_id)}`:link(message.bill_id)}\n\nNo money moves through this app. External payments require recipient confirmation; Smart Offset settles mutual debts automatically. Manage email notifications in Your profile.` });
          await db.update('email_outbox', { id: message.id }, { $set: { status: 'sent', sent_at: new Date(), delete_after: new Date(Date.now() + 7 * 86400000) }, $unset: { text: '', code_hash: '', last_error: '' } });
        } catch (error) {
          const diagnostic = emailDiagnostic(error);
          report('send_failed', diagnostic);
          await db.update('email_outbox', { id: message.id }, { $set: { last_error: diagnostic, status: message.attempts >= 6 ? 'failed' : 'pending', retry_at: new Date(Date.now() + Math.min(3600000, 60000 * 2 ** message.attempts)) } });
        }
      }
    })().finally(() => { running = null; });
    return running;
  }
  return {
    enabled,
    async verifySender() {
      if (!enabled || !transport.verify) return;
      try { await transport.verify(); report('sender_verified', { category: 'ok' }); }
      catch (error) { report('sender_check_failed', emailDiagnostic(error)); }
    },
    queueOffset,
    queueBillShares,
    queueDebt,
    queueRepayment,
    queueVerification: (user, code, codeHash) => queue({ kind: 'verification', user_id: user.id, to: user.email, code_hash: codeHash, subject: 'Verify your email address', text: `Your verification code is ${code}. It expires in 15 minutes. Enter it in Your profile. If you did not request this, ignore this email.`, delete_after: new Date(Date.now() + 86400000) }),
    flush,
  };
}
