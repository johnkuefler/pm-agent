'use strict';

const {randomUUID}=require('node:crypto');

// One memory-only still per active walkthrough. No screenshots from account
// management, raw RPCs, pending transitions, or older browser leases.
function browserPreview(){
  let current=null,expiry;
  function clear(){
    clearTimeout(expiry);
    current=null;
  }
  function show(phase,step,label,screen,pointer){
    clear();
    if(!['rehearsal','recording','working'].includes(phase)||!Number.isInteger(step)||step<0||step>9)return;
    current={phase,revision:randomUUID(),step};
    if(!screen)return;
    const {still,view}=screen;
    const workspace=/^\/app\/(?:time|work|projects|tasks|reports|planning)(?:\/[a-z][a-z-]*){0,3}( menu)?$/.test(view);
    if(!workspace&&!['Table','List','Board','task','Practice home','Practice list','Practice task','Practice comments'].includes(view)||typeof still!=='string'||still.length>400000||
        !/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(still)||typeof label!=='string'||label.length>80)return;
    current={...current,label,still};
    if(pointer&&Number.isInteger(pointer.x)&&Number.isInteger(pointer.y)&&
        pointer.x>=0&&pointer.x<1184&&pointer.y>=0&&pointer.y<620){
      current.point={x:pointer.x,y:pointer.y};
    }
    expiry=setTimeout(()=>show(phase,step),12000);
    expiry.unref();
  }
  function read(revision){
    if(!current)return {phase:'idle'};
    if(revision===current.revision)return {phase:current.phase,revision};
    return {...current};
  }
  return {clear,show,read};
}
module.exports={browserPreview};
