'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {generateKeyPairSync,sign,createPublicKey,createPrivateKey}=require('node:crypto');
const WebSocket=require('ws');
const {hosted,home}=require('./settings');
const {launch}=require('./session');
const file=path.join(home,'device.pem');
if(hosted||process.argv[2]==='pair'){
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  if(!fs.existsSync(file))fs.writeFileSync(file,generateKeyPairSync('ed25519').privateKey.export(
    {format:'pem',type:'pkcs8'}),{flag:'wx',mode:0o600});
}
if(process.argv[2]==='pair'){
  console.log(createPublicKey(fs.readFileSync(file)).export({type:'spki',format:'der'}).toString('base64'));
  process.exit(0);
}
const identity=createPrivateKey(fs.readFileSync(file));
const accounts=hosted?require('./connections').connections(require('./vault').vault(home,process.env.NORA_CONNECTIONS_KEY)):null;
let retry=2000;
function connect(){
  const socket=new WebSocket('wss://pm-agent-production-c49e.up.railway.app/ws/training',
    {handshakeTimeout:12000,maxPayload:12288,perMessageDeflate:false});
  let state='challenge',busy=false,session,idle;
  const end=async()=>{clearTimeout(idle);const w=session;session=null;await w?.close().catch(()=>{});};
  let watchdog;
  const reset=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>socket.terminate(),65000);};
  socket.on('open',reset);
  socket.on('ping',reset);
  socket.on('error',()=>socket.terminate());
  socket.on('close',async()=>{
    if(state==='ready')console.log('Disconnected',new Date().toISOString());
    clearTimeout(watchdog);
    await end();
    setTimeout(connect,retry+Math.random()*1000);
    retry=Math.min(90000,retry*2);
  });
  socket.on('message',async bytes=>{
    const data=bytes.toString();
    if(state==='challenge'&&/^[a-f0-9]{64}$/.test(data)){
      socket.send(sign(null,bytes,identity));state='pending';reset();return;
    }
    if(state==='pending'&&data==='ready'){
      console.log('Paired',new Date().toISOString());state='ready';retry=2000;return;
    }
    if(state!=='ready'||busy)return socket.terminate();
    busy=true;
    let id;
    try{
      const packet=JSON.parse(data),cmd=packet.cmd;
      id=packet.id;
      clearTimeout(idle);
      let result=null;
      if(cmd.op==='close'){await end();console.log('Session closed',new Date().toISOString());}
      else if(cmd.op==='studioOpen'&&hosted&&!session){
        session=await require('./studio').studio(cmd.url);
        result=await session.perform(cmd);
        idle=setTimeout(end,60000);
      }else if(cmd.op==='siteValid'&&hosted&&!session){
        result={valid:accounts.valid(cmd)};
      }else if(cmd.op==='webStart'&&hosted&&!session){
        session=await accounts.web(cmd);
        result=await session.perform(cmd);
        idle=setTimeout(end,60000);
      }else if(cmd.op==='connections'&&accounts&&!session){
        result=await accounts.manage(cmd);
      }else if(cmd.op==='open'&&accounts&&!session){
        const active=await accounts.open(cmd.space,cmd.scenario);
        session=active.worker;
        result=active.first;
        idle=setTimeout(end,60000);
      }else{
        if(cmd.op==='open'&&!session&&!hosted)session=await launch(cmd.space,undefined,cmd.scenario);
        if(!session)throw Error('Not open');
        result=await session.perform(cmd);
        idle=setTimeout(end,60000);
      }
      if(socket.readyState!==1){await end();return;}
      socket.send(JSON.stringify({id,ok:true,result}));
    }catch{
      await end();
      console.warn('Training session unavailable',new Date().toISOString());
      if(socket.readyState===1)socket.send(JSON.stringify({id,ok:false}));
    }finally{busy=false;}
  });
}
connect();
