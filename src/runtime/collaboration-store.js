'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

function keyFor(kind, identity) {
  return 'collab:' + kind + ':' + crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

// Reserve provider work before issuing it. Version conflicts can retry local state changes,
// never the provider call. Production replicas coordinate through the existing app_state table.
function collaborationStore({ db, directory, postgres = () => Boolean(process.env.DATABASE_URL || process.env.DATABASE_PUBLIC_URL) }) {
  const queues = new Map();
  function localPath(key) {
    if (!/^collab:[a-z]+:[0-9a-f]{64}$/.test(key)) throw new Error('Invalid collaboration key');
    return path.join(directory, key.replaceAll(':', '-') + '.json');
  }
  async function read(key) {
    const file = localPath(key);
    if (postgres()) return db.getState(key);
    try { return JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  }
  async function update(key, change) {
    const file = localPath(key);
    const run = async () => {
      for (let attempt = 0; attempt < 12; attempt++) {
        const prev = await read(key);
        const next = change(prev && structuredClone(prev));
        if (!next) return { changed: false, value: prev };
        next.version = (prev?.version || 0) + 1;
        if (postgres()) {
          const table = db.DB_SCHEMA + '.app_state';
          const result = prev
            ? await db.q('UPDATE ' + table + " SET value=$2::jsonb,updated_at=now() WHERE key=$1 AND (value->>'version')::int=$3", [key, JSON.stringify(next), prev.version])
            : await db.q('INSERT INTO ' + table + ' (key,value,updated_at) VALUES ($1,$2::jsonb,now()) ON CONFLICT DO NOTHING', [key, JSON.stringify(next)]);
          if (!result.rowCount) continue;
        } else {
          await fs.mkdir(directory, { recursive: true });
          await fs.writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
          await fs.rename(file + '.tmp', file);
        }
        return { changed: true, value: next };
      }
      throw new Error('Collaboration state is busy. Try again.');
    };
    const work = (queues.get(key) || Promise.resolve()).catch(() => {}).then(run);
    queues.set(key, work);
    try { return await work; } finally { if (queues.get(key) === work) queues.delete(key); }
  }
  async function expire(now = Date.now()) {
    if (postgres()) {
      await db.q("DELETE FROM " + db.DB_SCHEMA + ".app_state WHERE key LIKE 'collab:%' AND (value->>'expires')::bigint <= $1", [now]);
      return;
    }
    for (const name of await fs.readdir(directory).catch(err => { if (err.code === 'ENOENT') return []; throw err; })) {
      const match = /^collab-([a-z]+)-([a-f0-9]{64})\.json$/.exec(name);
      if (!match) continue;
      const key = ['collab', match[1], match[2]].join(':');
      const value = await read(key);
      if (value?.expires && value.expires <= now && !queues.has(key)) await fs.unlink(localPath(key)).catch(err => { if (err.code !== 'ENOENT') throw err; });
    }
  }
  async function scan(kind) {
    if (!/^[a-z]+$/.test(kind)) throw new Error('Invalid collection');
    if (postgres()) {
      const rows = [];
      let cursor = '';
      for (;;) {
        const page = await db.q('SELECT key,value FROM ' + db.DB_SCHEMA + '.app_state WHERE key LIKE $1 AND key > $2 ORDER BY key LIMIT 500',
          ['collab:' + kind + ':%', cursor]);
        rows.push(...page.rows);
        if (page.rows.length < 500) return rows;
        cursor = page.rows.at(-1).key;
      }
    }
    const names = await fs.readdir(directory).catch(err => { if (err.code === 'ENOENT') return []; throw err; });
    return Promise.all(names.filter(n => n.startsWith('collab-' + kind + '-') && n.endsWith('.json')).map(async name => {
      const key = name.slice(0, -5).replaceAll('-', ':');
      return { key, value: await read(key) };
    }));
  }
  return { read, update, expire, scan };
}
module.exports = { keyFor, collaborationStore };
