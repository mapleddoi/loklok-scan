"use strict";
const $ = (id) => document.getElementById(id);
const COLOURS = ["b", "r", "k", "n"];
const NAME = { b: "蓝", r: "红", k: "黑", n: "无色" };
const PAINT = { b: "#2f8fe6", r: "#e2362f", k: "#111111", n: "#ecc384", "?": "#ffd21f" };
// every result carries a circle `disc`: the green disc, or in the hand a made-up one of the same 120 mm, for the scale
const FLANGE_MM = 120, IDLE_MS = 3 * 60 * 1000;

// ---- remembered on this phone ------------------------------------------------
const DEFAULTS = { prices: { b: 1.5, r: 3, k: 1, n: 2.5 }, lens: null, zoom: 3, torch: true, ev: 0 };
const saved = (() => {
  try { const s = JSON.parse(localStorage.getItem("lok")) || {}; return { ...DEFAULTS, ...s, prices: { ...DEFAULTS.prices, ...s.prices } }; } catch { return { ...DEFAULTS }; }
})();
const remember = () => { try { localStorage.setItem("lok", JSON.stringify(saved)); } catch { /* private mode */ } };
const rm = (v) => v.toFixed(2);

let page = "camera", scanning = false, engine = false, paused = false, lastTouch = Date.now(), current = null, lastMs = null;

let toastTimer = 0;
function toast(text, ms = 2600) {
  $("toast").textContent = text; $("toast").hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; }, ms);
}

// ---- screens -------------------------------------------------------------------
function show(name) {
  page = name;
  for (const s of ["camera", "result", "settings"]) $(s).hidden = s !== name;
  $("sheet").hidden = true;
  if (name !== "camera" && !history.state) history.pushState({ inside: true }, "");   // phone's back key returns to the camera
}
function backToCamera() { if (history.state) history.back(); else enterCamera(); }
window.addEventListener("popstate", () => enterCamera());
function enterCamera() {
  show("camera");
  if (current) { current.picture.close(); current = null; }
  if (!LokCamera.info && !paused) startCamera();
  else light(saved.torch);
}

// ---- camera --------------------------------------------------------------------
const IPHONE = /iPhone|iPad/.test(navigator.userAgent);
const WHY = {
  NotAllowedError: IPHONE ? "没有镜头权限。\n请按下面，问到相机时选「允许」。没有问的话，把 app 关掉再打开。"
    : "没有镜头权限。\n请点网址左边的图标（或手机设置 → 应用 → 权限），允许使用相机，再按下面。",
  NotFoundError: "这支手机找不到镜头。",
  NotReadableError: "镜头被别的 app 占用了。\n关掉其他相机 app，再按下面。",
};
let starting = null;
function startCamera() {
  starting = (starting || Promise.resolve()).then(async () => {
    $("cover").hidden = true;
    hint("正在打开镜头…");
    ready();
    if (!navigator.mediaDevices) return stopWith("这个网址不能用镜头，要用 https 开头的网址。");
    try {
      const info = await LokCamera.open({ deviceId: saved.lens, zoom: saved.zoom, torch: saved.torch, ev: saved.ev });
      if (!info) return;
    } catch (e) { return stopWith(WHY[e.name] || `镜头打不开（${e.name}）。`); }
    LokCamera.info.kind === "usb" ? hint("USB 镜头：这一版还不能数，只能存照片") : hint("签头朝镜头，放进圈里");
    tools(); layoutRing(); ready(); keepAwake();
  });
  return starting;
}
function stopWith(text, button = "再试一次") {
  $("coverText").textContent = text; $("coverButton").textContent = button; $("cover").hidden = false; $("hint").hidden = true;
  ready();
}
$("coverButton").onclick = () => { paused = false; startCamera(); };

function hint(text) { $("hint").hidden = false; $("hint").textContent = text; }

function tools() {
  const i = LokCamera.info;
  $("torch").classList.toggle("on", !!(i && i.torch));
  $("torchText").textContent = !i ? "…" : !i.hasTorch ? "没有灯" : i.torch ? "开着" : "关着";
  $("zoomBox").hidden = !(i && i.zoom);
  if (i && i.zoom) $("zoomText").textContent = `${+i.zoom.now.toFixed(1)}×`;
}
async function light(on) { await LokCamera.setTorch(on); tools(); }
$("torch").onclick = async () => {
  const i = LokCamera.info;
  if (!i) return;
  if (!i.hasTorch) return toast("这个镜头没有灯，请用外面的灯");
  saved.torch = !i.torch; remember();
  await light(saved.torch);
};
async function zoomBy(step) {
  const i = LokCamera.info;
  if (!i || !i.zoom) return;
  const { min, max } = i.zoom, fit = (z) => Math.min(max, Math.max(min, z));
  saved.zoom = fit(Math.round((fit(saved.zoom) + step) * 2) / 2);    // counts every tap, also quick ones
  remember();
  await LokCamera.setZoom(saved.zoom);
  tools();
}
$("zoomIn").onclick = () => zoomBy(0.5);
$("zoomOut").onclick = () => zoomBy(-0.5);

/** The guide ring: room for the ends of the whole bundle. */
function layoutRing() {
  const v = LokCamera.video, box = v.getBoundingClientRect();
  if (!v.videoWidth || !box.width) return;
  const k = Math.min(box.width / v.videoWidth, box.height / v.videoHeight);
  const d = 0.75 * Math.min(v.videoWidth, v.videoHeight) * k;
  $("ring").style.width = $("ring").style.height = `${d}px`;
}
new ResizeObserver(() => { layoutRing(); if (page === "result") drawPhoto(); }).observe(document.querySelector("#camera .stage"));
new ResizeObserver(() => { if (page === "result") drawPhoto(); }).observe(document.querySelector("#result .stage"));
LokCamera.video.addEventListener("resize", layoutRing);

setInterval(() => { if (page === "camera" && !scanning && !document.hidden) LokCamera.adjust(); }, 400);

/** Nobody used it for a while: light and camera off. */
setInterval(() => {
  if (page !== "camera" || scanning || !LokCamera.info || document.hidden || Date.now() - lastTouch <= IDLE_MS) return;
  paused = true; LokCamera.close(); tools(); stopWith("没人用，先关灯省电。", "继续");
}, 1000);

function ready() {
  const on = engine && !!LokCamera.info && !scanning;
  $("shutter").disabled = !on;
  $("shutterText").textContent = scanning ? "识别中…" : on ? (LokCamera.info.kind === "usb" ? "存一张照片" : "拍照") : "准备中…";
}

let wake = null;
async function keepAwake() { try { wake = await navigator.wakeLock.request("screen"); } catch { wake = null; } }

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    LokCamera.close(); tools();
    if (page === "camera" && !scanning) LokUpdates.apply();       // nobody is looking: a good moment to switch versions
  } else { lastTouch = Date.now(); LokUpdates.check(30); sendWaiting(); if (page === "camera" && !paused) startCamera(); }
});
for (const e of ["pointerdown", "keydown"]) window.addEventListener(e, () => { lastTouch = Date.now(); }, { passive: true });

// ---- scan ------------------------------------------------------------------------
$("shutter").onclick = async () => {
  if (scanning || !LokCamera.info) return;
  if (LokCamera.info.kind === "usb") return savePicture(await createImageBitmap(LokCamera.video), "usb");
  scanning = true; ready();
  if (navigator.vibrate) navigator.vibrate(30);
  $("flash").animate([{ opacity: 0.8 }, { opacity: 0 }], 180);
  try {
    const r = await LokScanner.scan(LokCamera.video, LokCamera.info.view);
    lastMs = r.ms;
    r.camera = LokCamera.state();
    if (LokCamera.info && LokCamera.info.exposure) { saved.ev = LokCamera.info.exposure.now; remember(); }      // tonight's light will be the same
    if (!r.ok) { r.picture.close(); toast("没看到签头，靠近一点再拍一次"); return; }
    current = r;
    current.first = r.sticks.map((s) => ({ ...s }));                 // what the app said before anybody corrected it
    showResult();
  } catch (e) {
    toast("这次没拍成，请再拍一次");
    console.error(e);
  } finally { scanning = false; ready(); }
};

function showResult() {
  show("result");
  light(false);                                                      // cooler phone, longer battery
  if (navigator.vibrate) navigator.vibrate([20, 60, 20]);
  const bad = current.blur ? "⚠ 没对到焦，照片糊了。\n签头放在圈的中间，等清楚了再重拍"
    : current.glare ? `⚠ 太亮，签头白掉了，红和无色分不清。\n${saved.torch ? "拿远一点，或者先关灯，" : "避开直射的光，"}再重拍` : "";
  $("warn").textContent = bad; $("warn").hidden = !bad;
  const few = current.used < 3 ? `⚠ 只有 ${current.used} 张够清楚，最好重拍 · ` : "";
  $("timing").textContent = `${few}用时 ${(current.ms / 1000).toFixed(1)} 秒 · 拍了 ${current.shots} 张`;
  refresh();
}

/** Makes the text smaller, the same for all, until the widest fits: letters are not equally wide on every phone. */
function fit(all) {
  for (const e of all) e.style.fontSize = "";
  const k = Math.min(...all.map((e) => e.clientWidth / e.scrollWidth));
  if (k < 1) for (const e of all) e.style.fontSize = `${Math.floor(parseFloat(getComputedStyle(e).fontSize) * k * 0.98)}px`;
}

function refresh() {
  const n = { b: 0, r: 0, k: 0, n: 0, "?": 0 };
  for (const s of current.sticks) n[s.cls]++;
  const sum = COLOURS.reduce((a, c) => a + n[c] * saved.prices[c], 0), known = current.sticks.length - n["?"];
  $("lines").replaceChildren(...COLOURS.map((c) => {
    const row = document.createElement("div"), dot = document.createElement("i");
    dot.className = `dot c-${c}`; row.classList.toggle("zero", !n[c]);
    row.append(dot, `${NAME[c]} × ${n[c]}`);
    return row;
  }));
  $("count").textContent = `${known} 支${n["?"] ? `\n＋${n["?"]} 支「?」` : ""}`;
  $("total").textContent = `RM ${rm(sum)}`;
  $("total").classList.toggle("open", n["?"] > 0);
  fit([$("lines"), $("total")]);                                     // the same size, as the user wants it
  reportButton();
  $("unsure").hidden = !n["?"];
  $("unsure").textContent = `${n["?"]} 支「?」没算进总价\n点这里确认`;
  drawPhoto();
}

// ---- picture with numbered circles ---------------------------------------------------
let view = null;                          // picture pixel -> canvas pixel
function drawPhoto() {
  const cv = $("photo"), box = cv.parentElement.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
  if (!current || !box.width) return;
  cv.width = Math.round(box.width * dpr); cv.height = Math.round(box.height * dpr);
  const { sticks, picture, disc } = current, mm = disc.d / FLANGE_MM, c = cv.getContext("2d");
  const xs = sticks.map((s) => s.x), ys = sticks.map((s) => s.y), pad = 8 * mm, half = 14 * mm;
  const x0 = Math.min(disc.cx - half, ...xs.map((x) => x - pad)), x1 = Math.max(disc.cx + half, ...xs.map((x) => x + pad));
  const y0 = Math.min(disc.cy - half, ...ys.map((y) => y - pad)), y1 = Math.max(disc.cy + half, ...ys.map((y) => y + pad));
  const k = Math.min(cv.width / (x1 - x0), cv.height / (y1 - y0));
  view = { k, dx: cv.width / 2 - (k * (x0 + x1)) / 2, dy: cv.height / 2 - (k * (y0 + y1)) / 2, dpr };
  c.fillStyle = "#000"; c.fillRect(0, 0, cv.width, cv.height);
  c.imageSmoothingQuality = "high";
  c.setTransform(k, 0, 0, k, view.dx, view.dy);
  c.drawImage(picture, 0, 0);
  c.setTransform(1, 0, 0, 1, 0, 0);
  const mx = xs.reduce((a, b) => a + b, 0) / (xs.length || 1), my = ys.reduce((a, b) => a + b, 0) / (ys.length || 1);
  const font = (sticks.length > 36 ? 10.5 : sticks.length > 24 ? 13 : 17) * dpr;
  c.textAlign = "center"; c.textBaseline = "middle"; c.font = `800 ${font}px system-ui, sans-serif`;
  const labels = [];
  sticks.forEach((s, i) => {
    const x = s.x * k + view.dx, y = s.y * k + view.dy, r = s.r * k + 2 * dpr, ask = s.cls === "?";
    for (const [w, col] of [[ask ? 8 : 6, ask ? "#000" : "#fff"], [ask ? 5 : 3, PAINT[s.cls]]]) {
      c.lineWidth = w * dpr; c.strokeStyle = col; c.beginPath(); c.arc(x, y, r, 0, 2 * Math.PI); c.stroke();
    }
    // number: outwards from the middle of the bundle, turned a little when it would cover another one
    const base = Math.atan2(s.y - my, s.x - mx), reach = r + font * 0.75;
    let best = null;
    for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.3, -2.3, 3.1]) {
      const lx = x + reach * Math.cos(base + turn), ly = y + reach * Math.sin(base + turn);
      const clash = labels.filter((l) => Math.hypot(l.x - lx, l.y - ly) < font * 1.35).length
        + sticks.filter((o) => o !== s && Math.hypot(o.x * k + view.dx - lx, o.y * k + view.dy - ly) < o.r * k + font * 0.6).length
        + (lx < font || ly < font || lx > cv.width - font || ly > cv.height - font ? 1 : 0);
      if (!best || clash < best.clash) best = { x: lx, y: ly, clash };
      if (!clash) break;
    }
    labels.push({ ...best, text: ask ? "?" : String(i + 1), ask });
  });
  for (const l of labels) {
    c.fillStyle = l.ask ? PAINT["?"] : "#fff"; c.strokeStyle = "#000"; c.lineWidth = 1.5 * dpr;
    c.beginPath(); c.arc(l.x, l.y, font * 0.72, 0, 2 * Math.PI); c.fill(); c.stroke();
    c.fillStyle = "#000"; c.fillText(l.text, l.x, l.y + dpr);
  }
}

$("photo").onclick = (e) => {
  if (!current || !view) return;
  const box = $("photo").getBoundingClientRect(), { k, dx, dy, dpr } = view;
  const x = ((e.clientX - box.left) * dpr - dx) / k, y = ((e.clientY - box.top) * dpr - dy) / k;
  const near = current.sticks.map((s) => ({ s, d: Math.hypot(s.x - x, s.y - y) })).sort((a, b) => a.d - b.d)[0];
  if (near && near.d < Math.max(near.s.r * 1.5, (24 * dpr) / k)) choose(near.s);
  else if (x > 0 && y > 0 && x < current.picture.width && y < current.picture.height) choose(null, { x, y, r: (2.1 * current.disc.d) / FLANGE_MM });
};

// ---- correct one skewer ------------------------------------------------------------------
let editing = null;
/** stick: the one to correct, or null to add one at `place`. next: go on with the next "?" afterwards. */
function choose(stick, place, next = false) {
  editing = { stick, place, next };
  const at = stick || place, mm = current.disc.d / FLANGE_MM, cv = $("closeUp"), c = cv.getContext("2d"), k = cv.width / (13 * mm);
  c.fillStyle = "#000"; c.fillRect(0, 0, cv.width, cv.height);
  c.setTransform(k, 0, 0, k, cv.width / 2 - k * at.x, cv.height / 2 - k * at.y);
  c.drawImage(current.picture, 0, 0);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.lineWidth = 4; c.strokeStyle = PAINT["?"]; c.beginPath(); c.arc(cv.width / 2, cv.height / 2, at.r * k + 3, 0, 2 * Math.PI); c.stroke();
  const i = current.sticks.indexOf(stick);
  const like = stick && stick.cls === "?" ? stick.guess : null;
  $("sheetTitle").textContent = !stick ? "在这里加一支。\n什么颜色？" : stick.cls === "?" ? `看不准这一支${like ? `\n有点像${NAME[like]}` : ""}` : `第 ${i + 1} 支：${NAME[stick.cls]}\n改成什么？`;
  $("choices").replaceChildren(...COLOURS.map((cls) => {
    const b = document.createElement("button"), small = document.createElement("small");
    b.className = `c-${cls}${cls === (like || (stick && stick.cls)) ? " hint-me" : ""}`;
    small.textContent = rm(saved.prices[cls]);
    b.append(NAME[cls], small);
    b.onclick = () => finish(cls);
    return b;
  }));
  $("remove").hidden = !stick;
  $("sheet").hidden = false;
}
function finish(cls) {
  const { stick, place, next } = editing;
  if (!stick) current.sticks.push({ ...place, cls });
  else if (cls) stick.cls = cls;
  else current.sticks.splice(current.sticks.indexOf(stick), 1);
  $("sheet").hidden = true;
  refresh();
  const more = next && current.sticks.find((s) => s.cls === "?");
  if (more) choose(more, null, true);
}
$("remove").onclick = () => finish(null);
$("cancel").onclick = () => { $("sheet").hidden = true; };
$("sheet").onclick = (e) => { if (e.target === $("sheet")) $("sheet").hidden = true; };
$("unsure").onclick = () => choose(current.sticks.find((s) => s.cls === "?"), null, true);
$("again").onclick = backToCamera;

/** Saves the untouched picture to the phone's Download folder, with the counts in the
 *  name (the naming the test photos use); q = number of "?" nobody has settled yet. */
$("save").onclick = () => {
  const n = (c) => current.sticks.filter((s) => s.cls === c).length;
  savePicture(current.picture, `b${n("b")}_r${n("r")}_k${n("k")}_n${n("n")}${n("?") ? `_q${n("?")}` : ""}`);
};
function jpeg(picture) {
  const cv = new OffscreenCanvas(picture.width, picture.height);
  cv.getContext("2d").drawImage(picture, 0, 0);
  return cv.convertToBlob({ type: "image/jpeg", quality: 0.95 });
}
const localTime = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19);
async function savePicture(picture, name) {
  const blob = await jpeg(picture);
  name += `_${localTime().replace(/\D/g, "")}.jpg`;
  // opened from the iPhone's home screen, a download does nothing: offer the share menu (save, send) instead
  const shared = navigator.standalone === true && { files: [new File([blob], name, { type: blob.type })] };
  if (shared && navigator.canShare && navigator.canShare(shared)) {
    return navigator.share(shared).catch((e) => { if (e.name !== "AbortError") toast("照片没存到，请再按一次"); });
  }
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast(IPHONE ? "照片在「文件」app 的「下载」里" : "照片存在手机的「下载」里");
}

// ---- a wrong count: send the photo and the result --------------------------------------------------
const REPORT = { ok: "已经上传，谢谢", none: "先存在 app 里。\n去「设置」贴上 key 就会上传", offline: "没有网络，先存在 app 里，\n有网络会自己传",
  key: "key 不对或过期了。\n照片先存在 app 里", repo: "这个 key 不能放进 loklok-photos。\n照片先存在 app 里",
  public: "loklok-photos 是公开的，不上传。\n请先改成 Private", busy: "GitHub 现在没空，\n照片先存在 app 里，晚点自己传" };
const asText = (sticks) => sticks.map((s) => [s.cls, s.guess || "", Math.round(s.x), Math.round(s.y), Math.round(s.r)].join()).join(" ");
function reportButton(text) {
  const sent = current.sent === asText(current.sticks);              // corrected since: it may be sent again
  $("report").disabled = !!text || sent;
  $("report").textContent = text || (sent ? (current.sentState === "ok" ? "已上传 ✓" : "等着上传") : "数错了？上传");
}
$("report").onclick = async () => {
  const r = current, v = LokCamera.video, now = asText(r.sticks);
  reportButton("正在上传…");
  let state = "failed";
  try {
    const photo = await jpeg(r.picture);
    r.sent = now;
    ({ state } = await LokReport.add(photo, { version: APP_VERSION, time: localTime(), phone: navigator.userAgent, screen: `${innerWidth}x${innerHeight}`,
      video: `${v.videoWidth}x${v.videoHeight}`, zoom: saved.zoom, light: saved.torch, camera: r.camera, shots: r.shots, used: r.used, ms: Math.round(r.ms), each: r.each,
      pace: LokScanner.pace(), threads: LokScanner.threads(), disc: r.disc, columns: "colour,guess,x,y,r", app: asText(r.first), user: now }));
  } catch (e) { console.error(e); r.sent = null; }
  r.sentState = state;
  toast(REPORT[state] || "没传成，请再按一次", state === "ok" ? 2000 : 4000);
  if (current === r) reportButton();
};
async function fillReport() {
  const has = LokReport.hasKey(), left = await LokReport.waiting().catch(() => 0);
  $("keyBox").hidden = has; $("keyForget").hidden = !has;
  $("reportState").textContent = (has ? "设置好了，可以上传。" : "还没设置。要先贴上 key。") + (left ? `\n${left} 张在 app 里等着上传。` : "");
}
$("keyLink").href = "https://github.com/settings/personal-access-tokens/new?name=loklok-photos&description=LokLok+Scan+photos&expires_in=366&contents=write";
$("keySave").onclick = async () => {
  $("keySave").disabled = true;
  const state = await LokReport.setKey($("key").value).catch(() => "busy");
  $("keySave").disabled = false;
  if (state !== "ok") return toast({ form: "这不像 key。\n要用 github_pat_ 开头的那种", key: "GitHub 说这个 key 不对", repo: "这个 key 打不开 loklok-photos。\n拿 key 时要选这个 repo",
    public: REPORT.public, offline: "没有网络，请再试" }[state] || "GitHub 现在没空，请再试", 4000);
  $("key").value = "";
  toast("key 可以用");
  await LokReport.flush().catch((e) => console.error(e));
  fillReport();
};
$("keyForget").onclick = () => { LokReport.forget(); fillReport(); toast("key 删掉了"); };
const sendWaiting = () => LokReport.flush().catch((e) => console.error(e));
window.addEventListener("online", sendWaiting);

// ---- settings ----------------------------------------------------------------------------------
$("openSettings").onclick = () => { show("settings"); fillSettings(); };
$("closeSettings").onclick = backToCamera;
function fillSettings() {
  $("prices").replaceChildren(...COLOURS.map((c) => {
    const l = document.createElement("label"), dot = document.createElement("i"), i = document.createElement("input");
    dot.className = `dot c-${c}`;
    i.type = "text"; i.inputMode = "decimal"; i.value = rm(saved.prices[c]); i.id = `price-${c}`;
    i.onfocus = () => i.select();
    i.onchange = () => {
      const v = Number(i.value.replace(",", "."));
      if (i.value.trim() && Number.isFinite(v) && v >= 0 && v < 1000) { saved.prices[c] = Math.round(v * 100) / 100; remember(); }
      else toast("价钱不对，没有改");
      i.value = rm(saved.prices[c]);
    };
    l.append(dot, NAME[c], i);
    return l;
  }));
  $("version").textContent = APP_VERSION;
  fillLenses();
  fillReport();
}
async function fillLenses() {
  const all = navigator.mediaDevices ? await LokCamera.list().catch(() => []) : [], i = LokCamera.info;
  $("lenses").replaceChildren(...all.map((d) => {
    const b = document.createElement("button"), small = document.createElement("small");
    small.textContent = d.label; b.append(d.name, small);
    b.classList.toggle("on", !!i && i.deviceId === d.id);
    b.onclick = async () => { saved.lens = d.id; remember(); paused = false; await startCamera(); fillLenses(); };
    return b;
  }));
  const v = LokCamera.video;
  $("device").textContent = [i ? `画面 ${v.videoWidth}×${v.videoHeight}` : "镜头没开",
    i ? (i.hasTorch ? "有灯" : "没有灯") : "", i && i.zoom ? `可放大到 ${+i.zoom.max.toFixed(1)}×` : i ? "不能调倍数" : "",
    `识别线程 ${LokScanner.threads()}`, LokScanner.pace() ? `每张 ${LokScanner.pace()} 毫秒` : "", lastMs ? `上次用时 ${(lastMs / 1000).toFixed(2)} 秒` : ""].filter(Boolean).join(" · ");
}
if (navigator.mediaDevices) navigator.mediaDevices.addEventListener("devicechange", () => { if (page === "settings") fillLenses(); });

// ---- versions -------------------------------------------------------------------------------------
const UPDATE = { saving: "正在存到手机，存好后没网络也能用…", saved: "已经存到手机，没网络也能用。",
  unsaved: "还没存到手机，现在要有网络才能用。连着网络按「检查更新」。",
  ready: "新版本已经下载好，可以更新。", loading: "正在下载新版本…", latest: "已经是最新版本。",
  offline: "没有网络，继续用现在的版本。", failed: "新版本还没下载成功，继续用现在的版本，等一下再试。" };
let used = false;                             // true once the user did something: then never switch by itself
window.addEventListener("pointerdown", () => { used = true; }, { once: true });
function onUpdate(state) {
  $("updateState").textContent = UPDATE[state];
  $("updateBar").hidden = state !== "ready";
  $("checkUpdate").textContent = state === "ready" ? "马上更新" : "检查更新";
}
$("checkUpdate").onclick = () => { if (!LokUpdates.apply()) { $("updateState").textContent = "正在检查…"; LokUpdates.check(); } };
$("updateNow").onclick = () => LokUpdates.apply();

// ---- start -----------------------------------------------------------------------------------------
history.replaceState(null, "");
$("versionSmall").textContent = `v${APP_VERSION}`;
startCamera();
LokScanner.start().then(() => { engine = true; ready(); LokScanner.warmUp().catch((e) => console.error(e)); }, (e) => { console.error(e); stopWith("识别程序没有载入。\n请连上网络，再打开一次。"); });
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
sendWaiting();
LokUpdates.start(onUpdate).then(() => {
  if (LokUpdates.waiting() && !used) return LokUpdates.apply();      // downloaded last time: switch before work begins
  LokUpdates.check();
}).catch((e) => console.error(e));
