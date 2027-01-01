/* Made by tools/release.py from tools/sw_template.js. Do not edit app/sw.js by hand.
 *
 * Keeps every file of the app on the phone, so it also opens without internet.
 * A new version is fetched in the background: only the files that changed, each
 * checked against its SHA-256. The old version keeps running until the page says
 * "switch" (updates.js), and also stays when a download fails or is damaged. */
"use strict";
const VERSION = "1.4.0";
const FILES = {
  "app.js": "20d6dfc21fc71e49ece418b1131411f4838888c1d8f4e3e0e47175a194b47fa7",
  "burst.js": "43cb6b01f9d821e8220a8ce056f57df177c74a7453ccf07e8f0fa693d729895b",
  "camera.js": "7d9fbf5696737f750bc1a7bdfc8f2f9b75d7467e0c6ee7f704b1c885df0a3167",
  "circles.js": "073031df202515cc26361436f5ba49074831e58a3ad24c10a67f0e8243cd3e0f",
  "ends_model.js": "f37148b1667072a59e550c7a5b6db0a7a24c62f06422cf4411b83098622a3b5a",
  "ends_net.js": "0eb79c76fc5fbf4f3697b2bab38f0039a8e310b6d7e07517b4d311c3c5f99dc8",
  "icons/icon-192.png": "bdd1417ef5caee5d51f1e5c8b2af8f2c7ee2f418bd0ef907b701c7c1a72d54fa",
  "icons/icon-512.png": "b7f26223553b93474e76a46bee03268a65cdd3aebc17a60ab5faec12dff1904d",
  "icons/maskable-512.png": "61bf62ea79c5fead380dd664f9815752b2dbb191b875049e64e87b95e602921b",
  "index.html": "50fbec3bfc398a735adecf8d97e3a552de6cd6800559a14ecbeb36d1217f8925",
  "manifest.webmanifest": "9b47956ef2553b13e5ee4f90ed7fb812b71fda104ec6ba143e1e6a73070609da",
  "recogniser.js": "4204eeb7d7772e2ad57f40f12e2031f03b8ea7fa2f81484cc3b4e528e73f3be7",
  "recogniser_hand.js": "7a0a10e65b64e095a9d91ca91f8e0d59dbd666bb6c5713a1100c5114a800bc8a",
  "report.js": "ef9b3c025dba832cbdec004b289716889377fcaedec3fec09011131ff7bb3256",
  "scanner.js": "494d78b1e9316460f69607b8ff307d84f9557d227619a77f06c4a3ef08f30ba7",
  "style.css": "a2da64ff3ded148b9162a2c4c77bf05773aa031a2504af53b8f8a287d84e0cff",
  "updates.js": "8d55a5dcf03e101cd05ce66da8eeb6652a5c4d7ee9302dbe6cad17ff2ea152c8",
  "vendor/opencv.js": "e6b90a03c5c7fe2a8f2afec574d7453b985576ed16a3587d0af17d5712197771",
  "vendor/opencv.wasm": "8e7b0a2f1fa7e2c319b249ccc121a69bf0cd5e415b7927abca0e961ccd5f4000",
  "version.js": "695e46b427a936866f66601f356cfb882f9a41d787195baa4ee8f04d6f62bfa8",
  "worker.js": "c6467ffaeafc9b76ebc73fee1e1e76d3de478010fed56a93b4ae8a2ed2f5bdcb"
};

const CACHE = "loklok-files";
const BASE = new URL("./", self.location.href).href;
const keyOf = (path) => `${BASE}${path}?v=${FILES[path].slice(0, 16)}`;

async function fetchChecked(path) {
  const answer = await fetch(keyOf(path), { cache: "no-store" });
  if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
  const body = await answer.arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hash !== FILES[path]) throw new Error(`${path}: not the file of version ${VERSION}`);
  return new Response(body, { headers: { "Content-Type": answer.headers.get("Content-Type") || "application/octet-stream" } });
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // what arrived is kept even when another file fails: the next try only needs the rest
    const done = await Promise.allSettled(Object.keys(FILES).map(async (path) => {
      if (!(await cache.match(keyOf(path)))) await cache.put(keyOf(path), await fetchChecked(path));
    }));
    const bad = done.find((d) => d.status === "rejected");
    if (bad) throw bad.reason;
  })());
});

self.addEventListener("message", (event) => { if (event.data === "switch") self.skipWaiting(); });

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE), wanted = new Set(Object.keys(FILES).map(keyOf));
    for (const request of await cache.keys()) if (request.url.startsWith(BASE) && !wanted.has(request.url)) await cache.delete(request);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const url = event.request.url.split(/[?#]/)[0];
  if (event.request.method !== "GET" || !url.startsWith(BASE)) return;
  const path = url.slice(BASE.length) || "index.html";
  if (!Object.hasOwn(FILES, path)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return (await cache.match(keyOf(path))) || fetchChecked(path);   // the phone may have cleared its storage
  })());
});
