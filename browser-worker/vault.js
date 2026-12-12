'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const context=Buffer.from('nora:connections:v1');
function decrypt(key,iv,data) {
  const d=crypto.createDecipheriv('aes-256-gcm',key,iv);
  d.setAAD(context);
  d.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(data.subarray(0,-16)),d.final()]).toString());
}

// Store browser grants and sessions together. A partial save or a bad key
// must never turn a populated vault into an empty one.
function vault(dir,secret){
  const key=Buffer.from(secret.trim(),'base64');
  if(key.length!==32)throw Error('Missing vault key');
  const file=path.join(dir,'connections.v1');
  const read=()=>{
    if(!fs.existsSync(file))return {};
    const data=fs.readFileSync(file);
    return decrypt(key,data.subarray(0,12),data.subarray(12));
  };
  read();
  function write(records){
    const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);
    c.setAAD(context);
    const bytes=Buffer.concat([iv,c.update(JSON.stringify(records)),c.final(),c.getAuthTag()]);
    fs.writeFileSync(file+'.new',bytes,{mode:0o600,flush:true});
    fs.renameSync(file+'.new',file);
  }
  // The dashboard seals input to this process. Railway's app server relays
  // ciphertext only. Restarting the worker expires any outstanding forms.
  const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:3072});
  const spki=publicKey.export({format:'der',type:'spki'}).toString('base64');
  const challenges=new Map();
  function ticket(){
    const nonce=crypto.randomBytes(24).toString('hex');
    if(challenges.size>=32)challenges.delete(challenges.keys().next().value);
    challenges.set(nonce,Date.now()+600000);
    return {nonce,spki};
  }
  function open(box,action){
    const data=Buffer.from(box,'base64');
    const session=crypto.privateDecrypt({key:privateKey,oaepHash:'sha256'},data.subarray(0,384));
    const payload=decrypt(session,data.subarray(384,396),data.subarray(396));
    const until=challenges.get(payload.nonce);
    if(!until||!challenges.delete(payload.nonce)||until<Date.now()||payload.action!==action)throw Error('Expired form');
    return payload;
  }
  return {read,write,ticket,open};
}
module.exports={vault};
