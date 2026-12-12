'use strict';

const {keyFor}=require('../collaboration-store');
const noteKey=o=>keyFor('organization',[o.team,o.user,o.channel]);

// Operator-supplied relationship changes can precede updates to client records.
// Never promote a private correction into a shared source, grant or tool query.
function privateContext({origin,policy,store,revision,financial,now=Date.now}) {
  if(!origin.direct || origin.thread)return null;
  return async (question,previous) => {
    const cfg=policy();
    const actor=cfg?.actors?.[origin.user];
    if(cfg?.workspace!==origin.team || !actor || actor.revoked || actor.dmChannel!==origin.channel)return null;
    const row=await store.read(noteKey(origin));
    if(!row || !Number.isSafeInteger(row.version) || row.revision!==revision || !(row.expires>now()) || !(row.at<=now()))return null;
    const match=text=>typeof text==='string' && text.toLowerCase().includes(row.topic.toLowerCase());
    if(typeof row.topic!=='string' || row.topic.length<4 || typeof row.context!=='string' ||
        !row.context || row.context.length>600 || financial(row.topic+' '+row.context))return null;
    if(!match(question) && !(previous?.organization && previous.at>now()-3600000 && match(previous.question)))return null;
    return {topic:row.topic,context:row.context,asOf:new Date(row.at).toISOString(),version:row.version};
  };
}
module.exports={noteKey,privateContext};
