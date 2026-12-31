/* Made by tools/release.py from tools/sw_template.js. Do not edit app/sw.js by hand.
 *
 * Keeps every file of the app on the phone, so it also opens without internet.
 * A new version is fetched in the background: only the files that changed, each
 * checked against its SHA-256. The old version keeps running until the page says
 * "switch" (updates.js), and also stays when a download fails or is damaged. */
"use strict";
const VERSION = "1.0.0";
const FILES = {
  "app.js": "3e5b061c942e0aa254f9cc5dc2aba6917354836e1f571a1f86047e7fe44d0a6a",
  "burst.js": "faa87c6a50ace4dced0f0db5d678f04e6ca05cdcb88f8a838bb56259e6160611",
  "camera.js": "702c9e23de72641e4ad145bbcf0210bb73504a57390334977376683b28f266ca",
  "circles.js": "073031df202515cc26361436f5ba49074831e58a3ad24c10a67f0e8243cd3e0f",
  "icons/icon-192.png": "bdd1417ef5caee5d51f1e5c8b2af8f2c7ee2f418bd0ef907b701c7c1a72d54fa",
  "icons/icon-512.png": "b7f26223553b93474e76a46bee03268a65cdd3aebc17a60ab5faec12dff1904d",
  "icons/maskable-512.png": "61bf62ea79c5fead380dd664f9815752b2dbb191b875049e64e87b95e602921b",
  "index.html": "e7e016437bce61bc463559393c34ff9f3bfc62796a9a9c990fd42e89b6de64ab",
  "manifest.webmanifest": "9b47956ef2553b13e5ee4f90ed7fb812b71fda104ec6ba143e1e6a73070609da",
  "recogniser.js": "c7fae57387d059add66df5e55eff3df28651d70f8837c0043d79551529f6e8e5",
  "scanner.js": "bea992fdc545f04a5d36ce560e93f4840a9f63dd49731f8e4318d57d4641d417",
  "style.css": "48af028b78c17a3980abbed6330f22de0876999e35cdc65ce686dd790f9e7d4b",
  "updates.js": "8d55a5dcf03e101cd05ce66da8eeb6652a5c4d7ee9302dbe6cad17ff2ea152c8",
  "vendor/opencv.js": "e6b90a03c5c7fe2a8f2afec574d7453b985576ed16a3587d0af17d5712197771",
  "vendor/opencv.wasm": "8e7b0a2f1fa7e2c319b249ccc121a69bf0cd5e415b7927abca0e961ccd5f4000",
  "version.js": "10315a60f526ae8c07ac4a0a8deb17e8cda5ef627d54b50a65437622c3df62e0",
  "worker.js": "39cb8d2bd058935ed129d12800da3fd3ba54aab3f1ec85cedfb86871cc460ce2"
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
