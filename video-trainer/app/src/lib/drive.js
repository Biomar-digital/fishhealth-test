// Google Drive: carpeta + sesiones de subida reanudable (el navegador sube directo, sin pasar por el Worker).
// STORAGE_MODE=mock simula Drive para desarrollo local.
import { HttpError } from './util.js';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
let cached = { token: null, exp: 0 };

export const isMock = env => env.STORAGE_MODE === 'mock';

async function accessToken(env) {
  if (cached.token && Date.now() < cached.exp) return cached.token;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token',
    }),
  });
  if (!r.ok) throw new HttpError(502, 'Google auth failed: ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 };
  return cached.token;
}

async function g(env, url, init = {}) {
  const r = await fetch(url, { ...init, headers: { authorization: 'Bearer ' + (await accessToken(env)), ...(init.headers || {}) } });
  if (!r.ok) throw new HttpError(502, `Drive ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}

export async function createFolder(env, name) {
  if (isMock(env)) return 'mock-' + name;
  const r = await g(env, `${API}/files?supportsAllDrives=true&fields=id`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [env.INBOX_FOLDER_ID] }),
  });
  return (await r.json()).id;
}

// Devuelve la URL de sesión; el navegador hace PUT por trozos a esa URL.
export async function startResumable(env, { folderId, filename, mime, origin, mockUrl }) {
  if (isMock(env)) return mockUrl;
  const r = await g(env, `${UPLOAD}/files?uploadType=resumable&supportsAllDrives=true&fields=id`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, origin },
    body: JSON.stringify({ name: filename, parents: [folderId] }),
  });
  const url = r.headers.get('location');
  if (!url) throw new HttpError(502, 'Drive did not return an upload URL');
  return url;
}

export async function uploadSmallFile(env, { folderId, filename, mime, content }) {
  if (isMock(env)) return;
  const boundary = 'b' + crypto.randomUUID();
  const meta = JSON.stringify({ name: filename, parents: [folderId] });
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n${content}\r\n--${boundary}--`;
  await g(env, `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true`, {
    method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body,
  });
}

export async function trashFolder(env, folderId) {
  if (isMock(env)) return;
  await g(env, `${API}/files/${folderId}?supportsAllDrives=true`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }),
  });
}

export const folderUrl = id => `https://drive.google.com/drive/folders/${id}`;
