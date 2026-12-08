'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const {once} = require('node:events');
const {createEmotionControl} = require('../../src/runtime/brain/emotion');
const {registerEmotionRoutes} = require('../../src/routes/brain-emotion');

test('operator emotion settings persist, preserve zero, reject invalid values and refresh another runtime', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-emotion-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const options = {directory,postgres:() => false};
  const control = createEmotionControl(options), other = createEmotionControl(options);
  const app = express();
  app.use(express.json());
  registerEmotionRoutes(app,{control,requireAuth:(_req,_res,next)=>next(),
    requireOperatorAuth:(req,res,next)=>req.headers.operator === 'yes' ? next() : res.sendStatus(401)});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/admin/brain/emotion';
  const put=(level,operator='yes') => fetch(url,{method:'PUT',headers:{operator,'Content-Type':'application/json'},body:JSON.stringify({level})});
  assert.equal((await (await fetch(url)).json()).level,4);
  assert.equal((await put(10,'no')).status,401);
  for (const level of [-1,11,2.5,null,'5']) assert.equal((await put(level)).status,400);
  for (const level of [0,10,4]) {
    assert.equal((await (await put(level)).json()).level,level);
    assert.equal(control.current().allowBanter,level>0);
    assert.equal((await other.refresh()).level,level);
    assert.equal((await (await fetch(url)).json()).level,level);
  }
});
