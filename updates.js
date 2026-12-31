/* New versions: fetched in the background by sw.js, switched to only when the
 * app is not in the middle of anything. */
"use strict";
const LokUpdates = (() => {
  let reg = null, asked = false, tell = () => {}, last = 0;
  const watched = new WeakSet();
  const controlled = () => !!navigator.serviceWorker.controller;
  const waiting = () => !!(reg && reg.waiting && controlled());
  const noLuck = () => tell(!navigator.onLine ? "offline" : controlled() ? "failed" : "unsaved");

  /** onState(state): "ready" | "loading" | "latest" | "offline" | "failed", and
   *  on the very first visit "saving" | "saved" | "unsaved" */
  async function start(onState) {
    tell = onState;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (asked) location.reload(); });
    await register().catch(() => { reg = null; });
  }

  async function register() {
    reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
    reg.addEventListener("updatefound", watch);
    watch();
    if (waiting()) tell("ready");
  }

  function watch() {
    const w = reg && reg.installing;
    if (!w || watched.has(w)) return;
    watched.add(w);
    const first = !reg.active;
    tell(first ? "saving" : "loading");
    w.addEventListener("statechange", () => {
      if (w.state === "installed" && !first) tell("ready");
      else if (w.state === "activated" && first) tell("saved");
      else if (w.state === "redundant" && !asked) { if (first) reg = null; noLuck(); }
    });
  }

  /** minutes: do nothing when the last check was less than this ago. */
  async function check(minutes = 0) {
    if (Date.now() - last < minutes * 60000) return;
    last = Date.now();
    if (!("serviceWorker" in navigator)) return tell("unsaved");
    if (!reg) try { return await register(); } catch { reg = null; return noLuck(); }
    if (waiting()) return tell("ready");
    if (reg.installing) return;
    try { await reg.update(); } catch { return noLuck(); }
    if (reg && !reg.installing && !waiting()) tell("latest");
  }

  /** Switches to the waiting version and reloads. */
  function apply() {
    if (!waiting()) return false;
    asked = true;
    reg.waiting.postMessage("switch");
    return true;
  }
  return { start, check, apply, waiting };
})();
