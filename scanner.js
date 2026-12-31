/* Takes the burst and spreads the pictures over the recognition threads. */
"use strict";
const LokScanner = (() => {
  const SHOTS = 5, GAP_MS = 45;
  let workers = [], idle = [], queue = [], waiting = new Map(), nextId = 1, ready = null;

  function run(job, transfer) {
    return new Promise((resolve, reject) => { queue.push({ job, transfer, resolve, reject }); pump(); });
  }
  function pump() {
    while (idle.length && queue.length) {
      const w = idle.shift(), { job, transfer, resolve, reject } = queue.shift(), id = nextId++;
      waiting.set(id, { resolve, reject, w });
      w.postMessage({ ...job, id }, transfer || []);
    }
  }
  function onMessage({ data }) {
    const t = waiting.get(data.id);
    waiting.delete(data.id);
    idle.push(t.w);
    if (data.error) t.reject(new Error(data.error)); else t.resolve(data);
    pump();
  }

  /** Loads OpenCV once and hands the compiled code to every thread. */
  function start() {
    if (ready) return ready;
    ready = (async () => {
      const wasm = await compile("vendor/opencv.wasm");
      const n = (navigator.hardwareConcurrency || 4) >= 8 ? 3 : 2;
      await Promise.all(Array.from({ length: n }, async () => {
        const w = new Worker("worker.js");
        w.onmessage = onMessage;
        await new Promise((resolve, reject) => {
          waiting.set(nextId, { resolve, reject, w });
          w.onerror = (e) => reject(new Error(e.message || "worker"));
          w.postMessage({ type: "start", wasm, id: nextId++ });
        });
        workers.push(w);
      }));
      return n;
    })();
    ready.catch(() => { ready = null; });
    return ready;
  }
  async function compile(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    try { return await WebAssembly.compileStreaming(r.clone()); } catch { return WebAssembly.compile(await r.arrayBuffer()); }
  }

  /** Quick look for the green disc in the live picture. null = busy. */
  async function aim(video, view) {
    if (!workers.length || idle.length < workers.length || !video.videoWidth) return null;
    const f = 700 / Math.max(video.videoWidth, video.videoHeight);
    const width = Math.round(video.videoWidth * f), height = Math.round(video.videoHeight * f);
    const bitmap = await createImageBitmap(video, { resizeWidth: width, resizeHeight: height });
    const { result } = await run({ type: "aim", view, bitmap }, [bitmap]);
    return { disc: result.disc, width, height };
  }

  /** Waits for the next camera picture, but never longer than a tenth of a second. */
  const nextFrame = (video) => new Promise((ok) => {
    setTimeout(ok, 100);
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(ok);
  });

  /** One tap: up to 5 pictures, recognised while the next ones are being taken.
   *  Stops early when the first ones already agree.
   *  -> {ok, reason, sticks, picture, disc, shots, used, ms} */
  async function scan(video, view, onShot) {
    const t0 = performance.now(), results = [], pictures = [], jobs = [];
    let done = false, failed = null, finish;
    const early = new Promise((r) => { finish = r; });
    for (let i = 0; i < SHOTS && !done; i++) {
      const next = performance.now() + GAP_MS;
      const bitmap = await createImageBitmap(video);
      if (onShot) onShot(i + 1);
      jobs.push(run({ type: "scan", view, bitmap }, [bitmap]).then(({ result, bitmap: back }) => {
        results[i] = result; pictures[i] = back;
        const got = results.filter(Boolean);
        if (!done && got.length >= 3 && LokBurst.enough(got)) { done = true; finish(); }
      }, (e) => { failed = e; }));
      if (i < SHOTS - 1) do await nextFrame(video); while (performance.now() < next && !done);
    }
    await Promise.race([early, Promise.all(jobs)]);
    done = true;
    const have = results.map((r, i) => (r ? i : -1)).filter((i) => i >= 0);
    if (!have.length) throw failed || new Error("no picture");
    // pictures still waiting for a thread are not needed any more
    queue = queue.filter((q) => { if (q.job.type === "scan") { q.job.bitmap.close(); q.reject(new Error("skipped")); return false; } return true; });
    const r = LokBurst.combine(have.map((i) => results[i])), best = have[r.best];
    const keep = pictures[best];
    Promise.allSettled(jobs).then(() => pictures.forEach((p) => p && p !== keep && p.close()));
    return { ...r, picture: keep, disc: results[best].disc, shots: have.length, ms: performance.now() - t0,
      each: Math.round(have.reduce((a, i) => a + results[i].ms, 0) / have.length) };
  }

  /** The first runs are slow until the browser has optimised the code, so do a
   *  few on a drawn picture before the first customer. */
  async function warmUp() {
    const W = 1080, H = 1920, cv = new OffscreenCanvas(W, H), c = cv.getContext("2d");
    const dot = (x, y, r, col) => { c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); };
    c.fillStyle = "#cfd6d3"; c.fillRect(0, 0, W, H);
    dot(W / 2, H / 2, 450, "#2a9f4a"); dot(W / 2, H / 2, 165, "#0c1a12");
    const cols = ["#2f7fc8", "#c8302a", "#26282c", "#e2b98a"];
    for (let i = 0; i < 16; i++) dot(W / 2 + 130 * Math.cos(i * 1.1) * (i / 16 + 0.3), H / 2 + 130 * Math.sin(i * 1.1) * (i / 16 + 0.3), 15, cols[i % 4]);
    for (let i = 0; i < 6000; i++) { c.fillStyle = i % 2 ? "rgba(255,255,255,.12)" : "rgba(0,0,0,.12)"; c.fillRect((i * 7919) % W, (i * 104729) % H, 3, 3); }
    for (let k = 0; k < 2; k++) {
      await Promise.all(workers.map(async () => {
        const bitmap = await createImageBitmap(cv);
        (await run({ type: "scan", view: "top", bitmap }, [bitmap])).bitmap.close();
      }));
    }
  }

  return { start, aim, scan, warmUp, threads: () => workers.length };
})();
