'use strict';
const crypto=require('node:crypto');
const axios=require('axios');
const {hash}=require('../runtime/brain/semantic-passages');

function config(){
  if(!process.env.NORA_GITHUB_APP)return;
  const c=JSON.parse(process.env.NORA_GITHUB_APP);
  if(!/^[\w-]+$/.test(c.org)||![c.owner,c.app].every(Number.isSafeInteger)||!c.pem||!c.secret)throw Error('Invalid GitHub binding');
  return c;
}
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(c,now){
  const t=Math.floor(now/1000);
  const payload=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iat:t-60,exp:t+480,iss:c.app});
  return payload+'.'+crypto.sign('RSA-SHA256',Buffer.from(payload),c.pem).toString('base64url');
}
function signed(c,raw,signature){
  if(!c?.secret||!Buffer.isBuffer(raw)||!/^sha256=[a-f0-9]{64}$/.test(signature||''))return false;
  return crypto.timingSafeEqual(crypto.createHmac('sha256',c.secret).update(raw).digest(),Buffer.from(signature.slice(7),'hex'));
}
function query(contents){
  const commits=contents?'refs(refPrefix:"refs/heads/",first:5,orderBy:{field:TAG_COMMIT_DATE,direction:DESC}){nodes{name target{... on Commit{history(first:5){nodes{oid committedDate messageHeadline author{user{login}}}}}}}} releases(first:5,orderBy:{field:CREATED_AT,direction:DESC}){nodes{tagName publishedAt isDraft isPrerelease}}':'';
  return 'query Activity($ids:[ID!]!){nodes(ids:$ids){... on Repository{id databaseId nameWithOwner owner{... on Organization{databaseId}} isArchived pushedAt '+commits+
    ' pullRequests(first:10,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title state isDraft baseRefName updatedAt mergedAt author{login} reviews(last:3){nodes{state submittedAt author{login}}}}}'+
    ' issues(first:6,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title state updatedAt author{login}}}'+
    ' deployments(first:6,orderBy:{field:CREATED_AT,direction:DESC}){nodes{databaseId environment commitOid createdAt latestStatus{state createdAt}}}}}}';
}
// Keep only short activity facts. No diff, commit body, comment, email, file,
// workflow log, provider URL or webhook payload is stored or given to the model.
function project(repo,node,runs,financial){
  if(node?.id!==repo.node||node.databaseId!==repo.id||node.owner?.databaseId!==repo.owner||
    node.nameWithOwner!==repo.fullName||!Array.isArray(runs))throw Error('GitHub repository changed');
  const events=[],seen=new Set(),base='https://github.com/'+repo.fullName;
  function safe(s){
    if(typeof s!=='string'||financial(s)||/https?:|@|[\w+/=-]{36,}|\b(?:gh[pousr]_|github_pat_|AKIA|sk-|bearer\s|password\s*[:=]|token\s*[:=])/i.test(s))return '';
    return s.replace(/[\u0000-\u001f<>|\u2014]/g,' ').trim().slice(0,150);
  }
  function add(kind,date,path,subject,state,user,sha){
    const at=Date.parse(date);
    if(!Number.isFinite(at)||!path||seen.has(path+' '+kind+' '+at))return;
    const text=[new Date(at).toISOString(),kind,safe(state),safe(subject),safe(user),/^[0-9a-f]{40}$/.test(sha)?sha.slice(0,10):''].filter(Boolean).join(' | ');
    if(financial(text)||financial(base+path))return;
    seen.add(path+' '+kind+' '+at);
    events.push({at,text,url:base+path});
  }
  for(const b of node.refs?.nodes||[])for(const v of b.target?.history?.nodes||[]){
    if(/^[0-9a-f]{40}$/.test(v.oid))add('commit',v.committedDate,'/commit/'+v.oid,v.messageHeadline,b.name,v.author?.user?.login,v.oid);
  }
  for(const p of node.pullRequests.nodes){
    if(!Number.isSafeInteger(p.number))continue;
    const path='/pull/'+p.number;
    add('PR #'+p.number,p.mergedAt||p.updatedAt,path,p.title,(p.isDraft?'draft ': '')+p.state+' to '+p.baseRefName,p.author?.login);
    for(const v of p.reviews.nodes)add('review of PR #'+p.number,v.submittedAt,path,p.title,v.state,v.author?.login);
  }
  for(const i of node.issues.nodes)if(Number.isSafeInteger(i.number))add('issue #'+i.number,i.updatedAt,'/issues/'+i.number,i.title,i.state,i.author?.login);
  for(const r of node.releases?.nodes||[])if(!r.isDraft&&safe(r.tagName))add('release',r.publishedAt,'/releases/tag/'+encodeURIComponent(r.tagName),r.tagName,r.isPrerelease?'pre-release':'published');
  for(const d of node.deployments.nodes)if(Number.isSafeInteger(d.databaseId))add('deployment',d.latestStatus?.createdAt||d.createdAt,'/deployments',d.environment,d.latestStatus?.state||'pending','',d.commitOid);
  for(const w of runs)if(Number.isSafeInteger(w.id)&&w.repository?.id===repo.id)add('workflow run',w.updated_at,'/actions/runs/'+w.id,w.name,w.conclusion||w.status,w.actor?.login,w.head_sha);
  events.sort((a,b)=>b.at-a.at||a.text.localeCompare(b.text));
  const rows=events.slice(0,80);
  return {...repo,rows,revision:hash(repo.fullName,repo.archived,rows)};
}
function githubClient(c,financial,http=axios,now=Date.now){
  let cached;
  async function request(path,token,signal,data){
    const result=await http.request({url:'https://api.github.com'+path,method:data?'POST':'GET',data,
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','User-Agent':'Nora-Activity'},
      timeout:12000,maxRedirects:0,maxContentLength:8*1024*1024,signal});
    return result.data;
  }
  async function token(signal){
    if(cached?.until>now())return cached;
    const app=jwt(c,now());
    const install=await request('/orgs/'+c.org+'/installation',app,signal);
    if(install.account?.id!==c.owner||install.app_id!==c.app||install.suspended_at||
      !Number.isSafeInteger(install.id)||Object.values(install.permissions).some(v=>v!=='read'))throw Error('GitHub installation scope');
    const auth=await request('/app/installations/'+install.id+'/access_tokens',app,signal,{});
    if(!auth.token||Object.values(auth.permissions).some(p=>p!=='read'))throw Error('GitHub token scope');
    return cached={value:auth.token,until:Date.parse(auth.expires_at)-120000,installation:install.id};
  }
  async function list(signal){
    const auth=await token(signal),rows=[];
    for(let page=1;page<=100;page++){
      const result=await request('/installation/repositories?per_page=100&page='+page,auth.value,signal);
      for(const r of result.repositories){
        if(r.owner?.id!==c.owner||!Number.isSafeInteger(r.id)||!r.node_id||!/^[-\w]+\/[.\w-]+$/.test(r.full_name)||
          r.full_name!==c.org+'/'+r.name)throw Error('GitHub directory mismatch');
        rows.push({id:r.id,owner:c.owner,node:r.node_id,fullName:r.full_name,archived:r.archived,disabled:r.disabled});
      }
      if(rows.length===result.total_count&&new Set(rows.map(x=>x.id)).size===rows.length)
        return rows.filter(r=>!r.disabled&&!financial(r.fullName));
      if(!result.repositories.length)break;
    }
    throw Error('Incomplete GitHub directory');
  }
  async function batch(repos,signal){
    const auth=await token(signal);
    const result=await request('/graphql',auth.value,signal,{query:query(c.contents),variables:{ids:repos.map(r=>r.node)}});
    if(result.errors?.length||result.data?.nodes?.length!==repos.length)throw Error('Incomplete GitHub activity');
    const rows=[];
    for(let i=0;i<repos.length;i+=3){
      await Promise.all(repos.slice(i,i+3).map(async(r,j)=>{
        const runs=await request('/repos/'+r.fullName+'/actions/runs?per_page=6',auth.value,signal);
        rows.push(project(r,result.data.nodes[i+j],runs.workflow_runs,financial));
      }));
    }
    return rows;
  }
  return {list,batch,token,request};
}
module.exports={config,signed,query,project,githubClient};
