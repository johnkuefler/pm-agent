'use strict';

// Run WebRTC and codec bindings away from the meeting server. A bad transport
// or encoder must never take down other calls. Only shared screen images enter here.
const rtc=require('node-datachannel');
const Opus=require('opusscript');
const {randomInt}=require('node:crypto');
const {spawn}=require('node:child_process');

function payload(packet){
  if(packet.length<12 || packet[0]>>>6!==2 || (packet[1]&127)!==111)return;
  let offset=12+4*(packet[0]&15);
  if(packet[0]&16){
    if(offset+4>packet.length)return;
    offset+=4+4*packet.readUInt16BE(offset+2);
  }
  const end=packet.length-((packet[0]&32)?packet.at(-1):0);
  if(offset<end)return packet.subarray(offset,end);
}

function encode(jpeg){
  return new Promise((resolve,reject)=>{
    const proc=spawn('ffmpeg',['-nostdin','-loglevel','error','-threads','1','-f',jpeg[0]===137?'png_pipe':'mjpeg','-i','pipe:0',
      '-frames:v','1','-an','-vf','scale=trunc(iw/2)*2:trunc(ih/2)*2','-pix_fmt','yuv420p',
      '-c:v','libx264','-threads','2','-profile:v','baseline','-level:v','3.1','-tune','zerolatency',
      '-preset','veryfast','-crf','22','-f','h264','pipe:1'],{stdio:['pipe','pipe','ignore'],windowsHide:true,timeout:3000});
    const chunks=[];
    proc.stdout.on('data',b=>chunks.push(b));
    proc.stdin.on('error',()=>{});
    proc.on('error',reject);
    proc.on('close',c=>c===0 && chunks.length?resolve(Buffer.concat(chunks)):reject(Error('encoder')));
    proc.stdin.end(jpeg);
  });
}

function run(){
  const pc=new rtc.PeerConnection('meeting',{iceServers:[],disableAutoNegotiation:true});
  const codec=new Opus(24000,1,Opus.Application.VOIP);
  const ssrc=randomInt(1,0x7ffffffe);
  const audio=new rtc.Audio('0','SendRecv');
  audio.addOpusCodec(111);
  audio.addSSRC(ssrc,'nora','meeting','audio');
  const mic=pc.addTrack(audio);
  const video=new rtc.Video('1','SendOnly');
  video.addH264Codec(102,'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f');
  video.addSSRC(ssrc+1,'nora','meeting','screen');
  const track=pc.addTrack(video);
  const timing=new rtc.RtpPacketizationConfig(ssrc+1,'nora',102,90000);
  const packer=new rtc.H264RtpPacketizer('StartSequence',timing,1100);
  packer.addToChain(new rtc.RtcpSrReporter(timing));
  packer.addToChain(new rtc.RtcpNackResponder());
  track.setMediaHandler(packer);
  const channel=pc.createDataChannel('oai-events');
  let seq=randomInt(65536),clock=randomInt(0xffffffff),remainder=Buffer.alloc(0),last,frame,ready=false,closed=false;
  const send=m=>{if(!closed && process.connected)process.send(m);};
  function end(){
    if(closed)return;
    closed=true;
    pc.close();
    setTimeout(()=>process.exit(0),100);
  }
  function output(packet){
    const data=payload(packet);
    if(!ready||!data||closed)return;
    const n=packet.readUInt16BE(2);
    if(last!=null && (((n-last)&65535)>32767 || n===last))return;
    last=n;
    const pcm=codec.decode(data);
    if(pcm.length)send({audio:pcm});
  }
  mic.onMessage(output);
  pc.onTrack(t=>{if(t.mid()==='0')t.onMessage(output);});
  function picture(){
    if(!frame||!ready||!track.isOpen())return;
    timing.timestamp=Math.floor(performance.now()*90)>>>0;
    if(!track.sendMessageBinary(frame))throw Error('video');
  }
  function input(bytes){
    const pcm=remainder.length?Buffer.concat([remainder,bytes]):bytes;
    let pos=0;
    // Opus always uses a 48 kHz RTP clock, even with 24 kHz PCM input.
    for(;pos+960<=pcm.length;pos+=960){
      const encoded=codec.encode(pcm.subarray(pos,pos+960),480);
      const packet=Buffer.alloc(12+encoded.length);
      packet[0]=128;packet[1]=111;packet.writeUInt16BE(seq++&65535,2);
      packet.writeUInt32BE(clock,4);packet.writeUInt32BE(ssrc,8);
      clock=(clock+960)>>>0;
      encoded.copy(packet,12);
      mic.sendMessageBinary(packet);
    }
    remainder=pcm.subarray(pos);
  }
  pc.onStateChange(state=>{if(['disconnected','failed','closed'].includes(state))end();});
  channel.onClosed(end);
  channel.onMessage(raw=>{
    const event=JSON.parse(String(raw));
    if(event.type==='session.started'){
      if(event.session?.model!=='gpt-live-1.2'||!track.isOpen()||!mic.isOpen())return end();
      ready=true;send({ready:true});return;
    }
    if(ready && event.type!=='session.output_audio.delta')send({event});
  });
  pc.onGatheringStateChange(s=>{if(s==='complete')send({offer:pc.localDescription().sdp});});
  process.on('disconnect',end);
  process.on('message',async m=>{
    if(closed)return;
    if(m.answer)return pc.setRemoteDescription(m.answer,'answer');
    if(!ready)return;
    if(m.jpeg){
      const encoded=await encode(m.jpeg);
      if(closed)return;
      frame=encoded;
      picture();
      send({sent:true});
    }else if(m.audio)input(m.audio);
    else if(m.control)channel.sendMessage(m.control);
  });
  // A stationary desktop still needs a live keyframe cadence for the receiver.
  setInterval(picture,500).unref();
  pc.setLocalDescription();
}

if(require.main===module)run();
module.exports={payload};
