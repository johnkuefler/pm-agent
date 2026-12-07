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
  assert.equal(model.images[0].mimeType, 'image/png');
  assert.equal(bin.readUInt32BE(pigment.byteOffset), 0x89504e47);
  const head = model.nodes.find(n => n.name === 'Head');
  const parts = head.children.map(i => model.meshes[model.nodes[i].mesh]);
  const face = parts.find(p => p.name === 'Wolf3D_Head');
  assert.equal(parts.filter(p => p.name === 'Wolf3D_Head').length, 1, 'speech and blink must share the original face');
  assert.equal(face.primitives.length, 1);
  assert.deepEqual(face.extras.targetNames, ['jawOpen', 'blink']);
  const faceVertexCount = model.accessors[face.primitives[0].attributes.POSITION].count;
  for (const target of face.primitives[0].targets) assert.equal(model.accessors[target.POSITION].count, faceVertexCount);
  const volumes = face.primitives.map(p => model.accessors[p.attributes.POSITION]);
  const depth = Math.max(...volumes.map(a => a.max[2])) - Math.min(...volumes.map(a => a.min[2]));
  assert.ok(depth > .15, 'the head needs a front and a back');
  assert.ok(parts.some(p => p.name === 'Wolf3D_Hair'));
  assert.ok(!model.meshes.some(p => p.name === 'Wolf3D_Glasses'));
  for (const [name, targetName] of [['Wolf3D_Head','jawOpen'], ['Wolf3D_Teeth','jawOpen'], ['Wolf3D_Head','blink']]) {
    const part = parts.find(p => p.name === name && p.extras?.targetNames?.includes(targetName));
    const index = part.extras.targetNames.indexOf(targetName);
    assert.ok(index >= 0);
    assert.ok(part.primitives.some(p => model.accessors[p.targets[index].POSITION].min[1] < -.003),
      name + ' must deform when driven');
  }
});
