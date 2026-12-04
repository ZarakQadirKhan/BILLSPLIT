// One second of valid Ogg Opus, generated from the Opus silence packet. No user audio.
export function ogg(){
  function page(seq,flag,samples,packets){
    const header=Buffer.alloc(27+packets.length);
    header.write('OggS');header[5]=flag;header.writeBigUInt64LE(BigInt(samples),6);header.writeUInt32LE(42,14);
    header.writeUInt32LE(seq,18);header[26]=packets.length;packets.forEach((p,i)=>header[27+i]=p.length);
    const bytes=Buffer.concat([header,...packets]);let crc=0;
    for(const byte of bytes){crc^=byte<<24;for(let i=0;i<8;i++)crc=(crc&0x80000000)?(crc<<1)^0x04c11db7:crc<<1;}
    bytes.writeUInt32LE(crc>>>0,22);return bytes;
  }
  const head=Buffer.alloc(19);head.write('OpusHead');head[8]=1;head[9]=1;head.writeUInt32LE(48000,12);
  const tags=Buffer.alloc(16);tags.write('OpusTags');
  return Buffer.concat([page(0,2,0,[head]),page(1,0,0,[tags]),page(2,4,48000,Array.from({length:50},()=>Buffer.from([248,255,254])))]);
}
