/* VYRO · temps réel (Cloudflare Worker + Durable Object)
   - Les téléphones se connectent en WebSocket sur /ws?token=<jeton Supabase> (le jeton est vérifié auprès de Supabase).
   - Supabase prévient ce Worker (/push) quand un message / un appel arrive ; le Worker le renvoie aux bons téléphones.
   - Un seul Durable Object « main » garde toutes les connexions (API « hibernation » : pas de coût quand rien ne se passe). */

const CORS = { 'access-control-allow-origin': '*' };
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

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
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

  webSocketMessage() { /* les téléphones n'envoient que « ping » (répondu automatiquement) */ }
  webSocketClose(ws, code) { try { ws.close(code && code !== 1005 && code !== 1006 ? code : 1000, 'bye'); } catch (e) {} }
  webSocketError() {}
}
