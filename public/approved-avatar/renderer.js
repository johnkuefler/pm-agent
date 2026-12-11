// Small WebGL renderer for Nora's packaged glTF 2.0 mesh. All attributes, textures and
// expression targets live inside the GLB, which can also be opened in a standard 3D editor.
const MODEL = new URL('./nora.glb?v=holiday1', import.meta.url);
const vertex = `
attribute vec3 position;
attribute vec3 normal;
attribute vec2 texcoord;
attribute vec3 jawDelta, blinkDelta;
uniform float jawWeight, blinkWeight, yaw, pitch, roll, aspect, breath;
uniform vec3 pivot;
varying vec3 n;
varying vec2 uv;
void main() {
  vec3 p = position + jawDelta * jawWeight + blinkDelta * blinkWeight;
  mat3 ry = mat3(cos(yaw),0.,-sin(yaw), 0.,1.,0., sin(yaw),0.,cos(yaw));
  mat3 rx = mat3(1.,0.,0., 0.,cos(pitch),sin(pitch), 0.,-sin(pitch),cos(pitch));
  mat3 rz = mat3(cos(roll),sin(roll),0., -sin(roll),cos(roll),0., 0.,0.,1.);
  mat3 rotation = rz * rx * ry;
  p = rotation * (p - pivot) + pivot;
  p.y += breath;
  n = rotation * normal;
  uv = texcoord;
  float scale = 2.27 / max(1., .84/aspect);
  float perspective = 1. - p.z * .29;
  gl_Position = vec4((p.x+.005)*scale/aspect, (p.y-.431)*scale, -p.z, perspective);
}`;
const fragment = `
precision mediump float;
varying vec3 n;
varying vec2 uv;
uniform sampler2D pigment;
uniform vec3 base;
uniform bool painted;
void main() {
  vec3 nn = normalize(n);
  vec3 color = painted ? pow(texture2D(pigment, uv).rgb,vec3(2.2)) : base;
  float lit = max(dot(nn, normalize(vec3(-.46,.78,.85))),0.);
  float rim = pow(1. - clamp(nn.z,0.,1.), 2.);
  float sheen = pow(max(dot(nn, normalize(vec3(-.39,.52,1.))),0.), 24.);
  float dark = 1. - smoothstep(.02, .4, color.r+color.g);
  vec3 shaded = color * (.57 + .58*lit) + rim * vec3(.013,.016,.042)
    + sheen * mix(vec3(.023,.020,.019),vec3(.007,.011,.022),dark);
  gl_FragColor = vec4(pow(max(shaded,vec3(0.)),vec3(1./2.2)),1.);
}`;

export function unpack(bytes) {
  const view = new DataView(bytes);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Error('Invalid Nora GLB');
  const length = view.getUint32(12, true);
  const model = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, length)));
  const start = 28 + length;
  const raw = index => {
    const v = model.bufferViews[index];
    return new Uint8Array(bytes, start + (v.byteOffset || 0), v.byteLength);
  };
  return { model, raw };
}

export function expressionPosition(mesh, primitive, name) {
  const index = mesh.extras?.targetNames?.indexOf(name);
  return primitive.targets?.[index]?.POSITION;
}

function link(gl, resources) {
  const program = gl.createProgram();
  resources.push(() => gl.deleteProgram(program));
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    resources.push(() => gl.deleteShader(shader));
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Avatar shader unavailable');
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Avatar shader program unavailable');
  return program;
}

// Hosted meeting cameras may have no GPU. These six poses come from this exact model.
async function createPoseRenderer(layer, signal) {
  const image = new Image();
  image.src = new URL('./poses.webp?v=holiday1', import.meta.url).href;
  await image.decode();
  signal?.throwIfAborted();
  const face = document.createElement('div');
  face.className = 'nora-poses';
  layer.append(face);
  let speaking = false;
  function setLevel(value) {
    const pose = speaking ? Math.round(Math.min(1, Math.max(0, value * 1.55)) * 5) : 0;
    face.style.backgroundPositionX = (pose * 20) + '%';
  }
  return {
    kind: 'poses',
    setLevel,
    setState(state) {
      speaking = state === 'speaking';
      face.dataset.state = state;
      if (!speaking) setLevel(0);
    },
    dispose() { face.remove(); },
  };
}

async function createSoftwareRenderer(layer, signal, onFailure) {
  const canvas = document.createElement('canvas');
  canvas.className = 'nora-model';
  const surface = canvas.transferControlToOffscreen();
  const worker = new Worker(new URL('./software-renderer.js?v=holiday1', import.meta.url), { type: 'module' });
  let settled = false, disposed = false, timer, rejectInit;
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    worker.terminate();
    canvas.remove();
    signal?.removeEventListener('abort', dispose);
    if (!settled) rejectInit?.(new Error('Software renderer stopped'));
  }
  try {
    await new Promise((resolve, reject) => {
      rejectInit = reject;
      function failed() {
        if (disposed) return;
        dispose();
        if (settled) onFailure?.();
      }
      worker.onerror = failed;
      worker.onmessage = ({ data }) => {
        if (data !== 'ready') { failed(); return; }
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      signal?.addEventListener('abort', dispose, { once: true });
      signal?.throwIfAborted();
      timer = setTimeout(failed, 2900);
      worker.postMessage({ canvas: surface, still: matchMedia('(prefers-reduced-motion: reduce)').matches }, [surface]);
    });
    signal?.throwIfAborted();
    layer.append(canvas);
    return { kind: 'software-3d', dispose,
      setState(state) { worker.postMessage({ state }); },
      setLevel(level) { worker.postMessage({ level }); } };
  } catch (error) { dispose(); throw error; }
}

export async function createRenderer(layer, { signal, onFailure } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'nora-model';
  layer.className = 'nora-studio';
  layer.append(canvas);
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false });
  if (!gl) {
    canvas.remove();
    try { return await createSoftwareRenderer(layer, signal, onFailure); }
    catch {
      signal?.throwIfAborted();
      return createPoseRenderer(layer, signal);
    }
  }
  const resources = [];
  let frame = 0, disposed = false, level = 0, state = 'listening';
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    canvas.removeEventListener('webglcontextlost', lost);
    for (const release of resources.reverse()) release();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    canvas.remove();
  }
  function lost(event) {
    event.preventDefault();
    dispose();
    onFailure?.();
  }
  canvas.addEventListener('webglcontextlost', lost);
  try {
    const response = await fetch(MODEL, { signal, credentials: 'same-origin' });
    if (!response.ok) throw new Error('Nora model unavailable');
    const { model, raw } = unpack(await response.arrayBuffer());
    const pigment = model.images[0];
    const bitmap = await createImageBitmap(new Blob([raw(pigment.bufferView)], { type: pigment.mimeType }));
    try {
      signal?.throwIfAborted();
      if (disposed) throw new Error('Renderer disposed');
      const texture = gl.createTexture();
      resources.push(() => gl.deleteTexture(texture));
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, bitmap);
    } finally { bitmap.close(); }

    const program = link(gl, resources);
    gl.useProgram(program);
    const attrs = Object.fromEntries(['position','normal','texcoord','jawDelta','blinkDelta'].map(name => [name, gl.getAttribLocation(program,name)]));
    const u = Object.fromEntries(['jawWeight','blinkWeight','yaw','pitch','roll','aspect','breath','pivot','base','painted'].map(name => [name, gl.getUniformLocation(program,name)]));
    const buffers = new Map();
    function buffer(index, target = gl.ARRAY_BUFFER) {
      if (index == null) return null;
      if (!buffers.has(index)) {
        const b = gl.createBuffer();
        resources.push(() => gl.deleteBuffer(b));
        gl.bindBuffer(target, b);
        gl.bufferData(target, raw(model.accessors[index].bufferView), gl.STATIC_DRAW);
        buffers.set(index,b);
      }
      return buffers.get(index);
    }
    const parts = [];
    const head = model.nodes.find(node => node.name === 'Head');
    for (const [id,node] of model.nodes.entries()) {
      if (node.mesh == null) continue;
      const mesh = model.meshes[node.mesh];
      for (const part of mesh.primitives) {
        const paint = model.materials[part.material].pbrMetallicRoughness;
        parts.push({ head: head.children.includes(id),
          position: buffer(part.attributes.POSITION), normal: buffer(part.attributes.NORMAL),
          texcoord: buffer(part.attributes.TEXCOORD_0), jawDelta: buffer(expressionPosition(mesh, part, 'jawOpen')),
          blinkDelta: buffer(expressionPosition(mesh, part, 'blink')),
          indices: buffer(part.indices,gl.ELEMENT_ARRAY_BUFFER), count: model.accessors[part.indices].count,
          painted: Boolean(paint.baseColorTexture), color: paint.baseColorFactor.slice(0,3) });
      }
    }
    function attribute(name, b, size) {
      const loc = attrs[name];
      if (b) {
        gl.bindBuffer(gl.ARRAY_BUFFER,b);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc,size,gl.FLOAT,false,0,0);
      } else {
        gl.disableVertexAttribArray(loc);
        gl.vertexAttrib3f(loc,0,0,0);
      }
    }
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0,0,0,0);
    const start = performance.now();
    let last = -100;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    function draw(time, force = false) {
      if (disposed || (!force && time-last < 32)) return;
      last = time;
      const ratio = Math.min(devicePixelRatio || 1, 1.5, 1024/Math.max(canvas.clientWidth,canvas.clientHeight,1));
      const w = Math.max(1, Math.round(canvas.clientWidth*ratio)), h = Math.max(1, Math.round(canvas.clientHeight*ratio));
      if (canvas.width !== w || canvas.height !== h) { canvas.width=w; canvas.height=h; }
      gl.viewport(0,0,w,h);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(u.aspect,w/h);
      const t = (time-start)/1000;
      const idle = reduced.matches || state === 'disconnected' ? 0 : 1;
      const blink = idle * Math.max(0,1-Math.abs((t+2.5)%4.9-.13)/.13);
      const jaw = state === 'speaking' ? Math.min(1,level*1.55) : 0;
      gl.uniform1f(u.jawWeight, jaw);
      gl.uniform1f(u.blinkWeight, blink);
      for (const p of parts) {
        const moving = p.head ? idle : 0;
        gl.uniform3f(u.pivot,0,.355,-.025);
        gl.uniform1f(u.yaw, moving*(.045*Math.sin(t*.75) + (state === 'thinking' ? -.085 : 0)));
        gl.uniform1f(u.pitch, moving*(.016*Math.cos(t*.8) + (state === 'listening' ? -.012 : 0)));
        gl.uniform1f(u.roll, moving*.012*Math.sin(t*.6));
        gl.uniform1f(u.breath, idle*.0018*Math.sin(t*1.45));
        gl.uniform3fv(u.base,p.color);
        gl.uniform1i(u.painted,p.painted);
        attribute('position',p.position,3); attribute('normal',p.normal,3);
        attribute('texcoord',p.texcoord,2);
        attribute('jawDelta',p.jawDelta,3); attribute('blinkDelta',p.blinkDelta,3);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,p.indices);
        gl.drawElements(gl.TRIANGLES,p.count,gl.UNSIGNED_SHORT,0);
      }
    }
    function animate(time) {
      if (disposed) return;
      try { draw(time); frame = requestAnimationFrame(animate); }
      catch { dispose(); onFailure?.(); }
    }
    draw(performance.now(),true);
    frame = requestAnimationFrame(animate);
    return {
      kind: 'webgl-3d',
      setState(next) { state=next; if (next !== 'speaking') level=0; draw(performance.now(),true); },
      setLevel(value) {
        const previous=level;
        level=Math.min(1,Math.max(0,Number(value)||0));
        if (previous && !level) draw(performance.now(),true);
      },
      dispose,
    };
  } catch (error) { dispose(); throw error; }
}
