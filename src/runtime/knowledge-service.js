'use strict';

const axios = require('axios');
const {locked,sharedTask}=require('../integrations/teamwork-visibility');
const { knowledgeMcp, fleetRuns } = require('../integrations/knowledge-mcp');

function httpsLink(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid source URL');
  return url;
}
function wikiPath(value) {
  if (!/^[a-z\d_-]+(?:\/[a-z\d_-]+)*\.md$/i.test(value) || value.length > 255) throw new Error('Invalid wiki page');
  return value;
}
const compact = (s, n = 8000) => String(s ?? '').slice(0, n);
const plain = s => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

function knowledgeService({ twGet, transcript, financial, get = axios.get, callKnowledgeTool, now = Date.now }) {
  const mcp = knowledgeMcp(callKnowledgeTool);
  async function docsGet(origin, route, authorization, params, signal) {
    if (!origin || !authorization) throw new Error('Source connection unavailable');
    const { data } = await get(new URL(route, httpsLink(origin)).href, {
      params, headers: { Authorization: authorization, Accept: 'application/json' }, timeout: 4500,
      maxRedirects: 0, maxContentLength: 3 * 1024 * 1024, signal,
    });
    return data;
  }
  function wiki(r, method, args, signal) {
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(r.vault)) throw new Error('Invalid vault binding');
    if (r.transport === 'mcp') return mcp.wiki(r, method, args, signal);
    const token = process.env.NORA_WIKI_TOKEN;
    return docsGet(process.env.NORA_WIKI_ORIGIN, '/api/wiki/' + r.vault + '/' + method,
      token && 'Bearer ' + token, args, signal);
  }
  function spacePages(r, signal) {
    if (r.transport === 'mcp') return mcp.pages(r, signal);
    return docsGet(process.env.NORA_CONFLUENCE_ORIGIN, '/wiki/api/v2/spaces/' + r.spaceId + '/pages',
      process.env.NORA_CONFLUENCE_AUTH, { limit: 100, status: 'current' }, signal);
  }
  async function read(r, documentId, signal, full=false) {
    let title = r.title, url = r.link, updated = null, content, links, partial = false;
    if (r.type === 'wiki') {
      const path = wikiPath(documentId);
      const page = await wiki(r, 'page', { path }, signal);
      if (page.vault !== r.vault || page.path !== path) throw Object.assign(new Error('Source identity changed'), { code: 'NORA_SOURCE_IDENTITY_MISMATCH' });
      content = page.content;
      title = page.title;
      updated = page.edited_at || page.updated_at;
      url = r.link.replace('{path}', path.split('/').map(encodeURIComponent).join('/'));
      partial = Boolean(page.edit_is_stale);
      if(full && partial)throw Object.assign(new Error('Stale wiki revision'),{code:'NORA_INDEX_SKIP',reason:'stale'});
    } else if (r.type === 'confluence' && r.entireSite === true && r.transport === 'mcp') {
      if (!/^\d+$/.test(documentId) || !r.cloudId) throw new Error('Invalid Confluence page');
      const page = await mcp.page({ ...r, pageId: documentId }, signal);
      if (String(page.id) !== documentId || page.status !== 'current') throw new Error('Page outside binding');
      links=page.links;
      content = plain(page.body?.storage?.value);
      title = page.title;
      updated = page.version?.createdAt;
      url = r.link.replace('{pageId}', documentId);
    } else if (r.type === 'confluence' && !r.pageId) {
      if (!/^\d+$/.test(documentId) || !/^\d+$/.test(r.spaceId)) throw new Error('Invalid Confluence page');
      const listed = await spacePages(r, signal);
      if (!listed.results?.some(page => String(page.spaceId) === String(r.spaceId) && String(page.id) === documentId && page.status === 'current')) {
        throw new Error('Page outside bound catalog');
      }
      const page = await read({ ...r, pageId: documentId, link: r.link.replace('{pageId}', documentId) }, 'record', signal, full);
      return { ...page, documentId };
    } else if (documentId !== 'record') throw new Error('Unknown document');
    else if (r.type === 'confluence') {
      if (!/^\d+$/.test(r.pageId) || !r.spaceId) throw new Error('Invalid Confluence binding');
      const auth = process.env.NORA_CONFLUENCE_AUTH;
      const page = r.transport === 'mcp' ? await mcp.page(r, signal) : await docsGet(process.env.NORA_CONFLUENCE_ORIGIN, '/wiki/api/v2/pages/' + r.pageId,
        auth, { 'body-format': 'storage' }, signal);
      if (String(page.id) !== String(r.pageId) || String(page.spaceId) !== String(r.spaceId) || page.status !== 'current') throw new Error('Page outside binding');
      content = plain(page.body?.storage?.value);
      title = page.title;
      updated = page.version?.createdAt;
    } else if (r.type === 'teamwork') {
      if (!/^\d+$/.test(r.projectId)) throw new Error('Invalid project');
      const id = String(r.projectId);
      const args = { signal, timeoutMs: 4500 };
      const [project, tasks, milestones] = await Promise.all([
        twGet('/projects/api/v3/projects/' + id + '.json', args),
        twGet('/projects/api/v3/tasks.json?projectIds=' + id + '&pageSize=75&include=tasklists,users', args),
        twGet('/projects/api/v3/milestones.json?projectIds=' + id + '&pageSize=75', args),
      ]);
      if (String(project.project?.id) !== id) throw Object.assign(new Error('Project outside binding'), { code: 'NORA_SOURCE_IDENTITY_MISMATCH' });
      const taskrows = (tasks.tasks || []).filter(t => sharedTask(t,tasks.included?.tasklists,id)).map(t => ({
        title: t.name, due: t.dueDate, updated: t.updatedAt, status: t.status, assignees: (t.assignees || []).map(a => {
          const u = tasks.included?.users?.[a.id];
          return u ? [u.firstName, u.lastName].filter(Boolean).join(' ') : String(a.id);
        }) })).filter(row => !financial(JSON.stringify(row)));
      title = financial(project.project.name) ? r.title : project.project.name;
      updated = project.project.updatedAt;
      const visibleMilestones = (milestones.milestones || []).filter(m => !locked(m) && !m.deletedAt && String(m.projectId || m.project?.id) === id)
        .map(m => ({ title: m.name, due: m.deadline, status: m.status })).filter(row => !financial(JSON.stringify(row)));
      content = JSON.stringify({ project: title, status: project.project.status, end: project.project.endAt,
        tasks: taskrows, milestones: visibleMilestones });
      partial = Boolean(tasks.meta?.page?.hasMore || milestones.meta?.page?.hasMore);
    } else if (r.type === 'fleet') {
      const history = await mcp.fleet(r, signal);
      const runs = fleetRuns(history,financial).map(row => ({ status:row.status, started:row.startedAt, finished:row.finishedAt,
        summary:row.summary || null, ...(!row.summary && {detail:'Summary unavailable in this view'}) }));
      updated = runs[0]?.finished || runs[0]?.started;
      content = JSON.stringify({agent:r.agentSlug,client:r.clientName,runs});
      partial = history.truncated || runs.length !== history.runs.length || runs.some(run=>!run.summary);
    } else if (r.type === 'meeting') {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(r.botId)) throw new Error('Invalid meeting');
      const doc = await transcript(r.botId);
      if (!doc || (doc.bot_id && doc.bot_id !== r.botId)) throw new Error('Meeting unavailable');
      updated = doc.ended;
      content = (doc.transcript || []).map(u => compact(u.speaker, 100) + ': ' + compact(u.text, 2000)).join('\n');
    } else throw new Error('Unknown source type');
    if (!content || !title) throw Object.assign(new Error('Source has no readable content'),{code:'NORA_INDEX_SKIP'});
    const limit=full?220000:8000;
    return { source: r.type, documentId, title: compact(title, 240), url: httpsLink(url).href,
      updated: updated || null, retrieved: new Date(now()).toISOString(), partial: partial || content.length > limit,
      ...(links && {links}),content: compact(content,limit) };
  }
  async function lookup(scopeNow, args, signal) {
    const scope = scopeNow();
    if (!scope || !scope.resources.includes(args.resource)) throw new Error('This source is outside the shared scope.');
    const r = scope.catalog[args.resource];
    let result;
    if (args.search && r.type === 'wiki') {
      const phrase = compact(args.search, 200);
      async function searchVault(q) {
        const data = await wiki(r, 'search', { q, limit: 6 }, signal);
        if (data.vault !== r.vault) throw Object.assign(new Error('Wiki returned another vault'), { code: 'NORA_SOURCE_IDENTITY_MISMATCH' });
        return (data.results || []).slice(0, 6).map(row => ({ resource: args.resource, documentId: wikiPath(row.path),
          title: compact(row.title, 240), excerpt: compact(row.snippet, 260), updated: row.updated_at }));
      }
      result = await searchVault(phrase);
      if (!result.length && phrase.trim().includes(' ')) {
        // The wiki matches literal text. Repeating the bound client name obscures the actual subject.
        const skip = new Set([...r.vault.toLowerCase().split('-'), 'the', 'for', 'and', 'best', 'known', 'wiki', 'what', 'does']);
        const words = phrase.toLowerCase().match(/[a-z0-9]{3,}/g) || [];
        const keyword = words.findLast(word => !skip.has(word));
        if (keyword && scopeNow()?.revision === scope.revision) result = await searchVault(keyword);
      }
    } else if (args.search && r.type === 'confluence' && r.entireSite === true && r.transport === 'mcp') {
      if (!r.cloudId) throw new Error('Invalid Confluence site binding');
      result = (await mcp.searchSite(r, compact(args.search, 200), signal)).map(item => ({ ...item, resource: args.resource }));
    } else if (args.search && r.type === 'confluence' && !r.pageId) {
      if (!/^\d+$/.test(r.spaceId)) throw new Error('Invalid Confluence space');
      const data = await spacePages(r, signal);
      const terms = String(args.search).toLowerCase().split(/\s+/).filter(t => t.length >= 2);
      result = (data.results || []).filter(row => String(row.spaceId) === String(r.spaceId) && row.status === 'current')
        .map(row => ({ row, score: terms.filter(term => String(row.title).toLowerCase().includes(term)).length }))
        .filter(hit => hit.score > 0).sort((a,b) => b.score - a.score).slice(0,6).map(({ row }) => ({
          resource: args.resource, documentId: String(row.id), title: compact(row.title,240),
          updated: row.version?.createdAt, partial: Boolean(data._links?.next) }));
    } else if(args.includeLinks && r.type==='confluence' && r.entireSite && r.transport==='mcp') {
      result={resource:args.resource,...await read({...r,includeLinks:true},args.documentId,signal)};
    } else if(args.passage && r.type!=='meeting') {
      const page=await lookup.indexPage(r,args.documentId || 'record',signal);
      const match=require('./brain/semantic-passages').passageRead(page,args.passage);
      result={resource:args.resource,...(match || {...page,content:compact(page.content),partial:page.partial || page.content.length>8000})};
    } else result = { resource: args.resource, ...await read(r, args.documentId || 'record', signal) };
    if (Array.isArray(result)) {
      result = result.map(item => ({ ...item, source: r.type, updated: item.updated || null,
        retrieved: new Date(now()).toISOString(), partial: true,
        url: httpsLink(r.link.replace('{path}', item.documentId.split('/').map(encodeURIComponent).join('/'))
          .replace('{pageId}', encodeURIComponent(item.documentId))).href })).filter(item => !financial(JSON.stringify(item)));
    }
    if (signal?.aborted || scopeNow()?.revision !== scope.revision) throw new Error('Access changed while reading.');
    if (financial(JSON.stringify(result))) throw new Error('This record includes restricted financial information.');
    return result;
  }
  // Only the sync and the scoped read above may request the extended body.
  // The extended window can include restricted appendices beyond the
  // normal live read. In that case consider only the original 8k response,
  // subject to the same whole-response gate, including titles and URLs.
  lookup.indexPage=async (r,id,signal)=>{
    let page=await read(r,id,signal,true);
    if(financial(JSON.stringify(page))) {
      if(['wiki','confluence'].includes(r.type) && page.content.length>8000)
        page={...page,partial:true,content:compact(page.content)};
      if(financial(JSON.stringify(page)))throw Object.assign(new Error('Restricted record'),{code:'NORA_INDEX_SKIP',reason:'restricted'});
    }
    if(r.type==='teamwork'||r.type==='fleet'){
      const {tasks=[],milestones=[],runs=[],...meta}=JSON.parse(page.content);
      page.content=[JSON.stringify(meta),...tasks.map(t=>'Task '+JSON.stringify(t)),
        ...milestones.map(m=>'Milestone '+JSON.stringify(m)),...runs.map(run=>'Run '+JSON.stringify(run))].join('\n');
    }
    return page;
  };
  // Background discovery has a fixed source binding. It cannot follow a publisher URL or model argument.
  lookup.directory = async (r, signal) => {
    let rows = [];
    if (r.type === 'wiki') {
      const data = await wiki(r, 'index', {}, signal);
      if (data.vault !== r.vault || !Array.isArray(data.pages)) throw new Error('Unexpected wiki catalog');
      rows = data.pages.filter(p=>typeof p.path === 'string' && !/(?:^|\/)(?:AGENTS|CLAUDE)\.md$/i.test(p.path))
        .flatMap(p=>{try { return [{id:wikiPath(p.path),title:p.title,description:p.summary,updated:p.edited_at || p.updated_at}]; } catch { return []; }});
    } else if (r.type === 'confluence' && !r.pageId) {
      if (r.entireSite && r.transport === 'mcp' && r.cloudId) {
        const cursors = new Set();
        let cursor;
        do {
          const page = await mcp.recentPages(r,cursor,signal);
          rows.push(...page.rows.filter(p=>p.type === 'page' && p.status !== 'trashed' && /^\d+$/.test(String(p.id)))
            .map(p=>({id:String(p.id),title:p.title,description:plain(p.excerpt),updated:p.lastModified || p.version?.when || p.version?.createdAt})));
          cursor = page.cursor;
          if (!cursor || cursors.has(cursor)) break;
          cursors.add(cursor);
        } while (rows.length < 2000 && cursors.size < 20);
      } else {
        const listed = await spacePages(r,signal);
        rows = (listed.results || []).filter(p=>String(p.spaceId)===String(r.spaceId) && p.status==='current')
          .map(p=>({id:String(p.id),title:p.title,updated:p.version?.createdAt}));
      }
    } else {
      const page = await read(r,'record',signal);
      rows = [{id:'record',title:page.title,description:page.content}];
    }
    return rows.slice(0,2500).filter(row=>row.title && !financial(JSON.stringify(row)));
  };
  return lookup;
}
module.exports = { knowledgeService, httpsLink, wikiPath };
