import { actions, messages, missions } from "./text.mjs";
import { Sound } from "./sound.mjs?v=vale2";

const $ = id => document.getElementById(id);
const canvas = $("game");
const stage = $("stage");
const portrait = matchMedia("(orientation: portrait)");
const handheld = matchMedia("(pointer: coarse)");
const fullTarget = [stage, document.documentElement].find(element =>
  element?.requestFullscreen || element?.webkitRequestFullscreen);
const requestFull = fullTarget?.requestFullscreen ?? fullTarget?.webkitRequestFullscreen;
const fullscreenElement = () => document.fullscreenElement ?? document.webkitFullscreenElement;
const needsLandscape = () => handheld.matches && portrait.matches;
const sound = new Sound();
const keys = new Set();
const look = [0, 0];
let native, frameTime, paused = true, running = false, pending = 0, prior = 0;
let mover = null, viewer = null, shield = null, saved = load("vale-save", 0);
let objectiveAction = 0, flasks = 0, shownMessage = 0, gameState = 0;
let touchSize = load("vale-control-size", 100);
let availableWidth = 0, availableHeight = 0;
let fullscreenUnavailable = !requestFull;
let startWhenLandscape = false;
let orientationLockRequested = false;

function load(key, fallback) {
  try { return Number(localStorage.getItem(key) ?? fallback) || fallback; }
  catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, String(value)); } catch {}
}
function settings() {
  sound.music = $("music").checked;
  sound.effects = $("sfx").checked;

  touchSize = Math.max(85, Math.min(130, Number($("size").value) || 100));
  $("stage").style.setProperty("--scale", touchSize / 100);
  save("vale-control-size", touchSize);
  native?._vale_settings($("resolution").selectedIndex, +$("snap").checked, +$("dither").checked);
}
$("size").value = touchSize;
$("settings").addEventListener("change", event => {
  if (event.target.id === "music" || event.target.id === "sfx") sound.unlock();
  settings();
  syncView();
});
$("size").addEventListener("input", settings);
settings();

async function get(url, type, startup) {
  for (let attempt = 0; ; attempt++) {
    const request = new AbortController();
    const abort = () => request.abort();
    startup.addEventListener("abort", abort, { once:true });
    const timeout = setTimeout(abort, 20000);
    try {
      if (startup.aborted) throw Error("Loading stopped");
      const response = await fetch(new URL(url, import.meta.url), {
        signal: request.signal,
        cache: attempt ? "reload" : "default"
      });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      return await response[type]();
    } catch (error) {
      if (startup.aborted) throw error;
      if (attempt) throw Error(`Couldn't download ${url}. Check your connection and try again.`, { cause:error });
    } finally {
      clearTimeout(timeout);
      startup.removeEventListener("abort", abort);
    }
  }
}
async function packed(names, signal, onPart) {
  const parts = await Promise.all(names.map(async part => {
    const ascii = atob(await get(part, "text", signal));
    const bytes = new Uint8Array(ascii.length);
    for (let i = 0; i < ascii.length; i++) bytes[i] = ascii.charCodeAt(i);
    onPart();
    return bytes;
  }));
  return new Blob(parts);
}
async function downloadGame(signal) {
  const [engine, wasmParts, assetParts] = await Promise.all([
    import("./engine.mjs"), get("engine.wasm.json", "json", signal), get("assets.gz.json", "json", signal)
  ]);
  let ready = 0;
  const total = wasmParts.length + assetParts.length;
  const onPart = () => {
    if (!signal.aborted) {
      $("status").textContent = `Downloading the Vale… ${Math.round(++ready / total * 100)}%`;
    }
  };
  const [wasm, archive] = await Promise.all([
    packed(wasmParts, signal, onPart), packed(assetParts, signal, onPart)
  ]);
  $("status").textContent = "Opening the Vale…";
  const [wasmBinary, raw] = await Promise.all([
    wasm.arrayBuffer(),
    new Response(archive.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
  ]);
  return [engine.default, wasmBinary, raw];
}
async function bootstrap() {
  const startup = new AbortController();
  const signal = startup.signal;
  let timeout;
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(Error(
      "The download took too long. Check your connection and try again."
    )), 60000);
  });
  let factory, wasmBinary, raw;
  try {
    [factory, wasmBinary, raw] = await Promise.race([downloadGame(startup.signal), deadline]);
  } finally {
    clearTimeout(timeout);
    startup.abort();
  }

  native = await factory({ canvas, wasmBinary });
  native.FS.mkdirTree("/game");
  const view = new DataView(raw);
  const decoder = new TextDecoder();
  const clips = [];
  for (let cursor = 0; cursor < raw.byteLength;) {
    const nameSize = view.getUint16(cursor, true);
    const size = view.getUint32(cursor + 2, true);
    cursor += 6;
    const name = decoder.decode(new Uint8Array(raw, cursor, nameSize));
    cursor += nameSize;
    const content = new Uint8Array(raw, cursor, size);
    cursor += size;
    if (name.startsWith("audio/")) clips.push([name.slice(6, -4), content]);
    else {
      const path = "/game/" + name;
      native.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
      native.FS.writeFile(path, content);
    }
  }
  if (!native._vale_start(saved >>> 0)) throw Error("WebGL 2 could not start on this device.");
  availableWidth = availableHeight = 0;
  resize();
  settings();
  // Audio decoding can be slow on phones. The first frame can draw while it runs.
  setTimeout(() => {
    for (const [name, data] of clips) {
      sound.decode(name, data).catch(error => console.warn(`Couldn't load audio ${name}`, error));
    }
  }, 0);
}

function resize() {
  const w = Math.max(1, canvas.clientWidth);
  const h = Math.max(1, canvas.clientHeight);
  const scaleForBudget = Math.sqrt((2560 * 1440) / (w * h));
  const ratio = Math.min(devicePixelRatio || 1, scaleForBudget);
  const width = Math.round(w * ratio);
  const height = Math.round(h * ratio);
  if (availableWidth === width && availableHeight === height) return;
  availableWidth = width;
  availableHeight = height;
  canvas.width = width;
  canvas.height = height;
  const aspect = 16 / 9;
  const fit = Math.abs(w / h - aspect) >= .03;
  stage.style.setProperty("--side", (fit ? Math.max(0, (w - h * aspect) / 2) : 0) + "px");
  stage.style.setProperty("--top", (fit ? Math.max(0, (h - w / aspect) / 2) : 0) + "px");
  native?._vale_resize(width, height);
}
new ResizeObserver(resize).observe(canvas);

function clearControls() {
  keys.clear();
  look[0] = look[1] = 0;
  mover = viewer = shield = null;
  $("stick").hidden = true;
  pending = 0;
}

function showPanel(status, button, allowSettings) {
  clearControls();
  paused = true;
  if (prior) sound.ambience(prior, false);
  $("controls").hidden = true;
  $("panel").hidden = false;
  $("status").textContent = status;
  $("play").textContent = button;
  $("settings").hidden = !allowSettings;
}
function pause() {
  if (!running || paused) return;
  showPanel("Paused", "Resume", true);
  if (document.pointerLockElement) document.exitPointerLock();
}
function syncView() {
  $("rotate-hint").hidden = !needsLandscape();
  $("fullscreen").hidden = !requestFull || Boolean(fullscreenElement());
  $("view-status").hidden = !fullscreenUnavailable || !handheld.matches || Boolean(fullscreenElement());
  $("view-status").textContent = "Fullscreen depends on your browser. Turn your phone sideways to use the full game view.";
  $("enable-audio").hidden = !sound.needsGesture();
  resize();
  if (needsLandscape() && running && !paused) pause();
  if (!needsLandscape() && startWhenLandscape) resume();
}
function lockLandscape() {
  if (!fullscreenElement()) orientationLockRequested = false;
  if (!handheld.matches || !fullscreenElement() || orientationLockRequested || !screen.orientation?.lock) return;
  orientationLockRequested = true;
  screen.orientation.lock("landscape").catch(() => {});
}
async function enterFullscreen() {
  if (requestFull && !fullscreenElement()) {
    try {
      await requestFull.call(fullTarget);
      fullscreenUnavailable = false;
    } catch {
      fullscreenUnavailable = true;
    }
  }
  lockLandscape();
  syncView();
}
function resume() {
  if (needsLandscape()) {
    showPanel("Landscape mode", "Resume", !startWhenLandscape);
    syncView();
    return;
  }
  startWhenLandscape = false;
  paused = false;
  $("panel").hidden = true;
  $("controls").hidden = false;
  $("hud").hidden = false;
  frameTime = undefined;
  syncView();
}
$("play").addEventListener("click", async () => {
  sound.unlock();
  void enterFullscreen();
  if (running) {
    if (needsLandscape()) { syncView(); return; }
    if (gameState !== 0) native._vale_reset();
    resume();
    return;
  }
  $("play").disabled = true;
  $("status").textContent = "Loading the Vale…";
  try {
    await bootstrap();
    running = true;
    startWhenLandscape = true;
    resume();
    requestAnimationFrame(tick);
  } catch (error) {
    console.error(error);
    native = undefined;
    $("status").textContent = error instanceof Error ? error.message : "Couldn't open the Vale. Try again.";
    $("play").textContent = "Try again";
  } finally { $("play").disabled = false; }
});
$("pause").addEventListener("click", pause);
$("restart").addEventListener("click", () => { native._vale_reset(); resume(); });
$("fullscreen").addEventListener("click", () => { sound.unlock(); void enterFullscreen(); });
$("enable-audio").addEventListener("click", () => { sound.unlock(); syncView(); });
sound.onStateChange = syncView;
portrait.addEventListener("change", syncView);
handheld.addEventListener("change", syncView);
for (const name of ["fullscreenchange", "webkitfullscreenchange"]) {
  document.addEventListener(name, () => { lockLandscape(); syncView(); });
}
window.addEventListener("resize", syncView);
window.addEventListener("blur", pause);
syncView();
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
canvas.addEventListener("webglcontextlost", event => {
  event.preventDefault();
  pause();
  $("status").textContent = "Graphics context lost. Reload this page to continue from your saved progress.";
  $("play").disabled = true;
  $("settings").hidden = true;
});

const length = (x, y) => Math.hypot(x, y);
function tick(time) {
  requestAnimationFrame(tick);
  const dt = frameTime === undefined ? 1 / 60 : Math.min(.05, (time - frameTime) / 1000);
  frameTime = time;
  if (paused) {
    if (prior) sound.ambience(prior, false);
    return;
  }
  const x = (mover?.x || 0) + +keys.has("KeyD") - +keys.has("KeyA");
  const y = (mover?.y || 0) + +keys.has("KeyW") - +keys.has("KeyS");
  const moveScale = Math.max(1, length(x, y));
  const flags = native._vale_step(dt, x / moveScale, y / moveScale, look[0], look[1],
    pending | ((shield && !shield.used || keys.has("KeyF")) ? 2 : 0) |
    ((keys.has("ShiftLeft") || keys.has("ShiftRight") || mover?.y > .94) ? 4 : 0));
  look[0] = look[1] = pending = 0;
  const hud = native.HEAPF32.subarray(native._vale_hud() >> 2, (native._vale_hud() >> 2) + 35);
  prior = hud;
  if (hud[28] !== saved) { saved = hud[28]; save("vale-save", saved); }
  updateHud(hud);
  sound.events(flags);
  sound.ambience(hud, true);
}
function updateHud(hud) {
  const mission = hud[18], angle = hud[22];
  const arrow = Math.abs(angle) < .40 ? "↑" : Math.abs(angle) > 2.5 ? "↓" : angle > 0 ? "←" : "→";
  const progress = mission === 1 ? ` (${hud[19]}/${hud[20]})` : "";
  $("objective").textContent = (missions[mission] || "REALM CLEANSED") + progress +
    (mission === 4 ? "" : ` · ${arrow} ${Math.round(hud[21])} m`);
  $("health").max = hud[1];
  $("health").value = hud[0];
  $("health").hidden = hud[0] === hud[1] && hud[29] < .10;
  $("boss").hidden = hud[23] < 0;
  $("boss-health").value = Math.max(0, hud[23]);
  $("boss-name").textContent = hud[24] === 4 ? "Blood Witch Matriarch" : "Arch-Wizard Malakor";
  objectiveAction = hud[26];
  flasks = hud[16];
  const action = actions[objectiveAction] || (hud[0] < hud[1] && flasks ? `HEAL · ${flasks}` : "");
  $("action").textContent = action;
  $("action").hidden = !action;
  $("attack").dataset.busy = $("guard").dataset.busy = String(!hud[34]);
  if (hud[27] !== shownMessage) {
    shownMessage = hud[27];
    const message = messages[shownMessage];
    $("message").hidden = !message;
    if (message) [$("message-title").textContent, $("message-detail").textContent] = message;
  }
  gameState = hud[11];
  if (gameState !== 0) showPanel(gameState === 2 ? "The Vale claims another traveler." : "The realm is cleansed.",
    gameState === 2 ? "Return to refuge" : "Begin again", false);
}

window.addEventListener("keydown", event => {
  if (event.code === "Escape") { if (!paused) pause(); return; }
  if (paused) return;
  keys.add(event.code);
  const commands = { Space: 8, KeyQ: 16, KeyH: 32, KeyE: 64 };
  if (commands[event.code]) {
    event.preventDefault();
    if (!event.repeat) pending |= commands[event.code];
  }
});
window.addEventListener("keyup", event => keys.delete(event.code));
canvas.addEventListener("contextmenu", event => event.preventDefault());
canvas.addEventListener("pointerdown", event => {
  if (paused) return;
  event.preventDefault();
  if (event.pointerType === "mouse") {
    if (document.pointerLockElement === canvas) {
      if (event.button === 0) pending |= 1;
      if (event.button === 2) keys.add("KeyF");
    } else canvas.requestPointerLock?.()?.catch?.(() => {});
    return;
  }
  const point = { id:event.pointerId, sx:event.clientX, sy:event.clientY, x:0, y:0 };
  if (event.clientX < innerWidth * .46 && event.clientY > innerHeight * .31 && !mover) {
    mover = point;
    $("stick").style.left = event.clientX + "px";
    $("stick").style.top = event.clientY + "px";
    $("stick").firstElementChild.style.transform = "translate(0px,0px)";
    $("stick").hidden = false;
  } else if (!viewer) viewer = point;
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", event => {
  if (paused || event.pointerType === "mouse") return;
  const factor = 2.65 / Math.max(canvas.clientHeight, 360);
  if (mover?.id === event.pointerId) {
    const radius = 48 * touchSize / 100;
    const dx = event.clientX - mover.sx, dy = event.clientY - mover.sy;
    const d = length(dx, dy);
    const amount = Math.max(0, (Math.min(1, d / radius) - .08) / .92);
    mover.x = d ? dx / d * amount : 0;
    mover.y = d ? -dy / d * amount : 0;
    $("stick").firstElementChild.style.transform = `translate(${mover.x * 31}px,${-mover.y * 31}px)`;
  } else if (viewer?.id === event.pointerId) {
    look[0] += (event.clientX - viewer.sx) * factor;
    look[1] += (event.clientY - viewer.sy) * factor;
    viewer.sx = event.clientX;
    viewer.sy = event.clientY;
  }
});
document.addEventListener("mousemove", event => {
  if (!paused && document.pointerLockElement === canvas) {
    look[0] += event.movementX * .0028;
    look[1] += event.movementY * .0028;
  }
});
document.addEventListener("pointerlockchange", () => {
  if (document.pointerLockElement !== canvas) keys.delete("KeyF");
});
for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
  canvas.addEventListener(type, event => {
    if (mover?.id === event.pointerId) { mover = null; $("stick").hidden = true; }
    if (viewer?.id === event.pointerId) viewer = null;
  });
}
window.addEventListener("pointerup", event => { if (event.pointerType === "mouse" && event.button === 2) keys.delete("KeyF"); });
function press(id, fn) {
  const button = $(id);
  button.addEventListener("pointerdown", event => {
    if (!paused && event.button === 0) { event.preventDefault(); fn(event); }
  });
  button.addEventListener("click", event => { if (!paused && event.detail === 0) fn(event); });
}
press("attack", () => { pending |= 1; });
press("action", () => { pending |= objectiveAction ? 64 : 32; });
const guard = $("guard");
guard.addEventListener("pointerdown", event => {
  if (paused || shield) return;
  event.preventDefault();
  shield = { id:event.pointerId, x:event.clientX, y:event.clientY, used:false };
  guard.setPointerCapture(event.pointerId);
});
guard.addEventListener("pointermove", event => {
  if (shield?.id !== event.pointerId || shield.used) return;
  const dx = event.clientX - shield.x, dy = event.clientY - shield.y;
  if (length(dx, dy) < 30 * touchSize / 100) return;
  shield.used = true;
  pending |= dy < -Math.abs(dx) ? 8 : 16;
});
for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
  guard.addEventListener(type, event => { if (shield?.id === event.pointerId) shield = null; });
}
