'use strict';

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);
const fps=24, stride=48000/fps;

async function narrate(lesson,speaker,style,actor,safe){
  const takes=[],deadline=Date.now()+165000;
  let next=0,retries=Math.max(2,Math.ceil(lesson.lines.length/2)),failed=false;
  // Two short, bounded takes at once. Retry only private audio, never publication.
  async function lane(){
    while(!failed&&next<lesson.lines.length){
      const index=next++,line=lesson.lines[index];
      if(!safe(line))throw Error('Invalid narration');
      for(let attempt=0;attempt<2;attempt++){
        if(failed||Date.now()>deadline)throw Error('Recording deadline');
        const take=await speaker.record(line,style+' Conversational walkthrough. Keep a clear, steady pace. No stage directions. Read exactly.',actor).catch(()=>null);
        if(take&&speaker.matches(line,take.words)&&safe(take.words.map(w=>w.text).join(''))){
          takes[index]=take;
          break;
        }
        if(attempt||retries--<=0){failed=true;throw Error('Take mismatch');}
      }
    }
  }
  const lanes=await Promise.allSettled([lane(),lane()]);
  if(lanes.some(x=>x.status==='rejected'))throw Error('Unverified narration');
  return takes;
}

// The live provider's word clock begins after its connection pre-roll.
// Trim by energy first and align captions relative to the first spoken word.
function timeline(takes){
  const tracks=[],level=[],chapters=[],captions=[];
  for(const {pcm,words} of takes){
    if(!Buffer.isBuffer(pcm)||pcm.length>32*48000||!words.length)throw Error('Missing narration');
    const energy=[];
    for(let i=0;i+stride<=pcm.length;i+=stride){
      let power=0;
      for(let j=i;j<i+stride;j+=2)power+=pcm.readInt16LE(j)**2;
      energy.push(Math.sqrt(power/(stride/2)));
    }
    const first=energy.findIndex(e=>e>220),last=energy.findLastIndex(e=>e>220);
    if(first<0||last-first<fps||level.length+last-first>fps*100)throw Error('Invalid speech length');
    const from=Math.max(first-3,0),to=Math.min(last+6,energy.length);
    const start=level.length,peak=energy.slice(first,last+1).sort((a,b)=>a-b)[Math.floor(.94*(last-first))];
    if(peak<400)throw Error('Speech too quiet');
    const rms=Math.sqrt(energy.slice(first,last+1).reduce((v,x)=>v+x*x,0)/(last-first+1));
    const samples=Buffer.from(pcm.subarray(from*stride,to*stride));
    for(let i=0;i<samples.length;i+=2){
      const fade=Math.min(1,i/320,(samples.length-i)/400);
      samples.writeInt16LE(Math.round(31500*Math.tanh(samples.readInt16LE(i)*4200/rms/31500)*fade),i);
    }
    tracks.push(samples);
    const open=i=>Math.min(1,Math.max(0,((energy[i]||0)-185)/(peak-185))**.74);
    for(let i=from;i<to;i++)level.push(.15*open(i-1)+.6*open(i)+.25*open(i+1));
    const offset=words.find(w=>w.text.trim())?.at;
    let caption;
    for(const w of words){
      if(!Number.isFinite(w.at)||w.at<0||!Number.isFinite(offset))throw Error('Invalid word timing');
      if(!w.text.trim()&&!caption)continue;
      if(!caption||(caption.txt.length>=38||caption.txt.length>=14&&/[.!?]$/.test(caption.txt))&&/^\s/.test(w.text)){
        const frame=start+first-from+Math.round((w.at-offset)*fps/1000);
        caption={frame:Math.min(level.length-1,Math.max(start,frame-3)),txt:''};
        captions.push(caption);
      }
      caption.txt+=w.text;
    }
    chapters.push({start,end:level.length});
  }
  tracks.push(Buffer.alloc(stride*14));
  for(let i=0;i<14;i++)level.push(0);
  chapters.at(-1).end=level.length;
  return {sound:Buffer.concat(tracks),level,chapters,captions:captions.map(c=>({...c,txt:c.txt.trim()}))};
}

async function render(lesson,takes){
  const {sound,...timing}=timeline(takes);
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'nora-tutorial-'));
  // Neither renderer nor encoder needs Slack, database or model credentials.
  const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:cwd,TMP:cwd,HOME:cwd};
  const options={cwd,windowsHide:true,env,maxBuffer:65536,timeout:120000};
  try{
    await fs.writeFile(path.join(cwd,'voice.raw'),sound);
    const {kind,title,headings,markers,clips,workspace}=lesson;
    await fs.writeFile(path.join(cwd,'frames.json'),JSON.stringify({...timing,kind,title,headings,markers,clips,workspace,examples:lesson.examples}));
    await run(process.execPath,[require.resolve('./frames')],options);
    const {stdout}=await run('ffprobe',['-v','error','-show_entries','stream=codec_name,duration,nb_frames,width,height:format=size',
      '-of','json','tutorial.mp4'],{...options,timeout:10000});
    const {streams,format}=JSON.parse(stdout);
    const vid=streams.find(s=>s.codec_name==='h264');
    if(streams.length!==2||!streams.some(s=>s.codec_name==='aac')||vid?.width!==1280||vid.height!==720||
        +vid.nb_frames!==timing.level.length||!streams.every(s=>Math.abs(+s.duration-sound.length/48000)<.1)||
        !(+format.size>0&&+format.size<=12e6))throw Error('Invalid video');
    await run('ffmpeg',['-nostdin','-loglevel','error','-xerror','-threads','2','-i','tutorial.mp4','-f','null','-'],{...options,timeout:25000});
    return await fs.readFile(path.join(cwd,'tutorial.mp4'));
  }finally{await fs.rm(cwd,{recursive:true,force:true});}
}
module.exports={narrate,timeline,render};
