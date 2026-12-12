const asset = (name) => new URL(`./vendor/jassub/${name}`, import.meta.url).href;

export function createAssPreview(video, onState) {
  let instance, ready = false, loading = false, failed = false, requested = false;
  let content, applied, activeFonts, timer, frame, revision = 0;
  let cueIds = [], appliedIds = [];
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
    if (applied !== content || appliedIds.length !== cueIds.length || appliedIds.some((id, i) => id !== cueIds[i])) {
      instance.setTrack(content, ++revision);
      applied = content;
      appliedIds = cueIds;
    }
    bumpTime();
  }
  function destroy() {
    clearTimeout(timer);
    instance?.destroy();
    instance = null;
    applied = undefined;
    appliedIds = [];
    frame = null;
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
      revision = 0;
      const renderer = instance = new Renderer({
        video, subContent: content, workerUrl: asset("jassub-worker.js"), wasmUrl: asset("jassub-worker.wasm"),
        availableFonts: { "liberation sans": asset("default.woff2"), arial: asset("default.woff2") },
        fonts: activeFonts || [], useLocalFonts: false, onDemandRender: false, offscreenRender: false, asyncRender: false,
        libassMemoryLimit: 48, libassGlyphLimit: 24
      });
      // Save exactly the bitmap list that was painted, in draw order, with its cue mapping.
      renderer.onSubtitleFrame = ({ images, width, height, revision: renderedRevision }) => {
        if (renderedRevision !== revision) { frame = null; return; }
        frame = { images: images.map((image) => ({ ...image, rgba: new Uint8Array(image.image) })), width, height, ids: appliedIds };
      };
      paint();
      applied = content;
      appliedIds = cueIds;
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
    cueAt(clientX, clientY) {
      if (!requested || !result() || !frame?.width || !frame.height) return null;
      const canvas = video.nextElementSibling?.querySelector("canvas");
      const r = canvas?.getBoundingClientRect();
      if (!r?.width || !r.height || frame.width !== canvas.width || frame.height !== canvas.height) return null;
      const x = Math.floor((clientX - r.left) * frame.width / r.width);
      const y = Math.floor((clientY - r.top) * frame.height / r.height);
      if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return null;
      // Match the topmost visibly painted item at this exact pixel, even for moving,
      // clipped, or collision-shifted ASS text. Don't assign vector-only art to a cue.
      for (let i = frame.images.length - 1; i >= 0; --i) {
        const image = frame.images[i], dx = x - image.x, dy = y - image.y;
        if (dx >= 0 && dy >= 0 && dx < image.w && dy < image.h && image.rgba[(dy * image.w + dx) * 4 + 3] > 16) {
          return frame.ids[image.cue - 1] || null;
        }
      }
      return null;
    },
    update(next, fonts, visible, newDocument = false, nextIds = []) {
      if (fonts !== activeFonts || newDocument) {
        destroy();
        activeFonts = fonts;
        failed = false;
      }
      requested = Boolean(next && visible);
      content = next;
      cueIds = nextIds;
      if (requested && !instance && !loading && !failed) void start();
      sync(); paint();
      return requested && result();
    }
  };
}
