'use strict';
const {keyFor}=require('../collaboration-store');

// An operator may share one repo with one explicitly approved participant
// for this occurrence. A rejoin, an additional listener or a new recording
// invalidates the share. This grants no identity or other client access.
function occurrenceShare(grant,meeting,present,now){
  if(!grant || present.length!==1 || !meeting.origin.direct || meeting.origin.calendar ||
     grant.sponsor!==meeting.origin.user || grant.room!==meeting.room.id ||
     !Number.isSafeInteger(grant.repo) || !Number.isSafeInteger(grant.issued) ||
     !Number.isSafeInteger(grant.expires) || grant.issued>now || grant.expires<=now ||
     grant.expires-grant.issued>15*60000)return;
  const [id,p]=present[0];
  if(!p.recording || p.recording!==grant.recording || String(id)!==grant.participant ||
     !p.admittedAt || p.admittedAt>grant.issued)return;
  return {sponsor:grant.sponsor,repo:grant.repo,expires:grant.expires};
}

async function githubAudience({current,scope,meeting,bot,store,access}){
  const team=meeting.origin.team;
  if(!current?.fromAdmission || current.uncertain || !scope)return;
  const present=[...current].filter(([,p])=>p.present);
  if(!present.length)return;
  const projects=scope.resources.map(k=>scope.catalog[k]).filter(r=>r?.type==='teamwork').map(r=>String(r.projectId));
  const users=present.every(([,p])=>p.stableId&&p.joinedAt)
    ? await access.accounts(present.map(([,p])=>p.stableId),team) : [];
  const share=!users.length && present.length===1 && bot && meeting.bot===bot
    ? occurrenceShare(await store.read(keyFor('githubshare',bot)),meeting,present,Date.now()) : undefined;
  return {spoken:true,team,users,share,projects,revision:scope.revision};
}
module.exports={githubAudience};
