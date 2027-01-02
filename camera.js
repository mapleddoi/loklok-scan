/* Camera input. The rest of the app only uses: open(), close(), video, info,
 * setTorch(), setZoom(), adjust(), state(), list(). A native shell that supplies USB frames later
 * only has to offer the same functions. */
"use strict";
const LokCamera = (() => {
  const video = document.getElementById("video");
  // share of the ring that may be white, from where on a colour counts as white, and how dark the brightest spot may get
  const AIM = { size: 96, share: 0.003, white: 245, dim: 205, darkest: -2 };
  const MIDDLE = { focusMode: "continuous", pointsOfInterest: [{ x: 0.5, y: 0.5 }] };      // focus on what is in the ring, not on the floor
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

  async function open({ deviceId, zoom, torch, ev = 0 }) {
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
    const set = track.getSettings(), dark = caps.exposureCompensation, kind = facing(track.label);
    info = {
      deviceId: set.deviceId, label: track.label, kind, view: kind === "usb" ? "bottom" : "hand",
      hasTorch: !!caps.torch, torch: false,
      zoom: caps.zoom && caps.zoom.max > caps.zoom.min ? { min: caps.zoom.min, max: caps.zoom.max, now: set.zoom || caps.zoom.min } : null,
      exposure: dark && dark.min < 0 ? { min: Math.max(AIM.darkest, dark.min), now: Math.min(0, Math.max(AIM.darkest, dark.min, ev)) } : null,
      focus: !!caps.focusMode && caps.focusMode.includes("continuous"),
    };
    if (info.zoom) await setZoom(zoom);
    if (torch) await setTorch(true);
    if (!info || mine !== opening) return null;
    if (!info.zoom && !info.torch && (info.exposure || info.focus)) await apply({});
    return info;
  }

  function capabilities() { return track && track.getCapabilities ? track.getCapabilities() : {}; }

  /** All settings always go together, so that setting one cannot reset another, and one after the other, so that an
   *  older one cannot overtake a newer one. */
  let line = Promise.resolve();
  const apply = (change) => (line = line.then(() => applyNow(change)));
  async function applyNow(change) {
    if (!info) return false;
    const mine = info, want = {};
    if (info.hasTorch) want.torch = info.torch;
    if (info.zoom) want.zoom = info.zoom.now;
    const set = async (...all) => { try { await track.applyConstraints({ advanced: all }); return true; } catch { return false; } };
    const { exposure, focus } = info, extra = exposure ? { exposureCompensation: exposure.now } : {};
    let ok = await set({ ...want, ...extra, ...change }, ...(focus ? [MIDDLE] : []));
    if (!ok && mine === info && (exposure || focus)) {                // perhaps this phone does not take those two: the light matters more
      const { exposureCompensation: _, ...rest } = change;
      ok = await set({ ...want, ...rest });
      if (ok) { info.exposure = null; info.focus = false; }
    }
    if (!ok || mine !== info) return false;
    if ("torch" in change) info.torch = change.torch;
    if ("zoom" in change) info.zoom.now = change.zoom;
    return true;
  }
  /** -> true when the light is now in the wanted state. */
  async function setTorch(on) { return !!(info && info.hasTorch) && apply({ torch: on }); }
  async function setZoom(z) { if (info && info.zoom) await apply({ zoom: Math.min(info.zoom.max, Math.max(info.zoom.min, z)) }); }

  /** Called again and again while aiming. At night the phone brightens the whole picture for the dark surroundings, and the
   *  skewer ends under its light turn plain white: red and bare ones then look the same. So: darker until they are not. */
  const look = Object.assign(document.createElement("canvas"), { width: AIM.size, height: AIM.size }).getContext("2d", { willReadFrequently: true });
  let adjusting = false;
  async function adjust() {
    const e = info && info.exposure, w = video.videoWidth, h = video.videoHeight, d = 0.75 * Math.min(w, h);
    if (!e || !w || adjusting) return;
    look.drawImage(video, (w - d) / 2, (h - d) / 2, d, d, 0, 0, AIM.size, AIM.size);
    const p = look.getImageData(0, 0, AIM.size, AIM.size).data, count = new Uint32Array(256);
    for (let i = 0; i < p.length; i += 4) count[Math.min(p[i], p[i + 1], p[i + 2])]++;      // all three high = white
    let top = 255, n = 0;
    while (top > 0 && (n += count[top]) < AIM.share * AIM.size * AIM.size) top--;
    const to = Math.min(0, Math.max(e.min, e.now + (top >= 253 ? -1 : top >= AIM.white ? -0.5 : top < AIM.dim ? 1 / 3 : 0)));
    if (Math.abs(to - e.now) < 0.01) return;
    e.now = to;
    adjusting = true;
    try { await apply({}); } finally { adjusting = false; }
  }

  /** What the camera was set to, for a report. */
  function state() {
    if (!info) return null;
    const caps = capabilities(), s = track.getSettings(), now = {};
    for (const k of ["exposureCompensation", "exposureMode", "exposureTime", "iso", "focusMode", "focusDistance", "zoom", "torch"]) if (k in s) now[k] = s[k];
    return { wanted: info.exposure && +info.exposure.now.toFixed(2), middle: info.focus, can: { exposure: caps.exposureCompensation, focus: caps.focusMode }, now };
  }

  return { video, open, close, list, setTorch, setZoom, adjust, state, get info() { return info; } };
})();
