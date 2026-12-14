'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { registerCommands } = require('../../src/surfaces/slack/meeting-commands');

test('Slack billing buttons require an authentic action body and preserve the original actor and channel',async t=>{
  const prior=process.env.SLACK_SIGNING_SECRET;
  process.env.SLACK_SIGNING_SECRET='isolated-test-secret';
  t.after(()=>{if(prior===undefined)delete process.env.SLACK_SIGNING_SECRET;else process.env.SLACK_SIGNING_SECRET=prior;});
  const app=express(), received=[];
  registerCommands(app,{track:(_label,work)=>work(),confirmTime:p=>received.push(p)});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const payload={type:'block_actions',user:{id:'U1'},channel:{id:'C1'},team:{id:'T1'},
    actions:[{action_id:'nora_time_confirm',action_ts:'1783960200.500',value:'123456789abc'}]};
  const raw=new URLSearchParams({payload:JSON.stringify(payload)}).toString();
  const ts=String(Math.floor(Date.now()/1000));
  const sig=createHmac('sha256',process.env.SLACK_SIGNING_SECRET).update('v0:'+ts+':'+raw).digest('hex');
  const submit=body=>fetch('http://127.0.0.1:'+server.address().port+'/slack/nora/actions',{method:'POST',body,
    headers:{'Content-Type':'application/x-www-form-urlencoded','x-slack-request-timestamp':ts,'x-slack-signature':'v0='+sig}});
  assert.equal((await submit(raw.replace('U1','U2'))).status,401);
  assert.deepEqual(received,[]);
  assert.equal((await submit(raw)).status,200);
  assert.deepEqual(received,[payload]);
});

test('signed slash commands persist the request before ACK and cannot spoof another workspace', async t => {
  const prior = process.env.SLACK_SIGNING_SECRET;
  process.env.SLACK_SIGNING_SECRET = 'isolated-signature-key';
  t.after(() => { if (prior === undefined) delete process.env.SLACK_SIGNING_SECRET; else process.env.SLACK_SIGNING_SECRET = prior; });
  const app = express();
  const events = [];
  registerCommands(app, {
    scope: origin => origin.team === 'T' ? { actions: ['meet'] } : null,
    reserve: async (origin, trigger, intent) => { events.push([origin, trigger, intent]); return { key: 'durable' }; },
    track: (_label, work) => { setImmediate(work); },
    run: key => events.push(key), unavailable: () => 'Access unavailable.'
  });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  async function submit(team, secret) {
    const raw = new URLSearchParams({ team_id: team, user_id: 'U', channel_id: 'D1', channel_name: 'directmessage',
      trigger_id: 't1', command: '/nora', text: 'meet Handoff' }).toString();
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', secret).update('v0:' + ts + ':' + raw).digest('hex');
    return fetch('http://127.0.0.1:' + server.address().port + '/slack/nora/commands', { method: 'POST', body: raw,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': ts, 'x-slack-signature': 'v0=' + sig } });
  }
  assert.equal((await submit('T', 'wrong')).status, 401);
  assert.equal((await (await submit('other', process.env.SLACK_SIGNING_SECRET)).json()).response_type, 'ephemeral');
  assert.equal(events.length, 0);
  const response = await submit('T', process.env.SLACK_SIGNING_SECRET);
  assert.equal(response.status, 200); assert.equal(await response.text(), '');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [[{ team: 'T', user: 'U', channel: 'D1', direct: true }, 't1', { topic: 'Handoff', mode: 'conversation' }], 'durable']);
});
