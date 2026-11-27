'use strict';
const $ = id => document.getElementById(id);
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- idioma ---------------- */
let lang = store.get('tr_lang') || ((navigator.language || '').startsWith('es') ? 'es' : 'en');
const t = k => (I18N[lang] && I18N[lang][k]) || I18N.en[k] || k;
function applyI18n() {
  document.documentElement.lang = lang; $('lang').value = lang;
  document.querySelectorAll('[data-i]').forEach(e => { e.textContent = t(e.dataset.i); });
  document.querySelectorAll('[data-ph]').forEach(e => { e.placeholder = t(e.dataset.ph); });
  updateRecUi();
}
$('lang').onchange = () => { lang = $('lang').value; store.set('tr_lang', lang); applyI18n(); };

/* ---------------- pantallas ---------------- */
const SCREENS = ['request', 'pending', 'rejected', 'profile', 'guide', 'check', 'rec', 'send', 'done'];
function show(name) { SCREENS.forEach(s => { $('s-' + s).hidden = s !== name; }); window.scrollTo(0, 0); }

/* ---------------- API ---------------- */
let token = store.get('tr_token');
async function api(path, { method = 'GET', body, auth = true } = {}) {
  const r = await fetch('/api/' + path, {
    method, headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; throw e; }
  return j;
}

/* ---------------- 1-2. acceso ---------------- */
const session = { me: null, profile: {}, consentAt: null };
async function boot() {
  applyI18n();
  const k = new URLSearchParams(location.search).get('k');
  if (k) { token = k; store.set('tr_token', k); history.replaceState(null, '', location.pathname); }
  if (token) {
    try { session.me = await api('me'); return toProfile(); }
    catch (e) { if (e.status === 401) { token = null; store.set('tr_token', null); } else { return show('request'); } }
  }
  const req = JSON.parse(store.get('tr_req') || 'null');
  if (req) { show('pending'); return pollStatus(); }
  show('request');
}

$('f-request').onsubmit = async ev => {
  ev.preventDefault(); $('r-err').textContent = '';
  try {
    const r = await api('request', { method: 'POST', auth: false, body: { name: $('r-name').value, email: $('r-email').value, lang } });
    store.set('tr_req', JSON.stringify({ id: r.id, secret: r.secret }));
    show('pending'); pollStatus();
  } catch (e) { $('r-err').textContent = e.status === 400 ? t('invalid_email') : t('err_generic'); }
};

let polling = false;
async function pollStatus() {
  if (polling) return; polling = true;
  try {
    while (!$('s-pending').hidden) {
      const req = JSON.parse(store.get('tr_req') || 'null'); if (!req) break;
      try {
        const s = await api(`request/status?id=${encodeURIComponent(req.id)}&secret=${encodeURIComponent(req.secret)}`, { auth: false });
        if (s.status === 'approved' && s.token) { token = s.token; store.set('tr_token', token); store.set('tr_req', null); session.me = await api('me'); return toProfile(); }
        if (s.status === 'rejected' || s.status === 'revoked') { store.set('tr_req', null); return show('rejected'); }
        if (s.status === 'approved' && !s.token) { store.set('tr_req', null); return show('request'); }   // token ya entregado antes
      } catch { /* reintenta */ }
      await sleep(8000);
    }
  } finally { polling = false; }
}
$('b-recheck').onclick = () => { polling = false; pollStatus(); };

/* ---------------- 3. datos ---------------- */
function toProfile() {
  $('p-name').value = session.me.name;
  $('p-lang').value = ['en', 'es'].includes(lang) ? lang : 'en';
  show('profile');
}
$('f-profile').onsubmit = ev => {
  ev.preventDefault();
  const title = $('p-title').value.trim();
  if (!title) { $('p-err').textContent = t('need_title'); return; }
  session.profile = { title, area: $('p-area').value.trim(), narrationLang: $('p-lang').value };
  show('guide');
};

/* ---------------- 4. guía ---------------- */
$('g-back').onclick = () => show('profile');
$('g-next').onclick = () => {
  if (!$('g-consent').checked) { $('g-err').textContent = t('need_consent'); return; }
  $('g-err').textContent = ''; session.consentAt = new Date().toISOString(); toCheck();
};

/* ---------------- 5. equipo ---------------- */
const media = { cam: null, mic: null, screen: null, audioCtx: null, analyser: null, raf: 0 };
async function toCheck() {
  show('check'); $('c-err').textContent = ''; $('c-note').textContent = '';
  await startDevices();
}
async function startDevices() {
  stopDevices(false);
  const wantCam = $('c-cam').checked;
  try { media.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch { media.mic = null; $('c-note').textContent = t('mic_missing'); }
  if (wantCam) {
    try {
      media.cam = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
      $('c-video').srcObject = media.cam; await $('c-video').play();
    } catch { media.cam = null; $('c-note').textContent = t('camera_missing'); }
  } else { $('c-video').srcObject = null; }
  if (media.mic) startMeter();
}
function startMeter() {
  media.audioCtx = new AudioContext();
  media.analyser = media.audioCtx.createAnalyser(); media.analyser.fftSize = 256;
  media.audioCtx.createMediaStreamSource(media.mic).connect(media.analyser);
  const buf = new Uint8Array(128);
  const tick = () => {
    media.analyser.getByteTimeDomainData(buf);
    let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v - 128));
    $('c-meter').style.width = Math.min(100, p / 128 * 150) + '%'; media.raf = requestAnimationFrame(tick);
  };
  tick();
}
function stopDevices(all = true) {
  cancelAnimationFrame(media.raf); media.audioCtx?.close(); media.audioCtx = null;
  media.cam?.getTracks().forEach(x => x.stop()); media.mic?.getTracks().forEach(x => x.stop()); media.cam = media.mic = null;
  if (all) { media.screen?.getTracks().forEach(x => x.stop()); media.screen = null; }
}
$('c-cam').onchange = () => startDevices();
document.addEventListener('pointerdown', () => media.audioCtx?.state === 'suspended' && media.audioCtx.resume(), true);

$('c-share').onclick = async () => {
  $('c-err').textContent = '';
  try {
    let s;
    try { s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true }); }
    catch (e) { if (e.name === 'NotAllowedError' || e.name === 'AbortError') throw e; s = await navigator.mediaDevices.getDisplayMedia({ video: true }); }
    media.screen?.getTracks().forEach(x => x.stop());
    media.screen = s;
    s.getVideoTracks()[0].addEventListener('ended', () => { if (rec.active) stopRecording(); else { media.screen = null; $('c-start').disabled = true; $('c-share').textContent = t('share_btn'); } });
    $('c-start').disabled = false; $('c-share').textContent = '✓ ' + t('shared_ok') + ' — ' + t('share_again');
  } catch (e) { $('c-err').textContent = t('err_share'); }
};

/* ---------------- subida por trozos (Drive resumable) ---------------- */
const Q = 256 * 1024, MIN = 4 * 1024 * 1024, MAXC = 16 * 1024 * 1024;
class ChunkUploader {
  constructor(url) { this.url = url; this.sent = 0; this.pending = new Blob([]); this.chain = Promise.resolve(); }
  push(blob) { this.pending = new Blob([this.pending, blob]); this.chain = this.chain.then(() => this._drain()).catch(() => {}); }
  async _drain() {
    while (this.pending.size >= MIN) {
      const n = Math.min(Math.floor(this.pending.size / Q) * Q, MAXC);
      await this._put(this.pending.slice(0, n), `bytes ${this.sent}-${this.sent + n - 1}/*`);
      this.pending = this.pending.slice(n); this.sent += n;
    }
  }
  async finish() {
    await this.chain; await this._drain();
    const total = this.sent + this.pending.size; if (!total) return 0;
    await this._put(this.pending, this.pending.size ? `bytes ${this.sent}-${total - 1}/${total}` : `bytes */${total}`);
    this.sent = total; this.pending = new Blob([]); return total;
  }
  async _put(body, range) {
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(this.url, { method: 'PUT', headers: { 'Content-Range': range }, body });
        if (r.status === 308 || r.ok) return;
        throw new Error('HTTP ' + r.status);
      } catch (e) { if (i >= 5) throw e; await sleep(1000 * 2 ** i); }
    }
  }
  get uploaded() { return this.sent; }
}

/* ---------------- 6. grabación ---------------- */
const rec = { active: false, paused: false, id: null, recs: [], ups: {}, t0: 0, acc: 0, pauses: [], pauseAt: 0, timer: 0, pip: null, startedAt: null, stopping: false };
const pickMime = kind => {
  const list = kind === 'audio' ? ['audio/webm;codecs=opus', 'audio/webm'] : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  return list.find(m => MediaRecorder.isTypeSupported(m)) || '';
};
const fmt = ms => { const s = Math.floor(ms / 1000); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const elapsed = () => rec.acc + (rec.paused || !rec.t0 ? 0 : performance.now() - rec.t0);

$('c-start').onclick = async () => {
  $('c-start').disabled = true; $('c-start').textContent = t('starting'); $('c-err').textContent = '';
  await openPip();                                   // debe ir primero: necesita el gesto del clic
  try {
    const camStream = media.cam ? new MediaStream([...media.cam.getVideoTracks(), ...(media.mic ? media.mic.getAudioTracks() : [])])
      : media.mic ? new MediaStream(media.mic.getAudioTracks()) : null;
    const camKind = media.cam ? 'video' : 'audio';
    const plan = [{ kind: 'screen', stream: new MediaStream(media.screen.getTracks()), mime: pickMime('video'), bps: 8_000_000 }];
    if (camStream) plan.push({ kind: 'camera', stream: camStream, mime: pickMime(camKind), bps: 4_000_000 });
    const up = await api('uploads', { method: 'POST', body: {
      title: session.profile.title, area: session.profile.area, narrationLang: session.profile.narrationLang, uiLang: lang,
      files: plan.map(p => ({ kind: p.kind, mime: (p.mime || 'video/webm').split(';')[0] })) } });
    rec.id = up.id; rec.recs = []; rec.ups = {};
    for (const p of plan) {
      const u = new ChunkUploader(up.files.find(f => f.kind === p.kind).uploadUrl); rec.ups[p.kind] = u;
      const r = new MediaRecorder(p.stream, { mimeType: p.mime || undefined, videoBitsPerSecond: p.bps });
      r.ondataavailable = e => e.data.size && u.push(e.data);
      r.stopped = new Promise(res => { r.onstop = res; });
      rec.recs.push({ kind: p.kind, r, mime: r.mimeType });
    }
    show('rec'); $('r-live').hidden = true; $('r-count').hidden = false;
    for (let i = 3; i > 0; i--) { $('r-count').textContent = i; await sleep(1000); }
    $('r-count').hidden = true; $('r-live').hidden = false;
    rec.startedAt = new Date().toISOString(); rec.acc = 0; rec.pauses = []; rec.paused = false; rec.stopping = false;
    rec.recs.forEach(x => x.r.start(2000)); rec.t0 = performance.now(); rec.active = true;
    rec.timer = setInterval(updateRecUi, 500); updateRecUi();
  } catch (e) {
    rec.pip?.close(); rec.pip = null; show('check'); $('c-start').disabled = false; $('c-start').textContent = t('start_btn');
    $('c-err').textContent = t('err_generic') + ' (' + e.message + ')';
  }
};
$('r-pause').onclick = () => togglePause();
$('r-stop').onclick = () => stopRecording();

function togglePause() {
  if (!rec.active) return;
  if (!rec.paused) { rec.recs.forEach(x => x.r.pause()); rec.acc += performance.now() - rec.t0; rec.paused = true; rec.pauseAt = performance.now(); rec.pauseStartMs = rec.acc; }
  else { rec.recs.forEach(x => x.r.resume()); rec.pauses.push({ atMs: Math.round(rec.pauseStartMs), durationMs: Math.round(performance.now() - rec.pauseAt) }); rec.t0 = performance.now(); rec.paused = false; }
  updateRecUi();
}
async function stopRecording() {
  if (!rec.active || rec.stopping) return; rec.stopping = true;
  const dur = Math.round(elapsed()); rec.durationMs = dur;
  if (rec.paused) { rec.pauses.push({ atMs: Math.round(rec.pauseStartMs), durationMs: Math.round(performance.now() - rec.pauseAt) }); }
  clearInterval(rec.timer);
  rec.recs.forEach(x => x.r.state !== 'inactive' && x.r.stop());
  await Promise.all(rec.recs.map(x => x.r.stopped));
  rec.active = false;
  media.screen?.getTracks().forEach(x => x.stop()); media.cam?.getTracks().forEach(x => x.stop()); media.mic?.getTracks().forEach(x => x.stop());
  pipMessage(t('stop_done'));
  $('x-err').textContent = ''; $('x-bar').hidden = true; $('x-btns').hidden = false; $('x-text').hidden = false;
  show('send');
}
function updateRecUi() {
  const up = Object.values(rec.ups).reduce((a, u) => a + u.uploaded, 0);
  $('r-saved').textContent = (up / 1048576).toFixed(0) + ' MB';
  $('r-state').textContent = rec.paused ? t('paused') : t('recording');
  $('rec-card').classList.toggle('paused', rec.paused);
  $('r-timer').textContent = fmt(elapsed());
  $('r-pause').textContent = '⏸ ' + (rec.paused ? t('resume') : t('pause')); $('r-stop').textContent = '■ ' + t('stop');
  $('r-hint').textContent = rec.pip ? t('rec_hint') : t('rec_hint_nopip');
  if (rec.pip && rec.pipEls) {
    rec.pipEls.st.textContent = (rec.paused ? '⏸ ' : '● ') + (rec.paused ? t('paused') : t('recording'));
    rec.pipEls.tm.textContent = fmt(elapsed());
    rec.pipEls.pp.textContent = rec.paused ? '▶ ' + t('resume') : '⏸ ' + t('pause'); rec.pipEls.sp.textContent = '■ ' + t('stop');
  }
}

/* ---- ventana flotante (Document Picture-in-Picture: Edge/Chrome) ---- */
async function openPip() {
  if (!('documentPictureInPicture' in window)) return;
  try {
    const w = await documentPictureInPicture.requestWindow({ width: 300, height: 150 });
    const d = w.document;
    d.head.innerHTML = '<style>body{margin:0;padding:12px;font:15px system-ui,sans-serif;background:#10162a;color:#fff;display:flex;flex-direction:column;gap:8px}#st{font-weight:700}#tm{font-size:30px;font-weight:700;font-variant-numeric:tabular-nums}.r{display:flex;gap:8px}button{flex:1;padding:10px;border-radius:8px;border:0;font:600 14px system-ui;cursor:pointer}#sp{background:#e5484d;color:#fff}</style>';
    d.body.innerHTML = '<div id="st"></div><div id="tm">00:00</div><div class="r"><button id="pp"></button><button id="sp"></button></div>';
    rec.pipEls = { st: d.getElementById('st'), tm: d.getElementById('tm'), pp: d.getElementById('pp'), sp: d.getElementById('sp') };
    rec.pipEls.pp.onclick = togglePause; rec.pipEls.sp.onclick = stopRecording;
    w.addEventListener('pagehide', () => { rec.pip = null; rec.pipEls = null; });
    rec.pip = w; updateRecUi();
  } catch { rec.pip = null; }
}
function pipMessage(text) {
  if (!rec.pip) return;
  const d = rec.pip.document; d.body.innerHTML = '<div style="font-weight:700"></div><button id="go" style="padding:10px;border-radius:8px;border:0;background:#0875E1;color:#fff;font:600 14px system-ui;cursor:pointer"></button>';
  d.body.firstChild.textContent = text; d.getElementById('go').textContent = t('go_form'); d.getElementById('go').onclick = () => { window.focus(); rec.pip?.close(); };
}

/* ---------------- 7. enviar / descartar ---------------- */
$('x-send').onclick = async () => {
  $('x-err').textContent = ''; $('x-btns').hidden = true; $('x-bar').hidden = false; $('x-text').textContent = t('uploading');
  const bar = $('x-bar'), total = rec.recs.reduce((a, x) => a + rec.ups[x.kind].pending.size + rec.ups[x.kind].sent, 0) || 1;
  const prog = setInterval(() => { bar.max = total; bar.value = Object.values(rec.ups).reduce((a, u) => a + u.sent, 0); }, 300);
  try {
    const files = [];
    for (const x of rec.recs) files.push({ kind: x.kind, mime: x.mime, bytes: await rec.ups[x.kind].finish() });
    await api(`uploads/${rec.id}/finish`, { method: 'POST', body: { durationMs: rec.durationMs, pauses: rec.pauses, files, consentAcceptedAt: session.consentAt } });
    rec.pip?.close();
    finish('done_title', 'done_text');
  } catch (e) {
    $('x-err').textContent = t('upload_failed'); $('x-btns').hidden = false; $('x-send').textContent = t('retry'); $('x-text').textContent = t('send_text');
  } finally { clearInterval(prog); }
};
$('x-discard').onclick = async () => {
  try { await api(`uploads/${rec.id}/discard`, { method: 'POST' }); } catch {}
  rec.pip?.close(); finish('discarded_title', 'discarded_text');
};
function finish(titleKey, textKey) {
  rec.ups = {}; rec.recs = []; rec.id = null;
  $('d-title').textContent = t(titleKey); $('d-text').textContent = t(textKey); $('d-title').dataset.i = titleKey; $('d-text').dataset.i = textKey; show('done');
}
$('d-again').onclick = () => { $('p-title').value = ''; $('g-consent').checked = false; $('c-start').textContent = t('start_btn'); toProfile(); };

window.addEventListener('beforeunload', e => { if (rec.id) { e.preventDefault(); e.returnValue = t('leave_warn'); } });
boot();
