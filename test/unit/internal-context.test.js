'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {internalContext,bindingKey}=require('../../src/runtime/brain/internal-context');
const {knowledgeService}=require('../../src/runtime/knowledge-service');
const {answerKnowledge}=require('../../src/runtime/knowledge-answer');
const {excerpt}=require('../../src/runtime/brain/evidence-excerpt');
const wiki={type:'wiki',vault:'acme',title:'Acme wiki',link:'https://example.org/{path}'};
const other={...wiki,vault:'private',title:'Private wiki'};
const fleet={type:'fleet',agentSlug:'acme-web',clientName:'Acme',title:'Acme Fleet',link:'https://example.org/fleet'};
function memory(){
  const data=new Map();
  return {update:async(k,f)=>{const v=f(data.get(k));if(v)data.set(k,v);return {changed:Boolean(v),value:data.get(k)};}};
}
test('discovery crosses sources only inside the current grants, survives restart and invalidates changed bindings',async()=>{
  const store=memory();let calls=0;
  const docs=new Map([[bindingKey(wiki),wiki],[bindingKey(other),other],[bindingKey(fleet),fleet]]);
  const opts={store,bindings:()=>docs,directory:async r=>{calls++;return [{id:r.type==='fleet'?'record':r.vault+'.md',title:'Holiday launch',description:'calendar'}]}};
  let ctx=internalContext(opts);await ctx.tick();assert.equal(calls,3);
  const scope={resources:['w','f'],catalog:{w:wiki,f:fleet,p:other}};
  assert.deepEqual(new Set(ctx.find(scope,'Acme holiday launch', ['w','f','p']).map(v=>v[0])),new Set(['w','f']));
  assert.deepEqual(ctx.find({...scope,resources:[]},'holiday launch'),[]);
  ctx=internalContext(opts);await ctx.tick();assert.equal(calls,3);
  assert.deepEqual(ctx.find({...scope,catalog:{...scope.catalog,w:{...wiki,vault:'replacement'}}},'holiday launch',['w']),[]);
});
test('a wiki question with no literal match offers scoped page choices and requires a fresh full read',async()=>{
  let now=1000;
  const docs=new Map([[bindingKey(wiki),wiki],[bindingKey(other),other]]);
  const ctx=internalContext({store:memory(),bindings:()=>docs,now:()=>now,directory:async r=>
    [{id:r.vault+'/positioning.md',title:'Positioning',description:'Directory only'},{id:'restricted.md',title:'Finance'}]});
  await ctx.tick();
  const scope={revision:'1',resources:['w'],catalog:{w:wiki,p:other}};
  assert.deepEqual(ctx.wikiPages(scope,'p'),[]);
  assert.deepEqual(ctx.wikiPages({...scope,catalog:{w:{...wiki,vault:'replaced'}}},'w'),[]);
  for(const spoken of [true,false]){
    let reads=0;
    const reply=await answerKnowledge({spoken,scopeNow:()=>scope,internalContext:ctx,
      question:'What does the Acme wiki say they are famous for?',decision:{route:'knowledge',sources:['wiki']},
      financial:s=>s.includes('restricted'),lookup:async(_,args)=>{
        reads++;
        assert.deepEqual(args,{resource:'w',documentId:'acme/positioning.md'});
        return {...args,source:'wiki',title:'Positioning',content:'Handmade blankets.'};
      },post:async(_,body)=>{
        const view=JSON.parse(body.messages[0].content);
        assert.deepEqual(view.catalog[0].wikiPages,['acme/positioning.md']);
        assert.equal(view.catalog[0].searchFirst,false);
        assert.deepEqual(view.recentPages,[]);
        return {data:{content:[reads?{type:'text',text:'{"answer":"Handmade blankets.","kind":"fact","citations":[1]}'}:
          {type:'tool_use',id:'1',name:'knowledge_read',input:{resource:'w',documentId:view.catalog[0].wikiPages[0]}}]}};
      }});
    assert.equal(reads,1);
    assert.equal(reply.sources[0].documentId,'acme/positioning.md');
  }
  now+=86400000;
  assert.deepEqual(ctx.wikiPages(scope,'w'),[]);
});
test('a wiki follow-up ignores unrelated indexed hits and refreshes only its approved vault',async()=>{
  const scope={revision:'1',resources:['w','p','f','h'],catalog:{w:wiki,p:other,f:fleet,h:{type:'confluence',title:'Handbook'}}};
  const history=[{question:'What sets Acme apart?',answer:'Unverified prior wording',sources:[['w','brand.md']]}];
  for(const spoken of [true,false]){
    const reads=[];
    const reply=await answerKnowledge({history,spoken,question:'How do they do it?',scopeNow:()=>scope,
      decision:{route:'followup',sources:[]},financial:()=>false,
      internalContext:{find:()=>[['h','42'],['f','record'],['p','wrong.md']]},
      lookup:async(_,args)=>{reads.push(args);return {...args,title:'Acme positioning',content:'They hand paint each piece.'}},
      post:async(_,body)=>{
        const input=JSON.parse(body.messages[0].content);
        assert.deepEqual(input.catalog.map(x=>x.resource),['w']);
        assert.deepEqual(input.priorConversation,[{question:history[0].question}]);
        return {data:{content:[{type:'text',text:JSON.stringify({kind:'fact',citations:[1],answer:'By hand.'})}]}};
      }});
    assert.deepEqual(reads,[{resource:'w',documentId:'brand.md'}]);
    assert.equal(reply.sources[0].documentId,'brand.md');
  }
});
test('a recall of the preceding wiki detail refreshes evidence and keeps the human-only recall path separate',async()=>{
  const scope={revision:'1',resources:['w'],catalog:{w:wiki}};
  const history=[{question:'What makes them special?',answer:'Earlier claim of 20 layers',sources:[['w','brand.md']]}];
  for(const currentOnly of [true,false]){
    const appraisal={kind:'recall',route:'followup',focus:currentOnly?'current':'last',currentOnly,lastOnly:!currentOnly};
    const result=await answerKnowledge({scopeNow:()=>scope,history,appraisal,financial:()=>false,
      question:currentOnly?'I said six, what did I say?':'How many layers again?',
      lookup:async(_,args)=>({...args,title:'Product',content:'Five layers.'}),
      post:async(_,body)=>{
        const input=JSON.parse(body.messages[0].content);
        assert.equal(input.recentPages.length,currentOnly?0:1);
        assert.doesNotMatch(body.messages[0].content,/Earlier claim/);
        const reply=currentOnly?{kind:'clarification',answer:'Six.',citations:[]}:{kind:'fact',answer:'Five.',citations:[1]};
        return {data:{content:[{type:'text',text:JSON.stringify(reply)}]}};
      }});
    assert.equal(result.sources.length,currentOnly?0:1);
  }
});
test('Fleet validates client and agent, excludes costs and restricted runs, checks grants again at delivery',async()=>{
  let current={revision:'v1',resources:['f'],catalog:{f:fleet}},change=false;
  let detail={slug:'acme-web',client:'Acme'},history={slug:'acme-web',runs:[{summary:'Completed seasonal audit',tokenCostCents:12345},{summary:'PRIVATE'}]};
  const lookup=knowledgeService({financial:s=>s.includes('PRIVATE'),callKnowledgeTool:async(_source,name)=>{
    if(name==='list_agent_runs'&&change) current={...current,revision:'v2',resources:[]};
    return {structuredContent:name==='list_agents'?{truncated:false,agents:[detail]}:history};
  }});
  const args={resource:'f',documentId:'record'};
  const page=await lookup(()=>current,args);assert.match(page.content,/seasonal audit/);assert.doesNotMatch(JSON.stringify(page),/12345|PRIVATE/);
  detail.client='Other';await assert.rejects(lookup(()=>current,args),/outside binding/);detail.client='Acme';
  history.slug='other';await assert.rejects(lookup(()=>current,args),/identity changed/);history.slug='acme-web';
  change=true;await assert.rejects(lookup(()=>current,args),/Access changed/);await assert.rejects(lookup(()=>current,args),/outside/);
});
test('Fleet reads reject missing and ambiguous bindings and verify truncated listings before fetching runs',async()=>{
  const scope={revision:'v1',resources:['f'],catalog:{f:fleet}};
  const detail={client:'Acme',slug:'acme-web'};
  for(const list of [{agents:[]},{agents:[detail,detail]},{agents:[detail],truncated:true}]){
    const ops=[];
    const lookup=knowledgeService({financial:()=>false,callKnowledgeTool:async(_,op)=>{
      ops.push(op);
      return {structuredContent:op==='list_agents'?{truncated:false,...list}:{...detail,client:'Other'}};
    }});
    await assert.rejects(lookup(()=>scope,{resource:'f',documentId:'record'}),/outside binding/);
    assert.deepEqual(ops,list.truncated?['list_agents','agent_detail']:['list_agents']);
  }
});
test('a restricted Fleet summary never promotes an older failure in semantic or direct answers',async()=>{
  const {fingerprint}=require('../../src/runtime/brain/semantic-passages');
  const scope={revision:'r',resources:['f'],catalog:{f:fleet}};
  const runs=[5,4,3,2,1].map(n=>({status:n===1?'failed':'completed',startedAt:'2026-12-0'+n+'T07:00:00Z',
    summary:n===1?'Build failed':'PRIVATE',tokenCostCents:12345,error:'SECRET'}));
  const financial=s=>s.includes('PRIVATE');
  const call=async(_,op)=>({structuredContent:op==='list_agents'?{truncated:false,agents:[{client:'Acme',slug:'acme-web'}]}:{slug:'acme-web',runs}});
  const lookup=knowledgeService({financial,callKnowledgeTool:call});
  const args={resource:'f',documentId:'record'};
  const raw=await lookup(()=>scope,args);
  assert.equal(raw.updated,runs[0].startedAt);
  assert.equal(JSON.parse(raw.content).runs[0].summary,null);
  assert.equal(raw.partial,true);
  assert.doesNotMatch(raw.content,/SECRET|12345|PRIVATE/);
  for(const long of [false,true]){
    if(long)for(const row of runs.slice(1,4))row.summary='Report. '.repeat(105);
    const indexed=await lookup.indexPage(fleet,'record');
    const end=indexed.content.length;
    const hit={resource:'f',id:'record',version:':'+fingerprint(indexed),start:end-14,end};
    for(const spoken of [false,true]){
      let inspected=false;
      await answerKnowledge({spoken,question:'What did the Acme Fleet agent do most recently?',scopeNow:()=>scope,
        financial,decision:{route:'knowledge',sources:['fleet']},lookup,
        internalContext:{find:()=>[],semantic:{rank:async()=>[hit]}},post:async(_url,body)=>{
          const [page]=JSON.parse(body.messages[0].content).recentPages;
          assert.match(page.content,/completed.*2026-12-05/);
          assert.match(page.content,/Build failed/);
          assert.doesNotMatch(page.content,/PRIVATE|SECRET|12345/);
          inspected=true;
          return {data:{content:[{type:'text',text:JSON.stringify({answer:'The newest run completed.',citations:[1],kind:'fact'})}]}};
        }});
      assert.ok(inspected);
    }
  }
  const brief=require('../../src/runtime/brain/agency-brief').agencyBriefs({financial,call});
  const client={name:'Acme',agents:[{slug:'acme-web'}]};
  const cached=[{type:'fleet',key:'acme-web',text:'Build failed'},{type:'fleet',key:'other',text:'Unbound'}];
  const current=await brief.currentSections(cached,client,undefined,'What changed?');
  assert.equal(current.length,1);
  assert.match(current[0].text,/2026-12-05.*completed/);
  assert.doesNotMatch(current[0].text,/failed|PRIVATE|SECRET|12345/);
});
test('Slack and voice read and cite the same live documents from a matching catalog',async()=>{
  const scope={revision:'1',resources:['w','f'],catalog:{w:wiki,f:fleet}};
  for(const spoken of [false,true]){
    const read=[];
    const out=await answerKnowledge({question:'Compare the Acme holiday launch wiki and Fleet.',spoken,scopeNow:()=>scope,financial:()=>false,
      internalContext:{find:()=>[['w','launch.md'],['f','record'],['p','private']]},
      lookup:async(_s,{resource,documentId})=>{read.push(resource);return {resource,documentId,source:scope.catalog[resource].type,url:'https://example.org/'+resource,title:resource,content:'Read '+resource};},
      post:async(_url,body)=>{const pages=JSON.parse(body.messages[0].content).recentPages;assert.equal(pages.length,2);return {data:{content:[{type:'text',text:JSON.stringify({answer:'Two records',citations:[1,2],kind:'fact'})}]}};}});
    assert.deepEqual(read,['w','f']);assert.equal(out.sources.length,2);
  }
});
test('a natural approval question keeps the client process separate from agent reviews in Slack and voice',async()=>{
  const resource={type:'confluence',title:'Agency'};
  const scope={revision:'r',resources:['docs'],catalog:{docs:resource}};
  const records=[
    {id:'1',title:'How to handle spam',description:'Filter the form.'},
    {id:'2',title:'What agents normally do',description:'General notes.'},
    {id:'3',title:'Approving an agent',description:'Approval of an automation'},
    {id:'4',title:'Campaign procedure',description:'Client approval is required before build.'}];
  const ctx=internalContext({store:memory(),bindings:()=>new Map([[bindingKey(resource),resource]]),directory:async()=>records});
  await ctx.tick();
  const question='How do you guys normally handle client approvals?';
  for(const spoken of [false,true]){
    const reply=await answerKnowledge({scopeNow:()=>scope,question,spoken,financial:()=>false,internalContext:ctx,
      lookup:async(_s,args)=>{
        const record=records.find(r=>r.id===args.documentId);
        return {...args,source:'confluence',title:record.title,content:'Background. '.repeat(350)+record.description};
      },post:async(_url,payload)=>{
        const {recentPages}=JSON.parse(payload.messages[0].content);
        assert.deepEqual(recentPages.map(p=>p.documentId),['4']);
        assert.match(recentPages[0].content,/Client approval/);
        return {data:{content:[{type:'text',text:JSON.stringify({answer:'Campaigns need client approval before build.',kind:'fact',citations:[1]})}]}};
      }});
    assert.equal(reply.sources[0].documentId,'4');
  }
});
test('bounded excerpts retain later relevant material and label partial coverage',()=>{
  const page={source:'wiki',content:'Unrelated material. '.repeat(220)+'Holiday launch approvals are due Friday.'};
  assert.match(excerpt(page,'holiday approvals').content,/due Friday/);assert.equal(excerpt(page,'holiday approvals').partial,true);
});
