'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the shipped Nora GLB contains the portrait, a volumetric head and usable speech and blink targets', () => {
  const bytes = fs.readFileSync(path.resolve(__dirname, '../../public/approved-avatar/nora.glb'));
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const model = JSON.parse(bytes.toString('utf8', 20, jsonEnd));
  const bin = bytes.subarray(jsonEnd + 8);
  assert.equal(model.buffers.length, 1);
  assert.equal(model.buffers[0].uri, undefined);
  assert.equal(model.images.length, 1);
  const pigment = model.bufferViews[model.images[0].bufferView];
  assert.equal(bin.readUInt16BE(pigment.byteOffset), 0xffd8);
  const head = model.nodes.find(n => n.name === 'Head');
  const parts = head.children.map(i => model.meshes[model.nodes[i].mesh]);
  const face = parts.find(p => p.name === 'Face');
  const volumes = face.primitives.map(p => model.accessors[p.attributes.POSITION]);
  const depth = Math.max(...volumes.map(a => a.max[2])) - Math.min(...volumes.map(a => a.min[2]));
  assert.ok(depth > .15, 'the head needs a front and a back');
  for (const [name, targetName] of [['Face','jawOpen'], ['Articulated mouth','jawOpen'],
    ['Near eyelid','blink'], ['Far eyelid','blink']]) {
    const part = parts.find(p => p.name === name);
    const index = part.extras.targetNames.indexOf(targetName);
    assert.ok(index >= 0);
    assert.ok(part.primitives.some(p => model.accessors[p.targets[index].POSITION].min[1] < -.003),
      name + ' must deform when driven');
  }
});
