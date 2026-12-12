// Rasterize the packaged Nora mesh on a worker so camera rendering cannot stall meeting audio.
import { unpack, expressionPosition } from './renderer.js?v=holiday2';

const width = 720, height = 720;
let frame, depth, paint, texture, ctx, parts, still, state = 'listening', level = 0;
const started = performance.now();

function attribute(model, raw, index) {
  if (index == null) return null;
  const acc = model.accessors[index], view = raw(acc.bufferView);
  const Type = acc.componentType === 5123 ? Uint16Array : Float32Array;
  const count = { SCALAR: 1, VEC2: 2, VEC3: 3 }[acc.type] * acc.count;
  return new Type(view.buffer, view.byteOffset + (acc.byteOffset || 0), count);
}

async function prepare(canvas) {
  const response = await fetch(new URL('./nora.glb?v=holiday2', import.meta.url));
  if (!response.ok) throw new Error('Avatar mesh unavailable');
  const { model, raw } = unpack(await response.arrayBuffer());
  const image = model.images[0];
  const bitmap = await createImageBitmap(new Blob([raw(image.bufferView)], { type: image.mimeType }));
  const pixels = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
  pixels.drawImage(bitmap, 0, 0);
  texture = pixels.getImageData(0, 0, bitmap.width, bitmap.height);
  bitmap.close();
  const head = model.nodes.find(n => n.name === 'Head');
  parts = [];
  for (const [id, node] of model.nodes.entries()) {
    if (node.mesh == null) continue;
    const mesh = model.meshes[node.mesh];
    for (const prim of mesh.primitives) {
      const get = index => attribute(model, raw, index);
      const pos = get(prim.attributes.POSITION), material = model.materials[prim.material].pbrMetallicRoughness;
      parts.push({ pos, index: get(prim.indices), normal: get(prim.attributes.NORMAL), restUV: get(prim.attributes.TEXCOORD_0), uv: new Float32Array(pos.length / 3 * 2),
        jawDelta: get(expressionPosition(mesh, prim, 'jawOpen')), blinkDelta: get(expressionPosition(mesh, prim, 'blink')),
        head: head.children.includes(id),
        base: material.baseColorFactor.slice(0,3).map(v => 255 * Math.pow(v, 1/2.2)), textured: !!material.baseColorTexture,
        projected: new Float32Array(pos.length / 3 * 4) });
    }
  }
  canvas.width = width; canvas.height = height;
  ctx = canvas.getContext('2d', { alpha: true });
  frame = ctx.createImageData(width, height); paint = frame.data;
  depth = new Float32Array(width * height);
}

function project(part, seconds) {
  const move = !still && state !== 'disconnected' && part.head;
  const yaw = (move ? .023*Math.sin(seconds*.75) - (state==='thinking' ? .018 : 0) : 0);
  const pitch = move ? .016*Math.cos(seconds*.8) - (state==='listening' ? .012 : 0) : 0;
  const roll = move ? .012*Math.sin(seconds*.6) : 0;
  const cy=Math.cos(yaw), sy=Math.sin(yaw), cx=Math.cos(pitch), sx=Math.sin(pitch), cz=Math.cos(roll), sz=Math.sin(roll);
  const blink = move ? Math.max(0, 1 - Math.abs((seconds+2.5)%4.9-.13)/.13) : 0;
  const jaw = state==='speaking' ? Math.min(1,level*1.55) : 0;
  const breath = still ? 0 : .0018*Math.sin(seconds*1.45);
  const { pos, normal, jawDelta, blinkDelta, projected, restUV, uv } = part;
  // Match the WebGL eyelid correction before interpolating across triangles.
  for (let i=0, k=0; i<pos.length; i+=3, k+=2) {
    uv[k] = restUV[k];
    uv[k+1] = restUV[k+1] + (blinkDelta ? Math.max(-.0064, blinkDelta[i+1]*.55)*blink : 0);
  }
  for (let i=0, out=0; i<pos.length; i+=3, out+=4) {
    const x = pos[i] + (jawDelta ? jawDelta[i]*jaw : 0) + (blinkDelta ? blinkDelta[i]*blink*1.1 : 0);
    const y = pos[i+1] + (jawDelta ? jawDelta[i+1]*jaw : 0) + (blinkDelta ? blinkDelta[i+1]*blink*1.1 : 0) - .355;
    const z = pos[i+2] + (jawDelta ? jawDelta[i+2]*jaw : 0) + (blinkDelta ? blinkDelta[i+2]*blink*1.1 : 0) + .025;
    const rx=cy*x+sy*z, rz=-sy*x+cy*z, ry=cx*y-sx*rz, pz=sx*y+cx*rz-.025;
    const perspective=1/(1-pz*.29);
    projected[out] = (.5+(cz*rx-sz*ry+.005)*1.135*perspective)*width;
    projected[out+1] = (.5-(sz*rx+cz*ry+.355+breath-.431)*1.135*perspective)*height;
    projected[out+2] = pz*perspective;
    const nx=normal[i], ny=normal[i+1], nz=normal[i+2];
    const light=Math.max(0, -.36*(cy*nx+sy*nz)+.62*ny+.68*(-sy*nx+cy*nz));
    projected[out+3] = Math.pow(.98+.02*light,1/2.2);
  }
}

// Bilinear sampling keeps the knit and hair stable during subpixel motion.
function sample(tex, offset, stride, u, v) {
  const a = tex[offset] + u * (tex[offset+4] - tex[offset]);
  offset += stride;
  const b = tex[offset] + u * (tex[offset+4] - tex[offset]);
  return a + v * (b - a);
}

function rasterize(part) {
  const { index, projected:p, uv, base, textured } = part;
  const tex = texture.data, tw = texture.width, th = texture.height;
  for (let i=0; i<index.length; i+=3) {
    const ia=index[i], ib=index[i+1], ic=index[i+2], a=ia*4, b=ib*4, c=ic*4;
    const ax=p[a], ay=p[a+1], bx=p[b], by=p[b+1], cx=p[c], cy=p[c+1];
    const det=(by-cy)*(ax-cx)+(cx-bx)*(ay-cy);
    if (Math.abs(det)<.0001) continue;
    const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5)), x1=Math.min(width-1,Math.floor(Math.max(ax,bx,cx)-.5));
    const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)), y1=Math.min(height-1,Math.floor(Math.max(ay,by,cy)-.5));
    const stepA=(by-cy)/det, stepB=(cy-ay)/det;
    for (let y=y0; y<=y1; y++) {
      let wa=stepA*(x0+.5-cx)+(cx-bx)*(y+.5-cy)/det, wb=stepB*(x0+.5-cx)+(ax-cx)*(y+.5-cy)/det;
      for (let x=x0; x<=x1; x++,wa+=stepA,wb+=stepB) {
        const wc=1-wa-wb;
        if (wa<0 || wb<0 || wc<0) continue;
        const pixel=y*width+x, z=wa*p[a+2]+wb*p[b+2]+wc*p[c+2];
        if (z<=depth[pixel]) continue;
        depth[pixel]=z;
        const light=wa*p[a+3]+wb*p[b+3]+wc*p[c+3];
        let r=base[0], g=base[1], blue=base[2];
        if (textured) {
          const u=wa*uv[ia*2]+wb*uv[ib*2]+wc*uv[ic*2], v=wa*uv[ia*2+1]+wb*uv[ib*2+1]+wc*uv[ic*2+1];
          const tx=Math.max(0,Math.min(tw-1.001,u*tw-.5)), ty=Math.max(0,Math.min(th-1.001,v*th-.5));
          const left=Math.floor(tx), top=Math.floor(ty), offset=(top*tw+left)*4;
          r=sample(tex,offset,tw*4,tx-left,ty-top);
          g=sample(tex,offset+1,tw*4,tx-left,ty-top);
          blue=sample(tex,offset+2,tw*4,tx-left,ty-top);
        }
        const dst=pixel*4;
        paint[dst]=r*light; paint[dst+1]=g*light; paint[dst+2]=blue*light; paint[dst+3]=255;
      }
    }
  }
}

function draw() {
  depth.fill(-Infinity); paint.fill(0);
  const t=(performance.now()-started)/1000;
  for (const part of parts) { project(part,t); rasterize(part); }
  ctx.putImageData(frame,0,0);
}
self.onmessage = async ({data}) => {
  if (data.canvas) {
    try {
      still=data.still;
      await prepare(data.canvas);
      draw();
      self.postMessage('ready');
      setInterval(draw,1000/15);
    } catch { self.postMessage('failed'); }
  } else {
    if (data.state) state=data.state;
    if (typeof data.level==='number') level=data.level;
    if (state!=='speaking') level=0;
  }
};
