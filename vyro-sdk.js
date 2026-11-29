/* VYRO SDK — à inclure dans un jeu : <script src="https://abeew-ux.github.io/Vyro-/vyro-sdk.js"></script>
   Vyro.ready()  -> {id,name,username,avatar}   (le joueur = son compte VYRO)
   Vyro.save(obj) / Vyro.load()                 sauvegarde du joueur (max 32 Ko)
   Vyro.score(n) -> {best,rank}                 envoie un score (le meilleur est gardé)
   Vyro.top(n)   -> [{rank,name,username,avatar,score,me}]   classement
   Vyro.close()                                 quitte le jeu */
(function(){
 var P=window.parent,pend={},n=0,V=window.Vyro={user:null,inVyro:P!==window};
 function call(type,p){return new Promise(function(res,rej){
  if(!V.inVyro){return rej(new Error('Hors VYRO'))}
  var id=++n;pend[id]=[res,rej];
  P.postMessage(Object.assign({vyro:1,id:id,type:type},p||{}),'*');
  setTimeout(function(){if(pend[id]){delete pend[id];rej(new Error('Délai dépassé'))}},20000)})}
 window.addEventListener('message',function(e){
  var d=e.data;if(!d||d.vyro!==1)return;
  if(d.type==='init'&&d.user){V.user=d.user}
  if(d.id&&pend[d.id]){var x=pend[d.id];delete pend[d.id];d.ok?x[0](d.data):x[1](new Error(d.error||'Erreur'))}
 });
 V.ready=function(){return call('hello').then(function(u){V.user=u;return u})};
 V.save=function(o){return call('save',{data:o})};
 V.load=function(){return call('load')};
 V.score=function(s){return call('score',{score:Math.floor(+s||0)})};
 V.top=function(k){return call('top',{limit:k||10})};
 V.close=function(){return call('close').catch(function(){})};
})();
