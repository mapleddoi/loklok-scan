/* Takes the burst and spreads the pictures over the recognition threads. */
"use strict";
const LokScanner = (() => {
  const SHOTS = 5, GAP_MS = 45;
  const SLOW_MS = 250;                // a phone that needs longer than this per picture gets the lighter way
  const TURNS = [[1.22], [1]];        // ... one size per picture in turn instead of both in every picture,
  const SLOW_SHOTS = 4;               // ... and one picture per thread
  // The pictures of a burst are nearly the same, so the network would make the same mistake in all of them.
  // Shown mirrored now and then, its mistakes differ and the vote can settle some of them. Longer looks do not help
  const HOW = [{}, { mirror: true }, { mirror: true }, {}, { mirror: true }];
  let workers = [], idle = [], queue = [], waiting = new Map(), nextId = 1, ready = null, pace = 0, like = 0;

  /** onHint: called once with what the search found, before the result is there. */
  function run(job, transfer, onHint) {
    return new Promise((resolve, reject) => { queue.push({ job, transfer, resolve, reject, onHint }); pump(); });
  }
  function pump() {
    while (idle.length && queue.length) {
      const w = idle.shift(), { job, transfer, resolve, reject, onHint } = queue.shift(), id = nextId++;
      waiting.set(id, { resolve, reject, w, onHint });
      w.postMessage({ ...job, id }, transfer || []);
    }
  }
  function onMessage({ data }) {
    const t = waiting.get(data.id);
    if ("hint" in data) { if (t.onHint) t.onHint(data.hint); return; }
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
      const n = (navigator.hardwareConcurrency || 4) >= 8 ? 4 : 2;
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

  /** Waits for the next camera picture, but never longer than a tenth of a second. */
  const nextFrame = (video) => new Promise((ok) => {
    setTimeout(ok, 100);
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(ok);
  });

  /** One tap: up to 5 pictures, recognised while the next ones are being taken.
   *  Only the first one is searched for the size of the ends, the others start from there.
   *  Stops early when the first ones already agree.
   *  -> {ok, reason, sticks, picture, disc, shots, used, ms} */
  async function scan(video, view, onShot) {
    const t0 = performance.now(), results = [], pictures = [], jobs = [], slow = pace > SLOW_MS;
    let done = false, failed = null, finish, found;
    const hint = new Promise((r) => { found = r; });
    const early = new Promise((r) => { finish = r; });
    const shots = slow ? SLOW_SHOTS : SHOTS;
    for (let i = 0; i < shots && !done; i++) {
      const next = performance.now() + GAP_MS;
      const bitmap = await createImageBitmap(video);
      if (onShot) onShot(i + 1);
      const options = { how: HOW[i], ...(slow && { looks: TURNS[i % 2] }), ...(like && { like }) };
      const job = i ? hint.then((h) => {
        if (done) { bitmap.close(); throw new Error("skipped"); }
        return run({ type: "scan", view, bitmap, options: { ...options, hint: h } }, [bitmap]);
      }) : run({ type: "scan", view, bitmap, options }, [bitmap], found);
      if (!i) job.then(() => found(null), () => found(null));                // never leave the others waiting
      jobs.push(job.then(({ result, bitmap: back }) => {
        results[i] = result; pictures[i] = back;
        const got = results.filter(Boolean);
        if (!done && got.length >= 3 && LokBurst.enough(got)) { done = true; finish(); }
      }, (e) => { failed = e; }));
      if (i < shots - 1) do await nextFrame(video); while (performance.now() < next && !done);
    }
    await Promise.race([early, Promise.all(jobs)]);
    done = true;
    const have = results.map((r, i) => (r ? i : -1)).filter((i) => i >= 0);
    if (!have.length) throw failed || new Error("no picture");
    // pictures still waiting for a thread are not needed any more
    queue = queue.filter((q) => { if (q.job.type === "scan") { q.job.bitmap.close(); q.reject(new Error("skipped")); return false; } return true; });
    const r = LokBurst.combine(have.map((i) => results[i])), best = have[r.best];
    const later = have.filter((i) => i).map((i) => results[i].ms);
    if (later.length) pace = (slow ? 2 : 1) * Math.min(...later);           // both sizes would take about twice as long
    if (r.ok && results[best].disc.free) like = results[best].disc.d / 60;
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
    const cols = ["#2f7fc8", "#c8302a", "#26282c", "#e2b98a"];
    for (let i = 0; i < 16; i++) dot(W / 2 + 62 * ((i % 4) - 1.5), H / 2 + 62 * ((i >> 2) - 1.5), 27, cols[(i * 7) % 4]);
    for (let i = 0; i < 6000; i++) { c.fillStyle = i % 2 ? "rgba(255,255,255,.12)" : "rgba(0,0,0,.12)"; c.fillRect((i * 7919) % W, (i * 104729) % H, 3, 3); }
    const hint = Array.from({ length: 16 }, (_, i) => ({ x: W / 2 + 62 * ((i % 4) - 1.5), y: H / 2 + 62 * ((i >> 2) - 1.5), r: 27 }));
    for (let k = 0; k < 3; k++) {
      await Promise.all(workers.map(async () => {
        const bitmap = await createImageBitmap(cv), { result, bitmap: back } = await run({ type: "scan", view: "hand", bitmap, options: k ? { hint } : {} }, [bitmap]);
        back.close();
        if (k === 2) pace = Math.max(pace, result.ms);
      }));
    }
  }

  return { start, scan, warmUp, threads: () => workers.length, pace: () => Math.round(pace) };
})();
