'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const {verifySlackRequest} = require('../../src/runtime/source-attestation');
const {softwareRenewals,actionId} = require('../../src/surfaces/slack/software-renewals');
const {renewalSheet} = require('../../src/integrations/renewal-sheet');

const config = {team:'T123',channel:'C123',editors:['U1','U2'],tab:'2027 Software',sheetId:42,id:'example-spreadsheet-123'};
const label = stringValue => ({userEnteredValue:{stringValue}});
const num = numberValue => ({userEnteredValue:{numberValue}});
const row = (...values) => ({values});
function fixture() {
  const names = [row(label('Tool / Subscription')),row(label('Design App'))];
  const billing = [row(...['Monthly','Annual','Annualized','Status'].map(label)),
    row({},num(1200),{userEnteredValue:{formulaValue:'=G2'},effectiveValue:{numberValue:1200}},label('Active'))];
  const data = [{rowData:names},{startColumn:5,rowData:billing},
    {startColumn:17,rowData:[row(label('Latest Posted Amount')),row(num(660))]}];
  const sheet = {properties:{title:config.tab,sheetId:42,gridProperties:{rowCount:100}},data};
  const writes=[],messages=[],reviews=[],marks=[],states=new Map();
  const http = {
    async get(url,{params}) {
      assert.deepEqual(params.getAll('ranges'),["'2027 Software'!A1:A","'2027 Software'!F1:I","'2027 Software'!R1:R"]);
      return {data:{sheets:[sheet]}};
    },
    async post(url,body) {
      writes.push(body);
      const cell=body.requests[0].updateCells.rows[0].values[0];
      billing[1].values[1]=cell;
      billing[1].values[2].effectiveValue=cell.userEnteredValue;
    }
  };
  const book = renewalSheet({...config,token:async()=>'test',http});
  const store={async update(key,fn){
    const value=fn(states.get(key));
    if(value) states.set(key,value);
    return {changed:!!value,value};
  }};
  let clock = Date.now(), enabled=true;
  const workflow=softwareRenewals({config,store,book,now:()=>clock,botId:()=>'UB',approved:()=>enabled,
    slack:async(method,payload)=>{assert.equal(method,'chat.postEphemeral');reviews.push(payload);},
    mark:(channel,ts)=>marks.push([channel,ts]),
    post:async(origin,text)=>{messages.push({origin,text});return {ok:true};}});
  async function request(text='Please lower the expected Design App cost in our software subscription spreadsheet per the note',overrides={}) {
    const body={team_id:config.team,event_id:'Ev1',event:{channel:config.channel,ts:'10.1',user:'U1',type:'app_mention',text:'<@UB> '+text,...overrides}};
    const rawBody=JSON.stringify(body), timestamp=Math.floor(clock/1000);
    const signature='v0='+createHmac('sha256','test').update('v0:'+timestamp+':'+rawBody).digest('hex');
    const {attestation}=verifySlackRequest({body,rawBody,timestamp,signature,signingSecret:'test'});
    return workflow.inbound(body,attestation);
  }
  const click=(user='U1',channel='C123')=>workflow.button({team:{id:'T123'},channel:{id:channel},user:{id:user},
    actions:[{action_id:actionId,value:reviews[0].blocks[1].elements[0].value,action_ts:'11.5'}]});
  return {request,click,messages,reviews,writes,billing,names,http,marks,workflow,sheet,
    expire(){clock+=610000;},revoke(){enabled=false;}};
}

test('a vague reduction gets a private proposal and a single verified, threaded receipt',async()=>{
  const f=fixture();
  assert.ok(await f.request());
  await f.request();
  assert.equal(f.reviews.length,1);
  assert.match(f.reviews[0].text,/660.00.*different period/);
  assert.deepEqual(f.marks,[['C123','10.1']]);
  await f.click('U2'); await f.click('U1','C456');
  assert.equal(f.writes.length+f.messages.length,0);
  await Promise.all([f.click(),f.click()]);
  assert.deepEqual(f.writes,[{requests:[{updateCells:{
    range:{sheetId:42,startRowIndex:1,endRowIndex:2,startColumnIndex:6,endColumnIndex:7},
    fields:'userEnteredValue',rows:[row(num(660))]}}]}]);
  assert.equal(f.messages.length,1);
  assert.equal(f.messages[0].origin.replyThread,'10.1');
  assert.doesNotMatch(f.messages[0].text,/\$|660|1200/);
});
test('only a signed direct mention from an approved editor in the configured channel qualifies',async()=>{
  const f=fixture();
  for(const override of [{user:'U3'},{channel:'C2'},{bot_id:'B1'},{type:'message'},{edited:{}}])
    assert.equal(await f.request(undefined,override),false);
  assert.equal(await f.workflow.inbound({team_id:'T123',event:{type:'app_mention',channel:'C123',user:'U1',text:'<@UB> lower renewal'}}),false);
  f.revoke(); assert.equal(await f.request(),false);
  assert.equal(f.reviews.length,0);
});
test('edits stop on stale data, permission loss or expired approvals',async()=>{
  for(const alter of [f=>f.revoke(),f=>f.expire(),f=>f.billing[1].values[1]=num(500),f=>f.names.reverse(),
    f=>f.billing[1].values[2].userEnteredValue.formulaValue='=G2+0']){
    const f=fixture(); await f.request(); alter(f); await f.click();
    assert.equal(f.messages.length+f.writes.length,0);
  }
});
test('no approval for ambiguous records, formulas in inputs, monthly fees, invalid amounts or inaccessible workbooks',async()=>{
  for(const alter of [f=>f.names.push(f.names[1]),f=>f.billing[1].values[1]={userEnteredValue:{formulaValue:'=1200'}},
    f=>f.billing[1].values[0]=num(5),f=>f.billing[1].values[1].dataValidation={},f=>f.billing[1].values[3]=label('Cancelled'),
    f=>f.sheet.properties.sheetId=99,f=>f.http.get=async()=>{throw Error('denied');}]){
    const f=fixture(); alter(f); await f.request();
    assert.equal(f.reviews[0].blocks,undefined);
    assert.equal(f.messages.length+f.writes.length,0);
  }
  for(const amount of ['$600 ish','$0','$1200','$300 or $400','$100/month']){
    const f=fixture(); await f.request('update Design App annual cost to '+amount);
    assert.equal(f.reviews[0].blocks,undefined);
  }
});
test('a missing response requires fresh verification of value and formula without retrying',async()=>{
  for (const mode of ['lost','wrongTotal','rejected']) {
    const f=fixture(), write=f.http.post;
    let calls=0;
    f.http.post=async(...args)=>{
      calls++;
      if(mode!=='rejected') await write(...args);
      if(mode==='wrongTotal') f.billing[1].values[2].effectiveValue={numberValue:7};
      throw Error('timeout');
    };
    await f.request('Update Design App annual cost to $1,123.50',{thread_ts:'8.9'});
    await f.click(); await f.click();
    assert.equal(calls,1);
    assert.equal(f.messages.length,mode==='lost'?1:0);
    if(mode==='lost') assert.equal(f.messages[0].origin.replyThread,'8.9');
  }
});
