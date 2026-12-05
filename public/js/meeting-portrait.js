'use strict';

// Renderers receive measured output amplitude and presentation state only. They never receive a
// meeting token, a transcript, an access context or an audio destination.
function createMeetingPortrait(tile, report) {
  let renderer, state = 'connecting', generation = 0, frame = 0;
  function dispose() {
    cancelAnimationFrame(frame);
    frame = 0;
    try { renderer?.setLevel(0); renderer?.dispose?.(); } catch {}
    renderer = null;
  }
  async function configure({ portrait, animation }) {
    if (!portrait) return;
    const version = ++generation;
    dispose();
    tile.style.backgroundImage = 'url("/assets/nora-profile.png")';
    tile.style.backgroundSize = 'cover';
    tile.textContent = '';
    if (!animation) return;
    let timer;
    const layer = document.createElement('div');
    tile.replaceChildren(layer);
    try {
      const loaded = await Promise.race([
        import('/assets/approved-avatar/renderer.js').then(async m => {
          const instance = await m.createRenderer(layer);
          if (version !== generation) { instance.dispose?.(); throw new Error('Replaced'); }
          return instance;
        }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Renderer timed out')), 4500); }),
      ]);
      if (typeof loaded.setLevel !== 'function' || typeof loaded.setState !== 'function') throw new Error('Unsupported renderer');
      renderer = loaded;
      renderer.setState(state);
    } catch {
      if (generation === version) { generation++; dispose(); tile.replaceChildren(); report('Static portrait'); }
    } finally { clearTimeout(timer); }
  }
  function setState(value) {
    state = value;
    try { renderer?.setState(state); } catch { dispose(); tile.replaceChildren(); report('Static portrait'); }
  }
  function measure(analyser) {
    cancelAnimationFrame(frame);
    const samples = new Float32Array(analyser.fftSize);
    function tick() {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) sum += s * s;
      try { renderer?.setLevel(Math.min(1, Math.sqrt(sum / samples.length) * 6)); }
      catch { dispose(); tile.replaceChildren(); report('Static portrait'); return; }
      frame = requestAnimationFrame(tick);
    }
    tick();
  }
  function silence() {
    cancelAnimationFrame(frame);
    frame = 0;
    try { renderer?.setLevel(0); } catch { dispose(); }
  }
  return { configure, setState, measure, silence };
}
