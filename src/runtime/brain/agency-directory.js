'use strict';

const { decode } = require('../../integrations/knowledge-mcp');

const norm = text => String(text || '').normalize('NFKD').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim();
const safeSlug = slug => /^[a-z0-9][a-z0-9_-]*$/.test(slug || '');
const cleanCompany = name => String(name || '').replace(/\s*\([\w -]{1,12}\)\s*$/, '').trim();

async function teamworkPages(get, path, field, signal) {
  const rows = [], companies = {};
  for (let page = 1; ; page++) {
    const data = await get(path + (path.includes('?') ? '&' : '?') + 'pageSize=250&page=' + page, { signal });
    if (!Array.isArray(data[field])) throw new Error('Invalid Teamwork catalog');
    rows.push(...data[field]);
    Object.assign(companies, data.included?.companies || {});
    if (!data.meta?.page?.hasMore) return {rows, companies};
    if (!data[field].length || page >= 100) throw new Error('Incomplete Teamwork catalog');
  }
}

async function directory({call, twGet, financial, signal}) {
  const invoke = async (source, name, args) => decode(await call(source, name, args, signal));
  const [clients, agents, wiki, tw] = await Promise.all([
    invoke('fleet','list_clients',{limit:200}), invoke('fleet','list_agents',{limit:200}),
    invoke('wiki','wiki_list_vaults',{}), teamworkPages(twGet,'/projects/api/v3/projects.json?include=companies','projects',signal)
  ]);
  if (clients.truncated || agents.truncated || !Array.isArray(wiki.vaults)) throw new Error('Incomplete agency directory');
  const records = new Map(), names = new Map(), projectOwners = new Map(), companyOwners = new Map();
  function add(id,name) {
    const r = {id,name,aliases:[name],projects:[],agents:[],vaults:[]};
    records.set(id,r); names.set(norm(name),r); return r;
  }
  const byProject = new Map(tw.rows.map(p=>[String(p.id),p]));
  for (const c of clients.clients) if (safeSlug(c.slug)) add('fleet:'+c.id,c.name);
  for (let i=0;i<agents.agents.length;i+=5) {
    await Promise.all(agents.agents.slice(i,i+5).map(async a=>{
      const r=names.get(norm(a.client));
      if (!r || !safeSlug(a.slug)) return;
      let detail;
      try { detail=await invoke('fleet','agent_detail',{slug:a.slug}); }
      catch {
        signal?.throwIfAborted();
        // The listing still authenticates the agent and its client when the optional bundle audit fails.
        r.agents.push({slug:a.slug,project:''});
        return;
      }
      if (detail.slug!==a.slug || detail.client!==r.name) throw new Error('Fleet identity changed');
      const id=String(detail.teamwork?.projectId || '');
      r.agents.push({slug:a.slug,project:id});
      const p=byProject.get(id);
      if (!p) return;
      for (const [map,key] of [[projectOwners,id],[companyOwners,String(p.companyId)]]) {
        if (!map.has(key)) map.set(key,new Set());
        map.get(key).add(r);
      }
    }));
  }
  const unique = owners => owners?.size===1 ? [...owners][0] : null;
  for (const p of tw.rows) {
    if (p.status!=='active' || p.deletedAt || p.archivedAt || !/^\d+$/.test(String(p.id))) continue;
    const company=tw.companies[p.companyId]?.name;
    if (!company) throw new Error('Missing project company');
    const name=cleanCompany(company), id=String(p.id), cid=String(p.companyId);
    const r=unique(projectOwners.get(id)) || names.get(norm(name)) || unique(companyOwners.get(cid)) ||
      records.get('tw:'+cid) || add('tw:'+cid,name);
    r.projects.push({id,name:financial(p.name)?'Project '+id:p.name});
    if (companyOwners.get(cid)?.size<=1 || !companyOwners.has(cid)) {
      if (!r.aliases.includes(name)) r.aliases.push(name);
      const short=company.match(/\(([\w-]{2,10})\)\s*$/)?.[1];
      if (short && !r.aliases.includes(short)) r.aliases.push(short);
      names.set(norm(name),r);
    }
  }
  for (const v of wiki.vaults) {
    if (v.kind!=='client' || !safeSlug(v.slug)) continue;
    const r=names.get(norm(v.title)) || names.get(norm(v.slug)) || add('wiki:'+v.slug,v.title);
    r.vaults.push(v.slug);
  }
  for(const r of records.values()) r.agents.sort((a,b)=>a.slug.localeCompare(b.slug));
  return [...records.values()];
}
module.exports={directory,teamworkPages,norm};
