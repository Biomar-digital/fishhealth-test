# Training Recorder (app para trabajadores)

El trabajador pide acceso → tú lo apruebas en `/admin` → graba pantalla + cámara (archivos separados, completos y sincronizados) → se suben **mientras graba** a vuestro Google Drive → el agente los toma de ahí.

```
public/            página del trabajador (EN/ES) y panel admin (/admin)
functions/api/     API (Cloudflare Pages Functions)
src/lib/           utilidades y cliente de Drive
schema.sql         base de datos D1 (trabajadores y grabaciones)
```

## Probar en local (sin Google, Drive simulado)
```bash
npm install
npm run db:local
npm run dev          # http://localhost:8788  ·  admin: /admin  ·  contraseña: dev-admin
```

## Puesta en marcha real

### 1. Google Drive (una vez)
1. En Drive crea la carpeta **Training Inbox** y copia su ID (la parte final de la URL).
2. En <https://console.cloud.google.com> crea un proyecto, activa **Google Drive API** y crea credenciales **OAuth client ID** (tipo *Web*, redirect `https://developers.google.com/oauthplayground`).
3. En <https://developers.google.com/oauthplayground> (⚙ → "Use your own OAuth credentials") autoriza el scope `https://www.googleapis.com/auth/drive` con la cuenta dueña de la carpeta y copia el **refresh token**.

### 2. Cloudflare
```bash
npx wrangler d1 create training-recorder          # copia el database_id a wrangler.toml
npm run db:remote
# edita wrangler.toml: database_id e INBOX_FOLDER_ID
npx wrangler pages project create training-recorder
npx wrangler pages secret put ADMIN_PASSWORD --project-name training-recorder
npx wrangler pages secret put GOOGLE_CLIENT_ID --project-name training-recorder
npx wrangler pages secret put GOOGLE_CLIENT_SECRET --project-name training-recorder
npx wrangler pages secret put GOOGLE_REFRESH_TOKEN --project-name training-recorder
npm run deploy
```
Opcional pero recomendado: pon **Cloudflare Access** (o una regla WAF) delante de `/admin*`.

## Qué queda en Drive
```
Training Inbox/<fecha>_<nombre>_<título>_<id>/
  screen.webm    pantalla completa (+ audio del sistema si se compartió)
  camera.webm    cámara completa con la voz (o solo audio si no hay cámara)
  meta.json      quién, área, título, idioma, duración, pausas, consentimiento
```

## Pendiente / límites conocidos
- La subida a Drive real **no se ha probado** (solo el Drive simulado). Primer ensayo real: grabar 1 min y revisar la carpeta.
- Si se cae internet durante mucho rato, el navegador reintenta; si cierran la pestaña, lo ya subido queda en Drive pero la parte pendiente se pierde.
- Alta de acceso sin límite de peticiones: añadir Turnstile o regla de rate limiting en Cloudflare antes de abrirlo a todos.
- El agente que lee la carpeta y genera el video *on-brand* es la siguiente fase.
