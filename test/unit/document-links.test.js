'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {knowledgeService}=require('../../src/runtime/knowledge-service');
const {answerKnowledge}=require('../../src/runtime/knowledge-answer');
const doc='https://docs.google.com/document/d/abcd0123456789/edit';
const base=process.env.TEAMWORK_BASE_URL='https://agency.teamwork.com';
const form=base+'/app/public/forms/abc123';
const site={type:'confluence',entireSite:true,cloudId:'agency',transport:'mcp',title:'Procedures',link:'https://example.org/page/{pageId}'};
const scope={resources:['pages'],catalog:{pages:site},revision:'r'};
const financial=t=>t.includes('restricted');
const resource='pages',documentId='12';
function reader(body){
  return knowledgeService({financial,callKnowledgeTool:async(source,name,args)=>{
    assert.equal(name,'getConfluencePage');
    return {structuredContent:{id:args.pageId,status:'current',title:'Office guide',body}};
  }});
}
const article={type:'doc',content:[
  {type:'inlineCard',attrs:{url:doc+'?secret=123#section'}},
  {type:'text',text:'Use the intake form',marks:[{type:'link',attrs:{href:form}}]},
  ...['https://other.teamwork.com/app/public/forms/a','https://evil.com',base+'/redirect',doc+'/../redirect',
    'https://name:pw@agency.teamwork.com/app/public/forms/a'].map(url=>({type:'inlineCard',attrs:{url}}))
]};
test('only approved destinations on a granted current page can be cited, never fetched or embedded',async()=>{
  const lookup=reader(article);
  const args={resource,documentId,includeLinks:true};
  assert.deepEqual((await lookup(()=>scope,args)).links.map(l=>l.url),[doc,form]);
  assert.ok(!JSON.stringify(await lookup.indexPage(site,'12')).includes('https://docs'));
  assert.equal((await lookup(()=>scope,{resource,documentId})).links,undefined);
  await assert.rejects(lookup(()=>({...scope,resources:[]}),args),/outside/);
  const html=reader('<p>Use the <a href="'+form+'">intake form</a>.</p>');
  assert.deepEqual((await html(()=>scope,args)).links,[{title:'intake form',url:form}]);
});
test('only the direct DM link request can select a document by citation, without exposing target URLs to the model',async()=>{
  for(const privateDm of [true,false]){
    const result=await answerKnowledge({scopeNow:()=>scope,privateDm,financial,lookup:reader(article),
      question:'Can you send me the intake form?',appraisal:{route:'knowledge',detail:'resource_link',sources:['confluence']},
      internalContext:{find:()=>[[resource,documentId]]},post:async(_,body)=>{
        const page=JSON.parse(body.messages[0].content).recentPages[0];
        assert.ok(!JSON.stringify(body).includes(form));
        assert.equal(page.documents?.length,privateDm?2:undefined);
        if(privateDm)assert.deepEqual(page.documents.map(l=>l.destination),['Google document','Teamwork form']);
        return {data:{content:[{type:'text',text:JSON.stringify({answer:'Use the intake form.',kind:'fact',match:'requested',
          citations:[privateDm?page.documents[1].citation:page.citation]})}]}};
      }});
    assert.equal(result.sources[0].url,privateDm?form:'https://example.org/page/12');
    assert.equal(result.text,privateDm?'Here you go!':'Use the intake form.');
  }
});
test('a direct document is distinguishable from its identically titled source in a follow-up',async()=>{
  const result=await answerKnowledge({scopeNow:()=>scope,privateDm:true,financial,lookup:reader(article),
    history:[{question:'Where is our guide?',answer:'Old answer',sources:[[resource,documentId]]}],
    question:'Send it here?',appraisal:{route:'knowledge',detail:'resource_link',sources:['confluence']},
    internalContext:{find:()=>[[resource,documentId]]},post:async(_,body)=>{
      const {recentPages:[page],priorConversation}=JSON.parse(body.messages[0].content);
      assert.deepEqual(priorConversation,[{question:'Where is our guide?'}]);
      return {data:{content:[{type:'text',text:JSON.stringify({answer:'I cannot attach a link.',kind:'fact',match:'related',
        citations:[page.citation,page.documents[0].citation]})}]}};
    }});
  assert.match(result.text,/closest match/);
  assert.doesNotMatch(result.text,/cannot/);
  assert.deepEqual(result.sources.map(s=>[s.title,s.url]),[
    ['Office guide (Google document)',doc],['Office guide','https://example.org/page/12']]);
});
test('no match keeps the sourced explanation and omits any incidental file',async()=>{
  const result=await answerKnowledge({scopeNow:()=>scope,privateDm:true,financial,lookup:reader(article),
    question:'Is there a separate parking permit form?',appraisal:{route:'knowledge',detail:'resource_link',sources:['confluence']},
    internalContext:{find:()=>[[resource,documentId]]},post:async(_,body)=>{
      assert.ok(body.output_config.format.schema.required.includes('match'));
      const page=JSON.parse(body.messages[0].content).recentPages[0];
      return {data:{content:[{type:'text',text:JSON.stringify({answer:'The guide does not list one.',kind:'fact',match:'none',
        citations:[page.citation,page.documents[1].citation]})}]}};
    }});
  assert.equal(result.text,'The guide does not list one.');
  assert.deepEqual(result.sources.map(s=>s.url),['https://example.org/page/12']);
});
