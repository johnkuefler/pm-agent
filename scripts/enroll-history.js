'use strict';
// Supply a reviewed Zoom admin directory as JSON pairs on stdin. Never
// accept participant names, calendar invitees or claimed addresses as proof.
const db=require('../db');
const {enroll}=require('../src/runtime/brain/history-directory');
const {agencyAccess}=require('../src/runtime/brain/agency-access');
const {collaborationStore}=require('../src/runtime/collaboration-store');
const axios=require('axios');
async function run(){
  if(!process.env.DATABASE_URL&&!process.env.DATABASE_PUBLIC_URL)throw Error();
  let raw='';
  for await(const chunk of process.stdin){raw+=chunk;if(raw.length>50000)throw Error();}
  const store=collaborationStore({db,directory:process.cwd()});
  const twGet=async path=>(await axios.get(process.env.TEAMWORK_BASE_URL+path,{
    auth:{username:process.env.TEAMWORK_API_KEY,password:''},timeout:10000,maxRedirects:0})).data;
  const slack=async(method,params)=>{
    if(method!=='users.info')throw Error();
    return (await axios.get('https://slack.com/api/users.info',{params,timeout:6000,maxRedirects:0,
      headers:{Authorization:'Bearer '+process.env.SLACK_BOT_TOKEN}})).data;
  };
  const access=agencyAccess({db,store,twGet,slack});
  const apply=process.argv.includes('--apply');
  const total=await enroll({pairs:JSON.parse(raw),access,store,staff:await db.getState('agency-staff-directory'),apply});
  console.log(apply?'History directory replaced':'Verified only',total);
}
run().catch(()=>{console.error('Directory verification failed');process.exitCode=1;}).finally(()=>db.close());
