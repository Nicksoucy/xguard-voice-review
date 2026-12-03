/**
 * cockpit.js — Logique du cockpit XGuard, organisé en 5 ONGLETS par phase du pipeline :
 *   audio (révision voix) → video (révision vidéo) → prod (production) → done (finies) → ghl (import GHL)
 *
 * 2026-08-25 : la production vidéo est devenue automatique (approuver une voix suffit,
 * le worker monte le brief, rend, passe les gates et uploade). L'onglet Production n'est
 * donc plus « ce que Nicolas doit faire » mais « ce qui demande une décision humaine »,
 * et les stades de production apparaissent aussi dans l'onglet d'Héla — sinon une leçon
 * dont elle vient d'approuver la voix sortait de sa vue sans explication.
 *
 * Données : vue lesson_status_full (colonne pipeline_stage), courses, correction_requests,
 * watchdog_heartbeat, et course_lms_status (suivi import GHL au niveau cours).
 * Config Supabase via window.XG (lib/app-config.js).
 */
var API = window.XG.API, H = window.XG.H;

// Config des étapes du pipeline (clé = pipeline_stage de la vue lesson_status_full).
var STAGE = {
  voice_recheck:    {label:'Voix corrigées — à ré-écouter', emoji:'↻',  color:'#E74C3C', link:'review.html',       hint:'La voix a été refaite après tes flags. Ré-écoute les phrases en vert pour confirmer.'},
  voice_review:     {label:'Voix à réviser',                emoji:'🎙️', color:'#3B82F6', link:'review.html',       hint:'Écoute et clique sur les mots qui sonnent mal.'},
  video_review:     {label:'Vidéos à regarder',             emoji:'🎬', color:'#1ABC9C', link:'review-video.html', hint:'Regarde la vidéo au complet, puis approuve ou refuse.'},
  video_production: {label:'Vidéos en production auto',     emoji:'⚙️', color:'#9B59B6', link:'review-video.html', hint:'Voix approuvée : la vidéo se monte et se rend toute seule, puis arrive dans « Vidéos à regarder ». Rien à faire, sauf si un blocage est indiqué.'},
  video_redo:       {label:'Vidéos en re-production',       emoji:'🔧', color:'#E67E22', link:'review-video.html', hint:'Voix changée ou vidéo refusée — la re-production est automatique, sauf si un blocage est indiqué.'},
  done:             {label:'Prêt',                          emoji:'✅', color:'#27AE60', link:'course.html',       hint:''}
};
var STAGE_ORDER = XGCockpit.STAGE_ORDER; // source unique dans lib/cockpit-logic.js

// Stades par phase de révision (Héla). Valeur = priorité d'affichage.
var AUDIO_STAGES = { voice_recheck:0, voice_review:1 };
// Hela vit dans cet onglet. Avant, une lecon dont elle venait d'approuver la voix
// disparaissait de sa vue : elle basculait en 'video_production', un stade affiche
// uniquement dans l'onglet Production — celui de Nicolas. Elle approuvait, et plus
// rien. Depuis que la production est automatique (2026-08-25), ces deux stades sont
// des NOUVELLES pour elle : « ta vidéo se fabrique ». On les montre donc ici aussi.
var VIDEO_STAGES = { video_review:0, video_production:1, video_redo:2 };

// Onglets, dans l'ordre du pipeline.
var TABS = [
  {id:'audio', emoji:'🎙️', label:'Révision audio'},
  {id:'video', emoji:'🎬', label:'Révision vidéo'},
  {id:'prod',  emoji:'🛠️', label:'Production'},
  {id:'ghl',   emoji:'🚀', label:'Import GHL'}
];

function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
// L'onglet « Formations finies » (id 'done') a ete fusionne dans Import GHL le 2026-11-23 :
// il listait les memes formations. Un navigateur qui l'avait memorise atterrit sur Import GHL.
function tab(){ var t = localStorage.getItem('tab'); if (t==='done') t = 'ghl'; return TABS.some(function(x){return x.id===t}) ? t : 'audio'; }
function setTab(t){ localStorage.setItem('tab', t); render(); }
window.setTab = setTab;

var DATA = null, CT = {};

document.getElementById('name').value = localStorage.getItem('rn') || '';

// Chargement des donnees, relance toutes les 2 minutes et au retour sur l'onglet
// (correctif 11, chantier 03) : avant, le cockpit restait fige sur l'etat de l'ouverture.
var dernierChargement = 0;
// Date 'AAAA-MM-JJ' à Montréal, décalée de `decalageJours` (0 = aujourd'hui).
function jourMontreal(decalageJours){
  var d = new Date(Date.now() + (decalageJours||0)*86400000);
  return d.toLocaleDateString('en-CA', {timeZone:'America/Montreal'});
}
function chargerCockpit(){
  dernierChargement = Date.now();
  return Promise.all([
  window.XG.api('courses?visible=eq.true&order=sort_order.asc'),
  // apiAll et non api : la vue depasse 1000 lignes depuis le 2026-08-29 et PostgREST
  // tronque silencieusement au-dela — les cours les plus recents disparaissaient des files.
  // L'order se termine par lesson_key (unique) : sans ordre total, la pagination duplique.
  window.XG.apiAll('lesson_status_full?select=lesson_key,course_id,module_id,module_index,lesson_index,sort_order,title,short_title,status,pipeline_stage,video_stale,video_status,video_reject_reason,video_flags_count,voiceover_version,video_version,video_approved,video_latest_review_at&order=lesson_key.asc'),
  window.XG.api('correction_requests?status=eq.needs_review&select=id,lesson_key,sentence_index,intent,correction_note,reason,requested_by,created_at&order=created_at.asc'),
  window.XG.api('correction_requests?md_sync_failed=eq.true&select=lesson_key,correction_note,reason,requested_by,completed_at&order=completed_at.desc'),
  window.XG.api('correction_requests?status=eq.error&select=lesson_key,correction_note,reason,attempts,requested_by,completed_at&order=completed_at.desc').catch(function(){return []}),
  // TOUTES les lignes de sante (une par machine et par worker depuis 2026-07-02) :
  // xguard-correction@HOST, xguard-sflags@HOST, xguard-studio@HOST + la ligne legacy.
  window.XG.api('watchdog_heartbeat?id=like.xguard*&select=id,status,last_heartbeat,next_jobs,version').catch(function(){return []}),
  window.XG.api('course_lms_status?target=eq.ghl&select=course_id,status,exported_at,imported_at,live_at,updated_by,folder').catch(function(){return []}),
  // Corrections actuellement en attente (auto-traitees par la boucle) — sert au bandeau
  // intelligent : on n'alarme que si du travail est coince, pas juste parce que le Mac dort.
  window.XG.api('correction_requests?status=eq.pending&select=lesson_key').catch(function(){return []}),
  // Reformulations de phrases (crayon) pas encore appliquees — nouvelle section Production.
  window.XG.api('sentence_flags?applied=eq.false&select=id,lesson_key,sentence_index,flag_type,auto_status,skip_reason,reviewer_name,created_at&order=created_at.asc').catch(function(){return []}),
  // Temps de revue réel des 7 derniers jours (lib/presence.js → vue temps_revue_jour).
  window.XG.api('temps_revue_jour?jour=gte.'+jourMontreal(-6)+'&select=*').catch(function(){return []})
]).then(function(res){
  var hb = res[5]||[];
  var legacy = hb.filter(function(r){ return r.id === 'xguard-correction'; })[0] || null;
  DATA = { courses:res[0], lessons:res[1]||[], needsReview:res[2]||[], syncFailed:res[3]||[], failed:res[4]||[],
           health:legacy, healthAll:hb, lms:res[6]||[], pending:(res[7]||[]).length, sflags:res[8]||[], tempsRevue:res[9]||[] };
  // Voix encore en écoute, par cours : sert à dire POURQUOI une vidéo ne bouge pas.
  DATA.pendingVoices = XGCockpit.voicesPendingByCourse(DATA.lessons);
  render();
  var maj = document.getElementById('maj-cockpit');
  if (maj) maj.textContent = 'Mis à jour à ' + new Date().toLocaleTimeString('fr-CA', {hour:'2-digit', minute:'2-digit'});
}).catch(function(err){
  // Premier chargement rate : message dans la page. Rafraichissement rate : on garde
  // l'affichage precedent et on le dit en haut, sans effacer ce qui etait la.
  if (!DATA) document.getElementById('view').innerHTML = '<div class="err">Erreur de chargement : '+esc(err.message)+' — la page réessaie toute seule dans 2 minutes.</div>';
  var maj = document.getElementById('maj-cockpit');
  if (maj) maj.textContent = '⚠ Pas pu mettre à jour (connexion ?) — nouvel essai dans 2 min';
  console.error(err);
});
}
chargerCockpit();
setInterval(function(){ if (document.visibilityState === 'visible') chargerCockpit(); }, 120000);
document.addEventListener('visibilitychange', function(){
  if (document.visibilityState === 'visible' && Date.now() - dernierChargement > 30000) chargerCockpit();
});

// ───────────────────────── Recherche (2026-11-13) ─────────────────────────
// Formations et leçons, tous onglets confondus, dans les données déjà chargées (logique
// pure : XGCockpit.rechercher). Une leçon mène à sa page selon son étape (voix, vidéo, ou
// la fiche de la formation quand elle est prête).
var champRecherche = document.getElementById('recherche');
var boutonEffacer = document.getElementById('recherche-effacer');
function requeteRecherche(){ return champRecherche ? champRecherche.value.trim() : ''; }
var minuterieRecherche = null;
if (champRecherche) {
  champRecherche.addEventListener('input', function(){
    boutonEffacer.hidden = !champRecherche.value;
    clearTimeout(minuterieRecherche);
    minuterieRecherche = setTimeout(render, 150);
  });
  champRecherche.addEventListener('keydown', function(e){ if (e.key === 'Escape') effacerRecherche(); });
  boutonEffacer.addEventListener('click', effacerRecherche);
}
function effacerRecherche(){
  champRecherche.value = '';
  boutonEffacer.hidden = true;
  render();
  champRecherche.focus();
}
// Raccourci « / » : aller à la recherche depuis n'importe où (sauf en train de taper).
document.addEventListener('keydown', function(e){
  if (e.key !== '/' || /INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || '')) return;
  e.preventDefault();
  if (champRecherche) champRecherche.focus();
});

function lienLecon(l){
  if (l.pipeline_stage === 'done') return 'course.html?course=' + encodeURIComponent(l.course_id);
  var st = STAGE[l.pipeline_stage];
  return (st ? st.link : 'review.html') + '?key=' + encodeURIComponent(l.lesson_key);
}
function renderRecherche(){
  var q = requeteRecherche();
  var r = XGCockpit.rechercher(q, DATA.courses, DATA.lessons, 80);
  document.getElementById('subtitle').textContent = 'Recherche — « ' + q + ' »';
  if (!r.cours.length && !r.total) {
    document.getElementById('view').innerHTML = '<div class="res-vide">Rien trouvé pour « ' + esc(q) + ' ». Essaie un seul mot, ou un numéro comme « m03 l02 ».</div>';
    return;
  }
  var pc = perCourseCounts();
  var html = '';
  if (r.cours.length) {
    html += '<div class="res-titre">' + r.cours.length + ' formation' + (r.cours.length > 1 ? 's' : '') + '</div>';
    html += r.cours.map(function(c){
      var s = pc[c.id] || {};
      var total = STAGE_ORDER.reduce(function(a, k){ return a + (s[k] || 0); }, 0);
      return '<a class="qrow" style="--c:#E74C3C" href="course.html?course=' + encodeURIComponent(c.id) + '">'
        + '<span class="qname">' + esc(c.title || c.id) + '</span>'
        + '<span class="qctx">' + total + ' leçon' + (total > 1 ? 's' : '') + ' · ' + (s.done || 0) + ' prête' + ((s.done || 0) > 1 ? 's' : '') + '</span>'
        + '<span class="qarrow">→</span></a>';
    }).join('');
  }
  if (r.total) {
    html += '<div class="res-titre">' + r.total + ' leçon' + (r.total > 1 ? 's' : '')
      + (r.total > r.lecons.length ? ' — les ' + r.lecons.length + ' premières, précise ta recherche' : '') + '</div>';
    html += r.lecons.map(function(l){
      var st = STAGE[l.pipeline_stage] || {};
      var num = (l.module_index != null ? 'M' + l.module_index : '') + (l.lesson_index != null ? '·L' + l.lesson_index : '');
      return '<a class="qrow" style="--c:' + (st.color || '#3B82F6') + '" href="' + lienLecon(l) + '">'
        + '<span class="qstage">' + (st.emoji || '') + '</span>'
        + '<span class="qname">' + esc(XGCockpit.lessonName(l)) + '</span>'
        + '<span class="qctx">' + esc((CT[l.course_id] || l.course_id) + (num ? ' · ' + num : '')) + '</span>'
        + '<span class="qwhy">' + esc(st.label || l.pipeline_stage || '') + '</span>'
        + '<span class="qarrow">→</span></a>';
    }).join('');
  }
  document.getElementById('view').innerHTML = html;
}

// ───────────────────────── Helpers partagés ─────────────────────────

// Logique pure deleguee a lib/cockpit-logic.js (window.XGCockpit) — testee par vitest.
function byStage(lessons){ return XGCockpit.byStage(lessons); }
function courseTitleMap(courses){ var t={}; courses.forEach(function(c){t[c.id]=c.title||c.id}); return t; }

// Comptes par stage par cours, calculés une fois.
function perCourseCounts(){ return XGCockpit.perCourseCounts(DATA.courses, DATA.lessons); }

function lessonRow(l, link, why){
  var name = XGCockpit.lessonName(l);
  var ctx = (CT[l.course_id]||l.course_id);
  return '<a class="qrow" style="--c:'+(STAGE[l.pipeline_stage]?STAGE[l.pipeline_stage].color:'#3B82F6')+'" href="'+link+'?key='+encodeURIComponent(l.lesson_key)+'">'
    + '<span class="qname">'+esc(name)+'</span>'
    + '<span class="qctx">'+esc(ctx)+'</span>'
    + (why?'<span class="qwhy">'+esc(why)+'</span>':'')
    + '<span class="qarrow">→</span></a>';
}

// ─── Vidéos qui ne bougent pas (2026-10-27) ───
// « Rien à faire » était faux pour 25 vidéos : le robot de re-rendu les sautait à chaque
// heure, retenues par la barrière de cours (une voix du cours encore en écoute) ou par le
// forward-only (vidéo déjà approuvée). Logique dans XGCockpit.videoBlocks.
function blocksOf(l){ return XGCockpit.videoBlocks(l, DATA.pendingVoices); }
function hasBlock(blocks, kind){ return blocks.some(function(b){ return b.kind === kind; }); }

// Étiquette courte pour une ligne (doit tenir sur une ligne : .qwhy ne passe pas à la ligne).
function blockTag(blocks){
  return blocks.map(function(b){
    if (b.kind === 'cours-en-ecoute') return '⏸ attend '+b.voices.length+' voix du cours';
    if (b.kind === 'deja-approuvee') return 'approuvée — décision requise';
    return '';
  }).filter(Boolean).join(' · ');
}

// En-tête d'un groupe vidéo d'une carte de formation. Toutes les leçons d'un groupe sont
// du même cours, donc la barrière de cours vaut pour tout le groupe : on la dit une fois.
function videoGroupHint(stage, group){
  var blocks = group.map(blocksOf);
  var barrier = null;
  blocks.forEach(function(bs){ bs.forEach(function(b){ if (b.kind === 'cours-en-ecoute') barrier = b.voices; }); });
  var allApproved = blocks.length && blocks.every(function(bs){ return hasBlock(bs, 'deja-approuvee'); });
  var someApproved = blocks.some(function(bs){ return hasBlock(bs, 'deja-approuvee'); });
  var FWD = 'Une vidéo déjà approuvée n’est jamais refaite par le robot : il faut une décision de Nicolas.';
  if (barrier) {
    var noms = barrier.slice(0, 3).map(function(v){ return XGCockpit.lessonName(v); });
    var reste = barrier.length - noms.length;
    return '⏸ Bloquées tant que '+barrier.length+' voix du cours ne '+(barrier.length > 1 ? 'sont' : 'est')
      + ' pas approuvée'+(barrier.length > 1 ? 's' : '')+' (onglet Révision audio) : '
      + noms.join(', ') + (reste > 0 ? ' et '+reste+' autre'+(reste > 1 ? 's' : '') : '') + '. '
      + (allApproved ? 'Même après, '+FWD.charAt(0).toLowerCase()+FWD.slice(1)
         : someApproved ? 'Ensuite, elles partiront toutes seules, sauf celles marquées « approuvée ».'
         : 'Ensuite, elles partiront toutes seules.');
  }
  if (allApproved) return 'Voix changée depuis l’approbation de la vidéo. '+FWD;
  return (STAGE[stage] || {}).hint || '';
}

function sectionList(stageKey, lessons){
  var st = STAGE[stageKey];
  if (!lessons.length) return '';
  var rows = lessons.map(function(l){
    var why = '';
    if (stageKey === 'video_redo') {
      if (l.video_status === 'rejected') {
        why = 'rejetée'
            + (l.video_flags_count ? ' — '+l.video_flags_count+' issue'+(l.video_flags_count>1?'s':'') : '')
            + (l.video_reject_reason ? ' · '+l.video_reject_reason : '');
      } else {
        why = 'voix v'+(l.voiceover_version||'?')+' › vidéo v'+(l.video_version||'?');
      }
    }
    var tag = blockTag(blocksOf(l));
    if (tag) why = why ? why+' · '+tag : tag;
    return lessonRow(l, st.link, why);
  }).join('');
  return '<div class="sec"><h2>'+st.emoji+' '+st.label+' <span class="count">'+lessons.length+'</span></h2>'
       + (st.hint?'<div class="hint">'+st.hint+'</div>':'') + rows + '</div>';
}

// Ligne leçon dans une carte de formation : emoji stade + nom + (why) + flèche.
function reviewerLessonRow(l){
  var st = STAGE[l.pipeline_stage] || {};
  var name = XGCockpit.lessonName(l);
  // La barrière de cours est dite une fois dans l'en-tête du groupe ; la ligne ne porte
  // que ce qui est propre à la leçon (vidéo déjà approuvée).
  var why = l.pipeline_stage === 'voice_recheck' ? 'voix corrigée'
    : hasBlock(blocksOf(l), 'deja-approuvee') ? 'approuvée — décision requise' : '';
  return '<a class="qrow" style="--c:'+(st.color||'#3B82F6')+'" href="'+(st.link||'review.html')+'?key='+encodeURIComponent(l.lesson_key)+'">'
    + '<span class="qstage">'+(st.emoji||'')+'</span>'
    + '<span class="qname">'+esc(name)+'</span>'
    + (why?'<span class="qwhy">'+esc(why)+'</span>':'')
    + '<span class="qarrow">→</span></a>';
}

// Leçons groupées par étape avec une ligne d'explication permanente.
function reviewerRowsGrouped(tasks){
  var html = '', lastStage = null;
  tasks.forEach(function(l){
    if (l.pipeline_stage !== lastStage) {
      lastStage = l.pipeline_stage;
      var st = STAGE[lastStage] || {};
      var group = tasks.filter(function(x){ return x.pipeline_stage === lastStage; });
      var hint = (lastStage === 'video_production' || lastStage === 'video_redo')
        ? videoGroupHint(lastStage, group) : st.hint;
      // Un groupe bloqué s'écrit en orange : ce n'est plus « rien à faire ».
      var blocked = hint && hint !== st.hint;
      html += '<div style="font-size:11px;font-weight:700;color:'+(st.color||'#94A3B8')+';margin:10px 2px 4px;display:flex;gap:6px;align-items:baseline;flex-wrap:wrap">'
        + (st.emoji||'') + ' ' + esc(st.label||lastStage)
        + (hint ? ' <span style="color:'+(blocked ? '#F5A623' : '#94A3B8')+';font-weight:'+(blocked ? 600 : 400)+'">— '+esc(hint)+'</span>' : '')
        + '</div>';
    }
    html += reviewerLessonRow(l);
  });
  return html;
}

// Replier/déplier les leçons d'une formation (état mémorisé par formation + onglet).
function toggleRevCard(courseId){
  var body = document.getElementById('revbody-'+courseId);
  if (!body) return;
  var collapsed = body.classList.toggle('collapsed');
  localStorage.setItem('rev_open_'+tab()+'_'+courseId, collapsed ? '0' : '1');
  var chev = document.getElementById('revchev-'+courseId);
  if (chev) chev.textContent = collapsed ? '▸' : '▾';
  var head = document.getElementById('revhead-'+courseId);
  if (head) head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
}
window.toggleRevCard = toggleRevCard;

// Une formation est "finie" si toutes ses leçons produites sont à done (conteneurs vides ignorés).
// Logique pure + testée dans lib/cockpit-logic.js (test de régression MET inclus).
function finishedCourses(pc){ return XGCockpit.finishedCourses(DATA.courses, pc); }

// ───────────────────────── Compteurs d'onglets ─────────────────────────

function tabCounts(pc){
  return XGCockpit.tabCounts(DATA.courses, DATA.lessons, DATA.lms, pc, AUDIO_STAGES, VIDEO_STAGES);
}

// ───────────────────────── Rendu principal ─────────────────────────

function render(){
  if (!DATA) return;
  CT = courseTitleMap(DATA.courses);
  var pc = perCourseCounts();
  var t = tab();
  var counts = tabCounts(pc);

  // Barre d'onglets
  document.getElementById('tabs').innerHTML = TABS.map(function(tb){
    var n = counts[tb.id]||0;
    return '<button class="'+(tb.id===t?'on':'')+'" onclick="setTab(\''+tb.id+'\')">'
      + tb.emoji+' '+esc(tb.label)
      + '<span class="tcount'+(n?'':' zero')+'">'+n+'</span></button>';
  }).join('');

  // Nav contextuelle + sous-titre
  // Le Journal est offert PARTOUT (2026-08-22) : c'est le seul endroit ou Hela peut voir
  // ce que ses corrections sont devenues, et surtout lesquelles n'aboutiront pas. Avant,
  // les raisons de refus etaient ecrites en base par les trois circuits et affichees
  // nulle part — elle redeposait le meme mot quatre fois sans jamais savoir pourquoi.
  var JOURNAL = '<a class="navlink" href="journal.html">📓 Journal</a>';
  // Accès direct au côté anglais (Rachelle, cours <id>-en), offert sur tous les onglets
  // (demande de Nicolas, 2026-12-03). L'app en/ est séparée : sans ce lien, il fallait taper l'URL.
  var ANGLAIS = '<a class="navlink" href="en/index.html" title="Révisions anglaises (Rachelle)">🇬🇧 English</a>';
  document.getElementById('nav').innerHTML = (t==='prod')
    ? JOURNAL + '<a class="navlink" href="studio.html">🎛️ Atelier du son</a><a class="navlink" href="analytics.html">📊 Analytics</a><a class="navlink" href="exports.html">📥 Exports</a><a class="navlink" href="guide.html">📖 Guide</a>' + ANGLAIS
    : JOURNAL + '<a class="navlink" href="studio.html">🎛️ Atelier du son</a><a class="navlink" href="guide.html">📖 Guide</a>' + ANGLAIS;
  var SUBS = {audio:'Révision audio — écoute et flag les voix',video:'Révision vidéo — regarde et approuve les vidéos',prod:'Production — la file avance toute seule ; ici, ce qui demande une décision',ghl:'Formations prêtes à importer dans GoHighLevel'};
  document.getElementById('subtitle').textContent = SUBS[t]||'Pipeline de production des formations';

  // Bandeau santé : sur TOUS les onglets (Héla vit dans « audio », pas dans « prod »).
  // Une machine morte ou périmée doit se voir partout.
  document.getElementById('health').innerHTML = healthBannerHtml();

  // Une recherche en cours remplace la vue de l'onglet (les onglets restent visibles).
  if (requeteRecherche()) { renderRecherche(); return; }
  if (t==='audio')      renderReviewCards(AUDIO_STAGES, pc, 'Rien à réviser côté voix pour l\'instant.');
  else if (t==='video') renderReviewCards(VIDEO_STAGES, pc, 'Aucune vidéo à regarder pour l\'instant.');
  else if (t==='prod')  renderProduction(pc);
  else if (t==='ghl')   renderGhl(pc);
}

// Bandeau santé PAR MACHINE (audit 2026-07-02) : une puce par worker et par machine
// (Mac + Nitro), version affichée, rouge si erreur/code périmé/travail coincé.
// N'affiche que les machines qui ont un problème — silence = tout va bien.
function healthBannerHtml(){
  var ms = XGCockpit.machinesState(DATA && DATA.healthAll, Date.now(), DATA && DATA.pending);
  if (ms.show) {
    var bad = ms.machines.filter(function(m){ return m.level === 'error' || m.level === 'alert'; });
    if (!bad.length) return '';
    var chips = bad.map(function(m){
      var why = m.status === 'stale-version' || m.staleVersion ? 'code périmé ('+esc(m.version)+')'
        : m.status === 'error' ? 'erreur au dernier passage'
        : 'silencieux depuis '+Math.round(m.ageMin)+' min avec du travail en attente';
      return '<div class="health-down">⚠ '+esc(m.worker)+' sur '+esc(m.host)+' : '+why
        + ' <span style="opacity:0.7;font-weight:400;font-size:11px">· '+esc(m.version)+'</span></div>';
    }).join('');
    return chips;
  }
  // Repli legacy (transition) : l'ancienne ligne unique si aucune ligne par machine.
  var st = XGCockpit.healthState(DATA && DATA.health, Date.now(), DATA && DATA.pending);
  if (!st.show) return '';
  var ver = st.version && st.version !== 'correction-loop' ? ' <span style="opacity:0.7;font-weight:400;font-size:11px">· worker '+esc(st.version)+'</span>' : '';
  if (st.level === 'idle') {
    return '<div class="health-idle">💤 Boucle de correction au repos — rien en attente.'+ver+'</div>';
  }
  var msg = st.level === 'error'
    ? '⚠ La boucle de correction a signalé une erreur à son dernier passage.'
    : '⚠ '+st.pending+' correction'+(st.pending>1?'s':'')+' en attente et la boucle ne tourne plus depuis '+Math.round(st.ageMin)+' min — réveille le Mac (ou relance la boucle).';
  return '<div class="health-down">'+msg+ver+'</div>';
}

// ───────────────────────── Onglets Audio / Vidéo ─────────────────────────

// Cartes de formation pour une phase de révision (taskStages = AUDIO_STAGES ou VIDEO_STAGES).
// N'affiche QUE les formations qui ont du travail dans cette phase.
function renderReviewCards(taskStages, pc, emptyMsg){
  var byCourse = {};
  DATA.lessons.forEach(function(l){
    if (!(l.pipeline_stage in taskStages)) return;
    (byCourse[l.course_id] = byCourse[l.course_id] || []).push(l);
  });

  var courses = DATA.courses.filter(function(c){ return (byCourse[c.id]||[]).length > 0; })
    .sort(function(a,b){ return (byCourse[b.id].length - byCourse[a.id].length) || (a.sort_order||0)-(b.sort_order||0); });

  if (!courses.length){ document.getElementById('view').innerHTML = '<div class="allgood">🎉 '+esc(emptyMsg)+'</div>'; return; }

  var html = courses.map(function(c){
    var s = pc[c.id];
    var t = STAGE_ORDER.reduce(function(a,k){return a+s[k];},0);
    var tasks = byCourse[c.id].slice().sort(function(a,b){
      return taskStages[a.pipeline_stage]-taskStages[b.pipeline_stage] || (a.sort_order||0)-(b.sort_order||0);
    });
    // Correctif 11 : « à faire » = ce qui demande un geste. Les videos en fabrication
    // s'affichent a part (« en fabrication »), elles ne sont pas du travail pour elle.
    var n = tasks.filter(function(l){ return taskStages !== VIDEO_STAGES || XGCockpit.estActionnableVideo(l.pipeline_stage); }).length;
    var enFab = tasks.length - n;
    var bar = STAGE_ORDER.map(function(k){
      var p = t ? s[k]/t*100 : 0;
      return p>0 ? '<span style="width:'+p+'%;background:'+STAGE[k].color+'" title="'+STAGE[k].label+': '+s[k]+'"></span>' : '';
    }).join('');
    var saved = localStorage.getItem('rev_open_'+tab()+'_'+c.id);
    var open = saved!=null ? saved==='1' : false;
    var chev = '<span class="revchev" id="revchev-'+c.id+'">'+(open?'▾':'▸')+'</span>';
    return '<div class="revcard">'
      + '<div class="revhead" id="revhead-'+c.id+'" role="button" tabindex="0"'
      +   ' aria-expanded="'+(open?'true':'false')+'" aria-controls="revbody-'+c.id+'"'
      +   ' onclick="toggleRevCard(\''+c.id+'\')"'
      +   ' onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();toggleRevCard(\''+c.id+'\')}">'
      +   chev
      +   '<span class="revtitle">'+esc(c.title)+'</span>'
      +   (n ? '<span class="revbadge">'+n+' à faire</span>' : '<span class="revbadge" style="opacity:.7">rien à faire</span>')
      +   (enFab ? '<span class="revbadge" style="background:rgba(148,163,184,0.18);color:#CBD5E1">'+enFab+' en fabrication</span>' : '')
      + '</div>'
      + '<div class="stagebar revbar">'+bar+'</div>'
      + '<div class="revsub">Voix <b>'+XGCockpit.voiceDoneCount(s)+'/'+t+'</b> · Vidéo <b>'+s.done+'/'+t+'</b></div>'
      + '<div class="revbody'+(open?'':' collapsed')+'" id="revbody-'+c.id+'">'+reviewerRowsGrouped(tasks)+'</div>'
      + '</div>';
  }).join('');
  document.getElementById('view').innerHTML = html;
}

// ───────────────────────── Onglet Production (ex « Gestion ») ─────────────────────────

// Temps de revue réel (2026-11-25) : minutes actives dans l'app (onglet visible + geste
// ou média qui joue), par personne. Nicolas est caché : c'est le temps des réviseuses.
function sectionTempsRevue(){
  var gens = XGCockpit.tempsRevueParPersonne(DATA.tempsRevue, jourMontreal(0), ['nicolas']);
  var duree = function(m){ m = Math.max(0, Math.round(m||0)); return m < 60 ? m+' min' : Math.floor(m/60)+' h'+(m%60 ? ' '+String(m%60).padStart(2,'0') : ''); };
  var heure = function(iso){ return iso ? new Date(iso).toLocaleTimeString('fr-CA', {timeZone:'America/Montreal', hour:'2-digit', minute:'2-digit'}) : ''; };
  var rows = gens.map(function(p){
    var a = p.aujourdhui;
    var detail = a
      ? 'voix '+duree(a.voix)+' · vidéo '+duree(a.video)+(a.autres ? ' · listes '+duree(a.autres) : '')+' · de '+heure(a.debut)+' à '+heure(a.fin)
      : 'pas encore aujourd’hui';
    return '<div class="qrow" style="--c:#3B82F6;cursor:default">'
      + '<span class="qname">'+esc(p.nom)+' : '+(a ? duree(a.minutes) : '0 min')+' aujourd’hui</span>'
      + '<span class="qctx">'+esc(detail)+'</span>'
      + '<span class="qwhy">7 jours : '+duree(p.semaine)+' ('+p.joursActifs+' j)</span></div>';
  }).join('');
  return '<div class="sec"><h2>⏱ Temps de revue</h2><div class="hint">Minutes réellement actives dans l’app : onglet ouvert devant elle, avec un geste dans les 2 dernières minutes ou un audio / une vidéo qui joue. Compté depuis le 25 novembre 2026.</div>'
    + (rows || '<div class="hint">Personne n’a encore travaillé dans l’app depuis la mise en place.</div>') + '</div>';
}

function renderProduction(pc){
  var lessons = DATA.lessons;
  var m = byStage(lessons);
  var counts = {}; STAGE_ORDER.forEach(function(s){counts[s]=m[s].length});

  var doneN = counts.done, tot = lessons.length;
  var pctv = tot ? Math.round(doneN/tot*100) : 0;
  var html = '<div class="sec"><h2>📈 Vue d\'ensemble</h2><div class="hint">'
    + DATA.courses.length + ' formations · ' + tot + ' leçons · ' + doneN + ' prêtes (' + pctv + '%)</div></div>';

  html += sectionTempsRevue();

  html += sectionList('video_production', m.video_production);
  html += sectionList('video_redo', m.video_redo);

  // Corrections EN ÉCHEC (status=error), dédupées par lesson_key + note.
  if (DATA.failed && DATA.failed.length){
    var failMap = {};
    DATA.failed.forEach(function(c){
      var k = c.lesson_key + '|' + c.correction_note;
      if (!failMap[k]) failMap[k] = {c:c, n:0, att:0};
      failMap[k].n++; failMap[k].att = Math.max(failMap[k].att, c.attempts||0);
    });
    var failRows = Object.keys(failMap).map(function(k){
      var f = failMap[k], c = f.c;
      var why = f.att + ' tentative'+(f.att>1?'s':'') + (f.n>1 ? ' · '+f.n+' re-soumissions' : '');
      return '<a class="qrow" style="--c:#E74C3C" href="review.html?key='+encodeURIComponent(c.lesson_key)+'">'
        + '<span class="qname">'+esc(c.correction_note)+'</span>'
        + '<span class="qctx">'+esc(CT[(c.lesson_key||'').split('/')[0]]||c.lesson_key)+'</span>'
        + '<span class="qwhy">'+esc(why)+'</span>'
        + '<span class="qarrow">→</span></a>';
    }).join('');
    html += '<div class="sec"><h2>⚠ Corrections en échec <span class="count">'+Object.keys(failMap).length+'</span></h2>'
          + '<div class="hint">Le système a abandonné après plusieurs essais. Souvent un glitch audio à refaire via « 🔁 Se répète » (pas un changement de texte).</div>'+failRows+'</div>';
  }

  // Corrections à trancher (needs_review) — les plus vieilles d'abord + pastille d'attente.
  if (DATA.needsReview.length){
    var ARROW_NR = /(?:->|=>|→|➜)/;
    var nrRows = DATA.needsReview.map(function(c){
      var ageJours = Math.floor((Date.now() - new Date(c.created_at).getTime()) / 86400000);
      var ageBadge = '';
      if (ageJours >= 7) ageBadge = '<span style="color:#E74C3C;font-size:10px;font-weight:700;white-space:nowrap">⏳ '+ageJours+' j</span>';
      else if (ageJours >= 2) ageBadge = '<span style="color:#F39C12;font-size:10px;white-space:nowrap">'+ageJours+' j</span>';
      // Bouton « corriger dans la source » : pour un « mot → mot » localisé (sentence_index),
      // un clic convertit la demande en flag de phrase 'partial' — le circuit crayon fait le
      // reste (édition du .md canonique, commit, régénération). C'est le chemin doctrine pour
      // les homographes que le garde-fou dico refuse (cotes→cotés, marche→marché…).
      var srcBtn = (ARROW_NR.test(c.correction_note||'') && c.sentence_index != null && c.id)
        ? '<span class="qwhy" style="cursor:pointer;color:#2ECC71;font-weight:700" '
          + 'onclick="event.preventDefault();event.stopPropagation();convertToSourceEdit(\''+c.id+'\', this)">✏️ corriger dans la source</span>'
        : '';
      return '<a class="qrow" style="--c:#A855F7" href="review.html?key='+encodeURIComponent(c.lesson_key)+'">'
        + '<span class="qname">'+esc(c.correction_note)+'</span>'
        + ageBadge
        + srcBtn
        + '<span class="qctx">'+esc(CT[(c.lesson_key||'').split('/')[0]]||c.lesson_key)+'</span>'
        + '<span class="qarrow">→</span></a>';
    }).join('');
    html += '<div class="sec"><h2>👁️ Corrections à trancher <span class="count">'+DATA.needsReview.length+'</span></h2>'
          + '<div class="hint">Demandes de Héla qui changent le texte. « ✏️ corriger dans la source » convertit en réécriture de phrase (le pipeline édite le .md et régénère tout seul). Les plus vieilles en premier.</div>'+nrRows+'</div>';
  }

  // Réécritures de phrases (crayon) pas encore appliquées — le circuit qui était
  // un trou noir (audit 2026-07-02) devient une file visible avec âge et raison.
  if (DATA.sflags && DATA.sflags.length){
    var sfCount = { active:0, skipped:0, autre:0 };
    var sflagRows = DATA.sflags.filter(function(f){
      return f.auto_status == null || f.auto_status === 'processing' || f.auto_status === 'skipped';
    });
    sflagRows.forEach(function(f){
      if (f.auto_status === 'skipped') sfCount.skipped++; else sfCount.active++;
    });
    if (sflagRows.length){
      var sfHtml = sflagRows.map(function(f){
        var ageJours = Math.floor((Date.now() - new Date(f.created_at).getTime()) / 86400000);
        var ageBadge = '';
        if (ageJours >= 7) ageBadge = '<span style="color:#E74C3C;font-size:10px;font-weight:700;white-space:nowrap">⏳ '+ageJours+' j</span>';
        else if (ageJours >= 2) ageBadge = '<span style="color:#F39C12;font-size:10px;white-space:nowrap">'+ageJours+' j</span>';
        var etat = f.auto_status === 'skipped'
          ? '⚠ '+(f.skip_reason || 'pas appliquée — à renvoyer depuis le crayon')
          : (f.auto_status === 'processing' ? '⚙️ en cours' : '⏳ en file');
        return '<a class="qrow" style="--c:#3498DB" href="review.html?key='+encodeURIComponent(f.lesson_key)+'">'
          + '<span class="qname">phrase #'+esc(String(f.sentence_index==null?'?':f.sentence_index))+' · '+esc(f.flag_type||'')+'</span>'
          + ageBadge
          + '<span class="qctx">'+esc(CT[(f.lesson_key||'').split('/')[0]]||f.lesson_key)+'</span>'
          + '<span class="qwhy">'+esc(etat)+'</span>'
          + '<span class="qarrow">→</span></a>';
      }).join('');
      html += '<div class="sec"><h2>✏️ Phrases à réécrire <span class="count">'+sflagRows.length+'</span></h2>'
            + '<div class="hint">'+sfCount.active+' en traitement automatique · '+sfCount.skipped+' non appliquées (raison affichée — ouvrir la leçon et « Renvoyer » depuis le crayon).</div>'
            + sfHtml + '</div>';
    }
  }

  // Textes maîtres à vérifier (md_sync_failed).
  if (DATA.syncFailed && DATA.syncFailed.length){
    var sfRows = DATA.syncFailed.map(function(c){
      return '<a class="qrow" style="--c:#E67E22" href="review.html?key='+encodeURIComponent(c.lesson_key)+'">'
        + '<span class="qname">'+esc(c.correction_note)+'</span>'
        + '<span class="qctx">'+esc(CT[(c.lesson_key||'').split('/')[0]]||c.lesson_key)+'</span>'
        + '<span class="qwhy">audio OK · texte à vérifier</span>'
        + '<span class="qarrow">→</span></a>';
    }).join('');
    html += '<div class="sec"><h2>📝 Textes maîtres à vérifier <span class="count">'+DATA.syncFailed.length+'</span></h2>'
          + '<div class="hint">Audio corrigé, mais le texte source (.md) n\'a pas pu être édité automatiquement — à corriger à la main dans Obsidian.</div>'+sfRows+'</div>';
  }

  // Rollup par formation.
  html += '<div class="sec"><h2>🗂️ Par formation</h2></div>';
  var ordered = DATA.courses.slice().sort(function(a,b){
    return (pc[b.id].voice_review+pc[b.id].voice_recheck+pc[b.id].video_redo+pc[b.id].video_production)
         - (pc[a.id].voice_review+pc[a.id].voice_recheck+pc[a.id].video_redo+pc[a.id].video_production);
  });
  html += ordered.map(function(c){
    var s = pc[c.id];
    var t = STAGE_ORDER.reduce(function(a,k){return a+s[k]},0);
    if (!t) return '';
    var bar = STAGE_ORDER.map(function(k){
      var p = t? s[k]/t*100 : 0;
      return p>0 ? '<span style="width:'+p+'%;background:'+STAGE[k].color+'" title="'+STAGE[k].label+': '+s[k]+'"></span>' : '';
    }).join('');
    var ph = XGCockpit.coursePhase(s), phase = ph.label, pcls = ph.cls;
    var bits = [];
    bits.push('Voix <b>'+XGCockpit.voiceDoneCount(s)+'/'+t+'</b>');
    bits.push('Vidéo <b>'+s.done+'/'+t+'</b>');
    if (s.video_redo) bits.push('<span style="color:#E67E22"><b>'+s.video_redo+'</b> à refaire</span>');
    return '<a class="course" href="course.html?course='+encodeURIComponent(c.id)+'">'
      + '<div class="title"><span>'+esc(c.title)+'</span><span class="phase '+pcls+'">'+phase+'</span></div>'
      + '<div class="stagebar">'+bar+'</div>'
      + '<div class="crow">'+bits.join('')+'</div></a>';
  }).join('');

  document.getElementById('view').innerHTML = html;
}

// ───────────────────────── Onglet Import GHL ─────────────────────────

function lmsMap(){ var m={}; DATA.lms.forEach(function(r){ m[r.course_id]=r; }); return m; }

function gStatusOf(rec){ return XGCockpit.gStatusOf(rec); }

// Filtre par statut GHL (demande de Nicolas, 2026-11-23) : n'afficher que les formations
// prêtes, exportées, importées ou en ligne. Les clés sont celles de gStatusOf. Le choix est
// gardé dans ce navigateur seulement (try/catch : navigation privée = « Toutes »).
var GHL_FILTRES = [
  { key:'all',      label:'Toutes' },
  { key:'pret',     label:'Prêtes',       title:'Terminées, JSON pas encore exporté' },
  { key:'exported', label:'Exportées',    title:'JSON téléchargé, pas encore marqué importé' },
  { key:'imported', label:'✅ Importées', title:'Importées dans GHL, pas encore en ligne' },
  { key:'live',     label:'🌐 En ligne',  title:'Publiées dans GHL' }
];
function ghlFiltre(){
  var f = null;
  try { f = localStorage.getItem('ghl_filtre'); } catch(e){ console.warn('[cockpit] localStorage indisponible (filtre GHL)', e); }
  return GHL_FILTRES.some(function(x){ return x.key===f; }) ? f : 'all';
}
function setGhlFiltre(f){ try { localStorage.setItem('ghl_filtre', f); } catch(e){ console.warn('[cockpit] localStorage indisponible (filtre GHL)', e); } render(); }
window.setGhlFiltre = setGhlFiltre;

// Sélection multiple (demande de Nicolas, 2026-11-23) : cocher plusieurs formations et les
// passer d'un coup à « importé » ou « en ligne ». La sélection vit en mémoire (pas dans le
// navigateur) : elle survit au rafraîchissement automatique aux 2 min, pas au rechargement.
// À chaque rendu, on ne garde que les formations visibles : changer de filtre ne laisse
// jamais une formation cachée cochée en douce.
var GHL_SEL = new Set();
var GHL_VISIBLES = [];   // ids affichés au dernier rendu (pour « Tout sélectionner »)
var GHL_EN_COURS = false; // une action groupée tourne : boutons gelés

function ghlToggle(courseId, coche){
  if (coche) GHL_SEL.add(courseId); else GHL_SEL.delete(courseId);
  majBarreGroupee();
}
window.ghlToggle = ghlToggle;

function ghlToutCocher(coche){
  GHL_SEL.clear();
  if (coche) GHL_VISIBLES.forEach(function(id){ GHL_SEL.add(id); });
  document.querySelectorAll('.ghlsel').forEach(function(cb){ cb.checked = GHL_SEL.has(cb.dataset.id); });
  majBarreGroupee();
}
window.ghlToutCocher = ghlToutCocher;

// Met à jour la barre d'actions groupées sans redessiner les cartes.
function majBarreGroupee(){
  var n = GHL_SEL.size, tot = GHL_VISIBLES.length;
  var tout = document.getElementById('ghl-tout');
  if (tout){ tout.checked = tot>0 && n===tot; tout.indeterminate = n>0 && n<tot; }
  var cpt = document.getElementById('ghl-sel-n');
  if (cpt) cpt.textContent = n ? n+' sélectionnée'+(n>1?'s':'') : 'Aucune sélectionnée';
  document.querySelectorAll('.ghlbulk-btn').forEach(function(b){ b.disabled = !n || GHL_EN_COURS; });
  document.querySelectorAll('.ghlcard').forEach(function(card){ card.classList.toggle('sel', GHL_SEL.has(card.dataset.id)); });
}

// Applique un statut à toutes les formations cochées, une à la fois (pas de rafale sur
// Supabase), après confirmation. Les échecs sont comptés et restent cochés pour réessayer.
function ghlMarkSelection(status){
  var ids = GHL_VISIBLES.filter(function(id){ return GHL_SEL.has(id); });
  if (!ids.length || GHL_EN_COURS) return;
  var quoi = status==='live' ? 'en ligne' : 'importée'+(ids.length>1?'s':'');
  if (!window.confirm('Marquer '+ids.length+' formation'+(ids.length>1?'s':'')+' '+quoi+' ?')) return;
  GHL_EN_COURS = true; majBarreGroupee();
  var msg = document.getElementById('ghl-bulk-msg');
  var ok = 0, echecs = [];
  ids.reduce(function(p, id, i){
    return p.then(function(){
      if (msg) msg.textContent = 'Enregistrement '+(i+1)+' / '+ids.length+'…';
      return ghlMarkPromise(id, status).then(function(){ ok++; GHL_SEL.delete(id); })
        .catch(function(e){ echecs.push(id+' ('+e.message+')'); });
    });
  }, Promise.resolve()).then(function(){
    GHL_EN_COURS = false;
    render();
    var m = document.getElementById('ghl-bulk-msg');
    if (m) m.textContent = ok+' formation'+(ok>1?'s':'')+' mise'+(ok>1?'s':'')+' à jour'
      + (echecs.length ? ' — '+echecs.length+' en erreur, toujours cochée'+(echecs.length>1?'s':'')+' : '+echecs.join(', ') : '.');
  });
}
window.ghlMarkSelection = ghlMarkSelection;

function renderGhl(pc){
  var fin = finishedCourses(pc).sort(function(a,b){ return (a.sort_order||0)-(b.sort_order||0); });
  if (!fin.length){ document.getElementById('view').innerHTML = '<div class="allgood">Aucune formation prête à importer pour l\'instant. Termine d\'abord la révision audio + vidéo.</div>'; return; }
  var lm = lmsMap();
  var folderOf = function(c){ var r=lm[c.id]; return (r && r.folder) ? r.folder : ''; };

  // Liste des dossiers existants -> autocomplétion (pas besoin de les pré-créer).
  var allFolders = [];
  fin.forEach(function(c){ var f=folderOf(c); if (f && allFolders.indexOf(f)===-1) allFolders.push(f); });
  allFolders.sort(function(a,b){ return a.localeCompare(b,'fr'); });
  var datalist = '<datalist id="ghl-folders">' + allFolders.map(function(f){ return '<option value="'+esc(f)+'">'; }).join('') + '</datalist>';

  // Filtre par statut : compte de chaque statut (affiché sur les boutons), puis on ne garde
  // que les formations du statut choisi. L'autocomplétion des dossiers, elle, garde tout.
  var filtre = ghlFiltre();
  var compte = { all: fin.length, pret: 0, exported: 0, imported: 0, live: 0 };
  fin.forEach(function(c){ compte[gStatusOf(lm[c.id]).key]++; });
  var vis = filtre==='all' ? fin : fin.filter(function(c){ return gStatusOf(lm[c.id]).key===filtre; });
  GHL_VISIBLES = vis.map(function(c){ return c.id; });
  Array.from(GHL_SEL).forEach(function(id){ if (GHL_VISIBLES.indexOf(id)===-1) GHL_SEL.delete(id); });
  var groupee = !vis.length ? '' : '<div class="ghlbulk">'
    + '<label class="ghlbulk-tout"><input type="checkbox" id="ghl-tout" onchange="ghlToutCocher(this.checked)"> Tout sélectionner ('+vis.length+')</label>'
    + '<span id="ghl-sel-n" class="ghlbulk-n"></span>'
    + '<button type="button" class="ghlbtn ghlbulk-btn" onclick="ghlMarkSelection(\'imported\')">✅ Marquer importé</button>'
    + '<button type="button" class="ghlbtn ghlbulk-btn" onclick="ghlMarkSelection(\'live\')">🌐 Marquer en ligne</button>'
    + '<span id="ghl-bulk-msg" class="ghlmeta" style="margin:0"></span>'
    + '</div>';
  var barre = '<div class="ghlfiltres" role="group" aria-label="Filtrer par statut GHL">'
    + GHL_FILTRES.map(function(x){
        return '<button type="button" class="ghlfilt'+(x.key===filtre?' on':'')+'"'
          + ' aria-pressed="'+(x.key===filtre)+'"'
          + (x.title?' title="'+esc(x.title)+'"':'')
          + ' onclick="setGhlFiltre(\''+x.key+'\')">'+x.label+' <span class="n">'+compte[x.key]+'</span></button>';
      }).join('')
    + '</div>';

  // Grouper par dossier : dossiers alpha d'abord, « Sans dossier » en dernier.
  var groups = {};
  vis.forEach(function(c){ (groups[folderOf(c)] = groups[folderOf(c)]||[]).push(c); });
  var folderKeys = Object.keys(groups).filter(function(f){return f;}).sort(function(a,b){ return a.localeCompare(b,'fr'); });
  if (groups['']) folderKeys.push('');

  function cardHtml(c){
    var rec = lm[c.id], st = gStatusOf(rec);
    var meta = '';
    if (rec){
      if (rec.imported_at) meta = 'Importé le '+new Date(rec.imported_at).toLocaleDateString('fr-CA')+(rec.updated_by?' par '+esc(rec.updated_by):'');
      else if (rec.exported_at) meta = 'Exporté le '+new Date(rec.exported_at).toLocaleDateString('fr-CA')+' — à uploader dans GHL';
    }
    var curFolder = (rec && rec.folder) ? rec.folder : '';
    var coche = GHL_SEL.has(c.id);
    return '<div class="ghlcard'+(coche?' sel':'')+'" id="ghlcard-'+c.id+'" data-id="'+esc(c.id)+'">'
      + '<div class="ghlhead"><label class="ghlpick"><input type="checkbox" class="ghlsel" data-id="'+esc(c.id)+'"'+(coche?' checked':'')
      +   ' onchange="ghlToggle(this.dataset.id, this.checked)" aria-label="Sélectionner '+esc(c.title)+'">'
      +   '</label><a class="ghltitle" href="course.html?course='+encodeURIComponent(c.id)+'" title="Voir le détail des leçons">'+esc(c.title)+'</a><span class="gstat '+st.key+'">'+st.label+'</span></div>'
      + (meta?'<div class="ghlmeta">'+meta+'</div>':'')
      + '<div class="ghlbtns">'
      +   '<button class="ghlbtn primary" onclick="ghlExport(\''+c.id+'\')">⬇ Exporter le JSON GHL</button>'
      +   '<button class="ghlbtn" onclick="ghlMark(\''+c.id+'\',\'imported\')">✅ Marquer importé</button>'
      +   '<button class="ghlbtn" onclick="ghlMark(\''+c.id+'\',\'live\')">🌐 Marquer en ligne</button>'
      + '</div>'
      + '<div class="ghlmeta" style="margin-top:8px;display:flex;align-items:center;gap:6px;flex-wrap:wrap">'
      +   '<span>📁 Dossier :</span>'
      +   '<input class="ghlfolder" list="ghl-folders" value="'+esc(curFolder)+'" placeholder="aucun"'
      +     ' onchange="setGhlFolder(\''+c.id+'\', this.value)"'
      +     ' style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.15);color:#F0F0F0;border-radius:6px;padding:4px 8px;font-family:inherit;font-size:12px;max-width:220px">'
      + '</div>'
      + '<div class="ghlmeta" id="ghlmsg-'+c.id+'" style="margin-top:8px"></div>'
      + '</div>';
  }

  var html = datalist + '<div class="sec"><div class="hint">Formations 100% terminées, rangées par dossier. Exporte le JSON, uploade-le dans GoHighLevel Memberships, puis marque-la comme importée. Tape un dossier sur une formation pour la regrouper (l\'autocomplétion propose les dossiers existants).</div></div>';
  html += barre + groupee;
  if (!vis.length){
    var noms = { pret:'prête à exporter', exported:'exportée', imported:'importée', live:'en ligne' };
    html += '<div class="allgood">Aucune formation '+noms[filtre]+' pour l\'instant.</div>';
  }
  folderKeys.forEach(function(f){
    var label = f ? '📁 '+esc(f) : '📂 Sans dossier';
    html += '<div class="ghlfolderhead" style="margin:18px 0 9px;font-size:13px;font-weight:700;color:#CBD5E1;border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:5px">'+label+' <span style="color:#7681a0;font-weight:500">('+groups[f].length+')</span></div>';
    html += groups[f].map(cardHtml).join('');
  });
  document.getElementById('view').innerHTML = html;
  majBarreGroupee();
}

function ghlMsg(courseId, txt){ var e = document.getElementById('ghlmsg-'+courseId); if (e) e.textContent = txt; }

// Upsert d'une ligne course_lms_status (merge sur course_id+target).
function upsertCourseLms(courseId, patch){
  var body = Object.assign({ course_id: courseId, target: 'ghl', updated_by: (localStorage.getItem('rn')||'Anonyme').trim(), updated_at: new Date().toISOString() }, patch);
  return fetch(API + '/course_lms_status?on_conflict=course_id,target', {
    method: 'POST',
    headers: Object.assign({}, H, { 'Content-Type':'application/json', 'Prefer':'resolution=merge-duplicates,return=representation' }),
    body: JSON.stringify(body)
  }).then(function(r){ if(!r.ok) return r.text().then(function(t){throw new Error('HTTP '+r.status+' '+t.slice(0,80))}); return r.json(); });
}

// Exporter le JSON GHL d'un cours (réutilise GhlPayload) + marquer "exported".
function ghlExport(courseId){
  ghlMsg(courseId, 'Génération du JSON…');
  window.GhlPayload.buildForCourse(courseId).then(function(payload){
    window.GhlPayload.downloadAsFile(payload, courseId+'-ghl-import.json');
    var now = new Date().toISOString();
    return upsertCourseLms(courseId, { status:'exported', exported_at: now }).then(function(rows){
      var rec = (rows&&rows[0]) || {course_id:courseId, status:'exported', exported_at:now};
      // MAJ locale + re-render de la carte.
      DATA.lms = DATA.lms.filter(function(x){return x.course_id!==courseId}); DATA.lms.push(rec);
      render();
      ghlMsg(courseId, 'JSON téléchargé. Uploade-le dans GHL puis clique « Marquer importé ».');
    });
  }).catch(function(e){ ghlMsg(courseId, 'Erreur : '+e.message); });
}
window.ghlExport = ghlExport;

// Enregistre le statut d'un cours (importé / en ligne) et met DATA.lms à jour, sans redessiner.
// Partagé par le bouton d'une carte (ghlMark) et l'action groupée (ghlMarkSelection).
function ghlMarkPromise(courseId, status){
  var patch = { status: status };
  if (status==='imported') patch.imported_at = new Date().toISOString();
  if (status==='live') patch.live_at = new Date().toISOString();
  // Marque aussi les leçons comme pushed côté GHL (suivi par leçon existant).
  var also = (status==='imported' && window.GhlPayload && window.GhlPayload.markCoursePushed)
    ? window.GhlPayload.markCoursePushed(courseId, 'ghl').catch(function(){return null}) : Promise.resolve();
  return Promise.all([upsertCourseLms(courseId, patch), also]).then(function(res){
    var rec = (res[0]&&res[0][0]) || Object.assign({course_id:courseId}, patch);
    DATA.lms = DATA.lms.filter(function(x){return x.course_id!==courseId}); DATA.lms.push(rec);
  });
}

// Marquer un cours importé / en ligne (bouton d'une carte).
function ghlMark(courseId, status){
  ghlMsg(courseId, 'Enregistrement…');
  ghlMarkPromise(courseId, status).then(function(){ render(); })
    .catch(function(e){ ghlMsg(courseId, 'Erreur : '+e.message); });
}
window.ghlMark = ghlMark;

// Assigner / changer le dossier d'une formation (course_lms_status.folder). Saisie libre, vide = aucun.
function setGhlFolder(courseId, value){
  var folder = (value||'').trim() || null;
  ghlMsg(courseId, 'Enregistrement du dossier…');
  upsertCourseLms(courseId, { folder: folder }).then(function(rows){
    var rec = (rows&&rows[0]) || Object.assign({course_id:courseId, target:'ghl', folder:folder});
    DATA.lms = DATA.lms.filter(function(x){return x.course_id!==courseId}); DATA.lms.push(rec);
    render();
  }).catch(function(e){ ghlMsg(courseId, 'Erreur dossier : '+e.message); });
}
window.setGhlFolder = setGhlFolder;

// ── Conversion « à trancher » -> édition de la source (audit 2026-07-02) ──
// Chemin doctrine pour les homographes (cotes→cotés, marche→marché…) : le
// garde-fou refuse la règle dico (elle casserait d'autres phrases), la bonne
// correction est d'éditer le .md SOURCE. Un clic crée un sentence_flag
// 'partial' que le worker crayon applique (édition + commit + régén), puis la
// correction est fermée en 'done' applied_mode=source-edit.
function convertToSourceEdit(id, el){
  var c = (DATA && DATA.needsReview || []).filter(function(x){ return String(x.id) === String(id); })[0];
  if (!c) return;
  var parts = String(c.correction_note||'').split(/(?:->|=>|→|➜)/);
  if (parts.length < 2) return;
  var nettoie = function(s){ return String(s||'').trim().replace(/^[\s'"«»(]+/,'').replace(/[\s'"«»).,;:!?…]+$/,''); };
  var from = nettoie(parts[0]);
  var to = nettoie(parts[1]);
  if (!from || !to || from === to) { if (el) el.textContent = '⚠ note illisible'; return; }
  if (el) { el.textContent = '⏳…'; el.style.pointerEvents = 'none'; }
  var wh = Object.assign({}, window.XG.H, {'Content-Type':'application/json','Prefer':'return=minimal'});
  fetch(window.XG.API + '/sentence_flags', {
    method: 'POST',
    headers: wh,
    body: JSON.stringify({
      lesson_key: c.lesson_key,
      sentence_index: c.sentence_index,
      flag_type: 'partial',
      original_text: c.correction_note, // colonne NOT NULL — trace lisible de l'origine
      partial_original: from,
      partial_replacement: to,
      note: '[cockpit] converti depuis la correction ' + c.id + ' (' + (c.requested_by||'?') + ')',
      reviewer_name: localStorage.getItem('rn') || 'Nicolas',
    }),
  }).then(function(r){
    if (!r.ok) throw new Error('HTTP '+r.status);
    return fetch(window.XG.API + '/correction_requests?id=eq.'+encodeURIComponent(c.id), {
      method: 'PATCH',
      headers: wh,
      body: JSON.stringify({
        status: 'done',
        applied_mode: 'source-edit',
        reason: 'convertie en édition de la source (crayon) depuis le cockpit',
        completed_at: new Date().toISOString(),
      }),
    });
  }).then(function(r){
    if (r && !r.ok) throw new Error('PATCH HTTP '+r.status);
    if (el) { el.textContent = '✓ envoyé au crayon'; }
  }).catch(function(e){
    if (el) { el.textContent = '⚠ '+e.message; el.style.pointerEvents = ''; }
  });
}
