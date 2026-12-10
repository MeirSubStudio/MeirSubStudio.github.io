const asset = (name) => new URL(`./vendor/jassub/${name}`, import.meta.url).href;

export function createAssPreview(video, onState) {
  let instance, ready = false, loading = false, failed = false, requested = false;
  let content, applied, activeFonts, timer;
  const result = () => ready && !failed;
  function paint() {
    if (!instance) return;
    const wrapper = video.nextElementSibling;
    if (wrapper?.classList.contains("JASSUB")) wrapper.classList.toggle("ass-hidden", !requested || !result());
  }
  function bumpTime() {
    if (instance && result() && requested && video.videoWidth && video.videoHeight) {
      instance.setCurrentTime(video.paused || video.seeking, video.currentTime || 0, video.playbackRate || 1);
    }
  }
  function sync() {
    if (!result() || !requested) return;
    if (applied !== content) {
      instance.setTrack(content);
      applied = content;
    }
    bumpTime();
  }
  function destroy() {
    clearTimeout(timer);
    instance?.destroy();
    instance = null;
    applied = undefined;
    ready = false;
  }
  function fail() {
    if (failed) return;
    failed = true;
    destroy();
    onState(false, true);
  }
  async function start() {
    loading = true;
    try {
      const { default: Renderer } = await import("./vendor/jassub/jassub.es.js");
      if (!requested || failed) return;
      const renderer = instance = new Renderer({
        video, subContent: content, workerUrl: asset("jassub-worker.js"), wasmUrl: asset("jassub-worker.wasm"),
        modernWasmUrl: asset("jassub-worker-modern.wasm"),
        availableFonts: { "liberation sans": asset("default.woff2"), arial: asset("default.woff2") },
        fonts: activeFonts || [], useLocalFonts: false, onDemandRender: false, offscreenRender: false,
        libassMemoryLimit: 48, libassGlyphLimit: 24
      });
      paint();
      applied = content;
      timer = setTimeout(() => { if (instance === renderer && !ready) fail(); }, 12000);
      renderer.addEventListener("error", () => { if (instance === renderer) fail(); });
      renderer.addEventListener("ready", () => {
        if (instance !== renderer) return;
        clearTimeout(timer);
        ready = true;
        if (video.videoWidth) renderer.resize();
        sync(); paint(); onState(result(), false);
      }, { once: true });
    } catch { fail(); }
    finally { loading = false; }
  }
  for (const e of ["loadedmetadata", "seeked", "pause", "playing", "ratechange"]) video.addEventListener(e, bumpTime);
  return {
    update(next, fonts, visible, newDocument = false) {
      if (fonts !== activeFonts || newDocument) {
        destroy();
        activeFonts = fonts;
        failed = false;
      }
      requested = Boolean(next && visible);
      content = next;
      if (requested && !instance && !loading && !failed) void start();
      sync(); paint();
      return requested && result();
    }
  };
}
