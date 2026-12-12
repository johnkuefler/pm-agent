'use strict';

const {policy}=require('../access-context');
const {keyFor}=require('../collaboration-store');
const {matchClient}=require('./agency-brief');

const catalogKey=cloud=>keyFor('agencyconfluence',cloud);
const HOUR=60*60*1000;
function agencyDocuments({store,knowledge,now=Date.now}) {
  async function sync(clients,signal) {
    const sites=new Map();
    for(const variable of ['NORA_COLLAB_POLICY','NORA_SLACK_KNOWLEDGE_POLICY','NORA_MEETING_DM_KNOWLEDGE_POLICY']) {
      for(const r of Object.values(policy(variable)?.resources||{})) {
        if(r.type==='confluence' && r.entireSite && r.transport==='mcp' && r.cloudId)sites.set(r.cloudId,r);
      }
    }
    for(const [cloud,site] of sites) {
      const key=catalogKey(cloud),previous=await store.read(key);
      if(previous?.updated>now()-HOUR)continue;
      const records=await knowledge.directory(site,signal), clientsById={};
      for(const record of records) {
        const client=matchClient(record.title,clients);
        if(client)(clientsById[client.id]||=[]).push(record.id);
      }
      await store.update(key,()=>({updated:now(),pages:records.length,clients:clientsById}));
    }
  }
  async function read(client,scope,signal,unavailable=()=>{}) {
    if(!scope)return [];
    const sections=[],seen=new Set();
    for(const grant of scope.resources) {
      const r=scope.catalog[grant];
      if(r.type!=='confluence' || !r.cloudId)continue;
      const catalog=await store.read(catalogKey(r.cloudId));
      if(!catalog || catalog.updated<=now()-2*HOUR){unavailable();continue;}
      const ids=catalog.clients[client.id]||[];
      for(const id of (r.pageId?ids.filter(id=>id===String(r.pageId)):ids).slice(0,2)) {
        if(seen.has(id))continue;
        try {
          const page=await knowledge(()=>scope,{resource:grant,documentId:r.pageId?'record':id},signal);
          if(matchClient(page.title,[client])?.id!==client.id)continue;
          sections.push({type:'confluence',key:id,grant,revision:scope.revision,title:page.title,url:page.url,
            text:page.content.slice(0,1800),updated:page.updated,at:now()});
          seen.add(id);
        }catch{signal?.throwIfAborted();unavailable();}
        if(sections.length>=2)return sections;
      }
    }
    return sections;
  }
  return {sync,read};
}
module.exports={agencyDocuments};
