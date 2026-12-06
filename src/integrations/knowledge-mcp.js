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

function documentText(page) {
  const raw = page.body?.storage?.value ?? page.body?.view?.value ?? page.body?.atlas_doc_format?.value ?? page.body;
  if (typeof raw === 'string' && !raw.trimStart().startsWith('{')) return raw;
  const doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const chunks = [];
  function visit(node) {
    if (typeof node?.text === 'string') chunks.push(node.text);
    if (Array.isArray(node?.content)) node.content.forEach(visit);
  }
  visit(doc);
  return chunks.join(' ');
}

function knowledgeMcp(call) {
  async function run(source, name, args, signal) {
    if (!call) throw new Error('Knowledge connection unavailable');
    return decode(await call(source, name, args, signal));
  }
  return {
    wiki(resource, method, args, signal) {
      return method === 'search'
        ? run('wiki', 'wiki_search', { vault: resource.vault, query: args.q, limit: args.limit }, signal)
        : run('wiki', 'wiki_read', { vault: resource.vault, path: args.path }, signal);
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
      const result = await run('confluence', 'searchConfluenceUsingCql', { cloudId: resource.cloudId,
        cql: 'type = page AND text ~ "' + terms + '"', limit: 6 }, signal);
      const hits = Array.isArray(result) ? result : result.results;
      if (!Array.isArray(hits)) throw new Error('Confluence search format unavailable');
      return hits.map(hit => hit.content || hit).filter(page => page.type === 'page' && /^\d+$/.test(String(page.id)))
        .map(page => ({ documentId: String(page.id), title: String(page.title || '').slice(0, 240) }));
    },
    async page(resource, signal) {
      const page = await run('confluence', 'getConfluencePage', { cloudId: resource.cloudId,
        pageId: String(resource.pageId), contentFormat: 'adf' }, signal);
      return { id: page.id, spaceId: page.spaceId, status: page.status, title: page.title, version: page.version,
        body: { storage: { value: documentText(page) } } };
    },
  };
}

module.exports = { knowledgeMcp };
