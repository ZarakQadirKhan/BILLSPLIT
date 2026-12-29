import { AsyncLocalStorage } from 'node:async_hooks';
import { MongoClient } from 'mongodb';

export const collections = ['push_config','push_devices','group_plans','participant_aliases','bill_changes','users', 'profile_photos', 'guests', 'sessions', 'contacts', 'friend_requests', 'invitations', 'outings', 'bills', 'discarded_drafts', 'debts', 'repayments', 'mutual_offsets', 'offline_publications', 'events', 'rate_limits', 'email_outbox', 'ai_budget', 'ai_usage', 'assistant_chats', 'assistant_messages', 'wa_links', 'wa_codes', 'wa_inbox', 'wa_streams', 'wa_receipts','wa_bill_claims','admin_audit','reminder_batches','reminder_jobs','reminder_limits'];

export async function openDatabase(_directory, options = {}) {
  const uri = options.uri ?? process.env.MONGODB_URI;
  if (!uri) throw Error('Persistent database missing: set MONGODB_URI in your private environment settings.');
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) throw Error('MONGODB_URI must be a MongoDB connection string.');
  const client = new MongoClient(uri, { maxPoolSize: 5, minPoolSize: 0, maxIdleTimeMS: 60000, serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const mongo = client.db(options.databaseName ?? process.env.MONGODB_DB ?? 'tab_together');
    // One round trip per collection, with parallelism bounded by the Mongo pool.
    const definitions=new Map();
    function index(name,key,options={}){
      if(!definitions.has(name))definitions.set(name,[]);
      definitions.get(name).push({key,...options});
    }
    for (const name of collections) index(name, { id: 1 }, { unique: true });
    index('group_plans', {members:1,status:1});
    index('group_plans', {status:1,expires:1});
    index('debts', {status:1});
    index('participant_aliases', {owner:1,name:1});
    index('users', { username: 1 }, { unique: true, partialFilterExpression: { username: { $type: 'string' } } });
    index('users', {'admin_recovery.digest':1},{unique:true,sparse:true});
    index('users', { recovery_hash: 1 }, { unique: true, partialFilterExpression: { recovery_hash: { $type: 'string' } } });
    index('guests', {owner_id:1});
    index('contacts', { owner_id: 1, person_id: 1 }, { unique: true });
    index('friend_requests', { recipient_id: 1, status: 1 });
    index('friend_requests', { sender_id: 1, status: 1 });
    index('invitations', { person_id: 1 }, { unique: true });
    index('bill_changes', {bill:1,at:1});
    index('bill_changes', {parties:1,status:1});
    index('bills', { creator_id: 1, created_at: -1 });
    index('bills', {claim_code:1},{unique:true,sparse:true});
    index('wa_bill_claims', {expiresAt:1},{expireAfterSeconds:0});
    index('bills', { participants: 1, status: 1 });
    index('outings', { members: 1, createdAt: -1 });
    index('bills', { 'data.outingId': 1, status: 1 });
    index('debts', { bill_id: 1, debtor_id: 1, creditor_id: 1 }, { unique: true });
    index('debts', { creditor_id: 1, status: 1 });
    index('debts', { debtor_id: 1, status: 1 });
    index('repayments', {status:1,review_next:1,id:1});
    index('repayments', { creditor_id: 1, status: 1 });
    index('repayments', { creditor_id: 1, created_at: -1 });
    index('repayments', { debtor_id: 1, created_at: -1 });
    index('repayments', { 'allocations.debtId': 1, status: 1 });
    index('repayments', { 'allocations.billId': 1, status: 1 });
    for (const key of ['user_a_id', 'user_b_id', 'pair_key', 'a_to_b_allocations.debtId', 'b_to_a_allocations.debtId', 'a_to_b_allocations.billId', 'b_to_a_allocations.billId']) {
      index('mutual_offsets', { [key]: 1, created_at: -1, id: -1 });
    }
    index('mutual_offsets', { created_at: -1, id: -1 });
    index('offline_publications', {creator_id:1,request_id:1},{unique:true});
    index('reminder_jobs', {status:1,createdAt:1});
    index('reminder_jobs', {batch:1});
    index('reminder_batches', {createdAt:-1});
    index('reminder_batches', {deleteAfter:1},{expireAfterSeconds:0});
    index('admin_audit', {at:-1});
    index('wa_links', {userId:1},{unique:true});
    index('wa_codes', {digest:1},{unique:true});
    for(const name of ['wa_codes','wa_inbox','wa_receipts','wa_streams'])index(name, {expiresAt:1},{expireAfterSeconds:0});
    index('wa_inbox', {senderId:1,status:1,timestamp:1,order:1});
    index('wa_inbox', {outboundId:1},{sparse:true});
    index('assistant_messages', {expiresAt:1},{expireAfterSeconds:0});
    index('push_devices', {user:1});
    index('events', {'push.due':1},{sparse:true});
    index('events', { bill_id: 1, created_at: 1 });
    index('events', { user_id: 1, created_at: -1 });
    index('rate_limits', { expires_at: 1 }, { expireAfterSeconds: 0 });
    index('email_outbox', { status: 1, retry_at: 1, lease_until: 1 });
    index('email_outbox', { user_id: 1, status: 1 });
    index('email_outbox', { delete_after: 1 }, { expireAfterSeconds: 0 });
    await Promise.all([...definitions].map(([name,specs])=>mongo.collection(name).createIndexes(specs)));
    // Replace only the legacy uniqueness constraint, after installing its successor.
    // No debt documents change; old bills continue to have their original creditor.
    try { await mongo.collection('debts').dropIndex('bill_id_1_debtor_id_1'); }
    catch (error) { if (error.code !== 27) throw error; }
    await mongo.collection('mail_control').updateOne({ _id: 'budget' }, { $setOnInsert: { attempts: [] } }, { upsert: true });

    const mutable = name => { if (name === 'mutual_offsets') throw Error('Smart Offset records are immutable. Use compensating ledger activity.'); return mongo.collection(name); };
    const context = new AsyncLocalStorage();
    // Track writes inside each transaction attempt. Only the committed attempt
    // can schedule background work, and read-only snapshots never trigger it.
    const settings = (extra, collection) => {
      const tx = context.getStore();
      if (tx && collection) tx.written.add(collection);
      return { ...extra, ...(tx ? { session: tx.session } : {}) };
    };
    const database = {
      kind: 'mongodb',
      noteLedgerUsers(ids) {
        const tx = context.getStore();
        if (tx) for (const id of ids) tx.users.add(id);
      },
      one: (name, filter, extra = {}) => mongo.collection(name).findOne(filter, settings({ projection: { _id: 0 }, ...extra })),
      many: (name, filter = {}, extra = {}) => mongo.collection(name).find(filter, settings({ projection: { _id: 0 }, ...extra })).toArray(),
      insert(name, doc) {
        const row = name==='events' && database.prepareEvent ? database.prepareEvent(doc) : doc;
        return mongo.collection(name).insertOne({...row}, settings({},name));
      },
      insertMany(name, docs) {
        const rows = name==='events' && database.prepareEvent ? docs.map(database.prepareEvent) : docs;
        return mongo.collection(name).insertMany(rows.map(doc=>({...doc})), settings({},name));
      },
      update: (name, filter, update, extra) => mutable(name).updateOne(filter, update, settings(extra,name)),
      updateMany: (name, filter, update) => mutable(name).updateMany(filter, update, settings({},name)),
      remove: (name, filter) => mutable(name).deleteMany(filter, settings({},name)),
      async reserveScanBudget(id, reservedNano, limitNano) {
        if (!Number.isSafeInteger(reservedNano) || reservedNano <= 0 || !Number.isSafeInteger(limitNano) || limitNano < reservedNano) return false;
        try {
          await this.update('ai_budget', { id: 'openai-lifetime' }, { $setOnInsert: { chargedNano: 0 } }, { upsert: true });
        } catch (error) { if (error.code !== 11000) throw error; }
        return this.transaction(async () => {
          const changed = await this.update('ai_budget', { id: 'openai-lifetime', chargedNano: { $lte: limitNano - reservedNano } }, { $inc: { chargedNano: reservedNano } });
          if (!changed.modifiedCount) return false;
          await this.insert('ai_usage', { id, reservedNano, status: 'reserved', createdAt: new Date() });
          return true;
        });
      },
      async settleScanBudget(id, chargedNano, usage) {
        if (!Number.isSafeInteger(chargedNano) || chargedNano < 0) throw Error('Invalid scan cost');
        return this.transaction(async () => {
          const row = await this.one('ai_usage', { id, status: 'reserved' });
          if (!row) return;
          await this.update('ai_usage', { id, status: 'reserved' }, { $set: { status: 'settled', chargedNano, usage } });
          await this.update('ai_budget', { id: 'openai-lifetime' }, { $inc: { chargedNano: chargedNano - row.reservedNano } });
        });
      },
      claimEmail: kinds => mongo.collection('email_outbox').findOneAndUpdate({ kind: { $in: kinds }, $or: [{ status: 'pending', retry_at: { $lte: new Date() } }, { status: 'sending', lease_until: { $lt: new Date() } }] }, { $set: { status: 'sending', lease_until: new Date(Date.now() + 60000) }, $inc: { attempts: 1 } }, { returnDocument: 'after', sort: { created_at: 1 }, projection: { _id: 0 } }),
      async reserveEmailAttempt(limit) {
        const cutoff = new Date(Date.now() - 86400000);
        const row = await mongo.collection('mail_control').findOneAndUpdate({ _id: 'budget' }, [
          { $set: { attempts: { $filter: { input: '$attempts', as: 'time', cond: { $gt: ['$$time', cutoff] } } } } },
          { $set: { permitted: { $lt: [{ $size: '$attempts' }, limit] } } },
          { $set: { attempts: { $cond: ['$permitted', { $concatArrays: ['$attempts', [new Date()]] }, '$attempts'] } } },
        ], { returnDocument: 'after' });
        return row.permitted;
      },
      async rateLimit(key, windowMs = 60000) {
        const time = Date.now(), id = key + ':' + Math.floor(time / windowMs);
        // Fixed windows (one minute by default) with TTL cleanup; never store raw IP addresses.
        try {
          return await mongo.collection('rate_limits').findOneAndUpdate({ id }, { $inc: { count: 1 }, $setOnInsert: { expires_at: new Date(time + 2 * windowMs) } }, { upsert: true, returnDocument: 'after' });
        } catch (error) {
          if (error.code !== 11000) throw error;
          return mongo.collection('rate_limits').findOneAndUpdate({ id }, { $inc: { count: 1 } }, { returnDocument: 'after' });
        }
      },
      async transaction(fn, {timeoutMS = 15000} = {}) {
        if (context.getStore()) return fn();
        const session = client.startSession();
        try {
          let tx;
          const result = await session.withTransaction(() => {
            tx = {session, written:new Set(), users:new Set()};
            return context.run(tx, fn);
          }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary', timeoutMS });
          if (tx.written.size) this.afterCommit?.(tx.written, tx.users);
          return result;
        } finally { await session.endSession(); }
      },
      health: () => mongo.command({ ping: 1 }),
      async close() { await this.drainBackground?.(); await client.close(); },
    };
    return database;
  } catch (error) { await client.close(); throw error; }
}
