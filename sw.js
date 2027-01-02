/* Made by tools/release.py from tools/sw_template.js. Do not edit app/sw.js by hand.
 *
 * Keeps every file of the app on the phone, so it also opens without internet.
 * A new version is fetched in the background: only the files that changed, each
 * checked against its SHA-256. The old version keeps running until the page says
 * "switch" (updates.js), and also stays when a download fails or is damaged. */
"use strict";
const VERSION = "1.6.0";
const FILES = {
  "app.js": "4078cabb9029ba176373f440c8452fec7644995971e249ad7998ddce08ff1f24",
  "burst.js": "7c718e8db2a6cfe19bea2d78109f7f5417297267b88d13a01b879d0a91da6147",
  "camera.js": "7d9fbf5696737f750bc1a7bdfc8f2f9b75d7467e0c6ee7f704b1c885df0a3167",
  "circles.js": "073031df202515cc26361436f5ba49074831e58a3ad24c10a67f0e8243cd3e0f",
  "ends_model.js": "70ed12d91f9409fb21bdea7421b343cf9fc4bc116ea01fb0fb49909ffe53f466",
  "ends_net.js": "0eb79c76fc5fbf4f3697b2bab38f0039a8e310b6d7e07517b4d311c3c5f99dc8",
  "icons/icon-192.png": "bdd1417ef5caee5d51f1e5c8b2af8f2c7ee2f418bd0ef907b701c7c1a72d54fa",
  "icons/icon-512.png": "b7f26223553b93474e76a46bee03268a65cdd3aebc17a60ab5faec12dff1904d",
  "icons/maskable-512.png": "61bf62ea79c5fead380dd664f9815752b2dbb191b875049e64e87b95e602921b",
  "index.html": "90bd928a88c4c5303fac5c723ec16b9c63cbf8105943ec3a414f5eb70747f6c0",
  "manifest.webmanifest": "9b47956ef2553b13e5ee4f90ed7fb812b71fda104ec6ba143e1e6a73070609da",
  "recogniser.js": "4204eeb7d7772e2ad57f40f12e2031f03b8ea7fa2f81484cc3b4e528e73f3be7",
  "recogniser_hand.js": "01a2da6f4b0e22c6f4139858ee5c04cb8eb695a21836df5f30b47c221a394915",
  "report.js": "ef9b3c025dba832cbdec004b289716889377fcaedec3fec09011131ff7bb3256",
  "scanner.js": "83280f2934738469f40e0992a588af132a6ddce8c8061ad26cafaa5af8fa2d57",
  "style.css": "5026d250d23c20187b7c25fefc4b3e3a649949bf578bd5fa311b7f0cf605e6c5",
  "updates.js": "8d55a5dcf03e101cd05ce66da8eeb6652a5c4d7ee9302dbe6cad17ff2ea152c8",
  "vendor/opencv.js": "e6b90a03c5c7fe2a8f2afec574d7453b985576ed16a3587d0af17d5712197771",
  "vendor/opencv.wasm": "8e7b0a2f1fa7e2c319b249ccc121a69bf0cd5e415b7927abca0e961ccd5f4000",
  "version.js": "e38d558621977d1dbd64096b5c9238cde5617303227b0ab3d5d0c7b16c23e83c",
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
