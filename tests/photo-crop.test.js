import test from 'node:test';
import assert from 'node:assert/strict';
import {adjustCrop,centerPhoto,cropBox,drawPhotoCrop,MAX_PHOTO_ZOOM} from '../src/photo-crop.js';

test('photo crops start centered, pan within the image, and keep the pinch point anchored',()=>{
  const photo={width:400,height:200};
  const centered=centerPhoto(photo);
  assert.deepEqual(cropBox(photo,centered),{size:200,left:100,top:0});
  const edge=adjustCrop(photo,centered,{dx:-5,dy:3});
  assert.deepEqual(cropBox(photo,edge),{size:200,left:200,top:0});
  const zoom=adjustCrop(photo,centered,{scale:2,anchorX:.25,anchorY:.75});
  assert.deepEqual(cropBox(photo,zoom),{size:100,left:125,top:75});
  assert.equal(adjustCrop(photo,zoom,{scale:100}).zoom,MAX_PHOTO_ZOOM);
  assert.deepEqual(cropBox(photo,adjustCrop(photo,zoom,{scale:0})),{size:200,left:75,top:0});
});

test('the preview and exported square use the same source pixels',()=>{
  const photo={width:200,height:400};
  const crop=adjustCrop(photo,centerPhoto(photo),{scale:2,dy:.5});
  const calls=[];
  for(const side of [384,192]){
    const canvas={width:side,height:side,getContext:()=>({fillRect(){},drawImage(...args){calls.push(args);}})};
    drawPhotoCrop(canvas,photo,crop);
  }
  assert.deepEqual(calls,[[photo,50,100,100,100,0,0,384,384],[photo,50,100,100,100,0,0,192,192]]);
});
