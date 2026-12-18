'use strict';

const {spawn}=require('node:child_process');
const end=Buffer.from([255,217]);

// H.264 deltas depend on earlier frames. Decode only the admitted presenter,
// off the meeting thread. Sample after decoding, never buffer a playback queue.
function shareDecoder({frame,failed,signal,run=spawn}){
  const proc=run('ffmpeg',['-hide_banner','-nostdin','-loglevel','error','-probesize','32',
    '-analyzeduration','0','-flags','low_delay','-threads','1','-f','h264','-i','pipe:0',
    '-an','-vf',"scale=w='min(1280,iw)':h='min(900,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-threads','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],
    {windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot},stdio:['pipe','pipe','ignore']});
  let pending=Buffer.alloc(0),done=false;
  function stop(){
    if(done)return;
    done=true;
    pending=Buffer.alloc(0);
    proc.kill();
    if(!signal.aborted)failed();
  }
  signal.addEventListener('abort',stop,{once:true});
  proc.once('error',stop);
  proc.once('exit',stop);
  proc.stdin.on('error',stop);
  proc.stdout.on('error',stop);
  proc.stdout.on('data',chunk=>{
    if(done)return;
    pending=Buffer.concat([pending,chunk]);
    let i;
    while((i=pending.indexOf(end))>=0){
      const jpeg=pending.subarray(0,i+2);
      pending=pending.subarray(i+2);
      if(jpeg.length<4 || jpeg.readUInt16BE()!==0xffd8)return stop();
      frame(jpeg);
    }
    if(pending.length>2000000)stop();
  });
  return bytes=>{
    if(done || signal.aborted)return;
    if(proc.stdin.writableLength>2000000)return stop();
    proc.stdin.write(bytes);
  };
}
module.exports={shareDecoder};
