'use strict';

// Run once on the GLB produced by dress-holiday-avatar.py. Requires @napi-rs/canvas
// at build time only. Project the approved portrait onto the neutral mesh so its
// landmarks follow the existing blink and speech targets on both Zoom renderers.
const fs = require('node:fs');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

function remap(value, knots) {
  const i = knots.findIndex(([x]) => value < x);
  if (i <= 0) return value;
  const [x, y] = knots[i - 1], [next, target] = knots[i];
  return y + (target - y) * (value - x) / (next - x);
}

// Neutral camera coordinates in the 1254 px reference, anchored at the temples,
// eyes, nose, lip seam and chin. Keep the shoulder and collar joins stationary.
const across = [[0,0],[410,418],[455,451],[500,481],[554,532],[639,612],[726,694],[781,745],[823,796],[868,841],[1254,1254]];
const down = [[0,0],[255,266],[340,353],[390,400],[415,418],[440,442],[454,455],[530,525],[585,575],[609,597],[638,624],[715,696],[820,820],[1254,1254]];

async function fit() {
  const file = fs.readFileSync(process.argv[2]);
  const end = 20 + file.readUInt32LE(12);
  const model = JSON.parse(file.toString('utf8', 20, end));
  const bin = file.subarray(end + 8);
  const views = model.bufferViews;
  const image = views[model.images[0].bufferView];
  const ref = await loadImage('scripts/avatar-assets/holiday-reference.webp');
  const old = await loadImage(bin.subarray(image.byteOffset, image.byteOffset + image.byteLength));
  if (ref.width !== 1254 || ref.height !== 1254 || old.width !== 3072) throw Error('Unexpected holiday model');
  const atlas = createCanvas(1254 + 1024, 1254);
  const ctx = atlas.getContext('2d');
  ctx.drawImage(ref, 0, 0);
  ctx.drawImage(old, 0, 0, 2048, 1024, 1254, 0, 1024, 512);
  // Preserve the original knit underneath moving locks of hair.
  ctx.drawImage(ref, 0, 627, 1254, 627, 1254, 512, 1024, 512);
  for (const x of [291, 615]) ctx.drawImage(old, 2048 + x, 664, 118, 99, 1254 + x, 664, 118, 99);

  function floats(accessor, size) {
    return new Float32Array(bin.buffer, bin.byteOffset + views[accessor.bufferView].byteOffset +
      (accessor.byteOffset || 0), accessor.count * size);
  }
  for (const mesh of model.meshes) {
    const { attributes } = mesh.primitives[0];
    const points = model.accessors[attributes.POSITION];
    const coords = model.accessors[attributes.TEXCOORD_0];
    const pos = floats(points, 3), uv = floats(coords, 2);
    const hair = mesh.name === 'Wolf3D_Hair';
    const face = /^(EyeLeft|EyeRight|Wolf3D_Head|Wolf3D_Teeth)$/.test(mesh.name);
    for (let i = 0; i < points.count; i++) {
      const j = 3 * i, k = 2 * i;
      const scale = 1254 * 1.135 / (1 - pos[j+2] * .29);
      let x = 627 + (pos[j] + .005) * scale, y = 627 - (pos[j+1] - .431) * scale;
      if (face) {
        x += Math.max(0, Math.min(1, (815 - y) / 140)) * (remap(x, across) - x);
        y = remap(y, down);
      } else if (hair) {
        x = 633 + (x - 639) * .95;
        y = remap(y, [[0,0],[340,354],[450,448],[980,928],[1254,1254]]);
      }
      // Extend the cap past the flyaway fibres at the silhouette.
      if (mesh.name === 'Santa hat') {
        x = 680 + (x - 680) * 1.093;
        y = 220 + (y - 220) * 1.085;
      }

      if (mesh.name === 'Fair Isle sweater') x = 627 + (x - 627) * 1.026;
      // Keep the hidden back of the folded hat behind the brim as the head turns.
      if (mesh.name === 'Santa hat' && i >= points.count / 2) pos[j+2] = .11;
      const fitted = 1254 * 1.135 / (1 - pos[j+2] * .29);
      pos[j] = (x - 627) / fitted - .005;
      pos[j+1] = .431 + (627 - y) / fitted;
      if (mesh.name === 'Fair Isle sweater') {
        uv[k] = (1254 + 1024 * x / 1254) / atlas.width;
        uv[k+1] = Math.min(1023, 1024 * y / 1254) / atlas.height;
      } else if ((face && mesh.name !== 'Wolf3D_Teeth') || hair || mesh.name === 'Santa hat') {
        uv[k] = x / atlas.width;
        uv[k+1] = y / atlas.height;
      } else {
        uv[k] = (1254 + uv[k] * 1536) / atlas.width;
        uv[k+1] *= 512 / atlas.height;
      }
    }
    for (const [acc, data, size] of [[points,pos,3],[coords,uv,2]]) {
      acc.min = Array(size).fill(Infinity);
      acc.max = Array(size).fill(-Infinity);
      data.forEach((v, i) => {
        acc.min[i % size] = Math.min(acc.min[i % size], v);
        acc.max[i % size] = Math.max(acc.max[i % size], v);
      });
    }
  }

  const png = atlas.toBuffer('image/png');
  const chunks = [];
  let length = 0;
  for (const v of views) {
    const bytes = v === image ? png : bin.subarray(v.byteOffset, v.byteOffset + v.byteLength);
    const pad = Buffer.alloc((-bytes.length) & 3);
    v.byteOffset = length;
    v.byteLength = bytes.length;
    chunks.push(bytes, pad);
    length += bytes.length + pad.length;
  }
  model.buffers[0].byteLength = length;
  const json = Buffer.from(JSON.stringify(model));
  const header = Buffer.concat([json, Buffer.alloc((-json.length) & 3, 32)]);
  const prefix = Buffer.from(file.subarray(0, 20)), binary = Buffer.alloc(8);
  prefix.writeUInt32LE(28 + header.length + length, 8);
  prefix.writeUInt32LE(header.length, 12);
  binary.writeUInt32LE(length, 0);
  binary.write('BIN', 4);
  fs.writeFileSync('public/approved-avatar/nora.glb', Buffer.concat([prefix, header, binary, ...chunks]));
}
fit().catch(e => { console.error(e); process.exitCode = 1; });
