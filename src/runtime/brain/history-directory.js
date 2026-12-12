'use strict';
const {keyFor}=require('../collaboration-store');
const {emailHash}=require('../../integrations/staff-directory');
const {accountKey}=require('./agency-access');

// A directory enrollment is evidence for meeting history only. It cannot
// authorize a task, take control of a microphone or create a manual link.
const directoryKey=keyFor('historydirectory','zoom');
async function enroll({pairs,store,access,staff,apply=false,now=Date.now}){
  if(!staff?.workspace||!Array.isArray(pairs)||!pairs.length||pairs.length>200)throw Error('Invalid directory');
  const entries={},users=new Set();
  for(const [email,account] of pairs){
    if(!/^[a-z0-9._+-]+@limelightmarketing\.com$/i.test(email)||!/^[a-z0-9_-]{22}$/i.test(account))throw Error('Invalid directory row');
    const hash=emailHash(email),key=accountKey(account);
    const matches=Object.keys(staff.ids).filter(u=>staff.ids[u].hash===hash);
    const user=matches[0],prior=await store.read(key);
    if(matches.length!==1||entries[key]||users.has(user)||prior&&(prior.user!==user||prior.team!==staff.workspace))throw Error('Ambiguous identity');
    users.add(user);
    entries[key]={user,hash,person:staff.ids[user].person};
  }
  const members=await access.verifiedStaff([...users],staff.workspace);
  if(!members||Object.values(entries).some(({hash,person},i)=>members[i]?.hash!==hash||members[i].person.id!==person))throw Error('Unverified staff');
  if(apply)await store.update(directoryKey,()=>({entries,team:staff.workspace,checked:now()}));
  return users.size;
}
function historyDirectory({store,access,workspace}){
  async function resolve(users,ids){
    const team=workspace();
    if(!team||(!users?.length&&!ids?.length))return new Map();
    const [dir,manual]=await Promise.all([store.read(directoryKey),store.scan('zoomidentity')]);
    const links=new Map(Object.entries(dir?.team===team?dir.entries:{}));
    for(const {key,value} of manual){
      if(value.team!==team||links.has(key)&&links.get(key).user!==value.user)links.delete(key);
      else if(!links.has(key))links.set(key,{user:value.user});
    }
    const wanted=users||[...new Set(ids.map(id=>links.get(accountKey(id))?.user))];
    if(wanted.some(u=>!u||![...links.values()].some(l=>l.user===u)))return new Map();
    const members=await access.verifiedStaff(wanted,team);
    if(!members)return new Map();
    for(const [key,link] of links){
      const m=members[wanted.indexOf(link.user)];
      if(!m||link.hash&&(m.hash!==link.hash||m.person.id!==link.person))links.delete(key);
    }
    return links;
  }
  async function audience(ids,team){
    if(team!==workspace()||!ids?.length||ids.some(id=>!id))return [];
    const links=await resolve(null,ids),users=ids.map(id=>links.get(accountKey(id))?.user);
    return users.every(Boolean)?[...new Set(users)].sort():[];
  }
  return {resolve,audience};
}
module.exports={directoryKey,enroll,historyDirectory};
