/* Made by tools/release.py from tools/sw_template.js. Do not edit app/sw.js by hand.
 *
 * Keeps every file of the app on the phone, so it also opens without internet.
 * A new version is fetched in the background: only the files that changed, each
 * checked against its SHA-256. The old version keeps running until the page says
 * "switch" (updates.js), and also stays when a download fails or is damaged. */
"use strict";
const VERSION = "1.2.0";
const FILES = {
  "app.js": "5f4f3c5fd1cd69d966af13ccce41bccac0e6a8f787a7449d21b943607a9a46ef",
  "burst.js": "3528ac4ce1ce00126e49c9e69e903c8563a165059438bce036b6757353da5739",
  "camera.js": "7d9fbf5696737f750bc1a7bdfc8f2f9b75d7467e0c6ee7f704b1c885df0a3167",
  "circles.js": "073031df202515cc26361436f5ba49074831e58a3ad24c10a67f0e8243cd3e0f",
  "ends_model.js": "8ea3312c9a72c60040d65e5e12c5b6e2926eb651a199e70da347fdbe6b2d8136",
  "ends_net.js": "d9b999b0a26a52e8feb43cf192d94ad0e068a278d4313476efdbe0e0b43c8bac",
  "icons/icon-192.png": "bdd1417ef5caee5d51f1e5c8b2af8f2c7ee2f418bd0ef907b701c7c1a72d54fa",
  "icons/icon-512.png": "b7f26223553b93474e76a46bee03268a65cdd3aebc17a60ab5faec12dff1904d",
  "icons/maskable-512.png": "61bf62ea79c5fead380dd664f9815752b2dbb191b875049e64e87b95e602921b",
  "index.html": "e7e016437bce61bc463559393c34ff9f3bfc62796a9a9c990fd42e89b6de64ab",
  "manifest.webmanifest": "9b47956ef2553b13e5ee4f90ed7fb812b71fda104ec6ba143e1e6a73070609da",
  "recogniser.js": "4204eeb7d7772e2ad57f40f12e2031f03b8ea7fa2f81484cc3b4e528e73f3be7",
  "recogniser_hand.js": "392017e8a7f1dc8ff8465c57343b72d963443938e2f82f85eabe9fe1b3617a99",
  "scanner.js": "7ba052a4c8ad26eb3d2ec43ad45af3e97e514e0fb2c3a89695580c8454858816",
  "style.css": "4a56269dcbc0c94cfeec8f2f06e9da399808c54e4846db26f16fde0e2898bde0",
  "updates.js": "8d55a5dcf03e101cd05ce66da8eeb6652a5c4d7ee9302dbe6cad17ff2ea152c8",
  "vendor/opencv.js": "e6b90a03c5c7fe2a8f2afec574d7453b985576ed16a3587d0af17d5712197771",
  "vendor/opencv.wasm": "8e7b0a2f1fa7e2c319b249ccc121a69bf0cd5e415b7927abca0e961ccd5f4000",
  "version.js": "ad530aa4b6777b259a124e5cb4078f2cec4c8ffed82229286555f32d9af92c0c",
  "worker.js": "dac11becf676dadb262bad5462ab155922038cdb07762c9ace25c01f719d4b46"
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
