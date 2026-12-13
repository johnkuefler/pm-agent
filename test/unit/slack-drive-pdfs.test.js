'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { slackDrive, filingEvent } = require('../../src/surfaces/slack/drive-pdfs');
const { driveAuth, scopes } = require('../../src/integrations/requester-drive-auth');
const { requesterDrive } = require('../../src/integrations/requester-drive');
const { verifySlackRequest } = require('../../src/runtime/source-attestation');

function memory() {
  const data = new Map();
  return { data, read: async key => data.get(key), update: async (key, fn) => {
    const value = fn(data.get(key)); if (value) data.set(key, value);
    return { changed: Boolean(value), value: data.get(key) };
  } };
}
function signed(text, user, attachment = false) {
  const event = { type: 'message', channel_type: 'im', channel: 'D' + user, user, text, ts: attachment ? '1.00' : '2.00' };
  if (attachment) event.files = [{ id: 'F1', mimetype: 'application/pdf' }];
  const body = { team_id: 'T', event, event_id: 'Ev' }, rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now()/1000)), signingSecret = 'fixture';
  const signature = 'v0=' + crypto.createHmac('sha256', signingSecret).update('v0:' + timestamp + ':' + rawBody).digest('hex');
  return { event, source: verifySlackRequest({ body, rawBody, signature, timestamp, signingSecret }).attestation };
}
const file = { filename: 'presentation.pdf', original_name: 'Présentation.pdf', inbox_id: '11', slack_file_id: 'F1', mimetype: 'application/pdf' };
const bytes = Buffer.from('%PDF-1.7 fixture');
const target = 'https://drive.google.com/drive/folders/new-folder';

test('Slack PDFs stay with their verified requester, wait for sign-in and folder, and reuse Drive IDs on retry', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'nora-drive-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir,'11__presentation.pdf'), bytes);
  const uploads = [], tokens = new Set(), store = memory();
  const service = slackDrive({ store, directory: () => dir, member: async a => a !== 'T/guest',
    auth: { token: async a => tokens.has(a) ? a : null, start: async a => 'https://accounts.google.com/' + a },
    drive: token => ({ findFolder: async () => ({ id: 'new-folder', name: 'New folder' }), generateIds: async () => ['stableID'],
      upload: async (folder,id,f,b) => { uploads.push({token,id}); assert.deepEqual(b,bytes); return 'https://drive.google.com/file/d/example/view'; } }) });
  const args = (text,user) => ({...signed(text,user,true), files: [file], failed: []});
  assert.match(await service.intake(args('Upload this PDF to Drive','one')),/folder link/);
  const link = signed(target,'one');
  assert.match(await service.followup(link.event, link.source),/Connect Google Drive/);
  const stranger = signed(target,'two');
  assert.equal(await service.followup(stranger.event, stranger.source),null);
  tokens.add('T/one'); tokens.add('T/two');
  const retry = signed('retry upload','one');
  assert.match(await service.followup(retry.event, retry.source),/Saved to New folder/);
  await service.followup(retry.event, retry.source);
  assert.deepEqual(uploads,[{token:'T/one',id:'stableID'}]);
  assert.match(await service.intake(args('Save this in ' + target,'two')), /Saved/);
  assert.deepEqual(uploads.map(v=>v.token),['T/one','T/two']);
  assert.match(await service.intake(args('Save this in ' + target,'guest')), /could not verify/);
  assert.match(await service.intake({...args('Upload this to Drive','one'),source:null}),/could not verify/);
  assert.equal(filingEvent(signed('Please review this PDF','one',true).event),false);
  assert.equal(filingEvent(signed('Can you add this to Lincoln Center Theater’s Google Drive? Under “website”?','one',true).event),true);
});

test('live Google capabilities decide folder access, also for historical name hints', async () => {
  let canAddChildren = false;
  const reads = [];
  const api = requesterDrive('requester-token',{ get: async (url, options) => {
    reads.push([url,options]); assert.equal(options.headers.Authorization,'Bearer requester-token');
    return {data:{ id:'new-folder',name:'Website',mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren} }};
  }});
  const hints=[{client:'Lincoln Center Theater',folder:'Website',id:'new-folder',users:['somebody-else']}];
  await assert.rejects(api.findFolder('Lincoln Center Theater’s Google Drive? Under “website”?',hints),/cannot add/);
  canAddChildren=true;
  assert.equal((await api.findFolder(target + '?resourcekey=key')).id,'new-folder');
  assert.equal(reads.at(-1)[1].headers['X-Goog-Drive-Resource-Keys'],'new-folder/key');
  assert.match(reads[0][0],/files\/new-folder$/);
});

test('Google connection is encrypted, PKCE-bound, single-use and confirmed only by the initiating Slack actor', async () => {
  const store=memory();
  const env={GOOGLE_OAUTH_CLIENT_ID:'c',GOOGLE_OAUTH_CLIENT_SECRET:'secret',MCP_CREDENTIALS_ENCRYPTION_KEY:'fixture'};
  const auth = driveAuth({ store, redirect:()=> 'https://nora.example/calendar/oauth/callback',env,http:{
    post:async (url,params) => {
      if(params.get('code')) {
        assert.ok(params.get('code_verifier'));return {data:{refresh_token:'sensitive-refresh',scope:scopes.join(' ')}};
      }
      assert.equal(params.get('refresh_token'),'sensitive-refresh');return {data:{access_token:'alice-token'}};
    }
  }});
  const url=new URL(await auth.start('T/Alice'));assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  const req={query:{state:url.searchParams.get('state'),code:'code'}};
  const res={set(){return this},type(){return this},status(n){this.code=n;return this},send(v){this.body=v}};
  await auth.callback(req,res); const proof=res.body.match(/connect drive ([a-f0-9]{36})/)[1];
  assert.equal(await auth.confirm('T/Bob',proof),false);
  assert.equal(await auth.token('T/Alice'),null);
  assert.equal(await auth.confirm('T/Alice',proof),true);
  assert.equal(await auth.confirm('T/Alice',proof),false);
  assert.equal(await auth.token('T/Alice'),'alice-token');
  assert.equal(await auth.token('T/Bob'),null);
  assert.ok(!JSON.stringify([...store.data]).includes('sensitive-refresh'));
  await auth.callback(req,res);assert.equal(res.code,400);
  await auth.disconnect('T/Alice');assert.equal(await auth.token('T/Alice'),null);
});

test('Google upload retries a committed file and verifies the actual bytes, folder and identifier', async () => {
  const folder = {id:'folder',name:'Website'};
  let checksum = crypto.createHash('md5').update(bytes).digest('hex');
  const api = requesterDrive('writer',{post: async (url,body,opts)=>{
    assert.ok(body.includes(bytes)); assert.equal(opts.headers.Authorization,'Bearer writer');
    assert.ok(body.includes(Buffer.from('Présentation.pdf')));
    throw Object.assign(new Error('already exists'),{response:{status:409}});
  }, get:async()=>({data:{id:'reserved',parents:['folder'],md5Checksum:checksum,mimeType:'application/pdf',webViewLink:target}})});
  assert.equal(await api.upload(folder,'reserved',file,bytes),target);
  checksum='something else';await assert.rejects(api.upload(folder,'reserved',file,bytes),/could not verify/);
});

test('a signed PDF upload request without the file asks for the attachment',async()=>{
  const request=signed('Please upload the client status PDF to Drive.','one');
  const service=slackDrive({});
  await require('../helpers/appraised')(request.event,'filing');
  assert.match(await service.followup(request.event,request.source),/Attach the PDF/);
});
