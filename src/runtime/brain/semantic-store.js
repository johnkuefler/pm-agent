'use strict';

// Keep one row per document. Replacing it atomically removes old passages even
// when an edit shortens the document or makes every passage restricted.
function semanticStore({db,dimensions,model}) {
  const table=db.DB_SCHEMA+'.semantic_context';
  let ready;
  function ensure() {
    // A cold database or a transient outage must not disable all later ticks.
    return ready ??= db.q(`CREATE TABLE IF NOT EXISTS ${table} (
      binding text NOT NULL, document text NOT NULL, source text NOT NULL,
      revision text NOT NULL, model text NOT NULL, dimensions int NOT NULL, checked_at bigint NOT NULL,
      starts int[] NOT NULL, ends int[] NOT NULL, embeddings public.vector[] NOT NULL,
      PRIMARY KEY(binding,document),
      CHECK (cardinality(starts)=cardinality(ends) AND cardinality(starts)=cardinality(embeddings))
    )`).catch(error=>{ready=null;throw error;});
  }
  function encode(vector) {
    if(!Number.isInteger(dimensions) || dimensions<1 || vector?.length!==dimensions ||
       !Array.from(vector).every(Number.isFinite) || !vector.some(x=>x!==0))throw new Error('Invalid context vector');
    return '['+vector.join(',')+']';
  }
  async function list() {
    await ensure();
    // Leave incompatible IDs visible to pruning, but never reuse their revision.
    const {rows}=await db.q(`SELECT binding AS key, document AS id, source AS type,
      CASE WHEN model=$1 AND dimensions=$2 THEN revision END AS version,
      checked_at::float8 AS "checkedAt", cardinality(embeddings) AS count FROM ${table}`,[model,dimensions]);
    return rows;
  }
  async function replace({key,type,id,version,chunks,checkedAt=Date.now()}) {
    if(chunks.length>512 || chunks.some(c=>!Number.isInteger(c.start) || !Number.isInteger(c.end) ||
      c.end<=c.start || c.start<0))throw new Error('Invalid context passages');
    const vectors=chunks.map(c=>encode(c.vector));
    await ensure();
    return db.q(`INSERT INTO ${table} AS d
      (binding,document,source,revision,model,dimensions,checked_at,starts,ends,embeddings)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT (binding,document) DO UPDATE SET
      source=excluded.source,revision=excluded.revision,model=excluded.model,dimensions=excluded.dimensions,
      checked_at=excluded.checked_at,starts=excluded.starts,ends=excluded.ends,embeddings=excluded.embeddings
      WHERE d.checked_at<=excluded.checked_at`,
      [key,id,type,version,model,dimensions,checkedAt,chunks.map(c=>c.start),chunks.map(c=>c.end),vectors]);
  }
  async function touch(records,checkedAt=Date.now()) {
    if(!records.length)return;
    await ensure();
    return db.q(`UPDATE ${table} d SET checked_at=$1
      FROM unnest($2::text[],$3::text[],$4::text[]) AS r(binding,document,revision)
      WHERE (d.binding,d.document,d.revision)=(r.binding,r.document,r.revision)
      AND d.model=$5 AND d.dimensions=$6 AND d.checked_at<$1`,
      [checkedAt,records.map(r=>r.key),records.map(r=>r.id),records.map(r=>r.version),model,dimensions]);
  }
  async function remove(records) {
    if(!records.length)return;
    await ensure();
    return db.q(`DELETE FROM ${table} d
      USING unnest($1::text[],$2::text[]) AS r(binding,document)
      WHERE (d.binding,d.document)=(r.binding,r.document)`,[records.map(r=>r.key),records.map(r=>r.id)]);
  }
  async function search(keys,vector,limit=6) {
    if(!keys?.length || !Number.isInteger(limit) || limit<1)return [];
    const query=encode(vector);
    await ensure();
    // Filter before any distance calculation. A more similar restricted
    // passage must never compete for a place among the allowed results.
    const {rows}=await db.q(`WITH allowed AS MATERIALIZED (
      SELECT binding,document,revision,starts,ends,embeddings FROM ${table}
      WHERE binding=ANY($1::text[]) AND model=$2 AND dimensions=$3 AND checked_at>$4
    )
    SELECT binding AS key, document AS id, revision AS version, best.lo AS "start", best.hi AS "end", best.score
    FROM allowed a CROSS JOIN LATERAL (
      SELECT lo,hi,1-(v OPERATOR(public.<=>) $5::public.vector) AS score
      FROM unnest(a.starts,a.ends,a.embeddings) AS passage(lo,hi,v)
      ORDER BY score DESC,lo LIMIT 1
    ) best ORDER BY best.score DESC,binding,document LIMIT $6`,
      [keys,model,dimensions,Date.now()-86400000,query,limit]);
    return rows;
  }
  return {ensure,list,replace,touch,remove,search};
}

module.exports={semanticStore};
