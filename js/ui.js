/*
 * ui.js — Interface commune (participants et administrateur).
 * Vues : fiche de vote, résultats, méthodes de classement, poids, tableau de bord.
 * La version administrateur (admin.html) ajoute ses vues via js/admin.js.
 */
var App = (function () {
  'use strict';

  var A = {
    mode: window.APP_MODE || 'user',
    etat: null, donnees: null, vue: null, vues: {}, ordreVues: [],
    fiche: null, timer: null, sigEtat: '', sigDonnees: '', geo: null
  };
  A.estAdmin = A.mode === 'admin';
  var VERSION_UI = '1.22.0';
  A.versionUI = VERSION_UI;

  // ------------------------------------------------------------------ utilitaires
  var esc = function (s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var $ = function (sel, el) { return (el || document).querySelector(sel); };
  var $$ = function (sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); };
  function fmt(v, d) {
    if (v === null || v === undefined || v === '' || !isFinite(v)) return '–';
    return Number(v).toLocaleString('fr-FR', { maximumFractionDigits: d === undefined ? 1 : d, minimumFractionDigits: 0 });
  }
  function fmtBrut(v) {
    if (v === null || v === undefined || !isFinite(v)) return 'manquant';
    var a = Math.abs(v);
    return Number(v).toLocaleString('fr-FR', { maximumFractionDigits: a >= 100 ? 0 : a >= 1 ? 2 : 4 });
  }
  function toast(msg, type) {
    $$('.toast').forEach(function (x) { x.remove(); });
    var t = document.createElement('div');
    t.className = 'toast ' + (type || '');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, type === 'erreur' ? 6000 : 3200);
  }
  function modale(html, onOpen) {
    var v = document.createElement('div');
    v.className = 'voile';
    v.innerHTML = '<div class="modale" role="dialog" aria-modal="true">' + html + '</div>';
    document.body.appendChild(v);
    var fermer = function () { v.remove(); };
    v.addEventListener('click', function (e) { if (e.target === v || e.target.hasAttribute('data-fermer')) fermer(); });
    if (onOpen) onOpen(v, fermer);
    return fermer;
  }
  function confirmer(titre, html, libelle, danger) {
    return new Promise(function (ok) {
      modale('<h2>' + esc(titre) + '</h2><div>' + html + '</div><div class="actions" style="margin-top:16px;justify-content:flex-end">' +
        '<button class="btn" data-fermer>Annuler</button><button class="btn ' + (danger ? 'danger plein' : 'primaire') + '" id="cf-ok">' + esc(libelle || 'Confirmer') + '</button></div>',
        function (v, fermer) { $('#cf-ok', v).onclick = function () { fermer(); ok(true); }; });
    });
  }
  function occupe(btn, promesse) {
    if (!btn) return promesse;
    var txt = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="spin"></span> ' + txt;
    return promesse.then(function (r) { btn.disabled = false; btn.innerHTML = txt; return r; }, function (e) { btn.disabled = false; btn.innerHTML = txt; throw e; });
  }
  function appel(action, params, btn) {
    return occupe(btn, Api.appeler(action, params)).catch(function (e) { if (e.codeRequis) demanderCode(e.message); else if (!e.conflit) toast(e.message, 'erreur'); throw e; });
  }
  var codeOuvert = false;
  function demanderCode(msg) {
    if (codeOuvert) return; codeOuvert = true;
    modale('<h2>Code d\'atelier</h2><p>' + esc(msg || 'Cet atelier est protégé.') + '</p><label class="champ"><span>Code donné par l\'organisateur</span><input type="text" id="code-at" autocomplete="off" maxlength="40"></label>' +
      '<div class="actions" style="justify-content:flex-end"><button class="btn primaire" id="ok-code">Valider</button></div>', function (v, fermer) {
      var go = function () { var c = $('#code-at', v).value.trim(); if (!c) return; Api.definirCode(c); fermer(); codeOuvert = false; A.etat = null; demarrer(); };
      $('#ok-code', v).onclick = go; $('#code-at', v).onkeydown = function (e) { if (e.key === 'Enter') go(); };
      v.onclick = null; setTimeout(function () { $('#code-at', v).focus(); }, 50);
    });
  }
  function classeCss(c) { return c === 'Priorité 1' ? 'p1' : c === 'Priorité 2' ? 'p2' : c === 'Priorité 3' ? 'p3' : 'na'; }

  // ------------------------------------------------------------------ données
  function comp(id) { return (A.etat.composantes || []).filter(function (c) { return c.id === id; })[0] || { id: id, nom: id, couleur: '#1b6ca8' }; }
  function ind(id) { return (A.etat.indicateurs || []).filter(function (i) { return i.id === id; })[0]; }
  function retenus() { return (A.etat.indicateurs || []).filter(function (i) { return i.retenu; }); }
  function couleur(cid) { return comp(cid).couleur || '#1b6ca8'; }

  // ---- cache local : révision des données renvoyée par Code.gs ; on ne relit les feuilles que si elle a changé
  var CACHE_MAX_MS = 10 * 60 * 1000; // relecture complète de sécurité au moins toutes les 10 min
  function cleCache(t) { return 'pev_cache_' + t + '_' + Api.url(); }
  function lireCache(t) {
    if (!Api.url() || Api.estDemo()) return null;
    try { var c = JSON.parse(localStorage.getItem(cleCache(t)) || 'null'); return c && c.v && c.v.revision ? c : null; } catch (x) { return null; }
  }
  function ecrireCache(t, v) {
    if (!v || !v.revision || Api.estDemo()) return;
    try { localStorage.setItem(cleCache(t), JSON.stringify({ t: Date.now(), v: v })); } catch (x) { try { localStorage.removeItem(cleCache(t)); } catch (y) { /* plein */ } }
  }
  A.tc = { etat: 0, donnees: 0 };
  // données à relire après un enregistrement : on garde l'objet en mémoire (une vue ouverte, comme le simulateur,
  // continue de fonctionner) et la prochaine demande relit tout le Google Sheet
  A.invaliderDonnees = function () { A.tc.donnees = 0; if (A.donnees) A.donnees.revision = 'perime'; };
  // chaque réponse du serveur annonce la révision actuelle des données (état, votes, enregistrements…) :
  // si elle est égale à celle des données en mémoire, inutile de les redemander
  if (Api.surReponse) Api.surReponse(function (r) {
    if (!r.revision_donnees) return;
    if (A.revD && Number(r.revision_donnees) < Number(A.revD)) return; // réponse plus ancienne arrivée en retard
    A.revD = String(r.revision_donnees); A.tEtatOk = Date.now();
  });
  function revConnue(t, actuel) {
    if (!actuel || !actuel.revision) return '';
    if (!A.tc[t]) { var c = lireCache(t); A.tc[t] = c && c.v.revision === actuel.revision ? c.t : 0; }
    return Date.now() - A.tc[t] < CACHE_MAX_MS ? actuel.revision : '';
  }
  A.revision = function () { return (A.etat && A.etat.revision) || ''; };

  function chargerEtat() {
    if (!A.etat) { var ce = lireCache('etat'); if (ce) A.etat = ce.v; }
    var connue = revConnue('etat', A.etat);
    return Api.appeler('etat', { id_appareil: Api.idAppareil(), rev_connue: connue }).then(function (e) {
      // révision des données renvoyée avec l'état : permet d'éviter un appel « donnees » quand elles n'ont pas changé
      if (e.inchange && A.etat) { A.versionBackend = e.version_backend || A.versionBackend; alerteVersion(); return false; }
      if (e.revision) A.tc.etat = Date.now();
      ecrireCache('etat', e);
      var sig = JSON.stringify([e.config, e.composantes, e.indicateurs, e.resultats, e.appareil]);
      var change = sig !== A.sigEtat;
      A.versionBackend = e.version_backend || '';
      alerteVersion();
      A.sigEtat = sig; A.etat = e;
      majEntete();
      return change;
    });
  }
  function alerteVersion() {
    var z = document.getElementById('alerte-version');
    // Code.gs minimal requis par cette page (à relever seulement quand le backend change)
    var BACKEND_MIN = '1.18.0';
    var num = function (v) { return String(v || '0').split('.').map(Number).reduce(function (s, x) { return s * 1000 + (x || 0); }, 0); };
    var ok = !A.estAdmin || Api.estDemo() || (A.versionBackend && num(A.versionBackend) >= num(BACKEND_MIN));
    if (ok) { if (z) z.remove(); return; }
    if (!z) { z = document.createElement('div'); z.id = 'alerte-version'; var c = $('#contenu'); c.parentNode.insertBefore(z, c); }
    z.innerHTML = '<div class="bandeau danger" style="max-width:1200px;margin:10px auto"><span class="ico">⚠️</span><div><b>Versions différentes.</b> Page : ' + esc(VERSION_UI) +
      ' · Code.gs en service : ' + esc(A.versionBackend || 'ancienne (antérieure à 1.3.3)') + ' (minimum requis : ' + BACKEND_MIN + '). Recollez apps-script/Code.gs puis <b>Déployer › Gérer les déploiements › ✏️ › Version : Nouvelle version › Déployer</b>. ' +
      'Sans « Nouvelle version », l\'ancien code reste en service.</div></div>';
  }
  function chargerDonnees(force) {
    if (A.donnees && !force) return Promise.resolve(A.donnees);
    if (!A.donnees) { var cd = lireCache('donnees'); if (cd) A.donnees = cd.v; }
    // « force » = vérifier auprès du serveur ; les feuilles ne sont relues que si la révision a changé
    // l'état vient d'être vérifié et annonce la même révision des données : inutile d'interroger le serveur
    if (force === true && A.donnees && A.revD && A.donnees.revision === A.revD && Date.now() - (A.tEtatOk || 0) < 30000) return Promise.resolve(A.donnees);
    if (A.pDonnees && force !== 'complet') return A.pDonnees; // une demande est déjà en cours : on la partage
    var connue = force === 'complet' ? '' : revConnue('donnees', A.donnees);
    var p = A.pDonnees = Api.appeler('donnees', { tous: true, rev_connue: connue }).then(function (d) {
      A.pDonnees = null;
      if (d.inchange && A.donnees) return A.donnees;
      if (d.revision) A.tc.donnees = Date.now();
      A.donnees = d; ecrireCache('donnees', d); return d;
    }, function (e) { A.pDonnees = null; throw e; });
    return p;
  }

  function demarrerSuivi() {
    clearTimeout(A.timer);
    var s = A.etat && A.etat.config ? Math.max(3, Number(A.etat.config.rafraichissement_s) || 8) : 8;
    A.timer = setTimeout(function () {
      if (document.hidden || !Api.url()) return demarrerSuivi();
      chargerEtat().then(function (change) {
        var v = A.vues[A.vue];
        if (change && v && v.suivi) v.suivi();
        demarrerSuivi();
      }, function () { demarrerSuivi(); });
    }, s * 1000);
  }

  // ------------------------------------------------------------------ squelette
  function majEntete() {
    // le texte du bandeau (#titre) reste celui écrit dans la page HTML
    // le titre de l'onglet reste celui de la balise <title> de la page
    var nom = Api.nom();
    $('#qui').textContent = nom ? '👤 ' + nom : '';
    $('#mode').textContent = (A.estAdmin ? 'Administrateur' : 'Participant') + (Api.estDemo() ? ' · démo' : '');
  }

  function enregistrerVue(id, def) { A.vues[id] = def; if (A.ordreVues.indexOf(id) < 0) A.ordreVues.push(id); }

  function construireOnglets() {
    var nav = $('#onglets');
    nav.innerHTML = '';
    A.ordreVues.forEach(function (id) {
      var v = A.vues[id];
      if (v.separateur) { var s = document.createElement('span'); s.className = 'sep'; nav.appendChild(s); }
      var b = document.createElement('button');
      b.dataset.vue = id;
      b.innerHTML = (v.num ? '<span class="num">' + v.num + '</span>' : '') + esc(v.titre);
      b.onclick = function () { aller(id); };
      nav.appendChild(b);
    });
  }

  function aller(id) {
    if (!A.vues[id]) id = A.ordreVues[0];
    A.vue = id;
    if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    $$('#onglets button').forEach(function (b) { b.classList.toggle('actif', b.dataset.vue === id); });
    var act = $('#onglets button.actif'); if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#barre').innerHTML = ''; $('#barre').classList.add('hidden');
    var m = $('#contenu');
    if (!Api.url() && !A.vues[id].sansConnexion) { m.innerHTML = ''; return afficherSansLien(); }
    if (!A.etat && !A.vues[id].sansConnexion) {
      m.innerHTML = '<div class="carte center muted"><span class="spin"></span> Chargement…</div>';
      return chargerEtat().then(function () { aller(id); }, function (e) { if (e.codeRequis) { m.innerHTML = '<div class="bandeau alerte"><span class="ico">🔑</span><div>' + esc(e.message) + '</div></div>'; return demanderCode(e.message); } m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div><b>Connexion impossible.</b><br>' + esc(e.message) + '</div></div>' + (A.estAdmin ? '' : '<button class="btn" id="changer-lien">Saisir un autre lien de travail</button>'); if ($('#changer-lien')) $('#changer-lien').onclick = function () { Api.oublierUrl(); A.etat = null; demarrer(); }; if (A.estAdmin) m.innerHTML += '<button class="btn" onclick="App.aller(\'connexion\')">Vérifier la connexion</button>'; });
    }
    if (A.etat && A.etat.initialise === false && !A.vues[id].sansConnexion) {
      m.innerHTML = '<div class="bandeau alerte"><span class="ico">⏳</span><div>Le classeur n\'est pas encore initialisé par l\'administrateur.' + (A.estAdmin ? ' Allez dans « Connexion » pour l\'initialiser.' : '') + '</div></div>';
      return;
    }
    window.scrollTo(0, 0);
    // versions des feuilles au moment où la vue est affichée : renvoyées avec chaque enregistrement (détection des conflits)
    A.versionsVue = A.etat && A.etat.versions ? JSON.parse(JSON.stringify(A.etat.versions)) : null;
    try { A.vues[id].rendu(m); } catch (e) { erreurAffichage(m, e); }
  }

  function afficherSansLien() {
    var m = $('#contenu');
    if (A.estAdmin) return aller('connexion');
    m.innerHTML = '<div class="carte"><h2>Bienvenue</h2><p>Pour participer, ouvrez le <b>lien de travail</b> (ou scannez le code QR) transmis par l\'organisateur de l\'atelier.</p>' +
      '<label class="champ"><span>… ou collez ici le lien reçu</span><input type="url" id="lien" placeholder="https://…"></label>' +
      '<div class="actions"><button class="btn primaire" id="ok-lien">Se connecter</button><button class="btn" id="demo">Essayer en mode démonstration</button></div></div>';
    $('#ok-lien').onclick = function () {
      var v = $('#lien').value.trim(), api = v;
      try { var u = new URL(v); if (u.searchParams.get('api')) api = u.searchParams.get('api'); } catch (e) { /* lien direct */ }
      if (!Api.urlValide(api)) return toast('Ce lien ne contient pas l\'adresse du Google Sheet. Utilisez le lien complet (avec « ?api=… ») ou le code QR donné par l\'administrateur.', 'erreur');
      Api.definirUrl(api); A.etat = null; demarrer();
    };
    $('#demo').onclick = function () { Api.definirUrl('demo'); A.etat = null; demarrer(); };
  }

  function demanderNom(oblig) {
    return new Promise(function (ok) {
      modale('<h2>Identification</h2><p class="small muted">Votre nom est enregistré avec vos votes, avec l\'identifiant de cet appareil.</p>' +
        '<label class="champ"><span>Nom et prénom (et structure, ex. « Rakoto Jean – DPEV »)</span><input type="text" id="nom" maxlength="80" value="' + esc(Api.nom()) + '" autocomplete="name"></label>' +
        '<p class="small muted">Identifiant de l\'appareil : <code>' + esc(Api.idAppareil()) + '</code></p>' +
        '<div class="actions" style="justify-content:flex-end">' + (oblig ? '' : '<button class="btn" data-fermer>Annuler</button>') + '<button class="btn primaire" id="ok-nom">Valider</button></div>',
        function (v, fermer) {
          var go = function () {
            var n = $('#nom', v).value.trim();
            if (n.length < 2) return toast('Saisissez votre nom.', 'erreur');
            Api.definirNom(n); majEntete(); fermer(); ok(n);
          };
          $('#ok-nom', v).onclick = go;
          $('#nom', v).onkeydown = function (e) { if (e.key === 'Enter') go(); };
          setTimeout(function () { $('#nom', v).focus(); }, 50);
          if (oblig) v.onclick = null;
        });
    });
  }

  function infoIndicateur(id) {
    var i = ind(id); if (!i) return;
    modale('<h2>' + esc(i.id) + ' – ' + esc(i.libelle) + '</h2><table class="t"><tbody>' +
      '<tr><th>Composante</th><td class="wrap">' + esc(comp(i.composante).nom) + '</td></tr>' +
      '<tr><th>Orientation</th><td class="wrap">' + esc(i.type || '–') + '</td></tr>' +
      '<tr><th>Unité</th><td class="wrap">' + esc(i.unite || '–') + '</td></tr>' +
      '<tr><th>Sens</th><td class="wrap">' + (i.sens === '-' ? 'Plus la valeur est faible, plus le district est prioritaire' : 'Plus la valeur est élevée, plus le district est prioritaire') + '</td></tr>' +
      '<tr><th>Source</th><td class="wrap">' + esc(i.source || '–') + '</td></tr></tbody></table>' +
      '<div class="actions" style="margin-top:14px;justify-content:flex-end"><button class="btn" data-fermer>Fermer</button></div>');
  }

  // ------------------------------------------------------------------ 1. fiche de vote
  // composantes soumises au vote : celles qui ont au moins un indicateur actif (une composante vide n'est ni affichée ni exigée)
  function compsVote(e) { return e.composantes.filter(function (c) { var ex = exclusDe(c.id); return e.indicateurs.some(function (i) { return i.actif && i.composante === c.id && ex[i.id] === undefined; }); }); }
  function compsVides(e) { return e.composantes.filter(function (c) { return compsVote(e).indexOf(c) < 0; }); }
  function initFiche() {
    var e = A.etat, t = e.config.tour_actif;
    if (A.fiche && A.fiche.tour === t) return;
    var sauve = null;
    try { sauve = JSON.parse(localStorage.getItem('pev_fiche') || 'null'); } catch (x) { sauve = null; }
    if (sauve && sauve.tour === t && sauve.api === Api.url()) { A.fiche = sauve; }
    else {
      A.fiche = { tour: t, api: Api.url(), comps: {} };
    }
    compsVote(e).forEach(function (c) { if (!A.fiche.comps[c.id]) A.fiche.comps[c.id] = { abst: false, droite: [], selG: null, selD: null }; });
  }
  function sauverFiche() { localStorage.setItem('pev_fiche', JSON.stringify(A.fiche)); }
  function jetons() {
    var rep = A.etat.config.report_abstention === 'OUI';
    var total = 0, utilises = 0;
    for (var k in A.fiche.comps) { var c = A.fiche.comps[k]; if (c.abst) total++; utilises += Math.max(0, c.droite.length - 1); }
    return { total: rep ? total : 0, utilises: utilises, dispo: (rep ? total : 0) - utilises, actif: rep };
  }
  function exclusDe(cid) {
    var r = (A.etat.resultats.composantes || []).filter(function (x) { return x.composante === cid; })[0];
    var o = {}; if (r) r.exclus.forEach(function (x) { o[x.indicateur] = x.tour; }); return o;
  }

  function vueVote(m) {
    var e = A.etat, cfg = e.config, res = e.resultats;
    initFiche();
    var j = jetons();
    var h = '';
    if (res.votes_clos) h += '<div class="bandeau ok"><span class="ico">🔒</span><div><b>Les votes sont clos.</b> Le classement des indicateurs est figé : voir l\'onglet « Résultats ».</div></div>';
    else if (!res.vote_ouvert) h += '<div class="bandeau alerte"><span class="ico">⏸️</span><div><b>Le vote du tour ' + cfg.tour_actif + ' n\'est pas ouvert.</b> Vous pouvez préparer votre fiche ; l\'envoi sera possible à l\'ouverture.</div></div>';
    else if (e.appareil && e.appareil.restant <= 0) h += '<div class="bandeau ok"><span class="ico">✅</span><div><b>Votre vote du tour ' + cfg.tour_actif + ' est enregistré.</b> Cet appareil a utilisé ses ' + cfg.votes_max_par_appareil + ' bulletin(s) pour ce tour. Suivez les résultats en direct.</div></div>';
    h += '<div class="carte"><h2>Fiche de priorisation – tour ' + cfg.tour_actif + ' / ' + cfg.nb_tours + '</h2>' +
      '<p class="small muted" style="margin:0">Dans chaque composante, sélectionnez un indicateur dans la cage de gauche puis appuyez sur la flèche pour le placer à droite. ' +
      'La flèche se retourne pour pouvoir le remettre à gauche. ' +
      (j.actif ? 'Vous pouvez aussi vous abstenir dans une composante : vous gagnez alors un <b>jeton</b> pour choisir un indicateur supplémentaire dans une autre composante. ' : '') +
      'Tirage <b>' + (cfg.mode_tirage === 'sans_remise' ? 'sans remise' : 'avec remise') + '</b>' +
      (cfg.mode_tirage === 'sans_remise' ? ' : les indicateurs retenus aux tours précédents ne sont plus proposés.' : ' : tous les indicateurs restent proposés à chaque tour.') + '</p>' +
      (compsVides(e).length ? '<p class="small muted" style="margin:6px 0 0">Sans indicateur disponible à ce tour, donc non soumise(s) au vote : ' + compsVides(e).map(function (c) { return esc(c.nom); }).join(', ') + '.</p>' : '') + '</div>';
    if (j.actif) {
      var jt = '';
      for (var k = 0; k < j.total; k++) jt += '<span class="jeton' + (k < j.utilises ? ' vide' : '') + '" title="' + (k < j.utilises ? 'jeton utilisé' : 'jeton disponible') + '">★</span>';
      h += '<div class="carte jetons small"><b>Jetons de report :</b> ' + (j.total ? jt : '<span class="muted">aucun (abstenez-vous dans une composante pour en obtenir un)</span>') +
        (j.total ? ' <span class="muted">' + j.dispo + ' disponible(s)</span>' : '') + '</div>';
    }
    compsVote(e).forEach(function (c) {
      var f = A.fiche.comps[c.id], ex = exclusDe(c.id);
      var liste = e.indicateurs.filter(function (i) { return i.actif && i.composante === c.id; });
      var gauche = liste.filter(function (i) { return f.droite.indexOf(i.id) < 0; });
      var peutAjouter = !f.abst && (f.droite.length === 0 || j.dispo > 0);
      var dir = f.selD ? 'gauche' : (peutAjouter ? 'droite' : (f.droite.length ? 'gauche' : 'droite'));
      var etatC = f.abst ? '<span class="comp-etat abst">Abstention</span>' : f.droite.length ? '<span class="comp-etat fait">✓ ' + f.droite.length + ' choix</span>' : '<span class="comp-etat">À compléter</span>';
      var item = function (i, cote) {
        var exclu = cote === 'g' && ex[i.id];
        var sel = (cote === 'g' && f.selG === i.id) || (cote === 'd' && f.selD === i.id);
        var rep = cote === 'd' && f.droite.indexOf(i.id) > 0;
        var q = cote === 'g' ? (f.filtre || '').toLowerCase() : '';
        var cache = q && (i.id + ' ' + i.libelle).toLowerCase().indexOf(q) < 0;
        return '<li' + (cache ? ' style="display:none"' : '') + ' data-lib="' + esc((i.id + ' ' + i.libelle).toLowerCase()) + '"><div class="item' + (sel ? ' sel' : '') + (exclu ? ' exclu' : '') + '" role="button" tabindex="0" data-c="' + esc(c.id) + '" data-i="' + esc(i.id) + '" data-cote="' + cote + '">' +
          '<span class="code">' + esc(i.id) + '</span><span class="lib">' + esc(i.libelle) +
          (i.type ? '<span class="typ">' + esc(i.type) + '</span>' : '') + (rep ? '<span class="rep">★ report</span>' : '') +
          (exclu ? '<span class="etiq or">retenu au tour ' + exclu + '</span>' : '') + '</span>' +
          '<button class="info" data-info="' + esc(i.id) + '" title="Détails" aria-label="Détails">ⓘ</button></div></li>';
      };
      h += '<section class="carte comp" style="--c:' + esc(c.couleur || '#1b6ca8') + '">' +
        '<div class="comp-tete"><h3>' + esc(c.nom) + '</h3>' + etatC +
        '<label class="switch small"><input type="checkbox" data-abst="' + esc(c.id) + '"' + (f.abst ? ' checked' : '') + (res.votes_clos ? ' disabled' : '') + '> Je m\'abstiens</label></div>' +
        '<div class="cages"><div class="cage"><h4>Indicateurs proposés (' + gauche.length + ')</h4>' +
        (gauche.length > 8 ? '<input type="text" class="filtre-cage" data-fc="' + esc(c.id) + '" placeholder="Rechercher…" value="' + esc(f.filtre || '') + '">' : '') +
        '<ul class="defile">' +
        (gauche.length ? gauche.map(function (i) { return item(i, 'g'); }).join('') : '<li class="vide-cage">Aucun indicateur restant</li>') + '</ul></div>' +
        '<button class="fleche ' + dir + '" data-fleche="' + esc(c.id) + '" data-dir="' + dir + '" title="' + (dir === 'droite' ? 'Placer l\'indicateur sélectionné dans mon choix' : 'Remettre l\'indicateur dans la liste') + '"' +
        ((f.abst || res.votes_clos) ? ' disabled' : '') + ' aria-label="Transférer">➜</button>' +
        '<div class="cage droite"><h4>Mon choix</h4><ul>' +
        (f.droite.length ? f.droite.map(function (id) { return item(ind(id) || { id: id, libelle: id }, 'd'); }).join('') :
          '<li class="vide-cage">' + (f.abst ? 'Abstention' + (j.actif ? ' : un jeton est disponible pour une autre composante' : '') : 'Aucun indicateur choisi') + '</li>') +
        '</ul></div></div></section>';
    });
    m.innerHTML = h;

    var complet = compsVote(e).every(function (c) { var f = A.fiche.comps[c.id]; return f.abst || f.droite.length > 0; });
    var peutEnvoyer = complet && res.vote_ouvert && !res.votes_clos && !(e.appareil && e.appareil.restant <= 0);
    var b = $('#barre');
    b.classList.remove('hidden');
    b.innerHTML = '<div class="in"><span class="small muted">' + compsVote(e).filter(function (c) { var f = A.fiche.comps[c.id]; return f.abst || f.droite.length; }).length + ' / ' + compsVote(e).length + ' composantes complétées' +
      (e.appareil ? ' · bulletins restants : ' + e.appareil.restant : '') + '</span><span class="actions"><button class="btn" id="raz">Effacer</button>' +
      '<button class="btn primaire" id="envoyer"' + (peutEnvoyer ? '' : ' disabled') + '>Valider mon vote</button></span></div>';

    m.onclick = function (ev) {
      var t = ev.target;
      var info = t.closest('[data-info]');
      if (info) { ev.stopPropagation(); return infoIndicateur(info.dataset.info); }
      var it = t.closest('.item');
      if (it && !it.classList.contains('exclu')) {
        var f = A.fiche.comps[it.dataset.c];
        if (f.abst) return toast('Décochez « Je m\'abstiens » pour choisir dans cette composante.');
        if (it.dataset.cote === 'g') { f.selG = f.selG === it.dataset.i ? null : it.dataset.i; f.selD = null; }
        else { f.selD = f.selD === it.dataset.i ? null : it.dataset.i; f.selG = null; }
        sauverFiche(); return vueVote(m);
      }
      var fl = t.closest('[data-fleche]');
      if (fl) return fleche(fl.dataset.fleche, fl.dataset.dir, m);
    };
    m.ondblclick = function (ev) {
      var it = ev.target.closest('.item');
      if (!it || it.classList.contains('exclu')) return;
      var f = A.fiche.comps[it.dataset.c];
      if (it.dataset.cote === 'g') { f.selG = it.dataset.i; f.selD = null; fleche(it.dataset.c, 'droite', m); }
      else { f.selD = it.dataset.i; f.selG = null; fleche(it.dataset.c, 'gauche', m); }
    };
    m.onkeydown = function (ev) { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('item')) { ev.preventDefault(); ev.target.click(); } };
    $$('[data-fc]', m).forEach(function (inp) {
      inp.oninput = function () {
        var q = inp.value.toLowerCase(); A.fiche.comps[inp.dataset.fc].filtre = inp.value; sauverFiche();
        $$('li[data-lib]', inp.parentNode).forEach(function (li) { li.style.display = li.dataset.lib.indexOf(q) >= 0 ? '' : 'none'; });
      };
    });
    $$('[data-abst]', m).forEach(function (cb) {
      cb.onchange = function () {
        var f = A.fiche.comps[cb.dataset.abst];
        if (cb.checked) {
          if (f.droite.length) { cb.checked = false; return toast('Remettez d\'abord l\'indicateur choisi dans la liste de gauche.', 'erreur'); }
          f.abst = true; f.selG = null;
        } else {
          if (jetons().dispo < 1) { cb.checked = true; return toast('Le jeton de cette abstention est utilisé dans une autre composante : retirez d\'abord ce choix supplémentaire.', 'erreur'); }
          f.abst = false;
        }
        sauverFiche(); vueVote(m);
      };
    });
    $('#raz').onclick = function () { A.fiche = null; localStorage.removeItem('pev_fiche'); initFiche(); vueVote(m); };
    $('#envoyer').onclick = function () { envoyerVote(); };
  }

  function fleche(cid, dir, m) {
    var f = A.fiche.comps[cid];
    if (dir === 'droite') {
      if (!f.selG) return toast('Sélectionnez d\'abord un indicateur dans la cage de gauche.');
      var j = jetons();
      if (f.droite.length > 0 && j.dispo < 1) return toast('Un seul indicateur par composante (abstenez-vous ailleurs pour obtenir un jeton).', 'erreur');
      f.droite.push(f.selG); f.selG = null;
    } else {
      var id = f.selD || f.droite[f.droite.length - 1];
      if (!id) return;
      // retirer le choix principal alors qu'un report existe : le report devient le choix principal
      f.droite = f.droite.filter(function (x) { return x !== id; }); f.selD = null;
    }
    sauverFiche(); vueVote(m);
  }

  function envoyerVote() {
    var e = A.etat;
    var lignes = compsVote(e).map(function (c) {
      var f = A.fiche.comps[c.id];
      return '<tr><th style="color:' + esc(c.couleur) + '">' + esc(c.nom) + '</th><td class="wrap">' +
        (f.abst ? '<i>Abstention</i>' : f.droite.map(function (id, k) { return '<b>' + esc(id) + '</b> ' + esc(ind(id).libelle) + (k ? ' <span class="etiq or">report</span>' : ''); }).join('<br>')) + '</td></tr>';
    }).join('');
    var go = function () {
      confirmer('Confirmer mon vote', '<p>Participant : <b>' + esc(Api.nom()) + '</b><br><span class="small muted">Appareil ' + esc(Api.idAppareil()) + ' · tour ' + e.config.tour_actif + '</span></p><table class="t"><tbody>' + lignes + '</tbody></table><p class="small muted">Un bulletin envoyé ne peut plus être modifié.</p>', 'Envoyer').then(function () {
        var bulletin = { composantes: {} };
        compsVote(e).forEach(function (c) { var f = A.fiche.comps[c.id]; bulletin.composantes[c.id] = { abstention: f.abst, choix: f.droite.slice() }; });
        // identifiant du bulletin fixé avant l'envoi : un nouvel essai (réseau coupé, serveur occupé) ne crée jamais de doublon
        if (!A.fiche.idReq) { A.fiche.idReq = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12); sauverFiche(); }
        appel('voter', { tour: e.config.tour_actif, nom: Api.nom(), id_appareil: Api.idAppareil(), bulletin: bulletin, id_requete: A.fiche.idReq }, $('#envoyer')).then(function () {
          var mes = []; for (var k in A.fiche.comps) mes = mes.concat(A.fiche.comps[k].droite);
          localStorage.setItem('pev_mes_choix', JSON.stringify({ tour: e.config.tour_actif, api: Api.url(), ids: mes }));
          A.fiche = null; localStorage.removeItem('pev_fiche');
          toast('Vote enregistré. Merci !', 'ok');
          chargerEtat().then(function () { aller('resultats'); });
        });
      });
    };
    if (!Api.nom()) demanderNom(true).then(go); else go();
  }

  // ------------------------------------------------------------------ 2. résultats
  function mesChoix() {
    try { var m = JSON.parse(localStorage.getItem('pev_mes_choix') || 'null'); if (m && m.tour === A.etat.config.tour_actif && m.api === Api.url()) return m.ids; } catch (e) { /* */ }
    return [];
  }
  function listeResultats(c, l, opts) {
    var max = Math.max.apply(null, l.map(function (x) { return x.voix; }).concat([1]));
    var moi = mesChoix();
    return '<ul class="res-liste" style="--c:' + esc(c.couleur) + '">' + l.map(function (x) {
      var i = ind(x.indicateur) || { libelle: x.indicateur };
      return '<li class="' + (moi.indexOf(x.indicateur) >= 0 && opts.moi ? 'moi' : '') + '"><span class="res-rang' + (x.rang === 1 && x.voix > 0 ? ' premier' : '') + '">' + x.rang + '</span>' +
        '<div><div class="res-lib"><b>' + esc(x.indicateur) + '</b> ' + esc(i.libelle) +
        (x.tour_gagne ? ' <span class="etiq or">retenu au tour ' + x.tour_gagne + '</span>' : '') + '</div>' +
        '<div class="res-barre"><i style="width:' + (100 * x.voix / max) + '%"></i></div></div><span class="res-voix">' + x.voix + '</span></li>';
    }).join('') + '</ul>';
  }
  function vueResultats(m) {
    var e = A.etat, r = e.resultats, cfg = e.config;
    var h = '';
    if (r.votes_clos) h += '<div class="bandeau ok"><span class="ico">🔒</span><div><b>Votes clos : classement figé.</b> Tours figés : ' + (r.tours_figes.join(', ') || '–') + '.</div></div>';
    else h += '<div class="bandeau info"><span class="ico">' + (r.vote_ouvert ? '<span class="pulse"></span>' : '⏸️') + '</span><div><b>Tour ' + cfg.tour_actif + ' / ' + cfg.nb_tours + ' – vote ' + (r.vote_ouvert ? 'ouvert' : 'fermé') + '.</b> ' +
      'Classement mis à jour automatiquement toutes les ' + cfg.rafraichissement_s + ' s.' + (r.tours_figes.indexOf(cfg.tour_actif) >= 0 ? ' Ce tour est figé.' : '') + '</div></div>';
    h += '<div class="kpis"><div class="kpi"><div class="v">' + r.nb_bulletins + '</div><div class="l">bulletins au tour ' + cfg.tour_actif + '</div></div>' +
      '<div class="kpi"><div class="v">' + r.nb_participants + '</div><div class="l">participants (nom + appareil)</div></div>' +
      '<div class="kpi"><div class="v">' + (cfg.mode_tirage === 'sans_remise' ? 'Sans' : 'Avec') + '</div><div class="l">remise</div></div>' +
      '<div class="kpi"><div class="v">' + r.tours_figes.length + '</div><div class="l">tour(s) figé(s)</div></div></div>';
    if (!r.votes_clos) {
      h += '<h2>Tour ' + cfg.tour_actif + ' : indicateurs les plus choisis</h2><div class="grille g2">';
      e.composantes.forEach(function (c) {
        var rc = r.composantes.filter(function (x) { return x.composante === c.id; })[0];
        h += '<div class="carte"><h3 style="color:' + esc(c.couleur) + '">' + esc(c.nom) + '</h3>' + listeResultats(c, rc.live, { moi: true }) +
          '<p class="small muted" style="margin:8px 0 0">Abstentions : ' + rc.abstentions + (rc.exclus.length ? ' · retirés (retenus aux tours précédents) : ' + rc.exclus.map(function (x) { return x.indicateur; }).join(', ') : '') + '</p></div>';
      });
      h += '</div>';
    }
    if (r.tours_figes.length) {
      h += '<h2 style="margin-top:8px">Classement ' + (r.votes_clos ? 'final (figé)' : 'cumulé des tours') + '</h2><p class="small muted">' +
        (cfg.mode_tirage === 'sans_remise' ? 'Tirage sans remise : les indicateurs sont classés par tour gagné (le gagnant du tour 1 est 1er, etc.), puis les autres par nombre total de voix.' :
          'Tirage avec remise : classement par nombre total de voix sur l\'ensemble des tours.') + '</p><div class="grille g2">';
      e.composantes.forEach(function (c) {
        var rc = r.composantes.filter(function (x) { return x.composante === c.id; })[0];
        h += '<div class="carte"><h3 style="color:' + esc(c.couleur) + '">' + esc(c.nom) + '</h3>' + listeResultats(c, rc.final, {}) + '</div>';
      });
      h += '</div>';
      h += '<details class="carte"><summary><b>Détail des tours figés</b></summary>';
      r.tours_figes.forEach(function (t) {
        h += '<h4 style="margin-top:10px">Tour ' + t + '</h4><div class="table-wrap"><table class="t"><thead><tr><th>Composante</th><th>Rang</th><th>Indicateur</th><th class="n">Voix</th><th></th></tr></thead><tbody>' +
          (r.figes[t] || []).map(function (x) { return '<tr><td>' + esc(comp(x.composante).nom) + '</td><td>' + x.rang + '</td><td class="wrap">' + esc(x.indicateur) + ' – ' + esc((ind(x.indicateur) || {}).libelle) + '</td><td class="n">' + x.voix + '</td><td>' + (x.gagnant ? '<span class="etiq or">gagnant</span>' : '') + '</td></tr>'; }).join('') +
          '</tbody></table></div>';
      });
      h += '</details>';
    }
    m.innerHTML = h;
  }

  // ------------------------------------------------------------------ 3. méthodes de classement
  var TEXTE_METHODES = {
    percentile: { f: 'score = 100 × (nb de districts de valeur strictement inférieure) ÷ (nb de districts renseignés − 1)', p: ['Méthode du classeur actuel (PERCENTRANK)', 'Insensible aux valeurs extrêmes', 'Toujours entre 0 et 100'], c: ['Ignore l\'ampleur des écarts entre districts'] },
    valeur: { f: 'ordre décroissant (sens « plus élevé = plus prioritaire ») : score = 100 × valeur ÷ max ; ordre croissant (sens « plus faible = plus prioritaire ») : score = 100 × (max − valeur) ÷ max', p: ['Classement direct par la valeur brute, sans transformation statistique', 'Garde les proportions réelles (un district à 2× la valeur a un score 2× plus élevé)', 'Le zéro garde son sens (0 = aucun)'], c: ['Une valeur extrême écrase les autres districts', 'Si l\'indicateur a des valeurs négatives, on applique min-max'] },
    minmax: { f: 'score = 100 × (valeur − min) ÷ (max − min)', p: ['Conserve les écarts réels entre districts'], c: ['Une valeur extrême écrase les autres districts'] },
    zscore: { f: 'z = (valeur − moyenne) ÷ écart-type ; score = 100 × Φ(z) (loi normale)', p: ['Mesure l\'écart à la moyenne nationale', 'Comparable entre indicateurs'], c: ['Suppose une distribution à peu près symétrique'] },
    seuils: { f: 'paramètre « 50;80 » : score = 100 × (nb de seuils atteints) ÷ (nb de seuils)', p: ['Lisible : seuils programmatiques (ex. couverture < 80 %)', 'Indépendant des autres districts'], c: ['Les seuils doivent être fixés en plénière', 'Pas de distinction à l\'intérieur d\'une classe'] },
    quantiles: { f: 'paramètre k (ex. 5 = quintiles) : classe = 1 + ent(k × rang percentile), score = 100 × (classe − 1) ÷ (k − 1)', p: ['Groupes de taille égale (quartiles, quintiles…)'], c: ['Perd de l\'information à l\'intérieur des classes'] }
  };
  function cartesMethodes() {
    return '<div class="grille g3">' + Object.keys(TEXTE_METHODES).map(function (k) {
      var t = TEXTE_METHODES[k];
      return '<div class="methode"><h4>' + esc(A.etat.methodes[k].nom) + '</h4><div class="formule">' + esc(t.f) + '</div><ul>' +
        t.p.map(function (x) { return '<li>✔ ' + esc(x) + '</li>'; }).join('') + t.c.map(function (x) { return '<li>✖ ' + esc(x) + '</li>'; }).join('') + '</ul></div>';
    }).join('') + '</div><p class="small muted">Dans tous les cas le score est orienté « plus grand = plus prioritaire » : pour un indicateur de sens « plus faible = plus prioritaire » (ex. une couverture), le score est inversé (100 − score, ou seuils comptés à l\'envers). Une donnée manquante n\'est jamais imputée.</p>';
  }
  function nomMethode(i) { return (A.etat.methodes[i.methode] || {}).nom + (i.parametre ? ' [' + i.parametre + ']' : ''); }
  function vueMethodes(m) {
    var r = retenus();
    var h = '<div class="carte"><h2>Modes de classement des districts</h2><p class="small muted">Chaque indicateur retenu est transformé en un score de 0 à 100 par l\'une des méthodes ci-dessous, avant la pondération. ' +
      'L\'administrateur arrête la méthode en plénière ; chaque participant peut envoyer sa proposition.</p>' + cartesMethodes() + '</div>';
    if (!r.length) { m.innerHTML = h + '<div class="bandeau alerte"><span class="ico">⏳</span><div>La liste des indicateurs retenus n\'est pas encore arrêtée par l\'administrateur.</div></div>'; return; }
    h += '<div class="carte"><h3>Ma proposition</h3><div class="table-wrap"><table class="t"><thead><tr><th>Indicateur</th><th>Méthode actuelle</th><th>Ma proposition</th><th>Paramètre</th></tr></thead><tbody>' +
      r.map(function (i) {
        return '<tr><td class="wrap"><b>' + esc(i.id) + '</b> ' + esc(i.libelle) + '<div class="small muted">' + esc(comp(i.composante).nom) + ' · sens ' + (i.sens === '-' ? '−' : '+') + '</div></td><td>' + esc(nomMethode(i)) + '</td>' +
          '<td><select data-prop="' + esc(i.id) + '"><option value="">— pas d\'avis —</option>' + Object.keys(A.etat.methodes).map(function (k) { return '<option value="' + k + '">' + esc(A.etat.methodes[k].nom) + '</option>'; }).join('') + '</select></td>' +
          '<td><input type="text" data-param="' + esc(i.id) + '" placeholder="ex. 50;80 ou 5" style="width:120px"></td></tr>';
      }).join('') + '</tbody></table></div><div class="actions" style="margin-top:10px"><button class="btn primaire" id="env-prop">Envoyer mes propositions</button></div></div>';
    m.innerHTML = h;
    $('#env-prop').onclick = function () {
      var props = r.map(function (i) { return { indicateur: i.id, methode: $('[data-prop="' + i.id + '"]').value, parametre: $('[data-param="' + i.id + '"]').value.trim() }; }).filter(function (p) { return p.methode; });
      if (!props.length) return toast('Choisissez au moins une méthode.', 'erreur');
      var go = function () { appel('proposerMethode', { nom: Api.nom(), id_appareil: Api.idAppareil(), propositions: props }, $('#env-prop')).then(function () { toast('Propositions envoyées. Merci !', 'ok'); }); };
      if (!Api.nom()) demanderNom(true).then(go); else go();
    };
  }

  // ------------------------------------------------------------------ 4. poids (lecture)
  function vuePoids(m) {
    var r = retenus(), cfg = A.etat.config;
    var h = '<div class="carte"><h2>Pondération des indicateurs</h2><p class="small muted">Deux systèmes de poids, chacun totalisant 100 : ' +
      '<b>orienté effectif</b> (cibler le plus grand nombre d\'enfants : valeurs absolues) et <b>orienté équité</b> (cibler les districts les plus en retard : taux). ' +
      'Les poids sont proposés et arrêtés en plénière par l\'administrateur.</p>' +
      (cfg.parametres_valides === 'OUI' ? '<div class="bandeau ok"><span class="ico">✅</span><div>Poids validés en plénière.</div></div>' : '<div class="bandeau alerte"><span class="ico">✏️</span><div>Poids provisoires : en cours de discussion.</div></div>');
    if (!r.length) { m.innerHTML = h + '<p>Aucun indicateur retenu pour l\'instant.</p></div>'; return; }
    var te = 0, tq = 0;
    h += '<div class="table-wrap"><table class="t"><thead><tr><th>Composante</th><th>Indicateur</th><th>Orientation</th><th class="n">Poids effectif</th><th class="n">Poids équité</th></tr></thead><tbody>' +
      r.map(function (i) { te += i.poids_effectif; tq += i.poids_equite; return '<tr><td>' + esc(comp(i.composante).nom) + '</td><td class="wrap"><b>' + esc(i.id) + '</b> ' + esc(i.libelle) + '</td><td>' + esc(i.type) + '</td><td class="n">' + fmt(i.poids_effectif, 2) + '</td><td class="n">' + fmt(i.poids_equite, 2) + '</td></tr>'; }).join('') +
      '<tr><th colspan="3">Total</th><th class="n total ' + (Math.abs(te - 100) < .01 ? 'bon' : 'mauvais') + '">' + fmt(te, 2) + '</th><th class="n total ' + (Math.abs(tq - 100) < .01 ? 'bon' : 'mauvais') + '">' + fmt(tq, 2) + '</th></tr></tbody></table></div></div>';
    m.innerHTML = h;
  }

  // ------------------------------------------------------------------ 5. tableau de bord
  // indicateurs sans aucune valeur numérique dans Donnees (ex. composante ajoutée, données à saisir plus tard)
  function sansDonnees(inds) {
    var avec = {}; (A.donnees.valeurs || []).forEach(function (v) { if (typeof v[2] === 'number' && isFinite(v[2])) avec[v[1]] = true; });
    return inds.filter(function (i) { return !avec[i.id]; });
  }
  A.sansDonnees = sansDonnees;
  A.tb = { scenario: 'union', tri: 'rang', sens: 1, filtre: '', zoom: null, refZD: null };
  function calculTB(sim) {
    var d = A.donnees;
    var inds = sim ? sim.inds : d.indicateurs.filter(function (i) { return i.retenu; });
    var cfg = sim ? Object.assign({}, d.config, { k_ecart_type: sim.k }) : d.config;
    return { inds: inds, res: Engine.calculer({ indicateurs: inds, districts: d.districts, valeurs: d.valeurs, config: cfg }) };
  }
  function chargerGeo() {
    if (A.geo) return Promise.resolve(A.geo);
    if (window.PEV_GEO) { A.geo = preparerGeo(window.PEV_GEO); return Promise.resolve(A.geo); }
    return fetch('data/districts.geojson').then(function (r) { if (!r.ok) throw new Error('carte'); return r.json(); }).then(function (g) { A.geo = preparerGeo(g); return A.geo; });
  }
  function preparerGeo(g) {
    var lat0 = -19 * Math.PI / 180, kx = Math.cos(lat0);
    var minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    var proj = function (c) { var x = c[0] * kx, y = -c[1]; if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; return [x, y]; };
    var feats = g.features.map(function (f) {
      var polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      var rings = polys.map(function (p) { return p.map(function (r) { return r.map(proj); }); });
      return { nom: f.properties.district, rings: rings };
    });
    var W = 1000, s = W / (maxx - minx), H = (maxy - miny) * s;
    feats.forEach(function (f) {
      f.d = f.rings.map(function (p) { return p.map(function (r) { return 'M' + r.map(function (pt) { return ((pt[0] - minx) * s).toFixed(1) + ',' + ((pt[1] - miny) * s).toFixed(1); }).join('L') + 'Z'; }).join(''); }).join('');
    });
    return { feats: feats, W: W, H: H, source: g.source, traitements: g.traitements };
  }
  var SCENARIOS = [
    { id: 'effectif', nom: 'Orienté effectif', court: 'orienté effectif', cles: ['score_effectif', 'classe_effectif', 'rang_effectif'], score: 'Score effectif' },
    { id: 'equite', nom: 'Orienté équité', court: 'orienté équité', cles: ['score_equite', 'classe_equite', 'rang_equite'], score: 'Score équité' },
    { id: 'union', nom: 'Union (effectif ∪ équité)', court: 'union', cles: ['ecart_reduit_max', 'classe_union', 'rang_union'], score: 'Écart réduit max' },
    { id: 'intersection', nom: 'Noyau robuste (effectif ∩ équité)', court: 'noyau robuste', cles: ['ecart_reduit_min', 'classe_intersection', 'rang_intersection'], score: 'Écart réduit min' }
  ];
  function scenario(id) { return SCENARIOS.filter(function (x) { return x.id === id; })[0] || SCENARIOS[2]; }
  function cleScenario() { return scenario(A.tb.scenario).cles; }
  function combinee(id) { return id === 'union' || id === 'intersection'; }
  function combine() { return combinee(A.tb.scenario); }

  // Affiche « Chargement… » pendant la lecture des données, puis la vue. Une erreur d'affichage est montrée (jamais un
  // « Chargement… » sans fin) ; au-delà de 15 s, un message explique l'attente et propose de réessayer.
  function erreurAffichage(m, e) {
    if (window.console) console.error(e);
    m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div><b>Affichage impossible</b> : ' + esc(e && e.message ? e.message : String(e)) +
      '<br><button class="btn petit" id="err-retry" style="margin-top:6px">↻ Réessayer</button><details style="margin-top:6px"><summary class="small">Détail technique (à copier pour le support)</summary><pre class="small" style="white-space:pre-wrap;user-select:all">' +
      esc('Page ' + VERSION_UI + ' · Code.gs ' + (A.versionBackend || '?') + ' · vue ' + A.vue + '\n' + (e && e.stack ? e.stack : '')) + '</pre></details></div></div>';
    var b = $('#err-retry', m); if (b) b.onclick = function () { A.pDonnees = null; aller(A.vue); };
  }
  function chargerPuis(m, texte, rendu) {
    var vue = A.vue;
    m.innerHTML = '<div class="carte center muted"><span class="spin"></span> ' + texte + '<div class="small" id="ch-lent"></div></div>';
    var t = setTimeout(function () {
      var z = $('#ch-lent', m); if (!z || A.vue !== vue) return;
      z.innerHTML = '<p style="margin:10px 0 6px">Le Google Sheet met du temps à répondre. La première lecture après une modification des données ou un redéploiement peut prendre jusqu\'à une minute.</p><button class="btn petit" id="ch-retry">↻ Réessayer</button>';
      $('#ch-retry', m).onclick = function () { A.pDonnees = null; aller(vue); };
    }, 15000);
    Promise.all([chargerDonnees(true), chargerGeo().catch(function () { return null; })]).then(function () {
      clearTimeout(t); if (A.vue !== vue) return; // l'utilisateur a changé d'onglet entre-temps
      try { rendu(); } catch (e) { erreurAffichage(m, e); }
    }, function (e) { clearTimeout(t); if (A.vue !== vue) return; m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div>' + esc(e.message) + '</div></div>'; });
  }
  function vueTableau(m) { chargerPuis(m, 'Calcul du classement…', function () { rendreTableau(m); }); }

  // ---- contribution de chaque indicateur au score composite (en points du score 0-100 ; la somme = score du district)
  var SYS = { e: { cle: 'poids_effectif', nom: 'Orienté effectif', score: 'score_effectif' }, q: { cle: 'poids_equite', nom: 'Orienté équité', score: 'score_equite' } };
  function systemesDe(scen) { return scen === 'effectif' ? ['e'] : scen === 'equite' ? ['q'] : ['e', 'q']; }
  function contributions(l, inds, sys, cfg) {
    var cle = SYS[sys].cle, renorm = cfg.manquants === 'renormaliser', neutre = Number(cfg.valeur_neutre); if (!isFinite(neutre)) neutre = 50;
    var tot = 0, den = 0;
    inds.forEach(function (i) { var w = Number(i[cle]) || 0; tot += w; if (l.score[i.id] !== null && l.score[i.id] !== undefined) den += w; });
    var div = renorm ? den : tot;
    return inds.filter(function (i) { return (Number(i[cle]) || 0) > 0; }).map(function (i) {
      var w = Number(i[cle]) || 0, sc = l.score[i.id], manq = sc === null || sc === undefined;
      var v = manq ? (renorm ? 0 : neutre) : sc;
      return { i: i, pts: div > 0 ? w * v / div : 0, manquant: manq };
    }).sort(function (a, b) { return b.pts - a.pts; });
  }
  // moyenne des contributions sur un groupe de districts, triée par ordre décroissant
  function contributionsMoyennes(lignes, inds, sys, cfg) {
    var acc = {}, n = lignes.length;
    lignes.forEach(function (l) { contributions(l, inds, sys, cfg).forEach(function (c) { (acc[c.i.id] = acc[c.i.id] || { i: c.i, pts: 0, manq: 0 }).pts += c.pts / n; if (c.manquant) acc[c.i.id].manq++; }); });
    var t = 0, out = Object.keys(acc).map(function (id) { t += acc[id].pts; return acc[id]; });
    out.forEach(function (c) { c.part = t > 0 ? 100 * c.pts / t : 0; });
    return out.sort(function (a, b) { return b.pts - a.pts; });
  }
  function blocContributions(res, inds, cfg, k) {
    var p1 = res.lignes.filter(function (l) { return l[k[1]] === 'Priorité 1'; });
    var avec = res.lignes.filter(function (l) { return l[k[0]] !== null; });
    var groupe = p1.length ? p1 : avec, nomG = p1.length ? 'des ' + p1.length + ' districts Priorité 1' : 'de tous les districts (aucun Priorité 1)';
    var h = '<div class="carte" id="contrib"><h3>Contribution de chaque indicateur au score (ordre décroissant)</h3><p class="small muted">Contribution = poids × score de l\'indicateur (0-100) ÷ total des poids : c\'est le nombre de points que l\'indicateur apporte au score du district ; la somme des contributions donne le score. ' +
      'Moyenne ' + esc(nomG) + ', comparée à la moyenne de tous les districts. Une contribution élevée chez les Priorité 1 indique ce qui fait monter ces districts. ' +
      (cfg.manquants === 'renormaliser' ? 'Donnée manquante : contribution nulle (poids renormalisés).' : 'Donnée manquante : score neutre ' + fmt(Number(cfg.valeur_neutre) || 50, 0) + ' compté.') + ' Détail par district : survolez la carte.</p><div class="grille ' + (systemesDe(A.tb.scenario).length > 1 ? 'g2' : '') + '">';
    systemesDe(A.tb.scenario).forEach(function (sys) {
      var mg = contributionsMoyennes(groupe, inds, sys, cfg), mt = {}, mx = 0;
      contributionsMoyennes(avec, inds, sys, cfg).forEach(function (c) { mt[c.i.id] = c.pts; });
      mg.forEach(function (c) { mx = Math.max(mx, c.pts, mt[c.i.id] || 0); });
      h += '<div><h4 style="margin:4px 0">' + SYS[sys].nom + '</h4>' + (mg.length ? '<div class="table-wrap"><table class="t"><thead><tr><th class="n">#</th><th class="wrap">Indicateur</th><th class="n">Poids</th><th class="n">Contribution ' + (p1.length ? 'P1' : '') + ' (points)</th><th class="n">Part du score</th><th class="n">Tous districts</th><th style="min-width:120px"></th></tr></thead><tbody>' +
        mg.map(function (c, j) {
          var w = Number(c.i[SYS[sys].cle]) || 0, l1 = mx ? 100 * c.pts / mx : 0, l2 = mx ? 100 * (mt[c.i.id] || 0) / mx : 0;
          return '<tr><td class="n">' + (j + 1) + '</td><td class="wrap" title="' + esc(c.i.libelle + ' – ' + nomMethode(c.i)) + '"><span class="pastille" style="background:' + esc(couleur(c.i.composante)) + '"></span><b>' + esc(c.i.id) + '</b> ' + esc(c.i.libelle) + (c.manq ? ' <span class="etiq rouge" title="districts du groupe sans donnée">' + c.manq + ' manq.</span>' : '') + '</td>' +
            '<td class="n">' + fmt(w, 1) + '</td><td class="n"><b>' + fmt(c.pts, 1) + '</b></td><td class="n">' + fmt(c.part, 1) + ' %</td><td class="n">' + fmt(mt[c.i.id] || 0, 1) + '</td>' +
            '<td><div class="barre-contrib" title="Barre pleine : ' + (p1.length ? 'Priorité 1' : 'tous') + ' ; trait : tous les districts"><span style="width:' + l1.toFixed(1) + '%;background:' + esc(couleur(c.i.composante)) + '"></span><i style="left:' + l2.toFixed(1) + '%"></i></div></td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="small muted">Aucun indicateur avec un poids dans ce système.</p>') + '</div>';
    });
    return h + '</div></div>';
  }
  // ordre des colonnes du tableau : contribution décroissante (moyenne des systèmes affichés, districts P1 sinon tous)
  function ordreContrib(res, inds, cfg, k) {
    var p1 = res.lignes.filter(function (l) { return l[k[1]] === 'Priorité 1'; });
    var g = p1.length ? p1 : res.lignes.filter(function (l) { return l[k[0]] !== null; }), v = {};
    systemesDe(A.tb.scenario).forEach(function (sys) { contributionsMoyennes(g, inds, sys, cfg).forEach(function (c) { v[c.i.id] = (v[c.i.id] || 0) + c.pts; }); });
    return inds.slice().sort(function (a, b) { return (v[b.id] || 0) - (v[a.id] || 0); });
  }

  function rendreTableau(m, sim) {
    var d = A.donnees, cfg = d.config;
    var c = calculTB(sim), inds = c.inds, res = c.res;
    if (!inds.length) { m.innerHTML = sim ? '<div class="bandeau alerte"><span class="ico">☝️</span><div>Sélectionnez au moins un indicateur ' + ((A.sim && A.sim.sansDonnees && A.sim.sansDonnees.length) ? '<b>ayant des données</b> (sans donnée : ' + A.sim.sansDonnees.map(esc).join(', ') + ')' : '') + ' pour lancer la simulation.</div></div>' : '<div class="bandeau alerte"><span class="ico">⏳</span><div>Le tableau de bord sera disponible quand les indicateurs retenus, leurs méthodes de classement et leurs poids auront été paramétrés.</div></div>'; return; }
    var te = 0, tq = 0; inds.forEach(function (i) { te += i.poids_effectif; tq += i.poids_equite; });
    var k = cleScenario();
    var parNom = {}; res.lignes.forEach(function (l) { parNom[l.district] = l; });
    var nb = { 'Priorité 1': 0, 'Priorité 2': 0, 'Priorité 3': 0, 'Données insuffisantes': 0 };
    res.lignes.forEach(function (l) { nb[l[k[1]]]++; });
    // indicateur de référence pour la part des enfants zéro dose (recommandation Gavi)
    var tous = d.indicateurs;
    if (!A.tb.refZD) { var zd = tous.filter(function (i) { return /zéro dose/i.test(i.libelle) && /effectif/i.test(i.type); })[0]; A.tb.refZD = zd ? zd.id : ''; }
    var part = null, zdP1 = 0, zdTot = 0;
    if (A.tb.refZD) {
      var tot = 0, p1 = 0;
      d.valeurs.forEach(function (v) { if (v[1] === A.tb.refZD && typeof v[2] === 'number') { tot += v[2]; if (parNom[v[0]] && parNom[v[0]][k[1]] === 'Priorité 1') p1 += v[2]; } });
      part = tot ? 100 * p1 / tot : null; zdP1 = p1; zdTot = tot;
    }
    var cib = cibleRef(d), nomsP1 = res.lignes.filter(function (l) { return l[k[1]] === 'Priorité 1'; }).map(function (l) { return l.district; });
    var cibP1 = cib ? cib.somme(nomsP1) : 0;
    var h = '';
    if (sim) h += '<div class="bandeau info"><span class="ico">🧪</span><div><b>Simulation</b> avec ' + inds.length + ' indicateur(s) : ce résultat n\'est pas enregistré dans le Google Sheet.</div></div>';
    else if (Math.abs(te - 100) > .01 || Math.abs(tq - 100) > .01) h += '<div class="bandeau alerte"><span class="ico">⚠️</span><div>Les poids ne totalisent pas 100 (effectif : ' + fmt(te, 2) + ', équité : ' + fmt(tq, 2) + '). Le classement est provisoire.</div></div>';
    else if (cfg.parametres_valides !== 'OUI') h += '<div class="bandeau alerte"><span class="ico">✏️</span><div>Méthodes et poids <b>provisoires</b> (non encore validés en plénière).</div></div>';
    // contrôle de cohérence avec la feuille Calculs du Google Sheet
    if (!sim && d.calculs_sheet && d.calculs_sheet.lignes) {
      var norm = function (v) { return String(v === null || v === undefined ? '' : v).normalize('NFC').trim(); };
      var ecart = 0, diff = 0, nbc = 0, nonNum = 0, ex = [];
      d.calculs_sheet.lignes.forEach(function (s) {
        var l = parNom[s.district]; if (!l) return; nbc++;
        [['score_effectif', s.score_effectif], ['score_equite', s.score_equite]].forEach(function (x) {
          if (l[x[0]] === null) return;
          if (typeof x[1] !== 'number') { nonNum++; if (ex.length < 3) ex.push(s.district + ' – ' + x[0] + ' : Sheet « ' + norm(x[1]) + ' » / application ' + fmt(l[x[0]], 4)); return; }
          ecart = Math.max(ecart, Math.abs(x[1] - l[x[0]]));
        });
        if (s.classe_intersection !== null && s.classe_intersection !== undefined && norm(s.classe_intersection) !== l.classe_intersection) { diff++; if (ex.length < 3) ex.push(s.district + ' – noyau robuste : Sheet « ' + norm(s.classe_intersection) + ' » / application « ' + l.classe_intersection + ' »'); }
        if (norm(s.classe_union) !== l.classe_union) { diff++; if (ex.length < 3) ex.push(s.district + ' – classe union : Sheet « ' + norm(s.classe_union) + ' » / application « ' + l.classe_union + ' »'); }
      });
      var bon = ecart < 1e-6 && !diff && !nonNum && nbc === res.lignes.length;
      h += bon ? '<div class="bandeau ok small"><span class="ico">🧮</span><div>Contrôle : les scores et classes de la feuille « Calculs » du Google Sheet sont identiques à ceux affichés (' + nbc + ' districts).</div></div>'
        : '<div class="bandeau alerte small"><span class="ico">🧮</span><div>Contrôle : la feuille « Calculs » du Google Sheet diffère de l\'affichage (écart max ' + fmt(ecart, 6) + ', ' + nonNum + ' score(s) non numérique(s), ' + diff + ' classe(s) différente(s), ' + nbc + '/' + res.lignes.length + ' districts).' +
          (ex.length ? '<br>Exemples : ' + ex.map(esc).join(' ; ') : '') +
          (A.estAdmin ? (function (g) {
            return '<details style="margin-top:6px"><summary>Diagnostic (à copier pour le support)</summary><pre class="small" style="white-space:pre-wrap;user-select:all">' +
              esc('Page : ' + VERSION_UI + '\nCode.gs version : ' + (g.version || A.versionBackend || 'ancienne (≤ 1.3.1) : Code.gs pas redéployé') + '\nParamètres régionaux du classeur : ' + (g.locale || '?') + '\nSyntaxe des formules : ' + ({ anglais: 'anglaise (« , »)', regional: 'régionale (« ; »)', echec: 'ÉCHEC des deux syntaxes' }[g.syntaxe] || 'non déterminée (régénérez)') +
                '\n' + (g.cellule || '') + ' affiche : ' + (g.affiche_effectif || '') + '\nFormule : ' + (g.formule_effectif || '') +
                '\nScore du 1er indicateur affiche : ' + (g.affiche_score_indicateur || '') + '\nValeur brute C5 affiche : ' + (g.affiche_brut || '') +
                '\nFormule C5 : ' + (g.formule_brut || '') + (g.erreur ? '\nErreur : ' + g.erreur : '')) + '</pre></details>';
          })(d.calculs_sheet.diagnostic || {}) : '') +
          (A.estAdmin ? '<br><button class="btn petit" id="regen" style="margin-top:6px">Régénérer la feuille « Calculs »</button>' : ' Prévenez l\'administrateur.') + '</div></div>';
    }
    if (!sim) h += '<div class="bandeau info small"><span class="ico">ℹ️</span><div>Le tableau de bord affiche le <b>paramétrage officiel</b> enregistré dans le Google Sheet (indicateurs retenus, modes de classement, poids, k). ' +
      'Il change quand ce paramétrage change' + (A.estAdmin ? ' (onglets « Indicateurs retenus », « Modes de classement », « Poids », ou « Appliquer » dans le Simulateur)' : '') + ' ; il se met à jour automatiquement. Pour tester d\'autres choix sans rien modifier, utilisez le <b>Simulateur</b>.' +
      ' <button class="btn petit" id="actualiser">↻ Actualiser</button></div></div>';
    var vides = sim ? (A.sim.sansDonnees || []) : sansDonnees(inds).map(function (i) { return i.id; });
    if (vides.length) h += '<div class="bandeau alerte"><span class="ico">📭</span><div><b>Indicateur(s) sans aucune donnée : ' + vides.map(esc).join(', ') + '.</b> ' +
      (sim ? 'Ils sont <b>exclus du calcul</b> du simulateur (rien n\'est inventé) jusqu\'à la saisie de leurs valeurs.' :
        'Ils sont retenus dans le paramétrage officiel : chaque district reçoit la valeur neutre (' + fmt(Number(A.donnees.config.valeur_neutre) || 50, 0) + '), ce qui ne change pas l\'ordre des districts mais rapproche tous les scores. Retirez-les des indicateurs retenus ou saisissez leurs données' + (A.estAdmin ? ' (onglet « Indicateurs & données »)' : '') + '.') + '</div></div>';
    var memesPoids = inds.every(function (i) { return Math.abs((Number(i.poids_effectif) || 0) - (Number(i.poids_equite) || 0)) < 1e-9; });
    var memesP1 = res.lignes.every(function (l) { return (l.classe_effectif === 'Priorité 1') === (l.classe_equite === 'Priorité 1'); });
    if (memesPoids) h += '<div class="bandeau alerte"><span class="ico">⚖️</span><div><b>Les poids « orienté effectif » et « orienté équité » sont identiques</b> pour chaque indicateur : les deux scores sont donc égaux et les quatre scénarios donnent les <b>mêmes districts Priorité 1</b>. ' +
      'Pour que les scénarios se distinguent, donnez des poids différents aux deux systèmes' + (sim ? ' (pondération « par composante » ou poids par indicateur)' : (A.estAdmin ? ' dans l\'onglet « Poids »' : '')) + '.</div></div>';
    else if (memesP1) h += '<div class="bandeau info small"><span class="ico">ℹ️</span><div>Avec ces poids, les districts Priorité 1 sont <b>les mêmes</b> en effectif et en équité : union et noyau robuste donnent donc les mêmes Priorité 1 (seuls les rangs et les Priorité 2 diffèrent).</div></div>';
    h += '<div class="carte"><div class="actions" style="justify-content:space-between"><div class="segment" id="seg">' +
      SCENARIOS.map(function (s) { return '<button data-s="' + s.id + '" class="' + (A.tb.scenario === s.id ? 'actif' : '') + '">' + s.nom + '</button>'; }).join('') +
      '</div><span class="small muted">Priorité 1 : score ≥ moyenne + ' + fmt(res.stats.k, 2) + ' × écart-type ; Priorité 2 : score ≥ moyenne. Union : P1 si P1 en effectif <b>ou</b> en équité. Noyau robuste : P1 si P1 en effectif <b>et</b> en équité.</span>' +
      '<button class="btn primaire petit" id="meilleurs">🏆 Meilleur résultat par scénario</button><button class="btn petit' + (A.tb.brut ? ' primaire' : '') + '" id="brut" title="Voir les valeurs telles qu\'elles sont dans les données, sans score ni pondération">📊 Données brutes (sans recalcul)</button><button class="btn petit' + (A.tb.polio ? ' primaire' : '') + '" id="polio" title="Districts du périmètre de la riposte polio 2027 (OMS), union avec les Priorité 1 et effet sur les zéro dose et la vaccination">🛡 Ciblage polio 2027</button>' + (A.estAdmin ? '<button class="btn petit" id="rapport" title="Rapport rédigé à partir de ce classement : à imprimer en PDF ou à télécharger">📄 Rapport ' + (sim ? 'de la simulation' : 'du classement') + '</button>' : '') + '</div><div id="zone-meilleurs"></div></div>';
    h += '<div class="kpis"><div class="kpi"><div class="v" style="color:var(--p1)">' + nb['Priorité 1'] + '</div><div class="l">districts Priorité 1</div></div>' +
      '<div class="kpi"><div class="v" style="color:#b7791f">' + nb['Priorité 2'] + '</div><div class="l">districts Priorité 2</div></div>' +
      '<div class="kpi"><div class="v" style="color:#8a7440">' + nb['Priorité 3'] + '</div><div class="l">districts Priorité 3</div></div>' +
      (part !== null ? '<div class="kpi" id="kpi-zd" title="Somme des valeurs de l\'indicateur telles qu\'elles sont dans les données (valeurs négatives comprises, comme dans le classeur). La recherche automatique, elle, compte les valeurs négatives pour 0 : ses totaux peuvent donc différer légèrement."><div class="v">' + fmt(zdP1, 0) + ' <span style="font-size:.6em">(' + fmt(part, 1) + ' %)</span></div><div class="l">enfants zéro dose (' + esc(A.tb.refZD) + ') dans les districts Priorité 1, sur ' + fmt(zdTot, 0) + '</div></div>' : '') +
      (cib ? '<div class="kpi" id="kpi-cible"><div class="v">' + fmt(cibP1, 0) + ' <span style="font-size:.6em">(' + fmt(100 * cibP1 / cib.total, 1) + ' %)</span></div><div class="l">enfants cibles 0-11 mois (' + esc(cib.id) + ') dans les districts Priorité 1, sur ' + fmt(cib.total, 0) + (cib.src === 'integre' ? ' <span title="I62 pas encore dans le Google Sheet : valeurs calculées depuis les sources du classeur">*</span>' : '') + '</div></div>' : '') +
      (nb['Données insuffisantes'] ? '<div class="kpi"><div class="v">' + nb['Données insuffisantes'] + '</div><div class="l">sans score</div></div>' : '') + '</div>';
    if (A.tb.brut) h += blocBrut(d, inds, nomsP1, cib);
    if (A.tb.polio) h += blocPolio(d, res, cib, k);
    if (sim) h += blocRoutine(d, nomsP1, cib);
    h += blocContributions(res, inds, cfg, k);
    var indsOrd = ordreContrib(res, inds, cfg, k);
    h += '<div class="grille" style="grid-template-columns:minmax(0,1fr)"><div class="carte"><h3>Carte des districts – ' + scenario(A.tb.scenario).court + '</h3>';
    if (A.geo) {
      var nonCarto = res.lignes.filter(function (l) { return !A.geo.feats.some(function (f) { return f.nom === l.district; }); }).map(function (l) { return l.district; });
      h += '<div class="carte-geo" id="cg"><svg viewBox="0 0 ' + A.geo.W + ' ' + A.geo.H.toFixed(0) + '" preserveAspectRatio="xMidYMid meet" id="svg">' +
        A.geo.feats.map(function (f) { var l = parNom[f.nom]; var cl = l ? classeCss(l[k[1]]) : 'na'; return '<path d="' + f.d + '" data-d="' + esc(f.nom) + '" style="fill:var(--' + cl + ')"></path>'; }).join('') +
        '</svg><div class="carte-zoom"><button data-z="1.5" title="Zoomer">+</button><button data-z="0.67" title="Dézoomer">−</button><button data-z="0" title="Vue d\'ensemble">⤢</button></div><div class="bulle hidden" id="bulle"></div></div>' +
        '<div class="legende"><span style="--k:var(--p1)">Priorité 1 (' + nb['Priorité 1'] + ')</span><span style="--k:var(--p2)">Priorité 2 (' + nb['Priorité 2'] + ')</span><span style="--k:var(--p3)">Priorité 3 (' + nb['Priorité 3'] + ')</span><span style="--k:var(--na)">Sans score / non apparié</span></div>' +
        (nonCarto.length ? '<p class="small muted">Districts sans limite sur la carte : ' + esc(nonCarto.join(', ')) + '.</p>' : '') +
        '<p class="attribution">Limites : ' + esc(A.geo.source) + ' ' + esc(A.geo.traitements) + ' Les limites administratives sont une approximation des districts sanitaires.</p>';
    } else h += '<p class="muted">Carte indisponible (fichier data/districts.geojson non chargé).</p>';
    h += '</div></div>';
    // tableau
    h += '<div class="carte"><div class="actions" style="justify-content:space-between;margin-bottom:10px"><h3 style="margin:0">Scores par indicateur (0-100) et classement</h3>' +
      '<span class="actions"><input type="text" id="filtre" placeholder="Filtrer district ou région…" value="' + esc(A.tb.filtre) + '" style="width:220px">' +
      (A.tb.refZD !== null ? '<select id="refzd" title="Indicateur de référence pour la part des enfants zéro dose"><option value="">(pas d\'indicateur de référence)</option>' + tous.map(function (i) { return '<option value="' + esc(i.id) + '"' + (A.tb.refZD === i.id ? ' selected' : '') + '>Réf. : ' + esc(i.id) + '</option>'; }).join('') + '</select>' : '') +
      '<button class="btn petit" id="csv">⬇ Export CSV</button><button class="btn petit" onclick="window.print()">🖨 Imprimer</button></span></div>' +
      '<div class="table-wrap"><table class="t" id="tab"><thead><tr>' +
      '<th class="tri" data-t="rang">Rang</th><th class="tri" data-t="region">Région</th><th class="tri" data-t="district">District</th><th class="tri" data-t="classe">Classe</th>' +
      '<th class="tri n" data-t="score">' + (combine() ? scenario(A.tb.scenario).score : 'Score') + '</th>' +
      (combine() ? '<th>Motif P1 (union)</th><th class="n">Score eff.</th><th class="n">Score équ.</th>' : '') +
      indsOrd.map(function (i) { var w = A.tb.scenario === 'effectif' ? i.poids_effectif : A.tb.scenario === 'equite' ? i.poids_equite : null; return '<th class="tri n" data-t="i:' + esc(i.id) + '" title="' + esc(i.libelle + ' – ' + nomMethode(i)) + '">' + esc(i.id) + (w !== null ? '<div class="small muted">poids ' + fmt(w, 1) + '</div>' : '') + '</th>'; }).join('') +
      '<th class="n">Manquants</th></tr></thead><tbody></tbody></table></div><p class="small muted">Survolez un score pour voir la valeur brute. Cellule « – » = donnée manquante (score neutre ' + (cfg.manquants === 'renormaliser' ? 'non appliqué : poids renormalisés' : fmt(cfg.valeur_neutre)) + ').</p></div>';
    m.innerHTML = h;

    var corps = function () {
      var f = A.tb.filtre.toLowerCase();
      var l = res.lignes.filter(function (x) { return !f || (x.district + ' ' + x.region).toLowerCase().indexOf(f) >= 0; });
      var t = A.tb.tri, s = A.tb.sens;
      var val = function (x) {
        if (t === 'rang') return x[k[2]] === null ? 1e9 : x[k[2]];
        if (t === 'region') return x.region; if (t === 'district') return x.district;
        if (t === 'classe') return x[k[1]] + (1e6 + (x[k[2]] || 0));
        if (t === 'score') return x[k[0]] === null ? -1e9 : -x[k[0]];
        if (t.indexOf('i:') === 0) { var v = x.score[t.slice(2)]; return v === null ? 1e9 : -v; }
        return 0;
      };
      l.sort(function (a, b) { var va = val(a), vb = val(b); return (va < vb ? -1 : va > vb ? 1 : 0) * s; });
      $('#tab tbody').innerHTML = l.map(function (x) {
        return '<tr data-d="' + esc(x.district) + '"><td class="n">' + (x[k[2]] || '–') + '</td><td>' + esc(x.region) + '</td><td><b>' + esc(x.district) + '</b></td><td><span class="classe ' + classeCss(x[k[1]]) + '">' + esc(x[k[1]]) + '</span></td>' +
          '<td class="n">' + fmt(x[k[0]], combine() ? 2 : 1) + '</td>' +
          (combine() ? '<td>' + esc(x.motif) + '</td><td class="n">' + fmt(x.score_effectif) + '</td><td class="n">' + fmt(x.score_equite) + '</td>' : '') +
          indsOrd.map(function (i) { var sc = x.score[i.id]; var bg = sc === null ? '' : 'background:rgba(192,57,43,' + (0.06 + 0.5 * sc / 100).toFixed(2) + ')'; return '<td class="n"><span class="cellscore" style="' + bg + '" title="Valeur brute : ' + esc(fmtBrut(x.brut[i.id])) + ' ' + esc(i.unite) + '">' + fmt(sc) + '</span></td>'; }).join('') +
          '<td class="n" title="' + esc(x.manquants.join(', ')) + '">' + (x.manquants.length || '') + '</td></tr>';
      }).join('');
    };
    corps();
    $('#filtre').oninput = function () { A.tb.filtre = this.value; corps(); };
    $$('#tab th.tri').forEach(function (th) { th.onclick = function () { if (A.tb.tri === th.dataset.t) A.tb.sens *= -1; else { A.tb.tri = th.dataset.t; A.tb.sens = 1; } corps(); }; });
    $$('#seg button').forEach(function (b) { b.onclick = function () { A.tb.scenario = b.dataset.s; rendreTableau(m, sim); }; });
    if ($('#refzd')) $('#refzd').onchange = function () { A.tb.refZD = this.value; rendreTableau(m, sim); };
    if ($('#rt-pct')) {
      var majRt = function () { var r = routineParams(); var v = Number(String($('#rt-pct').value).replace(',', '.')); r.pct = isFinite(v) && v >= 0 ? Math.min(100, v) : r.pct; r.base = $('#rt-base').value; var y = window.scrollY; rendreTableau(m, sim); window.scrollTo(0, y); };
      $('#rt-pct').onchange = majRt; $('#rt-base').onchange = majRt;
    }
    $('#csv').onclick = function () { exporterCSV(res, inds); };
    var redessiner = function () { var y = window.scrollY; rendreTableau(m, sim); window.scrollTo(0, y); };
    $('#brut').onclick = function () { A.tb.brut = !A.tb.brut; redessiner(); if (A.tb.brut && $('#brut-carte') && $('#brut-carte').scrollIntoView) $('#brut-carte').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    if ($('#brut-carte')) {
      $$('[data-brut-tri]').forEach(function (th) { th.onclick = function () { A.tb.brutTri = th.dataset.brutTri; redessiner(); }; });
      $('#brut-mode').onchange = function () { A.tb.brutMode = this.value; redessiner(); };
      $('#brut-n').onchange = function () { var v = Math.round(Number(this.value)); A.tb.brutN = v >= 1 ? v : 20; redessiner(); };
      $('#brut-fermer').onclick = function () { A.tb.brut = false; redessiner(); };
      $('#brut-xlsx').onclick = function () { var a = document.createElement('a'); a.href = URL.createObjectURL(classeurXlsx(blocBrut.feuilles)); a.download = 'donnees_brutes_' + new Date().toISOString().slice(0, 10) + '.xlsx'; document.body.appendChild(a); a.click(); a.remove(); };
    }
    $('#polio').onclick = function () { A.tb.polio = !A.tb.polio; redessiner(); if (A.tb.polio && $('#polio-carte') && $('#polio-carte').scrollIntoView) $('#polio-carte').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    if ($('#polio-carte')) {
      $('#polio-fermer').onclick = function () { A.tb.polio = false; redessiner(); };
      $$('#polio-svg path[data-pd]').forEach(function (p) { p.addEventListener('click', function () { basculerPolio(p.dataset.pd, p.dataset.st); redessiner(); }); });
      $$('[data-pchk]').forEach(function (c) { c.onchange = function () { basculerPolio(c.dataset.pchk, c.dataset.st); redessiner(); }; });
      var ajouterMain = function () {
        var v = $('#polio-aj').value.trim(), noms = A.donnees.districts.map(function (x) { return x.district; });
        var nom = noms.filter(function (n) { return n === v; })[0] || noms.filter(function (n) { return Logic.Noms.cle(n) === Logic.Noms.cle(v); })[0];
        if (!nom) return toast('District inconnu : ' + v + '. Choisissez un nom dans la liste.', 'erreur');
        var dj = $$('[data-pchk]').filter(function (c) { return c.dataset.pchk === nom && c.checked; })[0];
        if (dj) return toast(nom + ' est déjà retenu (' + ({ deux: 'Priorité 1 et périmètre polio', p1: 'Priorité 1', polio: 'périmètre polio', main: 'déjà ajouté à la main' }[dj.dataset.st] || 'retenu') + ').', 'ok');
        var man = choixManuels(); if (man.moins[nom]) delete man.moins[nom]; else man.plus[nom] = true;
        redessiner(); toast(nom + ' ajouté à la main.', 'ok');
      };
      $('#polio-aj-go').onclick = ajouterMain;
      $('#polio-aj').onkeydown = function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); ajouterMain(); } };
      if ($('#polio-man-raz')) $('#polio-man-raz').onclick = function () { A.tb.polioMan = { plus: {}, moins: {} }; redessiner(); };
      $('#polio-xlsx').onclick = function () { var a = document.createElement('a'); a.href = URL.createObjectURL(classeurXlsx(blocPolio.feuilles || [])); a.download = 'ciblage_polio_2027_' + new Date().toISOString().slice(0, 10) + '.xlsx'; document.body.appendChild(a); a.click(); a.remove(); };
    }
    if ($('#rapport')) $('#rapport').onclick = function () { try { ouvrirRapport(sim); } catch (e) { if (window.console) console.error(e); toast('Rapport impossible : ' + e.message, 'erreur'); } };
    $('#meilleurs').onclick = function () {
      var z = $('#zone-meilleurs');
      if (z.innerHTML) { z.innerHTML = ''; this.textContent = '🏆 Meilleur résultat par scénario'; return; }
      this.textContent = 'Masquer la comparaison';
      z.innerHTML = meilleursParScenario(res, d);
      $$('[data-voir]', z).forEach(function (b) { b.onclick = function () { A.tb.scenario = b.dataset.voir; A.tb.tri = 'rang'; A.tb.sens = 1; rendreTableau(m, sim); }; });
    };
    if ($('#actualiser')) $('#actualiser').onclick = function () { var b = this; occupe(b, chargerEtat().then(function () { return chargerDonnees('complet'); })).then(function () { rendreTableau(m); toast('Données relues dans le Google Sheet.', 'ok'); }).catch(function (e) { toast(e.message, 'erreur'); }); };
    if ($('#regen')) $('#regen').onclick = function () { appel('genererFormules', { cle: A.cleAdmin ? A.cleAdmin() : '' }, this).then(function (r) { var sx = r && r.calculs && r.calculs.syntaxe; toast(sx === 'echec' ? 'Feuille « Calculs » régénérée, mais Google refuse encore les formules : copiez le bloc Diagnostic.' : 'Feuille « Calculs » régénérée' + (sx === 'regional' ? ' (formules écrites en syntaxe française « ; »).' : '.'), sx === 'echec' ? 'erreur' : 'ok'); A.invaliderDonnees(); vueTableau(m); }).catch(function () { }); };
    if (A.geo) brancherCarte(parNom, k, inds, cfg);
  }

  function brancherCarte(parNom, k, inds, cfg) {
    var svg = $('#svg'), bulle = $('#bulle'), cg = $('#cg');
    var vb = A.tb.zoom || [0, 0, A.geo.W, A.geo.H];
    var appliquer = function () { svg.setAttribute('viewBox', vb.map(function (v) { return v.toFixed(1); }).join(' ')); A.tb.zoom = vb.slice(); };
    appliquer();
    var zoom = function (f, cx, cy) {
      if (f === 0) { vb = [0, 0, A.geo.W, A.geo.H]; return appliquer(); }
      var w = vb[2] / f, hh = vb[3] / f;
      if (w > A.geo.W * 1.2 || w < 40) return;
      cx = cx === undefined ? vb[0] + vb[2] / 2 : cx; cy = cy === undefined ? vb[1] + vb[3] / 2 : cy;
      vb = [cx - (cx - vb[0]) / f, cy - (cy - vb[1]) / f, w, hh]; appliquer();
    };
    $$('.carte-zoom button', cg).forEach(function (b) { b.onclick = function () { zoom(Number(b.dataset.z)); }; });
    var pt = function (ev) { var r = svg.getBoundingClientRect(); var sc = Math.max(vb[2] / r.width, vb[3] / r.height); var ox = (r.width * sc - vb[2]) / 2, oy = (r.height * sc - vb[3]) / 2; return [vb[0] - ox + (ev.clientX - r.left) * sc, vb[1] - oy + (ev.clientY - r.top) * sc, sc]; };
    svg.addEventListener('wheel', function (ev) { ev.preventDefault(); var p = pt(ev); zoom(ev.deltaY < 0 ? 1.25 : 0.8, p[0], p[1]); }, { passive: false });
    var drag = null, pointeurs = {}, pinch = null;
    svg.addEventListener('pointerdown', function (ev) { pointeurs[ev.pointerId] = ev; svg.setPointerCapture(ev.pointerId); drag = { x: ev.clientX, y: ev.clientY, vb: vb.slice(), bouge: false }; });
    svg.addEventListener('pointermove', function (ev) {
      if (pointeurs[ev.pointerId]) pointeurs[ev.pointerId] = ev;
      var ids = Object.keys(pointeurs);
      if (ids.length === 2) {
        var a = pointeurs[ids[0]], b = pointeurs[ids[1]], dd = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (pinch) zoom(dd / pinch); pinch = dd; return;
      }
      if (drag && (Math.abs(ev.clientX - drag.x) + Math.abs(ev.clientY - drag.y) > 4)) {
        drag.bouge = true;
        var r = svg.getBoundingClientRect(), sc = Math.max(drag.vb[2] / r.width, drag.vb[3] / r.height);
        vb = [drag.vb[0] - (ev.clientX - drag.x) * sc, drag.vb[1] - (ev.clientY - drag.y) * sc, drag.vb[2], drag.vb[3]]; appliquer();
        bulle.classList.add('hidden');
        return;
      }
      var p = ev.target.closest && ev.target.closest('path');
      if (p && ev.pointerType === 'mouse') montrer(p, ev);
      else if (ev.pointerType === 'mouse') bulle.classList.add('hidden');
    });
    var fin = function (ev) {
      var clic = drag && !drag.bouge && Object.keys(pointeurs).length === 1;
      delete pointeurs[ev.pointerId]; pinch = null;
      if (clic) { var p = document.elementFromPoint(ev.clientX, ev.clientY); if (p && p.tagName === 'path') { montrer(p, ev); surligner(p.dataset.d); } }
      drag = null;
    };
    svg.addEventListener('pointerup', fin); svg.addEventListener('pointercancel', fin);
    svg.addEventListener('pointerleave', function () { bulle.classList.add('hidden'); });
    function montrer(p, ev) {
      var l = parNom[p.dataset.d], r = cg.getBoundingClientRect();
      bulle.innerHTML = '<b>' + esc(p.dataset.d) + '</b>' + (l ? '<br>' + esc(l.region) + '<br>Classe : ' + esc(l[k[1]]) + (l[k[2]] ? ' (rang ' + l[k[2]] + ')' : '') +
        '<br>Score effectif : ' + fmt(l.score_effectif) + ' · équité : ' + fmt(l.score_equite) + (l.motif ? '<br>Motif : ' + esc(l.motif) : '') + (l.manquants.length ? '<br>Manquants : ' + esc(l.manquants.join(', ')) : '') +
          (inds ? systemesDe(A.tb.scenario).map(function (sys) { var cs = contributions(l, inds, sys, cfg); return cs.length ? '<br><span class="small">Contributions ' + (sys === 'e' ? 'effectif' : 'équité') + ' : ' + cs.map(function (c) { return esc(c.i.id) + ' ' + fmt(c.pts, 1); }).join(' · ') + '</span>' : ''; }).join('') : '') : '<br>Pas de données');
      bulle.classList.remove('hidden');
      var x = ev.clientX - r.left + 12, y = ev.clientY - r.top + 12;
      if (x > r.width - 250) x = ev.clientX - r.left - 250;
      bulle.style.left = x + 'px'; bulle.style.top = Math.min(y, r.height - 120) + 'px';
    }
    function surligner(nom) {
      $$('#svg path.actif').forEach(function (x) { x.classList.remove('actif'); });
      var p = $('#svg path[data-d="' + (window.CSS && CSS.escape ? CSS.escape(nom) : nom) + '"]'); if (p) p.classList.add('actif');
      $$('#tab tr').forEach(function (tr) { tr.style.outline = tr.dataset.d === nom ? '2px solid #111' : ''; });
      var tr = $$('#tab tr').filter(function (t) { return t.dataset.d === nom; })[0]; if (tr && tr.scrollIntoView) tr.scrollIntoView({ block: 'nearest' });
    }
    $('#tab tbody').onclick = function (ev) { var tr = ev.target.closest('tr'); if (tr) surligner(tr.dataset.d); };
  }

  // Comparaison des scénarios : pour chacun, nb de Priorité 1, couverture des enfants zéro dose et districts Priorité 1 par rang
  function meilleursParScenario(res, d) {
    var ref = A.tb.refZD, tot = 0, zd = {};
    if (ref) d.valeurs.forEach(function (v) { if (v[1] === ref && typeof v[2] === 'number') { tot += v[2]; zd[v[0]] = v[2]; } });
    var stats = SCENARIOS.map(function (s) {
      var p1 = res.lignes.filter(function (l) { return l[s.cles[1]] === 'Priorité 1'; }).sort(function (a, b) { return a[s.cles[2]] - b[s.cles[2]]; });
      var cz = 0; p1.forEach(function (l) { cz += zd[l.district] || 0; });
      return { s: s, p1: p1, zd: cz, part: tot ? 100 * cz / tot : null, parDistrict: p1.length && tot ? 100 * cz / tot / p1.length : null };
    });
    var cib = cibleRef(d);
    var maxPart = Math.max.apply(null, stats.map(function (x) { return x.part || 0; }));
    var maxEff = Math.max.apply(null, stats.map(function (x) { return x.parDistrict || 0; }));
    return '<p class="small muted" style="margin:10px 0 6px">Pour chaque scénario : nombre de districts Priorité 1, part des enfants zéro dose' + (ref ? ' (' + esc(ref) + ')' : '') + ' qu\'ils regroupent, part moyenne par district retenu (efficience), et districts Priorité 1 du mieux classé au moins bien classé. ' +
      '🥇 = valeur la plus élevée. Le choix final reste à confronter au financement et à la capacité de mise en œuvre (guide Gavi).</p><div class="grille g4">' +
      stats.map(function (x) {
        return '<div class="carte" style="margin:0;border-top:4px solid var(--p1)"><h4>' + esc(x.s.nom) + '</h4>' +
          '<div class="small"><b>' + x.p1.length + '</b> districts Priorité 1</div>' +
          (x.part !== null ? '<div class="small"><b>' + fmt(x.zd, 0) + '</b> enfants zéro dose (<b>' + fmt(x.part, 1) + ' %</b>)' + (x.part === maxPart && maxPart > 0 ? ' 🥇' : '') + '</div>' +
            (cib ? '<div class="small"><b>' + fmt(cib.somme(x.p1), 0) + '</b> enfants cibles 0-11 mois (<b>' + pc(100 * cib.somme(x.p1) / cib.total) + '</b>)</div>' : '') + '<div class="small"><b>' + fmt(x.parDistrict, 2) + ' %</b> des zéro dose par district retenu' + (x.parDistrict === maxEff && maxEff > 0 ? ' 🥇' : '') + '</div>' : '') +
          '<ol class="small" style="margin:8px 0 8px 18px;padding:0;max-height:260px;overflow:auto">' + x.p1.map(function (l) { return '<li>' + esc(l.district) + ' <span class="muted">(' + fmt(l[x.s.cles[0]], combinee(x.s.id) ? 2 : 1) + ')</span></li>'; }).join('') + '</ol>' +
          (x.p1.length ? '' : '<p class="small muted">Aucun district Priorité 1.</p>') +
          '<button class="btn petit" data-voir="' + x.s.id + '">Afficher ce scénario</button></div>';
      }).join('') + '</div>';
  }

  function exporterCSV(res, inds) {
    var sep = ';', q = function (v) { v = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var nb = function (v) { return v === null || v === undefined ? '' : String(Math.round(v * 1e6) / 1e6).replace('.', ','); };
    var tete = ['Région', 'District', 'Score effectif', 'Rang effectif', 'Classe effectif', 'Score équité', 'Rang équité', 'Classe équité', 'Écart réduit max', 'Rang union', 'Classe union', 'Motif', 'Écart réduit min', 'Rang noyau robuste', 'Classe noyau robuste']
      .concat(inds.map(function (i) { return 'Valeur ' + i.id; })).concat(inds.map(function (i) { return 'Score ' + i.id; })).concat(['Indicateurs manquants']);
    var lignes = res.lignes.map(function (l) {
      return [q(l.region), q(l.district), nb(l.score_effectif), l.rang_effectif || '', q(l.classe_effectif), nb(l.score_equite), l.rang_equite || '', q(l.classe_equite), nb(l.ecart_reduit_max), l.rang_union || '', q(l.classe_union), q(l.motif), nb(l.ecart_reduit_min), l.rang_intersection || '', q(l.classe_intersection)]
        .concat(inds.map(function (i) { return nb(l.brut[i.id]); })).concat(inds.map(function (i) { return nb(l.score[i.id]); })).concat([q(l.manquants.join(' '))]).join(sep);
    });
    var blob = new Blob(['﻿' + tete.map(q).join(sep) + '\n' + lignes.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'classement_districts.csv'; document.body.appendChild(a); a.click(); a.remove();
  }


  // ------------------------------------------------------------------ 6. simulateur
  A.sim = null;
  var METH_GLOBALES = [['indicateur', 'Méthode arrêtée pour chaque indicateur'], ['percentile', 'Rang percentile (tous)'], ['minmax', 'Min-max (tous)'], ['valeur', 'Valeur absolue (tous)'], ['zscore', 'Score z (tous)'], ['quantiles:4', 'Quartiles (tous)'], ['quantiles:5', 'Quintiles (tous)']];
  function initSim() {
    if (A.sim) return;
    var axes = {};
    A.etat.composantes.forEach(function (c, k) { axes[c.id] = [50, 20, 15, 15][k] || 10; });
    var choix = {};
    retenus().forEach(function (i) { choix[i.id] = true; });
    A.sim = { mode: 'top', n: 1, choix: choix, poids: 'composante', axes: axes, methode: 'indicateur', k: kVal(A.etat.config.k_ecart_type, 1), ouvertes: {} };
  }
  function classementComp(cid) {
    var rc = (A.etat.resultats.composantes || []).filter(function (x) { return x.composante === cid; })[0];
    return rc ? rc.final : [];
  }
  function selectionSim() {
    var s = A.sim, ids = [];
    A.etat.composantes.forEach(function (c) {
      classementComp(c.id).forEach(function (x) {
        if (s.mode === 'top' ? (x.rang <= s.n && x.voix > 0) : s.choix[x.indicateur]) ids.push(x.indicateur);
      });
    });
    return ids;
  }
  function indicateursSim() {
    var s = A.sim, ids = selectionSim();
    var base = {}; A.donnees.indicateurs.forEach(function (i) { base[i.id] = i; });
    var inds = ids.filter(function (id) { return base[id]; }).map(function (id) {
      var i = Object.assign({}, base[id]);
      if (s.methode !== 'indicateur') { var p = s.methode.split(':'); i.methode = p[0]; i.parametre = p[1] || ''; }
      else if (s.methodesFixes && s.methodesFixes[id]) { i.methode = s.methodesFixes[id][0]; i.parametre = s.methodesFixes[id][1] || ''; i.sens = s.methodesFixes[id][2] === '-' ? '-' : '+'; }
      else if (!i.methode) i.methode = 'percentile';
      return i;
    });
    var vides = sansDonnees(inds).map(function (i) { return i.id; });
    s.sansDonnees = vides;
    if (vides.length) inds = inds.filter(function (i) { return vides.indexOf(i.id) < 0; });
    [['poids_effectif', /^effectif$/i], ['poids_equite', /^(équité|equite)$/i]].forEach(function (sys) {
      var autre = sys[0] === 'poids_effectif' ? /^(équité|equite)$/i : /^effectif$/i;
      var elig = inds.filter(function (i) { return !autre.test(i.type); });
      if (!elig.length) elig = inds;
      inds.forEach(function (i) { i[sys[0]] = 0; });
      if (s.poids === 'egal') { elig.forEach(function (i) { i[sys[0]] = 100 / elig.length; }); return; }
      if (s.poids === 'fixes') {
        var col = sys[0] === 'poids_effectif' ? 0 : 1, tf = 0;
        inds.forEach(function (i) { tf += Math.max(0, ((s.poidsFixes || {})[i.id] || [0, 0])[col]); });
        if (!tf) { elig.forEach(function (i) { i[sys[0]] = 100 / elig.length; }); return; }
        inds.forEach(function (i) { i[sys[0]] = 100 * Math.max(0, ((s.poidsFixes || {})[i.id] || [0, 0])[col]) / tf; });
        return;
      }
      var parC = {}, tot = 0;
      elig.forEach(function (i) { (parC[i.composante] = parC[i.composante] || []).push(i); });
      for (var c in parC) tot += Number(s.axes[c]) || 0;
      if (!tot) { elig.forEach(function (i) { i[sys[0]] = 100 / elig.length; }); return; }
      for (var c2 in parC) parC[c2].forEach(function (i) { i[sys[0]] = 100 * (Number(s.axes[c2]) || 0) / tot / parC[c2].length; });
    });
    return inds;
  }
  function vueSimulation(m) {
    chargerPuis(m, 'Chargement…', function () {
      initSim();
      if (A.parAOuvrir) { // ouverture par un lien de partage : le paramétrage est chargé tel que l'administrateur l'a enregistré
        var id = A.parAOuvrir, p = (A.donnees.parametrages || []).filter(function (x) { return x.id === id; })[0]; A.parAOuvrir = null;
        if (p) {
          var manque = chargerContenuSim(p.contenu); A.sim.parNom = p.nom; A.sim.parDesc = p.description || '';
          toast('Paramétrage partagé « ' + p.nom + ' » ouvert.' + (manque.length ? ' Indicateurs absents ignorés : ' + manque.join(', ') : ''), manque.length ? 'erreur' : 'ok');
          setTimeout(function () { var c = $('#polio-carte') || $('#sim-res'); if (c && c.scrollIntoView) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 400);
        } else toast('Le paramétrage partagé est introuvable (il a peut-être été supprimé).', 'erreur');
      }
      rendreSimulation(m);
    });
  }
  function rendreSimulation(m) {
    var s = A.sim, e = A.etat;
    var sel = {}; selectionSim().forEach(function (id) { sel[id] = true; });
    var aucunVote = e.composantes.every(function (c) { return classementComp(c.id).every(function (x) { return !x.voix; }); });
    var h = '<div class="carte"><h2>Simulateur de classement des districts</h2><p class="small muted">Choisissez les indicateurs à partir du classement issu des votes : soit les <b>n premiers de chaque composante</b>, soit une <b>sélection libre</b> (n\'importe quel indicateur, quel que soit son rang). ' +
      'Les scores des districts sont recalculés aussitôt, sans rien modifier dans le Google Sheet' + (A.estAdmin ? ' (bouton « Appliquer » pour enregistrer la sélection)' : '') + '.</p>' +
      '<div class="actions" style="margin-bottom:10px"><div class="segment" id="sim-mode"><button data-m="top" class="' + (s.mode === 'top' ? 'actif' : '') + '">n premiers par composante</button><button data-m="libre" class="' + (s.mode === 'libre' ? 'actif' : '') + '">Sélection libre</button></div>' +
      (s.mode === 'top' ? '<label class="small">n = <input type="number" id="sim-n" min="1" max="50" value="' + s.n + '" style="width:80px"></label>' :
        '<button class="btn petit" id="sim-copier">Partir des ' + s.n + ' premiers</button><button class="btn petit" id="sim-vider">Tout décocher</button>') +
      '<span class="small muted">' + Object.keys(sel).length + ' indicateur(s) sélectionné(s)</span></div>' +
      (s.mode === 'top' && aucunVote ? '<div class="bandeau alerte small"><span class="ico">ℹ️</span><div>Aucun vote enregistré : le mode « n premiers » ne retient rien. Utilisez la sélection libre.</div></div>' : '') +
      (s.mode === 'top' ? '<p class="small muted">Rang selon les votes (' + (e.config.mode_tirage === 'sans_remise' ? 'tours gagnés puis voix' : 'voix cumulées') + ') ; les ex aequo au rang n sont tous retenus ; un indicateur sans voix n\'est pas retenu.</p>' : '') +
      '<div class="grille g2">';
    e.composantes.forEach(function (c) {
      var l = classementComp(c.id), nbSel = l.filter(function (x) { return sel[x.indicateur]; }).length;
      var ouvert = s.ouvertes[c.id] || l.length <= 8;
      var vis = ouvert ? l : l.filter(function (x, k) { return k < 8 || sel[x.indicateur]; });
      h += '<div class="carte" style="border-top:5px solid ' + esc(c.couleur) + ';margin:0"><h3 style="color:' + esc(c.couleur) + '">' + esc(c.nom) + ' <span class="etiq">' + nbSel + ' / ' + l.length + '</span></h3>' +
        (l.length > 8 ? '<input type="text" class="sim-filtre" data-c="' + esc(c.id) + '" placeholder="Rechercher un indicateur…" style="margin-bottom:6px">' : '') +
        '<table class="t"><tbody>' + vis.map(function (x) {
          var i = ind(x.indicateur) || { libelle: x.indicateur, type: '' };
          return '<tr data-lib="' + esc((x.indicateur + ' ' + i.libelle).toLowerCase()) + '"><td><input type="checkbox" data-sim="' + esc(x.indicateur) + '"' + (sel[x.indicateur] ? ' checked' : '') + (s.mode === 'top' ? ' disabled' : '') + '></td><td class="n">' + x.rang + '</td><td class="wrap"><b>' + esc(x.indicateur) + '</b> ' + esc(i.libelle) + (i.type ? ' <span class="etiq">' + esc(i.type) + '</span>' : '') + '</td><td class="n">' + x.voix + ' v.</td></tr>';
        }).join('') + '</tbody></table>' + (l.length > vis.length ? '<button class="btn petit" data-ouvrir="' + esc(c.id) + '" style="margin-top:6px">Afficher les ' + l.length + ' indicateurs</button>' : '') + '</div>';
    });
    h += '</div></div>';
    h += '<div class="carte"><h3>Paramètres de calcul</h3><div class="grille g3">' +
      '<label class="champ"><span>Pondération</span><select id="sim-poids"><option value="composante"' + (s.poids === 'composante' ? ' selected' : '') + '>Par composante (poids ci-dessous répartis entre ses indicateurs)</option><option value="egal"' + (s.poids === 'egal' ? ' selected' : '') + '>Égale entre indicateurs</option><option value="fixes"' + (s.poids === 'fixes' ? ' selected' : '') + '>Poids par indicateur (paramétrage chargé ou onglet Poids), ramenés à 100</option></select></label>' +
      '<label class="champ"><span>Mode de classement</span><select id="sim-meth">' + METH_GLOBALES.map(function (x) { return '<option value="' + x[0] + '"' + (s.methode === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'; }).join('') + '</select></label>' +
      '<label class="champ"><span>k (Priorité 1 si score ≥ moyenne + k × écart-type)</span><input type="number" step="0.1" id="sim-k" value="' + s.k + '"></label></div>' +
      (s.poids === 'composante' ? '<div class="grille g4">' + e.composantes.map(function (c) { return '<label class="champ"><span>Poids ' + esc(c.nom) + '</span><input type="number" min="0" data-sax="' + esc(c.id) + '" value="' + s.axes[c.id] + '"></label>'; }).join('') + '</div>' : '') +
      '<p class="small muted">Système orienté effectif : indicateurs « Effectif » et « Les deux » ; orienté équité : « Équité » et « Les deux » (si un système n\'a aucun indicateur, tous sont utilisés). Chaque système totalise 100.</p>' +
      (A.estAdmin ? '<div class="actions"><button class="btn primaire" id="sim-appliquer">Appliquer cette simulation au Google Sheet…</button></div>' : '') + '</div>';
    h += blocOptim();
    h += blocParametrages();
    var oa = s.optAffiche;
    if (oa && oa.sig === JSON.stringify(contenuSim())) h += '<div class="bandeau ok" id="opt-affiche"><span class="ico">🔎</span><div><b>Paramétrage proposé par la recherche automatique</b> : ' + oa.nb + ' indicateurs (cochés en haut, en sélection libre), poids et modes par indicateur, k = ' + fmt(oa.k, 2) + ' → ' + oa.n + ' districts Priorité 1, ' + fmt(oa.pct, 1) + ' % des zéro dose. ' +
      'Résultats ci-dessous. Pour le garder : « 💾 Enregistrer » dans « Paramétrages enregistrés »' + (A.estAdmin ? ', ou « Appliquer cette simulation au Google Sheet »' : '') + '.</div></div>';
    h += '<div id="sim-res"></div>';
    m.innerHTML = h;
    var refaire = function () { rendreSimulation(m); };
    // chaque bloc est branché séparément : une erreur dans l'un ne doit pas désactiver les autres boutons
    [function () { brancherOptim(m, refaire); }, function () { brancherParametrages(m); }].forEach(function (f) {
      try { f(); } catch (e) { if (window.console) console.error(e); toast('Erreur d\'affichage du simulateur : ' + e.message, 'erreur'); }
    });
    $$('#sim-mode button').forEach(function (b) { b.onclick = function () { s.mode = b.dataset.m; refaire(); }; });
    if ($('#sim-n')) $('#sim-n').onchange = function () { s.n = Math.max(1, Math.round(Number(this.value) || 1)); refaire(); };
    if ($('#sim-copier')) $('#sim-copier').onclick = function () { var mm = s.mode; s.mode = 'top'; var ids = selectionSim(); s.mode = mm; s.choix = {}; ids.forEach(function (id) { s.choix[id] = true; }); refaire(); };
    if ($('#sim-vider')) $('#sim-vider').onclick = function () { s.choix = {}; refaire(); };
    $$('[data-sim]').forEach(function (cb) { cb.onchange = function () { if (cb.checked) s.choix[cb.dataset.sim] = true; else delete s.choix[cb.dataset.sim]; refaire(); }; });
    $$('[data-ouvrir]').forEach(function (b) { b.onclick = function () { s.ouvertes[b.dataset.ouvrir] = true; refaire(); }; });
    $$('.sim-filtre').forEach(function (f) { f.oninput = function () { var q = f.value.toLowerCase(); $$('tr[data-lib]', f.parentNode).forEach(function (tr) { tr.style.display = tr.dataset.lib.indexOf(q) >= 0 ? '' : 'none'; }); }; });
    $('#sim-poids').onchange = function () { s.poids = this.value; refaire(); };
    $('#sim-meth').onchange = function () { s.methode = this.value; refaire(); };
    $('#sim-k').onchange = function () { s.k = kVal(this.value, 1); refaire(); };
    $$('[data-sax]').forEach(function (x) { x.onchange = function () { s.axes[x.dataset.sax] = Number(x.value) || 0; refaire(); }; });
    var inds = indicateursSim();
    rendreTableau($('#sim-res'), { inds: inds, k: s.k });
    if ($('#sim-appliquer')) $('#sim-appliquer').onclick = function () { if (A.appliquerSimulation) A.appliquerSimulation(inds, s); };
  }

  // ------------------------------------------------------------------ recherche automatique (optimiseur)
  function optDefauts() {
    var s = A.sim;
    if (!s.opt) {
      var zd = (A.donnees.indicateurs || []).filter(function (i) { return /z[ée]ro\s*dose/i.test(i.libelle) && /^(nb|nombre|charge)/i.test(i.libelle); })[0]
        || (A.donnees.indicateurs || []).filter(function (i) { return i.id === 'I01'; })[0];
      s.opt = { systeme: 'union', objectif: 'cible', n: '', pct: 50, unite: 'pct', nombre: '', zd: zd ? zd.id : '', modes: true, poids: true, indicateurs: false, k: true, parComposante: true, wMin: 5, wMax: 50, res: null, ouvert: false };
    }
    return s.opt;
  }
  function blocOptim() {
    var o = optDefauts(), inds = A.donnees.indicateurs || [];
    var h = '<div class="carte" id="opt-carte"><details id="opt-det"' + (o.ouvert ? ' open' : '') + '><summary><h3 style="display:inline">🔎 Recherche automatique du meilleur paramétrage (zéro dose)</h3></summary>' +
      '<p class="small muted">L\'application essaie des dizaines de milliers de combinaisons de <b>modes de classement</b> et de <b>poids</b> (et, si vous le cochez, de <b>choix d\'indicateurs</b>) pour que les districts « Priorité 1 » regroupent le plus d\'enfants zéro dose avec le moins de districts possible. ' +
      'Le calcul se fait dans le navigateur, sur les données affichées ; rien n\'est écrit dans le Google Sheet. Le résultat peut être affiché dans le simulateur, puis enregistré comme paramétrage.</p>' +
      '<div class="grille g3">' +
      '<label class="champ"><span>Classement à optimiser</span><select id="opt-sys"><option value="union"' + (o.systeme === 'union' ? ' selected' : '') + '>Union (P1 en effectif OU en équité)</option><option value="effectif"' + (o.systeme === 'effectif' ? ' selected' : '') + '>Orienté effectif</option><option value="equite"' + (o.systeme === 'equite' ? ' selected' : '') + '>Orienté équité</option></select></label>' +
      '<label class="champ"><span>Mesure des enfants zéro dose</span><select id="opt-zd">' + inds.map(function (i) { return '<option value="' + esc(i.id) + '"' + (i.id === o.zd ? ' selected' : '') + '>' + esc(i.id + ' – ' + i.libelle) + '</option>'; }).join('') + '</select></label>' +
      '<label class="champ"><span>Objectif</span><select id="opt-obj"><option value="cible"' + (o.objectif === 'cible' ? ' selected' : '') + '>Fixer une couverture des zéro dose → le moins de districts P1</option><option value="budget"' + (o.objectif === 'budget' ? ' selected' : '') + '>Fixer un nombre de districts P1 → le plus de zéro dose</option></select></label></div>' +
      '<div class="grille g4">' +
      (o.objectif === 'budget' ? '<label class="champ"><span>N districts P1 au plus (vide = nombre actuel)</span><input type="number" min="1" id="opt-n" value="' + esc(o.n) + '"></label>' :
        '<label class="champ"><span>Couverture des zéro dose visée</span><span style="display:flex;gap:6px"><input type="number" min="1" id="opt-pct" value="' + esc(o.unite === 'nombre' ? o.nombre : o.pct) + '" style="flex:1"><select id="opt-unite" style="width:auto"><option value="pct"' + (o.unite !== 'nombre' ? ' selected' : '') + '>% des zéro dose</option><option value="nombre"' + (o.unite === 'nombre' ? ' selected' : '') + '>enfants zéro dose</option></select></span></label>') +
      '<label class="champ"><span>Poids minimum par indicateur utilisé (%)</span><input type="number" min="0" max="50" id="opt-wmin" value="' + esc(o.wMin) + '"></label>' +
      '<label class="champ"><span>Poids maximum par indicateur (%)</span><input type="number" min="5" max="100" id="opt-wmax" value="' + esc(o.wMax) + '"></label>' +
      '<label class="champ"><span>k de départ (celui du simulateur)</span><input type="number" disabled value="' + esc(A.sim.k) + '" title="k du simulateur (modifiable plus haut)"></label></div>' +
      '<div class="actions" style="margin:6px 0 10px"><b class="small">Ce que l\'application peut changer :</b>' +
      '<label class="small"><input type="checkbox" id="opt-l-modes"' + (o.modes ? ' checked' : '') + '> modes de classement</label>' +
      '<label class="small"><input type="checkbox" id="opt-l-poids"' + (o.poids ? ' checked' : '') + '> poids</label>' +
      '<label class="small"><input type="checkbox" id="opt-l-ind"' + (o.indicateurs ? ' checked' : '') + '> choix des indicateurs (parmi tous ceux qui ont des données)</label>' +
      '<label class="small" title="Priorité 1 si score ≥ moyenne + k × écart-type : un k plus petit donne plus de districts P1"><input type="checkbox" id="opt-l-k"' + (o.k ? ' checked' : '') + '> k (seuil Priorité 1, entre 0 et 3)</label>' +
      (o.indicateurs ? '<label class="small"><input type="checkbox" id="opt-pc"' + (o.parComposante ? ' checked' : '') + '> garder au moins un indicateur par composante</label>' : '') + '</div>' +
      '<div class="bandeau alerte small"><span class="ico">⚖️</span><div><b>À lire avant d\'utiliser le résultat.</b> Si le seul but est de couvrir le plus de zéro dose, la réponse mathématique est de classer les districts par leur nombre d\'enfants zéro dose et rien d\'autre : les autres indicateurs (équité, surveillance, logistique, qualité des données) perdent leur poids. ' +
      'Les garde-fous ci-dessus (poids minimum et maximum, une composante au moins) empêchent cela. Le résultat est une <b>aide à la discussion</b> : les poids proposés ne reflètent pas un consensus de l\'atelier, et les modes de classement sont choisis pour l\'objectif, pas pour leur sens.</div></div>' +
      '<div class="actions" style="margin-top:10px"><button class="btn primaire" id="opt-go">Lancer la recherche</button><span class="small muted" id="opt-prog"></span></div>' +
      '<div id="opt-res">' + (o.res ? (function () { try { return rendreOptim(o.res, o); } catch (e) { if (window.console) console.error(e); o.res = null; return '<div class="bandeau danger small"><span class="ico">⚠️</span><div>Affichage du résultat impossible : ' + esc(e.message) + '</div></div>'; } })() : '') + '</div></details></div>';
    return h;
  }
  function pc(v) { return fmt(v, 1) + ' %'; }
  // k peut valoir 0 (P1 = score ≥ moyenne) : ne jamais le remplacer par la valeur par défaut parce qu'il est « faux »
  function kVal(v, d) { var x = Number(v); return v !== '' && v !== null && v !== undefined && isFinite(x) && x >= 0 ? x : d; }
  // ---- cible 0-11 mois (I62) : prise dans le Google Sheet si elle y est, sinon valeurs intégrées (data/cible.js, calculées depuis les sources)
  function cibleRef(d) {
    d = d || A.donnees; if (!d || !d.districts) return null;
    var ind = (d.indicateurs || []).filter(function (i) { return i.id === 'I62' || /^cible\b/i.test(i.libelle || ''); })[0];
    var par = {}, n = 0, src = 'sheet';
    if (ind) (d.valeurs || []).forEach(function (v) { if (v[1] === ind.id && typeof v[2] === 'number' && isFinite(v[2])) { par[v[0]] = v[2]; n++; } });
    if (!n) {
      var w = window.PEV_CIBLE; if (!w || !w.valeurs) return null;
      par = w.valeurs; src = 'integre'; ind = { id: w.id, libelle: w.libelle };
    }
    var tot = 0, manq = [];
    d.districts.forEach(function (x) { var v = par[x.district]; if (typeof v === 'number') tot += Math.max(0, v); else manq.push(x.district); });
    if (!(tot > 0)) return null;
    return { id: ind.id, libelle: ind.libelle, src: src, par: par, total: tot, manquants: manq,
      somme: function (noms) { var t = 0; (noms || []).forEach(function (nm) { var v = par[typeof nm === 'string' ? nm : nm.district]; if (typeof v === 'number' && v > 0) t += v; }); return t; } };
  }
  // ------------------------------------------------------------------ rapport rédigé de la simulation (ou du paramétrage officiel)
  // Tout est recalculé à partir des données affichées ; rien n'est estimé. Imprimable (PDF) et téléchargeable (.html, s'ouvre dans Word).
  function rapportHTML(sim) {
    var d = A.donnees, cfg = sim ? Object.assign({}, d.config, { k_ecart_type: sim.k }) : d.config;
    var c = calculTB(sim), inds = c.inds, res = c.res, st = res.stats;
    var scen = scenario(A.tb.scenario), K = scen.cles;
    var nD = d.districts.length, cib = cibleRef(d), ref = A.tb.refZD;
    var p = function (t) { return '<p>' + t + '</p>'; }, b = function (t) { return '<b>' + t + '</b>'; };
    var tab = function (tete, lignes, cls) { return '<table class="' + (cls || '') + '"><thead><tr>' + tete.map(function (x) { return '<th>' + x + '</th>'; }).join('') + '</tr></thead><tbody>' + lignes.map(function (l) { return '<tr>' + l.map(function (x) { return '<td>' + x + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>'; };
    // zéro dose de référence : valeurs négatives comptées 0 (comme la recherche automatique et l'objectif en routine)
    var zd = {}, zdNeg = [], zdTot = 0, zdManq = [];
    if (ref) d.valeurs.forEach(function (v) { if (v[1] === ref && typeof v[2] === 'number' && isFinite(v[2])) { zd[v[0]] = Math.max(0, v[2]); if (v[2] < 0) zdNeg.push([v[0], v[2]]); } });
    d.districts.forEach(function (x) { if (zd[x.district] === undefined) zdManq.push(x.district); else zdTot += zd[x.district]; });
    var indRef = ref ? (d.indicateurs.filter(function (i) { return i.id === ref; })[0] || { id: ref, libelle: ref }) : null;
    var sZd = function (noms) { var t = 0; noms.forEach(function (n) { t += zd[n] || 0; }); return t; };
    var p1De = function (cle) { return res.lignes.filter(function (l) { return l[cle] === 'Priorité 1'; }); };
    var P1 = p1De(K[1]).sort(function (x, y) { return x[K[2]] - y[K[2]]; }), nomsP1 = P1.map(function (l) { return l.district; });
    var zP1 = sZd(nomsP1), pZ = zdTot ? 100 * zP1 / zdTot : null, cP1 = cib ? cib.somme(nomsP1) : null;
    // minimum théorique pour la même couverture
    var tri = d.districts.map(function (x) { return { district: x.district, region: x.region, zd: zd[x.district] || 0 }; }).sort(function (x, y) { return y.zd - x.zd; });
    var nMin = 0, cum = 0; if (zdTot && pZ !== null) { for (var j = 0; j < tri.length; j++) { cum += tri[j].zd; nMin = j + 1; if (100 * cum / zdTot >= pZ - 1e-9) break; } }
    var rt = routineParams(), quand = new Date();
    var XL = rapportHTML.feuilles = []; // feuilles du classeur Excel (valeurs brutes)
    var liste = function (noms) { return noms.length ? esc(noms.join(', ')) : 'aucun'; };
    var h = '<h1>Rapport ' + (sim ? 'de la simulation' : 'du paramétrage officiel') + ' de priorisation des districts</h1>' +
      '<p class="meta">' + esc((d.config && d.config.titre) || 'Atelier PEV') + ' · généré le ' + esc(quand.toLocaleString('fr-FR')) + ' · application version ' + esc(VERSION_UI) +
      (sim ? ' · simulation (non enregistrée dans le Google Sheet)' : ' · paramétrage officiel du Google Sheet') + (sim && A.sim.parNom ? ' · « ' + esc(A.sim.parNom) + ' »' : '') + '</p>';

    // 1. Résumé
    h += '<h2>1. Résumé</h2>';
    h += p('Avec ' + b(inds.length + ' indicateur(s)') + ' et k = ' + fmt(st.k, 2) + ', le scénario ' + b(esc(scen.court)) + ' classe ' + b(P1.length + ' districts sur ' + nD) + ' en Priorité 1 (' + pc(100 * P1.length / nD) + ' des districts).' +
      (pZ !== null ? ' Ils regroupent ' + b(fmt(zP1, 0) + ' enfants zéro dose, soit ' + pc(pZ)) + ' des ' + fmt(zdTot, 0) + ' du pays (' + esc(ref) + ').' : ' Aucun indicateur de zéro dose de référence n\'est choisi : la couverture des zéro dose n\'est pas calculée.') +
      (cib ? ' Ils regroupent aussi ' + b(fmt(cP1, 0) + ' enfants cibles 0-11 mois, soit ' + pc(100 * cP1 / cib.total)) + ' de la cible nationale (' + esc(cib.id) + ').' : ''));
    if (P1.length) h += p(b('Districts Priorité 1') + ' (du mieux classé au moins bien classé) : ' + liste(nomsP1) + '.');
    (function () {
      var pl = polioRef(d); if (!pl) return;
      var o = effetPolio(res, pl, ref ? { id: ref, par: zd, total: zdTot, somme: sZd } : null, cib).filter(function (x) { return x.s.id === scen.id; })[0];
      if (o) h += p('Avec le ' + b('ciblage polio 2027 de l\'OMS') + ' (' + pl.noms.length + ' districts, union avec les Priorité 1' + (o.plus.length || o.moins.length ? ', choix manuels compris : +' + o.plus.length + ' / −' + o.moins.length : '') + '), ce scénario passerait de ' + o.p1.length + ' à ' + b(o.uni.length + ' districts') + ' (' + (o.uni.length >= o.p1.length ? '+' : '') + (o.uni.length - o.p1.length) + ')' +
        (o.zt ? ', couvrant ' + b(pc(100 * o.z1 / o.zt)) + ' des zéro dose au lieu de ' + pc(100 * o.z0 / o.zt) + ' (' + (o.z1 >= o.z0 ? '+' : '') + fmt(o.z1 - o.z0, 0) + ' enfants)' : '') +
        (cib ? ' et ' + pc(100 * o.c1 / o.ct) + ' de la cible 0-11 mois au lieu de ' + pc(100 * o.c0 / o.ct) : '') + ' (détail par scénario en section 4).');
    })();
    if (pZ !== null && P1.length) {
      var minNoms = tri.slice(0, nMin).map(function (x) { return x.district; }), horsMin = nomsP1.filter(function (n) { return minNoms.indexOf(n) < 0; }), manqueMin = minNoms.filter(function (n) { return nomsP1.indexOf(n) < 0; });
      h += p('Pour comparaison, les ' + b(nMin + ' districts') + ' qui ont le plus d\'enfants zéro dose suffiraient à couvrir la même part (' + pc(pZ) + ') : ' + liste(minNoms) + '. L\'écart (' + (P1.length - nMin) + ' district(s)) mesure le prix des autres critères (équité, surveillance, logistique, qualité des données) dans le classement.' +
        (horsMin.length ? ' Districts P1 absents de cette liste : ' + liste(horsMin) + '.' : '') + (manqueMin.length ? ' Districts de cette liste qui ne sont pas P1 : ' + liste(manqueMin) + '.' : ''));
    }
    if (pZ !== null) { var f = rt.pct / 100, baseR = rt.base === 'cible' && cib ? 'cible' : 'zd';
      var b1 = baseR === 'cible' ? cP1 : zP1, bt = baseR === 'cible' ? cib.total : zdTot, bn = bt - b1;
      h += p('Avec un ' + b('objectif en routine de ' + fmt(rt.pct, 1) + ' %') + ' appliqué aux ' + (baseR === 'cible' ? 'enfants cibles 0-11 mois' : 'enfants zéro dose') + ', ' + b(fmt(b1 * f, 0)) + ' enfants seraient vaccinés en routine dans les districts Priorité 1 et ' + b(fmt(bn * f, 0)) + ' resteraient à rattraper dans les ' + (nD - P1.length) + ' autres districts.'); }
    h += p('Ce rapport est généré par l\'application à partir des données affichées au moment de sa création. Il ne remplace pas la décision de l\'atelier : les poids, la règle de classement et l\'objectif restent des propositions à valider.');

    // 2. Données et indicateurs
    h += '<h2>2. Données et indicateurs utilisés</h2>';
    h += p('Les données couvrent ' + nD + ' districts et ' + d.indicateurs.length + ' indicateurs au total. Le classement ci-dessous en utilise ' + inds.length + '. Chaque indicateur est converti en score de 0 à 100 (100 = le plus prioritaire) selon son mode de classement ; le sens « − » inverse le score (plus la valeur est basse, plus le district est prioritaire).');
    h += tab(['Indicateur', 'Composante', 'Type', 'Sens', 'Mode de classement', 'Poids effectif', 'Poids équité'], inds.map(function (i) {
      return ['<b>' + esc(i.id) + '</b> ' + esc(i.libelle), esc(comp(i.composante).nom), esc(i.type || ''), i.sens === '-' ? '−' : '+', esc(nomMethode(i)), fmt(i.poids_effectif, 1), fmt(i.poids_equite, 1)];
    }));
    if (indRef) h += p('Mesure des zéro dose : ' + b(esc(indRef.id)) + ' « ' + esc(indRef.libelle) + ' ». ' + esc(indRef.source || ''));
    if (cib) h += p('Cible 0-11 mois : ' + b(esc(cib.id)) + ' « ' + esc(cib.libelle || '') + ' », total ' + fmt(cib.total, 0) + ' enfants' + (cib.src === 'integre' ? ' (valeurs intégrées à l\'application, calculées depuis les sources du classeur, car l\'indicateur n\'est pas encore dans le Google Sheet)' : '') + '.');

    // 3. Méthode
    h += '<h2>3. Méthode de calcul</h2>';
    h += p('Le score composite d\'un district est la moyenne pondérée des scores de ses indicateurs : Σ (poids × score) ÷ Σ poids, toujours sur 100. Deux scores sont calculés : ' + b('orienté effectif') + ' (indicateurs de volume et de qualité des données) et ' + b('orienté équité') + ' (indicateurs de taux et de qualité des données).');
    var modes = {}; inds.forEach(function (i) { modes[i.methode] = true; });
    var DESC = { percentile: ['Rang percentile', '100 × nb de districts ayant une valeur strictement inférieure ÷ (n − 1)', 'rend comparables des unités différentes, insensible aux valeurs extrêmes ; ignore la taille des écarts'],
      minmax: ['Min-max', '100 × (x − min) ÷ (max − min)', 'garde les écarts proportionnels ; une valeur extrême écrase les autres'],
      zscore: ['Score z', '100 × Φ((x − moyenne) ÷ écart-type)', 'tient compte de la dispersion ; suppose une distribution à peu près symétrique'],
      quantiles: ['Quantiles', 'classe selon le rang percentile, ramenée entre 0 et 100', 'lecture par paliers ; perd l\'ordre à l\'intérieur d\'une classe'],
      valeur: ['Valeur absolue', '100 × x ÷ max (min-max si des valeurs sont négatives)', 'le score suit directement la charge ; sensible aux extrêmes'],
      seuils: ['Seuils', 'part des seuils fixés qui sont dépassés', 'seuils décidés par l\'atelier ; exige des seuils pour chaque indicateur'] };
    var NAT = { percentile: 'normalisation continue', minmax: 'normalisation continue', zscore: 'normalisation continue', valeur: 'normalisation continue', quantiles: 'discrétisation', seuils: 'discrétisation' };
    var parMode = {}; inds.forEach(function (i) { (parMode[i.methode] = parMode[i.methode] || []).push(i); });
    h += tab(['Mode utilisé', 'Nature', 'Calcul du score', 'Intérêt et limite', 'Indicateurs concernés'], Object.keys(modes).map(function (m) { var x = DESC[m] || [m, '', '']; return [b(x[0]), NAT[m] || '', esc(x[1]), esc(x[2]), esc(parMode[m].map(function (i) { return i.id; }).join(', '))]; }));
    // ---- pourquoi ces modes : justification méthodologique, appuyée sur la distribution des données (aucun motif prêté à l'atelier)
    h += '<h3>Pourquoi ces modes de classement</h3>';
    var oaR = sim && A.sim.optAffiche, origine;
    try { origine = oaR && oaR.sig === JSON.stringify(contenuSim()) ? 'opt' : (sim && A.sim.methode !== 'indicateur' ? 'unique' : 'indicateur'); } catch (e) { origine = 'indicateur'; }
    h += p(origine === 'opt' ? 'Origine des modes : ils ont été <b>choisis par la recherche automatique</b> pour atteindre l\'objectif de couverture des zéro dose. Ils sont donc retenus pour leur effet sur le résultat, pas pour leur sens ; la justification ci-dessous dit ce que chaque mode implique, à vérifier par l\'atelier.' :
      origine === 'unique' ? 'Origine des modes : un <b>même mode</b> est appliqué à tous les indicateurs (réglage global du simulateur). C\'est simple à expliquer, mais il ne tient pas compte de la forme propre de chaque indicateur.' :
      'Origine des modes : ce sont les modes enregistrés pour chaque indicateur' + (sim ? ' (ou chargés avec le paramétrage)' : ' dans le paramétrage officiel') + '. Le rapport ne connaît pas les raisons données en séance ; il expose les arguments méthodologiques et ce que montrent les données.');
    // statistiques de distribution par indicateur
    var stat = function (i) {
      var v = []; d.valeurs.forEach(function (x) { if (x[1] === i.id && typeof x[2] === 'number' && isFinite(x[2])) v.push(x[2]); });
      v.sort(function (x, y) { return x - y; }); var n = v.length; if (!n) return null;
      var q = function (t) { var k = (n - 1) * t, lo = Math.floor(k), hi = Math.ceil(k); return v[lo] + (v[hi] - v[lo]) * (k - lo); };
      var m = v.reduce(function (x, y) { return x + y; }, 0) / n, sd = Math.sqrt(v.reduce(function (x, y) { return x + (y - m) * (y - m); }, 0) / Math.max(1, n - 1));
      var sk = sd > 0 ? v.reduce(function (x, y) { return x + Math.pow((y - m) / sd, 3); }, 0) / n : 0;
      var vus = {}; v.forEach(function (x) { vus[x] = 1; });
      return { n: n, min: v[0], med: q(0.5), p90: q(0.9), max: v[n - 1], neg: v.filter(function (x) { return x < 0; }).length, asym: sk, distinctes: Object.keys(vus).length };
    };
    var nf = function (x) { return fmt(x, Math.abs(x) >= 100 ? 0 : Math.abs(x) >= 1 ? 1 : 3); };
    var items = [];
    Object.keys(parMode).forEach(function (m) {
      var l = parMode[m], st = l.map(function (i) { return { i: i, s: stat(i) }; }).filter(function (x) { return x.s; });
      var extremes = st.filter(function (x) { return x.s.p90 > 0 && x.s.max > 2 * x.s.p90; }), negs = st.filter(function (x) { return x.s.neg > 0; }), asym = st.filter(function (x) { return Math.abs(x.s.asym) > 1; });
      var ids = function (a) { return a.map(function (x) { return x.i.id; }).join(', '); };
      var ex = function (x) { return x.i.id + ' : maximum ' + nf(x.s.max) + ' pour une médiane de ' + nf(x.s.med) + ' et un 90e centile de ' + nf(x.s.p90); };
      var t = '<b>' + esc((DESC[m] || [m])[0]) + '</b> (' + esc(ids(st)) + '). ';
      if (m === 'percentile') t += 'Ce mode met sur la même échelle des enfants, des taux, des kilomètres ou des nombres de cas, et il n\'est pas déformé par les valeurs extrêmes : seul l\'ordre des districts compte. ' +
        (extremes.length ? 'C\'est utile ici, car ' + (extremes.length > 1 ? extremes.length + ' de ces indicateurs ont' : (st.length > 1 ? 'l\'un de ces indicateurs a' : 'cet indicateur a')) + ' des valeurs extrêmes (par exemple ' + esc(ex(extremes[0])) + ') qui écraseraient les autres districts avec un min-max. ' : '') +
        'Contrepartie : un grand écart et un petit écart entre deux districts voisins comptent pareil.';
      else if (m === 'minmax' || m === 'valeur') t += 'Ce mode garde la taille des écarts : un district deux fois plus chargé reçoit un score nettement plus élevé. C\'est pertinent quand l\'ampleur compte, comme un nombre d\'enfants à rattraper. ' +
        (extremes.length ? '<b>Attention</b> : ' + esc(extremes.map(ex).join(' ; ')) + (extremes.length > 1 ? '. Avec ce mode, ces valeurs extrêmes tirent l\'échelle' : '. Avec ce mode, cette valeur extrême tire l\'échelle') + ' et la plupart des autres districts se retrouvent avec des scores bas et proches. ' : 'Les données de ces indicateurs n\'ont pas de valeur très isolée (maximum inférieur à deux fois le 90e centile), ce qui limite l\'écrasement de l\'échelle. ') +
        (negs.length ? 'Des valeurs négatives (' + esc(negs.map(function (x) { return x.i.id + ' : ' + x.s.neg; }).join(', ')) + ' district(s)) étirent aussi l\'échelle' + (m === 'valeur' ? ' : le mode « valeur absolue » bascule alors en min-max' : '') + '.' : '');
      else if (m === 'zscore') t += 'Ce mode tient compte de la dispersion autour de la moyenne et convertit l\'écart en probabilité (loi normale), ce qui atténue les extrêmes sans les ignorer. Il suppose une distribution à peu près symétrique' +
        (asym.length ? ' ; or ' + esc(asym.map(function (x) { return x.i.id + ' (asymétrie ' + fmt(x.s.asym, 1) + ')'; }).join(', ')) + ' sont nettement asymétriques : les scores y sont moins fiables dans la queue de distribution.' : ' ; c\'est à peu près le cas pour ces indicateurs (asymétrie modérée).');
      else if (m === 'quantiles') t += 'C\'est une discrétisation : les districts sont répartis en classes de même effectif selon leur rang, chaque classe recevant le même score. Elle rend le classement moins sensible aux petites différences et aux imprécisions des données, et se lit facilement par paliers. ' +
        'Contrepartie : deux districts presque identiques de part et d\'autre d\'une limite de classe peuvent avoir des scores très différents, et l\'ordre à l\'intérieur d\'une classe est perdu' +
        (st.some(function (x) { return x.s.distinctes < 10; }) ? ' ; certains de ces indicateurs ont peu de valeurs différentes (' + esc(st.filter(function (x) { return x.s.distinctes < 10; }).map(function (x) { return x.i.id + ' : ' + x.s.distinctes; }).join(', ')) + '), ce qui rend les classes inégales.' : '.');
      else if (m === 'seuils') t += 'C\'est une discrétisation selon des seuils fixés à l\'avance : le score dit quelle part des seuils le district dépasse. Elle traduit directement une norme programmatique (par exemple une couverture cible), mais tout dépend du choix des seuils, qui doit être justifié et validé.';
      items.push(t);
    });
    h += '<ul>' + items.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul>';
    h += p('En résumé, un mode continu fondé sur le rang (percentile) est le choix le plus prudent quand les indicateurs mélangent des unités et contiennent des valeurs extrêmes ou douteuses ; un mode qui garde les écarts (min-max, valeur absolue) se justifie pour les indicateurs de volume quand l\'atelier veut que l\'ampleur pèse ; une discrétisation (quantiles, seuils) se justifie quand on veut des paliers lisibles ou une norme explicite. Le choix est à valider par l\'atelier, indicateur par indicateur.');
    h += p('Une donnée manquante ' + (cfg.manquants === 'renormaliser' ? 'est ignorée pour ce district et les poids restants sont ramenés à 100' : 'reçoit le score neutre ' + fmt(Number(cfg.valeur_neutre) || 50, 0) + ' : elle ne pousse le district ni vers le haut ni vers le bas') + '. Aucune valeur n\'est inventée ni imputée.');
    h += p('Un district est ' + b('Priorité 1') + ' si son score est au moins égal à moyenne + k × écart-type, ' + b('Priorité 2') + ' s\'il est au moins égal à la moyenne, ' + b('Priorité 3') + ' sinon. Avec k = ' + fmt(st.k, 2) + ', le seuil de Priorité 1 vaut ' +
      fmt(st.effectif.seuil_p1, 1) + ' points en effectif (moyenne ' + fmt(st.effectif.moyenne, 1) + ', écart-type ' + fmt(st.effectif.ecart_type, 1) + ') et ' + fmt(st.equite.seuil_p1, 1) + ' points en équité (moyenne ' + fmt(st.equite.moyenne, 1) + ', écart-type ' + fmt(st.equite.ecart_type, 1) + '). Un k plus petit retient plus de districts.');
    h += p(b('Union') + ' : Priorité 1 si le district l\'est en effectif OU en équité (approche multidimensionnelle recommandée par Gavi). ' + b('Noyau robuste') + ' : Priorité 1 s\'il l\'est dans les deux.');

    // 4. Scénarios
    h += '<h2>4. Résultats par scénario</h2>';
    h += tab(['Scénario', 'Priorité 1', 'Priorité 2', 'Priorité 3', 'Zéro dose dans les P1', 'Cible 0-11 mois dans les P1'], SCENARIOS.map(function (s) {
      var l1 = p1De(s.cles[1]).map(function (l) { return l.district; }), n2 = res.lignes.filter(function (l) { return l[s.cles[1]] === 'Priorité 2'; }).length, n3 = res.lignes.filter(function (l) { return l[s.cles[1]] === 'Priorité 3'; }).length, z = sZd(l1);
      return [(s.id === scen.id ? '<b>' + esc(s.nom) + '</b> (retenu)' : esc(s.nom)), l1.length, n2, n3, zdTot ? fmt(z, 0) + ' (' + pc(100 * z / zdTot) + ')' : '–', cib ? cibleTxt(cib, l1) : '–'];
    }));
    var xlScen = [['Scénario', 'Priorité 1', 'Priorité 2', 'Priorité 3', 'Zéro dose dans les P1', '% des zéro dose', 'Cible 0-11 mois dans les P1', '% de la cible', 'Districts Priorité 1']];
    h += '<ul>' + SCENARIOS.map(function (s) {
      var l1 = p1De(s.cles[1]).sort(function (x, y) { return x[s.cles[2]] - y[s.cles[2]]; }).map(function (l) { return l.district; }), z = sZd(l1), cc = cib ? cib.somme(l1) : null;
      xlScen.push([s.nom, l1.length, res.lignes.filter(function (l) { return l[s.cles[1]] === 'Priorité 2'; }).length, res.lignes.filter(function (l) { return l[s.cles[1]] === 'Priorité 3'; }).length, z, zdTot ? 100 * z / zdTot : '', cc === null ? '' : cc, cc === null ? '' : 100 * cc / cib.total, l1.join(', ')]);
      return '<li><b>' + esc(s.nom) + ' (' + l1.length + ')</b> : ' + liste(l1) + '.</li>';
    }).join('') + '</ul>';
    XL.push({ nom: 'Scénarios', lignes: xlScen });
    if (geoRapport()) {
      var parL = {}; res.lignes.forEach(function (l) { parL[l.district] = l; });
      var CLC = { 'Priorité 1': '#c0392b', 'Priorité 2': '#f0a43a', 'Priorité 3': '#f6e7c8' };
      h += '<h3>Cartes des quatre scénarios</h3>' + grilleCartes(SCENARIOS.map(function (s) {
        var n1 = res.lignes.filter(function (l) { return l[s.cles[1]] === 'Priorité 1'; }).length;
        return carteRapport(esc(s.nom) + ' : ' + n1 + ' P1', function (nm) { var l = parL[nm]; return (l && CLC[l[s.cles[1]]]) || '#c9ced6'; }, [['#c0392b', 'Priorité 1'], ['#f0a43a', 'Priorité 2'], ['#f6e7c8', 'Priorité 3'], ['#c9ced6', 'sans score']]);
      })) + noteCartes(d);
    }
    // effet du ciblage polio 2027 (OMS) sur chaque scénario : union des P1 et du périmètre polio
    var pol = polioRef(d);
    if (pol) {
      var EP = effetPolio(res, pol, ref ? { id: ref, par: zd, total: zdTot, somme: sZd } : null, cib);
      var hautR = d.districts.filter(function (x) { return pol.haut[x.district]; }).map(function (x) { return x.district; });
      h += '<h3>Effet du ciblage polio 2027 (OMS) sur ces scénarios</h3>';
      h += p('L\'analyse de risque polio de l\'OMS (« Plan Riposte Polio 2027 Madagascar – Draft 1 », page 16) retient ' + b(pol.nbRegions + ' régions, soit ' + pol.noms.length + ' districts') + ' (le document donne les régions ; la liste des districts en est déduite). ' +
        (hautR.length ? 'Le plan cite ' + hautR.length + ' districts à haut risque (liste non exhaustive) : ' + liste(hautR) + '. ' : '') +
        'Le tableau ajoute ces districts aux Priorité 1 de chaque scénario (union : Priorité 1 ' + b('ou') + ' périmètre polio). Le gain en vaccination retenu est le nombre d\'enfants vaccinés en routine en plus si l\'objectif de ' + fmt(rt.pct, 1) + ' % est atteint dans les districts ajoutés (base : ' + EP[0].baseVacc + ').' +
        (pol.src === 'integre' ? ' Les valeurs viennent de l\'application (I63 pas encore importé dans le Google Sheet).' : ''));
      var mP = EP[0].plus.concat(EP.reduce(function (a, o) { return a.concat(o.plus); }, [])).filter(function (n, j, t) { return t.indexOf(n) === j; }), mM = EP.reduce(function (a, o) { return a.concat(o.moins); }, []).filter(function (n, j, t) { return t.indexOf(n) === j; });
      if (mP.length || mM.length) h += p(b('Choix manuels de l\'atelier') + ' (ni calculés par le classement, ni issus de l\'analyse de l\'OMS), appliqués aux quatre scénarios : ' +
        (mP.length ? 'districts ajoutés à la main (' + mP.length + ') : ' + liste(mP) + '. ' : '') + (mM.length ? 'Districts retirés à la main (' + mM.length + ') : ' + liste(mM) + '.' : ''));
      h += tab(['Scénario', 'Priorité 1', 'Avec le ciblage polio', 'Districts ajoutés', 'Polio déjà P1', 'Zéro dose couverts : avant → après', 'Cible 0-11 mois : avant → après', 'Vaccinés en routine en plus'], EP.map(function (o) {
        return [(o.s.id === scen.id ? '<b>' + esc(o.s.nom) + '</b> (retenu)' : esc(o.s.nom)), o.p1.length, '<b>' + o.uni.length + '</b>', '+' + o.ajout.length, o.deja.length,
          o.zt ? pc(100 * o.z0 / o.zt) + ' → <b>' + pc(100 * o.z1 / o.zt) + '</b> (' + (o.z1 >= o.z0 ? '+' : '') + fmt(o.z1 - o.z0, 0) + ' enfants)' : '–',
          cib ? pc(100 * o.c0 / o.ct) + ' → <b>' + pc(100 * o.c1 / o.ct) + '</b> (' + (o.c1 >= o.c0 ? '+' : '') + fmt(o.c1 - o.c0, 0) + ')' : '–', o.vacc === null ? '–' : '+' + fmt(o.vacc, 0)];
      }), 'serre');
      h += '<ul>' + EP.map(function (o) { return '<li><b>' + esc(o.s.nom) + '</b> : ' + o.deja.length + ' district(s) polio déjà Priorité 1' + (o.deja.length ? ' (' + liste(o.deja) + ')' : '') + ' ; ' + o.ajout.length + ' ajouté(s) : ' + liste(o.ajout) + '.' +
        (o.plus.length ? ' Dont ajoutés à la main : ' + liste(o.plus) + '.' : '') + (o.moins.length ? ' Retirés à la main : ' + liste(o.moins) + '.' : '') + '</li>'; }).join('') + '</ul>';
      if (geoRapport()) {
        var manR = choixManuels(), aMain = EP.some(function (o) { return o.plus.length || o.moins.length; });
        var CP = { deux: '#6a1b9a', p1: '#c0392b', polio: '#2b7bb9', main: '#2e7d32', retire: '#a8a8a8', autre: '#e3e6ea' };
        var legP = [[CP.deux, 'P1 et polio'], [CP.p1, 'P1 seul'], [CP.polio, 'ajouté par polio']].concat(aMain ? [[CP.main, 'ajouté à la main'], [CP.retire, 'retiré à la main']] : []).concat([[CP.autre, 'non retenu']]);
        h += '<h3>Cartes : scénarios unis au ciblage polio 2027</h3>' + grilleCartes(EP.map(function (o) {
          var e1 = {}; o.p1.forEach(function (n) { e1[n] = true; });
          var st = function (n) { var de = e1[n] || pol.dans[n]; return de && manR.moins[n] ? 'retire' : e1[n] && pol.dans[n] ? 'deux' : e1[n] ? 'p1' : pol.dans[n] ? 'polio' : manR.plus[n] ? 'main' : 'autre'; };
          return carteRapport(esc(o.s.nom) + ' ∪ polio : ' + o.uni.length + ' districts', function (nm) { return CP[st(nm)]; }, legP, function (nm) { return !!pol.haut[nm]; });
        })) + '<p class="rp-note">Contour noir : district à haut risque cité par le plan polio (liste non exhaustive).</p>' + noteCartes(d);
      }
      XL.push({ nom: 'Effet polio 2027', lignes: [['Scénario', 'Priorité 1', 'Avec le ciblage polio', 'Districts ajoutés', 'Polio déjà P1', 'Ajoutés à la main', 'Retirés à la main', 'Zéro dose avant', 'Zéro dose après', '% zéro dose avant', '% zéro dose après', 'Cible avant', 'Cible après', '% cible avant', '% cible après', 'Vaccinés en routine en plus', 'Districts ajoutés', 'Districts polio déjà P1', 'Ajoutés à la main (liste)', 'Retirés à la main (liste)']]
        .concat(EP.map(function (o) { return [o.s.nom, o.p1.length, o.uni.length, o.ajout.length, o.deja.length, o.plus.length, o.moins.length, o.zt ? o.z0 : '', o.zt ? o.z1 : '', o.zt ? 100 * o.z0 / o.zt : '', o.zt ? 100 * o.z1 / o.zt : '', cib ? o.c0 : '', cib ? o.c1 : '', cib ? 100 * o.c0 / o.ct : '', cib ? 100 * o.c1 / o.ct : '', o.vacc === null ? '' : o.vacc, o.ajout.join(', '), o.deja.join(', '), o.plus.join(', '), o.moins.join(', ')]; })) });
    }
    h += '<h3>Les ' + P1.length + ' districts Priorité 1 (' + esc(scen.court) + '), du mieux classé au moins bien classé</h3>';
    h += tab(['Rang', 'District', 'Région', esc(scen.score)].concat(combinee(scen.id) ? ['Motif'] : []).concat(['Zéro dose', 'Cible 0-11 mois', 'Données manquantes']), P1.map(function (l) {
      return [l[K[2]], esc(l.district), esc(l.region), fmt(l[K[0]], combinee(scen.id) ? 2 : 1)].concat(combinee(scen.id) ? [esc(l.motif || '')] : [])
        .concat([fmt(zd[l.district], 0), cib ? fmt(cib.somme([l.district]), 0) : '–', l.manquants.length ? esc(l.manquants.join(', ')) : '']);
    }), 'serre');
    if (scen.id === 'union' && P1.length) {
      var grp = { 'Effectif et équité': [], 'Effectif seul': [], 'Équité seul': [] }; P1.forEach(function (l) { if (grp[l.motif]) grp[l.motif].push(l.district); });
      h += '<ul>' + Object.keys(grp).filter(function (g) { return grp[g].length; }).map(function (g) { return '<li><b>' + g + ' (' + grp[g].length + ')</b> : ' + esc(grp[g].join(', ')) + '.</li>'; }).join('') + '</ul>';
    }

    // 5. Contribution des indicateurs
    h += '<h2>5. Ce qui fait monter les districts Priorité 1</h2>';
    h += p('Contribution = poids × score de l\'indicateur ÷ total des poids, en points du score (moyenne des districts Priorité 1). La somme des contributions d\'un système donne le score moyen de ces districts.');
    var grpC = P1.length ? P1 : res.lignes.filter(function (l) { return l[K[0]] !== null; });
    systemesDe(scen.id).forEach(function (sy) {
      var mg = contributionsMoyennes(grpC, inds, sy, cfg);
      if (!mg.length) return;
      h += '<h3>' + SYS[sy].nom + '</h3>' + tab(['#', 'Indicateur', 'Poids', 'Contribution (points)', 'Part'], mg.map(function (x, j) { return [j + 1, '<b>' + esc(x.i.id) + '</b> ' + esc(x.i.libelle), fmt(Number(x.i[SYS[sy].cle]) || 0, 1), fmt(x.pts, 1), pc(x.part)]; }));
      XL.push({ nom: 'Contributions ' + (sy === 'e' ? 'effectif' : 'équité'), lignes: [['#', 'Indicateur', 'Libellé', 'Poids', 'Contribution (points)', 'Part (%)']].concat(mg.map(function (x, j) { return [j + 1, x.i.id, x.i.libelle, Number(x.i[SYS[sy].cle]) || 0, x.pts, x.part]; })) });
    });

    // 6. Objectif en routine
    h += '<h2>6. Objectif en routine</h2>';
    if (pZ === null && !cib) h += p('Aucune donnée de zéro dose ni de cible : non calculé.');
    else {
      var useC = rt.base === 'cible' && cib, B1 = useC ? cP1 : zP1, BT = useC ? cib.total : zdTot, BN = BT - B1, F = rt.pct / 100;
      h += p('Objectif fixé : ' + b(fmt(rt.pct, 1) + ' %') + ' des ' + (useC ? 'enfants cibles 0-11 mois (' + esc(cib.id) + ')' : 'enfants zéro dose (' + esc(ref) + ')') + '. Vaccinés en P1 = objectif × base des districts P1 ; à rattraper hors P1 = objectif × base des districts non P1.');
      h += tab(['', 'Enfants', '% du total national'], [
        ['Vaccinés en routine dans les ' + P1.length + ' districts Priorité 1', fmt(B1 * F, 0), pc(100 * B1 * F / BT)],
        ['Restent à rattraper dans les ' + (nD - P1.length) + ' districts non Priorité 1', fmt(BN * F, 0), pc(100 * BN * F / BT)],
        ['<b>Total visé par l\'objectif</b>', '<b>' + fmt(BT * F, 0) + '</b>', pc(100 * F)],
        ['Au-delà de l\'objectif (non comptés)', fmt(BT * (1 - F), 0), pc(100 * (1 - F))]]);
      var estP = {}; nomsP1.forEach(function (n) { estP[n] = true; });
      var val = function (n) { var v = useC ? cib.par[n] : zd[n]; return typeof v === 'number' && v > 0 ? v : 0; };
      var parD = d.districts.slice().sort(function (x, y) { return (estP[y.district] ? 1 : 0) - (estP[x.district] ? 1 : 0) || val(y.district) - val(x.district); });
      h += '<h3>Détail par district (Priorité 1 d\'abord, puis par ' + (useC ? 'cible' : 'nombre de zéro dose') + ' décroissant)</h3>' +
        tab(['District', 'Région', 'Priorité 1 ?', useC ? 'Cible 0-11 mois' : 'Zéro dose', 'Vaccinés en routine (P1)', 'À rattraper (non P1)'], parD.map(function (x) {
          var v = val(x.district), e = !!estP[x.district]; return [esc(x.district), esc(x.region), e ? 'oui' : 'non', fmt(v, 0), e ? fmt(v * F, 0) : '', e ? '' : fmt(v * F, 0)];
        }), 'serre');
    }

    // 7. Recherche automatique
    var o = sim && A.sim.opt, r = o && o.res;
    if (r) {
      h += '<h2>7. Recherche automatique du meilleur paramétrage</h2>';
      h += p('L\'application a essayé ' + fmt(r.nb_evaluations, 0) + ' paramétrages (graine fixe, résultat reproductible) en faisant varier ' + [o.modes ? 'les modes de classement' : '', o.poids ? 'les poids' : '', o.indicateurs ? 'le choix des indicateurs' : '', o.k ? 'k (0 à 3)' : ''].filter(Boolean).join(', ') +
        ', avec des poids entre ' + fmt(o.wMin, 0) + ' % et ' + fmt(o.wMax, 0) + ' % par indicateur utilisé. Classement optimisé : ' + esc({ union: 'union', effectif: 'orienté effectif', equite: 'orienté équité' }[o.systeme]) + '.');
      if (r.cible) h += p('Objectif : couvrir ' + b(pc(r.cible.pct)) + ' des zéro dose, soit ' + fmt(r.cible.nombre, 0) + ' enfants. Minimum théorique : ' + b(r.cible.n_min + ' districts') + '. Meilleur paramétrage trouvé : ' + b(r.meilleur.n + ' districts') + ' pour ' + pc(r.meilleur.pct) + ' des zéro dose (k = ' + fmt(r.meilleur.k, 2) + ')' + (r.meilleur.objectif_atteint ? '' : ', sans atteindre l\'objectif') + '.');
      var cc = function (l) { return cib && l ? cibleTxt(cib, l) : '–'; };
      h += tab(['', 'Districts P1', 'Zéro dose couverts', 'Cible 0-11 mois couverte', 'Plafond (même nombre de districts)'], [
        ['Paramétrage de départ', r.actuel.n, fmt(r.actuel.zd, 0) + ' (' + pc(r.actuel.pct) + ')', cc(r.actuel.p1), pc(r.actuel.plafond)],
        ['<b>Paramétrage proposé</b>', '<b>' + r.meilleur.n + '</b>', '<b>' + fmt(r.meilleur.zd, 0) + ' (' + pc(r.meilleur.pct) + ')</b>', cc(r.meilleur.p1), pc(r.meilleur.plafond)]]);
      var nomsProp = r.meilleur.p1.map(function (x) { return x.district; });
      h += p(b('Districts P1 du paramétrage proposé (' + nomsProp.length + ')') + ' : ' + liste(nomsProp) + '.');
      if (r.cible) h += p(b('Les ' + r.cible.n_min + ' districts du minimum théorique') + ' : ' + liste(r.cible.districts_min.map(function (x) { return x.district; })) + '.');
      var prec = [];
      h += '<h3>Compromis : nombre de districts et couverture</h3><p>Pour chaque ligne, les districts ajoutés (+) ou retirés (−) par rapport à la ligne précédente ; la liste complète de chaque ligne est dans le fichier Excel.</p>' +
        tab(['Districts P1', 'Zéro dose couverts', 'Cible 0-11 mois', 'Plafond', 'k', 'Changements de districts'], r.front.map(function (x, j) {
          var l = x.p1 || [], plus = l.filter(function (n) { return prec.indexOf(n) < 0; }), moins = prec.filter(function (n) { return l.indexOf(n) < 0; }); prec = l;
          return [x.n, fmt(x.zd, 0) + ' (' + pc(x.pct) + ')', cc(x.p1), pc(x.plafond), fmt(x.k, 2), j === 0 ? esc(l.join(', ')) : (plus.length ? '+ ' + esc(plus.join(', ')) : '') + (moins.length ? (plus.length ? ' ; ' : '') + '− ' + esc(moins.join(', ')) : '')];
        }), 'serre');
      XL.push({ nom: 'Recherche compromis', lignes: [['Districts P1', 'Zéro dose couverts', '% des zéro dose', 'Cible 0-11 mois couverte', '% de la cible', 'Plafond (%)', 'k', 'Districts P1', 'Indicateurs : mode, poids effectif / équité']].concat(r.front.map(function (x) {
        var ct = cib && x.p1 ? cib.somme(x.p1) : ''; return [x.n, x.zd, x.pct, ct, ct === '' ? '' : 100 * ct / cib.total, x.plafond, x.k, (x.p1 || []).join(', '), x.indicateurs.map(function (i) { return i.id + ' ' + (Optim.NOMS_MODES[i.methode] || i.methode) + ' ' + fmt(i.poids_effectif, 1) + '/' + fmt(i.poids_equite, 1); }).join(' | ')];
      })) });
      h += p(b('À lire avant d\'utiliser ce résultat.') + ' Si le seul but était de couvrir le plus de zéro dose, la réponse mathématique serait de classer les districts sur le seul nombre de zéro dose ; les garde-fous l\'empêchent. Les poids proposés sont choisis par le calcul, pas par l\'atelier, et la recherche ne prouve pas qu\'il n\'existe pas mieux.');
    }

    // 8. Données manquantes et limites
    var nSec = r ? 8 : 7;
    h += '<h2>' + nSec + '. Données manquantes, valeurs douteuses et limites</h2>';
    var avecManq = res.lignes.filter(function (l) { return l.manquants.length; });
    h += p(avecManq.length ? avecManq.length + ' district(s) ont au moins une valeur manquante pour les indicateurs utilisés :' : 'Aucune valeur manquante pour les indicateurs utilisés.');
    if (avecManq.length) h += '<ul>' + avecManq.map(function (l) { return '<li>' + esc(l.district) + ' : ' + esc(l.manquants.join(', ')) + '</li>'; }).join('') + '</ul>';
    if (zdNeg.length) h += p(b(zdNeg.length + ' district(s) ont un nombre de zéro dose négatif') + ' (plus de vaccinés Penta1 que de cible, ce qui signale un dénominateur sous-estimé), comptés 0 dans ce rapport : ' + esc(zdNeg.sort(function (x, y) { return x[1] - y[1]; }).map(function (x) { return x[0] + ' (' + fmt(x[1], 0) + ')'; }).join(', ')) + '. Leur vrai nombre de zéro dose est inconnu.');
    if (zdManq.length && ref) h += p('Sans valeur de zéro dose (comptés 0) : ' + esc(zdManq.join(', ')) + '.');
    if (tri.length && zdTot) h += p('Les zéro dose sont concentrés : ' + esc(tri[0].district) + ' en regroupe à lui seul ' + pc(100 * tri[0].zd / zdTot) + ', ce qui fait dépendre tout objectif de couverture de ce district et de la qualité de sa cible.');
    h += '<ul><li>Les zéro dose et la cible n\'ont pas forcément la même base de temps (voir la définition de chaque indicateur en section 2).</li>' +
      '<li>L\'ECV n\'est représentative qu\'au niveau régional ; par district, l\'écart ECV − DHIS2 est un signal, pas une mesure précise.</li>' +
      '<li>Le nombre de districts Priorité 1 n\'est pas confronté ici au financement ni à la capacité de mise en œuvre, comme Gavi le demande.</li>' +
      '<li>Les chiffres dépendent des données présentes dans l\'application au moment du rapport ; ils changent si des données, des poids ou des indicateurs retenus sont modifiés.</li></ul>';

    // 9. Points à trancher
    h += '<h2>' + (nSec + 1) + '. Points à trancher par l\'atelier</h2><ul class="cases">' +
      ['Objectif de couverture des zéro dose et nombre de districts Priorité 1 finançable.', 'Objectif en routine retenu (' + fmt(rt.pct, 1) + ' % dans ce rapport) et base (zéro dose ou cible).',
        'Poids entre composantes et mode de classement.', 'Valeur de k, ou nombre de districts visé directement.', 'Règle de classement : union (effectif OU équité) ou noyau robuste (effectif ET équité).', 'Intégrer ou non le périmètre de la riposte polio 2027 aux districts prioritaires (section 4).',
        'Sens des indicateurs discutés et indicateurs à intégrer au paramétrage officiel.', 'Correction des dénominateurs des districts à zéro dose négatif et des données manquantes.']
        .map(function (x) { return '<li>☐ ' + esc(x) + '</li>'; }).join('') + '</ul>';
    (function () {
      var estP = {}; nomsP1.forEach(function (n) { estP[n] = true; });
      var prop = {}; if (r) r.meilleur.p1.forEach(function (x) { prop[x.district] = true; });
      var useC = rt.base === 'cible' && cib, F = rt.pct / 100;
      var tete = ['Région', 'District', 'Score effectif', 'Rang effectif', 'Classe effectif', 'Score équité', 'Rang équité', 'Classe équité', 'Classe union', 'Motif', 'Classe noyau robuste', 'Rang (' + scen.court + ')',
        'Zéro dose' + (ref ? ' (' + ref + ', négatifs = 0)' : ''), 'Cible 0-11 mois' + (cib ? ' (' + cib.id + ')' : ''), 'Vaccinés en routine (P1, ' + rt.pct + ' %)', 'À rattraper (non P1, ' + rt.pct + ' %)'].concat(r ? ['P1 du paramétrage proposé'] : []).concat(['Données manquantes']);
      var lig = res.lignes.slice().sort(function (x, y) { return (x[K[2]] || 1e9) - (y[K[2]] || 1e9); }).map(function (l) {
        var v = useC ? (cib.par[l.district] > 0 ? cib.par[l.district] : 0) : (zd[l.district] || 0), e = !!estP[l.district];
        return [l.region, l.district, l.score_effectif, l.rang_effectif, l.classe_effectif, l.score_equite, l.rang_equite, l.classe_equite, l.classe_union, l.motif, l.classe_intersection, l[K[2]],
          zd[l.district] === undefined ? '' : zd[l.district], cib && typeof cib.par[l.district] === 'number' ? cib.par[l.district] : '', e ? v * F : '', e ? '' : v * F].concat(r ? [prop[l.district] ? 'oui' : 'non'] : []).concat([l.manquants.join(', ')]);
      });
      XL.unshift({ nom: 'Indicateurs', lignes: [['Indicateur', 'Libellé', 'Composante', 'Type', 'Sens', 'Mode de classement', 'Poids effectif', 'Poids équité', 'Source']].concat(inds.map(function (i) { return [i.id, i.libelle, comp(i.composante).nom, i.type || '', i.sens === '-' ? '−' : '+', nomMethode(i), i.poids_effectif, i.poids_equite, i.source || '']; })) });
      XL.unshift({ nom: 'Districts', lignes: [tete].concat(lig) });
      XL.unshift({ nom: 'Résumé', lignes: [['Élément', 'Valeur'], ['Rapport', sim ? 'Simulation (non enregistrée)' : 'Paramétrage officiel'], ['Généré le', quand.toLocaleString('fr-FR')], ['Version de l\'application', VERSION_UI],
        ['Scénario', scen.nom], ['k', st.k], ['Indicateurs utilisés', inds.length], ['Districts Priorité 1', P1.length], ['Districts', nD], ['Zéro dose dans les P1', zP1], ['Total zéro dose (négatifs = 0)', zdTot], ['% des zéro dose', pZ === null ? '' : pZ],
        ['Cible 0-11 mois dans les P1', cP1 === null ? '' : cP1], ['Cible nationale', cib ? cib.total : ''], ['% de la cible', cib ? 100 * cP1 / cib.total : ''], ['Objectif en routine (%)', rt.pct], ['Base de l\'objectif', useC ? 'Cible 0-11 mois' : 'Zéro dose'],
        ['Minimum théorique (même couverture)', nMin], ['Districts Priorité 1 (liste)', nomsP1.join(', ')]] });
    })();
    h += '<p class="meta">Calcul : moteur de l\'application (même règles que la feuille « Calculs » du Google Sheet). Sources des indicateurs : colonne « source » de chaque indicateur (onglet Indicateurs & données). Référence : Gavi, « Using Data for Subnational Prioritization ».</p>';
    return h;
  }
  var CSS_RAPPORT = '.rp-cartes{width:100%;border-collapse:collapse;margin:6px 0}.rp-cartes td{width:50%;vertical-align:top;border:none!important;padding:4px;text-align:center;background:none!important}.rp-carte{page-break-inside:avoid;break-inside:avoid}.rp-carte svg{width:100%;height:auto;max-height:430px}.rp-carte img{max-width:100%;height:auto}.rp-carte-t{font-weight:bold;font-size:10pt;margin-bottom:2px}.rp-legende{font-size:8pt;line-height:1.6}.rp-pastille{font-size:12pt;line-height:1}.rp-carte svg path{-webkit-print-color-adjust:exact;print-color-adjust:exact}.rp-note{font-size:8.5pt;color:#555}' +
    'body{font-family:Georgia,"Times New Roman",serif;color:#1d2433;line-height:1.5;margin:0}' +
    '.rp-page{max-width:880px;margin:0 auto;padding:28px 36px 60px;background:#fff}' +
    '.rp-page h1{font-size:1.6rem;margin:0 0 4px;color:#123b6d}.rp-page h2{font-size:1.2rem;color:#123b6d;border-bottom:2px solid #d6e2f0;padding-bottom:3px;margin:26px 0 8px;page-break-after:avoid}' +
    '.rp-page h3{font-size:1rem;margin:16px 0 6px;page-break-after:avoid}.rp-page p{margin:6px 0 8px;text-align:justify}.rp-page .meta{color:#5d6b7e;font-size:.85rem}' +
    '.rp-page table{border-collapse:collapse;width:100%;margin:8px 0 12px;font-family:Arial,Helvetica,sans-serif;font-size:.8rem;page-break-inside:auto}.rp-page tr{page-break-inside:avoid}' +
    '.rp-page th{background:#eef3f9;text-align:left;padding:4px 6px;border:1px solid #cfd9e6}.rp-page td{padding:3px 6px;border:1px solid #dde4ee;vertical-align:top}' +
    '.rp-page table.serre td{padding:2px 5px}.rp-page ul{margin:4px 0 10px 20px;padding:0}.rp-page ul.cases{list-style:none;margin-left:4px}';
  // ---- classeur Excel (.xlsx) sans bibliothèque : zip non compressé + SpreadsheetML minimal
  var CRC_T = null;
  function crc32(u8) {
    if (!CRC_T) { CRC_T = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; } }
    var x = 0xFFFFFFFF; for (var i = 0; i < u8.length; i++) x = CRC_T[(x ^ u8[i]) & 0xFF] ^ (x >>> 8); return (x ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStocke(fichiers) { // [{nom, texte}] → Blob (méthode « stockée »)
    var enc = new TextEncoder(), parts = [], central = [], off = 0;
    var u16 = function (v) { return [v & 255, (v >>> 8) & 255]; }, u32 = function (v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; };
    fichiers.forEach(function (f) {
      var nom = enc.encode(f.nom), data = enc.encode(f.texte), crc = crc32(data);
      var loc = [].concat(u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(nom.length), u16(0));
      parts.push(new Uint8Array(loc), nom, data);
      central.push([].concat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(nom.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off)), nom);
      off += loc.length + nom.length + data.length;
    });
    var tailleC = 0, cp = [];
    for (var i = 0; i < central.length; i += 2) { var h = new Uint8Array(central[i]); cp.push(h, central[i + 1]); tailleC += h.length + central[i + 1].length; }
    var fin = new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(fichiers.length), u16(fichiers.length), u32(tailleC), u32(off), u16(0)));
    return new Blob(parts.concat(cp, [fin]), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  function classeurXlsx(feuilles) {
    var x = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''); };
    var col = function (n) { var s = ''; n++; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
    var vus = {}, noms = feuilles.map(function (f) { var n = String(f.nom).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31), b = n, k = 2; while (vus[n.toLowerCase()]) n = b.slice(0, 28) + ' ' + (k++); vus[n.toLowerCase()] = true; return n; });
    var fichiers = [
      { nom: '[Content_Types].xml', texte: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        feuilles.map(function (f, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>' },
      { nom: '_rels/.rels', texte: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { nom: 'xl/workbook.xml', texte: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        noms.map(function (n, i) { return '<sheet name="' + x(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' },
      { nom: 'xl/_rels/workbook.xml.rels', texte: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        feuilles.map(function (f, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
        '<Relationship Id="rId' + (feuilles.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { nom: 'xl/styles.xml', texte: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.##"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF3F9"/><bgColor indexed="64"/></patternFill></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' }
    ];
    feuilles.forEach(function (f, i) {
      var larg = [];
      var rows = f.lignes.map(function (l, r) {
        return '<row r="' + (r + 1) + '">' + l.map(function (v, c) {
          var ref = col(c) + (r + 1), t = v === null || v === undefined ? '' : v;
          larg[c] = Math.min(60, Math.max(larg[c] || 8, String(typeof t === 'number' ? Math.round(t * 100) / 100 : t).length + 2));
          if (typeof t === 'number' && isFinite(t)) return '<c r="' + ref + '"' + (r === 0 ? ' s="1"' : (Math.round(t) === t ? '' : ' s="2"')) + '><v>' + t + '</v></c>';
          if (t === '') return '';
          return '<c r="' + ref + '" t="inlineStr"' + (r === 0 ? ' s="1"' : '') + '><is><t xml:space="preserve">' + x(t) + '</t></is></c>';
        }).join('') + '</row>';
      }).join('');
      fichiers.push({ nom: 'xl/worksheets/sheet' + (i + 1) + '.xml', texte: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"' + (i === 0 ? ' tabSelected="1"' : '') + '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        '<cols>' + larg.map(function (w, c) { return '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols><sheetData>' + rows + '</sheetData></worksheet>' });
    });
    return zipStocke(fichiers);
  }
  A.classeurXlsx = classeurXlsx;
  // ---- cartes du rapport : géométrie simplifiée (largeur 300, coordonnées entières) pour garder le rapport léger
  function geoRapport() {
    if (!A.geo) return null;
    if (A.geoR && A.geoR.src === A.geo) return A.geoR;
    var minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    A.geo.feats.forEach(function (f) { f.rings.forEach(function (p) { p.forEach(function (r) { r.forEach(function (pt) { if (pt[0] < minx) minx = pt[0]; if (pt[0] > maxx) maxx = pt[0]; if (pt[1] < miny) miny = pt[1]; if (pt[1] > maxy) maxy = pt[1]; }); }); }); });
    var W = 300, s = W / (maxx - minx), H = Math.ceil((maxy - miny) * s);
    var feats = A.geo.feats.map(function (f) {
      var d = f.rings.map(function (p) { return p.map(function (r) {
        var out = [], px = null, py = null;
        r.forEach(function (pt) { var x = Math.round((pt[0] - minx) * s * 2) / 2, y = Math.round((pt[1] - miny) * s * 2) / 2; if (x !== px || y !== py) { out.push(x + ',' + y); px = x; py = y; } });
        return out.length > 2 ? 'M' + out.join('L') + 'Z' : '';
      }).join(''); }).join('');
      return { nom: f.nom, d: d };
    });
    A.geoR = { src: A.geo, W: W, H: H, feats: feats };
    return A.geoR;
  }
  // une carte SVG : couleur(nom) → couleur de remplissage ; contour(nom) → vrai pour un contour épais
  function carteRapport(titre, couleur, legende, contour) {
    var g = geoRapport(); if (!g) return '';
    return '<div class="rp-carte"><div class="rp-carte-t">' + titre + '</div><svg xmlns="http://www.w3.org/2000/svg" width="' + g.W + '" height="' + g.H + '" viewBox="0 0 ' + g.W + ' ' + g.H + '">' +
      '<rect width="' + g.W + '" height="' + g.H + '" fill="#ffffff"/>' +
      g.feats.map(function (f) { return '<path d="' + f.d + '" fill="' + couleur(f.nom) + '" stroke="' + (contour && contour(f.nom) ? '#111111' : '#ffffff') + '" stroke-width="' + (contour && contour(f.nom) ? 1.2 : 0.4) + '"/>'; }).join('') +
      '</svg><div class="rp-legende">' + legende.map(function (x) { return '<span class="rp-pastille" style="color:' + x[0] + '">■</span> ' + x[1]; }).join(' &nbsp; ') + '</div></div>';
  }
  function grilleCartes(cartes) {
    var h = '<table class="rp-cartes"><tbody>';
    for (var j = 0; j < cartes.length; j += 2) h += '<tr><td>' + cartes[j] + '</td><td>' + (cartes[j + 1] || '') + '</td></tr>';
    return h + '</tbody></table>';
  }
  function noteCartes(d) {
    var g = geoRapport(); if (!g) return '';
    var dans = {}; g.feats.forEach(function (f) { dans[f.nom] = true; });
    var sans = d.districts.filter(function (x) { return !dans[x.district]; }).map(function (x) { return x.district; });
    return '<p class="rp-note">' + (sans.length ? 'Non représenté(s) faute de limite géographique : ' + esc(sans.join(', ')) + ' (compté(s) dans les chiffres). ' : '') + 'Limites : ' + esc(A.geo.source || '') + ' ; approximation des districts sanitaires.</p>';
  }
  // carte → image PNG (pour l'export Word, qui n'affiche pas le SVG)
  function svgEnPng(svg, echelle) {
    return new Promise(function (ok, ko) {
      var w = Number(svg.getAttribute('width')), hh = Number(svg.getAttribute('height')), k = echelle || 2;
      var url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
      var im = new Image();
      im.onload = function () { try { var c = document.createElement('canvas'); c.width = w * k; c.height = hh * k; var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); ok({ b64: c.toDataURL('image/png').split(',')[1], w: w, h: hh }); } catch (e) { ko(e); } };
      im.onerror = function () { ko(new Error('carte non convertie en image')); };
      im.src = url;
    });
  }
  // document Word avec images : MHTML (multipart/related), que Word ouvre comme un .doc
  function qpUtf8(t) { // quoted-printable (encodage utilisé par Word pour ses propres fichiers .mht)
    var b = new TextEncoder().encode(t.replace(/\r?\n/g, '\n')), out = [], ligne = '';
    for (var j = 0; j < b.length; j++) {
      var c = b[j], tok;
      if (c === 10) { out.push(ligne); ligne = ''; continue; }
      tok = (c >= 33 && c <= 126 && c !== 61) || c === 32 ? String.fromCharCode(c) : '=' + (c < 16 ? '0' : '') + c.toString(16).toUpperCase();
      if (ligne.length + tok.length > 73) { out.push(ligne + '='); ligne = ''; }
      ligne += tok;
    }
    out.push(ligne);
    return out.map(function (l) { return / $/.test(l) ? l.slice(0, -1) + '=20' : l; }).join('\r\n');
  }
  function b64Utf8(t) { var b = new TextEncoder().encode(t), s = ''; for (var j = 0; j < b.length; j += 0x8000) s += String.fromCharCode.apply(null, b.subarray(j, j + 0x8000)); return btoa(s).replace(/.{76}/g, '$&\r\n'); }
  function docWordAvecCartes(page, enTete) {
    var copie = page.cloneNode(true), svgs = $$('svg', page), cibles = $$('svg', copie);
    return Promise.all(svgs.map(function (s) { return svgEnPng(s, 2); })).then(function (imgs) {
      imgs.forEach(function (im, j) { var i = document.createElement('img'); i.setAttribute('src', 'file:///C:/rapport_fichiers/carte' + (j + 1) + '.png'); i.setAttribute('width', im.w); i.setAttribute('height', im.h); cibles[j].parentNode.replaceChild(i, cibles[j]); });
      var html = enTete + copie.innerHTML + '</div></body></html>', B = '----=_ParPriorisationPEV';
      var m = 'MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="' + B + '"; type="text/html"\r\n\r\n--' + B + '\r\nContent-Type: text/html; charset="utf-8"\r\nContent-Transfer-Encoding: quoted-printable\r\nContent-Location: file:///C:/rapport.htm\r\n\r\n' + qpUtf8(html) + '\r\n';
      imgs.forEach(function (im, j) { m += '--' + B + '\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-Location: file:///C:/rapport_fichiers/carte' + (j + 1) + '.png\r\n\r\n' + im.b64.replace(/.{76}/g, '$&\r\n') + '\r\n'; });
      return m + '--' + B + '--\r\n';
    });
  }
  function ouvrirRapport(sim) {
    var corps = rapportHTML(sim);
    var ov = $('#rapport-ov'); if (ov) ov.remove();
    ov = document.createElement('div'); ov.id = 'rapport-ov';
    ov.innerHTML = '<style>#rapport-ov{position:fixed;inset:0;z-index:9999;background:#e9edf2;overflow:auto}' + CSS_RAPPORT.replace(/body\{[^}]*\}/, '') +
      '.rp-barre{position:sticky;top:0;z-index:2;display:flex;gap:8px;justify-content:center;padding:10px;background:#123b6d}' +
      '@media print{body.rapport-ouvert>*:not(#rapport-ov){display:none!important}#rapport-ov{position:static;overflow:visible;background:#fff}.rp-barre{display:none!important}.rp-page{max-width:none;padding:0}}</style>' +
      '<div class="rp-barre"><button class="btn primaire" id="rp-imprimer">🖨 Imprimer / enregistrer en PDF</button><button class="btn" id="rp-word">⬇ Word</button><button class="btn" id="rp-excel">⬇ Excel</button><button class="btn" id="rp-fermer">✕ Fermer</button></div>' +
      '<div class="rp-page" id="rp-page">' + corps + '</div>';
    document.body.appendChild(ov); document.body.classList.add('rapport-ouvert'); ov.scrollTop = 0;
    var fermer = function () { ov.remove(); document.body.classList.remove('rapport-ouvert'); document.removeEventListener('keydown', esc_); };
    var esc_ = function (e) { if (e.key === 'Escape') fermer(); }; document.addEventListener('keydown', esc_);
    $('#rp-fermer').onclick = fermer;
    $('#rp-imprimer').onclick = function () { window.print(); };
    var feuilles = rapportHTML.feuilles, nomF = 'rapport_priorisation_' + new Date().toISOString().slice(0, 10);
    var telecharger = function (blob, nom) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nom; document.body.appendChild(a); a.click(); a.remove(); };
    $('#rp-word').onclick = function () {
      // document Word (HTML au format Word, .doc) : s'ouvre et s'enregistre directement dans Word
      var doc = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><meta name="ProgId" content="Word.Document">' +
        '<title>Rapport de priorisation des districts</title><!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->' +
        '<style>@page{size:21cm 29.7cm;margin:1.8cm 1.6cm}' + CSS_RAPPORT + '</style></head><body><div class="rp-page">' + corps + '</div></body></html>';
      var page = $('#rp-page', ov);
      if (!$$('svg', page).length) return telecharger(new Blob(['\ufeff' + doc], { type: 'application/msword' }), nomF + '.doc');
      var b = this; b.disabled = true;
      docWordAvecCartes(page, doc.slice(0, doc.indexOf('<div class="rp-page">') + '<div class="rp-page">'.length)).then(function (mht) {
        b.disabled = false; telecharger(new Blob([mht], { type: 'application/msword' }), nomF + '.doc');
      }, function (e) { b.disabled = false; toast('Cartes non intégrées au Word (' + e.message + ') : document sans cartes.', 'erreur'); telecharger(new Blob(['\ufeff' + doc], { type: 'application/msword' }), nomF + '.doc'); });
    };
    $('#rp-excel').onclick = function () { telecharger(classeurXlsx(feuilles), nomF + '.xlsx'); };
  }
  // ---- données brutes : valeurs telles qu'elles sont dans les données, sans score, sans pondération, sans composite
  // ---- périmètre de la riposte polio 2027 (OMS) : I63 (dans le périmètre) et I64 (haut risque cité), pris dans le Google Sheet
  //      s'ils y sont, sinon valeurs intégrées (data/polio.js, extraites du classeur par tools/extraire_polio.py)
  function polioRef(d) {
    d = d || A.donnees; if (!d || !d.districts) return null;
    var w = window.PEV_POLIO || null, info = {};
    if (w) w.districts.forEach(function (x) { info[x.district] = x; });
    var dans = {}, haut = {}, n = 0, nh = 0, src = 'sheet';
    (d.valeurs || []).forEach(function (v) {
      if (typeof v[2] !== 'number') return;
      if (v[1] === 'I63') { n++; if (v[2] > 0) dans[v[0]] = true; }
      if (v[1] === 'I64') { nh++; if (v[2] > 0) haut[v[0]] = true; }
    });
    if (!n) { if (!w) return null; src = 'integre'; w.districts.forEach(function (x) { if (x.scope) dans[x.district] = true; }); }
    if (!nh && w) w.districts.forEach(function (x) { if (x.haut_risque) haut[x.district] = true; });
    var noms = d.districts.filter(function (x) { return dans[x.district]; }).map(function (x) { return x.district; });
    var regs = {}; noms.forEach(function (nm) { var r = (d.districts.filter(function (x) { return x.district === nm; })[0] || {}).region; if (r) regs[r] = true; });
    return { src: src, noms: noms, dans: dans, haut: haut, info: info, nbRegions: Object.keys(regs).length, pop059: w ? w.population_cible_0_59 : null };
  }
  // zéro dose de référence par district (valeurs négatives comptées 0, comme le rapport et la recherche automatique)
  function zdRef(d) {
    var ref = A.tb.refZD, par = {}, tot = 0;
    if (!ref) return null;
    d.valeurs.forEach(function (v) { if (v[1] === ref && typeof v[2] === 'number' && isFinite(v[2])) par[v[0]] = Math.max(0, v[2]); });
    d.districts.forEach(function (x) { tot += par[x.district] || 0; });
    return { id: ref, par: par, total: tot, somme: function (noms) { var t = 0; noms.forEach(function (nm) { t += par[nm] || 0; }); return t; } };
  }
  // choix manuels de districts dans la carte « Ciblage polio » : ajoutés (plus) ou retirés (moins), quel que soit leur score
  function choixManuels() { return A.tb.polioMan || (A.tb.polioMan = { plus: {}, moins: {} }); }
  // effet de l'union « P1 du scénario ∪ périmètre polio », corrigée des choix manuels, pour les quatre scénarios
  function effetPolio(res, pol, zr, cib) {
    var rt = routineParams(), f = rt.pct / 100, useC = rt.base === 'cible' && cib, man = choixManuels();
    var tri = function (l) { return l.sort(function (a, b) { return a.localeCompare(b, 'fr'); }); };
    return SCENARIOS.map(function (s) {
      var p1 = res.lignes.filter(function (l) { return l[s.cles[1]] === 'Priorité 1'; }).sort(function (x, y) { return x[s.cles[2]] - y[s.cles[2]]; }).map(function (l) { return l.district; });
      var estP1 = {}; p1.forEach(function (n) { estP1[n] = true; });
      var deja = pol.noms.filter(function (n) { return estP1[n]; });
      var plus = tri(Object.keys(man.plus).filter(function (n) { return !estP1[n] && !pol.dans[n]; }));
      var moins = tri(Object.keys(man.moins).filter(function (n) { return estP1[n] || pol.dans[n]; }));
      var uni = p1.concat(pol.noms.filter(function (n) { return !estP1[n]; })).concat(plus).filter(function (n) { return !man.moins[n]; });
      var ajout = uni.filter(function (n) { return !estP1[n]; });
      var o = { s: s, p1: p1, ajout: ajout, deja: deja, uni: uni, plus: plus, moins: moins, retiresP1: p1.filter(function (n) { return man.moins[n]; }) };
      if (zr) { o.z0 = zr.somme(p1); o.z1 = zr.somme(uni); o.zt = zr.total; }
      if (cib) { o.c0 = cib.somme(p1); o.c1 = cib.somme(uni); o.ct = cib.total; }
      var base = useC ? cib.somme(ajout) : zr ? zr.somme(ajout) : null;
      o.vacc = base === null ? null : base * f; o.baseVacc = useC ? 'enfants cibles 0-11 mois' : 'enfants zéro dose'; o.pct = rt.pct;
      return o;
    });
  }
  function blocPolio(d, res, cib, k) {
    var pol = polioRef(d);
    var h = '<div class="carte" id="polio-carte"><div class="actions" style="justify-content:space-between"><h3 style="margin:0">🛡 Ciblage polio 2027 (OMS) et union avec ' + (A.vue === 'simulation' ? 'la simulation' : 'le classement') + '</h3><span><button class="btn petit" id="polio-xlsx">⬇ Excel</button> <button class="btn petit" id="polio-fermer">Fermer</button></span></div>';
    if (!pol) return h + '<p class="muted">Données du périmètre polio 2027 introuvables (ni I63 dans le Google Sheet, ni data/polio.js).</p></div>';
    var zr = zdRef(d), E = effetPolio(res, pol, zr, cib), cur = E.filter(function (o) { return o.s.cles[1] === k[1]; })[0] || E[2];
    var man = choixManuels(), nbMan = cur.plus.length + cur.moins.length;
    var hautL = d.districts.filter(function (x) { return pol.haut[x.district]; }).map(function (x) { return x.district; });
    var pc2 = function (a, t) { return t ? ' (' + pc(100 * a / t) + ')' : ''; };
    h += '<div class="bandeau info small"><span class="ico">ℹ️</span><div><b>' + pol.noms.length + ' districts</b> dans le périmètre de la riposte polio 2027 (' + pol.nbRegions + ' régions retenues par l\'analyse de risque de l\'OMS, « Plan Riposte Polio 2027 – Draft 1 », page 16). ' +
      'Le document donne les <b>régions</b>, pas les districts : la liste comprend tous les districts de ces régions. ' + (hautL.length ? 'Districts à <b>haut risque</b> cités par le plan (liste non exhaustive) : ' + esc(hautL.join(', ')) + '. ' : '') +
      (pol.src === 'integre' ? '<br><b>I63 n\'est pas encore dans le Google Sheet</b> : valeurs intégrées à l\'application. Importez livraisons/indicateurs_riposte_polio_2027.json (onglet « Indicateurs & données ») pour les y mettre.' : 'Source : indicateur I63 du Google Sheet.') + '</div></div>';
    // choix manuels
    var tousN = d.districts.map(function (x) { return x.district; }).sort(function (a, b) { return a.localeCompare(b, 'fr'); });
    var dansSel = {}; cur.uni.forEach(function (n) { dansSel[n] = true; });
    h += '<div class="carte" style="margin:8px 0;padding:10px 12px;background:#f4faf4;border:1px solid #cfe5cf"><div class="actions" style="align-items:flex-end;flex-wrap:wrap">' +
      '<label class="champ" style="margin:0"><span><b>Choisir des districts à la main</b> (ajouter un district non retenu)</span><input type="text" id="polio-aj" list="polio-liste" placeholder="Nom du district" style="min-width:260px"></label>' +
      '<datalist id="polio-liste">' + tousN.filter(function (n) { return !dansSel[n]; }).map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>' +
      '<button class="btn petit" id="polio-aj-go">+ Ajouter</button>' + (nbMan ? '<button class="btn petit" id="polio-man-raz">Annuler les choix manuels (' + nbMan + ')</button>' : '') + '</div>' +
      '<p class="small muted" style="margin:6px 0 0">Vous pouvez aussi cliquer sur un district de la carte, ou sur la case « Retenu » de la liste : un district retenu est retiré, un district non retenu est ajouté. Les choix manuels s\'ajoutent au calcul sans le modifier ; ils restent marqués « à la main » à l\'écran, dans l\'Excel et dans le rapport.</p>' +
      (nbMan ? '<p class="small" style="margin:6px 0 0">' + (cur.plus.length ? '<b style="color:#2e7d32">Ajoutés à la main (' + cur.plus.length + ')</b> : ' + esc(cur.plus.join(', ')) + '. ' : '') + (cur.moins.length ? '<b style="color:#616161">Retirés à la main (' + cur.moins.length + ')</b> : ' + esc(cur.moins.join(', ')) + '.' : '') + '</p>' : '') + '</div>';
    h += '<div class="kpis"><div class="kpi"><div class="v">' + cur.p1.length + ' → ' + cur.uni.length + '</div><div class="l">districts prioritaires (' + esc(cur.s.court) + ' ∪ polio' + (nbMan ? ' ± choix manuels' : '') + '), <b>' + (cur.uni.length - cur.p1.length >= 0 ? '+' : '') + (cur.uni.length - cur.p1.length) + '</b> ; ' + cur.deja.length + ' district(s) polio déjà Priorité 1' + (nbMan ? ' ; à la main : +' + cur.plus.length + ' / −' + cur.moins.length : '') + '</div></div>' +
      (zr ? '<div class="kpi"><div class="v">' + pc(100 * cur.z0 / (cur.zt || 1)) + ' → ' + pc(100 * cur.z1 / (cur.zt || 1)) + '</div><div class="l">des enfants zéro dose couverts, <b>' + (cur.z1 >= cur.z0 ? '+' : '') + fmt(cur.z1 - cur.z0, 0) + '</b> enfants (' + esc(zr.id) + ')</div></div>' : '') +
      (cib ? '<div class="kpi"><div class="v">' + pc(100 * cur.c0 / cur.ct) + ' → ' + pc(100 * cur.c1 / cur.ct) + '</div><div class="l">de la cible 0-11 mois couverte, <b>' + (cur.c1 >= cur.c0 ? '+' : '') + fmt(cur.c1 - cur.c0, 0) + '</b> enfants (' + esc(cib.id) + ')</div></div>' : '') +
      (cur.vacc !== null ? '<div class="kpi"><div class="v">+' + fmt(cur.vacc, 0) + '</div><div class="l">enfants vaccinés en routine en plus si l\'objectif de ' + fmt(cur.pct, 1) + ' % est atteint dans les districts ajoutés (base : ' + cur.baseVacc + ')</div></div>' : '') + '</div>';
    var sg = function (a, b) { var x = a - b; return (x >= 0 ? '+' : '') + fmt(x, 0); };
    h += '<div class="table-wrap"><table class="t" id="polio-tab"><thead><tr><th>Scénario</th><th class="n">Priorité 1</th><th class="n">Après union polio</th><th class="n">Districts ajoutés</th><th class="n">Polio déjà P1</th>' + (nbMan ? '<th class="n">À la main (+ / −)</th>' : '') +
      (zr ? '<th class="n">Zéro dose : avant</th><th class="n">après</th><th class="n">gain</th>' : '') + (cib ? '<th class="n">Cible 0-11 mois : avant</th><th class="n">après</th><th class="n">gain</th>' : '') + '<th class="n">Vaccinés en routine en plus</th></tr></thead><tbody>' +
      E.map(function (o) {
        var b1 = o === cur ? '<b>' : '', b2 = o === cur ? '</b>' : '';
        return '<tr><td>' + b1 + esc(o.s.nom) + b2 + '</td><td class="n">' + o.p1.length + '</td><td class="n">' + b1 + o.uni.length + b2 + '</td><td class="n">+' + o.ajout.length + '</td><td class="n">' + o.deja.length + '</td>' + (nbMan ? '<td class="n">+' + o.plus.length + ' / −' + o.moins.length + '</td>' : '') +
          (zr ? '<td class="n">' + fmt(o.z0, 0) + pc2(o.z0, o.zt) + '</td><td class="n">' + fmt(o.z1, 0) + pc2(o.z1, o.zt) + '</td><td class="n">' + sg(o.z1, o.z0) + '</td>' : '') +
          (cib ? '<td class="n">' + fmt(o.c0, 0) + pc2(o.c0, o.ct) + '</td><td class="n">' + fmt(o.c1, 0) + pc2(o.c1, o.ct) + '</td><td class="n">' + sg(o.c1, o.c0) + '</td>' : '') +
          '<td class="n">' + (o.vacc === null ? '–' : '+' + fmt(o.vacc, 0)) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="small muted">Union : un district est retenu s\'il est Priorité 1 dans le scénario <b>ou</b> dans le périmètre polio' + (nbMan ? ', puis les choix manuels sont appliqués (les mêmes pour les quatre scénarios)' : '') + '. Zéro dose : ' + (zr ? esc(zr.id) + ', valeurs négatives comptées 0' : 'aucun indicateur de référence choisi') + '. ' +
      '<b>Gain en vaccination</b> retenu : enfants vaccinés en routine en plus = objectif en routine (' + fmt(cur.pct, 1) + ' %, réglable dans la carte « Objectif en routine ») × ' + cur.baseVacc + ' des districts ajoutés. ' +
      'La population 0-59 mois des campagnes polio' + (pol.pop059 ? ' (' + fmt(pol.pop059, 0) + ' enfants selon le document)' : '') + ' n\'est pas utilisée : elle concerne les campagnes de riposte, pas la vaccination de routine.</p>';
    // carte et liste : P1 et polio / P1 seul / ajouté par polio / ajouté à la main / retiré à la main / autre
    var estP1 = {}; cur.p1.forEach(function (n) { estP1[n] = true; });
    var stat = function (n) { var de = estP1[n] || pol.dans[n]; return de && man.moins[n] ? 'retire' : estP1[n] && pol.dans[n] ? 'deux' : estP1[n] ? 'p1' : pol.dans[n] ? 'polio' : man.plus[n] ? 'main' : 'autre'; };
    var COUL = { deux: '#6a1b9a', p1: '#c0392b', polio: '#2b7bb9', main: '#2e7d32', retire: '#a8a8a8', autre: '#e3e6ea' };
    var LIB = { deux: 'Priorité 1 et périmètre polio', p1: 'Priorité 1 seulement', polio: 'Ajouté par le ciblage polio', main: 'Ajouté à la main', retire: 'Retiré à la main', autre: 'Ni l\'un ni l\'autre' };
    var ORDRE = ['deux', 'p1', 'polio', 'main', 'retire', 'autre'];
    var cpt = {}; ORDRE.forEach(function (s) { cpt[s] = 0; }); d.districts.forEach(function (x) { cpt[stat(x.district)]++; });
    h += '<div class="grille g2" style="align-items:start">';
    if (A.geo) h += '<div><svg viewBox="0 0 ' + A.geo.W + ' ' + A.geo.H.toFixed(0) + '" style="width:100%;max-height:560px;cursor:pointer" id="polio-svg">' + A.geo.feats.map(function (f) { var st = stat(f.nom); return '<path data-pd="' + esc(f.nom) + '" data-st="' + st + '" d="' + f.d + '" style="fill:' + COUL[st] + ';stroke:#fff;stroke-width:.6' + (pol.haut[f.nom] ? ';stroke:#111;stroke-width:1.6' : '') + '"><title>' + esc(f.nom + ' : ' + LIB[st] + (pol.haut[f.nom] ? ' (haut risque cité)' : '') + ' – cliquer pour ' + (st === 'autre' || st === 'retire' ? 'ajouter' : 'retirer')) + '</title></path>'; }).join('') + '</svg>' +
      '<div class="small" id="polio-legende">' + ORDRE.filter(function (s) { return cpt[s] || ['deux', 'p1', 'polio', 'autre'].indexOf(s) >= 0; }).map(function (s) { return '<span style="display:inline-block;width:12px;height:12px;background:' + COUL[s] + ';margin:0 4px 0 10px;vertical-align:middle"></span>' + LIB[s] + ' (<span data-cpt="' + s + '">' + cpt[s] + '</span>)'; }).join('') + '<span style="display:inline-block;width:12px;height:12px;border:2px solid #111;margin:0 4px 0 10px;vertical-align:middle"></span>haut risque cité</div></div>';
    else h += '<p class="muted">Carte indisponible.</p>';
    var lignes = d.districts.filter(function (x) { return stat(x.district) !== 'autre'; }).map(function (x) {
      var inf = pol.info[x.district] || {};
      return { d: x.district, r: x.region, st: stat(x.district), rang: inf.rang_region, classe: inf.classe_region, haut: !!pol.haut[x.district], z: zr ? (zr.par[x.district] || 0) : null, c: cib ? cib.somme([x.district]) : null };
    }).sort(function (a, b) { var o = { main: 0, retire: 1, polio: 2, deux: 3, p1: 4 }; return o[a.st] - o[b.st] || (b.z || 0) - (a.z || 0); });
    h += '<div class="table-wrap" style="max-height:560px"><table class="t serre" id="polio-liste-tab"><thead><tr><th>Retenu</th><th>District</th><th>Région</th><th>Statut</th><th class="n" title="Rang de risque polio de la région (/23, carte OMS)">Rang région</th><th>Haut risque</th>' + (zr ? '<th class="n">Zéro dose</th>' : '') + (cib ? '<th class="n">Cible</th>' : '') + '</tr></thead><tbody>' +
      lignes.map(function (l) { return '<tr' + (l.st === 'retire' ? ' style="opacity:.6;text-decoration:line-through"' : '') + '><td class="center"><input type="checkbox" data-pchk="' + esc(l.d) + '" data-st="' + l.st + '"' + (l.st === 'retire' ? '' : ' checked') + '></td><td><b>' + esc(l.d) + '</b></td><td class="small">' + esc(l.r) + '</td><td><span style="display:inline-block;width:10px;height:10px;background:' + COUL[l.st] + ';margin-right:4px"></span>' + LIB[l.st] + '</td><td class="n">' + (l.rang || '') + '</td><td>' + (l.haut ? 'oui' : '') + '</td>' + (zr ? '<td class="n">' + fmt(l.z, 0) + '</td>' : '') + (cib ? '<td class="n">' + fmt(l.c, 0) + '</td>' : '') + '</tr>'; }).join('') + '</tbody></table></div></div>';
    blocPolio.feuilles = [
      { nom: 'Effet polio par scénario', lignes: [['Scénario', 'Priorité 1', 'Après union polio', 'Districts ajoutés', 'Polio déjà P1', 'Ajoutés à la main', 'Retirés à la main', 'Zéro dose avant', 'Zéro dose après', 'Gain zéro dose', 'Cible avant', 'Cible après', 'Gain cible', 'Vaccinés en routine en plus', 'Districts ajoutés (liste)', 'Ajoutés à la main (liste)', 'Retirés à la main (liste)']]
        .concat(E.map(function (o) { return [o.s.nom, o.p1.length, o.uni.length, o.ajout.length, o.deja.length, o.plus.length, o.moins.length, zr ? o.z0 : '', zr ? o.z1 : '', zr ? o.z1 - o.z0 : '', cib ? o.c0 : '', cib ? o.c1 : '', cib ? o.c1 - o.c0 : '', o.vacc === null ? '' : o.vacc, o.ajout.join(', '), o.plus.join(', '), o.moins.join(', ')]; })) },
      { nom: 'Districts (' + cur.s.court + ')', lignes: [['District', 'Région', 'Statut', 'Retenu', 'Rang de risque de la région (/23)', 'Classe de score de la région', 'Haut risque cité', 'Zéro dose', 'Cible 0-11 mois']]
        .concat(lignes.map(function (l) { return [l.d, l.r, LIB[l.st], l.st === 'retire' ? 'non' : 'oui', l.rang || '', l.classe || '', l.haut ? 'oui' : '', l.z === null ? '' : l.z, l.c === null ? '' : l.c]; })) }];
    return h + '</div>';
  }
  // bascule d'un district par l'utilisateur (carte ou case « Retenu ») selon son statut affiché
  function basculerPolio(nom, st) {
    var man = choixManuels();
    if (st === 'main') delete man.plus[nom];
    else if (st === 'retire') delete man.moins[nom];
    else if (st === 'autre') man.plus[nom] = true;
    else man.moins[nom] = true;
  }
  function blocBrut(d, inds, nomsP1, cib) {
    var val = {}; d.valeurs.forEach(function (v) { (val[v[1]] = val[v[1]] || {})[v[0]] = v[2]; });
    var num = function (id, dn) { var x = (val[id] || {})[dn]; return typeof x === 'number' && isFinite(x) ? x : null; };
    var N = A.tb.brutN || 20, estP1 = {}; nomsP1.forEach(function (n) { estP1[n] = true; });
    // rang de chaque district sur chaque indicateur, dans le sens de priorité de l'indicateur (+ : plus grand d'abord ; − : plus petit d'abord)
    var rang = {};
    inds.forEach(function (i) {
      var l = d.districts.map(function (x) { return { d: x.district, v: num(i.id, x.district) }; }).filter(function (x) { return x.v !== null; });
      l.sort(function (a, b) { return i.sens === '-' ? a.v - b.v : b.v - a.v; });
      rang[i.id] = {};
      for (var j = 0; j < l.length;) { var k = j; while (k + 1 < l.length && l[k + 1].v === l[j].v) k++; var rm = (j + 1 + k + 1) / 2; for (var t = j; t <= k; t++) rang[i.id][l[t].d] = rm; j = k + 1; }
    });
    // rang global : moyenne (simple ou pondérée) des rangs du district sur les indicateurs où il a une valeur, puis classement de ces moyennes
    var modeG = A.tb.brutMode || 'simple', cleW = modeG === 'effectif' ? 'poids_effectif' : modeG === 'equite' ? 'poids_equite' : null;
    var indsG = inds.filter(function (i) { return !cleW || (Number(i[cleW]) || 0) > 0; });
    var moy = {}, nInd = {};
    d.districts.forEach(function (x) {
      var sw = 0, s = 0, n = 0;
      indsG.forEach(function (i) { var r = rang[i.id][x.district]; if (r === undefined) return; var w = cleW ? Number(i[cleW]) || 0 : 1; s += w * r; sw += w; n++; });
      moy[x.district] = sw > 0 ? s / sw : null; nInd[x.district] = n;
    });
    var ordG = d.districts.filter(function (x) { return moy[x.district] !== null; }).sort(function (a, b) { return moy[a.district] - moy[b.district]; });
    var rangG = {}; for (var j2 = 0; j2 < ordG.length;) { var k2 = j2; while (k2 + 1 < ordG.length && Math.abs(moy[ordG[k2 + 1].district] - moy[ordG[j2].district]) < 1e-12) k2++; for (var t2 = j2; t2 <= k2; t2++) rangG[ordG[t2].district] = j2 + 1; j2 = k2 + 1; }
    var tri = A.tb.brutTri && (A.tb.brutTri === 'top' || A.tb.brutTri === 'global' || inds.some(function (i) { return i.id === A.tb.brutTri; })) ? A.tb.brutTri : 'global';
    var lignes = d.districts.map(function (x) {
      var nTop = 0; inds.forEach(function (i) { var r = rang[i.id][x.district]; if (r && r <= N) nTop++; });
      return { x: x, nTop: nTop };
    });
    var cle = function (L) { if (tri === 'top') return -L.nTop; if (tri === 'global') return rangG[L.x.district] || 1e9; var r = rang[tri][L.x.district]; return r ? r : 1e9; };
    lignes.sort(function (a, b) { return cle(a) - cle(b) || a.x.district.localeCompare(b.x.district); });
    var flech = function (id) { return tri === id ? ' ▼' : ''; };
    var h = '<div class="carte" id="brut-carte"><div class="actions" style="justify-content:space-between"><h3 style="margin:0">📊 Données brutes, sans recalcul</h3><span><button class="btn petit" id="brut-xlsx">⬇ Excel</button> <button class="btn petit" id="brut-fermer">✕ Fermer</button></span></div>' +
      '<p class="small muted">Les valeurs sont affichées <b>telles qu\'elles sont dans les données</b> (feuille « Donnees »), sans score, sans mode de classement, sans poids. Des unités différentes (enfants, taux, km, cas) ne pouvant pas s\'additionner, on ne combine que des <b>rangs</b> : chaque indicateur classe d\'abord les districts sur sa valeur brute, dans son sens de priorité (+ : la plus grande valeur d\'abord ; − : la plus petite), puis le <b>rang global</b> classe les districts selon la moyenne de leurs rangs. ' +
      'La colonne « Dans les N premiers » compte, pour chaque district, le nombre d\'indicateurs où il figure parmi les N premiers : c\'est un simple comptage, pas une pondération. Cliquez sur un en-tête pour trier par cet indicateur.</p>' +
      (function () {
        var K = nomsP1.length || N, top = ordG.slice(0, K).map(function (x) { return x.district; }), communs = top.filter(function (n) { return estP1[n]; }).length;
        var zd = {}, ref = A.tb.refZD, zt = 0; if (ref) d.valeurs.forEach(function (v) { if (v[1] === ref && typeof v[2] === 'number') { zd[v[0]] = Math.max(0, v[2]); zt += Math.max(0, v[2]); } });
        var zTop = top.reduce(function (s, n) { return s + (zd[n] || 0); }, 0), zP1 = nomsP1.reduce(function (s, n) { return s + (zd[n] || 0); }, 0);
        return '<div class="bandeau info"><span class="ico">🏁</span><div><b>Résultat sur les rangs bruts</b> (rang global = moyenne ' + (cleW ? 'pondérée par les poids « ' + (modeG === 'effectif' ? 'orienté effectif' : 'orienté équité') + ' »' : 'simple') + ' des rangs sur ' + indsG.length + (indsG.length > 1 ? ' indicateurs' : ' indicateur') + ') : les <b>' + K + ' premiers</b>' + (nomsP1.length ? ' (autant que de districts P1 dans le classement calculé)' : '') + ' sont ' + esc(top.join(', ')) + '.' +
          (ref && zt ? ' Ils regroupent <b>' + fmt(zTop, 0) + ' enfants zéro dose (' + pc(100 * zTop / zt) + ')</b>' + (cib ? ' et ' + cibleTxt(cib, top) + ' enfants cibles 0-11 mois' : '') + (nomsP1.length ? ', contre ' + fmt(zP1, 0) + ' (' + pc(100 * zP1 / zt) + ') pour les P1 du classement calculé' : '') + '.' : '') +
          (nomsP1.length ? ' Districts communs aux deux listes : <b>' + communs + ' sur ' + K + '</b>.' : '') + '</div></div>';
      })() +
      '<div class="actions small"><label>Rang global : <select id="brut-mode"><option value="simple"' + (modeG === 'simple' ? ' selected' : '') + '>moyenne simple des rangs</option><option value="effectif"' + (modeG === 'effectif' ? ' selected' : '') + '>moyenne pondérée (poids orienté effectif)</option><option value="equite"' + (modeG === 'equite' ? ' selected' : '') + '>moyenne pondérée (poids orienté équité)</option></select></label>' +
      '<label>N premiers : <input type="number" id="brut-n" min="1" max="' + d.districts.length + '" value="' + N + '" style="width:70px"></label><span class="muted">' + inds.length + ' indicateur(s) de la sélection affichée ; la colonne « P1 » rappelle le classement calculé, pour comparaison.</span></div>' +
      '<div class="table-wrap" style="max-height:520px"><table class="t"><thead><tr><th class="n">#</th><th>District</th><th>Région</th>' +
      '<th class="n" data-brut-tri="global" style="cursor:pointer" title="Rang de la moyenne des rangs du district">Rang global' + flech('global') + '</th><th class="n">Rang moyen (nb d\'indicateurs)</th>' +
      '<th class="n" data-brut-tri="top" style="cursor:pointer" title="Nombre d\'indicateurs où le district est parmi les N premiers">Dans les ' + N + ' premiers' + flech('top') + '</th><th>P1 (classement calculé)</th>' +
      inds.map(function (i) { return '<th class="n" data-brut-tri="' + esc(i.id) + '" style="cursor:pointer" title="' + esc(i.libelle + ' (' + (i.unite || '') + ', sens ' + (i.sens === '-' ? '−' : '+') + ')') + '">' + esc(i.id) + ' ' + (i.sens === '-' ? '↓' : '↑') + flech(i.id) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      lignes.map(function (L, j) {
        return '<tr><td class="n">' + (j + 1) + '</td><td>' + esc(L.x.district) + '</td><td>' + esc(L.x.region) + '</td><td class="n"><b>' + (rangG[L.x.district] || '–') + '</b></td><td class="n">' + (moy[L.x.district] === null ? '–' : fmt(moy[L.x.district], 1)) + ' <span class="small muted">(' + nInd[L.x.district] + ')</span></td><td class="n"><b>' + L.nTop + '</b>/' + inds.length + '</td><td>' + (estP1[L.x.district] ? '✓' : '') + '</td>' +
          inds.map(function (i) { var v = num(i.id, L.x.district), r = rang[i.id][L.x.district]; return '<td class="n"' + (r && r <= N ? ' style="background:#fdeaea"' : '') + '>' + (v === null ? '<span class="muted">manquant</span>' : esc(fmtBrut(v)) + ' <span class="small muted">(' + r + ')</span>') + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="small muted">Entre parenthèses : rang du district sur l\'indicateur (1 = le plus prioritaire ; ex aequo = rang moyen, par exemple 12,5). Rang moyen : moyenne de ces rangs sur les indicateurs où le district a une valeur (nombre entre parenthèses) ; un indicateur manquant est simplement écarté de la moyenne, sans valeur imputée. Fond rose : parmi les ' + N + ' premiers. Affichage arrondi ; le fichier Excel contient les valeurs exactes. Une valeur manquante n\'est ni imputée ni classée.</p></div>';
    blocBrut.feuilles = [{ nom: 'Données brutes', lignes: [['Région', 'District', 'Rang global', 'Rang moyen', 'Nb d\'indicateurs avec valeur', 'Dans les ' + N + ' premiers (nb d\'indicateurs)', 'P1 (classement calculé)'].concat(inds.map(function (i) { return i.id + ' ' + i.libelle; })).concat(inds.map(function (i) { return 'Rang ' + i.id; }))]
      .concat(lignes.map(function (L) { return [L.x.region, L.x.district, rangG[L.x.district] || '', moy[L.x.district] === null ? '' : moy[L.x.district], nInd[L.x.district], L.nTop, estP1[L.x.district] ? 'oui' : 'non'].concat(inds.map(function (i) { var v = num(i.id, L.x.district); return v === null ? '' : v; })).concat(inds.map(function (i) { return rang[i.id][L.x.district] || ''; })); })) },
      { nom: 'Indicateurs', lignes: [['Indicateur', 'Libellé', 'Unité', 'Sens', 'Source']].concat(inds.map(function (i) { return [i.id, i.libelle, i.unite || '', i.sens === '-' ? '−' : '+', i.source || '']; })) }];
    return h;
  }
  // ---- objectif en routine (simulateur) : enfants vaccinés dans les districts P1 et reste à rattraper (P1 et hors P1)
  function routineParams() { var s = A.sim || {}; if (!s.routine) s.routine = { pct: 90, base: 'zd' }; return s.routine; }
  function blocRoutine(d, nomsP1, cib) {
    var r = routineParams(), estP1 = {}; nomsP1.forEach(function (n) { estP1[n] = true; });
    var par = {}, nomBase, ref = A.tb.refZD;
    if (r.base === 'cible') { if (cib) { par = cib.par; nomBase = 'enfants cibles 0-11 mois (' + cib.id + ')'; } }
    else if (ref) { d.valeurs.forEach(function (v) { if (v[1] === ref && typeof v[2] === 'number' && isFinite(v[2])) par[v[0]] = v[2]; }); nomBase = 'enfants zéro dose (' + ref + ')'; }
    var b1 = 0, bn = 0, neg = 0, manq = [];
    d.districts.forEach(function (x) { var v = par[x.district]; if (typeof v !== 'number') { manq.push(x.district); return; } if (v < 0) { neg++; v = 0; } if (estP1[x.district]) b1 += v; else bn += v; });
    var tot = b1 + bn, f = r.pct / 100, vac = b1 * f, rattr = bn * f, vise = tot * f, horsObj = tot - vise;
    var p = function (x) { return tot ? ' <span class="small muted">(' + pc(100 * x / tot) + ')</span>' : ''; };
    var h = '<div class="carte" id="routine"><h3>💉 Objectif en routine</h3>' +
      '<div class="actions" style="margin-bottom:8px"><label class="champ" style="margin:0"><span>Objectif en routine dans les districts Priorité 1 (%)</span><input type="number" id="rt-pct" min="0" max="100" step="1" value="' + esc(r.pct) + '" style="width:110px"></label>' +
      '<label class="champ" style="margin:0"><span>Appliqué aux</span><select id="rt-base"><option value="zd"' + (r.base !== 'cible' ? ' selected' : '') + '>enfants zéro dose' + (ref ? ' (' + esc(ref) + ')' : '') + '</option>' +
      '<option value="cible"' + (r.base === 'cible' ? ' selected' : '') + (cib ? '' : ' disabled') + '>enfants cibles 0-11 mois' + (cib ? ' (' + esc(cib.id) + ')' : ' (indisponible)') + '</option></select></label></div>';
    if (!nomBase) return h + '<p class="small muted">Aucune donnée de référence pour cette base : rien n\'est calculé.</p></div>';
    h += '<div class="kpis" style="margin-bottom:6px">' +
      '<div class="kpi" id="rt-vac"><div class="v" style="color:#2f7d4f">' + fmt(vac, 0) + p(vac) + '</div><div class="l">vaccinés en routine dans les ' + nomsP1.length + ' districts Priorité 1 (' + fmt(r.pct, 1) + ' % de ' + fmt(b1, 0) + ')</div></div>' +
      '<div class="kpi" id="rt-np1"><div class="v" style="color:var(--p1)">' + fmt(rattr, 0) + p(rattr) + '</div><div class="l">restent à rattraper dans les ' + (d.districts.length - nomsP1.length) + ' districts non Priorité 1 (' + fmt(r.pct, 1) + ' % de ' + fmt(bn, 0) + ')</div></div>' +
      '<div class="kpi" id="rt-tot"><div class="v">' + fmt(vise, 0) + p(vise) + '</div><div class="l">enfants visés par l\'objectif au total (' + fmt(r.pct, 1) + ' % de ' + fmt(tot, 0) + ' ' + esc(nomBase) + ')</div></div>' +
      '<div class="kpi" id="rt-hors"><div class="v" style="color:#8a7440">' + fmt(horsObj, 0) + p(horsObj) + '</div><div class="l">au-delà de l\'objectif (non comptés), P1 et non P1</div></div></div>' +
      '<p class="small muted">Calcul : vaccinés en P1 = objectif × ' + esc(nomBase) + ' des districts P1 ; à rattraper hors P1 = objectif × ' + esc(nomBase) + ' des districts non P1 ; vaccinés P1 + à rattraper = enfants visés par l\'objectif. Le scénario utilisé est celui choisi ci-dessus. ' +
      (neg ? neg + ' valeur(s) négative(s) comptée(s) 0. ' : '') + (manq.length ? 'Sans valeur (comptés 0) : ' + esc(manq.join(', ')) + '. ' : '') + 'L\'objectif n\'est pas enregistré dans les paramétrages.</p></div>';
    return h;
  }
  function cibleTxt(c, noms) { var t = c.somme(noms); return fmt(t, 0) + ' (' + pc(100 * t / c.total) + ')'; }
  function cibleNote(c) {
    if (!c) return '<p class="small muted">Cible 0-11 mois : aucune donnée disponible (indicateur I62 absent) ; rien n\'est estimé.</p>';
    return '<p class="small muted">Cible 0-11 mois (' + esc(c.id) + ') : cible annuelle 2026 complète (janvier à décembre) = population 2026 × 3,58 % ; total ' + fmt(c.total, 0) + ' enfants. ' +
      (c.src === 'integre' ? 'Valeurs <b>intégrées à l\'application</b> (calculées depuis les sources du classeur) car ' + esc(c.id) + ' n\'est pas encore dans le Google Sheet' + (A.estAdmin ? ' : importez livraisons/indicateur_cible_0_11.json (Indicateurs & données › Importer)' : '') + '. ' : '') +
      (c.manquants.length ? 'Sans valeur (comptés 0) : ' + esc(c.manquants.join(', ')) + '.' : '') + '</p>';
  }
  function rendreOptim(r, o) {
    var b = r.meilleur, a = r.actuel, zdt = r.zd_total, cib = cibleRef();
    var cCols = function (l) { if (!cib) return ''; var t = cib.somme(l); return '<td class="n">' + fmt(t, 0) + '</td><td class="n">' + pc(100 * t / cib.total) + '</td>'; };
    var nomSys = { union: 'union', effectif: 'orienté effectif', equite: 'orienté équité' }[o.systeme];
    var h = '<h4 style="margin-top:14px">Résultat (classement ' + nomSys + ', ' + fmt(r.nb_evaluations, 0) + ' paramétrages essayés)</h4>' +
      (r.cible ? '<div class="bandeau ok"><span class="ico">🎯</span><div><b>Objectif : couvrir ' + pc(r.cible.pct) + ' des zéro dose, soit ' + fmt(r.cible.nombre, 0) + ' enfants sur ' + fmt(zdt, 0) + '.</b><br>' +
        'Minimum possible : <b>' + r.cible.n_min + ' districts</b> (' + pc(100 * r.cible.n_min / r.n_districts) + ' des districts) — ce sont les ' + r.cible.n_min + ' districts qui ont le plus d\'enfants zéro dose (liste ci-dessous). ' +
        'Avec les indicateurs et les garde-fous choisis, le meilleur paramétrage trouvé classe <b>' + b.n + ' districts</b> en Priorité 1 pour ' + pc(b.pct) + ' des zéro dose' + (b.k !== a.k ? ' (k = ' + fmt(b.k, 2) + ')' : '') + (b.objectif_atteint ? '' : ', <b>sans atteindre l\'objectif</b>') + '.' +
        (cib ? '<br>Cible 0-11 mois : les ' + r.cible.n_min + ' districts du minimum regroupent <b>' + cibleTxt(cib, r.cible.districts_min) + '</b> enfants cibles ; les ' + b.n + ' districts P1 proposés en regroupent <b>' + cibleTxt(cib, b.p1) + '</b>, sur ' + fmt(cib.total, 0) + '.' : '') + '</div></div>' : '') +
      (b.objectif_atteint ? '' : '<div class="bandeau danger small"><span class="ico">⚠️</span><div>Objectif non atteint avec ces garde-fous : voici le paramétrage le plus proche. Essayez d\'assouplir les poids minimum ou maximum, ou un autre N / X.</div></div>') +
      '<div class="table-wrap"><table class="t"><thead><tr><th></th><th class="n">Districts P1</th><th class="n">% des districts</th><th class="n">Zéro dose couverts</th><th class="n">% des zéro dose</th>' + (cib ? '<th class="n">Cible 0-11 mois couverte</th><th class="n">% de la cible</th>' : '') + '<th class="n">Référence : les mêmes nombre de districts ayant le plus de zéro dose</th></tr></thead><tbody>' +
      '<tr><td>Paramétrage actuel du simulateur</td><td class="n">' + a.n + '</td><td class="n">' + pc(100 * a.n / r.n_districts) + '</td><td class="n">' + fmt(a.zd, 0) + '</td><td class="n">' + pc(a.pct) + '</td>' + (cib ? (a.p1 ? cCols(a.p1) : '<td class="n muted">–</td><td class="n muted">–</td>') : '') + '<td class="n">' + pc(a.plafond) + '</td></tr>' +
      '<tr><td><b>Paramétrage proposé</b>' + (b.k !== a.k ? ' <span class="small muted">(k = ' + fmt(b.k, 2) + ')</span>' : '') + '</td><td class="n"><b>' + b.n + '</b></td><td class="n">' + pc(100 * b.n / r.n_districts) + '</td><td class="n"><b>' + fmt(b.zd, 0) + '</b></td><td class="n"><b>' + pc(b.pct) + '</b></td>' + cCols(b.p1) + '<td class="n">' + pc(b.plafond) + '</td></tr>' +
      '</tbody></table></div><p class="small muted">Total des zéro dose (' + esc(o.zd) + ') : ' + fmt(zdt, 0) + ' dans ' + r.n_districts + ' districts' + (r.zd_manquants.length ? ' ; valeur manquante (comptée 0) pour : ' + esc(r.zd_manquants.join(', ')) : '') + (r.zd_negatifs && r.zd_negatifs.length ? ' ; valeur négative (couverture calculée supérieure à 100 %), comptée 0 pour ' + r.zd_negatifs.length + ' district(s) : ' + esc(r.zd_negatifs.join(', ')) : '') + '. ' +
      'La dernière colonne est un plafond : aucun paramétrage ne peut couvrir plus de zéro dose avec le même nombre de districts.' + '' + '</p>' + cibleNote(cib) +
      (r.cible ? '<details style="margin:8px 0"><summary><b>Les ' + r.cible.n_min + ' districts qui suffisent à atteindre l\'objectif (plus de zéro dose d\'abord, avec le cumul)</b></summary><div class="table-wrap" style="max-height:320px"><table class="t"><thead><tr><th class="n">#</th><th>District</th><th>Région</th><th class="n">Zéro dose</th><th class="n">Cumul</th><th class="n">% cumulé</th>' + (cib ? '<th class="n">Cible 0-11 mois</th><th class="n">Cumul cible</th><th class="n">% cumulé de la cible</th>' : '') + '<th>P1 du paramétrage proposé ?</th></tr></thead><tbody>' +
        (function () { var cc = 0; return r.cible.districts_min.map(function (x) { var dansP1 = b.p1.some(function (p) { return p.district === x.district; }); var cv = cib ? cib.somme([x.district]) : 0; cc += cv; return '<tr><td class="n">' + x.rang + '</td><td>' + esc(x.district) + '</td><td>' + esc(x.region) + '</td><td class="n">' + fmt(x.zd, 0) + '</td><td class="n">' + fmt(x.cumul, 0) + '</td><td class="n">' + pc(x.pct_cumul) + '</td>' + (cib ? '<td class="n">' + fmt(cv, 0) + '</td><td class="n">' + fmt(cc, 0) + '</td><td class="n">' + pc(100 * cc / cib.total) + '</td>' : '') + '<td>' + (dansP1 ? '✓' : '<span class="muted">non</span>') + '</td></tr>'; }).join(''); })() +
        '</tbody></table></div><p class="small muted">Cette liste répond directement à « combien de districts au minimum ? ». Elle ne tient compte que des zéro dose ; le paramétrage proposé, lui, garde les autres indicateurs selon les garde-fous.</p></details>' : '') +
      '<div class="actions"><button class="btn primaire" id="opt-appl">Afficher ce paramétrage dans le simulateur</button><span class="small muted">Vous pourrez ensuite l\'enregistrer sous un nom' + (A.estAdmin ? ' ou l\'appliquer au Google Sheet' : '') + '.</span></div>';
    // contribution de chaque indicateur au score des districts P1 du paramétrage proposé (points du score 0-100)
    var cfgO = Object.assign({}, A.donnees.config, { k_ecart_type: b.k !== undefined ? b.k : A.sim.k });
    var resO = Engine.calculer({ indicateurs: b.indicateurs, districts: A.donnees.districts, valeurs: A.donnees.valeurs, config: cfgO });
    var cleO = o.systeme === 'effectif' ? 'classe_effectif' : o.systeme === 'equite' ? 'classe_equite' : 'classe_union';
    var gP1 = resO.lignes.filter(function (l) { return l[cleO] === 'Priorité 1'; });
    var ctb = {}, sysO = o.systeme === 'effectif' ? ['e'] : o.systeme === 'equite' ? ['q'] : ['e', 'q'];
    sysO.forEach(function (sy) { contributionsMoyennes(gP1, b.indicateurs, sy, cfgO).forEach(function (c) { (ctb[c.i.id] = ctb[c.i.id] || { e: 0, q: 0, pe: 0, pq: 0 })[sy] = c.pts; ctb[c.i.id]['p' + sy] = c.part; }); });
    var tri = function (i) { var c = ctb[i.id] || { e: 0, q: 0 }; return c.e + c.q; };
    var ip = b.indicateurs.slice().sort(function (x, y) { return tri(y) - tri(x); });
    var colE = sysO.indexOf('e') >= 0, colQ = sysO.indexOf('q') >= 0;
    h += '<details style="margin-top:8px" open><summary><b>Indicateurs, modes, poids et contribution (ordre décroissant de contribution, ' + ip.length + ' indicateurs)</b></summary>' +
      '<p class="small muted">Contribution = points apportés par l\'indicateur au score des ' + gP1.length + ' districts Priorité 1 (moyenne) ; la somme des contributions d\'un système donne le score moyen de ces districts. Part = contribution ÷ score.</p><div class="table-wrap"><table class="t"><thead><tr><th class="n">#</th><th>Indicateur</th><th>Composante</th><th>Mode de classement</th><th class="n">Poids effectif</th><th class="n">Poids équité</th>' +
      (colE ? '<th class="n">Contribution effectif (part)</th>' : '') + (colQ ? '<th class="n">Contribution équité (part)</th>' : '') + '</tr></thead><tbody>' +
      ip.map(function (i, j) { var c = ctb[i.id] || { e: 0, q: 0, pe: 0, pq: 0 }; return '<tr><td class="n">' + (j + 1) + '</td><td class="wrap"><b>' + esc(i.id) + '</b> ' + esc(i.libelle) + '</td><td>' + esc(comp(i.composante).nom) + '</td><td>' + esc(Optim.NOMS_MODES[i.methode] || i.methode) + (i.methode === 'quantiles' ? ' (' + esc(i.parametre) + ' classes)' : '') + '</td><td class="n">' + fmt(i.poids_effectif, 1) + '</td><td class="n">' + fmt(i.poids_equite, 1) + '</td>' +
        (colE ? '<td class="n">' + (i.poids_effectif > 0 ? '<b>' + fmt(c.e, 1) + '</b> (' + fmt(c.pe, 1) + ' %)' : '–') + '</td>' : '') + (colQ ? '<td class="n">' + (i.poids_equite > 0 ? '<b>' + fmt(c.q, 1) + '</b> (' + fmt(c.pq, 1) + ' %)' : '–') + '</td>' : '') + '</tr>'; }).join('') + '</tbody></table></div></details>';
    h += '<details style="margin-top:8px"><summary><b>Districts P1 du paramétrage proposé (' + b.p1.length + ')</b></summary><div class="table-wrap" style="max-height:300px"><table class="t"><thead><tr><th>District</th><th>Région</th><th class="n">Zéro dose</th>' + (cib ? '<th class="n">Cible 0-11 mois</th>' : '') + '</tr></thead><tbody>' +
      b.p1.map(function (x) { return '<tr><td>' + esc(x.district) + '</td><td>' + esc(x.region) + '</td><td class="n">' + fmt(x.zd, 0) + '</td>' + (cib ? '<td class="n">' + fmt(cib.somme([x.district]), 0) + '</td>' : '') + '</tr>'; }).join('') +
      '<tr><td colspan="2"><b>Total</b></td><td class="n"><b>' + fmt(b.zd, 0) + ' (' + pc(b.pct) + ')</b></td>' + (cib ? '<td class="n"><b>' + cibleTxt(cib, b.p1) + '</b></td>' : '') + '</tr></tbody></table></div></details>';
    h += '<details style="margin-top:8px" open><summary><b>Compromis : plus de districts = plus de zéro dose couverts (' + r.front.length + ' points)</b></summary><p class="small muted">Pour chaque nombre de districts P1 obtenu pendant la recherche, la meilleure couverture trouvée avec les mêmes garde-fous. « Afficher » charge ce paramétrage dans le simulateur. ' +
      '<button class="btn petit" id="opt-export">⬇ Exporter ce tableau (CSV pour Excel)</button></p>' +
      '<div class="table-wrap" style="max-height:320px"><table class="t"><thead><tr><th class="n">Districts P1</th><th class="n">Zéro dose couverts</th><th class="n">% des zéro dose</th>' + (cib ? '<th class="n">Cible 0-11 mois couverte</th><th class="n">% de la cible</th>' : '') + '<th class="n">Plafond</th><th class="n">Zéro dose par district P1</th>' + (o.k ? '<th class="n">k</th>' : '') + '<th></th></tr></thead><tbody>' +
      r.front.map(function (p, j) { return '<tr><td class="n">' + p.n + '</td><td class="n">' + fmt(p.zd, 0) + '</td><td class="n">' + pc(p.pct) + '</td>' + (cib ? (p.p1 ? cCols(p.p1) : '<td class="n muted">–</td><td class="n muted">–</td>') : '') + '<td class="n">' + pc(p.plafond) + '</td><td class="n">' + fmt(p.zd / p.n, 0) + '</td>' + (o.k ? '<td class="n">' + fmt(p.k, 2) + '</td>' : '') + '<td><button class="btn petit" data-opt-front="' + j + '">Afficher</button></td></tr>'; }).join('') + '</tbody></table></div></details>';
    return h;
  }
  // export du tableau « Compromis » : une ligne par point, avec ses districts P1 et son paramétrage (Excel français : « ; » et virgule décimale)
  function exporterCompromis(o) {
    var r = o.res; if (!r) return;
    var cib = cibleRef(), sep = ';';
    var q = function (v) { v = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var nb = function (v, d) { return v === null || v === undefined || !isFinite(v) ? '' : String(Math.round(v * Math.pow(10, d)) / Math.pow(10, d)).replace('.', ','); };
    var tete = ['Districts P1', '% des districts', 'Zéro dose couverts', '% des zéro dose', 'Plafond (% zéro dose)', 'Zéro dose par district P1']
      .concat(cib ? ['Cible 0-11 mois couverte', '% de la cible'] : []).concat(['k', 'Districts P1 (liste)', 'Indicateurs : mode, poids effectif / équité']);
    var lignes = r.front.map(function (p) {
      var ct = cib && p.p1 ? cib.somme(p.p1) : null;
      return [p.n, nb(100 * p.n / r.n_districts, 1), nb(p.zd, 0), nb(p.pct, 2), nb(p.plafond, 2), nb(p.zd / p.n, 0)]
        .concat(cib ? [nb(ct, 0), ct === null ? '' : nb(100 * ct / cib.total, 2)] : [])
        .concat([nb(p.k, 2), q((p.p1 || []).join(', ')), q(p.indicateurs.map(function (i) { return i.id + ' ' + (Optim.NOMS_MODES[i.methode] || i.methode) + (i.methode === 'quantiles' ? ' ' + i.parametre : '') + ' ' + nb(i.poids_effectif, 1) + '/' + nb(i.poids_equite, 1); }).join(' | '))]).join(sep);
    });
    var entete = ['Recherche automatique – compromis (classement ' + o.systeme + ', mesure des zéro dose ' + o.zd + ', total ' + nb(r.zd_total, 0) + (cib ? ' ; cible ' + cib.id + ' total ' + nb(cib.total, 0) : '') + ') – ' + new Date().toLocaleString('fr-FR') + ' – version ' + VERSION_UI];
    var blob = new Blob(['\ufeff' + entete.map(q).join(sep) + '\n' + tete.map(q).join(sep) + '\n' + lignes.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'recherche_compromis.csv'; document.body.appendChild(a); a.click(); a.remove();
    toast('Tableau exporté (' + lignes.length + ' lignes).', 'ok');
  }
  function chargerIndicateursOpt(inds, kk) {
    var s = A.sim, pf = {}, mf = {};
    if (kk !== undefined && kk !== null && isFinite(kk)) s.k = kk;
    inds.forEach(function (i) { pf[i.id] = [i.poids_effectif, i.poids_equite]; mf[i.id] = [i.methode, i.parametre || '', i.sens]; });
    chargerContenuSim({ version: 1, mode: 'libre', n: s.n, choix: inds.map(function (i) { return i.id; }), poids: 'fixes', axes: s.axes, methode: 'indicateur', k: s.k,
      indicateurs: inds.map(function (i) { return i.id; }), poids_indicateurs: pf, methodes_indicateurs: mf });
    s.parNom = 'Optimisé ' + (s.opt.systeme) + ' – ' + new Date().toLocaleDateString('fr-FR');
  }
  function brancherOptim(m, refaire) {
    var o = optDefauts(), s = A.sim;
    var lire = function () {
      o.ouvert = $('#opt-det').open; o.systeme = $('#opt-sys').value; o.zd = $('#opt-zd').value; o.objectif = $('#opt-obj').value;
      if ($('#opt-n')) o.n = $('#opt-n').value;
      if ($('#opt-pct')) { o.unite = $('#opt-unite').value; if (o.unite === 'nombre') o.nombre = Number($('#opt-pct').value) || ''; else o.pct = Math.min(100, Number($('#opt-pct').value) || 50); }
      o.wMin = Math.max(0, Number($('#opt-wmin').value) || 0); o.wMax = Math.min(100, Math.max(1, Number($('#opt-wmax').value) || 100));
      o.modes = $('#opt-l-modes').checked; o.poids = $('#opt-l-poids').checked; o.indicateurs = $('#opt-l-ind').checked; o.k = $('#opt-l-k').checked;
      if ($('#opt-pc')) o.parComposante = $('#opt-pc').checked;
    };
    $('#opt-det').ontoggle = function () { o.ouvert = this.open; };
    if ($('#opt-unite')) $('#opt-unite').onchange = function () { var v = $('#opt-pct'); o.unite = this.value; v.value = o.unite === 'nombre' ? (o.nombre || '') : o.pct; v.placeholder = o.unite === 'nombre' ? 'ex. 300000' : 'ex. 50'; };
    ['#opt-obj', '#opt-l-ind'].forEach(function (q) { $(q).onchange = function () { lire(); o.res = null; var y = window.scrollY; refaire(); window.scrollTo(0, y); }; });
    // toute erreur est affichée dans le panneau (jamais d'échec silencieux)
    var echec = function (e, b) {
      if (b) b.disabled = false;
      if (window.console) console.error(e);
      var msg = (e && e.message) ? e.message : String(e), pile = (e && e.stack) ? String(e.stack).split('\n').slice(0, 4).join(' | ') : '';
      var z = $('#opt-res'), pg = $('#opt-prog');
      if (pg) pg.textContent = '';
      if (z) z.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div><b>La recherche n\'a pas pu aboutir.</b> ' + esc(msg) +
        '<details style="margin-top:6px"><summary>Détail technique (à copier pour le support)</summary><pre class="small" style="white-space:pre-wrap;user-select:all">' + esc('Version ' + VERSION_UI + ' | Optim ' + (typeof Optim) + ' | ' + msg + ' | ' + pile) + '</pre></details></div></div>';
      toast('La recherche n\'a pas pu aboutir : ' + msg, 'erreur');
    };
    $('#opt-go').onclick = function () {
      var b0 = this;
      try { lancerOpt.call(b0); } catch (e) { echec(e, b0); }
    };
    var lancerOpt = function () {
      if (typeof Optim === 'undefined') throw new Error('le fichier js/optim.js n\'est pas chargé : vérifiez qu\'il est bien présent sur le site (dossier js), puis rechargez la page (Ctrl+F5).');
      if (!A.donnees) { // données pas encore (re)chargées : on les charge puis on lance
        var b1 = this; b1.disabled = true; $('#opt-prog').textContent = 'Chargement des données…';
        chargerDonnees(true).then(function () { b1.disabled = false; try { lancerOpt.call(b1); } catch (e) { echec(e, b1); } }, function (e) { echec(e, b1); });
        return;
      }
      lire();
      if (o.objectif === 'cible' && o.unite === 'nombre' && !(o.nombre > 0)) return toast('Indiquez le nombre d\'enfants zéro dose à couvrir.', 'erreur');
      if (!o.modes && !o.poids && !o.indicateurs && !o.k) return toast('Cochez au moins une chose que l\'application peut changer.', 'erreur');
      if (o.wMin > o.wMax) return toast('Le poids minimum dépasse le poids maximum.', 'erreur');
      var actuels = indicateursSim();
      var parId = {}; actuels.forEach(function (i) { parId[i.id] = i; });
      var cand;
      var vides = {}; sansDonnees(A.donnees.indicateurs).forEach(function (i) { vides[i.id] = true; });
      cand = o.indicateurs ? A.donnees.indicateurs.filter(function (i) { return i.actif !== false && !vides[i.id]; }).map(function (i) { return parId[i.id] || Object.assign({}, i, { methode: i.methode || 'percentile', poids_effectif: 0, poids_equite: 0 }); }) : actuels;
      if (!cand.length) return toast('Aucun indicateur sélectionné dans le simulateur.', 'erreur');
      var opts = { districts: A.donnees.districts, valeurs: A.donnees.valeurs, candidats: cand, actuels: actuels.map(function (i) { return i.id; }), zd: o.zd,
        config: Object.assign({}, A.donnees.config, { k_ecart_type: s.k }), systeme: o.systeme,
        objectif: { type: o.objectif, n: 0, pct: o.pct, nombre: o.unite === 'nombre' ? o.nombre : 0 }, leviers: { modes: o.modes, poids: o.poids, indicateurs: o.indicateurs, k: o.k },
        gardeFous: { wMin: o.wMin, wMax: o.wMax, parComposante: o.parComposante }, iterations: 40000, departs: 8, graine: 7 };
      var b = this; b.disabled = true;
      $('#opt-prog').textContent = 'Préparation de la recherche (' + cand.length + ' indicateur(s))…';
      if ($('#opt-res')) $('#opt-res').innerHTML = '';
      setTimeout(function () {
        try {
          var ref = Optim.creer(Object.assign({}, opts, { iterations: 1000 })).resultat().actuel;
          opts.objectif.n = Number(o.n) > 0 ? Number(o.n) : ref.n;
          var run = Optim.creer(opts);
        } catch (e) { return echec(e, b); }
        var pas = function () {
          try {
            var p = run.etape(2500);
            $('#opt-prog').textContent = 'Recherche… ' + Math.round(100 * p.fait / p.total) + ' %';
            if (!p.termine) return setTimeout(pas, 0);
            var res = run.resultat();
            rendreOptim(res, o); // contrôle de l'affichage avant de redessiner la page
            o.res = res; o.resN = opts.objectif.n; b.disabled = false; $('#opt-prog').textContent = '';
            var y = window.scrollY; refaire(); window.scrollTo(0, y);
            toast('Recherche terminée.', 'ok');
          } catch (e) { o.res = null; echec(e, b); }
        };
        setTimeout(pas, 0);
      }, 30);
    };
    // « Afficher » : le paramétrage est chargé dans le simulateur, puis la page descend jusqu'aux résultats (carte, tableau)
    var afficher = function (inds, kk, n, pct) {
      try {
        chargerIndicateursOpt(inds, kk);
        s.optAffiche = { n: n, pct: pct, k: kk, nb: inds.length, quand: Date.now(), sig: JSON.stringify(contenuSim()) };
        refaire();
        var cible = $('#opt-affiche') || $('#sim-res');
        if (cible && cible.scrollIntoView) cible.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast('Paramétrage proposé affiché dans le simulateur : ' + inds.length + ' indicateurs, k = ' + fmt(kk, 2) + ', ' + n + ' districts P1.', 'ok');
      } catch (e) { echec(e, null); }
    };
    if ($('#opt-appl')) $('#opt-appl').onclick = function () { var b = o.res.meilleur; afficher(b.indicateurs, b.k, b.n, b.pct); };
    if ($('#opt-export')) $('#opt-export').onclick = function () { try { exporterCompromis(o); } catch (e) { echec(e, null); } };
    $$('[data-opt-front]').forEach(function (bt) { bt.onclick = function () { var p = o.res.front[Number(bt.dataset.optFront)]; afficher(p.indicateurs, p.k, p.n, p.pct); }; });
  }

  // ------------------------------------------------------------------ paramétrages enregistrés
  function resultatsSim() {
    var inds = indicateursSim(); if (!inds.length) return [];
    var c = calculTB({ inds: inds, k: A.sim.k }), r4 = function (v) { return (v === null || v === undefined || !isFinite(v)) ? null : Math.round(v * 1e4) / 1e4; };
    return c.res.lignes.map(function (l) {
      return { region: l.region, district: l.district, score_effectif: r4(l.score_effectif), rang_effectif: l.rang_effectif, classe_effectif: l.classe_effectif,
        score_equite: r4(l.score_equite), rang_equite: l.rang_equite, classe_equite: l.classe_equite, ecart_reduit_max: r4(l.ecart_reduit_max), rang_union: l.rang_union,
        classe_union: l.classe_union, motif_union: l.motif, ecart_reduit_min: r4(l.ecart_reduit_min), rang_intersection: l.rang_intersection,
        classe_intersection: l.classe_intersection, donnees_manquantes: (l.manquants || []).join(', '),
        scores_indicateurs: inds.map(function (i) { var v = r4(l.score[i.id]); return i.id + '=' + (v === null ? '–' : v); }).join('; ') };
    });
  }
  function contenuSim() {
    var s = A.sim, inds = indicateursSim();
    var pf = {}, mf = {};
    inds.forEach(function (i) { pf[i.id] = [Math.round(i.poids_effectif * 1e6) / 1e6, Math.round(i.poids_equite * 1e6) / 1e6]; mf[i.id] = [i.methode, i.parametre || '', i.sens]; });
    return { version: 1, mode: s.mode, n: s.n, choix: Object.keys(s.mode === 'top' ? {} : s.choix), poids: s.poids, axes: s.axes, methode: s.methode, k: s.k,
      indicateurs: inds.map(function (i) { return i.id; }), poids_indicateurs: pf, methodes_indicateurs: mf,
      // ce qui est affiché : retrouvé tel quel par « Charger » et par le lien de partage
      affichage: { scenario: A.tb.scenario, polio: !!A.tb.polio, brut: !!A.tb.brut, routine: s.routine ? { pct: s.routine.pct, base: s.routine.base } : null,
        polio_manuels: { plus: Object.keys(choixManuels().plus), moins: Object.keys(choixManuels().moins) } } };
  }
  function chargerContenuSim(c) {
    var s = A.sim;
    s.mode = c.mode === 'top' ? 'top' : 'libre';
    s.n = Number(c.n) || 1;
    s.choix = {}; (c.choix && c.choix.length ? c.choix : (c.indicateurs || [])).forEach(function (id) { s.choix[id] = true; });
    s.poids = ['composante', 'egal', 'fixes'].indexOf(c.poids) >= 0 ? c.poids : 'fixes';
    if (c.axes) s.axes = Object.assign({}, s.axes, c.axes);
    s.methode = c.methode || 'indicateur';
    s.k = kVal(c.k, 1);
    var af = c.affichage;
    if (af) {
      if (af.scenario && SCENARIOS.some(function (x) { return x.id === af.scenario; })) A.tb.scenario = af.scenario;
      A.tb.polio = !!af.polio; A.tb.brut = !!af.brut;
      if (af.routine && isFinite(Number(af.routine.pct))) s.routine = { pct: Number(af.routine.pct), base: af.routine.base === 'cible' ? 'cible' : 'zd' };
      var pm = af.polio_manuels || {}, man = { plus: {}, moins: {} };
      (pm.plus || []).forEach(function (n) { man.plus[n] = true; }); (pm.moins || []).forEach(function (n) { man.moins[n] = true; });
      A.tb.polioMan = man;
    }
    s.poidsFixes = c.poids_indicateurs || null;
    s.methodesFixes = s.methode === 'indicateur' ? (c.methodes_indicateurs || null) : null;
    // un paramétrage enregistré reproduit exactement ses poids et ses méthodes
    if (c.poids_indicateurs && s.mode === 'libre') s.poids = 'fixes';
    var manque = (c.indicateurs || []).filter(function (id) { return !ind(id); });
    return manque;
  }
  // lien de partage d'un paramétrage enregistré : page participants + adresse du Google Sheet (+ code d'atelier) + id du paramétrage.
  // Il ne contient jamais la clé administrateur et ouvre la page participants (index.html), sans les onglets d'administration.
  function lienPartage(id) {
    var base = (localStorage.getItem('pev_url_publique') || '').split('#')[0];
    if (base.indexOf('https://') !== 0) return null;
    // l'adresse du Google Sheet est toujours dans le lien : le site publié n'a pas forcément de config.js
    var q = ['api=' + encodeURIComponent(Api.url())];
    if (A.etat && A.etat.config.code_atelier_actif && Api.code()) q.push('code=' + encodeURIComponent(Api.code()));
    q.push('p=' + encodeURIComponent(id));
    return base + (base.indexOf('?') >= 0 ? '&' : '?') + q.join('&') + '#simulation';
  }
  function partagerParametrage(p) {
    var lien = lienPartage(p.id);
    if (!lien) return modale('<h2>Partager « ' + esc(p.nom) + ' »</h2><p>L\'adresse de la page participants n\'est pas connue sur cet appareil. Renseignez-la dans l\'onglet <b>Connexion</b> (carte « Lien et code QR des participants »), puis revenez ici.</p><div class="actions" style="justify-content:flex-end"><button class="btn" data-fermer>Fermer</button></div>');
    var img = '';
    try { if (window.qrcode) { var qq = qrcode(0, 'M'); qq.addData(lien); qq.make(); img = qq.createDataURL(8, 2); } } catch (e) { img = ''; }
    var af = p.contenu && p.contenu.affichage, pm = af && af.polio_manuels;
    var nbM = pm ? (pm.plus || []).length + (pm.moins || []).length : 0;
    modale('<h2>Partager « ' + esc(p.nom) + ' »</h2><p class="small">Les participants qui ouvrent ce lien ou scannent ce code arrivent sur le <b>Simulateur</b> de la page participants, avec ce paramétrage déjà chargé' +
      (af ? ' : scénario « ' + esc(scenario(af.scenario).court) + ' »' + (af.polio ? ', carte « Ciblage polio 2027 » ouverte' + (nbM ? ' avec les choix manuels (+' + (pm.plus || []).length + ' / −' + (pm.moins || []).length + ')' : '') : '') : '') +
      '. Le lien ne contient pas la clé administrateur. Ce qui est partagé est l\'enregistrement tel qu\'il est dans le Google Sheet : après un changement, enregistrez de nouveau.</p>' +
      (af ? '' : '<div class="bandeau alerte small"><span class="ico">ℹ️</span><div>Ce paramétrage a été enregistré avant la version 1.22.0 : il ne garde que les indicateurs, poids, modes et k (pas le scénario affiché ni la carte polio). Chargez-le, réglez l\'affichage puis enregistrez-le de nouveau pour tout partager.</div></div>') +
      '<code class="lien" style="display:block;word-break:break-all">' + esc(lien) + '</code><div class="actions" style="margin:10px 0"><button class="btn" id="pp-copier">📋 Copier le lien</button><a class="btn" href="' + esc(lien) + '" target="_blank" rel="noopener">Ouvrir</a>' +
      (img ? '<a class="btn" download="QR-' + esc(p.nom.replace(/[^\wÀ-ÿ-]+/g, '_')) + '.png" href="' + img + '">⬇ Image du QR</a>' : '') + '<button class="btn" data-fermer>Fermer</button></div>' +
      (img ? '<div style="text-align:center"><img alt="Code QR du paramétrage" src="' + img + '" style="width:min(100%,46vh);height:auto;image-rendering:pixelated"></div>' : '<p class="small muted">Code QR indisponible.</p>'),
      function (v) { $('#pp-copier', v).onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(lien) : Promise.reject()).then(function () { toast('Lien copié.', 'ok'); }, function () { toast('Copie impossible : sélectionnez le lien.', 'erreur'); }); }; });
  }
  function blocParametrages() {
    var l = (A.donnees.parametrages || []).slice().sort(function (a, b) { return a.horodatage < b.horodatage ? 1 : -1; });
    var moi = Api.idAppareil();
    return '<div class="carte"><h3>Paramétrages enregistrés</h3><p class="small muted">Enregistrez le paramétrage affiché (sélection d\'indicateurs, pondération, modes de classement, k) sous un nom pour le retrouver et le comparer plus tard. ' +
      'Les paramétrages sont enregistrés dans le Google Sheet (feuille « Parametrages ») et visibles par tous les participants ; les scores, rangs et classes de chaque district pour les 4 scénarios sont écrits dans la feuille « Resultats_tests ». « Charger » réaffiche la carte et le tableau du paramétrage. Les poids et modes de classement sont figés au moment de l\'enregistrement.</p>' +
      '<div class="actions" style="margin-bottom:10px"><input type="text" id="par-nom" placeholder="Nom du paramétrage (ex. Scénario A – 3 premiers)" style="width:300px" value="' + esc(A.sim.parNom || '') + '"><input type="text" id="par-desc" placeholder="Commentaire (facultatif)" style="width:260px" value="' + esc(A.sim.parDesc || '') + '">' +
      '<button class="btn primaire" id="par-enr">💾 Enregistrer</button><button class="btn" id="par-officiel">Reprendre le paramétrage officiel</button>' +
      '<button class="btn" id="par-export">⬇ Exporter (fichier)</button><label class="btn" style="cursor:pointer">⬆ Importer (fichier)<input type="file" id="par-import" accept=".json,application/json" hidden></label></div>' +
      (l.length ? '<div class="table-wrap" style="max-height:300px"><table class="t"><thead><tr><th>Nom</th><th>Auteur</th><th>Date</th><th class="n">Indicateurs</th><th>Pondération</th><th>k</th><th class="wrap">Commentaire</th><th></th></tr></thead><tbody>' +
        l.map(function (p) {
          var c = p.contenu, peut = A.estAdmin || p.id_appareil === moi;
          return '<tr><td><b>' + esc(p.nom) + '</b></td><td>' + esc(p.auteur) + '</td><td>' + esc(p.horodatage) + '</td><td class="n" title="' + esc((c.indicateurs || []).join(', ')) + '">' + (c.indicateurs || []).length + '</td>' +
            '<td>' + esc({ composante: 'par composante', egal: 'égale', fixes: 'par indicateur' }[c.poids] || '') + '</td><td>' + esc(c.k) + '</td><td class="wrap small">' + esc(p.description) + '</td>' +
            '<td><span class="actions"><button class="btn petit" data-par-charger="' + esc(p.id) + '">Charger</button>' + (A.estAdmin ? '<button class="btn petit" data-par-partager="' + esc(p.id) + '" title="Lien et code QR qui ouvrent ce paramétrage chez les participants">🔗 Partager</button>' : '') + (peut ? '<button class="btn petit danger" data-par-suppr="' + esc(p.id) + '">✕</button>' : '') + '</span></td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="small muted">Aucun paramétrage enregistré pour l\'instant.</p>') + '</div>';
  }
  function brancherParametrages(m) {
    var refaire = function () { rendreSimulation(m); };
    var parId = {}; (A.donnees.parametrages || []).forEach(function (p) { parId[p.id] = p; });
    var recharger = function () { return chargerDonnees(true).then(refaire); };
    $('#par-nom').oninput = function () { A.sim.parNom = this.value; };
    $('#par-desc').oninput = function () { A.sim.parDesc = this.value; };
    $('#par-enr').onclick = function () {
      var nom = $('#par-nom').value.trim();
      if (!nom) return toast('Donnez un nom au paramétrage.', 'erreur');
      if (!indicateursSim().length) return toast('Sélectionnez au moins un indicateur.', 'erreur');
      var b = this;
      var go = function () {
        var existe = (A.donnees.parametrages || []).some(function (p) { return p.nom.toLowerCase() === nom.toLowerCase(); });
        var envoyer = function () {
          appel('enregistrerParametrage', { nom_parametrage: nom, description: $('#par-desc') ? $('#par-desc').value.trim() : '', nom: Api.nom(), id_appareil: Api.idAppareil(), cle: A.cleAdmin ? A.cleAdmin() : '', contenu: contenuSim(), resultats: resultatsSim() }, b)
            .then(function (r) { toast((r.remplace ? 'Paramétrage « ' + nom + ' » mis à jour' : 'Paramétrage « ' + nom + ' » enregistré') + (r.lignes_resultats ? ' (' + r.lignes_resultats + ' districts dans la feuille « Resultats_tests »).' : '.'), 'ok'); recharger(); }).catch(function () { });
        };
        if (existe) confirmer('Remplacer le paramétrage ?', '<p>Un paramétrage nommé « ' + esc(nom) + ' » existe déjà. Le remplacer ?</p>', 'Remplacer').then(envoyer); else envoyer();
      };
      if (!Api.nom()) demanderNom(true).then(go); else go();
    };
    $('#par-officiel').onclick = function () {
      var s = A.sim, pf = {}, mf = {};
      A.donnees.indicateurs.forEach(function (i) { if (i.retenu) { pf[i.id] = [i.poids_effectif, i.poids_equite]; mf[i.id] = [i.methode, i.parametre, i.sens]; } });
      if (!Object.keys(pf).length) return toast('Aucun indicateur retenu dans le paramétrage officiel.', 'erreur');
      s.mode = 'libre'; s.choix = {}; Object.keys(pf).forEach(function (id) { s.choix[id] = true; });
      s.poids = 'fixes'; s.poidsFixes = pf; s.methode = 'indicateur'; s.methodesFixes = mf; s.k = kVal(A.donnees.config.k_ecart_type, 1);
      toast('Paramétrage officiel chargé dans le simulateur.', 'ok'); refaire();
    };
    $$('[data-par-charger]').forEach(function (b) {
      b.onclick = function () {
        var p = parId[b.dataset.parCharger]; if (!p) return;
        var manque = chargerContenuSim(p.contenu);
        A.sim.parNom = p.nom; A.sim.parDesc = p.description || '';
        toast('Paramétrage « ' + p.nom + ' » chargé.' + (manque.length ? ' Indicateurs absents ignorés : ' + manque.join(', ') : ''), manque.length ? 'erreur' : 'ok');
        refaire();
      };
    });
    $$('[data-par-partager]').forEach(function (b) { b.onclick = function () { var p = parId[b.dataset.parPartager]; if (p) partagerParametrage(p); }; });
    $$('[data-par-suppr]').forEach(function (b) {
      b.onclick = function () {
        var p = parId[b.dataset.parSuppr]; if (!p) return;
        confirmer('Supprimer le paramétrage', '<p>Supprimer « ' + esc(p.nom) + ' » du Google Sheet ?</p>', 'Supprimer', true).then(function () {
          appel('supprimerParametrage', { id: p.id, id_appareil: Api.idAppareil(), cle: A.cleAdmin ? A.cleAdmin() : '' }, b).then(function () { toast('Paramétrage supprimé.', 'ok'); recharger(); }).catch(function () { });
        });
      };
    });
    $('#par-export').onclick = function () {
      var nom = $('#par-nom').value.trim() || 'parametrage';
      var obj = { type: 'parametrage-priorisation-pev', nom: nom, description: $('#par-desc').value.trim(), exporte_le: new Date().toISOString(), contenu: contenuSim() };
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
      a.download = nom.replace(/[^\w\-]+/g, '_') + '.json'; document.body.appendChild(a); a.click(); a.remove();
    };
    $('#par-import').onchange = function () {
      var f = this.files && this.files[0]; if (!f) return;
      var r = new FileReader();
      r.onload = function () {
        try {
          var o = JSON.parse(r.result);
          if (!o || o.type !== 'parametrage-priorisation-pev' || !o.contenu) throw new Error();
          var manque = chargerContenuSim(o.contenu);
          A.sim.parNom = o.nom || ''; A.sim.parDesc = o.description || '';
          toast('Fichier « ' + (o.nom || f.name) + ' » chargé.' + (manque.length ? ' Indicateurs absents ignorés : ' + manque.join(', ') : ''), manque.length ? 'erreur' : 'ok');
          refaire();
          setTimeout(function () { if ($('#par-nom')) $('#par-nom').value = o.nom || ''; if ($('#par-desc')) $('#par-desc').value = o.description || ''; }, 0);
        } catch (e) { toast('Fichier non reconnu (paramétrage exporté par cette application attendu).', 'erreur'); }
      };
      r.readAsText(f);
    };
  }

  // ------------------------------------------------------------------ enregistrement des vues et démarrage
  enregistrerVue('vote', { titre: 'Fiche de vote', num: 1, rendu: vueVote, suivi: function () { if (!document.querySelector('.voile')) vueVote($('#contenu')); } });
  enregistrerVue('resultats', { titre: 'Résultats', num: 2, rendu: vueResultats, suivi: function () { vueResultats($('#contenu')); } });
  enregistrerVue('methodes', { titre: 'Modes de classement', num: 3, rendu: vueMethodes });
  enregistrerVue('poids', { titre: 'Poids', num: 4, rendu: vuePoids, suivi: function () { vuePoids($('#contenu')); } });
  enregistrerVue('tableau', { titre: 'Tableau de bord', num: 5, rendu: vueTableau, suivi: function () {
    // paramétrage officiel modifié (indicateurs retenus, méthodes, poids, k) : on recharge les données et on redessine
    var m = $('#contenu'), avant = A.donnees; Promise.all([chargerDonnees(true), chargerGeo().catch(function () { return null; })]).then(function () { if (A.vue === 'tableau' && A.donnees !== avant) rendreTableau(m); });
  } });
  enregistrerVue('simulation', { titre: 'Simulateur', num: 6, rendu: vueSimulation });

  function lireLien() {
    var p = new URLSearchParams(location.search);
    if (p.get('p')) { A.parAOuvrir = p.get('p'); p.delete('p'); var r1 = p.toString(); history.replaceState(null, '', location.pathname + (r1 ? '?' + r1 : '') + location.hash); }
    if (p.get('code')) { Api.definirCode(p.get('code')); p.delete('code'); var r0 = p.toString(); history.replaceState(null, '', location.pathname + (r0 ? '?' + r0 : '') + location.hash); }
    var api = p.get('api');
    if (api && !Api.urlValide(api)) {
      setTimeout(function () { toast('Le lien de travail est incorrect : il doit contenir l\'URL de la Web App Apps Script (https://script.google.com/macros/s/…/exec).', 'erreur'); }, 300);
      p.delete('api'); history.replaceState(null, '', location.pathname + location.hash); api = null;
    }
    if (api) {
      if (api !== Api.url()) { A.fiche = null; localStorage.removeItem('pev_fiche'); }
      Api.definirUrl(api);
      p.delete('api');
      var reste = p.toString();
      history.replaceState(null, '', location.pathname + (reste ? '?' + reste : '') + location.hash);
    }
  }

  function demarrer() {
    construireOnglets();
    majEntete();
    var cible = (location.hash || '').slice(1) || A.ordreVues[0];
    if (!Api.url()) return aller(A.estAdmin ? 'connexion' : cible);
    // affichage immédiat depuis le cache local de l'appareil, puis vérification auprès du serveur en arrière-plan
    if (!A.etat) { var ce = lireCache('etat'); if (ce) A.etat = ce.v; }
    if (A.etat && A.etat.config && (A.estAdmin || Api.nom())) {
      if (!A.donnees) { var cd = lireCache('donnees'); if (cd) A.donnees = cd.v; }
      aller(cible);
      chargerEtat().then(function (change) {
        majEntete(); demarrerSuivi();
        var v = A.vues[A.vue];
        if (change) { if (v && v.suivi) v.suivi(); else if (!document.querySelector('.voile')) aller(A.vue); }
        if (A.apresDemarrage) A.apresDemarrage();
      }, function (e) {
        demarrerSuivi();
        if (e.codeRequis) { $('#contenu').innerHTML = '<div class="bandeau alerte"><span class="ico">🔑</span><div>' + esc(e.message) + '</div></div>'; return demanderCode(e.message); }
        toast(e.message, 'erreur');
      });
      return;
    }
    chargerEtat().then(function () {
      if (A.apresDemarrage) setTimeout(A.apresDemarrage, 0);
      majEntete();
      demarrerSuivi();
      if (!A.estAdmin && !Api.nom()) demanderNom(true).then(function () { aller(cible); });
      else aller(cible);
    }, function (e) {
      if (e.codeRequis) { $('#contenu').innerHTML = '<div class="bandeau alerte"><span class="ico">🔑</span><div>' + esc(e.message) + '</div></div>'; return demanderCode(e.message); }
      aller(cible);
      toast(e.message, 'erreur');
    });
  }

  function init() {
    lireLien();
    $('#qui').onclick = function () { demanderNom(false); };
    window.addEventListener('hashchange', function () { var id = location.hash.slice(1); if (id && id !== A.vue && A.vues[id]) aller(id); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden && Api.url()) chargerEtat().then(function (c) { var v = A.vues[A.vue]; if (c && v && v.suivi) v.suivi(); }).catch(function () { }); });
    // application non installable : on retire tout service worker et cache laissés par une version antérieure
    if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations().then(function (rs) { rs.forEach(function (r) { r.unregister(); }); }).catch(function () { });
    if (window.caches) caches.keys().then(function (ks) { ks.forEach(function (k) { caches.delete(k); }); }).catch(function () { });
    demarrer();
  }

  // API publique (utilisée par admin.js)
  A.esc = esc; A.$ = $; A.$$ = $$; A.fmt = fmt; A.toast = toast; A.modale = modale; A.confirmer = confirmer; A.appel = appel;
  A.demanderCode = demanderCode;
  A.comp = comp; A.ind = ind; A.retenus = retenus; A.couleur = couleur; A.chargerEtat = chargerEtat; A.chargerDonnees = chargerDonnees;
  A.enregistrerVue = enregistrerVue; A.aller = aller; A.demarrer = demarrer; A.init = init; A.cartesMethodes = cartesMethodes; A.nomMethode = nomMethode;
  A.indicateursSim = function () { return indicateursSim(); };
  A.cibleRef = function (d) { return cibleRef(d); };
  A.rapportHTML = function (sim) { return rapportHTML(sim); };
  A.listeResultats = listeResultats; A.vueResultats = vueResultats; A.demarrerSuivi = demarrerSuivi; A.construireOnglets = construireOnglets;
  return A;
})();
