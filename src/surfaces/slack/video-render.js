'use strict';

// Reuse the six mouth poses baked from the approved meeting avatar. The
// separate FFmpeg process receives only local assets and one PCM take.
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile);
const fps=24, stride=48000/fps;
function poses(pcm) {
  const commands=[];
  let last=-1, smooth=0;
  for(let i=0;i<pcm.length;i+=stride){
    let power=0;
    for(let j=i;j+1<Math.min(pcm.length,i+stride);j+=2)power+=pcm.readInt16LE(j)**2;
    const energy=Math.sqrt(power/(stride/2));
    smooth=Math.max(Math.min(5,Math.sqrt(energy/155)),smooth*.55);
    const pose=Math.round(smooth);
    if(pose!==last)commands.push((i/48000).toFixed(5)+' crop@mouth x '+(pose*448)+';');
    last=pose;
  }
  return commands.join('\n');
}
function stamp(ms){
  const cs=Math.floor(ms/10);
  return '0:00:'+String(Math.floor(cs/100)).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0');
}
function subtitles(words,end){
  const lines=[];
  let group='',start=0;
  for(const w of words){
    if(!Number.isFinite(w.at)||w.at<0||w.at>end||typeof w.text!=='string'||/[\\{}\r\n]/.test(w.text))throw Error('Invalid caption');
    if((group.length>36 || (group.length>=12 && /[.!?]$/.test(group))) && /^\s/.test(w.text)){
      lines.push({start,text:group.trim()});start=w.at;group='';
    }
    group+=w.text;
  }
  if(group.trim())lines.push({start,text:group.trim()});
  return '[Script Info]\nPlayResX: 1920\nPlayResY: 1080\n[V4+ Styles]\n'+
    'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\n'+
    'Style: Default,Lato,62,&H00FFFFFF,&H00FFFFFF,&H001D1110,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,234,234,0,1\n[Events]\n'+
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'+
    lines.map(({start,text},i)=>'Dialogue: 0,'+stamp(start)+','+stamp(lines[i+1]?.start??end)+',Default,,0,0,0,,{\\pos(960,932)}'+text).join('\n');
}
async function render({pcm,words}){
  if(!pcm?.length || pcm.length>32*48000 || !words?.length)throw Error('No usable recording');
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'nora-preview-'));
  try{
    const sound=Buffer.concat([pcm,Buffer.alloc(24000)]), end=sound.length/48;
    await fs.writeFile(path.join(cwd,'voice.raw'),sound);
    await fs.writeFile(path.join(cwd,'motion.txt'),poses(sound));
    await fs.writeFile(path.join(cwd,'words.ass'),subtitles(words,end));
    const plate=path.join(__dirname,'nora-note.jpg');
    const strip=path.resolve(__dirname,'../../../public/approved-avatar/poses.webp');
    const filter='[0:v]split[a][b];[b]crop=1920:236:0:844[box];'+
      '[1:v]format=rgba,sendcmd=f=motion.txt,crop@mouth=448:448:0:0,scale=856:856[face];'+
      '[a][face]overlay=1000:18[scene];[scene][box]overlay=0:844,ass=words.ass,scale=1280:720[out]';
    const still=file=>['-threads','1','-loop','1','-framerate',String(fps),'-i',file];
    await run('ffmpeg',['-nostdin','-hide_banner','-loglevel','error',...still(plate),...still(strip),
      '-f','s16le','-ar','24000','-ac','1','-i','voice.raw','-filter_complex_threads','1','-filter_complex',filter,
      '-map','[out]','-map','2:a','-t',String(end/1000),'-c:v','libx264','-threads','2','-crf','18','-preset','veryfast',
      '-pix_fmt','yuv420p','-c:a','aac','-ar','48000','-b:a','128k','-movflags','+faststart','note.mp4'],
      {cwd,timeout:45000,windowsHide:true,maxBuffer:32768});
    return await fs.readFile(path.join(cwd,'note.mp4'));
  }finally{await fs.rm(cwd,{recursive:true,force:true});}
}
module.exports={poses,subtitles,render};
