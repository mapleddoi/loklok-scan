/* Photos the user chose to send because the count was wrong.
 *
 * They go to a private GitHub repository. The key for it is typed in by the
 * user and stays on this phone: it is never part of the app, which is public.
 * What cannot be sent yet waits in the phone (IndexedDB) and goes later. */
"use strict";
const LokReport = (() => {
  const API = "https://api.github.com/repos/mapleddoi/loklok-photos", KEY = "lokKey", MOST = 30;
  let busy = null, again = false;

  // ---- the key --------------------------------------------------------------------
  const key = () => { try { return localStorage.getItem(KEY) || ""; } catch { return ""; } };
  const forget = () => { try { localStorage.removeItem(KEY); } catch { /* private mode */ } };
  const ask = (path, options = {}, k = key()) => fetch(API + path, { ...options, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
    headers: { Authorization: `Bearer ${k}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });

  /** -> "ok", "offline", "key" (wrong or expired), "repo" (not allowed there), "public" (everybody could see the photos) or "busy" */
  async function test(k) {
    let r;
    try { r = await ask("", {}, k); } catch { return "offline"; }
    if (r.status === 401) return "key";
    if (r.status === 404) return "repo";
    if (!r.ok) return "busy";
    return (await r.json()).private === true ? "ok" : "public";
  }
  /** Only keys limited to chosen repositories are accepted, never the old kind that opens the whole account. */
  async function setKey(text) {
    const k = text.trim();
    if (!/^github_pat_\w{20,}$/.test(k)) return "form";
    const state = await test(k);
    if (state === "ok") localStorage.setItem(KEY, k);
    return state;
  }

  // ---- what waits in the phone ---------------------------------------------------------
  let opened = null;
  const db = () => opened || (opened = new Promise((ok, no) => {
    const r = indexedDB.open("lokReports", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("out", { keyPath: "id" });
    r.onsuccess = () => ok(r.result); r.onerror = () => { opened = null; no(r.error); };
  }));
  const store = async (mode, work) => {
    const t = (await db()).transaction("out", mode), r = work(t.objectStore("out"));
    return new Promise((ok, no) => { t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); });
  };
  const ids = () => store("readonly", (s) => s.getAllKeys());

  const base64 = (blob) => new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result.slice(r.result.indexOf(",") + 1)); r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });

  /** Keeps the photo and what the app said about it, then tries to send. -> as flush() */
  async function add(photo, info) {
    const id = `${info.time.replace(/\D/g, "").slice(0, 14)}_${Math.random().toString(36).slice(2, 6)}`;
    const item = { id, photo: await base64(photo), info: await base64(new Blob([JSON.stringify({ id, ...info }, null, 1)])) };
    await store("readwrite", (s) => s.put(item));
    const all = await ids();
    for (const old of all.slice(0, Math.max(0, all.length - MOST))) await store("readwrite", (s) => s.delete(old));
    return flush();
  }

  /** Sends everything that waits, one after the other. -> {state, left}; state as in test(), or "none" without a key */
  function flush() {
    if (busy) { again = true; return busy; }
    busy = (async () => {
      let state;
      do { again = false; state = await sendAll(); } while (again && state === "ok");
      return { state, left: (await ids()).length };
    })().finally(() => { busy = null; });
    return busy;
  }
  async function sendAll() {
    const all = await ids();
    if (!key()) return "none";
    if (!all.length) return "ok";
    const state = await test(key());
    if (state !== "ok") return state;
    for (const id of all) {
      const item = await store("readonly", (s) => s.get(id));
      for (const [name, content] of [["photo.jpg", item.photo], ["result.json", item.info]]) {
        const went = await put(`${id}/${name}`, content);
        if (went !== "ok") return went;
      }
      await store("readwrite", (s) => s.delete(id));
    }
    return "ok";
  }
  async function put(path, content) {
    for (let i = 0; i < 4; i++) {
      let r;
      try { r = await ask(`/contents/${path}`, { method: "PUT", body: JSON.stringify({ message: path, content }) }); } catch { return "offline"; }
      if (r.ok || r.status === 422) return "ok";                    // 422: it is there already, only the answer got lost last time
      if (r.status === 401) return "key";
      if (r.status === 403 && (r.headers.get("retry-after") || r.headers.get("x-ratelimit-remaining") === "0")) return "busy";
      if (r.status === 403 || r.status === 404) return "repo";
      if (r.status !== 409) return "busy";                          // 409: another phone was sending at the same moment
      await new Promise((ok) => setTimeout(ok, 300 + 700 * Math.random()));
    }
    return "busy";
  }

  return { add, flush, setKey, forget, hasKey: () => !!key(), waiting: async () => (await ids()).length };
})();
