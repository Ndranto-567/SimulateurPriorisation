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
  var VERSION_UI = '1.13.2';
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
    var BACKEND_MIN = '1.9.3';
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
    A.vues[id].rendu(m);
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

  function vueTableau(m) {
    m.innerHTML = '<div class="carte center muted"><span class="spin"></span> Calcul du classement…</div>';
    Promise.all([chargerDonnees(true), chargerGeo().catch(function () { return null; })]).then(function () { rendreTableau(m); }, function (e) { m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div>' + esc(e.message) + '</div></div>'; });
  }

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
      '<button class="btn primaire petit" id="meilleurs">🏆 Meilleur résultat par scénario</button></div><div id="zone-meilleurs"></div></div>';
    h += '<div class="kpis"><div class="kpi"><div class="v" style="color:var(--p1)">' + nb['Priorité 1'] + '</div><div class="l">districts Priorité 1</div></div>' +
      '<div class="kpi"><div class="v" style="color:#b7791f">' + nb['Priorité 2'] + '</div><div class="l">districts Priorité 2</div></div>' +
      '<div class="kpi"><div class="v" style="color:#8a7440">' + nb['Priorité 3'] + '</div><div class="l">districts Priorité 3</div></div>' +
      (part !== null ? '<div class="kpi" id="kpi-zd" title="Somme des valeurs de l\'indicateur telles qu\'elles sont dans les données (valeurs négatives comprises, comme dans le classeur). La recherche automatique, elle, compte les valeurs négatives pour 0 : ses totaux peuvent donc différer légèrement."><div class="v">' + fmt(zdP1, 0) + ' <span style="font-size:.6em">(' + fmt(part, 1) + ' %)</span></div><div class="l">enfants zéro dose (' + esc(A.tb.refZD) + ') dans les districts Priorité 1, sur ' + fmt(zdTot, 0) + '</div></div>' : '') +
      (cib ? '<div class="kpi" id="kpi-cible"><div class="v">' + fmt(cibP1, 0) + ' <span style="font-size:.6em">(' + fmt(100 * cibP1 / cib.total, 1) + ' %)</span></div><div class="l">enfants cibles 0-11 mois (' + esc(cib.id) + ') dans les districts Priorité 1, sur ' + fmt(cib.total, 0) + (cib.src === 'integre' ? ' <span title="I62 pas encore dans le Google Sheet : valeurs calculées depuis les sources du classeur">*</span>' : '') + '</div></div>' : '') +
      (nb['Données insuffisantes'] ? '<div class="kpi"><div class="v">' + nb['Données insuffisantes'] + '</div><div class="l">sans score</div></div>' : '') + '</div>';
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
    $('#csv').onclick = function () { exporterCSV(res, inds); };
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
    m.innerHTML = '<div class="carte center muted"><span class="spin"></span> Chargement…</div>';
    Promise.all([chargerDonnees(true), chargerGeo().catch(function () { return null; })]).then(function () { initSim(); rendreSimulation(m); },
      function (e) { m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div>' + esc(e.message) + '</div></div>'; });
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
      indicateurs: inds.map(function (i) { return i.id; }), poids_indicateurs: pf, methodes_indicateurs: mf };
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
    s.poidsFixes = c.poids_indicateurs || null;
    s.methodesFixes = s.methode === 'indicateur' ? (c.methodes_indicateurs || null) : null;
    // un paramétrage enregistré reproduit exactement ses poids et ses méthodes
    if (c.poids_indicateurs && s.mode === 'libre') s.poids = 'fixes';
    var manque = (c.indicateurs || []).filter(function (id) { return !ind(id); });
    return manque;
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
            '<td><span class="actions"><button class="btn petit" data-par-charger="' + esc(p.id) + '">Charger</button>' + (peut ? '<button class="btn petit danger" data-par-suppr="' + esc(p.id) + '">✕</button>' : '') + '</span></td></tr>';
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
  A.listeResultats = listeResultats; A.vueResultats = vueResultats; A.demarrerSuivi = demarrerSuivi; A.construireOnglets = construireOnglets;
  return A;
})();
