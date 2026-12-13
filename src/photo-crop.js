export const MAX_PHOTO_ZOOM = 4;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function cropBox(photo, crop) {
  const size = Math.min(photo.width, photo.height) / crop.zoom;
  return {
    size,
    left: clamp(crop.x - size / 2, 0, photo.width - size),
    top: clamp(crop.y - size / 2, 0, photo.height - size),
  };
}

export function centerPhoto(photo) {
  return {x:photo.width / 2, y:photo.height / 2, zoom:1};
}

export function adjustCrop(photo, crop, {dx=0, dy=0, scale=1, anchorX=.5, anchorY=.5}={}) {
  const before = cropBox(photo, crop);
  const zoom = clamp(crop.zoom * scale, 1, MAX_PHOTO_ZOOM);
  const size = Math.min(photo.width, photo.height) / zoom;
  const after = cropBox(photo, {
    zoom,
    x: before.left + anchorX * (before.size - size) + size / 2 - dx * size,
    y: before.top + anchorY * (before.size - size) + size / 2 - dy * size,
  });
  return {x:after.left + size / 2, y:after.top + size / 2, zoom};
}

export function drawPhotoCrop(canvas, photo, crop) {
  const context = canvas.getContext('2d',{alpha:false});
  const {left,top,size} = cropBox(photo,crop);
  context.fillStyle = '#fff';
  context.fillRect(0,0,canvas.width,canvas.height);
  context.drawImage(photo,left,top,size,size,0,0,canvas.width,canvas.height);
}

export function croppedPhotoBlob(photo,crop) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 192;
  drawPhotoCrop(canvas,photo,crop);
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob ? resolve(blob) : reject(Error('Could not prepare this photo.')),'image/jpeg',0.87));
}
