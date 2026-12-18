'use strict';

const {signIn}=require('./teamwork-login');
const {launch}=require('./session');

function connections(store,login=signIn,start=launch){
  let pending;
  const now=()=>new Date().toISOString();
  // A worker can reconnect while the prior socket is still awaiting login.
  // Only the account that started that operation may receive its result.
  const current=item=>{
    const saved=store.read().teamwork;
    return saved?.enabled&&saved.grant===item.grant;
  };
  const update=fields=>{
    const entries=store.read();
    if(!entries.teamwork)throw Error('Missing connection');
    entries.teamwork={...entries.teamwork,...fields,checked:now()};
    store.write(entries);
  };
  const reset=async()=>{const old=pending;pending=null;await old?.close().catch(()=>{});};
  function status(){
    const entries=store.read();
    const accounts=Object.entries(entries).map(([id,{label,enabled,state,checked}])=>({
      id,label,enabled,state:state==='challenge'&&(!pending||pending.until<Date.now())?'expired':state,checked
    }));
    return {accounts,...store.ticket()};
  }
  async function renew(code){
    const item=store.read().teamwork;
    if(!item?.enabled)throw Error('Connection disabled');
    if(!code&&Date.now()-(item.lastAttempt||0)<30000)throw Error('Please wait');
    const challenge=pending;
    if(code){
      if(!challenge||challenge.until<Date.now())throw Error('Expired');
      pending=null;
    }else await reset();
    if(!current(item))throw Error('Connection changed');
    // A failed automatic renewal stops further attempts until an operator
    // intervenes. Never let a stream of DMs repeatedly submit a bad login.
    update({session:null,state:'expired',lastAttempt:Date.now()});
    const result=code?await challenge.verify(code):await login(item);
    if(!current(item)){
      await result.close?.().catch(()=>{});
      throw Error('Connection changed');
    }
    if(result.verify){
      pending={...result,until:Date.now()+120000};
      update({state:'challenge'});
      return;
    }
    if(!result.session)throw Error('Sign-in incomplete');
    update({state:'unverified',session:result.session});
    return result.session;
  }
  async function open(space,scenario){
    const item=store.read().teamwork;
    if(!item?.enabled||!item.session)throw Error('Training login required');
    const attempt=async session=>{
      const w=await start(space,session,scenario);
      try{
        if(!current(item))throw Error('Connection changed');
        const first=await w.perform({op:'open'});
        if(!current(item))throw Error('Connection changed');
        update({state:'connected'});
        return {worker:w,first};
      }catch(e){
        const expired=w.signedOut();
        await w.close().catch(()=>{});
        if(!current(item))throw Error('Connection changed');
        if(expired)return null;
        update({state:'unavailable'});
        throw e;
      }
    };
    let result=await attempt(item.session);
    if(!result){
      const fresh=await renew();
      if(fresh)result=await attempt(fresh);
      if(!result){
        if(fresh)update({state:'expired',session:null});
        throw Error('Training login required');
      }
    }
    if(result.first?.view)result.first.grant=item.grant||'initial';
    return result;
  }
  async function manage({action,id,box}){
    if(action==='status')return status();
    const entries=store.read();
    if(action==='save'){
      const input=store.open(box,action);
      const {label,email,password,platform}=input;
      if(typeof email!=='string'||!/^.{1,254}$/.test(email)||typeof password!=='string'||!password.length||password.length>512)
        throw Error('Invalid account');
      if(platform==='teamwork'){
        if(!/^[^\s@]+@[^\s@]+$/.test(email))throw Error('Invalid email');
        await reset();
        entries.teamwork={label:'Teamwork training',grant:require('node:crypto').randomUUID(),email,password,enabled:true,state:'saved',checked:null,
          lastAttempt:entries.teamwork?.lastAttempt||0};
      }else if(platform==='site'&&Object.keys(entries).length<24){
        const site=await require('./approved-site').enroll(input);
        const current=store.read();
        if(Object.values(current).some(a=>a.origin===site.origin&&a.actors.some(v=>site.actors.includes(v))))throw Error('Remove existing grant first');
        current[site.grant]=site;
        store.write(current);
        return status();
      }else if(platform==='reserve'&&typeof label==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,46}$/.test(label)&&Object.keys(entries).length<24){
        entries[require('node:crypto').randomUUID()]={label,email,password,enabled:false,state:'reserved',checked:null};
      }else throw Error('Unsupported platform');
      store.write(entries);
    }else if(!Object.hasOwn(entries,id))throw Error('Unknown account');
    else if(action==='remove'){
      if(id==='teamwork')await reset();
      delete entries[id];
      store.write(entries);
    }else if(id!=='teamwork')throw Error('No adapter for account');
    else if(action==='pause'||action==='resume'){
      await reset();
      update({grant:require('node:crypto').randomUUID(),enabled:action==='resume',session:null,state:action==='resume'?'saved':'paused'});
    }else if(action==='test'||action==='verify'){
      if(!entries.teamwork.enabled)throw Error('Paused');
      if(action==='verify'){
        const {code}=store.open(box,action);
        if(!/^\d{6}$/.test(code))throw Error('Invalid code');
        await renew(code);
      }else if(!entries.teamwork.session)await renew();
      if(store.read().teamwork.session){
        const {worker}=await open('launch');
        await worker.close();
      }
    }else throw Error('Unsupported operation');
    return status();
  }
  return {open,manage,web:cmd=>require('./approved-site').openSite(store,cmd),
    valid:cmd=>require('./approved-site').valid(store,cmd.grant,cmd.viewer)};
}
module.exports={connections};
