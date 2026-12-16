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
    return occupe(btn, Api.appeler(action, params)).catch(function (e) { toast(e.message, 'erreur'); throw e; });
  }
  function classeCss(c) { return c === 'Priorité 1' ? 'p1' : c === 'Priorité 2' ? 'p2' : c === 'Priorité 3' ? 'p3' : 'na'; }

  // ------------------------------------------------------------------ données
  function comp(id) { return (A.etat.composantes || []).filter(function (c) { return c.id === id; })[0] || { id: id, nom: id, couleur: '#1b6ca8' }; }
  function ind(id) { return (A.etat.indicateurs || []).filter(function (i) { return i.id === id; })[0]; }
  function retenus() { return (A.etat.indicateurs || []).filter(function (i) { return i.retenu; }); }
  function couleur(cid) { return comp(cid).couleur || '#1b6ca8'; }

  function chargerEtat() {
    return Api.appeler('etat', { id_appareil: Api.idAppareil() }).then(function (e) {
      var sig = JSON.stringify([e.config, e.composantes, e.indicateurs, e.resultats, e.appareil]);
      var change = sig !== A.sigEtat;
      A.sigEtat = sig; A.etat = e;
      majEntete();
      return change;
    });
  }
  function chargerDonnees(force) {
    if (A.donnees && !force) return Promise.resolve(A.donnees);
    return Api.appeler('donnees', { tous: true }).then(function (d) { A.donnees = d; return d; });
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
    var t = A.etat && A.etat.config ? A.etat.config.titre : 'Atelier de priorisation PEV';
    $('#titre').textContent = t;
    document.title = t + (A.estAdmin ? ' – administration' : '');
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
      return chargerEtat().then(function () { aller(id); }, function (e) { m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div><b>Connexion impossible.</b><br>' + esc(e.message) + '</div></div>'; if (A.estAdmin) m.innerHTML += '<button class="btn" onclick="App.aller(\'connexion\')">Vérifier la connexion</button>'; });
    }
    if (A.etat && A.etat.initialise === false && !A.vues[id].sansConnexion) {
      m.innerHTML = '<div class="bandeau alerte"><span class="ico">⏳</span><div>Le classeur n\'est pas encore initialisé par l\'administrateur.' + (A.estAdmin ? ' Allez dans « Connexion » pour l\'initialiser.' : '') + '</div></div>';
      return;
    }
    window.scrollTo(0, 0);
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
      if (!/^https:\/\//.test(api)) return toast('Lien invalide.', 'erreur');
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
  function initFiche() {
    var e = A.etat, t = e.config.tour_actif;
    if (A.fiche && A.fiche.tour === t) return;
    var sauve = null;
    try { sauve = JSON.parse(localStorage.getItem('pev_fiche') || 'null'); } catch (x) { sauve = null; }
    if (sauve && sauve.tour === t && sauve.api === Api.url()) { A.fiche = sauve; }
    else {
      A.fiche = { tour: t, api: Api.url(), comps: {} };
    }
    e.composantes.forEach(function (c) { if (!A.fiche.comps[c.id]) A.fiche.comps[c.id] = { abst: false, droite: [], selG: null, selD: null }; });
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
      (cfg.mode_tirage === 'sans_remise' ? ' : les indicateurs retenus aux tours précédents ne sont plus proposés.' : ' : tous les indicateurs restent proposés à chaque tour.') + '</p></div>';
    if (j.actif) {
      var jt = '';
      for (var k = 0; k < j.total; k++) jt += '<span class="jeton' + (k < j.utilises ? ' vide' : '') + '" title="' + (k < j.utilises ? 'jeton utilisé' : 'jeton disponible') + '">★</span>';
      h += '<div class="carte jetons small"><b>Jetons de report :</b> ' + (j.total ? jt : '<span class="muted">aucun (abstenez-vous dans une composante pour en obtenir un)</span>') +
        (j.total ? ' <span class="muted">' + j.dispo + ' disponible(s)</span>' : '') + '</div>';
    }
    e.composantes.forEach(function (c) {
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

    var complet = e.composantes.every(function (c) { var f = A.fiche.comps[c.id]; return f.abst || f.droite.length > 0; });
    var peutEnvoyer = complet && res.vote_ouvert && !res.votes_clos && !(e.appareil && e.appareil.restant <= 0);
    var b = $('#barre');
    b.classList.remove('hidden');
    b.innerHTML = '<div class="in"><span class="small muted">' + e.composantes.filter(function (c) { var f = A.fiche.comps[c.id]; return f.abst || f.droite.length; }).length + ' / ' + e.composantes.length + ' composantes complétées' +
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
    var lignes = e.composantes.map(function (c) {
      var f = A.fiche.comps[c.id];
      return '<tr><th style="color:' + esc(c.couleur) + '">' + esc(c.nom) + '</th><td class="wrap">' +
        (f.abst ? '<i>Abstention</i>' : f.droite.map(function (id, k) { return '<b>' + esc(id) + '</b> ' + esc(ind(id).libelle) + (k ? ' <span class="etiq or">report</span>' : ''); }).join('<br>')) + '</td></tr>';
    }).join('');
    var go = function () {
      confirmer('Confirmer mon vote', '<p>Participant : <b>' + esc(Api.nom()) + '</b><br><span class="small muted">Appareil ' + esc(Api.idAppareil()) + ' · tour ' + e.config.tour_actif + '</span></p><table class="t"><tbody>' + lignes + '</tbody></table><p class="small muted">Un bulletin envoyé ne peut plus être modifié.</p>', 'Envoyer').then(function () {
        var bulletin = { composantes: {} };
        e.composantes.forEach(function (c) { var f = A.fiche.comps[c.id]; bulletin.composantes[c.id] = { abstention: f.abst, choix: f.droite.slice() }; });
        appel('voter', { tour: e.config.tour_actif, nom: Api.nom(), id_appareil: Api.idAppareil(), bulletin: bulletin }, $('#envoyer')).then(function () {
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
  function cleScenario() { return A.tb.scenario === 'effectif' ? ['score_effectif', 'classe_effectif', 'rang_effectif'] : A.tb.scenario === 'equite' ? ['score_equite', 'classe_equite', 'rang_equite'] : ['ecart_reduit_max', 'classe_union', 'rang_union']; }

  function vueTableau(m) {
    m.innerHTML = '<div class="carte center muted"><span class="spin"></span> Calcul du classement…</div>';
    Promise.all([chargerDonnees(true), chargerGeo().catch(function () { return null; })]).then(function () { rendreTableau(m); }, function (e) { m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div>' + esc(e.message) + '</div></div>'; });
  }

  function rendreTableau(m, sim) {
    var d = A.donnees, cfg = d.config;
    var c = calculTB(sim), inds = c.inds, res = c.res;
    if (!inds.length) { m.innerHTML = sim ? '<div class="bandeau alerte"><span class="ico">☝️</span><div>Sélectionnez au moins un indicateur pour lancer la simulation.</div></div>' : '<div class="bandeau alerte"><span class="ico">⏳</span><div>Le tableau de bord sera disponible quand les indicateurs retenus, leurs méthodes de classement et leurs poids auront été paramétrés.</div></div>'; return; }
    var te = 0, tq = 0; inds.forEach(function (i) { te += i.poids_effectif; tq += i.poids_equite; });
    var k = cleScenario();
    var parNom = {}; res.lignes.forEach(function (l) { parNom[l.district] = l; });
    var nb = { 'Priorité 1': 0, 'Priorité 2': 0, 'Priorité 3': 0, 'Données insuffisantes': 0 };
    res.lignes.forEach(function (l) { nb[l[k[1]]]++; });
    // indicateur de référence pour la part des enfants zéro dose (recommandation Gavi)
    var tous = d.indicateurs;
    if (!A.tb.refZD) { var zd = tous.filter(function (i) { return /zéro dose/i.test(i.libelle) && /effectif/i.test(i.type); })[0]; A.tb.refZD = zd ? zd.id : ''; }
    var part = null;
    if (A.tb.refZD) {
      var tot = 0, p1 = 0;
      d.valeurs.forEach(function (v) { if (v[1] === A.tb.refZD && typeof v[2] === 'number') { tot += v[2]; if (parNom[v[0]] && parNom[v[0]][k[1]] === 'Priorité 1') p1 += v[2]; } });
      part = tot ? 100 * p1 / tot : null;
    }
    var h = '';
    if (sim) h += '<div class="bandeau info"><span class="ico">🧪</span><div><b>Simulation</b> avec ' + inds.length + ' indicateur(s) : ce résultat n\'est pas enregistré dans le Google Sheet.</div></div>';
    else if (Math.abs(te - 100) > .01 || Math.abs(tq - 100) > .01) h += '<div class="bandeau alerte"><span class="ico">⚠️</span><div>Les poids ne totalisent pas 100 (effectif : ' + fmt(te, 2) + ', équité : ' + fmt(tq, 2) + '). Le classement est provisoire.</div></div>';
    else if (cfg.parametres_valides !== 'OUI') h += '<div class="bandeau alerte"><span class="ico">✏️</span><div>Méthodes et poids <b>provisoires</b> (non encore validés en plénière).</div></div>';
    // contrôle de cohérence avec la feuille Calculs du Google Sheet
    if (!sim && d.calculs_sheet && d.calculs_sheet.lignes) {
      var ecart = 0, diff = 0, nbc = 0;
      d.calculs_sheet.lignes.forEach(function (s) {
        var l = parNom[s.district]; if (!l) return; nbc++;
        if (typeof s.score_effectif === 'number' && l.score_effectif !== null) ecart = Math.max(ecart, Math.abs(s.score_effectif - l.score_effectif));
        if (typeof s.score_equite === 'number' && l.score_equite !== null) ecart = Math.max(ecart, Math.abs(s.score_equite - l.score_equite));
        if (s.classe_union !== l.classe_union) diff++;
      });
      h += ecart < 1e-6 && !diff && nbc === res.lignes.length ? '<div class="bandeau ok small"><span class="ico">🧮</span><div>Contrôle : les scores et classes de la feuille « Calculs » du Google Sheet sont identiques à ceux affichés (' + nbc + ' districts).</div></div>'
        : '<div class="bandeau alerte small"><span class="ico">🧮</span><div>Contrôle : la feuille « Calculs » du Google Sheet diffère de l\'affichage (écart max ' + fmt(ecart, 6) + ', ' + diff + ' classe(s) différente(s), ' + nbc + '/' + res.lignes.length + ' districts). ' + (A.estAdmin ? 'Régénérez les formules (onglet Poids) après toute modification directe du classeur.' : 'Prévenez l\'administrateur.') + '</div></div>';
    }
    h += '<div class="carte"><div class="actions" style="justify-content:space-between"><div class="segment" id="seg">' +
      [['effectif', 'Orienté effectif'], ['equite', 'Orienté équité'], ['union', 'Union (effectif ∪ équité)']].map(function (s) { return '<button data-s="' + s[0] + '" class="' + (A.tb.scenario === s[0] ? 'actif' : '') + '">' + s[1] + '</button>'; }).join('') +
      '</div><span class="small muted">Priorité 1 : score ≥ moyenne + ' + fmt(res.stats.k, 2) + ' × écart-type ; Priorité 2 : score ≥ moyenne. Union : Priorité 1 si P1 en effectif <b>ou</b> en équité.</span></div></div>';
    h += '<div class="kpis"><div class="kpi"><div class="v" style="color:var(--p1)">' + nb['Priorité 1'] + '</div><div class="l">districts Priorité 1</div></div>' +
      '<div class="kpi"><div class="v" style="color:#b7791f">' + nb['Priorité 2'] + '</div><div class="l">districts Priorité 2</div></div>' +
      '<div class="kpi"><div class="v" style="color:#8a7440">' + nb['Priorité 3'] + '</div><div class="l">districts Priorité 3</div></div>' +
      (part !== null ? '<div class="kpi"><div class="v">' + fmt(part, 1) + ' %</div><div class="l">des enfants zéro dose (' + esc(A.tb.refZD) + ') vivent dans les districts Priorité 1</div></div>' : '') +
      (nb['Données insuffisantes'] ? '<div class="kpi"><div class="v">' + nb['Données insuffisantes'] + '</div><div class="l">sans score</div></div>' : '') + '</div>';
    h += '<div class="grille" style="grid-template-columns:minmax(0,1fr)"><div class="carte"><h3>Carte des districts – ' + (A.tb.scenario === 'effectif' ? 'orienté effectif' : A.tb.scenario === 'equite' ? 'orienté équité' : 'union') + '</h3>';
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
      '<th class="tri n" data-t="score">' + (A.tb.scenario === 'union' ? 'Écart réduit max' : 'Score') + '</th>' +
      (A.tb.scenario === 'union' ? '<th>Motif P1</th><th class="n">Score eff.</th><th class="n">Score équ.</th>' : '') +
      inds.map(function (i) { var w = A.tb.scenario === 'effectif' ? i.poids_effectif : A.tb.scenario === 'equite' ? i.poids_equite : null; return '<th class="tri n" data-t="i:' + esc(i.id) + '" title="' + esc(i.libelle + ' – ' + nomMethode(i)) + '">' + esc(i.id) + (w !== null ? '<div class="small muted">poids ' + fmt(w, 1) + '</div>' : '') + '</th>'; }).join('') +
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
          '<td class="n">' + fmt(x[k[0]], A.tb.scenario === 'union' ? 2 : 1) + '</td>' +
          (A.tb.scenario === 'union' ? '<td>' + esc(x.motif) + '</td><td class="n">' + fmt(x.score_effectif) + '</td><td class="n">' + fmt(x.score_equite) + '</td>' : '') +
          inds.map(function (i) { var sc = x.score[i.id]; var bg = sc === null ? '' : 'background:rgba(192,57,43,' + (0.06 + 0.5 * sc / 100).toFixed(2) + ')'; return '<td class="n"><span class="cellscore" style="' + bg + '" title="Valeur brute : ' + esc(fmtBrut(x.brut[i.id])) + ' ' + esc(i.unite) + '">' + fmt(sc) + '</span></td>'; }).join('') +
          '<td class="n" title="' + esc(x.manquants.join(', ')) + '">' + (x.manquants.length || '') + '</td></tr>';
      }).join('');
    };
    corps();
    $('#filtre').oninput = function () { A.tb.filtre = this.value; corps(); };
    $$('#tab th.tri').forEach(function (th) { th.onclick = function () { if (A.tb.tri === th.dataset.t) A.tb.sens *= -1; else { A.tb.tri = th.dataset.t; A.tb.sens = 1; } corps(); }; });
    $$('#seg button').forEach(function (b) { b.onclick = function () { A.tb.scenario = b.dataset.s; rendreTableau(m, sim); }; });
    if ($('#refzd')) $('#refzd').onchange = function () { A.tb.refZD = this.value; rendreTableau(m, sim); };
    $('#csv').onclick = function () { exporterCSV(res, inds); };
    if (A.geo) brancherCarte(parNom, k);
  }

  function brancherCarte(parNom, k) {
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
        '<br>Score effectif : ' + fmt(l.score_effectif) + ' · équité : ' + fmt(l.score_equite) + (l.motif ? '<br>Motif : ' + esc(l.motif) : '') + (l.manquants.length ? '<br>Manquants : ' + esc(l.manquants.join(', ')) : '') : '<br>Pas de données');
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

  function exporterCSV(res, inds) {
    var sep = ';', q = function (v) { v = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var nb = function (v) { return v === null || v === undefined ? '' : String(Math.round(v * 1e6) / 1e6).replace('.', ','); };
    var tete = ['Région', 'District', 'Score effectif', 'Rang effectif', 'Classe effectif', 'Score équité', 'Rang équité', 'Classe équité', 'Écart réduit max', 'Rang union', 'Classe union', 'Motif']
      .concat(inds.map(function (i) { return 'Valeur ' + i.id; })).concat(inds.map(function (i) { return 'Score ' + i.id; })).concat(['Indicateurs manquants']);
    var lignes = res.lignes.map(function (l) {
      return [q(l.region), q(l.district), nb(l.score_effectif), l.rang_effectif || '', q(l.classe_effectif), nb(l.score_equite), l.rang_equite || '', q(l.classe_equite), nb(l.ecart_reduit_max), l.rang_union || '', q(l.classe_union), q(l.motif)]
        .concat(inds.map(function (i) { return nb(l.brut[i.id]); })).concat(inds.map(function (i) { return nb(l.score[i.id]); })).concat([q(l.manquants.join(' '))]).join(sep);
    });
    var blob = new Blob(['﻿' + tete.map(q).join(sep) + '\n' + lignes.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'classement_districts.csv'; document.body.appendChild(a); a.click(); a.remove();
  }


  // ------------------------------------------------------------------ 6. simulateur
  A.sim = null;
  var METH_GLOBALES = [['indicateur', 'Méthode arrêtée pour chaque indicateur'], ['percentile', 'Rang percentile (tous)'], ['minmax', 'Min-max (tous)'], ['zscore', 'Score z (tous)'], ['quantiles:4', 'Quartiles (tous)'], ['quantiles:5', 'Quintiles (tous)']];
  function initSim() {
    if (A.sim) return;
    var axes = {};
    A.etat.composantes.forEach(function (c, k) { axes[c.id] = [50, 20, 15, 15][k] || 10; });
    var choix = {};
    retenus().forEach(function (i) { choix[i.id] = true; });
    A.sim = { mode: 'top', n: 1, choix: choix, poids: 'composante', axes: axes, methode: 'indicateur', k: Number(A.etat.config.k_ecart_type) || 1, ouvertes: {} };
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
      else if (!i.methode) i.methode = 'percentile';
      return i;
    });
    [['poids_effectif', /^effectif$/i], ['poids_equite', /^(équité|equite)$/i]].forEach(function (sys) {
      var autre = sys[0] === 'poids_effectif' ? /^(équité|equite)$/i : /^effectif$/i;
      var elig = inds.filter(function (i) { return !autre.test(i.type); });
      if (!elig.length) elig = inds;
      inds.forEach(function (i) { i[sys[0]] = 0; });
      if (s.poids === 'egal') { elig.forEach(function (i) { i[sys[0]] = 100 / elig.length; }); return; }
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
      '<label class="champ"><span>Pondération</span><select id="sim-poids"><option value="composante"' + (s.poids === 'composante' ? ' selected' : '') + '>Par composante (poids ci-dessous répartis entre ses indicateurs)</option><option value="egal"' + (s.poids === 'egal' ? ' selected' : '') + '>Égale entre indicateurs</option></select></label>' +
      '<label class="champ"><span>Mode de classement</span><select id="sim-meth">' + METH_GLOBALES.map(function (x) { return '<option value="' + x[0] + '"' + (s.methode === x[0] ? ' selected' : '') + '>' + x[1] + '</option>'; }).join('') + '</select></label>' +
      '<label class="champ"><span>k (Priorité 1 si score ≥ moyenne + k × écart-type)</span><input type="number" step="0.1" id="sim-k" value="' + s.k + '"></label></div>' +
      (s.poids === 'composante' ? '<div class="grille g4">' + e.composantes.map(function (c) { return '<label class="champ"><span>Poids ' + esc(c.nom) + '</span><input type="number" min="0" data-sax="' + esc(c.id) + '" value="' + s.axes[c.id] + '"></label>'; }).join('') + '</div>' : '') +
      '<p class="small muted">Système orienté effectif : indicateurs « Effectif » et « Les deux » ; orienté équité : « Équité » et « Les deux » (si un système n\'a aucun indicateur, tous sont utilisés). Chaque système totalise 100.</p>' +
      (A.estAdmin ? '<div class="actions"><button class="btn primaire" id="sim-appliquer">Appliquer cette simulation au Google Sheet…</button></div>' : '') + '</div>';
    h += '<div id="sim-res"></div>';
    m.innerHTML = h;
    var refaire = function () { rendreSimulation(m); };
    $$('#sim-mode button').forEach(function (b) { b.onclick = function () { s.mode = b.dataset.m; refaire(); }; });
    if ($('#sim-n')) $('#sim-n').onchange = function () { s.n = Math.max(1, Math.round(Number(this.value) || 1)); refaire(); };
    if ($('#sim-copier')) $('#sim-copier').onclick = function () { var mm = s.mode; s.mode = 'top'; var ids = selectionSim(); s.mode = mm; s.choix = {}; ids.forEach(function (id) { s.choix[id] = true; }); refaire(); };
    if ($('#sim-vider')) $('#sim-vider').onclick = function () { s.choix = {}; refaire(); };
    $$('[data-sim]').forEach(function (cb) { cb.onchange = function () { if (cb.checked) s.choix[cb.dataset.sim] = true; else delete s.choix[cb.dataset.sim]; refaire(); }; });
    $$('[data-ouvrir]').forEach(function (b) { b.onclick = function () { s.ouvertes[b.dataset.ouvrir] = true; refaire(); }; });
    $$('.sim-filtre').forEach(function (f) { f.oninput = function () { var q = f.value.toLowerCase(); $$('tr[data-lib]', f.parentNode).forEach(function (tr) { tr.style.display = tr.dataset.lib.indexOf(q) >= 0 ? '' : 'none'; }); }; });
    $('#sim-poids').onchange = function () { s.poids = this.value; refaire(); };
    $('#sim-meth').onchange = function () { s.methode = this.value; refaire(); };
    $('#sim-k').onchange = function () { s.k = Number(this.value) || 1; refaire(); };
    $$('[data-sax]').forEach(function (x) { x.onchange = function () { s.axes[x.dataset.sax] = Number(x.value) || 0; refaire(); }; });
    var inds = indicateursSim();
    rendreTableau($('#sim-res'), { inds: inds, k: s.k });
    if ($('#sim-appliquer')) $('#sim-appliquer').onclick = function () { if (A.appliquerSimulation) A.appliquerSimulation(inds, s); };
  }

  // ------------------------------------------------------------------ enregistrement des vues et démarrage
  enregistrerVue('vote', { titre: 'Fiche de vote', num: 1, rendu: vueVote, suivi: function () { if (!document.querySelector('.voile')) vueVote($('#contenu')); } });
  enregistrerVue('resultats', { titre: 'Résultats', num: 2, rendu: vueResultats, suivi: function () { vueResultats($('#contenu')); } });
  enregistrerVue('methodes', { titre: 'Modes de classement', num: 3, rendu: vueMethodes });
  enregistrerVue('poids', { titre: 'Poids', num: 4, rendu: vuePoids, suivi: function () { vuePoids($('#contenu')); } });
  enregistrerVue('tableau', { titre: 'Tableau de bord', num: 5, rendu: vueTableau });
  enregistrerVue('simulation', { titre: 'Simulateur', num: 6, rendu: vueSimulation });

  function lireLien() {
    var p = new URLSearchParams(location.search);
    var api = p.get('api');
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
    chargerEtat().then(function () {
      majEntete();
      demarrerSuivi();
      if (!A.estAdmin && !Api.nom()) demanderNom(true).then(function () { aller(cible); });
      else aller(cible);
    }, function (e) {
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
  A.comp = comp; A.ind = ind; A.retenus = retenus; A.couleur = couleur; A.chargerEtat = chargerEtat; A.chargerDonnees = chargerDonnees;
  A.enregistrerVue = enregistrerVue; A.aller = aller; A.demarrer = demarrer; A.init = init; A.cartesMethodes = cartesMethodes; A.nomMethode = nomMethode;
  A.listeResultats = listeResultats; A.vueResultats = vueResultats; A.demarrerSuivi = demarrerSuivi; A.construireOnglets = construireOnglets;
  return A;
})();
