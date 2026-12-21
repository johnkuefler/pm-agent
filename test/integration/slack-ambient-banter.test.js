'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const axios = require('axios');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-banter-'));
Object.assign(process.env, { NORA_DATA_DIR: dataDir, NORA_TEST_MODE: '1', DATABASE_URL: '',
  NORA_API_KEY: 'test-key', SLACK_SIGNING_SECRET: 'test-secret', SLACK_BOT_TOKEN: 'test-bot-token',
  NORA_PM_TEAM_BANTER_ENABLED: 'true', ANTHROPIC_API_KEY: 'test-model-key' });
// The production runtime captures its randomness dependency during construction.
test.mock.method(Math, 'random', () => 0);
const runtime = require('../../server');
let base;
test.before(async () => {
  const server = await runtime.start({ port: 0, background: false });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await runtime.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('signed untagged Slack events deliver one bot GIF reply without any work tools', async t => {
  const sent = [], models = [], unexpected = [], reactions=[];
  let current;
  t.mock.method(axios, 'head', async url => {
    assert.equal(url, 'https://media.giphy.com/media/XIqCQx02E1U9W/giphy.gif');
    return { status: 200, headers: { 'content-type': 'image/gif' } };
  });
  t.mock.method(axios, 'get', async url => {
    const u=new URL(url),id=u.searchParams.get('channel');
    if(u.pathname==='/api/conversations.info')return {data:{ok:true,channel:{id,is_member:true,is_channel:true,context_team_id:'TTEST',
      is_archived:false,is_shared:id==='COTHER',is_ext_shared:id==='COTHER'}}};
    if(u.pathname==='/api/conversations.members')return {data:{ok:true,members:['UNORA','UTEAM']}};
    if(u.pathname==='/api/users.list')return {data:{ok:true,members:[{id:'UNORA',team_id:'TTEST',is_bot:true},
      {id:'UTEAM',team_id:'TTEST',is_email_confirmed:true}]}};
    if(u.pathname==='/api/conversations.history')return {data:{ok:true,messages:[current]}};
    unexpected.push(url);
    throw new Error('Unexpected outbound GET');
  });
  t.mock.method(axios, 'post', async (url, payload, config) => {
    if (url === 'https://api.anthropic.com/v1/messages') {
      models.push(payload);
      if(current.channel==='CINTERNAL')return {data:{stop_reason:'end_turn',content:[{type:'text',text:'{"reaction":"heart"}'}]}};
      return { data: { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
        reply: 'My fantasy roster is mostly backup connectors.', participation: 'unprompted', gif: 'typing',
      }) }] } };
    }
    if(url==='https://slack.com/api/reactions.add'){
      reactions.push(payload);
      return {data:{ok:true}};
    }
    if (url === 'https://slack.com/api/chat.postMessage') {
      assert.equal(config.headers.Authorization, 'Bearer test-bot-token');
      sent.push(payload);
      return { data: { ok: true, channel: payload.channel, ts: '123.456' } };
    }
    unexpected.push(url);
    throw new Error('Unexpected outbound POST');
  });
  const body = { type: 'event_callback', event_id: 'EvBanterTest', team_id: 'TTEST',
    authorizations: [{ user_id: 'UNORA', is_bot: true }], event: {
      type: 'message', channel: 'C031HHSBM1Q', channel_type: 'channel', user: 'UTEAM',
      ts: String(Date.now() / 1000), text: 'My fantasy football team is held together with duct tape.',
    } };
  async function deliver(input, valid = true) {
    current=input.event;
    const raw = JSON.stringify(input);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${crypto.createHmac('sha256', 'test-secret').update(`v0:${timestamp}:${raw}`).digest('hex')}`;
    const response = await fetch(`${base}/webhook/slack`, { method: 'POST', body: raw, headers: {
      'Content-Type': 'application/json', 'x-slack-request-timestamp': timestamp,
      'x-slack-signature': valid ? signature : 'invalid',
    } });
    await runtime.__test.drainSlackWebhookEvents();
    return response.status;
  }
  assert.equal(await deliver(body, false), 401);
  assert.equal(await deliver({ ...body, event: { ...body.event, channel: 'COTHER' } }), 200);
  assert.equal(sent.length, 0);
  assert.equal(await deliver(body), 200);
  assert.equal(await deliver(body), 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, 'C031HHSBM1Q');
  assert.equal(sent[0].thread_ts, undefined);
  assert.equal(sent[0].blocks.length, 1);
  assert.equal(sent[0].blocks[0].type, 'image');
  assert.match(sent[0].blocks[0].alt_text, /Kermit/);
  const greeting={...body,event_id:'EvWarm',event:{...body.event,channel:'CINTERNAL',text:'Sending some love to this crew!'}};
  await deliver(greeting,false);
  assert.equal(reactions.length,0);
  await deliver(greeting);
  await deliver(greeting);
  assert.deepEqual(reactions,[{channel:'CINTERNAL',timestamp:greeting.event.ts,name:'heart'}]);
  assert.equal(sent.length,1);
  assert.equal(models.length, 2);
  assert.equal(models[0].tools, undefined);
  assert.deepEqual(unexpected, []);
  const markers = JSON.parse(fs.readFileSync(path.join(dataDir, 'nora-markers.json'), 'utf8'));
  assert.equal(markers['slack-banter:C031HHSBM1Q'].last_reply_ts, '123.456');
  assert.equal(markers['slack-banter:C031HHSBM1Q'].unprompted_count, 1);
  assert.equal(markers['slack-banter:C031HHSBM1Q'].last_reply_gif_id, 'typing');
});
