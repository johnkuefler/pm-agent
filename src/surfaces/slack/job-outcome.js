'use strict';

const {isVideo}=require('./video-note');
const {isRollover}=require('./project-rollover');
const {NATIVE_CONNECTION,MOVE_TOOL}=require('../../integrations/teamwork-subtask-move');
const isMove=job=>job.connection_id===NATIVE_CONNECTION && job.tool_name===MOVE_TOOL;
const isBrowser=job=>job.connection_id==='native-nora-browser'&&job.tool_name==='browser_task';
const isBrief=job=>job.connection_id==='native-nora-brief' && job.tool_name==='portfolio_brief';

function failed(job,result) {
  if(!result || result.isError || result.error || result.verified===false || result.ok===false || result.success===false)return true;
  if(isBrowser(job))return !result.text;
  if(isMove(job)||isRollover(job))return result.verified!==true;
  if(isVideo(job))return !result.file;
  if(isBrief(job))return !result.text || !result.inputs?.length;
  return false;
}

function render(job,renderResult) {
  const result=job.result;
  if(job.status==='interrupted')return {text:'I lost confirmation during a restart. I did not retry the action. Please check the destination before retrying.'};
  if(isBrowser(job)&&job.status==='done'&&result?.text)return {text:result.text};
  if(isMove(job) && result?.parent_url && result.parent_name && Array.isArray(result.moved) &&
    Array.isArray(result.remaining) && Array.isArray(result.already)) {
    const parent=require('./verified-task-reply').taskLink(result.parent_url,result.parent_name);
    const count=result.moved.length;
    return {text:'I moved '+count+(count===1?' task':' tasks')+' under '+parent+'.'+
      (result.already.length?' '+result.already.length+' were already there.':'')+
      (result.remaining.length?' I ran out of time with '+result.remaining.length+' left.':'')};
  }
  if((isMove(job)||isRollover(job)) && result?.message)return {text:result.message};
  if(isVideo(job) && result?.file)return {file:result.file};
  if(isVideo(job) && result?.message)return {text:result.message};
  if(isBrief(job)&&job.args?.prep&&job.status!=='done')return {text:'I couldn’t verify enough current information for your meeting brief.'};
  if(isBrief(job))return {text:result?.text || 'I couldn’t verify a current briefing. No action was taken.'};
  if(job.status!=='done')return {text:'I couldn’t verify completion. Please check the destination before retrying to avoid a duplicate.'};
  return {text:renderResult(result,job.label || job.tool_name)};
}
module.exports={failed,render,isBrief,isMove,isBrowser,isRollover};
