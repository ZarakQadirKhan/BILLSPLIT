import {guestLabel,isGuestId} from '../shared/guests.js';
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { money } from '../shared/calculations.js';
import { payableAmount } from '../shared/payments.js';

export const emailKinds = ['verification', 'owed', 'rejected'];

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
  let transport, running, retiredEmailsCleared=false;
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
  async function queueRejectedRepayment(payment) {
    const recipientId=payment.debtor_id;
    if(isGuestId(recipientId))return;
    const recipient=await db.one('users',{id:recipientId});
    if(!recipient?.email_verified||!recipient.email||recipient.email_notifications===false)return;
    const creditor=await db.one('users',{id:payment.creditor_id});
    const lines=[];
    for(const a of payment.allocations) {
      const bill=await db.one('bills',{id:a.billId}),debt=await db.one('debts',{id:a.debtId});
      lines.push(`${bill?.data.title||'Shared bill'}: ${money(a.amount)}; remaining payable after settlements and pending reservations: ${money(payableAmount(debt))}.`);
    }
    const text=`${creditor.name} could not confirm the ${money(payment.amount)} payment. The pending reservation was released. Check the updated balance before paying again; Smart Offset may have reduced it. Note: ${payment.note||'Check with the recipient.'}`;
    await queue({kind:'rejected',user_id:recipientId,to:recipient.email,repayment_id:payment.id,bill_id:payment.allocations[0].billId,
      subject:'Payment not yet confirmed',text:`${text}\n\n${lines.join('\n')}`,expected_status:['rejected']});
  }
  async function owedContent(message) {
    const d=await db.one('debts',{id:message.debt_id});
    if(!d||payableAmount(d)<=0)return null;
    const guest=isGuestId(d.creditor_id);
    const bill=await db.one('bills',{id:d.bill_id}),creditor=await db.one(guest?'guests':'users',{id:d.creditor_id});
    if(bill?.status!=='published'||!creditor)return null;
    const name=guest?guestLabel(creditor):`${creditor.name} (@${creditor.username||''})`;
    return {subject:'You have a new bill share',text:`You owe ${name} ${money(payableAmount(d))} for ${bill.data.title||'Shared bill'}. This is the current payable amount after confirmed settlements and pending reservations. Review the bill in the app. Pay outside the app, then press “I’ve paid”.`};
  }
  async function flush({ limit = 50 } = {}) {
    if (!enabled) return;
    if (running) return running;
    running = (async () => {
      if(!retiredEmailsCleared){
        await db.updateMany('email_outbox',{kind:{$nin:emailKinds},status:{$in:['pending','failed','sending']}},{$set:{status:'canceled',delete_after:new Date(Date.now()+86400000)},$unset:{text:''}});
        retiredEmailsCleared=true;
      }
      const deadline = Date.now() + 240000;
      for (let i = 0; i < limit && Date.now() < deadline; i++) {
        const message = await db.claimEmail(emailKinds);
        if (!message) break;
        const recipient = await db.one('users', { id: message.user_id });
        const valid = recipient?.email === message.to && (message.kind === 'verification'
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
          await transport.sendMail({ from: { name: 'Paisay dou $', address: from }, to: message.to, subject: `Paisay dou $: ${content.subject}`, messageId: `<${message.id}@${new URL(baseUrl).hostname}>`, text: `${content.text}\n\nOpen Paisay dou $: ${link(message.bill_id)}\n\nNo money moves through this app. Record external payments in the app. Smart Offset settles eligible mutual debts automatically. Manage email notifications in Your profile.` });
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
    queueBillShares,
    queueRejectedRepayment,
    queueVerification: (user, code, codeHash) => queue({ kind: 'verification', user_id: user.id, to: user.email, code_hash: codeHash, subject: 'Verify your email address', text: `Your verification code is ${code}. It expires in 15 minutes. Enter it in Your profile. If you did not request this, ignore this email.`, delete_after: new Date(Date.now() + 86400000) }),
    flush,
  };
}
