'use strict';

// Only use aliases explicitly configured for this audience. A collision is a clarification,
// never a reason to send the question to the first matching client's records.
function resolveSpokenClient(question, scope) {
  const aliases = new Map();
  for (const id of scope?.resources || []) {
    const client = scope.catalog?.[id];
    if (!client?.clientName) continue;
    for (const name of [client.clientName, ...(client.voiceAliases || [])]) {
      if (typeof name !== 'string' || !name.trim()) continue;
      const key = name.trim().toLowerCase();
      if (!aliases.has(key)) aliases.set(key, new Set());
      aliases.get(key).add(client.clientName);
    }
  }
  if (!aliases.size) return { question };
  const keys = [...aliases.keys()].sort((a,b) => b.length - a.length)
    .map(key => key.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&'));
  let ambiguous = false;
  const normalized = question.replace(new RegExp('\\b(?:' + keys.join('|') + ')\\b', 'gi'), match => {
    const clients = aliases.get(match.toLowerCase());
    if (clients.size === 1) return [...clients][0];
    ambiguous = true;
    return match;
  });
  return { question: normalized, ambiguous };
}

// Permissions describe the audience, not the subject. Only reopen a
// client record named by the speaker or cited in a grounded follow-up.
function spokenScope(scope,{question,decision,history}) {
  if(!scope)return scope;
  const prior=decision?.route==='followup' && decision.detail!=='correction' && history?.at(-1)?.sources;
  const {norm}=require('../../runtime/brain/agency-directory');
  const text=' '+norm(question)+' ',named=new Set();
  for(const id of scope.resources){
    const name=scope.catalog[id]?.clientName;
    if(name && norm(name) && text.includes(' '+norm(name)+' '))named.add(name);
  }
  const resources=scope.resources.filter(id=>{
    const name=scope.catalog[id]?.clientName;
    return !name || named.has(name) || (!named.size && prior && prior.some(([key])=>key===id));
  });
  return {...scope,resources,catalog:Object.fromEntries(resources.map(id=>[id,scope.catalog[id]]))};
}

module.exports = { resolveSpokenClient, spokenScope };
