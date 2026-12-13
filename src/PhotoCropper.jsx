import React,{useEffect,useId,useRef} from 'react';
import {adjustCrop,centerPhoto,drawPhotoCrop,MAX_PHOTO_ZOOM} from './photo-crop.js';

function gesture(points) {
  const [first,second]=points.values();
  if(!second)return {...first,distance:0};
  return {
    x:(first.x+second.x)/2,
    y:(first.y+second.y)/2,
    distance:Math.hypot(first.x-second.x,first.y-second.y),
  };
}

export default function PhotoCropper({photo,crop,onChange,disabled}) {
  const canvas=useRef(null);
  const pointers=useRef(new Map());
  const hintId=useId();
  useEffect(()=>{drawPhotoCrop(canvas.current,photo,crop);},[photo,crop]);

  function move(event) {
    const points=pointers.current;
    if(disabled||!points.has(event.pointerId))return;
    const before=gesture(points);
    points.set(event.pointerId,{x:event.clientX,y:event.clientY});
    const after=gesture(points);
    const rect=event.currentTarget.getBoundingClientRect();
    onChange(current=>adjustCrop(photo,current,{
      dx:(after.x-before.x)/rect.width,
      dy:(after.y-before.y)/rect.height,
      scale:before.distance ? after.distance/before.distance : 1,
      anchorX:(before.x-rect.left)/rect.width,
      anchorY:(before.y-rect.top)/rect.height
    }));
  }

  function nudge(event) {
    const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(!direction||disabled)return;
    event.preventDefault();
    const step=event.shiftKey ? .1 : .025;
    onChange(current=>adjustCrop(photo,current,{dx:direction[0]*step,dy:direction[1]*step}));
  }

  return <div className="photo-cropper">
    <div className="photo-crop-frame" tabIndex={disabled?-1:0} role="group" aria-label="Profile picture crop" aria-describedby={hintId}
      onPointerDown={event=>{
        const points=pointers.current;
        if(disabled||event.button!==0||points.size>=2)return;
        points.set(event.pointerId,{x:event.clientX,y:event.clientY});
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={event=>pointers.current.delete(event.pointerId)}
      onPointerCancel={event=>pointers.current.delete(event.pointerId)}
      onLostPointerCapture={event=>pointers.current.delete(event.pointerId)}
      onKeyDown={nudge}>
      <canvas ref={canvas} width={384} height={384} aria-hidden="true"/>
      <div className="photo-crop-guide" aria-hidden="true"/>
    </div>
    <small id={hintId}>Drag or use the arrow keys to move the photo. Pinch or use Zoom to resize.</small>
    <div className="photo-crop-controls">
      <label>Zoom<input type="range" min="1" max={MAX_PHOTO_ZOOM} step="any" value={crop.zoom} disabled={disabled}
        onChange={event=>{
          const zoom=Number(event.target.value);
          onChange(current=>adjustCrop(photo,current,{scale:zoom/current.zoom}));
        }}/></label>
      <button type="button" className="text-button" disabled={disabled} onClick={()=>onChange(centerPhoto(photo))}>Reset crop</button>
    </div>
  </div>;
}
