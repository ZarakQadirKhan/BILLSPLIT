import React,{useState} from 'react';
import {Copy, Landmark} from 'lucide-react';

export default function TransferDetails({person}){
  const [notice,setNotice]=useState('');
  const details=person.paymentDetails?.trim();
  if(!details||person.guest)return null;
  async function copy(value){
    try{await navigator.clipboard.writeText(value);setNotice('Copied to clipboard');}
    catch{setNotice('Select the text to copy it manually.');}
  }
  return <details className="transfer-info">
    <summary><Landmark size={17}/> Payment details</summary>
    {details.split(/\r?\n/).filter(line=>line.trim()).map((line,i)=>{
      const value=line.replace(/^\s*(?:iban|account(?: number| no\.?)?|jazzcash|easypaisa|wallet|phone)\s*:\s*/i,'').trim();
      return <div key={i}><span>{line}</span><button type="button" className="text-button"
        aria-label={'Copy '+line} onClick={()=>copy(value||line)}><Copy size={15}/> Copy</button></div>;
    })}
    <small role="status">{notice}</small>
  </details>;
}
