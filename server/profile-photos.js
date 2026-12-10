import express from 'express';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';

const size = 192;
const formats = new Map([['image/jpeg','jpeg'],['image/png','png'],['image/webp','webp']]);
const invalid = () => Object.assign(Error('Choose a valid JPG, PNG or WebP photo under 12 MB.'), {status:400});
export const photoBody = express.raw({type:[...formats.keys()],limit:'256kb',inflate:false});
export const photoFields = user => ({photoVersion:user.photo_version || null});

export async function normalizePhoto(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || !formats.has(mime)) throw invalid();
  try {
    const image = sharp(buffer, {limitInputPixels:4_000_000, failOn:'warning'});
    const metadata = await image.metadata();
    if (metadata.format !== formats.get(mime) || metadata.pages > 1) throw invalid();
    return await image.autoOrient().resize(size,size,{fit:'cover'}).flatten({background:'#fff'}).jpeg({quality:82}).toBuffer();
  } catch {
    throw invalid();
  }
}

export function createProfilePhotos(db, {canSee,audit,event}) {
  async function write(req, res, target, admin = false) {
    if ((await db.rateLimit('profile-photo:'+req.user.id)).count>15) throw Object.assign(Error('Too many picture changes. Try again in a minute.'),{status:429});
    const bytes = req.method === 'PUT' ? await normalizePhoto(req.body, req.get('content-type')?.split(';')[0]) : null;
    const version = await db.transaction(async () => {
      if (admin) {
        // Serialize against revocation of the verified admin role.
        const actor = await db.update('users',{id:req.user.id,claimed:true,email_verified:true,is_admin:true},{$inc:{admin_photo_revision:1}});
        if (!actor.matchedCount) throw Object.assign(Error('Admin access required.'),{status:403});
      }
      const user = await db.one('users',{id:target,claimed:true});
      if (!user) throw Object.assign(Error('Registered user not found.'),{status:404});
      if (!bytes && !user.photo_version) return null;
      const next = bytes ? randomUUID() : null;
      if (next) await db.insert('profile_photos',{id:next,userId:target,bytes});
      await db.update('users',{id:target},next ? {$set:{photo_version:next}} : {$unset:{photo_version:''}});
      if (user.photo_version) await db.remove('profile_photos',{id:user.photo_version,userId:target});
      if (admin) {
        await audit(req.user.id,bytes ? (user.photo_version ? 'profile photo replaced' : 'profile photo assigned') : 'profile photo removed',target);
        await event(target,null,bytes ? 'An admin updated your profile picture.' : 'An admin removed your profile picture.');
      }
      return next;
    });
    res.json({photoVersion:version});
  }
  async function read(req,res) {
    res.set('Cache-Control','private, no-store');
    const {id,version} = req.params;
    const photo = await db.transaction(async () => {
      if (!await canSee(req.user.id,id)) return null;
      const user = await db.one('users',{id,claimed:true,photo_version:version},{projection:{id:1}});
      return user ? db.one('profile_photos',{id:version,userId:id}) : null;
    });
    if (!photo) return res.status(404).end();
    res.set('X-Content-Type-Options','nosniff').type('image/jpeg').send(Buffer.isBuffer(photo.bytes) ? photo.bytes : Buffer.from(photo.bytes.value()));
  }
  return {read,write};
}
