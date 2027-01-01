/* Recognition thread. Several run side by side, one picture each. */
"use strict";
importScripts("circles.js", "recogniser.js", "ends_model.js", "ends_net.js", "recogniser_hand.js");

/* One entry per way of looking at the skewers.
 * hand: a bundle held in the hand, ends towards the phone. This is what the app uses.
 * top:  skewers in the tube with the green disc, seen from above. Ready, not used yet.
 * To add the USB camera that looks up from the base: write recogniser_bottom.js
 * with the same detect(cv, bgr) -> {disc, sticks, near, sharp}, load it above and
 * list it here as "bottom". camera.js already labels USB cameras with that view.
 * Not written yet: there is no real picture from that camera to build it on. */
const VIEWS = { hand: LokHand, top: LokRecogniser };

let cvReady = null;
const canvas = new OffscreenCanvas(16, 16);
/* The colour limits in the recogniser were set on photos stored in Display P3
 * colours, read without conversion. Camera video is sRGB. Reading it back as P3
 * gives the numbers the limits were made for (the disc's red is 42 in P3, 0 in sRGB). */
const ctx = canvas.getContext("2d", { willReadFrequently: true, colorSpace: "display-p3" });

function start(wasm) {
  cvReady = new Promise((resolve, reject) => {
    self.Module = {
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(wasm, imports).then(done, reject);
        return {};
      },
      // wrapped: the module has a then() of its own, which would trap the Promise
      onRuntimeInitialized() { resolve({ cv: self.Module }); },
    };
    importScripts("vendor/opencv.js");
  });
  return cvReady;
}

function toBgr(cv, bitmap) {
  const { width: w, height: h } = bitmap;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.drawImage(bitmap, 0, 0);
  const rgba = cv.matFromImageData(ctx.getImageData(0, 0, w, h, { colorSpace: "display-p3" })), bgr = new cv.Mat();
  cv.cvtColor(rgba, bgr, cv.COLOR_RGBA2BGR);
  rgba.delete();
  return bgr;
}

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === "start") { await start(m.wasm); return self.postMessage({ id: m.id }); }
    const { cv } = await cvReady, t = performance.now(), bgr = toBgr(cv, m.bitmap);
    let result;
    try { result = VIEWS[m.view].detect(cv, bgr, { ...m.options, onHint: (hint) => self.postMessage({ id: m.id, hint }) }); } finally { bgr.delete(); }
    result.ms = performance.now() - t;
    self.postMessage({ id: m.id, result, bitmap: m.bitmap }, [m.bitmap]);   // the page shows this picture
  } catch (e) {
    self.postMessage({ id: m.id, error: String((e && e.message) || e) });
  }
};
