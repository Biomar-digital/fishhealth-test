import { json, HttpError, randomToken, sha256, safeEqual, slug, clean, now } from '../../src/lib/util.js';
import { createFolder, startResumable, uploadSmallFile, trashFolder, folderUrl, isMock } from '../../src/lib/drive.js';

const mockState = new Map();   // solo STORAGE_MODE=mock: bytes recibidos por sesión

export async function onRequest({ request, env }) {
  try {
    const url = new URL(request.url);
    const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
    const m = request.method, [a, b, c] = parts;

    if (a === 'request' && !b && m === 'POST') return requestAccess(request, env);
    if (a === 'request' && b === 'status' && m === 'GET') return requestStatus(url, env);

    if (a === 'admin') { await requireAdmin(request, env); return adminRoutes(request, env, parts.slice(1)); }

    if (a === '_mock' && isMock(env)) return mockRoutes(request, parts.slice(1));

    const worker = await requireWorker(request, env);
    if (a === 'me' && m === 'GET') return json({ name: worker.name, email: worker.email });
    if (a === 'uploads' && !b && m === 'POST') return createUpload(request, env, worker, url.origin);
    if (a === 'uploads' && b && c === 'finish' && m === 'POST') return finishUpload(request, env, worker, b);
    if (a === 'uploads' && b && c === 'discard' && m === 'POST') return discardUpload(env, worker, b);
    throw new HttpError(404, 'Not found');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e); return json({ error: 'Server error' }, 500);
  }
}

/* ---------------- acceso de trabajadores ---------------- */
async function requestAccess(request, env) {
  const b = await request.json().catch(() => ({}));
  const name = clean(b.name, 100), email = clean(b.email, 200).toLowerCase();
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Invalid name or email');
  const secret = randomToken(), hash = await sha256(secret), lang = b.lang === 'es' ? 'es' : 'en';
  const ex = await env.DB.prepare("SELECT id FROM workers WHERE email=? AND status='pending'").bind(email).first();
  let id;
  if (ex) {
    id = ex.id;
    await env.DB.prepare('UPDATE workers SET name=?, lang=?, request_secret_hash=? WHERE id=?').bind(name, lang, hash, id).run();
  } else {
    id = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO workers (id,name,email,lang,status,request_secret_hash,requested_at) VALUES (?,?,?,?,?,?,?)')
      .bind(id, name, email, lang, 'pending', hash, now()).run();
  }
  return json({ id, secret, status: 'pending' });
}

async function requestStatus(url, env) {
  const id = url.searchParams.get('id') || '', secret = url.searchParams.get('secret') || '';
  const w = await env.DB.prepare('SELECT * FROM workers WHERE id=?').bind(id).first();
  if (!w || !(await safeEqual(w.request_secret_hash || '', await sha256(secret)))) throw new HttpError(404, 'Unknown request');
  let token = null;
  if (w.status === 'approved' && w.deliver_token) {         // se entrega una sola vez
    token = w.deliver_token;
    await env.DB.prepare('UPDATE workers SET deliver_token=NULL WHERE id=?').bind(id).run();
  }
  return json({ status: w.status, token });
}

async function requireWorker(request, env) {
  const tok = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!tok) throw new HttpError(401, 'Unauthorized');
  const w = await env.DB.prepare("SELECT * FROM workers WHERE token_hash=? AND status='approved'").bind(await sha256(tok)).first();
  if (!w) throw new HttpError(401, 'Unauthorized');
  await env.DB.prepare('UPDATE workers SET last_seen_at=? WHERE id=?').bind(now(), w.id).run();
  return w;
}

/* ---------------- subidas ---------------- */
const safeName = s => String(s).replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled';
const EXT = m => (m.includes('mp4') ? 'mp4' : 'webm');

async function createUpload(request, env, worker, origin) {
  const b = await request.json().catch(() => ({}));
  const title = clean(b.title, 150), area = clean(b.area, 100);
  if (!title) throw new HttpError(400, 'Title required');
  const files = (Array.isArray(b.files) ? b.files : []).slice(0, 2)
    .filter(f => ['screen', 'camera'].includes(f.kind) && /^(video|audio)\//.test(f.mime));
  if (!files.some(f => f.kind === 'screen')) throw new HttpError(400, 'A screen recording is required');

  const id = crypto.randomUUID();
  const stamp = now().slice(0, 16).replace('T', ' ').replace(':', '.');          // 2026-11-27 10.05
  const folderName = `${safeName(worker.name)} - ${safeName(title)} (${stamp})`;   // p. ej. «Maria Gomez - Submit an expense report (2026-11-27 10.05)»
  const folderId = await createFolder(env, folderName);
  const out = [];
  for (const f of files) {
    const filename = `${f.kind}.${EXT(f.mime)}`;
    const uploadUrl = await startResumable(env, {
      folderId, filename, mime: f.mime, origin,
      mockUrl: `${origin}/api/_mock/upload/${id}/${f.kind}`,
    });
    out.push({ kind: f.kind, filename, uploadUrl });
  }
  await env.DB.prepare(
    'INSERT INTO recordings (id,worker_id,title,area,narration_lang,ui_lang,folder_id,folder_name,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)'
  ).bind(id, worker.id, title, area, clean(b.narrationLang, 30), b.uiLang === 'es' ? 'es' : 'en', folderId, folderName, 'recording', now()).run();
  return json({ id, files: out });
}

async function ownRecording(env, worker, id) {
  const r = await env.DB.prepare('SELECT * FROM recordings WHERE id=? AND worker_id=?').bind(id, worker.id).first();
  if (!r) throw new HttpError(404, 'Recording not found');
  return r;
}

async function finishUpload(request, env, worker, id) {
  const rec = await ownRecording(env, worker, id);
  const b = await request.json().catch(() => ({}));
  const meta = {
    version: 1, recordingId: id, createdAt: rec.created_at, finishedAt: now(),
    worker: { name: worker.name, email: worker.email },
    title: rec.title, area: rec.area, narrationLanguage: rec.narration_lang, uiLanguage: rec.ui_lang,
    durationMs: Number(b.durationMs) || 0,
    pauses: Array.isArray(b.pauses) ? b.pauses.slice(0, 500) : [],     // [{atMs, durationMs}] sobre la línea de tiempo grabada
    files: Array.isArray(b.files) ? b.files.slice(0, 4) : [],
    consentAcceptedAt: clean(b.consentAcceptedAt, 40),
    notes: 'Screen and camera are separate, full-length files recorded in sync (same start).',
  };
  await uploadSmallFile(env, { folderId: rec.folder_id, filename: 'meta.json', mime: 'application/json', content: JSON.stringify(meta, null, 2) });
  await env.DB.prepare("UPDATE recordings SET status='complete', duration_ms=?, finished_at=? WHERE id=?").bind(meta.durationMs, now(), id).run();
  return json({ ok: true });
}

async function discardUpload(env, worker, id) {
  const rec = await ownRecording(env, worker, id);
  await trashFolder(env, rec.folder_id);
  await env.DB.prepare("UPDATE recordings SET status='discarded', finished_at=? WHERE id=?").bind(now(), id).run();
  return json({ ok: true });
}

/* ---------------- panel de administración ---------------- */
async function requireAdmin(request, env) {
  const tok = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!env.ADMIN_PASSWORD || !tok || !(await safeEqual(tok, env.ADMIN_PASSWORD))) throw new HttpError(401, 'Unauthorized');
}

async function adminRoutes(request, env, [a, id, action]) {
  const m = request.method;
  if (a === 'workers' && !id && m === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT id,name,email,lang,status,requested_at,decided_at,last_seen_at FROM workers ORDER BY requested_at DESC LIMIT 500').all();
    return json({ workers: results });
  }
  if (a === 'workers' && id && action && m === 'POST') {
    const w = await env.DB.prepare('SELECT * FROM workers WHERE id=?').bind(id).first();
    if (!w) throw new HttpError(404, 'Not found');
    if (action === 'approve' || action === 'reissue') {
      const token = randomToken(), hash = await sha256(token);
      // reissue = nuevo enlace (anula el anterior); approve además lo entrega al navegador que lo pidió
      await env.DB.prepare("UPDATE workers SET status='approved', token_hash=?, deliver_token=?, decided_at=? WHERE id=?")
        .bind(hash, action === 'approve' ? token : null, now(), id).run();
      return json({ ok: true, accessLink: `${new URL(request.url).origin}/?k=${token}` });
    }
    if (action === 'reject' || action === 'revoke') {
      await env.DB.prepare('UPDATE workers SET status=?, token_hash=NULL, deliver_token=NULL, decided_at=? WHERE id=?')
        .bind(action === 'reject' ? 'rejected' : 'revoked', now(), id).run();
      return json({ ok: true });
    }
  }
  if (a === 'recordings' && !id && m === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT r.id,r.title,r.area,r.narration_lang,r.status,r.duration_ms,r.created_at,r.finished_at,r.folder_id,r.folder_name,w.name AS worker_name,w.email AS worker_email
       FROM recordings r LEFT JOIN workers w ON w.id=r.worker_id ORDER BY r.created_at DESC LIMIT 500`).all();
    return json({ recordings: results.map(r => ({ ...r, driveUrl: isMock(env) ? null : folderUrl(r.folder_id) })) });
  }
  throw new HttpError(404, 'Not found');
}

/* ---------------- Drive simulado (solo desarrollo) ---------------- */
async function mockRoutes(request, [kind, rid, file]) {
  if (kind === 'state') return json(Object.fromEntries(mockState));
  if (kind === 'upload' && request.method === 'PUT') {
    const cr = request.headers.get('content-range') || '';
    const mm = cr.match(/^bytes (?:(\d+)-(\d+)|\*)\/(\d+|\*)$/);
    if (!mm) throw new HttpError(400, 'bad Content-Range');
    const len = (await request.arrayBuffer()).byteLength, key = `${rid}/${file}`;
    mockState.set(key, (mockState.get(key) || 0) + len);
    if (mm[3] === '*') return new Response(null, { status: 308, headers: { range: `bytes=0-${mm[2]}` } });
    return json({ id: 'mock', bytes: mockState.get(key) });
  }
  throw new HttpError(404, 'Not found');
}
