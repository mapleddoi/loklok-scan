/* Camera input. The rest of the app only uses: open(), close(), video, info,
 * setTorch(), setZoom(), list(). A native shell that supplies USB frames later
 * only has to offer the same functions. */
"use strict";
const LokCamera = (() => {
  const video = document.getElementById("video");
  let stream = null, track = null, info = null, opening = 0;

  const facing = (label) => (/external|usb/i.test(label) ? "usb" : /front|user/i.test(label) ? "front" : /back|rear|environment/i.test(label) ? "back" : "other");

  /** Cameras the browser can see. Names are only known once the camera was allowed. */
  async function list() {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const n = { usb: 0, front: 0, back: 0, other: 0 }, word = { usb: "USB 外接镜头", front: "前镜头", back: "后镜头", other: "镜头" };
    return all.map((d) => {
      const kind = facing(d.label);
      return { id: d.deviceId, label: d.label, kind, name: `${word[kind]} ${++n[kind]}` };
    });
  }

  function close() {
    opening++;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = track = info = null;
    video.srcObject = null;
  }

  async function open({ deviceId, zoom, torch }) {
    close();
    const mine = opening;
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    const ask = (v) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...size, ...v } });
    let s;
    try {
      s = await ask(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: "environment" } });
    } catch (e) {
      if (!deviceId || (e.name !== "OverconstrainedError" && e.name !== "NotFoundError")) throw e;
      s = await ask({ facingMode: { ideal: "environment" } });      // the remembered lens is gone
    }
    if (mine !== opening) { s.getTracks().forEach((t) => t.stop()); return null; }   // closed meanwhile
    stream = s;
    track = s.getVideoTracks()[0];
    video.srcObject = s;
    await video.play().catch(() => {});
    if (!video.videoWidth) await new Promise((r) => video.addEventListener("loadeddata", r, { once: true }));
    let caps = capabilities();
    for (let i = 0; i < 6 && !("torch" in caps) && !("zoom" in caps); i++) {   // Android fills these in a moment later
      await new Promise((r) => setTimeout(r, 100));
      caps = capabilities();
    }
    if (mine !== opening) return null;
    const set = track.getSettings(), kind = facing(track.label);
    info = {
      deviceId: set.deviceId, label: track.label, kind, view: kind === "usb" ? "bottom" : "hand",
      hasTorch: !!caps.torch, torch: false,
      zoom: caps.zoom && caps.zoom.max > caps.zoom.min ? { min: caps.zoom.min, max: caps.zoom.max, now: set.zoom || caps.zoom.min } : null,
    };
    if (info.zoom) await setZoom(zoom);
    if (torch) await setTorch(true);
    return info;
  }

  function capabilities() { return track && track.getCapabilities ? track.getCapabilities() : {}; }

  /** Light and zoom always go together, so that setting one cannot reset the other. */
  async function apply(change) {
    if (!info) return false;
    const want = {};
    if (info.hasTorch) want.torch = info.torch;
    if (info.zoom) want.zoom = info.zoom.now;
    try { await track.applyConstraints({ advanced: [{ ...want, ...change }] }); return !!info; } catch { return false; }
  }
  /** -> true when the light is now in the wanted state. */
  async function setTorch(on) {
    if (!info || !info.hasTorch) return false;
    const ok = await apply({ torch: on });
    if (ok) info.torch = on;
    return ok;
  }
  async function setZoom(z) {
    if (!info || !info.zoom) return;
    const v = Math.min(info.zoom.max, Math.max(info.zoom.min, z));
    if (await apply({ zoom: v })) info.zoom.now = v;
  }

  return { video, open, close, list, setTorch, setZoom, get info() { return info; } };
})();
