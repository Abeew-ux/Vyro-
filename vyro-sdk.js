/* ===========================================================================
   VYRO SDK v2 — à coller dans tes jeux :
   <script src="https://abeew-ux.github.io/Vyro-/vyro-sdk.js"></script>

   Dès que le jeu est ouvert dans VYRO, un petit bouton 💜 apparaît dans un coin.
   Il ouvre : 🏆 Classement · 💬 Commentaires VYRO · 👥 Amis (scores + inviter).
   Rien d'autre à écrire. Le joueur est automatiquement son compte VYRO.

   Réglages (facultatif, AVANT le script) :
     <script>window.VYRO_DOCK = { position:'bottom-left' }</script>   // top-left | top-right | bottom-left | bottom-right
     <script>window.VYRO_DOCK = false</script>                         // pas de bouton automatique

   Fonctions (toutes renvoient une Promise) :
     Vyro.ready()        -> { id, name, username, avatar }
     Vyro.save(obj)      sauvegarde du joueur (max 30 Ko)       Vyro.load() -> obj | null
     Vyro.score(n)       -> { best, rank }  (le meilleur score est gardé)
     Vyro.top(n)         -> [{ rank, name, avatar, score, me }]
     Vyro.friends()      -> [{ id, name, avatar, score, me }]    amis VYRO + leur score
     Vyro.invite(id)     invite un ami (message dans sa discussion)
     Vyro.comments(n)    -> [{ id, name, avatar, text, at, mine }]
     Vyro.comment(texte) publie un commentaire
     Vyro.open('top' | 'chat' | 'friends')   ouvre un panneau VYRO
     Vyro.close()        quitte le jeu
   =========================================================================== */
(function () {
  if (window.Vyro) return;
  var P = window.parent, pend = {}, n = 0, V = window.Vyro = { user: null, inVyro: P !== window, version: 2 };

  function call(type, p) {
    return new Promise(function (res, rej) {
      if (!V.inVyro) return rej(new Error('Hors VYRO'));
      var id = ++n; pend[id] = [res, rej];
      P.postMessage(Object.assign({ vyro: 1, id: id, type: type }, p || {}), '*');
      setTimeout(function () { if (pend[id]) { delete pend[id]; rej(new Error('Délai dépassé')); } }, 20000);
    });
  }
  window.addEventListener('message', function (e) {
    var d = e.data; if (!d || d.vyro !== 1) return;
    if (d.type === 'init' && d.user) V.user = d.user;
    if (d.id && pend[d.id]) { var x = pend[d.id]; delete pend[d.id]; d.ok ? x[0](d.data) : x[1](new Error(d.error || 'Erreur')); }
  });

  V.ready = function () { return call('hello').then(function (u) { V.user = u; return u; }); };
  V.save = function (o) { return call('save', { data: o }); };
  V.load = function () { return call('load'); };
  V.score = function (s) { return call('score', { score: Math.floor(+s || 0) }); };
  V.top = function (k) { return call('top', { limit: k || 10 }); };
  V.friends = function () { return call('friends'); };
  V.invite = function (id) { return call('invite', { uid: id }); };
  V.comments = function (k) { return call('comments', { limit: k || 30 }); };
  V.comment = function (t) { return call('comment', { text: String(t || '') }); };
  V.open = function (panel) { return call('ui', { panel: panel }); };
  V.close = function () { return call('close').catch(function () {}); };

  /* ---------- bouton VYRO automatique ---------- */
  function dock() {
    var cfg = window.VYRO_DOCK;
    if (cfg === false || !V.inVyro || document.getElementById('vyro-dock')) return;
    cfg = cfg || {};
    var pos = cfg.position || 'bottom-left';
    var edge = pos.indexOf('bottom') === 0 ? 'bottom' : 'top', side = pos.indexOf('right') > 0 ? 'right' : 'left';
    var box = document.createElement('div'); box.id = 'vyro-dock';
    var css = 'position:fixed;z-index:2147483000;display:flex;gap:8px;align-items:center;font-family:system-ui,sans-serif;' +
      edge + ':calc(env(safe-area-inset-' + edge + ',0px) + 12px);' + side + ':12px;' +
      (side === 'right' ? 'flex-direction:row-reverse;' : '');
    box.style.cssText = css;
    var b = 'width:44px;height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.35);background:rgba(20,12,36,.82);color:#fff;font-size:20px;line-height:1;display:grid;place-items:center;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent;box-shadow:0 4px 14px rgba(0,0,0,.4);';
    var main = document.createElement('button'); main.type = 'button'; main.setAttribute('aria-label', 'VYRO'); main.textContent = '💜'; main.style.cssText = b + 'background:linear-gradient(135deg,#a855f7,#6d28d9);';
    var row = document.createElement('div'); row.style.cssText = 'display:none;gap:8px;' + (side === 'right' ? 'flex-direction:row-reverse;' : '');
    [['🏆', 'top', 'Classement'], ['💬', 'chat', 'Commentaires'], ['👥', 'friends', 'Amis']].forEach(function (it) {
      var x = document.createElement('button'); x.type = 'button'; x.textContent = it[0]; x.setAttribute('aria-label', it[2]); x.title = it[2]; x.style.cssText = b;
      x.onclick = function () { row.style.display = 'none'; V.open(it[1]).catch(function () {}); };
      row.appendChild(x);
    });
    main.onclick = function () { row.style.display = row.style.display === 'none' ? 'flex' : 'none'; };
    box.appendChild(main); box.appendChild(row);
    document.body.appendChild(box);
    call('hello', { dock: true }).then(function (u) { V.user = u; }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', dock); else dock();
})();
