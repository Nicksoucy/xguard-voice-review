/**
 * lib/cockpit-logic.js — Logique metier PURE du cockpit (calculs, agregations, mapping de statuts).
 *
 * Extrait de cockpit.js pour etre testable hors navigateur. Aucune dependance au DOM ni aux
 * globals : tout passe en parametre. Export double :
 *   - navigateur : window.XGCockpit (charge via <script src="lib/cockpit-logic.js">)
 *   - Node/vitest : require('lib/cockpit-logic.js')
 * Garder ce fichier SANS dependance externe (chargeable en 1er, comme app-config.js).
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.XGCockpit = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Ordre canonique des etapes du pipeline (cle = pipeline_stage de lesson_status_full).
  var STAGE_ORDER = [
    'voice_review',
    'voice_recheck',
    'video_production',
    'video_redo',
    'video_review',
    'done',
  ];

  // Somme des lecons reellement produites d'un cours (toutes etapes valides, hors conteneurs vides).
  function sumStages(s) {
    return STAGE_ORDER.reduce(function (a, k) {
      return a + (s[k] || 0);
    }, 0);
  }

  // Compte les lecons par etape, pour chaque cours. Une lecon dont le pipeline_stage n'est pas
  // une etape connue (conteneur vide sans voix) tombe dans not_produced.
  function perCourseCounts(courses, lessons) {
    var pc = {};
    courses.forEach(function (c) {
      pc[c.id] = {};
      STAGE_ORDER.forEach(function (s) {
        pc[c.id][s] = 0;
      });
      pc[c.id].not_produced = 0;
    });
    lessons.forEach(function (l) {
      if (pc[l.course_id] && l.pipeline_stage in pc[l.course_id])
        pc[l.course_id][l.pipeline_stage]++;
      else if (pc[l.course_id]) pc[l.course_id].not_produced++;
    });
    return pc;
  }

  // Une formation est "finie" si elle a >=1 lecon produite et que TOUTES ses lecons produites sont
  // a done. Les conteneurs vides (not_produced) sont ignores — sinon une formation comme MET
  // (125 vraies lecons finies + 28 conteneurs vides) serait exclue a tort.
  function finishedCourses(courses, pc) {
    return courses.filter(function (c) {
      var s = pc[c.id];
      if (!s) return false;
      var total = sumStages(s);
      return total > 0 && s.done === total;
    });
  }

  // Une lecon de l'onglet video demande-t-elle un geste a la reviseuse ? (seulement la revue)
  function estActionnableVideo(stage) {
    return stage === 'video_review';
  }

  // Compteurs par onglet du cockpit (badges). lms = lignes course_lms_status (target ghl).
  function tabCounts(courses, lessons, lms, pc, audioStages, videoStages) {
    var c = { audio: 0, video: 0, prod: 0, done: 0, ghl: 0 };
    // Correctif 11 (chantier 03) : le badge d'un onglet ne compte que ce que la reviseuse
    // PEUT FAIRE. Les videos en fabrication (video_production, video_redo) sont montrees dans
    // l'onglet video comme des nouvelles, mais « rien a faire » : elles gonflaient le
    // compteur. Et comme elles etaient dans videoStages, le `else if` ne les comptait plus
    // jamais dans Production (badge Production a 0 depuis le 2026-08-25).
    lessons.forEach(function (l) {
      var st = l.pipeline_stage;
      if (st in audioStages) c.audio++;
      else if (st in videoStages && estActionnableVideo(st)) c.video++;
      if (st === 'video_production' || st === 'video_redo') c.prod++;
    });
    var fin = finishedCourses(courses, pc);
    c.done = fin.length;
    // GHL : formations finies pas encore importees (action restante).
    var lmsByCourse = {};
    (lms || []).forEach(function (r) {
      lmsByCourse[r.course_id] = r;
    });
    c.ghl = fin.filter(function (co) {
      var r = lmsByCourse[co.id];
      return !r || (r.status !== 'imported' && r.status !== 'live');
    }).length;
    return c;
  }

  // Regroupe et trie les lecons par etape (pour les listes de la vue Production).
  function byStage(lessons) {
    var m = {};
    STAGE_ORDER.forEach(function (s) {
      m[s] = [];
    });
    lessons.forEach(function (l) {
      if (m[l.pipeline_stage]) m[l.pipeline_stage].push(l);
    });
    Object.keys(m).forEach(function (s) {
      m[s].sort(function (a, b) {
        return (
          (a.course_id + '').localeCompare(b.course_id) || (a.sort_order || 0) - (b.sort_order || 0)
        );
      });
    });
    return m;
  }

  // Mapping du statut d'import GHL (course_lms_status.status) vers {key,label} d'affichage.
  function gStatusOf(rec) {
    if (!rec) return { key: 'pret', label: 'PRÊT' };
    if (rec.status === 'live') return { key: 'live', label: 'EN LIGNE' };
    if (rec.status === 'imported') return { key: 'imported', label: 'IMPORTÉ' };
    if (rec.status === 'exported') return { key: 'exported', label: 'EXPORTÉ' };
    return { key: 'pret', label: 'PRÊT' };
  }

  // Nombre de lecons dont la VOIX est reglee : le total moins celles qui attendent
  // encore une revue ou une re-ecoute.
  //
  // POURQUOI CETTE FONCTION EXISTE (6 aout 2026)
  // Le cockpit affichait « Voix t/t » en dur — le numerateur ETAIT le denominateur,
  // donc toujours 100 %. Hela voyait « Voix 17/17 » juste au-dessus d'un badge
  // « 1 a faire » : deux chiffres qui se contredisent sur la meme carte. Le calcul
  // juste dormait ici, utilise seulement pour choisir un libelle de phase.
  function voiceDoneCount(s) {
    return sumStages(s) - (s.voice_review || 0) - (s.voice_recheck || 0);
  }

  // Phase d'une formation d'apres ses compteurs : Pret LMS / Phase video / Phase voix.
  function coursePhase(s) {
    var t = sumStages(s);
    var voiceDone = voiceDoneCount(s);
    if (t > 0 && s.done === t) return { cls: 'ready', label: '✅ Prêt LMS' };
    if (voiceDone === t) return { cls: 'video', label: '🎬 Phase vidéo' };
    return { cls: 'voice', label: '🎙️ Phase voix' };
  }

  // Etat de sante de la boucle de correction (Nitro). nowMs = Date.now() injecte (testable).
  // pendingNow = nb de corrections actuellement 'pending' (fetch frais cote cockpit) — sert a ne
  // PAS crier au loup quand le Mac dort mais qu'il n'y a rien a traiter (fausse alerte).
  // Retourne un niveau :
  //   'error' (rouge)  : le worker a signale une erreur — toujours alerter, meme battement recent.
  //   'alert' (rouge)  : >15 min sans battement ET des corrections en attente (travail coince).
  //   'idle'  (gris)   : >15 min sans battement mais rien en attente (Mac endormi, file vide).
  //   sinon show=false : battement recent.
  function healthState(health, nowMs, pendingNow) {
    if (!health || !health.last_heartbeat) return { show: false };
    var ageMin = (nowMs - new Date(health.last_heartbeat).getTime()) / 60000;
    if (health.status === 'error')
      return { show: true, level: 'error', error: true, ageMin: ageMin, version: health.version };
    if (ageMin <= 15) return { show: false, ageMin: ageMin };
    // Travail reel en attente = max du fetch frais et du compteur du dernier run du worker.
    var hbPending = (health.next_jobs && health.next_jobs.pending) || 0;
    var pending = Math.max(pendingNow || 0, hbPending);
    if (pending > 0)
      return { show: true, level: 'alert', ageMin: ageMin, pending: pending, version: health.version };
    return { show: true, level: 'idle', ageMin: ageMin, pending: 0, version: health.version };
  }

  // Etat PAR MACHINE des workers (audit 2026-07-02). Les heartbeats sont desormais
  // une ligne par machine et par worker (id "xguard-correction@HOST", "xguard-sflags@HOST"...).
  // Avant : Mac et Nitro s'ecrasaient mutuellement sur une ligne unique -> version en
  // flip-flop et panne invisible (la ligne 'nitro' est restee morte 5 jours sans alerte).
  // Niveaux par machine :
  //   'error' : status error OU stale-version (code perime) — toujours visible.
  //   'alert' : >30 min sans battement ET du travail en attente (travail coince).
  //   'idle'  : froid depuis longtemps mais rien en attente (Mac endormi = normal).
  //   'ok'    : battement recent.
  function machinesState(rows, nowMs, pendingNow) {
    var machines = (rows || [])
      .filter(function (r) { return r && r.id && r.id.indexOf('@') !== -1 && r.last_heartbeat; })
      .map(function (r) {
        var parts = r.id.split('@');
        var ageMin = (nowMs - new Date(r.last_heartbeat).getTime()) / 60000;
        var hbPending = (r.next_jobs && r.next_jobs.pending) || 0;
        var pending = Math.max(pendingNow || 0, hbPending);
        var level = 'ok';
        if (r.status === 'error' || r.status === 'stale-version') level = 'error';
        else if (ageMin > 30 && pending > 0 && parts[0] === 'xguard-correction') level = 'alert';
        else if (ageMin > 30) level = 'idle';
        return {
          id: r.id,
          worker: parts[0].replace('xguard-', ''),
          host: parts[1],
          version: r.version || '?',
          status: r.status,
          ageMin: ageMin,
          level: level,
        };
      });
    // Version de reference = celle de la machine au battement le plus recent parmi
    // les vivantes ; toute machine vivante avec une AUTRE version = "perimee".
    var fresh = machines.filter(function (m) { return m.ageMin <= 30 && m.version && m.version !== '?'; })
      .sort(function (a, b) { return a.ageMin - b.ageMin; });
    var ref = fresh.length ? fresh[0].version : null;
    // Une version differente ne prouve rien si la machine n'a pas battu DEPUIS que le
    // nouveau code tourne ailleurs (2026-11-12 : six bandeaux rouges a 08 h 13 apres deux
    // commits pousses a 08 h 07 et 08 h 11 ; les jobs horaires du Mac affichaient le commit
    // de leur dernier passage, a jour a ce moment-la). Perimee = a battu APRES la plus
    // ancienne machine vivante qui porte deja la version de reference. Un vrai retard se
    // voit au battement suivant, un cycle plus tard au pire.
    var refAgeMax = fresh.filter(function (m) { return m.version === ref; })
      .reduce(function (max, m) { return Math.max(max, m.ageMin); }, 0);
    machines.forEach(function (m) {
      m.staleVersion = !!(ref && m.ageMin <= 30 && m.version !== '?' && m.version !== ref
        && m.ageMin < refAgeMax);
      if (m.staleVersion && m.level === 'ok') m.level = 'error';
    });
    return { machines: machines, show: machines.length > 0 };
  }

  // Nom affichable d'une lecon, robuste si lesson_key est null/absent (evite un crash .split
  // qui casserait tout le rendu du cockpit sur une donnee Supabase inattendue).
  function lessonName(l) {
    if (l.short_title) return l.short_title;
    if (l.title) return l.title;
    if (l.lesson_key) return l.lesson_key.split('/').pop();
    return '?';
  }

  // ─── Pourquoi une video « en production » ou « en re-production » ne bouge pas ───
  //
  // Le cockpit disait « automatique, rien a faire » pour toutes ces lecons. Le 2026-10-27,
  // 25 d'entre elles etaient sautees a chaque heure par process-video-rerenders.mjs, pour
  // deux raisons que l'app ne montrait pas :
  //   - BARRIERE DE COURS : une seule voix du cours encore en ecoute (voice_review ou
  //     voice_recheck) bloque TOUTES les videos du cours (transpalette : 17 videos
  //     retenues par 2 voix chez Rawen) ;
  //   - FORWARD-ONLY : une video deja approuvee n'est jamais refaite par le robot, meme
  //     si la voix a change depuis (espace-clos, 10 transpalette) — il faut une decision.
  // Ces fonctions reproduisent ces deux gardes du worker a partir des seules colonnes de
  // lesson_status_full. Les autres verrous du worker (echecs de gate, anti-boucle) vivent
  // sur le Mac et ne sont pas visibles d'ici.
  var VOICE_PENDING = ['voice_review', 'voice_recheck'];

  // Derogations au forward-only : MEMES TABLES que pipeline/scripts/lib/derogations-forward-only.mjs
  // (DEROGATIONS_COURS et DEROGATIONS_LECONS, ici avec leur date seulement). Le robot refait
  // les videos approuvees AVANT la date ; celles approuvees depuis restent protegees. Sans
  // ce miroir, le cockpit dirait « decision requise » sur des videos que le robot va
  // refaire tout seul. La table par lecon passe avant celle par cours.
  var DEROGATIONS_FORWARD_ONLY = {
    transpalette: '2026-10-22', // consigne de Nicolas : refonte v2, lecons approuvees refaites
  };
  var DEROGATIONS_LECONS = {
    // fin de la transition du chapitre Batiment (decision du 2026-10-22)
    'plan-mesures-urgence/module-01-cadre-legal/03-le-regime-du-batiment': '2026-10-28',
    // seuil de 500 kg corrige (decision du 2026-10-19)
    'simdut-tmd-routier/module-08-tmd-indications-et-documents/02-seuil-500-kg-et-exceptions': '2026-10-28',
    // voix aux numeros d'articles haches dans les videos approuvees (decision du 2026-11-12)
    'travail-en-hauteur-construction/module-01-cadre-legal/01-cstc-section-2-9': '2026-11-12',
    'travail-en-hauteur-construction/module-01-cadre-legal/03-exceptions-peu-importe-hauteur': '2026-11-12',
    'travail-en-hauteur-construction/module-01-cadre-legal/04-hierarchie-2-9-2': '2026-11-12',
    // regles de rapport validees par Dan (decision du 2026-11-18)
    'redaction-rapports/module-05-preuves-photos/03-flux-terrain-xguard': '2026-11-19',
    'int-regles-communes/module-01-regles-communes/01-ton-quart-du-debut-a-la-fin': '2026-11-19',
    'int-regles-communes/module-01-regles-communes/02-tes-outils-agendrix-et-mattermost': '2026-11-19',
    'int-protocoles-01-regles-communes/module-01-regles-communes/01-les-regles-xguard-sur-tous-les-sites': '2026-11-19',
    'int-proto-westin-montreal/module-01-protocole-westin/01-le-comptoir-et-les-22-points': '2026-11-19',
    'int-proto-wilkar-21e/module-01-protocole-21e/01-les-deux-immeubles-du-21e': '2026-11-19',
    'int-proto-wilkar-700-saint-paul/module-01-protocole-700-saint-paul/01-le-700-saint-paul-ouest': '2026-11-19',
    // commentaires de Daniel Menard (decision du 2026-12-01)
    'int-agendrix/module-01-partir-du-bon-pied/04-ta-photo-et-ton-profil': '2026-12-02',
    'int-agendrix/module-02-lire-ton-app/03-la-ressource-ou-aller-et-quoi-faire': '2026-12-02',
    'int-agendrix/module-03-tes-quarts-et-demandes/02-tes-disponibilites': '2026-12-02',
    'int-agendrix/module-04-au-poste/01-pointer-ton-entree-ta-pause-ta-sortie': '2026-12-02',
    'int-agendrix/module-04-au-poste/02-quand-le-pointage-bloque-ou-que-tu-as-oublie': '2026-12-02',
    'int-agendrix/module-04-au-poste/03-messenger-et-commentaires': '2026-12-02',
    'int-rapports-mattermost/module-02-debut-du-quart/03-arriver-15-minutes-avant': '2026-12-02',
    // filet de securite, art. 2.9.3 (decisions de Nicolas du 2026-12-24)
    'travail-en-hauteur-construction/module-06-echelles-echafaudages-toitures/05-toiture-pontage': '2026-12-24',
    'travail-en-hauteur-construction/module-03-garde-corps/03-filet-de-securite': '2026-12-24',
    // promesses que GHL ne tient pas, retirees (decision de Nicolas du 2026-12-30)
    'simdut-tmd-routier/module-10-cloture-attestation/02-examen-final-et-remise-attestation': '2026-12-30',
    // « expire » lu « expiré » (decision de Nicolas du 2026-12-30)
    'tmd-routier/module-05-cloture-attestation/02-examen-final-et-remise-attestation': '2026-12-30',
    'tmd-maritime/module-08-formation-et-certificat/02-le-certificat-vient-de-l-employeur': '2026-12-30',
  };

  function derogationForwardOnly(l) {
    var avant = DEROGATIONS_LECONS[l.lesson_key] || DEROGATIONS_FORWARD_ONLY[l.course_id];
    if (!avant || !l.video_approved) return false;
    var quand = String(l.video_latest_review_at || '').slice(0, 10);
    return !!quand && quand < avant;
  }

  // Lecons dont la voix attend encore une ecoute, regroupees par cours.
  function voicesPendingByCourse(lessons) {
    var m = {};
    (lessons || []).forEach(function (l) {
      if (VOICE_PENDING.indexOf(l.pipeline_stage) === -1) return;
      (m[l.course_id] = m[l.course_id] || []).push(l);
    });
    return m;
  }

  // Ce qui empeche le robot de faire la video de cette lecon. Liste vide = rien ne la
  // retient, elle passera a son tour. Les deux raisons se cumulent : quand la barriere
  // de cours tombe, une video approuvee reste bloquee par le forward-only.
  function videoBlocks(l, pendingByCourse) {
    if (l.pipeline_stage !== 'video_production' && l.pipeline_stage !== 'video_redo') return [];
    var out = [];
    var pend = (pendingByCourse && pendingByCourse[l.course_id]) || [];
    if (pend.length) out.push({ kind: 'cours-en-ecoute', voices: pend });
    if (l.video_approved && !derogationForwardOnly(l)) out.push({ kind: 'deja-approuvee' });
    return out;
  }

  // ─── Recherche (2026-11-13, demande de Nicolas) ───
  // Cherche dans les formations et les lecons deja chargees par le cockpit : aucun appel
  // reseau. Insensible a la casse, aux accents et a l'ordre des mots ; TOUS les mots tapes
  // doivent se retrouver (titre de la lecon, titre court, cle, titre de la formation, et
  // « module 3 lecon 2 » / « m03 l02 » pour retrouver une lecon par son numero).
  function normRecherche(s) {
    return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function rechercher(requete, courses, lessons, max) {
    var vide = { cours: [], lecons: [], total: 0 };
    var q = normRecherche(requete);
    if (!q) return vide;
    // Numeros : « module 3 », « m03 » visent le numero de module ; « lecon 2 », « l02 » le
    // numero de lecon. Un chiffre seul doit etre un nombre ENTIER du texte : « 2 » ne trouve
    // pas « 02-plaque » d'un autre module ni « 256.3 ».
    var mod = null, lec = null;
    q = q.replace(/\b(?:module|mod|m)\s*0*(\d+)\b/, function (_, n) { mod = +n; return ' '; })
      .replace(/\b(?:lecon|lesson|l)\s*0*(\d+)\b/, function (_, n) { lec = +n; return ' '; });
    var mots = q.split(' ').filter(Boolean);
    var titres = {};
    (courses || []).forEach(function (c) { titres[c.id] = c.title || c.id; });
    var correspond = function (texte) {
      var n = normRecherche(texte);
      var nombres = n.match(/\d+/g) || [];
      return mots.every(function (m) {
        if (/^\d+$/.test(m)) return nombres.some(function (x) { return +x === +m; });
        return n.indexOf(m) !== -1;
      });
    };
    var cours = mod === null && lec === null
      ? (courses || []).filter(function (c) { return mots.length && correspond([c.title, c.short_title, c.id].join(' ')); })
      : [];
    var lecons = (lessons || []).filter(function (l) {
      if (mod !== null && +l.module_index !== mod) return false;
      if (lec !== null && +l.lesson_index !== lec) return false;
      return correspond([l.title, l.short_title, l.lesson_key, titres[l.course_id] || l.course_id].join(' '));
    }).sort(function (a, b) {
      return String(a.course_id).localeCompare(String(b.course_id)) || (a.sort_order || 0) - (b.sort_order || 0)
        || String(a.lesson_key).localeCompare(String(b.lesson_key));
    });
    var limite = max || 80;
    return { cours: cours, lecons: lecons.slice(0, limite), total: lecons.length };
  }

  // Temps de revue réel (vue temps_revue_jour, migration 034 du pipeline, 2026-11-25).
  // rows = lignes de la vue (une par personne et par jour, heure de Montréal).
  // Retour : une entrée par personne, la plus active aujourd'hui d'abord :
  //   { nom, aujourdhui: {minutes, voix, video, autres, debut, fin} | null,
  //     semaine: minutes des 7 derniers jours (aujourd'hui compris), joursActifs }
  // `aujourdhui` = 'AAAA-MM-JJ' (Montréal) ; `exclure` = noms à cacher (ex. 'nicolas').
  function tempsRevueParPersonne(rows, aujourdhui, exclure) {
    var cache = (exclure || []).map(function (n) { return String(n).toLowerCase(); });
    var debutSemaine = new Date(aujourdhui + 'T12:00:00Z');
    debutSemaine.setUTCDate(debutSemaine.getUTCDate() - 6);
    var limite = debutSemaine.toISOString().slice(0, 10);
    var parNom = {};
    (rows || []).forEach(function (r) {
      if (!r || !r.reviewer || cache.indexOf(r.reviewer) !== -1) return;
      var jour = String(r.jour || '').slice(0, 10);
      if (jour < limite || jour > aujourdhui) return;
      var p = parNom[r.reviewer] || (parNom[r.reviewer] = { nom: r.reviewer_affiche || r.reviewer, aujourdhui: null, semaine: 0, joursActifs: 0 });
      p.semaine += r.minutes_actives || 0;
      if (r.minutes_actives) p.joursActifs++;
      if (jour === aujourdhui) {
        p.aujourdhui = { minutes: r.minutes_actives || 0, voix: r.minutes_voix || 0, video: r.minutes_video || 0,
          autres: r.minutes_autres || 0, debut: r.debut || null, fin: r.fin || null };
      }
    });
    return Object.keys(parNom).map(function (k) { return parNom[k]; }).sort(function (a, b) {
      return ((b.aujourdhui && b.aujourdhui.minutes) || 0) - ((a.aujourdhui && a.aujourdhui.minutes) || 0)
        || b.semaine - a.semaine || String(a.nom).localeCompare(String(b.nom));
    });
  }

  return {
    tempsRevueParPersonne: tempsRevueParPersonne,
    normRecherche: normRecherche,
    rechercher: rechercher,
    STAGE_ORDER: STAGE_ORDER,
    voicesPendingByCourse: voicesPendingByCourse,
    videoBlocks: videoBlocks,
    derogationForwardOnly: derogationForwardOnly,
    lessonName: lessonName,
    sumStages: sumStages,
    perCourseCounts: perCourseCounts,
    finishedCourses: finishedCourses,
    tabCounts: tabCounts,
    estActionnableVideo: estActionnableVideo,
    byStage: byStage,
    gStatusOf: gStatusOf,
    voiceDoneCount: voiceDoneCount,
    coursePhase: coursePhase,
    healthState: healthState,
    machinesState: machinesState,
  };
});
