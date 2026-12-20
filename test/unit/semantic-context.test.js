'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {semanticContext}=require('../../src/runtime/brain/semantic-context');
const {semanticSync}=require('../../src/runtime/brain/semantic-sync');
const {hash,fingerprint,identity,passages,passageRead}=require('../../src/runtime/brain/semantic-passages');
const {knowledgeService}=require('../../src/runtime/knowledge-service');
const {answerKnowledge}=require('../../src/runtime/knowledge-answer');
const {memoryState,memoryVectors}=require('../helpers/semantic-memory');
const {registryKey}=require('../../src/runtime/brain/agency-brief');
const {keyFor}=require('../../src/runtime/collaboration-store');
const financial=t=>/restricted/i.test(t);
const logger={info(){},warn(){}};

test('Slack process drafts recover a stale citation once and still reject unverified wording',async()=>{
  const scope={revision:'r',resources:['docs'],catalog:{docs:{type:'confluence',title:'Agency',entireSite:true}}};
  for(const valid of [true,false]){
    let turns=0;
    const out=answerKnowledge({question:'How would I introduce myself?',scopeNow:()=>scope,financial,
      appraisal:{organization:true,route:'knowledge',sources:['confluence'],detail:'advice'},
      lookup:async()=>({resource:'docs',source:'confluence',title:'Guide',documentId:'guide',content:'PM coordinates delivery.'}),
      post:async()=>{
        turns++;
        const block=turns===1?{type:'tool_use',id:'1',name:'knowledge_read',input:{resource:'docs',documentId:'guide'}}:
          {type:'text',text:JSON.stringify({kind:'fact',answer:'I coordinate delivery.',citations:turns===2?[]:[valid?1:999]})};
        return {data:{content:[block]}};
      }});
    if(valid)assert.equal((await out).sources[0].documentId,'guide');
    else await assert.rejects(out,/Unverified citation/);
    assert.equal(turns,3);
  }
});
test('a Slack process question can open a guide beyond the first three historical search hits',async()=>{
  const scope={revision:'r',resources:['docs'],catalog:{docs:{type:'confluence',title:'Agency',entireSite:true}}};
  const reads=[];
  const out=await answerKnowledge({question:'Any advice before my first review?',scopeNow:()=>scope,financial,
    appraisal:{organization:true,route:'knowledge',sources:['confluence'],detail:'advice'},
    lookup:async(_,args)=>{
      if(args.search)return ['a','b','c','guide'].map(documentId=>({documentId}));
      reads.push(args.documentId);
      return {resource:'docs',source:'confluence',title:args.documentId,documentId:args.documentId,
        content:args.documentId==='guide'?'Share the agenda.':'Historic client example.'};
    },
    post:async(_,req)=>{
      const round=req.messages.length;
      if(round===3)assert.deepEqual(req.tools.map(t=>t.name),['knowledge_read']);
      if(round>1){
        const blocks=req.messages.at(-1).content;
        assert.equal(blocks[0].type,'tool_result');
        assert.equal(JSON.parse(blocks.at(-1).text).question,'Any advice before my first review?');
      }
      const block=round===1?{type:'tool_use',id:'1',name:'knowledge_search',input:{resource:'docs',search:'review'}}:
        round===3?{type:'tool_use',id:'2',name:'knowledge_read',input:{resource:'docs',documentId:'guide'}}:
        {type:'text',text:JSON.stringify({kind:'fact',answer:'Share the agenda.',citations:[4]})};
      return {data:{content:[block]}};
    }});
  assert.deepEqual(reads,['a','b','c','guide']);
  assert.equal(out.sources[0].documentId,'guide');
});
const record={type:'wiki',transport:'mcp',vault:'maple',title:'Maple',link:'https://example.org/{path}'};
const scope={revision:'1',resources:['one'],catalog:{one:record,other:{...record,vault:'other'}}};
const site={type:'confluence',transport:'mcp',cloudId:'sample',entireSite:true,link:'https://example.org/{pageId}'};
const q='What makes Maple famous?';
const embed=async rows=>rows.map(()=>[1,0]);
const one=new Map([['one',record]]);

test('a change of vault, site, space, pinned page, project, client or agent isolates vectors',()=>{
  const entries=[record,scope.catalog.other,{...record,transport:null},site,{...site,cloudId:'other'},
    {...site,entireSite:false,spaceId:1},{...site,spaceId:2},{...site,pageId:5},
    {type:'teamwork',projectId:'3'},{type:'teamwork',projectId:4},{type:'meeting',botId:'3'},
    {type:'fleet',clientName:'a',agentSlug:'x'},{type:'fleet',clientName:'b',agentSlug:'x'}];
  assert.equal(new Set(entries.map(identity)).size,entries.length);
});
test('chunking removes metadata, preserves headings and offsets and never stores raw text',()=>{
  const content='---\nid: hidden\n---\n# History\n'+'Origin. '.repeat(200)+'\n## Craft\nThe wheel spins.\n# Closed\nrestricted';
  const chunks=passages(content,'Maple',financial);
  assert.ok(chunks.length>2);
  assert.ok(chunks.every(p=>p.input.length<800 && !p.input.includes('hidden') && !financial(p.input)));
  assert.ok(chunks.at(-1).input.includes('Craft'));
  const page={title:'Maple',content};
  const hit={version:':'+fingerprint(page),...chunks.at(-1)};
  assert.match(passageRead(page,hit).content,/wheel spins/);
  assert.equal(passageRead({...page,content:'changed'},hit),null);
  assert.equal(passageRead(page,{...hit,end:50000}),null);
  assert.ok(passages('a'.repeat(420000),'',financial).length<=512);
});
test('sync reuses unchanged revisions, re-embeds edits, drops restricted and removed pages, retries failed reads',async()=>{
  const store=memoryState(),vectors=memoryVectors();let t=10000000,reads=0,embedded=0;
  const contents={'ok.md':'Old','retry.md':'wait','hidden.md':'restricted'};
  const knowledge=knowledgeService({financial,callKnowledgeTool:async (_,name,{vault,path})=>{
    reads++;
    if(contents[path]==='wait')throw Error('outage');
    return {structuredContent:{vault,path,title:'Sample',content:contents[path]}};
  }});
  const sync=semanticSync({store,vectors,logger,knowledge,agency:()=>false,now:()=>t,financial,embed:async texts=>{
    assert.equal(financial(JSON.stringify(texts)),false);embedded++;return embed(texts);
  }});
  let modified=1;
  const run=()=>sync(one,()=>({updated:t,rows:Object.keys(contents).map(id=>({id,modified:id==='ok.md'?modified:1}))}));
  const first=await run();
  assert.equal(first.indexed,1);assert.equal(first.skipped,1);assert.equal(first.pending,1);
  assert.equal((await run()).deferred,1);assert.equal(reads,3);
  contents['retry.md']='Ready';t+=130000;await run();assert.equal(reads,4);
  t+=3600001;await run();assert.equal(reads,4);assert.equal(embedded,2);
  modified++;contents['ok.md']='New fact';await run();assert.equal(embedded,3);
  assert.doesNotMatch(JSON.stringify(await vectors.list()),/New fact|Sample|Ready/);
  modified++;contents['ok.md']='restricted';delete contents['retry.md'];await run();
  assert.equal((await vectors.search([identity(record)],[1,0],5)).length,0);
  await sync(new Map(),()=>null);assert.deepEqual(await vectors.list(),[]);
});
test('a Confluence denial drops old matches, checks hourly and recovers with the same page revision',async()=>{
  let t=10000000,denied=false,reads=0;
  const vectors=memoryVectors(),store=memoryState(),r={type:'confluence',transport:'mcp',entireSite:true,cloudId:'c',link:'https://example.com/{pageId}'};
  const knowledge=knowledgeService({financial,callKnowledgeTool:async()=>{
    reads++;
    if(denied)return {isError:true,content:[{type:'text',text:JSON.stringify({statusCode:403,message:'Restricted data'})}]};
    return {structuredContent:{id:'7',status:'current',title:'Procedure',body:'Sample text'}};
  }});
  const sync=semanticSync({store,vectors,logger,knowledge,agency:()=>false,now:()=>t,financial,embed});
  let modified=1;
  const run=()=>sync(new Map([['site',r]]),()=>({updated:t,rows:[{id:'7',modified}]}));
  assert.equal((await run()).indexed,1);
  denied=true;modified++;
  const blocked=await run();
  assert.equal(blocked.skipped,1);assert.equal(blocked.pending,0);
  assert.equal((await vectors.search([identity(r)],[1,0],5)).length,0);
  assert.match((await vectors.list())[0].version,/:denied$/);
  denied=false;await run();assert.equal(reads,2);
  t+=3600001;assert.equal((await run()).indexed,1);
  assert.equal((await vectors.search([identity(r)],[1,0],5)).length,1);
});
test('incremental sync inventories agency grants and transcript revisions without publishing private content',async()=>{
  const db={q:async()=>({rows:meetings}),getState:async()=>null,getTranscript:async id=>({bot_id:id,ended:1,transcript:lines})};
  let t=1800000000111,meetings=[{bot_id:'private',updated_at:new Date(t)}];
  const lines=[{text:'agreed'},{is_assistant:true,text:'invented'},{text:'restricted'}];
  const store=memoryState(),vectors=memoryVectors();
  await store.update(registryKey,()=>({format:2,updated:t,clients:[{name:'Agency',vaults:['north'],agents:[{slug:'north'}],projects:[]}]}));
  store.scan=async()=>[{value:{vault:'north',updated:t,pages:[{path:'about.md'}]}}];
  const sync=semanticSync({store,db,vectors,financial,now:()=>t,agency:()=>true,logger,
    knowledge:{indexPage:async()=>({title:'Heading',content:'Post'})},
    embed:async a=>{assert.doesNotMatch(a.join(' '),/restricted|invented/);return embed(a);}});
  const bindings=new Map([['site',site],['project',{type:'teamwork',projectId:'17'}]]);
  const run=()=>sync(bindings,()=>({updated:t,rows:[{id:'42'}]}));
  assert.equal((await run()).indexed,5);
  assert.deepEqual((await vectors.list()).map(r=>r.type).sort(),['confluence','fleet','meeting','teamwork','wiki']);
  t+=10;meetings[0].updated_at=new Date(t);lines.push({text:'change'});
  assert.equal((await run()).indexed,1);
  meetings=[];assert.equal((await run()).removed,1);
  assert.ok(!(await vectors.list()).some(r=>r.type==='meeting'));
});
test('backfill a previously indexed call, refresh just screen edits and remove stale visual offsets',async()=>{
  let t=1800000000000,visual=false,updated_at=new Date(t);
  const vectors=memoryVectors(),store=memoryState(),inputs=[];
  const state={bot_id:'call'};
  const db={q:async()=>({rows:[{bot_id:'call',visual,updated_at}]}),getState:async()=>state,
    getTranscript:async()=>({ended:1,bot_id:'call',transcript:[{text:'Welcome'},{text:'invented',is_assistant:true}]})};
  const sync=semanticSync({store,db,vectors,financial,now:()=>t,agency:()=>true,logger,
    embed:async a=>{inputs.push(...a);return embed(a);}});
  const run=()=>sync(new Map());
  assert.equal((await run()).indexed,1);
  visual=true;t+=1000;
  state.screen_notes=[{timestamp:new Date(t).toISOString(),text:'Draft'}];
  assert.equal((await run()).indexed,1);
  assert.match((await vectors.list())[0].version,/^visual:/);
  assert.match(inputs.at(-1),/Shared screen.*Draft/s);
  assert.equal((await run()).indexed,0);
  t+=1000;updated_at=new Date(t);state.screen_notes[0].text='Ready for review';
  assert.equal((await run()).indexed,1);
  assert.match(inputs.at(-1),/Ready for review/);
  assert.doesNotMatch(inputs.join(' '),/invented/);
  t+=1000;visual=false;state.screen_notes=[];
  assert.equal((await run()).indexed,1);
  assert.equal((await vectors.list())[0].chunks.length,1);
});
test('private grants, stale scopes and financial queries cannot introduce competing matches',async()=>{
  let calls=0;
  const semantic=semanticContext({financial,embed,vectors:{async search(keys){
    calls++;assert.deepEqual(keys,[identity(record)]);
    return [{key:identity(scope.catalog.other),id:'foreign.md',score:1},{key:keys[0],id:'about.md',score:.7}];
  }}});
  const hits=await semantic.rank(scope,['one','other'],q,{},'');
  assert.deepEqual(hits.map(x=>x.id),['about.md']);
  assert.deepEqual(await semantic.rank(scope,['other'],q,{},''),[]);
  assert.deepEqual(await semantic.rank(scope,['one'],'restricted',{},''),[]);
  assert.deepEqual(await semantic.rank(scope,['one'],q,{sources:['teamwork']},''),[]);
  assert.equal(calls,1);
  const failure=semanticContext({financial,embed,vectors:{search:async()=>{throw Error('outage');}}});
  assert.deepEqual(await failure.rank(scope,['one'],q,{},''),[]);
  await assert.rejects(failure.rank(scope,['one'],q,{},'',AbortSignal.abort()),{name:'AbortError'});
  let grants={...scope};
  await assert.rejects(answerKnowledge({decision:{route:'knowledge'},question:q,scopeNow:()=>grants,financial,
    internalContext:{find:()=>[],semantic:{rank:async()=>{grants=null;return hits;}}}}),/Access changed/);
});
test('staff-only ranking uses only sections from the audience filtered brief',async()=>{
  const pages=[{text:'shapes'},{text:'colors'}];
  const semantic=semanticContext({financial,embed:async texts=>{
    assert.deepEqual(texts,['hues','shapes','colors']);return [[1,0],[0,1],[1,0]];
  },vectors:{search:async()=>assert.fail('raw source permission is separate')}});
  assert.deepEqual(await semantic.brief(pages,'hues'),[pages[1],pages[0]]);
});
test('Slack and Zoom use a fresh passage beyond 8k, never the directory text, and enforce citations',async()=>{
  let body='A recurring footer about parking spots. '.repeat(260)+'People remember the cobalt bowls.';
  const knowledge=knowledgeService({financial,callKnowledgeTool:async(_,op,{vault,path})=>
    ({structuredContent:{vault,path,title:'History',content:body}})});
  const page=await knowledge.indexPage(record,'x.md');
  const hit={resource:'one',id:'x.md',start:body.length-200,end:body.length,version:':'+fingerprint(page)};
  for(const spoken of [true,false]){
    const out=await answerKnowledge({question:q,scopeNow:()=>scope,financial,spoken,lookup:knowledge,
      decision:{route:'knowledge',sources:['wiki']},internalContext:{find:()=>[],semantic:{rank:async()=>[hit]}},
      post:async(_,req)=>{
        const {recentPages}=JSON.parse(req.messages[0].content);
        assert.match(recentPages[0].content,/cobalt bowls/);
        assert.ok(recentPages[0].content.length<=2400);
        return {data:{content:[{type:'text',text:JSON.stringify({answer:'Cobalt bowls.',kind:'fact',citations:[1]})}]}};
      }});
    assert.equal(out.sources[0].documentId,'x.md');
    assert.equal(out.sources[0].resource,'one');
  }
  body='Now discontinued';
  assert.equal((await knowledge(()=>scope,{resource:'one',documentId:'x.md',passage:hit})).content,body);
  body='safe. '.repeat(1800)+'restricted';
  const live=await knowledge(()=>scope,{resource:'one',documentId:'x.md'});
  const bounded=await knowledge.indexPage(record,'x.md');
  assert.equal(bounded.content,live.content);assert.equal(bounded.partial,true);
  assert.equal(financial(bounded.content),false);
  const boundedHit={...hit,start:12,end:240,version:':'+fingerprint(bounded)};
  const shown=await knowledge(()=>scope,{resource:'one',documentId:'x.md',passage:boundedHit});
  assert.equal(financial(JSON.stringify(shown)),false);
  body='restricted '+body;
  await assert.rejects(knowledge(()=>scope,{resource:'one',documentId:'x.md',passage:hit}),{code:'NORA_INDEX_SKIP'});
});
test('structured operational evidence keeps each title, owner and due date together',()=>{
  const rows=Array.from({length:60},(_,i)=>JSON.stringify({title:'Review '+i,owner:'Person '+i,due:'2026-12-18'}));
  const page={source:'teamwork',title:'Project',content:rows.join('\n')};
  const hit=passageRead(page,{version:hash(12)+':'+fingerprint(page),start:1340,end:1610});
  for(const row of hit.content.split('\n'))assert.ok(rows.includes(row));
});
test('a long site page with repeated template text places the relevant paragraph first for the Zoom relay',
  {skip:!require('node:fs').existsSync(require('node:path').join(__dirname,'../../embedding-model'))},async()=>{
    for(const name of ['Lisa','Kevin','David','Morgan']){
      const {scopeNow,lookup}=require('../../scripts/check-collaboration-provider').pilot(true,{reads:0},name,true);
      const ctx=await require('../helpers/semantic-memory').pilotContext(scopeNow().catalog.docs,lookup,{});
      const [hit]=await ctx.semantic.rank(scopeNow(),['docs'],'Nora, please look up who reviews the checklist in the pilot handbook',{route:'knowledge'},'');
      assert.ok(hit.start>8000);
      const p=await lookup(scopeNow,{resource:'docs',documentId:hit.id,passage:hit});
      assert.ok(p.content.includes(name));
    }
  });

test('history classification without source labels cannot substitute unrelated project hits',async()=>{
  const catalog={one:record,call:{type:'meeting',botId:'shared'}};
  for(const spoken of [true,false]){
    const result=await answerKnowledge({spoken,question:'What color did we choose for Maple?',financial,
      decision:{route:'history',sources:[]},scopeNow:()=>({catalog,resources:['one','call'],revision:'1'}),
      lookup:async(_,args)=>{assert.equal(args.resource,'call');return {...args,title:'Maple',content:'The choice was cobalt.'};},
      post:async()=>({data:{content:[{type:'text',text:JSON.stringify({answer:'Cobalt.',kind:'fact',citations:[1]})}]}})});
    assert.equal(result.sources[0].resource,'call');
    const denied=await answerKnowledge({spoken,question:q,financial,decision:{route:'history'},scopeNow:()=>scope,lookup:assert.fail});
    assert.deepEqual(denied.sources,[]);
  }
});
