/* VYRO · temps réel (Cloudflare Worker + Durable Object)
   - Les téléphones se connectent en WebSocket sur /ws?token=<jeton Supabase> (le jeton est vérifié auprès de Supabase).
   - Supabase prévient ce Worker (/push) quand un message / un appel arrive ; le Worker le renvoie aux bons téléphones.
   - Un seul Durable Object « main » garde toutes les connexions (API « hibernation » : pas de coût quand rien ne se passe). */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,PUT,DELETE,POST,OPTIONS',
  'access-control-allow-headers': 'authorization,content-type,range,x-rt-key',
  'access-control-expose-headers': 'content-length,content-range,accept-ranges,etag',
};
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', ...CORS } });

/* jeton Supabase -> identifiant utilisateur */
async function who(env, tok) {
  if (!tok || tok.length > 4000) return null;
  try {
    const r = await fetch(env.SB_URL + '/auth/v1/user', { headers: { apikey: env.SB_KEY, Authorization: 'Bearer ' + tok } });
    if (!r.ok) return null;
    const j = await r.json();
    return j && typeof j.id === 'string' ? j.id : null;
  } catch (e) { return null; }
}

/* la clé de /push est vérifiée par Supabase lui-même (aucun secret à copier ici) ; résultat gardé 5 min */
const OK = new Map();
async function pushAuth(env, k) {
  if (!k || k.length > 200) return false;
  const c = OK.get(k);
  if (c && c > Date.now()) return true;
  try {
    const r = await fetch(env.SB_URL + '/rest/v1/rpc/vyro_rt_verify', {
      method: 'POST',
      headers: { apikey: env.SB_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ p_key: k }),
    });
    const j = await r.json().catch(() => false);
    if (j === true) { OK.set(k, Date.now() + 300000); return true; }
  } catch (e) { /* refusé */ }
  return false;
}


/* ---------- fichiers (R2) : photos / vidéos / vocaux du chat, stories, vidéos d'entrée ---------- */
const UU = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const RE_C = new RegExp('^c/(' + UU + ')/' + UU + '\\.[a-z0-9]{2,5}$');
const RE_S = new RegExp('^s/(' + UU + ')/' + UU + '\\.[a-z0-9]{2,5}$');
const RE_E = /^e\/[A-Za-z0-9_-]{6,60}\.(mp4|webm)$/;
const MAX_CHAT = 26000000, MAX_ENTRY = 6291456;
const OKTYPE = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(mp4|webm|ogg|mpeg|aac|x-m4a))$/;

async function sbRpc(env, tok, fn, args) {
  try {
    const r = await fetch(env.SB_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { apikey: env.SB_KEY, Authorization: 'Bearer ' + tok, 'content-type': 'application/json' },
      body: JSON.stringify(args || {}),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}
/* ligne visible pour cette personne (les règles de sécurité de Supabase font le tri) */
async function sbSees(env, tok, table, path) {
  try {
    const r = await fetch(env.SB_URL + '/rest/v1/' + table + '?select=id&limit=1&path=eq.' + encodeURIComponent('r2/' + path), {
      headers: { apikey: env.SB_KEY, Authorization: 'Bearer ' + tok },
    });
    if (!r.ok) return false;
    const j = await r.json();
    return Array.isArray(j) && j.length > 0;
  } catch (e) { return false; }
}
const MEMB = new Map();
async function isMember(env, tok, uid, conv) {
  const k = uid + '|' + conv, c = MEMB.get(k);
  if (c && c > Date.now()) return true;
  const j = await sbRpc(env, tok, 'vyro_is_member', { cid: conv });
  if (j === true) { MEMB.set(k, Date.now() + 300000); if (MEMB.size > 2000) MEMB.clear(); return true; }
  return false;
}

async function media(req, env, u) {
  const key = decodeURIComponent(u.pathname.slice(3));            /* /m/<clé> */
  const kind = key[0];
  if (!RE_C.test(key) && !RE_S.test(key) && !RE_E.test(key)) return J({ error: 'chemin' }, 400);

  /* vidéos d'entrée : lecture publique (mise en cache), écriture réservée à l'admin */
  if (kind === 'e' && (req.method === 'GET' || req.method === 'HEAD')) {
    const o = await env.MEDIA.get(key, { range: req.headers });
    if (!o) return J({ error: 'introuvable' }, 404);
    return objResp(o, 'public, max-age=31536000, immutable', req.method === 'HEAD');
  }

  const bt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || u.searchParams.get('t') || '';
  const uid = await who(env, bt);
  if (!uid) return J({ error: 'non autorisé' }, 401);

  if (req.method === 'GET' || req.method === 'HEAD') {
    let ok = false;
    if (kind === 'c') ok = await isMember(env, bt, uid, RE_C.exec(key)[1]) && await sbSees(env, bt, 'vyro_media', key);
    else if (kind === 's') ok = await sbSees(env, bt, 'vyro_stories', key);
    if (!ok) return J({ error: 'refusé' }, 403);
    const o = await env.MEDIA.get(key, { range: req.headers });
    if (!o) return J({ error: 'introuvable' }, 404);
    return objResp(o, 'private, max-age=3600', req.method === 'HEAD');
  }

  if (req.method === 'PUT') {
    let ok = false;
    const len = parseInt(req.headers.get('content-length') || '0', 10);
    const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (kind === 'e') {
      if (len > MAX_ENTRY) return J({ error: 'too_large' }, 413);
      if (!/^video\/(mp4|webm)$/.test(ct)) return J({ error: 'type' }, 415);
      ok = (await sbRpc(env, bt, 'vyro_is_admin', {})) === true;
    } else {
      if (len > MAX_CHAT) return J({ error: 'too_large' }, 413);
      if (!OKTYPE.test(ct)) return J({ error: 'type' }, 415);
      if (kind === 'c') ok = await isMember(env, bt, uid, RE_C.exec(key)[1]);
      else ok = RE_S.exec(key)[1] === uid;
    }
    if (!ok) return J({ error: 'refusé' }, 403);
    if (!len) return J({ error: 'vide' }, 400);
    if (kind !== 'e' && await env.MEDIA.head(key)) return J({ error: 'existe' }, 409);
    const body = await req.arrayBuffer();
    if (body.byteLength > (kind === 'e' ? MAX_ENTRY : MAX_CHAT)) return J({ error: 'too_large' }, 413);
    await env.MEDIA.put(key, body, { httpMetadata: { contentType: ct }, customMetadata: { by: uid } });
    return J({ ok: true });
  }

  if (req.method === 'DELETE') {
    let ok = false;
    if (kind === 'e') ok = (await sbRpc(env, bt, 'vyro_is_admin', {})) === true;
    else if (kind === 's') ok = RE_S.exec(key)[1] === uid;
    else ok = await isMember(env, bt, uid, RE_C.exec(key)[1]);
    if (!ok) return J({ error: 'refusé' }, 403);
    await env.MEDIA.delete(key);
    return J({ ok: true });
  }
  return J({ error: 'méthode' }, 405);
}

function objResp(o, cache, head) {
  const h = new Headers(CORS);
  o.writeHttpMetadata(h);
  h.set('etag', o.httpEtag);
  h.set('accept-ranges', 'bytes');
  h.set('cache-control', cache);
  let st = 200, size = o.size, len = size;
  if (o.range) {
    const off = o.range.offset !== undefined ? o.range.offset : Math.max(0, size - o.range.suffix);
    len = o.range.length !== undefined ? o.range.length : size - off;
    h.set('content-range', 'bytes ' + off + '-' + (off + len - 1) + '/' + size);
    st = 206;
  }
  h.set('content-length', String(len));
  return new Response(head ? null : o.body, { status: st, headers: h });
}

/* ménage : les fichiers du chat sont gardés 7 jours au plus, les stories 2 jours (suppression normale = dès réception par tous) */
async function sweepR2(env) {
  const now = Date.now();
  for (const [prefix, ttl] of [['c/', 7 * 864e5], ['s/', 2 * 864e5]]) {
    let cursor;
    do {
      const l = await env.MEDIA.list({ prefix, limit: 500, cursor });
      const dead = l.objects.filter(o => now - new Date(o.uploaded).getTime() > ttl).map(o => o.key);
      if (dead.length) await env.MEDIA.delete(dead);
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
  }
}

export default {
  async scheduled(ev, env, ctx) { ctx.waitUntil(sweepR2(env)); },
  async fetch(req, env) {
    const u = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (u.pathname.startsWith('/m/')) return media(req, env, u);
    if (u.pathname === '/' || u.pathname === '/health') return J({ ok: true, service: 'vyro-rt' });
    const hub = env.HUB.get(env.HUB.idFromName('main'));

    if (u.pathname === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket requis', { status: 426, headers: CORS });
      const uid = await who(env, u.searchParams.get('token') || '');
      if (!uid) return new Response('non autorisé', { status: 401, headers: CORS });
      const iu = new URL(req.url);
      iu.searchParams.delete('token');
      iu.searchParams.set('uid', uid);
      return hub.fetch(new Request(iu.toString(), req));
    }

    if (u.pathname === '/push' && req.method === 'POST') {
      if (!(await pushAuth(env, req.headers.get('x-rt-key') || ''))) return J({ error: 'refusé' }, 401);
      const body = await req.text();
      if (body.length > 1500000) return J({ error: 'trop gros' }, 413);
      return hub.fetch(new Request(req.url, { method: 'POST', body, headers: { 'content-type': 'application/json' } }));
    }
    return J({ error: 'introuvable' }, 404);
  },
};

export class Hub {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    try { state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch (e) { /* ancien runtime */ }
  }

  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === '/ws') {
      const uid = u.searchParams.get('uid') || '';
      if (!uid) return new Response('uid manquant', { status: 400 });
      const pair = new WebSocketPair();
      const client = pair[0], server = pair[1];
      /* 4 appareils au maximum par personne : on ferme le plus ancien */
      const old = this.state.getWebSockets(uid);
      if (old.length >= 4) { try { old[0].close(1000, 'trop de connexions'); } catch (e) {} }
      this.state.acceptWebSocket(server, [uid]);
      try { server.serializeAttachment({ uid }); } catch (e) {}
      try { server.send('{"t":"hi"}'); } catch (e) {}
      return new Response(null, { status: 101, webSocket: client });
    }
    if (u.pathname === '/push') {
      let b = null;
      try { b = await req.json(); } catch (e) { return new Response('{"error":"json"}', { status: 400 }); }
      return new Response(JSON.stringify(this.deliver(b)), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('introuvable', { status: 404 });
  }

  /* b = { to: [uid, ...], m: { t:'msg'|'del'|'read'|'sig'|'sync', ... } } */
  deliver(b) {
    const to = b && Array.isArray(b.to) ? b.to : [];
    if (!b || !b.m || !to.length) return { sent: 0 };
    let msg = JSON.stringify(b.m);
    if (msg.length > 900000) msg = '{"t":"sync"}'; /* trop gros pour une trame : le téléphone ira chercher le message */
    let n = 0;
    for (const uid of new Set(to)) {
      if (typeof uid !== 'string') continue;
      for (const ws of this.state.getWebSockets(uid)) {
        try { ws.send(msg); n++; } catch (e) { /* socket fermée */ }
      }
    }
    return { sent: n };
  }

  /* « écrit… » : {"t":"sub","c":id} (je regarde cette conversation) · {"t":"typ","c":id,"to":[uid]} (j'écris) */
  webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > 400 || data.charCodeAt(0) !== 123) return;
    let m = null;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let att = null;
    try { att = ws.deserializeAttachment(); } catch (e) {}
    if (!att || !att.uid) return;
    if (m.t === 'sub') {
      const c = typeof m.c === 'string' && UUID.test(m.c) ? m.c : '';
      try { ws.serializeAttachment({ uid: att.uid, c, at: att.at || 0 }); } catch (e) {}
      return;
    }
    if (m.t !== 'typ' || typeof m.c !== 'string' || !UUID.test(m.c)) return;
    const now = Date.now();
    if (now - (att.at || 0) < 1500) return; /* au plus une trame toutes les 1,5 s par téléphone */
    try { ws.serializeAttachment({ uid: att.uid, c: att.c || '', at: now }); } catch (e) {}
    const out = JSON.stringify({ t: 'typ', c: m.c, u: att.uid });
    if (Array.isArray(m.to) && m.to.length) {
      for (const uid of new Set(m.to.slice(0, 3))) {
        if (typeof uid !== 'string' || uid === att.uid || uid.length > 40) continue;
        for (const w of this.state.getWebSockets(uid)) { try { w.send(out); } catch (e) {} }
      }
    } else {
      for (const w of this.state.getWebSockets()) {
        if (w === ws) continue;
        let a = null;
        try { a = w.deserializeAttachment(); } catch (e) {}
        if (a && a.c === m.c && a.uid !== att.uid) { try { w.send(out); } catch (e) {} }
      }
    }
  }
  webSocketClose(ws, code) { try { ws.close(code && code !== 1005 && code !== 1006 ? code : 1000, 'bye'); } catch (e) {} }
  webSocketError() {}
}
