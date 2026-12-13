'use strict';

// Renderers receive measured output amplitude and presentation state only. They never receive a
// meeting token, a transcript, an access context or an audio destination.
// In the remote Zoom recording the mouth led the sound by about four
// 30 fps frames. Read slightly older PCM from the analyser on each frame.
// This leaves the audio graph and the time to first speech unchanged.
const MOUTH_OFFSET_MS = 125;
const MOUTH_SAMPLE_COUNT = 2048;

function createMeetingPortrait(tile, report, rendererChanged = () => {}) {
  let renderer, setup, state = 'connecting', generation = 0, frame = 0;
  let configured;
  function dispose() {
    cancelAnimationFrame(frame);
    frame = 0;
    try { renderer?.setLevel(0); renderer?.dispose?.(); } catch {}
    renderer = null;
  }
  function showStatic() {
    configured = undefined;
    dispose();
    tile.replaceChildren();
    report('Static portrait');
    rendererChanged('static');
  }
  async function configure({ portrait, animation }) {
    const requested = portrait ? (animation ? 'animated' : 'static') : 'none';
    if (requested === configured) return;
    configured = requested;
    const version = ++generation;
    setup?.abort();
    dispose();
    if (!portrait) {
      delete tile.dataset.portrait;
      tile.style.backgroundImage = '';
      tile.textContent = 'N';
      report('');
      return;
    }
    tile.dataset.portrait = 'true';
    report('');
    tile.style.backgroundImage = 'url("/assets/approved-avatar/portrait.webp?v=holiday2")';
    tile.style.backgroundSize = 'cover';
    tile.textContent = '';
    if (!animation) return;
    let timer;
    const controller = setup = new AbortController();
    function fallback() {
      if (generation !== version) return;
      generation++;
      controller.abort();
      showStatic();
    }
    const layer = document.createElement('div');
    layer.style.visibility = 'hidden';
    tile.replaceChildren(layer);
    try {
      const loaded = await Promise.race([
        import('/assets/approved-avatar/renderer.js?v=holiday2').then(async m => {
          controller.signal.throwIfAborted();
          const instance = await m.createRenderer(layer, { signal: controller.signal, onFailure: fallback });
          if (version !== generation) { instance.dispose?.(); throw new Error('Replaced'); }
          return instance;
        }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Renderer timed out')), 4500); }),
      ]);
      if (typeof loaded.setLevel !== 'function' || typeof loaded.setState !== 'function') throw new Error('Unsupported renderer');
      renderer = loaded;
      renderer.setState(state);
      layer.style.visibility = 'visible';
      rendererChanged(renderer.kind);
    } catch {
      fallback();
    } finally { clearTimeout(timer); }
  }
  function setState(value) {
    state = value;
    try { renderer?.setState(state); } catch { showStatic(); }
  }
  function measure(analyser) {
    cancelAnimationFrame(frame);
    const windowSize = MOUTH_SAMPLE_COUNT;
    const offset = Math.round(analyser.context.sampleRate * MOUTH_OFFSET_MS / 1000);
    analyser.fftSize = 2 ** Math.ceil(Math.log2(windowSize + offset));
    const samples = new Float32Array(analyser.fftSize);
    const end = samples.length - offset;
    function tick() {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = end - windowSize; i < end; i++) sum += samples[i] * samples[i];
      try { renderer?.setLevel(Math.min(1, Math.sqrt(sum / windowSize) * 6)); }
      catch { showStatic(); return; }
      frame = requestAnimationFrame(tick);
    }
    tick();
  }
  function silence() {
    cancelAnimationFrame(frame);
    frame = 0;
    try { renderer?.setLevel(0); } catch { showStatic(); }
  }
  return { configure, setState, measure, silence };
}
