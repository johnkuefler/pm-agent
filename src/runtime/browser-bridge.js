'use strict';

const {WebSocketServer}=require('ws');
const {randomUUID,randomBytes,createPublicKey,verify}=require('node:crypto');

// One outbound training worker. A server challenge keeps stale/replayed
// sessions out. No inbound desktop port or reusable session bearer.
function browserBridge(server,key=process.env.NORA_BROWSER_PUBLIC_KEY) {
  if(!key)return null;
  let pub;
  try{pub=createPublicKey({key:Buffer.from(key,'base64'),type:'spki',format:'der'});
  }catch{return null;}
  if(pub.asymmetricKeyType!=='ed25519')return null;
  const wss=new WebSocketServer({noServer:true,maxPayload:3*1024*1024});
  let active,leased=false;
  const preview=require('./browser-preview').browserPreview();
  function accept(socket){
    const nonce=randomBytes(32).toString('hex');
    const deadline=setTimeout(()=>socket.terminate(),5000);
    socket.on('error',()=>socket.terminate());
    socket.send(nonce);
    socket.once('message',proof=>{
      clearTimeout(deadline);
      if(proof.length!==64||!verify(null,Buffer.from(nonce),pub,proof)||active)return socket.terminate();
      active=socket;
      let pending,alive=true;
      socket.on('pong',()=>{alive=true;});
      const beat=setInterval(()=>{
        if(!alive)return socket.terminate();
        alive=false;socket.ping();
      },20000);
      socket.once('close',()=>{
        clearInterval(beat);if(active===socket){active=null;preview.clear();}
        pending?.reject(Error('Browser disconnected'));
      });
      socket.on('message',bytes=>{
        try{
          const r=JSON.parse(bytes.toString());
          if(!pending||r.id!==pending.id)return socket.terminate();
          if(!r.ok)pending.reject(Error('Training session unavailable'));
          else pending.resolve(r.result);
        }catch{socket.terminate();}
      });
      socket.rpc=cmd=>new Promise((resolve,reject)=>{
        if(pending||active!==socket||socket.readyState!==1)return reject(Error('Worker unavailable'));
        const id=randomUUID();
        const timer=setTimeout(()=>socket.terminate(),['open','studioOpen'].includes(cmd.op)?90000:cmd.op==='connections'?95000:['webStart','webNext','submitForm'].includes(cmd.op)?41000:18000);
        const settle=fn=>v=>{clearTimeout(timer);pending=null;fn(v);};
        pending={id,resolve:settle(resolve),reject:settle(reject)};
        socket.send(JSON.stringify({id,cmd}));
      });
      socket.send('ready');
    });
  }
  server.on('upgrade',(r,s,h)=>{
    if(r.url!=='/ws/training')return;
    if(r.headers.origin||active||process.env.NORA_TEST_MODE==='1')return s.destroy();
    wss.handleUpgrade(r,s,h,accept);
  });
  return {
    ready:()=>Boolean(active&&!leased),
    watch:revision=>active?preview.read(revision):{phase:'offline'},
    async run(fn){
      const socket=active;
      if(!socket||leased)throw Error('No available browser');
      leased=true;
      let live=true;
      const rpc=cmd=>live&&socket===active?socket.rpc(cmd):Promise.reject(Error('Browser lease expired'));
      try{return await fn(rpc,(...args)=>{
        if(live&&socket===active)preview.show(...args);
      });}
      finally{
        live=false;
        preview.clear();
        await socket.rpc({op:'close'}).catch(()=>socket.terminate());
        leased=false;
      }
    }
  };
}
module.exports={browserBridge};
