'use strict';

// MCP error payloads can contain suggestions naming other vaults. Only parsed,
// successful records reach the knowledge service and its source identity checks.
function decode(result) {
  if (!result || result.isError) throw new Error('Source read failed');
  let value = result.structuredContent;
  if (!value) {
    const rows = (result.content || []).filter(item => item.type === 'text').map(item => JSON.parse(item.text));
    value = rows.length === 1 ? rows[0] : rows;
  }
  if (!value || value.error || value.isError) throw new Error('Source read failed');
  return value;
}

function documentText(page,links) {
  const raw = page.body?.storage?.value ?? page.body?.view?.value ?? page.body?.atlas_doc_format?.value ?? page.body;
  // Never fetch an embedded URL. Only retain canonical document and
  // workspace form destinations the reader can cite by number.
  function retain(href,name) {
    if(!links || links.length>=8 || typeof href!=='string' || href.length>512)return;
    try {
      const u=new URL(href);
      if(u.username||u.password||u.protocol!=='https:')return;
      const doc=u.origin==='https://docs.google.com' && /^\/(?:document|spreadsheets|presentation)\/d\/[\w-]{12,}(?:\/(?:edit|view|preview))?\/?$/.test(u.pathname);
      if(!doc && !(u.origin===new URL(process.env.TEAMWORK_BASE_URL).origin && /^\/app\/public\/forms\/[\w-]+\/?$/.test(u.pathname)))return;
      const url=u.origin+u.pathname;
      const label=String(name||'').replace(/<[^>]*>/g,' ').trim();
      const title=(label && !/^https?:/i.test(label) ? label : String(page.title||'')).slice(0,130);
      if(title && !/[<>|@\r\n]|https?:/i.test(title) && !links.some(l=>l.url===url))links.push({title,url});
    } catch { /* Invalid or unconfigured destination. */ }
  }
  if (typeof raw === 'string' && !raw.trimStart().startsWith('{')) {
    if(links)for(const m of raw.matchAll(/<a\s[^>]*?\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi))retain(m[1],m[2]);
    return raw;
  }
  const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const chunks = [];
  function visit(node) {
    if (typeof node?.text === 'string') chunks.push(node.text);
    if(node?.type==='inlineCard'||node?.type==='blockCard')retain(node.attrs?.url,page.title);
    if(Array.isArray(node?.marks))for(const mark of node.marks)if(mark.type==='link')retain(mark.attrs?.href,node.text);
    if (Array.isArray(node?.content)) node.content.forEach(visit);
  }
  visit(doc);
  return chunks.join(' ');
}

function knowledgeMcp(call) {
  async function run(source, name, args, signal) {
    if (!call) throw new Error('Knowledge connection unavailable');
    const result=await call(source, name, args, signal);
    if(source==='confluence' && result?.isError===true){
      let status=result.structuredContent?.statusCode;
      if(!status)try{status=JSON.parse(result.content?.[0]?.text).statusCode;}catch{}
      if(Number(status)===403)throw Object.assign(new Error('Confluence access denied'),{code:'NORA_INDEX_SKIP',reason:'denied'});
    }
    return decode(result);
  }
  return {
    wiki(resource, method, args, signal) {
      if (method === 'index') return run('wiki', 'wiki_index', { vault:resource.vault }, signal);
      return method === 'search'
        ? run('wiki', 'wiki_search', { vault: resource.vault, query: args.q, limit: args.limit }, signal)
        : run('wiki', 'wiki_read', { vault: resource.vault, path: args.path }, signal);
    },
    async fleet(resource, signal) {
      const slug = resource.agentSlug;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug || '') || !resource.clientName) throw new Error('Invalid Fleet binding');
      // The directory attests the same ownership without waiting for the
      // agent's full audit bundle. Only use it when the match is unique.
      const listing = await run('fleet','list_agents',{limit:200},signal);
      const matches = listing.agents?.filter(a=>a.slug===slug);
      const detail = listing.truncated===true ? await run('fleet','agent_detail',{slug},signal)
        : listing.truncated===false && matches?.length===1 ? matches[0] : {};
      if (detail.slug !== slug || detail.client !== resource.clientName) throw new Error('Fleet agent outside binding');
      const history = await run('fleet','list_agent_runs',{slug,limit:5},signal);
      if (history.slug !== slug || !Array.isArray(history.runs)) throw new Error('Fleet run identity changed');
      return history;
    },
    async recentPages(resource, cursor, signal) {
      const result = await run('confluence','searchConfluenceUsingCql',{ cloudId:resource.cloudId,
        cql:'type = page ORDER BY lastmodified DESC',limit:100,next:true,...(cursor ? {cursor} : {}) },signal);
      const rows = Array.isArray(result) ? result : result.results;
      if (!Array.isArray(rows)) throw new Error('Unexpected Confluence catalog');
      const next = result._links?.next;
      return { rows:rows.map(r=>({...r.content || r, excerpt:r.excerpt, lastModified:r.lastModified || r.content?.lastModified})),
        cursor: next ? new URL(next,'https://pagination.invalid').searchParams.get('cursor') : null };
    },
    async pages(resource, signal) {
      const result = await run('confluence', 'getPagesInConfluenceSpace', { cloudId: resource.cloudId,
        spaceId: String(resource.spaceId), status: 'current', limit: 100 }, signal);
      return Array.isArray(result) ? { results: result } : result;
    },
    async searchSite(resource, query, signal) {
      // The user supplies search terms. The server fixes the tenant, type and CQL syntax.
      const terms = String(query).match(/[\p{L}\p{N}]+/gu)?.slice(0, 14).join(' ');
      if (!terms) return [];
      const common = new Set(['the','our','and','how','when','what','who','should','work','job','client','process','policy','guide','project']);
      const words = terms.toLowerCase().split(' ').filter(word => word.length > 2 && !common.has(word)).slice(0, 5);
      const constraints = ['text ~ "' + terms + '"'];
      if (words.length) constraints.unshift(words.map(word => 'title ~ "' + word + '"').join(' OR '));
      const seen = new Map();
      for (const predicate of constraints) {
        const result = await run('confluence', 'searchConfluenceUsingCql', { cloudId: resource.cloudId,
          cql: 'type = page AND (' + predicate + ')', limit: 10 }, signal);
        const hits = Array.isArray(result) ? result : result.results;
        if (!Array.isArray(hits)) throw new Error('Confluence search format unavailable');
        // Reserve space for body matches even when many page titles share one broad term.
        const pages = hits.map(hit => hit.content || hit).filter(p => p.type === 'page' && /^\d+$/.test(String(p.id)));
        for (const page of pages.slice(0, predicate === constraints[0] && constraints.length > 1 ? 4 : 6)) {
          const id = String(page.id);
          if (!seen.has(id)) seen.set(id, { documentId: id, title: String(page.title || '').slice(0, 240) });
        }
      }
      return [...seen.values()].slice(0, 6);
    },
    async page(resource, signal) {
      const pageId = String(resource.pageId);
      if (!/^\d+$/.test(pageId)) throw new Error('Invalid Confluence page ID');
      let page;
      try {
        page = await run('confluence', 'getConfluencePage', { cloudId: resource.cloudId, pageId, contentFormat: 'adf' }, signal);
      } catch (error) {
        if (error.code !== 'CONFLUENCE_EXPANDED_READ') throw error;
        const result = await run('confluence', 'searchConfluenceUsingCql', { cloudId: resource.cloudId,
          cql: 'type = page AND id = ' + pageId, limit: 1, expand: 'content.body.storage,content.space,content.version' }, signal);
        const content = result.results?.[0]?.content;
        if (result.results?.length !== 1 || content?.type !== 'page' || String(content.id) !== pageId
          || content.status !== 'current' || !content.space?.id || typeof content.body?.storage?.value !== 'string') {
          throw new Error('Confluence did not return the requested current page body');
        }
        page = { ...content, spaceId: String(content.space.id), version: { createdAt: content.version?.when } };
      }
      const links=resource.includeLinks?[]:undefined;
      const text=documentText(page,links);
      return { id: page.id, spaceId: page.spaceId, status: page.status, title: page.title, version: page.version,
        ...(links?.length && {links}),body: { storage: { value: text || links?.map(l=>l.title).join(' ') } } };
    },
  };
}

// Fleet returns newest first. Withholding a summary must never promote a
// previous run to "latest". Only project the public fields of the bound
// agent, never costs, errors or other raw run data.
function fleetRuns(history,financial) {
  return history.runs.slice(0,5).map(({status,startedAt,finishedAt,summary})=>{
    const metadata={status,startedAt,finishedAt};
    if(financial(JSON.stringify(metadata)))throw new Error('Fleet status unavailable');
    const text=typeof summary==='string' && !financial(summary) ? summary.slice(0,900) : '';
    return {...metadata,summary:financial(JSON.stringify({...metadata,summary:text}))?'':text};
  });
}

module.exports = { knowledgeMcp, decode, fleetRuns };
