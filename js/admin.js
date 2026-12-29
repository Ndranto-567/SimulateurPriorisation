/*
 * admin.js — Volet de paramétrage, chargé uniquement par admin.html.
 * Connexion au Google Sheet, indicateurs et données par district, pilotage du vote,
 * indicateurs retenus, modes de classement, poids.
 */
(function (A) {
  'use strict';
  var esc = A.esc, $ = A.$, $$ = A.$$, fmt = A.fmt, toast = A.toast;
  var CLE = 'pev_admin_cle';
  function cle() { return Api.estDemo() ? 'demo' : (sessionStorage.getItem(CLE) || localStorage.getItem(CLE) || ''); }
  A.cleAdmin = cle;
  // Chaque enregistrement renvoie les versions des feuilles connues de la page : en cas de conflit (le Google Sheet a été
  // modifié entre-temps par quelqu'un d'autre ou à la main), on propose de recharger ou d'enregistrer quand même.
  function adm(action, params, btn) {
    var p = Object.assign({ cle: cle() }, params || {});
    if (A.versionsVue && p.versions_connues === undefined) p.versions_connues = A.versionsVue;
    return A.appel(action, p, btn).then(function (r) {
      majVersions(r);
      return r;
    }, function (e) {
      if (!e.conflit) throw e;
      return new Promise(function (ok, ko) {
        var d = e.conflit.derniere;
        A.modale('<h2>⚠ Conflit d\'écriture</h2><p>Le Google Sheet a été modifié <b>depuis l\'ouverture de cette page</b> (feuille ' + esc(e.conflit.feuilles.join(', ')) + '), par un autre administrateur ou directement dans le classeur. <b>Rien n\'a été enregistré.</b></p>' +
          (d ? '<p class="small">Dernière action enregistrée : <b>' + esc(d.action) + '</b> le ' + esc(d.horodatage) + (d.detail ? '<br><span class="muted">' + esc(d.detail) + '</span>' : '') + '</p>' : '') +
          '<ul class="small"><li><b>Recharger</b> : affiche la version à jour ; vos modifications non enregistrées sur cette page sont perdues.</li><li><b>Enregistrer quand même</b> : vos choix remplacent ceux de l\'autre personne sur les éléments que vous enregistrez.</li></ul>' +
          '<div class="actions" style="justify-content:flex-end"><button class="btn" id="cf-annuler">Annuler</button><button class="btn" id="cf-recharger">↻ Recharger</button><button class="btn danger" id="cf-forcer">Enregistrer quand même</button></div>', function (v, fermer) {
          $('#cf-annuler', v).onclick = function () { fermer(); }; // la suite (message de succès) n'est pas exécutée
          $('#cf-recharger', v).onclick = function () { fermer(); A.invaliderDonnees(); recharger(); };
          $('#cf-forcer', v).onclick = function () { fermer(); p.forcer = true; A.appel(action, p, btn).then(function (r) { majVersions(r); ok(r); }, ko); };
        });
      });
    });
  }
  // après un enregistrement réussi, les versions renvoyées deviennent la référence (vue courante et état mémorisé)
  function majVersions(r) {
    if (!r || !r.versions) return;
    A.versionsVue = JSON.parse(JSON.stringify(r.versions));
    if (A.etat) A.etat.versions = JSON.parse(JSON.stringify(r.versions));
  }
  // après le démarrage : préchargement des données en arrière-plan (les onglets s'ouvrent ensuite sans attente)
  A.apresDemarrage = function () { if (Api.url() && !Api.estDemo()) A.chargerDonnees(true).catch(function () { }); };
  function recharger(vue) { return A.chargerEtat().then(function () { A.invaliderDonnees(); A.aller(vue || A.vue); }); }

  // ---------------------------------------------------------------- 0. connexion
  function vueConnexion(m) {
    var url = Api.url();
    if (url && !A.etat) { A.chargerEtat().then(function () { vueConnexion(m); }, function (e) { A.etat = null; toast(e.message, 'erreur'); }); }
    var base = location.href.split('#')[0].split('?')[0].replace(/admin\.html$/, 'index.html');
    if (!/index\.html$/.test(base)) base = base.replace(/\/?$/, '/index.html');
    var public_ = localStorage.getItem('pev_url_publique') || (location.protocol === 'https:' ? base : '');
    var h = '<div class="carte"><h2>Connexion au Google Sheet</h2>' +
      '<ol class="etapes small"><li>Créez un Google Sheet, ouvrez <b>Extensions › Apps Script</b> et collez le fichier <code>Code.gs</code> fourni.</li>' +
      '<li>Lancez une fois la fonction <code>definirCleAdmin</code> (ou définissez la propriété <code>ADMIN_KEY</code>) : c\'est la clé administrateur.</li>' +
      '<li>Déployez en <b>Application Web</b> (exécuter en tant que : moi ; accès : tout le monde) et copiez l\'URL se terminant par <code>/exec</code>.</li>' +
      '<li>Collez l\'URL et la clé ci-dessous, puis initialisez le classeur.</li></ol>' +
      '<label class="champ"><span>URL de la Web App Apps Script</span><input type="url" id="api" placeholder="https://script.google.com/macros/s/…/exec" value="' + esc(url === 'demo' ? '' : url) + '"></label>' +
      '<label class="champ"><span>Clé administrateur</span><input type="password" id="cle" value="' + esc(Api.estDemo() ? '' : cle()) + '" autocomplete="off"></label>' +
      '<label class="switch small" style="margin-bottom:10px"><input type="checkbox" id="memo"' + (localStorage.getItem(CLE) ? ' checked' : '') + '> Mémoriser la clé sur cet appareil</label>' +
      '<div class="actions"><button class="btn primaire" id="tester">Se connecter et vérifier</button><button class="btn" id="demo">Mode démonstration (sans Google)</button></div>' +
      (A.cleFaible ? '<div class="bandeau danger small" style="margin-top:10px"><span class="ico">🔓</span><div><b>Clé administrateur trop faible</b> (moins de 16 caractères ou valeur par défaut). Changez-la : Apps Script › Paramètres du projet › Propriétés du script › ADMIN_KEY (ou relancez <code>definirCleAdmin</code>, qui génère une clé aléatoire de 24 caractères), puis reconnectez-vous ici.</div></div>' : '') +
      '<p class="small muted">Ne cochez « Mémoriser » que sur un ordinateur personnel. Sinon la clé est oubliée à la fermeture de l\'onglet. <a href="#" id="oublier-cle">Oublier la clé sur cet appareil</a></p>' +
      '<p class="small muted" style="margin-top:10px">Connexion actuelle : <b>' + (url ? (url === 'demo' ? 'démonstration (données dans ce navigateur)' : esc(url)) : 'aucune') + '</b></p></div>';
    if (url && A.etat) {
      h += '<div class="carte"><h2>Initialisation du classeur</h2>' + (A.etat.initialise ?
        '<div class="bandeau ok"><span class="ico">✅</span><div>Classeur initialisé : ' + A.etat.composantes.length + ' composantes, ' + A.etat.indicateurs.length + ' indicateurs.</div></div>' :
        '<div class="bandeau alerte"><span class="ico">⏳</span><div>Classeur vide : créez les feuilles et chargez les données de départ.</div></div>') +
        '<p class="small">Les <b>données de départ</b> sont celles du classeur <i>Donnees_Gavi_6.0_complet1.xlsx</i> (feuille « Indicateurs scénarios », 15/12/2026)  et « PEV districts » : 22 indicateurs répartis en 5 composantes (Vaccination, Surveillance, Logistique, Qualité des données, Gouvernance et financement) et leurs valeurs pour 115 districts (12 valeurs manquantes, laissées vides).</p>' +
        '<div class="actions"><button class="btn" id="init-vide">Créer / vérifier les feuilles</button><button class="btn primaire" id="init-seed">' + (A.etat.initialise ? 'Remplacer par les données de départ…' : 'Créer les feuilles et charger les données de départ') + '</button></div></div>';
      h += '<div class="carte"><h2>Traçabilité : données sources et calcul des indicateurs</h2>' +
        '<p class="small">Écrit dans le Google Sheet les <b>données sources</b> des 20 indicateurs de départ (doses DHIS2, cibles, zéro dose, cVDPV, rougeole, ECV, agrégats de dispersion, avec la cellule d\'origine du classeur Excel) et leur <b>recalcul par formules</b>. Six feuilles : ' +
        '<code>Sources_parametres</code>, <code>Sources_annuelles</code>, <code>Sources_districts</code>, <code>Calcul_indicateurs</code>, <code>Controle_sources</code> (comparaison avec Donnees) et <code>Methodes_sources</code> (formules expliquées). ' +
        'Les feuilles de l\'application ne sont pas modifiées. Relancer remplace ces six feuilles.</p>' +
        '<label class="switch small" style="margin:6px 0"><input type="checkbox" id="maj-ind" checked> Ajouter ou mettre à jour les indicateurs calculés depuis les sources : <b>Présence d\'appui des PTF</b> (Gouvernance et financement) et <b>Continuité : taux d\'abandon Penta1→Penta3 (recalcul DHIS2 - ECV)</b> (Vaccination) ; le taux d\'abandon actuel est renommé « (données administratives) ». Les autres indicateurs, poids et votes ne changent pas.</label>' +
        '<div class="actions"><button class="btn primaire" id="ecr-sources"' + (url === 'demo' ? ' disabled title="Nécessite le Google Sheet"' : '') + '>📑 Écrire les données sources et leur calcul</button></div><div id="sources-res"></div></div>';
      h += '<div class="carte"><h2>Lien et code QR des participants (téléphones, tablettes)</h2>' +
        '<label class="champ"><span>Adresse publique de la page participants (index.html hébergée, ex. GitHub Pages)</span><input type="url" id="pub" value="' + esc(public_) + '" placeholder="https://…/index.html"></label>' +
        '<div id="lien-zone"></div></div>';
      var urlC = Api.urlConfig(), ok_ = urlC && urlC === url;
      h += '<div class="carte"><h2>Connexion automatique des participants sur ordinateur (config.js)</h2>' +
        '<p class="small">Une page web ne peut pas « trouver » seule le Google Sheet : elle doit connaître l\'adresse de la Web App. Pour que les participants sur ordinateur soient connectés en ouvrant simplement la page, cette adresse est publiée avec le site dans un petit fichier <code>config.js</code>.</p>' +
        '<ol class="small"><li>Cliquez sur « Télécharger config.js » (il contient l\'URL de la connexion actuelle).</li><li>Sur GitHub, déposez-le à la racine du site (à côté de <code>index.html</code>), en remplaçant l\'ancien.</li><li>Attendez 1 à 2 minutes la mise à jour de GitHub Pages. Les participants ouvrent ensuite simplement la page.</li></ol>' +
        '<div class="bandeau ' + (ok_ ? 'ok' : 'alerte') + ' small"><span class="ico">' + (ok_ ? '✅' : 'ℹ️') + '</span><div>' + (ok_ ? 'Le config.js de ce site contient déjà cette adresse.' : urlC ? 'Le config.js de ce site contient une <b>autre</b> adresse : ' + esc(urlC) + '.' : 'Le config.js de ce site ne contient pas encore d\'adresse.') + '</div></div>' +
        '<div class="actions"><button class="btn primaire" id="dl-config"' + (url === 'demo' ? ' disabled' : '') + '>⬇ Télécharger config.js</button></div>' +
        '<p class="small muted">Le code QR ci-dessus reste le moyen le plus simple pour les téléphones et tablettes. Le lien et le QR contiennent toujours l\'adresse du Google Sheet : ils fonctionnent même si config.js n\'est pas publié sur le site. Un lien avec « ?api=… » reste prioritaire sur config.js. L\'URL de la Web App ne change pas quand vous redéployez une « Nouvelle version » : config.js n\'est à refaire que si vous créez un nouveau déploiement.</p></div>';
    }
    m.innerHTML = h;
    $('#tester').onclick = function () {
      var u = $('#api').value.trim(), k = $('#cle').value.trim();
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(u)) return toast('L\'URL doit être celle d\'une Web App Apps Script (https://script.google.com/…/exec).', 'erreur');
      Api.definirUrl(u);
      sessionStorage.setItem(CLE, k);
      if ($('#memo').checked) localStorage.setItem(CLE, k); else localStorage.removeItem(CLE);
      A.etat = null;
      adm('verifier', {}, this).then(function (r) { A.cleFaible = !!(r && r.cle_faible); toast('Connexion administrateur réussie.', 'ok'); return recharger('connexion'); }).then(function () { A.demarrerSuivi(); });
    };
    if ($('#dl-config')) $('#dl-config').onclick = function () {
      var txt = '/*\n * Configuration du site : adresse de la Web App Google Apps Script.\n * Généré par admin.html le ' + new Date().toLocaleString('fr-FR') + '. À déposer à la racine du site, à côté de index.html.\n */\nwindow.PEV_CONFIG = { api: ' + JSON.stringify(Api.url()) + ' };\n';
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/javascript' })); a.download = 'config.js'; document.body.appendChild(a); a.click(); a.remove();
      toast('config.js téléchargé : déposez-le à la racine du site sur GitHub.', 'ok');
    };
    if ($('#oublier-cle')) $('#oublier-cle').onclick = function (ev) { ev.preventDefault(); sessionStorage.removeItem(CLE); localStorage.removeItem(CLE); toast('Clé oubliée sur cet appareil.', 'ok'); vueConnexion(m); };
    $('#demo').onclick = function () { Api.definirUrl('demo'); A.etat = null; recharger('connexion').then(function () { A.demarrerSuivi(); }); };
    if ($('#init-vide')) $('#init-vide').onclick = function () { adm('initialiser', {}, this).then(function () { toast('Feuilles prêtes.', 'ok'); recharger(); }).catch(function () { }); };
    if ($('#ecr-sources')) $('#ecr-sources').onclick = function () {
      var bt = this;
      var charger = window.PEV_SOURCES ? Promise.resolve() : new Promise(function (ok, ko) {
        var sc = document.createElement('script'); sc.src = 'data/sources.js?v=' + encodeURIComponent(A.versionUI || '');
        sc.onload = ok; sc.onerror = function () { ko(new Error('Fichier data/sources.js introuvable : publiez-le avec le site.')); }; document.head.appendChild(sc);
      });
      charger.then(function () {
        if (!window.PEV_SOURCES) throw new Error('Données sources absentes (data/sources.js).');
        toast('Écriture des six feuilles en cours (environ 30 secondes)…', 'info');
        return adm('ecrireSources', { sources: window.PEV_SOURCES, maj_indicateurs: $('#maj-ind') ? $('#maj-ind').checked : false }, bt);
      }).then(function (r) {
        var c = r.controle || {}, ech = (r.echec || []).length, nb = function (x) { return (typeof x === 'number' && isFinite(x)) ? x : '?'; };
        $('#sources-res').innerHTML = '<div class="bandeau ' + (ech ? 'danger' : (c.differents ? 'alerte' : 'ok')) + ' small"><span class="ico">' + (ech ? '⚠️' : '✅') + '</span><div>' +
          (ech ? '<b>Formules refusées par Google dans : ' + esc(r.echec.join(', ')) + '.</b> Envoyez-moi une capture de la feuille concernée. ' : '<b>Six feuilles écrites</b> (' + r.lignes.annuelles + ' lignes district × année, ' + r.lignes.districts + ' districts). ') +
          (r.indicateurs ? 'Indicateurs : ' + esc(r.indicateurs.faits.join(', ')) + (r.indicateurs.renommes.length ? ' ; renommé : ' + esc(r.indicateurs.renommes.join(', ')) : '') + ' (' + r.indicateurs.valeurs + ' valeurs' + (r.indicateurs.districts_inconnus.length ? ', districts inconnus ignorés : ' + esc(r.indicateurs.districts_inconnus.join(', ')) : '') + '). ' : '') + 'Contrôle : <b>' + nb(c.ok) + '</b> valeurs identiques à Donnees, <b>' + nb(c.differents) + '</b> différentes, <b>' + nb(c.manquants) + '</b> manquantes (non imputées). Détail : feuille <code>Controle_sources</code>.</div></div>';
        toast('Données sources écrites.', 'ok'); if (r.indicateurs) A.chargerEtat().then(function () { A.invaliderDonnees(); });
      }, function (e) { toast(e.message, 'erreur'); });
    };
    if ($('#init-seed')) $('#init-seed').onclick = function () {
      var b = this;
      var go = function () {
        var seed = window.PEV_SEED ? Promise.resolve(window.PEV_SEED) : fetch('data/seed.json').then(function (r) { return r.json(); });
        seed.then(function (sd) {
          toast('Envoi des données de départ au Google Sheet (20 à 60 secondes)…');
          return adm('initialiser', { seed: sd, remplacer: true }, b);
        }, function () { throw new Error('Fichier des données de départ introuvable (data/seed.js).'); })
          .then(function () { toast('Données de départ chargées.', 'ok'); recharger(); })
          .catch(function (e) { toast(e.message, 'erreur'); });
      };
      if (A.etat.initialise) A.confirmer('Remplacer les données ?', '<p>Les composantes, indicateurs, districts et données seront <b>remplacés</b> par les données de départ. Les votes ne sont pas effacés.</p>', 'Remplacer', true).then(go);
      else go();
    };
    if ($('#pub')) {
      var majLien = function () {
        var p = $('#pub').value.trim();
        localStorage.setItem('pev_url_publique', p);
        var z = $('#lien-zone');
        if (Api.estDemo()) { z.innerHTML = '<div class="bandeau info small"><span class="ico">ℹ️</span><div>En mode démonstration, ouvrez <a href="index.html" target="_blank">index.html</a> dans un autre onglet de ce navigateur pour voter.</div></div>'; return; }
        if (!/^https:\/\//.test(p)) { z.innerHTML = '<p class="small muted">Saisissez l\'adresse https de la page participants pour générer le lien et le code QR.</p>'; return; }
        // lien toujours complet (adresse du Google Sheet incluse) : le config.js de cet ordinateur n'est pas forcément publié sur le site
        var court = false;
        var codeQ = A.etat && A.etat.config.code_atelier_actif && Api.code() ? 'code=' + encodeURIComponent(Api.code()) : '';
        var lien = court ? p + (codeQ ? (p.indexOf('?') >= 0 ? '&' : '?') + codeQ : '') :
          p + (p.indexOf('?') >= 0 ? '&' : '?') + 'api=' + encodeURIComponent(Api.url()) + (codeQ ? '&' + codeQ : '');
        var qr = '', img = '';
        try { var q = qrcode(0, 'M'); q.addData(lien); q.make(); img = q.createDataURL(8, 2); qr = '<div class="qr"><img alt="Code QR du lien" src="' + img + '"></div>'; } catch (e) { qr = '<p class="small muted">Code QR indisponible (lien trop long).</p>'; }
        z.innerHTML = '<p class="small"><b>Code QR pour les téléphones et tablettes</b> et lien à transmettre aux participants (ils ne contiennent pas la clé administrateur) :</p><code class="lien">' + esc(lien) + '</code>' +
          (A.etat && A.etat.config.code_atelier_actif && !Api.code() ? '<div class="bandeau alerte small"><span class="ico">🔑</span><div>Un code d\'atelier est actif mais n\'est pas connu sur cet appareil : le lien et le QR ne l\'incluent pas. Ressaisissez-le dans Pilotage, ou donnez-le oralement aux participants.</div></div>' : '') + (court ? '<p class="small muted">Lien court : l\'adresse de la Web App est lue dans le config.js du site, le QR est donc plus simple à scanner.</p>' : '') +
          '<div class="actions" style="margin:10px 0"><button class="btn" id="copier">📋 Copier</button><a class="btn" href="' + esc(lien) + '" target="_blank" rel="noopener">Ouvrir</a>' +
          (img ? '<button class="btn" id="qr-grand">🔳 QR en plein écran</button><a class="btn" id="qr-dl" download="QR-participants.png" href="' + img + '">⬇ Image du QR</a>' : '') +
          '<button class="btn" id="enr-lien">Enregistrer dans le Google Sheet</button></div>' + qr;
        if (img) $('#qr-grand').onclick = function () {
          A.modale('<h2 style="text-align:center">Scannez pour participer</h2><div style="text-align:center"><img alt="Code QR du lien" src="' + img + '" style="width:min(100%,62vh);max-width:100%;height:auto;image-rendering:pixelated"></div>' +
            (codeQ ? '<p style="text-align:center;font-size:1.3em">Code d\'atelier : <b>' + esc(Api.code()) + '</b></p>' : '') +
            '<p class="small muted" style="text-align:center;word-break:break-all">' + esc(lien) + '</p><div class="actions" style="justify-content:center"><button class="btn" data-fermer>Fermer</button></div>', function () {});
        };
        $('#copier').onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(lien) : Promise.reject()).then(function () { toast('Lien copié.', 'ok'); }, function () { toast('Copie impossible : sélectionnez le lien.', 'erreur'); }); };
        $('#enr-lien').onclick = function () { adm('sauverConfig', { config: { lien_utilisateur: lien } }, this).then(function () { toast('Lien enregistré (feuille Config).', 'ok'); }); };
      };
      $('#pub').oninput = majLien; majLien();
    }
  }

  // ---------------------------------------------------------------- 1. indicateurs et données
  function vueIndicateurs(m) {
    var e = A.etat;
    m.innerHTML = '<div class="carte center muted"><span class="spin"></span> Chargement des données…</div>';
    A.chargerDonnees(true).then(function (d) {
      var compte = {}, manq = {};
      d.valeurs.forEach(function (v) { compte[v[1]] = (compte[v[1]] || 0) + 1; if (v[2] === null) manq[v[1]] = (manq[v[1]] || 0) + 1; });
      var comps = e.composantes.map(function (c) { return Object.assign({}, c); });
      var inds = e.indicateurs.map(function (i) { return Object.assign({}, i); });
      var modifie = false;
      var rendre = function () {
        var h = '<div class="carte"><h2>Composantes</h2><div class="table-wrap"><table class="t"><thead><tr><th>Code</th><th>Nom affiché</th><th>Couleur</th><th></th></tr></thead><tbody>' +
          comps.map(function (c, k) { return '<tr><td><input type="text" data-cc="' + k + '" data-f="id" value="' + esc(c.id) + '"></td><td><input type="text" data-cc="' + k + '" data-f="nom" value="' + esc(c.nom) + '"></td><td><input type="color" data-cc="' + k + '" data-f="couleur" value="' + esc(c.couleur || '#1b6ca8') + '"></td><td><button class="btn petit danger" data-supc="' + k + '">Supprimer</button></td></tr>'; }).join('') +
          '</tbody></table></div><div class="actions" style="margin-top:8px"><button class="btn petit" id="aj-c">+ Composante</button><button class="btn primaire petit" id="enr-c">Enregistrer les composantes</button></div>' + (modifie ? '<p class="small" style="color:var(--alerte)">⚠ Modifications non enregistrées dans le Google Sheet : cliquez sur « Enregistrer ».</p>' : '') + '</div>';
        h += '<div class="carte"><h2>Indicateurs (' + inds.length + ')</h2><p class="small muted">Code unique, composante, libellé, orientation (Effectif / Équité / Les deux), unité, sens (+ : plus la valeur est élevée, plus le district est prioritaire ; − : l\'inverse) et source. Un indicateur inactif n\'est pas proposé au vote.</p>' +
          '<div class="table-wrap"><table class="t"><thead><tr><th>Code</th><th>Composante</th><th class="wrap">Libellé</th><th>Orientation</th><th>Unité</th><th>Sens</th><th class="wrap">Source</th><th>Actif</th><th class="n">Valeurs</th><th></th></tr></thead><tbody>' +
          inds.map(function (i, k) {
            return '<tr><td><input type="text" data-ii="' + k + '" data-f="id" value="' + esc(i.id) + '" style="width:70px"></td>' +
              '<td><select data-ii="' + k + '" data-f="composante">' + comps.map(function (c) { return '<option' + (c.id === i.composante ? ' selected' : '') + ' value="' + esc(c.id) + '">' + esc(c.nom) + '</option>'; }).join('') + '</select></td>' +
              '<td class="wrap"><input type="text" data-ii="' + k + '" data-f="libelle" value="' + esc(i.libelle) + '" title="' + esc(i.libelle) + '" style="min-width:280px"></td>' +
              '<td><select data-ii="' + k + '" data-f="type">' + ['Effectif', 'Équité', 'Les deux', ''].map(function (t) { return '<option' + (t === i.type ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></td>' +
              '<td><input type="text" data-ii="' + k + '" data-f="unite" value="' + esc(i.unite) + '" style="width:130px"></td>' +
              '<td><button type="button" class="btn petit sens-btn" data-sens="' + k + '" title="Cliquer pour inverser le sens" style="white-space:nowrap;font-weight:600;' + (i.sens === '-' ? 'color:#b5541c;border-color:#b5541c' : 'color:#2f7d4f;border-color:#2f7d4f') + '">' + (i.sens === '-' ? '<span style="font-size:1.25em">↓</span> faible = prioritaire' : '<span style="font-size:1.25em">↑</span> élevé = prioritaire') + '</button></td>' +
              '<td class="wrap"><input type="text" data-ii="' + k + '" data-f="source" value="' + esc(i.source) + '" style="min-width:220px"></td>' +
              '<td class="center"><input type="checkbox" data-ii="' + k + '" data-f="actif"' + (i.actif ? ' checked' : '') + '></td>' +
              '<td class="n">' + (compte[i.id] || 0) + (manq[i.id] ? ' <span class="etiq rouge" title="valeurs manquantes">' + manq[i.id] + ' vides</span>' : '') + '</td>' +
              '<td><button class="btn petit danger" data-supi="' + k + '">✕</button></td></tr>';
          }).join('') + '</tbody></table></div>' +
          '<div class="actions" style="margin-top:10px"><button class="btn petit" id="aj-i">+ Indicateur</button><button class="btn primaire" id="enr-i">Enregistrer composantes et indicateurs</button></div>' +
          '<details style="margin-top:12px"><summary><b>Ajouter beaucoup d\'indicateurs d\'un coup</b></summary><p class="small muted">Collez une ligne par indicateur, colonnes séparées par une tabulation (copie d\'Excel) ou un point-virgule : ' +
          '<b>Code ; Composante ; Libellé ; Orientation (Effectif, Équité ou Les deux) ; Unité ; Sens (+ ou −) ; Source</b>. Seuls les trois premiers sont obligatoires. Une composante inconnue est créée ; un code existant est mis à jour. ' +
          'Pensez ensuite à « Enregistrer », puis à importer les valeurs par district ci-dessous.</p><textarea id="masse-txt" placeholder="I21&#9;Vaccination&#9;Nb d\'enfants non vaccinés VPI1&#9;Effectif&#9;enfants&#9;+&#9;DHIS2 2025"></textarea>' +
          '<div class="actions" style="margin-top:8px"><button class="btn" id="masse-go">Ajouter au tableau</button></div></details></div>';
        h += '<div class="carte"><h2>Données par district</h2><p class="small muted">Deux formats, copiés depuis Excel ou Google Sheets (tabulation ou point-virgule ; virgule décimale acceptée) :<br>• <b>un indicateur</b> : deux colonnes <b>District</b> et <b>Valeur</b>, pour l\'indicateur choisi dans la liste ;<br>• <b>plusieurs indicateurs</b> : un tableau dont la 1<sup>re</sup> ligne est <b>District</b> suivi des <b>codes</b> des indicateurs (ex. District, I21, I22, …), une ligne par district (la liste est alors ignorée) ; le fichier produit par « Exporter » peut être réimporté tel quel. ' +
          'Une colonne <b>Région</b> peut être ajoutée (elle aide à départager les noms proches). Une cellule vide = donnée manquante (jamais imputée). Les valeurs existantes des indicateurs importés sont <b>remplacées</b>. Districts connus : ' + d.districts.length + '.<br>' +
          '<b>Noms de districts :</b> les écritures qui ne diffèrent que par les accents, majuscules, tirets, espaces ou chiffres romains (Antsirabe 1 = Antsirabe I) sont reconnues automatiquement ; les autres (Toliara, Tuléar, Amboasary Sud, fautes de frappe, noms incomplets) sont <b>proposées</b> et ne sont associées qu\'après votre accord, puis mémorisées (' + (d.alias_districts || []).length + ' correspondance(s) déjà validée(s)).</p>' +
          '<div class="grille g2"><div><label class="champ"><span>Indicateur</span><select id="imp-ind">' + e.indicateurs.map(function (i) { return '<option value="' + esc(i.id) + '">' + esc(i.id + ' – ' + i.libelle) + '</option>'; }).join('') + '</select></label>' +
          '<label class="champ"><span>Période / année (facultatif)</span><input type="text" id="imp-per" placeholder="ex. 2022-2026"></label>' +
          '<label class="champ"><span>Source (facultatif)</span><input type="text" id="imp-src" placeholder="ex. DHIS2, extraction du 10/12/2026"></label></div>' +
          '<div><label class="champ"><span>Données collées</span><textarea id="imp-txt" placeholder="Ambalavao&#9;689,78&#10;Ambanja&#9;512"></textarea></label></div></div>' +
          '<div class="actions"><button class="btn" id="imp-ver">Vérifier</button><button class="btn primaire" id="imp-go" disabled>Importer</button><button class="btn" id="exp">⬇ Exporter toutes les données (CSV)</button></div><div id="imp-res" style="margin-top:10px"></div></div>';
        h += '<div class="carte" id="carte-json"><h2>Sauvegarde et transfert des données (fichier JSON)</h2><p class="small muted">Un seul fichier contient les composantes, les indicateurs, les districts, toutes les valeurs, le paramétrage officiel (retenus, modes, poids) et les paramétrages enregistrés. ' +
          'Il sert de <b>sauvegarde</b> avant une modification importante, ou à <b>transférer</b> les données vers un autre Google Sheet. À l\'import, un aperçu montre ce qui va changer et vous choisissez les parties à reprendre ; rien n\'est supprimé (un indicateur ou un paramétrage absent du fichier est conservé).</p>' +
          '<div class="actions"><button class="btn primaire" id="json-exp">⬇ Exporter les données (JSON)</button><label class="btn" style="cursor:pointer">⬆ Importer des données (JSON)<input type="file" id="json-imp" accept=".json,application/json" hidden></label></div></div>';
        m.innerHTML = h;
        brancher();
      };
      var brancher = function () {
        $$('[data-cc]', m).forEach(function (x) { x.oninput = function () { var c = comps[x.dataset.cc]; if (x.dataset.f === 'id') { var anc = c.id; inds.forEach(function (i) { if (i.composante === anc) i.composante = x.value; }); } c[x.dataset.f] = x.value; modifie = true; }; });
        $$('[data-ii]', m).forEach(function (x) { x.onchange = x.oninput = function () { inds[x.dataset.ii][x.dataset.f] = x.type === 'checkbox' ? x.checked : x.value; }; });
        $$('[data-sens]', m).forEach(function (b) { b.onclick = function () { var i = inds[b.dataset.sens]; i.sens = i.sens === '-' ? '+' : '-'; modifie = true; rendre(); toast('Sens de ' + i.id + ' inversé : cliquez sur « Enregistrer » pour le garder.', 'ok'); }; });
    $$('[data-supc]', m).forEach(function (b) { b.onclick = function () { var c = comps[b.dataset.supc]; if (inds.some(function (i) { return i.composante === c.id; })) return toast('Composante utilisée par des indicateurs.', 'erreur'); comps.splice(b.dataset.supc, 1); rendre(); }; });
        $$('[data-supi]', m).forEach(function (b) { b.onclick = function () { inds.splice(b.dataset.supi, 1); rendre(); }; });
        $('#aj-c').onclick = function () {
          var n = 1, id = 'Composante ' + (comps.length + 1);
          while (comps.some(function (c) { return c.id === id; })) id = 'Composante ' + (comps.length + 1) + '-' + (++n);
          comps.push({ id: id, nom: id, couleur: '#5b6b2f' }); modifie = true; rendre();
          var x = $('[data-cc="' + (comps.length - 1) + '"][data-f="nom"]'); if (x) { x.focus(); x.select(); }
          toast('Composante ajoutée : renommez-la, puis cliquez sur « Enregistrer les composantes ».', 'ok');
        };
        $('#enr-c').onclick = function () { $('#enr-i').click(); };
        $('#aj-i').onclick = function () { var n = inds.length + 1; var id; do { id = 'I' + (n < 10 ? '0' : '') + n; n++; } while (inds.some(function (i) { return i.id === id; })); inds.push({ id: id, composante: comps[0] ? comps[0].id : '', libelle: '', type: '', unite: '', sens: '+', source: '', actif: true }); rendre(); };
        $('#masse-go').onclick = function () {
          var n = 0, err = [], couleurs = ['#1b6ca8', '#b5541c', '#2f7d4f', '#7a4fa0', '#a8326e', '#5b6b2f', '#0f7c8c', '#8c6d0f'];
          $('#masse-txt').value.split(/\r?\n/).forEach(function (l, k) {
            if (!l.trim()) return;
            var p = l.split(/\t|;/).map(function (x) { return x.trim(); });
            if (/^code$/i.test(p[0])) return;
            if (!p[0] || !p[1] || !p[2]) { err.push('ligne ' + (k + 1)); return; }
            if (!comps.some(function (c) { return c.id === p[1]; })) comps.push({ id: p[1], nom: p[1], couleur: couleurs[comps.length % couleurs.length] });
            var t = (p[3] || '').toLowerCase(), type = /deux/.test(t) ? 'Les deux' : /^é|^eq|^éq/.test(t) ? 'Équité' : /^eff/.test(t) ? 'Effectif' : '';
            var o = { id: p[0], composante: p[1], libelle: p[2], type: type, unite: p[4] || '', sens: /^[-−]/.test(p[5] || '') ? '-' : '+', source: p[6] || '', actif: true };
            var ex = inds.filter(function (i) { return i.id === o.id; })[0];
            if (ex) Object.assign(ex, o); else inds.push(o);
            n++;
          });
          rendre();
          toast(n + ' indicateur(s) ajouté(s) ou mis à jour' + (err.length ? ' ; lignes ignorées (code, composante ou libellé manquant) : ' + err.join(', ') : '') + '. Cliquez sur « Enregistrer ».', err.length ? 'erreur' : 'ok');
        };
        $('#enr-i').onclick = function () {
          var vusC = {}, pbC = '';
          comps.forEach(function (c) { c.id = String(c.id || '').trim(); c.nom = String(c.nom || '').trim() || c.id; if (!c.id) pbC = 'Une composante n\'a pas de code.'; else if (vusC[c.id]) pbC = 'Code de composante en double : « ' + c.id + ' ».'; vusC[c.id] = 1; });
          if (pbC) return toast(pbC, 'erreur');
          var orph = inds.filter(function (i) { return !vusC[i.composante]; }).map(function (i) { return i.id; });
          if (orph.length) return toast('Indicateurs rattachés à une composante inexistante : ' + orph.join(', ') + '. Choisissez leur composante dans le tableau.', 'erreur');
          var payload = inds.map(function (i) { return { id: i.id, composante: i.composante, libelle: i.libelle, type: i.type, unite: i.unite, sens: i.sens, source: i.source, actif: !!i.actif }; });
          adm('sauverIndicateurs', { composantes: comps, indicateurs: payload }, this).then(function () { toast('Enregistré dans le Google Sheet.', 'ok'); recharger(); });
        };
        var lignes = null, codesImp = [], aliasImp = [], choixNoms = {};
        $('#imp-ver').onclick = function () {
          var ixN = Logic.Noms.index(d.districts, d.alias_districts || []);
          var codes = {}; e.indicateurs.forEach(function (i) { codes[i.id.toLowerCase()] = i.id; });
          var rows = $('#imp-txt').value.split(/\r?\n/).filter(function (l) { return l.trim(); }).map(function (l) { return l.split(/\t|;/).map(function (x) { return x.trim().replace(/^"(.*)"$/, '$1'); }); });
          var ok = [], aConfirmer = [], invalides = [], codesInc = [], surs = [];
          // en-tête : colonnes « Région » (facultative) et « District » à n'importe quelle position
          var h0 = rows.length ? rows[0] : [], iD = -1, iR = -1;
          h0.forEach(function (c, j) { if (iD < 0 && /^district/i.test(c)) iD = j; else if (iR < 0 && /^r[ée]gion/i.test(c)) iR = j; });
          var entete = iD >= 0;
          var large = entete && h0.some(function (c, j) { return j !== iD && j !== iR && codes[c.toLowerCase()]; });
          var cols; // index de colonne → code indicateur
          if (large) {
            cols = h0.map(function (c, j) { if (j === iD || j === iR || !c) return null; var v = codes[c.toLowerCase()]; if (!v) codesInc.push(c); return v || null; });
          } else {
            if (!entete) { iD = 0; iR = -1; }
            cols = h0.map(function () { return null; });
            var iV = 0; while (iV === iD || iV === iR) iV++;
            if (!entete) cols = [null, $('#imp-ind').value]; else cols[iV] = $('#imp-ind').value;
          }
          if (entete) rows = rows.slice(1);
          codesImp = cols.filter(Boolean);
          aliasImp = [];
          var vusSaisis = {};
          rows.forEach(function (p) {
            var saisi = p[iD] || '', reg = iR >= 0 ? p[iR] : '';
            var r = Logic.Noms.rapprocher(ixN, saisi, reg), kc = Logic.Noms.cle(saisi), vrai = null;
            if (r.niveau === 'exact' || r.niveau === 'sur' || r.niveau === 'alias') { vrai = r.district; if (r.niveau !== 'exact') surs.push([saisi, r.district, r.niveau]); }
            else if (choixNoms[kc] === '__ignorer__') return;
            else if (choixNoms[kc]) { vrai = choixNoms[kc]; aliasImp.push([saisi, vrai]); }
            else { if (!vusSaisis[kc]) aConfirmer.push({ saisi: saisi, region: reg, r: r }); vusSaisis[kc] = 1; return; }
            cols.forEach(function (id, j) {
              if (!id) return;
              var brut = (p[j] || '').replace(/\s/g, '').replace(',', '.');
              if (brut === '') { ok.push([vrai, id, null]); return; }
              var v = Number(brut);
              if (!isFinite(v)) { invalides.push(vrai + ' / ' + id + ' : « ' + p[j] + ' »'); return; }
              ok.push([vrai, id, v]);
            });
          });
          var vus = {}, dvus = {}, doublons = [];
          ok.forEach(function (x) { var k = x[0] + '|' + x[1]; if (vus[k]) doublons.push(x[0]); vus[k] = 1; dvus[x[0]] = 1; });
          var absents = d.districts.filter(function (x) { return !dvus[x.district]; }).map(function (x) { return x.district; });
          lignes = (aConfirmer.length || invalides.length || doublons.length || codesInc.length || !ok.length) ? null : ok;
          $('#imp-go').disabled = !lignes;
          var tous = d.districts.map(function (x) { return x.district; }).sort(function (a, b) { return a.localeCompare(b, 'fr'); });
          var tabConf = aConfirmer.length ? '<div class="carte" style="margin-top:8px"><h4 style="margin-top:0">Noms de districts à confirmer (' + aConfirmer.length + ')</h4>' +
            '<p class="small muted">Aucun nom n\'est associé sans votre accord. Choisissez le district correspondant (★ = suggestion) ou « Ignorer ». Les choix validés sont mémorisés dans la feuille « Alias_districts » et reconnus automatiquement aux prochains imports.</p>' +
            '<div class="actions" style="margin-bottom:6px"><button class="btn petit" id="noms-sugg">Accepter toutes les suggestions ★</button></div>' +
            '<div class="table-wrap" style="max-height:360px"><table class="t"><thead><tr><th>Nom saisi</th><th>Région saisie</th><th>District correspondant</th><th>Motif</th></tr></thead><tbody>' +
            aConfirmer.map(function (x, n) {
              var sug = x.r.district ? [x.r.district].concat(x.r.autres || []) : [];
              return '<tr><td><b>' + esc(x.saisi) + '</b></td><td>' + esc(x.region) + '</td><td><select data-nom="' + n + '"><option value="">— à choisir —</option>' +
                sug.map(function (s2) { return '<option value="' + esc(s2) + '">★ ' + esc(s2) + '</option>'; }).join('') +
                '<option value="__ignorer__">Ignorer cette ligne</option><optgroup label="Tous les districts">' + tous.map(function (t) { return '<option value="' + esc(t) + '">' + esc(t) + '</option>'; }).join('') + '</optgroup></select></td>' +
                '<td class="small muted">' + esc(x.r.niveau === 'aucun' ? 'aucun district proche' : x.r.raison || '') + '</td></tr>';
            }).join('') + '</tbody></table></div></div>' : '';
          $('#imp-res').innerHTML = '<div class="bandeau ' + (lignes ? 'ok' : 'danger') + ' small"><span class="ico">' + (lignes ? '✅' : '⚠️') + '</span><div>' +
            (large ? 'Tableau à plusieurs indicateurs : ' + esc(codesImp.join(', ')) + '.<br>' : 'Indicateur ' + esc(codesImp[0]) + '.<br>') +
            ok.length + ' valeur(s) reconnue(s) dont ' + ok.filter(function (x) { return x[2] === null; }).length + ' vide(s).' +
            (surs.length ? '<br>' + surs.length + ' nom(s) reconnu(s) automatiquement malgré une écriture différente <details style="display:inline"><summary class="small">voir</summary>' + esc(surs.map(function (x) { return x[0] + ' → ' + x[1] + (x[2] === 'alias' ? ' (déjà validé)' : ''); }).join(' ; ')) + '</details>' : '') +
            (aliasImp.length ? '<br>' + aliasImp.length + ' correspondance(s) choisie(s) par vous, mémorisée(s) à l\'import.' : '') +
            (aConfirmer.length ? '<br><b>' + aConfirmer.length + ' nom(s) de district à confirmer</b> (tableau ci-dessous).' : '') +
            (codesInc.length ? '<br><b>Codes d\'indicateurs inconnus</b> (créez-les d\'abord dans le tableau des indicateurs) : ' + esc(codesInc.join(', ')) : '') +
            (invalides.length ? '<br><b>Valeurs non numériques</b> : ' + esc(invalides.slice(0, 20).join(' ; ')) + (invalides.length > 20 ? '…' : '') : '') +
            (doublons.length ? '<br><b>Districts en double</b> (deux lignes désignent le même district) : ' + esc(doublons.join(', ')) : '') +
            (absents.length ? '<br>Districts sans ligne (resteront manquants) : ' + absents.length + (absents.length <= 15 ? ' (' + esc(absents.join(', ')) + ')' : '') : '') + '</div></div>' + tabConf;
          var verifier = $('#imp-ver').onclick;
          $$('[data-nom]').forEach(function (sel) {
            sel.onchange = function () { var x = aConfirmer[Number(sel.dataset.nom)]; if (sel.value) choixNoms[Logic.Noms.cle(x.saisi)] = sel.value; verifier(); };
          });
          if ($('#noms-sugg')) $('#noms-sugg').onclick = function () {
            var n = 0; aConfirmer.forEach(function (x) { if (x.r.district) { choixNoms[Logic.Noms.cle(x.saisi)] = x.r.district; n++; } });
            if (!n) return toast('Aucune suggestion disponible : choisissez les districts dans la liste.', 'erreur');
            verifier();
          };
        };
        $('#imp-txt').addEventListener('input', function () { lignes = null; $('#imp-go').disabled = true; });
        $('#imp-go').onclick = function () {
          if (!lignes) return;
          A.confirmer('Importer les données', '<p>Les valeurs de <b>' + esc(codesImp.join(', ')) + '</b> seront remplacées par ' + lignes.length + ' valeur(s).</p>' +
            (aliasImp.length ? '<p class="small">' + aliasImp.length + ' correspondance(s) de noms validée(s) seront mémorisées : ' + esc(aliasImp.map(function (x) { return x[0] + ' → ' + x[1]; }).join(' ; ')) + '</p>' : ''), 'Importer').then(function () {
            adm('importerDonnees', { valeurs: lignes, remplacer_indicateurs: codesImp, periode: $('#imp-per').value, source: $('#imp-src').value, alias: aliasImp }, $('#imp-go'))
              .then(function () { toast('Données importées.', 'ok'); choixNoms = {}; recharger(); });
          });
        };
        $('#json-exp').onclick = function () {
          var obj = {
            type: 'donnees-priorisation-pev', format: 1, version_app: A.versionUI || '', exporte_le: new Date().toISOString(),
            atelier: (e.config && e.config.titre) || '', config: { k_ecart_type: e.config ? e.config.k_ecart_type : '' },
            composantes: e.composantes.map(function (c) { return { id: c.id, nom: c.nom, couleur: c.couleur }; }),
            indicateurs: e.indicateurs.map(function (i) { return { id: i.id, composante: i.composante, libelle: i.libelle, type: i.type, unite: i.unite, sens: i.sens, source: i.source, actif: !!i.actif,
              retenu: !!i.retenu, methode: i.methode, parametre: i.parametre, poids_effectif: i.poids_effectif, poids_equite: i.poids_equite }; }),
            districts: d.districts, alias_districts: d.alias_districts || [], valeurs: d.valeurs,
            parametrages: (d.parametrages || []).map(function (p) { return { nom: p.nom, auteur: p.auteur, horodatage: p.horodatage, description: p.description, contenu: p.contenu }; })
          };
          var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: 'application/json' }));
          a.download = 'donnees_priorisation_' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); a.remove();
          toast('Fichier exporté : ' + obj.indicateurs.length + ' indicateurs, ' + obj.valeurs.length + ' valeurs, ' + obj.parametrages.length + ' paramétrage(s).', 'ok');
        };
        $('#json-imp').onchange = function () {
          var f = this.files && this.files[0], inp = this; if (!f) return;
          var rd = new FileReader();
          rd.onload = function () {
            inp.value = '';
            var sv; try { sv = JSON.parse(rd.result); } catch (x) { sv = null; }
            if (!sv || sv.type !== 'donnees-priorisation-pev') return toast('Fichier non reconnu : choisissez un fichier « données » exporté par cette application (bouton « Exporter les données (JSON) »).', 'erreur');
            apercuImportJson(sv, f.name);
          };
          rd.readAsText(f);
        };
        var apercuImportJson = function (sv, nomFichier) {
          var actuels = {}; e.indicateurs.forEach(function (i) { actuels[i.id] = i; });
          var CH = ['composante', 'libelle', 'type', 'unite', 'sens', 'source'];
          var nouv = [], modif = [];
          (sv.indicateurs || []).forEach(function (i) {
            var a = actuels[i.id]; if (!a) { nouv.push(i.id); return; }
            if (CH.some(function (k) { return String(a[k] || '') !== String(i[k] || ''); }) || !!a.actif !== (i.actif !== false)) modif.push(i.id);
          });
          var compsN = (sv.composantes || []).filter(function (c) { return !e.composantes.some(function (x) { return x.id === c.id; }); }).map(function (c) { return c.id; });
          // noms de districts : seuls les rapprochements sûrs (exact, accents/majuscules/tirets, correspondance déjà validée) sont repris
          var ixN = Logic.Noms.index(d.districts, d.alias_districts || []), corr = {}, nonReconnus = [], vus = {};
          var regionDe = {}; (sv.districts || []).forEach(function (x) { regionDe[x.district] = x.region; });
          (sv.valeurs || []).forEach(function (v) {
            if (vus[v[0]]) return; vus[v[0]] = 1;
            var r = Logic.Noms.rapprocher(ixN, v[0], regionDe[v[0]]);
            if (r.district && (r.niveau === 'exact' || r.niveau === 'sur' || r.niveau === 'alias')) corr[v[0]] = r.district; else nonReconnus.push(v[0]);
          });
          var cour = {}; d.valeurs.forEach(function (v) { cour[v[0] + '|' + v[1]] = v[2]; });
          var connuApres = {}; e.indicateurs.forEach(function (i) { connuApres[i.id] = 1; });
          var nb = { modifiees: 0, nouvelles: 0, identiques: 0, ignorees: 0, sansInd: 0 }, indsChanges = {};
          (sv.valeurs || []).forEach(function (v) {
            var di = corr[v[0]]; if (!di) { nb.ignorees++; return; }
            if (!connuApres[v[1]]) { nb.sansInd++; return; }
            var k = di + '|' + v[1], x = v[2] === undefined ? null : v[2];
            if (!(k in cour)) { nb.nouvelles++; indsChanges[v[1]] = 1; }
            else if (String(cour[k]) !== String(x)) { nb.modifiees++; indsChanges[v[1]] = 1; }
            else nb.identiques++;
          });
          var parN = (sv.parametrages || []).filter(function (p) { return p.nom && !(d.parametrages || []).some(function (q) { return q.nom.toLowerCase() === String(p.nom).toLowerCase(); }); });
          var retF = (sv.indicateurs || []).filter(function (i) { return i.retenu; }).map(function (i) { return i.id; });
          var retA = e.indicateurs.filter(function (i) { return i.retenu; }).map(function (i) { return i.id; });
          var liste = function (t) { return t.length ? ' : ' + esc(t.slice(0, 12).join(', ')) + (t.length > 12 ? '…' : '') : ''; };
          var html = '<h2>Importer « ' + esc(nomFichier) + ' »</h2><p class="small muted">Exporté le ' + esc(String(sv.exporte_le || '?').slice(0, 16).replace('T', ' ')) + (sv.atelier ? ' depuis « ' + esc(sv.atelier) + ' »' : '') + '. Cochez les parties à reprendre dans le Google Sheet.</p>' +
            '<label class="champ-case"><input type="checkbox" id="ij-ind"' + (nouv.length || modif.length || compsN.length ? ' checked' : '') + '> <b>Composantes et indicateurs</b> : ' + nouv.length + ' nouveau(x)' + liste(nouv) + ', ' + modif.length + ' description(s) modifiée(s)' + liste(modif) + (compsN.length ? ', ' + compsN.length + ' composante(s) nouvelle(s)' + liste(compsN) : '') + '. <span class="muted">Le paramétrage officiel des indicateurs existants n\'est pas touché.</span></label>' +
            '<label class="champ-case"><input type="checkbox" id="ij-val"' + (nb.modifiees || nb.nouvelles ? ' checked' : '') + '> <b>Valeurs par district</b> : ' + nb.modifiees + ' modifiée(s), ' + nb.nouvelles + ' nouvelle(s), ' + nb.identiques + ' identique(s)' + (Object.keys(indsChanges).length ? ' (indicateurs' + liste(Object.keys(indsChanges)) + ')' : '') + '. <span class="muted">Les valeurs des indicateurs présents dans le fichier sont remplacées par celles du fichier.</span></label>' +
            (nb.sansInd ? '<p class="small">ℹ ' + nb.sansInd + ' valeur(s) concernent des indicateurs nouveaux : elles ne sont importées que si « Composantes et indicateurs » est coché.</p>' : '') +
            (nonReconnus.length ? '<p class="small" style="color:var(--alerte)">⚠ ' + nonReconnus.length + ' district(s) non reconnu(s) automatiquement, leurs ' + nb.ignorees + ' valeur(s) seront ignorées' + liste(nonReconnus) + '. Pour les rapprocher avec validation, utilisez « Données par district » (copier-coller).</p>' : '') +
            '<label class="champ-case"><input type="checkbox" id="ij-off"> <b>Paramétrage officiel</b> (indicateurs retenus, modes de classement, poids, k) : remplace le paramétrage actuel. Fichier : ' + retF.length + ' retenu(s)' + liste(retF) + ' ; actuel : ' + retA.length + ' retenu(s)' + liste(retA) + '. <span class="muted">Les poids repassent à « provisoires ».</span></label>' +
            '<label class="champ-case"><input type="checkbox" id="ij-par"' + (parN.length ? ' checked' : '') + '> <b>Paramétrages enregistrés</b> : ' + parN.length + ' absent(s) du classeur seront ajoutés' + liste(parN.map(function (p) { return p.nom; })) + ' ; ceux qui portent déjà le même nom ne sont pas modifiés.</label>' +
            '<p class="small muted">Conseil : exportez d\'abord les données actuelles pour garder une sauvegarde.</p>' +
            '<div class="actions" style="justify-content:flex-end"><button class="btn" data-fermer>Annuler</button><button class="btn primaire" id="ij-go">Importer</button></div>';
          A.modale(html, function (v, fermer) {
            $('#ij-go', v).onclick = function () {
              var parties = { indicateurs: $('#ij-ind', v).checked, valeurs: $('#ij-val', v).checked, officiel: $('#ij-off', v).checked, parametrages: $('#ij-par', v).checked };
              if (!parties.indicateurs && !parties.valeurs && !parties.officiel && !parties.parametrages) return toast('Cochez au moins une partie.', 'erreur');
              var b = this;
              adm('importerSauvegarde', { sauvegarde: sv, parties: parties, correspondances: corr }, b).then(function (r) {
                fermer();
                var t = [];
                if (parties.indicateurs) t.push(r.indicateurs_ajoutes.length + ' indicateur(s) ajouté(s), ' + r.indicateurs_mis_a_jour.length + ' mis à jour');
                if (parties.valeurs) t.push(r.valeurs + ' valeur(s) importée(s)' + (r.valeurs_ignorees ? ', ' + r.valeurs_ignorees + ' ignorée(s)' : ''));
                if (parties.officiel) t.push('paramétrage officiel repris (' + r.officiel + ' retenus)');
                if (parties.parametrages) t.push(r.parametrages_ajoutes.length + ' paramétrage(s) ajouté(s)');
                toast('Import terminé : ' + t.join(' ; ') + '.', 'ok');
                A.invaliderDonnees(); recharger();
              }).catch(function () { });
            };
          });
        };
        $('#exp').onclick = function () {
          var ids = e.indicateurs.map(function (i) { return i.id; });
          var tab = {}; d.valeurs.forEach(function (v) { (tab[v[0]] = tab[v[0]] || {})[v[1]] = v[2]; });
          var q = function (v) { v = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
          var txt = ['Région;District;' + ids.join(';')].concat(d.districts.map(function (x) { return [q(x.region), q(x.district)].concat(ids.map(function (i) { var v = (tab[x.district] || {})[i]; return v === null || v === undefined ? '' : String(v).replace('.', ','); })).join(';'); })).join('\n');
          var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + txt], { type: 'text/csv' })); a.download = 'donnees_districts.csv'; a.click();
        };
      };
      rendre();
    });
  }

  // ---------------------------------------------------------------- 2. pilotage du vote
  function vuePilotage(m) {
    var e = A.etat, cfg = e.config, r = e.resultats;
    var aVotes = r.nb_bulletins > 0 || r.tours_figes.length > 0 || cfg.tour_actif > 1;
    var fige = r.tours_figes.indexOf(cfg.tour_actif) >= 0;
    var h = '<div class="grille g2"><div class="carte"><h2>Paramètres du vote</h2>' +
      '<label class="champ"><span>Titre de l\'atelier</span><input type="text" id="c-titre" value="' + esc(cfg.titre) + '"></label>' +
      '<div class="grille g2"><label class="champ"><span>Nombre de tours</span><input type="number" min="1" max="20" id="c-tours" value="' + cfg.nb_tours + '"></label>' +
      '<label class="champ"><span>Bulletins par appareil et par tour</span><input type="number" min="1" max="50" id="c-max" value="' + cfg.votes_max_par_appareil + '"></label></div>' +
      '<label class="champ"><span>Mode de tirage' + (aVotes ? ' (verrouillé : des votes existent)' : '') + '</span><select id="c-mode"' + (aVotes ? ' disabled' : '') + '>' +
      '<option value="sans_remise"' + (cfg.mode_tirage === 'sans_remise' ? ' selected' : '') + '>Sans remise – le gagnant d\'un tour est retiré des tours suivants</option>' +
      '<option value="avec_remise"' + (cfg.mode_tirage === 'avec_remise' ? ' selected' : '') + '>Avec remise – tous les indicateurs restent en lice, voix cumulées</option></select></label>' +
      '<label class="switch" style="margin-bottom:10px"><input type="checkbox" id="c-rep"' + (cfg.report_abstention === 'OUI' ? ' checked' : '') + '> Autoriser le report d\'une abstention sur une autre composante</label>' +
      '<label class="champ"><span>Rafraîchissement des résultats (secondes)</span><input type="number" min="3" max="120" id="c-raf" value="' + cfg.rafraichissement_s + '"></label>' +
      '<label class="champ"><span>Code d\'atelier (facultatif) – ' + (cfg.code_atelier_actif ? '<b>actif</b>' : 'aucun : toute personne ayant l\'adresse peut voter') + '</span><input type="text" id="c-code" maxlength="40" autocomplete="off" placeholder="' + (cfg.code_atelier_actif ? 'laisser vide pour le garder, ou saisir un nouveau code' : 'ex. PEV-MADA-2026') + '"></label>' +
      (cfg.code_atelier_actif ? '<label class="switch small" style="margin-bottom:10px"><input type="checkbox" id="c-code-sup"> Supprimer le code d\'atelier</label>' : '') +
      '<p class="small muted" style="margin-top:-4px">Avec un code, seuls les participants qui le connaissent peuvent voir et voter. Le lien et le QR de l\'onglet Connexion l\'incluent ; donnez-le aussi oralement pour ceux qui ouvrent la page directement.</p>' +
      '<button class="btn primaire" id="c-enr">Enregistrer</button></div>';
    h += '<div class="carte"><h2>Déroulement</h2><div class="kpis"><div class="kpi"><div class="v">' + cfg.tour_actif + ' / ' + cfg.nb_tours + '</div><div class="l">tour actif</div></div>' +
      '<div class="kpi"><div class="v" style="color:' + (r.votes_clos ? 'var(--gris)' : r.vote_ouvert ? 'var(--ok)' : 'var(--alerte)') + '">' + (r.votes_clos ? 'Clos' : r.vote_ouvert ? 'Ouvert' : 'Fermé') + '</div><div class="l">état du vote' + (fige ? ' · tour figé' : '') + '</div></div>' +
      '<div class="kpi"><div class="v">' + r.nb_bulletins + '</div><div class="l">bulletins reçus</div></div></div>' +
      '<div class="actions">' +
      (r.votes_clos ? '<button class="btn" data-op="rouvrir">Rouvrir les votes</button>' :
        (r.vote_ouvert ? '<button class="btn" data-op="suspendre">⏸ Suspendre</button><button class="btn primaire" data-op="fermer_tour">⏹ Fermer et figer le tour ' + cfg.tour_actif + '</button>' :
          (fige ? (cfg.tour_actif < cfg.nb_tours ? '<button class="btn primaire" data-op="tour_suivant">▶ Ouvrir le tour ' + (cfg.tour_actif + 1) + '</button>' : '') :
            '<button class="btn succes" data-op="ouvrir">▶ Ouvrir le vote du tour ' + cfg.tour_actif + '</button>' + (r.nb_bulletins ? '<button class="btn" data-op="fermer_tour">Figer le tour ' + cfg.tour_actif + '</button>' : ''))) +
        '<button class="btn" data-op="clore">🔒 Clôturer définitivement</button>') +
      '<button class="btn danger" data-op="reinitialiser">Réinitialiser les votes…</button><button class="btn danger" id="effacer-tests">🧹 Effacer les données de test…</button></div>' +
      '<p class="small muted" style="margin-top:10px">Fermer un tour fige son classement (feuille <i>Resultats_figes</i>). En tirage sans remise, l\'indicateur arrivé en tête de chaque composante (ex aequo compris) est retiré des listes du tour suivant. ' +
      'La clôture fige le dernier tour et le classement final.</p></div></div>';
    h += '<div id="res-admin"></div><div class="carte"><h2>Participants et bulletins</h2><div id="participants" class="small muted">Chargement…</div></div>';
    m.innerHTML = h;
    var resZone = $('#res-admin');
    A.vueResultats(resZone);
    $('#c-enr').onclick = function () {
      var c = { titre: $('#c-titre').value.trim(), nb_tours: Number($('#c-tours').value), votes_max_par_appareil: Number($('#c-max').value), report_abstention: $('#c-rep').checked ? 'OUI' : 'NON', rafraichissement_s: Number($('#c-raf').value) };
      if (!aVotes) c.mode_tirage = $('#c-mode').value;
      var nc = $('#c-code').value.trim(), sup = $('#c-code-sup') && $('#c-code-sup').checked;
      if (sup) c.code_atelier = ''; else if (nc) c.code_atelier = nc;
      if (sup) Api.definirCode(''); else if (nc) Api.definirCode(nc);
      adm('sauverConfig', { config: c }, this).then(function () { toast('Paramètres enregistrés.', 'ok'); recharger(); });
    };
    $('#effacer-tests').onclick = function () {
      var bt = this;
      A.modale('<h2>Effacer les données de test</h2><p class="small">Cochez ce qui doit être effacé du Google Sheet. Les <b>indicateurs, composantes, données des districts, modes de classement et poids ne sont pas touchés</b>.</p>' +
        '<label class="switch"><input type="checkbox" id="ef-votes" checked> Votes et résultats figés (le vote repart au tour 1, fermé)</label>' +
        '<label class="switch"><input type="checkbox" id="ef-props" checked> Propositions de méthodes des participants</label>' +
        '<label class="switch"><input type="checkbox" id="ef-par" checked> Paramétrages enregistrés et feuille « Resultats_tests »</label>' +
        '<label class="switch"><input type="checkbox" id="ef-jour"> Journal des actions</label>' +
        '<p class="small" style="color:var(--danger)">Effacement définitif : faites d\'abord une copie du Google Sheet si besoin (Fichier › Créer une copie).</p>' +
        '<label class="champ"><span>Tapez EFFACER pour confirmer</span><input type="text" id="ef-conf" autocomplete="off"></label>' +
        '<div class="actions" style="justify-content:flex-end"><button class="btn" data-fermer>Annuler</button><button class="btn danger plein" id="ef-go">Effacer</button></div>',
        function (v, fermer) {
          $('#ef-go', v).onclick = function () {
            var q = { votes: $('#ef-votes', v).checked, propositions: $('#ef-props', v).checked, parametrages: $('#ef-par', v).checked, journal: $('#ef-jour', v).checked };
            var conf = $('#ef-conf', v).value.trim();
            if (conf !== 'EFFACER') return toast('Tapez EFFACER (en majuscules) pour confirmer.', 'erreur');
            if (!q.votes && !q.propositions && !q.parametrages && !q.journal) return toast('Cochez au moins un élément à effacer.', 'erreur');
            fermer();
            adm('effacerTests', { quoi: q, confirmation: conf }, bt).then(function (r) { toast('Effacé : ' + r.efface.join(', ') + '.', 'ok'); recharger(); }, function (e) { toast(e.message, 'erreur'); });
          };
        });
    };
    $$('[data-op]', m).forEach(function (b) {
      b.onclick = function () {
        var op = b.dataset.op, p = { operation: op };
        var go = function () { adm('piloterVote', p, b).then(function () { toast('C\'est fait.', 'ok'); recharger(); }); };
        if (op === 'reinitialiser') {
          A.modale('<h2>Réinitialiser les votes</h2><p>Tous les bulletins et résultats figés seront <b>effacés</b> du Google Sheet et le vote repartira au tour 1. Les indicateurs et les données ne sont pas touchés.</p><label class="champ"><span>Tapez REINITIALISER pour confirmer</span><input type="text" id="conf"></label><div class="actions" style="justify-content:flex-end"><button class="btn" data-fermer>Annuler</button><button class="btn danger plein" id="go">Réinitialiser</button></div>',
            function (v, fermer) { $('#go', v).onclick = function () { p.confirmation = $('#conf', v).value.trim(); fermer(); go(); }; });
        } else if (op === 'clore') {
          A.confirmer('Clôturer les votes', '<p>Le tour en cours sera figé et le classement final ne bougera plus. Vous pourrez rouvrir si nécessaire.</p>', 'Clôturer').then(go);
        } else if (op === 'tour_suivant') { p.ouvrir = true; go(); }
        else go();
      };
    });
    adm('listeVotes', {}).then(function (d) {
      var t = {};
      d.votes.forEach(function (v) { var k = v.id_appareil + '|' + v.nom; t[k] = t[k] || { nom: v.nom, app: v.id_appareil, tours: {}, der: '' }; t[k].tours[v.tour] = t[k].tours[v.tour] || {}; t[k].tours[v.tour][v.id_bulletin] = 1; if (String(v.horodatage) > t[k].der) t[k].der = String(v.horodatage); });
      var l = Object.keys(t).map(function (k) { return t[k]; }).sort(function (a, b) { return a.nom.localeCompare(b.nom); });
      $('#participants').innerHTML = l.length ? '<div class="table-wrap" style="max-height:340px"><table class="t"><thead><tr><th>Nom</th><th>Appareil</th><th>Bulletins par tour</th><th>Dernier vote</th></tr></thead><tbody>' +
        l.map(function (x) { return '<tr><td>' + esc(x.nom) + '</td><td><code>' + esc(String(x.app).slice(0, 13)) + '…</code></td><td>' + Object.keys(x.tours).map(function (tt) { return 'T' + tt + ' : ' + Object.keys(x.tours[tt]).length; }).join(' · ') + '</td><td>' + esc(x.der) + '</td></tr>'; }).join('') +
        '</tbody></table></div><p class="small muted">' + l.length + ' participant(s). Le détail des bulletins est dans la feuille « Votes ».</p>' : 'Aucun bulletin pour l\'instant.';
    }).catch(function () { $('#participants').textContent = 'Liste indisponible (clé administrateur ?).'; });
  }

  // ---------------------------------------------------------------- 3. indicateurs retenus
  function vueRetenus(m) {
    var e = A.etat, r = e.resultats, cfg = e.config;
    var choix = {}; e.indicateurs.forEach(function (i) { if (i.retenu) choix[i.id] = true; });
    var h = '<div class="carte"><h2>Indicateurs retenus pour le classement des districts</h2><p class="small muted">Cochez librement les indicateurs qui entreront dans le calcul (n\'importe quel indicateur, quel que soit son rang), ou partez des <b>n premiers de chaque composante</b>' + (cfg.mode_tirage === 'sans_remise' ? ' ou des gagnants des tours' : '') + '. Pour comparer plusieurs sélections avant de décider, utilisez l\'onglet « Simulateur ».' +
      (r.votes_clos ? '' : ' <b>Les votes ne sont pas encore clos</b> : le classement peut encore changer.') + '</p>' +
      '<div class="actions">' + (cfg.mode_tirage === 'sans_remise' ? '<button class="btn" id="sugg">Gagnants des tours</button>' : '') + '<button class="btn" id="sugg-n">Les n premiers par composante</button><label class="small">n = <input type="number" id="n-sugg" min="1" max="50" value="' + cfg.nb_tours + '" style="width:70px"></label>' +
      '<button class="btn" id="aucun">Tout décocher</button></div></div><div class="grille g2">';
    e.composantes.forEach(function (c) {
      var rc = r.composantes.filter(function (x) { return x.composante === c.id; })[0];
      h += '<div class="carte" style="border-top:5px solid ' + esc(c.couleur) + '"><h3 style="color:' + esc(c.couleur) + '">' + esc(c.nom) + '</h3><table class="t"><thead><tr><th></th><th>Rang</th><th class="wrap">Indicateur</th><th class="n">Voix</th></tr></thead><tbody>' +
        rc.final.map(function (x) { var i = A.ind(x.indicateur); return '<tr><td><input type="checkbox" data-ret="' + esc(x.indicateur) + '"' + (choix[x.indicateur] ? ' checked' : '') + '></td><td>' + x.rang + '</td><td class="wrap"><b>' + esc(x.indicateur) + '</b> ' + esc(i ? i.libelle : '') + (x.tour_gagne ? ' <span class="etiq or">tour ' + x.tour_gagne + '</span>' : '') + '</td><td class="n">' + x.voix + '</td></tr>'; }).join('') +
        '</tbody></table></div>';
    });
    h += '</div>';
    m.innerHTML = h;
    var b = $('#barre'); b.classList.remove('hidden');
    b.innerHTML = '<div class="in"><span class="small" id="nb-ret"></span><button class="btn primaire" id="enr-ret">Enregistrer la sélection</button></div>';
    var maj = function () { $('#nb-ret').textContent = $$('[data-ret]:checked').length + ' indicateur(s) retenu(s)'; };
    $$('[data-ret]').forEach(function (x) { x.onchange = maj; }); maj();
    $('#aucun').onclick = function () { $$('[data-ret]').forEach(function (x) { x.checked = false; }); maj(); };
    var suggerer = function (parN) {
      var n = Number($('#n-sugg').value) || 1;
      $$('[data-ret]').forEach(function (x) { x.checked = false; });
      r.composantes.forEach(function (rc) {
        rc.final.forEach(function (x) {
          var ok = parN ? (x.rang <= n && x.voix > 0) : !!x.tour_gagne;
          if (ok) $('[data-ret="' + x.indicateur + '"]').checked = true;
        });
      });
      maj();
    };
    if ($('#sugg')) $('#sugg').onclick = function () { suggerer(false); };
    $('#sugg-n').onclick = function () { suggerer(true); };
    $('#enr-ret').onclick = function () {
      var ids = $$('[data-ret]:checked').map(function (x) { return x.dataset.ret; });
      if (!ids.length) return toast('Cochez au moins un indicateur.', 'erreur');
      adm('sauverRetenus', { retenus: ids }, this).then(function () { toast('Sélection enregistrée. Passez aux modes de classement.', 'ok'); recharger(); });
    };
  }

  // ---------------------------------------------------------------- 4. modes de classement (admin)
  function vueMethodesAdmin(m) {
    var e = A.etat, cfg = e.config, r = A.retenus();
    m.innerHTML = '<div class="carte center muted"><span class="spin"></span></div>';
    A.chargerDonnees(true).then(function (d) {
      var props = d.propositions || {};
      var h = '<div class="carte"><h2>Modes de classement</h2>' + A.cartesMethodes() + '</div>';
      if (!r.length) { m.innerHTML = h + '<div class="bandeau alerte"><span class="ico">⏳</span><div>Choisissez d\'abord les indicateurs retenus.</div></div>'; return; }
      h += '<div class="carte"><h3>Méthode par indicateur</h3><div class="table-wrap"><table class="t"><thead><tr><th class="wrap">Indicateur</th><th>Sens</th><th>Méthode</th><th>Paramètre</th><th class="wrap">Propositions des participants</th></tr></thead><tbody>' +
        r.map(function (i) {
          var p = props[i.id] || {};
          var tp = Object.keys(p).sort(function (a, b) { return p[b] - p[a]; }).map(function (k) { return esc(k.replace(/^(\w+)/, function (x) { return (e.methodes[x] || {}).nom || x; })) + ' : <b>' + p[k] + '</b>'; }).join('<br>');
          return '<tr><td class="wrap"><b>' + esc(i.id) + '</b> ' + esc(i.libelle) + '<div class="small muted">' + esc(A.comp(i.composante).nom) + ' · ' + esc(i.unite) + '</div></td>' +
            '<td><select data-sens="' + esc(i.id) + '"><option value="+"' + (i.sens !== '-' ? ' selected' : '') + '>+ (élevé = prioritaire)</option><option value="-"' + (i.sens === '-' ? ' selected' : '') + '>− (faible = prioritaire)</option></select></td>' +
            '<td><select data-meth="' + esc(i.id) + '">' + Object.keys(e.methodes).map(function (k) { return '<option value="' + k + '"' + (i.methode === k ? ' selected' : '') + '>' + esc(e.methodes[k].nom) + '</option>'; }).join('') + '</select></td>' +
            '<td><input type="text" data-par="' + esc(i.id) + '" value="' + esc(i.parametre) + '" placeholder="' + (i.methode === 'seuils' ? 'ex. 50;80' : i.methode === 'quantiles' ? 'ex. 5' : '') + '" style="width:110px"></td>' +
            '<td class="wrap small">' + (tp || '<span class="muted">aucune</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div><p class="small muted">Seuils : valeurs croissantes séparées par « ; » dans l\'unité de l\'indicateur (ex. pour une proportion 0-1 : 0,05;0,1 s\'écrit 0.05;0.1). Quantiles : nombre de classes (4 = quartiles, 5 = quintiles).</p>' +
        '<div class="actions"><button class="btn primaire" id="enr-m">Enregistrer et régénérer les formules</button><button class="btn" id="tout-pct">Tout en rang percentile</button></div></div>';
      h += '<div class="carte"><h3>Règles de classement des districts</h3><div class="grille g3">' +
        '<label class="champ"><span>k : Priorité 1 si score ≥ moyenne + k × écart-type</span><input type="number" step="0.1" id="k" value="' + cfg.k_ecart_type + '"></label>' +
        '<label class="champ"><span>Données manquantes</span><select id="manq"><option value="neutre"' + (cfg.manquants === 'neutre' ? ' selected' : '') + '>Score neutre (comme le classeur Excel)</option><option value="renormaliser"' + (cfg.manquants === 'renormaliser' ? ' selected' : '') + '>Ignorer l\'indicateur et renormaliser les poids</option></select></label>' +
        '<label class="champ"><span>Score neutre</span><input type="number" id="neutre" value="' + cfg.valeur_neutre + '"></label></div>' +
        '<button class="btn" id="enr-r">Enregistrer les règles</button></div>';
      m.innerHTML = h;
      $$('[data-meth]').forEach(function (s) { s.onchange = function () { var p = $('[data-par="' + s.dataset.meth + '"]'); p.placeholder = s.value === 'seuils' ? 'ex. 50;80' : s.value === 'quantiles' ? 'ex. 5' : ''; if (s.value === 'quantiles' && !p.value) p.value = '5'; }; });
      $('#tout-pct').onclick = function () { $$('[data-meth]').forEach(function (s) { s.value = 'percentile'; }); $$('[data-par]').forEach(function (p) { p.value = ''; }); };
      $('#enr-m').onclick = function () {
        var meth = r.map(function (i) { var mm = $('[data-meth="' + i.id + '"]').value; return { indicateur: i.id, methode: mm, parametre: (mm === 'seuils' || mm === 'quantiles') ? $('[data-par="' + i.id + '"]').value.trim() : '', sens: $('[data-sens="' + i.id + '"]').value }; });
        adm('sauverMethodes', { methodes: meth }, this).then(function () { toast('Méthodes enregistrées.', 'ok'); recharger(); });
      };
      $('#enr-r').onclick = function () {
        adm('sauverConfig', { config: { k_ecart_type: Number($('#k').value), manquants: $('#manq').value, valeur_neutre: Number($('#neutre').value) } }, this).then(function () { toast('Règles enregistrées.', 'ok'); recharger(); });
      };
    });
  }

  // ---------------------------------------------------------------- 5. poids (admin)
  function vuePoidsAdmin(m) {
    var e = A.etat, r = A.retenus();
    if (!r.length) { m.innerHTML = '<div class="bandeau alerte"><span class="ico">⏳</span><div>Choisissez d\'abord les indicateurs retenus.</div></div>'; return; }
    var P = {}; r.forEach(function (i) { P[i.id] = { e: i.poids_effectif, q: i.poids_equite }; });
    var axes = {}; e.composantes.forEach(function (c, k) { axes[c.id] = [50, 20, 15, 15][k] || 0; });
    var h = '<div class="carte"><h2>Pondération en plénière</h2><p class="small muted">Deux systèmes, chacun totalisant <b>100</b> : <b>orienté effectif</b> (valeurs absolues : nombre d\'enfants…) et <b>orienté équité</b> (taux, écarts de couverture…). ' +
      'Un poids 0 retire l\'indicateur du système.</p>' +
      '<details><summary class="small"><b>Aide : proposer des poids à partir des composantes</b></summary><p class="small muted">Le poids de chaque composante est réparti à parts égales entre ses indicateurs retenus de l\'orientation correspondante (Effectif → système effectif, Équité → système équité, Les deux → les deux). Avec 50/20/15/15 et les 20 indicateurs, on retrouve exactement les scénarios du classeur Excel.</p><div class="grille g4">' +
      e.composantes.map(function (c) { return '<label class="champ"><span>' + esc(c.nom) + '</span><input type="number" data-axe="' + esc(c.id) + '" value="' + axes[c.id] + '"></label>'; }).join('') +
      '</div><div class="actions"><button class="btn" id="prop-axes">Proposer</button><button class="btn" id="egal">Répartir à parts égales</button><button class="btn" id="zero">Tout à zéro</button></div></details></div>';
    h += '<div class="carte"><div class="table-wrap"><table class="t"><thead><tr><th>Composante</th><th class="wrap">Indicateur</th><th>Orientation</th><th class="n">Poids orienté effectif</th><th class="n">Poids orienté équité</th></tr></thead><tbody>' +
      r.map(function (i) { return '<tr><td>' + esc(A.comp(i.composante).nom) + '</td><td class="wrap"><b>' + esc(i.id) + '</b> ' + esc(i.libelle) + '</td><td>' + esc(i.type) + '</td>' +
        '<td class="n"><input type="number" min="0" step="0.5" data-pe="' + esc(i.id) + '" value="' + P[i.id].e + '"></td><td class="n"><input type="number" min="0" step="0.5" data-pq="' + esc(i.id) + '" value="' + P[i.id].q + '"></td></tr>'; }).join('') +
      '<tr><th colspan="3">Total (doit être égal à 100)</th><th class="n total" id="te"></th><th class="n total" id="tq"></th></tr></tbody></table></div>' +
      '<div class="actions" style="margin-top:10px"><button class="btn" id="base100">⟲ Ramener à base 100</button><span class="small muted">Rééchelonne proportionnellement les poids saisis de chaque système pour que leur total fasse exactement 100 (ex. 30 / 20 / 10 → 50 / 33,33 / 16,67).</span></div>' +
      '<label class="switch" style="margin-top:12px"><input type="checkbox" id="valide"' + (e.config.parametres_valides === 'OUI' ? ' checked' : '') + '> Méthodes et poids validés en plénière</label></div>';
    m.innerHTML = h;
    var b = $('#barre'); b.classList.remove('hidden');
    b.innerHTML = '<div class="in"><span class="small" id="etat-p"></span><button class="btn primaire" id="enr-p">Enregistrer et générer les formules</button></div>';
    var maj = function () {
      var te = 0, tq = 0;
      $$('[data-pe]').forEach(function (x) { te += Number(x.value) || 0; }); $$('[data-pq]').forEach(function (x) { tq += Number(x.value) || 0; });
      var ok = Math.abs(te - 100) < .01 && Math.abs(tq - 100) < .01;
      $('#te').textContent = fmt(te, 2); $('#te').className = 'n total ' + (Math.abs(te - 100) < .01 ? 'bon' : 'mauvais');
      $('#tq').textContent = fmt(tq, 2); $('#tq').className = 'n total ' + (Math.abs(tq - 100) < .01 ? 'bon' : 'mauvais');
      $('#etat-p').innerHTML = ok ? '✅ Totaux corrects' : '⚠️ Effectif : ' + fmt(te, 2) + ' · Équité : ' + fmt(tq, 2) + ' (100 attendu)';
      $('#enr-p').disabled = !ok;
    };
    $$('[data-pe],[data-pq]').forEach(function (x) { x.oninput = maj; }); maj();
    var arrondi = function (v) { return Math.round(v * 100) / 100; };
    var ajuster = function (attr) { // corrige l'arrondi pour que le total fasse exactement 100
      var xs = $$('[' + attr + ']').filter(function (x) { return Number(x.value) > 0; });
      if (!xs.length) return;
      var t = 0; xs.forEach(function (x) { t += Number(x.value); });
      xs[xs.length - 1].value = arrondi(Number(xs[xs.length - 1].value) + 100 - t);
    };
    $('#prop-axes').onclick = function () {
      var ax = {}; $$('[data-axe]').forEach(function (x) { ax[x.dataset.axe] = Number(x.value) || 0; });
      [['data-pe', /effectif|les deux/i], ['data-pq', /équité|equite|les deux/i]].forEach(function (s) {
        var actifs = {}; e.composantes.forEach(function (c) { actifs[c.id] = r.filter(function (i) { return i.composante === c.id && s[1].test(i.type); }); });
        var tot = 0; e.composantes.forEach(function (c) { if (actifs[c.id].length) tot += ax[c.id]; });
        r.forEach(function (i) {
          var l = actifs[i.composante], w = (l.indexOf(i) >= 0 && tot) ? arrondi(100 * ax[i.composante] / tot / l.length) : 0;
          $('[' + s[0] + '="' + i.id + '"]').value = w;
        });
        ajuster(s[0]);
      });
      maj();
    };
    $('#egal').onclick = function () { ['data-pe', 'data-pq'].forEach(function (a) { $$('[' + a + ']').forEach(function (x) { x.value = arrondi(100 / r.length); }); ajuster(a); }); maj(); };
    $('#base100').onclick = function () {
      var vides = [];
      [['data-pe', 'orienté effectif'], ['data-pq', 'orienté équité']].forEach(function (a) {
        var xs = $$('[' + a[0] + ']'), t = 0;
        xs.forEach(function (x) { t += Math.max(0, Number(x.value) || 0); });
        if (!t) { vides.push(a[1]); return; }
        xs.forEach(function (x) { x.value = arrondi(100 * Math.max(0, Number(x.value) || 0) / t); });
        ajuster(a[0]);
      });
      maj();
      toast(vides.length ? 'Aucun poids saisi pour le système ' + vides.join(' et ') + ' : rien à rééchelonner.' : 'Poids ramenés à base 100.', vides.length ? 'erreur' : 'ok');
    };
    $('#zero').onclick = function () { $$('[data-pe],[data-pq]').forEach(function (x) { x.value = 0; }); maj(); };
    $('#enr-p').onclick = function () {
      var poids = r.map(function (i) { return { indicateur: i.id, poids_effectif: Number($('[data-pe="' + i.id + '"]').value) || 0, poids_equite: Number($('[data-pq="' + i.id + '"]').value) || 0 }; });
      adm('sauverPoids', { poids: poids, valider: $('#valide').checked }, this).then(function (res) {
        toast(res.calculs ? 'Poids enregistrés : formules générées dans la feuille « Calculs ».' : 'Poids enregistrés.', 'ok');
        recharger('tableau');
      });
    };
  }

  // ---------------------------------------------------------------- appliquer une simulation
  A.appliquerSimulation = function (inds, s) {
    if (!inds.length) return toast('Aucun indicateur sélectionné.', 'erreur');
    var arr = function (v) { return Math.round(v * 1e6) / 1e6; };
    var poids = inds.map(function (i) { return { indicateur: i.id, poids_effectif: arr(i.poids_effectif), poids_equite: arr(i.poids_equite) }; });
    ['poids_effectif', 'poids_equite'].forEach(function (k) { // total exactement 100 après arrondi
      var t = 0, der = null; poids.forEach(function (p) { t += p[k]; if (p[k] > 0) der = p; });
      if (der) der[k] = arr(der[k] + 100 - t);
    });
    A.confirmer('Appliquer la simulation', '<p>Le Google Sheet va enregistrer :</p><ul class="small"><li><b>' + inds.length + ' indicateurs retenus</b> : ' + esc(inds.map(function (i) { return i.id; }).join(', ')) + '</li>' +
      '<li>leurs modes de classement' + (s.methode === 'indicateur' ? ' (inchangés)' : '') + ' et leurs poids (effectif et équité, total 100)</li><li>k = ' + esc(s.k) + '</li></ul><p class="small muted">Les poids restent « provisoires » jusqu\'à leur validation dans l\'onglet Poids. La feuille « Calculs » est régénérée.</p>', 'Appliquer').then(function () {
      var b = $('#sim-appliquer');
      adm('sauverRetenus', { retenus: inds.map(function (i) { return i.id; }) }, b)
        .then(function () { return adm('sauverConfig', { config: { k_ecart_type: s.k } }); })
        .then(function () { return adm('sauverMethodes', { methodes: inds.map(function (i) { return { indicateur: i.id, methode: i.methode, parametre: i.parametre, sens: i.sens }; }) }); })
        .then(function () { return adm('sauverPoids', { poids: poids, valider: false }); })
        .then(function () { toast('Simulation appliquée au Google Sheet.', 'ok'); A.chargerEtat().then(function () { A.invaliderDonnees(); }); })
        .catch(function () { });
    });
  };


  // ---------------------------------------------------------------- A+. gestion des données (consulter / modifier une à une)
  // Grille districts × indicateurs lue dans la feuille Donnees ; chaque cellule se modifie ou se vide. Seules les cellules
  // changées sont envoyées (action modifierValeurs), avec la valeur vue à l'ouverture pour détecter un changement
  // fait entre-temps dans le Sheet. Chaque changement est tracé dans la feuille « Historique_valeurs ».
  var G = A.gestion = A.gestion || { comp: '', ind: '', rech: '', manq: false, modifs: {} };
  function nbModifs() { return Object.keys(G.modifs).length; }
  window.addEventListener('beforeunload', function (ev) { if (nbModifs()) { ev.preventDefault(); ev.returnValue = ''; } });
  function lireNombre(t) {
    t = String(t === null || t === undefined ? '' : t).trim().replace(/[\s\u00a0\u202f]/g, '');
    if (t === '') return null;
    if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(t)) t = t.replace(/\./g, ''); // 1.234,5
    t = t.replace(',', '.');
    var x = Number(t);
    return isFinite(x) && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? x : NaN;
  }
  function ecrireNombre(v) { return v === null || v === undefined ? '' : String(v).replace('.', ','); }
  function vueGestion(m) {
    var e = A.etat;
    if (G.fermerModale) { G.fermerModale(); G.fermerModale = null; }
    m.innerHTML = '<div class="carte center muted"><span class="spin"></span> Chargement des données…</div>';
    A.chargerDonnees(true).then(function (d) {
      var orig = {};
      d.valeurs.forEach(function (v) { var c = v[0] + '\u0001' + v[1]; if (!(c in orig)) orig[c] = v[2]; });
      // modifications en mémoire dont la valeur d'origine a changé dans le Sheet depuis : on les garde, mais on les signale
      var changees = [];
      Object.keys(G.modifs).forEach(function (k) {
        var mo = G.modifs[k], now = k in orig ? orig[k] : null;
        if ((now === null) !== (mo.avant === null) || (now !== null && Math.abs(now - mo.avant) > 1e-12 * Math.max(1, Math.abs(now)))) {
          changees.push(mo.district + ' / ' + mo.indicateur); mo.avant = now;
          if ((now === null && mo.valeur === null) || (now !== null && mo.valeur !== null && Math.abs(now - mo.valeur) <= 1e-12 * Math.max(1, Math.abs(now)))) delete G.modifs[k];
        }
      });
      var comps = e.composantes, inds = e.indicateurs;
      if (!G.comp && !G.ind) G.comp = comps[0] ? comps[0].id : '*';
      var districts = d.districts.slice().sort(function (a, b) { return a.district.localeCompare(b.district, 'fr'); });
      var cols = function () { return G.ind ? inds.filter(function (i) { return i.id === G.ind; }) : inds.filter(function (i) { return G.comp === '*' || i.composante === G.comp; }); };
      var valeur = function (di, ii) { var c = di + '\u0001' + ii; return G.modifs[c] ? G.modifs[c].valeur : (c in orig ? orig[c] : null); };
      var rendre = function () {
        var cs = cols(), q = Logic.Noms.cle(G.rech || '');
        var lignes = districts.filter(function (x) {
          if (q && Logic.Noms.cle(x.district).indexOf(q) < 0 && Logic.Noms.cle(x.region).indexOf(q) < 0) return false;
          if (G.manq && !cs.some(function (i) { return valeur(x.district, i.id) === null; })) return false;
          return true;
        });
        var nm = nbModifs();
        var h = '<div class="carte"><h2>Gestion des données : consulter et modifier les valeurs</h2>' +
          '<p class="small muted">Les valeurs viennent de la feuille <b>Donnees</b> du Google Sheet. Cliquez dans une cellule pour la corriger (virgule décimale acceptée) ; videz-la pour la marquer <b>manquante</b> (jamais imputée). Vous pouvez coller une colonne ou un bloc copié d\'Excel à partir d\'une cellule. ' +
          'Les cellules modifiées sont surlignées en jaune et ne sont envoyées qu\'avec « Enregistrer ». Chaque modification est tracée (ancienne valeur, nouvelle valeur, motif, date) dans la feuille <b>Historique_valeurs</b>. Pour remplacer toutes les valeurs d\'un indicateur, utilisez plutôt l\'import de l\'onglet « Indicateurs & données ».</p>' +
          '<div class="actions" style="align-items:flex-end;flex-wrap:wrap">' +
          '<label class="champ" style="margin:0"><span>Composante</span><select id="gv-comp"><option value="*"' + (G.comp === '*' && !G.ind ? ' selected' : '') + '>Toutes (' + inds.length + ' indicateurs)</option>' +
          comps.map(function (c) { return '<option value="' + esc(c.id) + '"' + (G.comp === c.id && !G.ind ? ' selected' : '') + '>' + esc(c.nom) + '</option>'; }).join('') + '</select></label>' +
          '<label class="champ" style="margin:0"><span>ou un seul indicateur</span><select id="gv-ind"><option value="">—</option>' +
          inds.map(function (i) { return '<option value="' + esc(i.id) + '"' + (G.ind === i.id ? ' selected' : '') + '>' + esc(i.id + ' – ' + i.libelle).slice(0, 90) + '</option>'; }).join('') + '</select></label>' +
          '<label class="champ" style="margin:0"><span>Rechercher un district ou une région</span><input type="text" id="gv-rech" value="' + esc(G.rech) + '" placeholder="ex. Ambanja"></label>' +
          '<label class="small" style="margin-bottom:8px"><input type="checkbox" id="gv-manq"' + (G.manq ? ' checked' : '') + '> seulement les districts avec une valeur manquante</label></div>' +
          '<div id="gv-barre" class="bandeau ' + (nm || changees.length ? 'alerte' : 'info') + ' small" style="margin:10px 0"></div>' +
          '<div class="actions"><button class="btn primaire" id="gv-enr"' + (nm ? '' : ' disabled') + '>Enregistrer les modifications</button><button class="btn" id="gv-annuler"' + (nm ? '' : ' disabled') + '>Annuler les modifications</button>' +
          '<button class="btn" id="gv-relire">↻ Relire le Google Sheet</button><button class="btn" id="gv-csv">⬇ Exporter la vue (CSV)</button><button class="btn" id="gv-hist">🕘 Historique des modifications</button></div>' +
          '<div class="table-wrap" style="max-height:70vh;margin-top:10px"><table class="t" id="gv-table"><thead><tr><th style="position:sticky;left:0;z-index:3;background:#f4f6f9;white-space:nowrap">District</th><th style="width:1%;white-space:nowrap">Région</th>' +
          cs.map(function (i) { return '<th class="n" title="' + esc(i.libelle + (i.unite ? ' (' + i.unite + ')' : '') + (i.actif ? '' : ' – inactif')) + '" style="min-width:96px">' + esc(i.id) + (i.actif ? '' : ' <span class="muted">(inactif)</span>') + '<div class="small muted" style="font-weight:400;white-space:normal;max-width:150px">' + esc(i.libelle.length > 48 ? i.libelle.slice(0, 46) + '…' : i.libelle) + '</div></th>'; }).join('') +
          '</tr></thead><tbody>' +
          lignes.map(function (x, r) {
            return '<tr><td style="position:sticky;left:0;background:#fff;z-index:1"><b>' + esc(x.district) + '</b></td><td class="small muted" style="white-space:nowrap">' + esc(x.region) + '</td>' +
              cs.map(function (i, c) {
                var k = x.district + '\u0001' + i.id, mo = G.modifs[k], v = valeur(x.district, i.id);
                return '<td style="padding:2px"><input class="gv" type="text" inputmode="decimal" data-r="' + r + '" data-c="' + c + '" data-d="' + esc(x.district) + '" data-i="' + esc(i.id) + '" value="' + esc(ecrireNombre(v)) + '"' +
                  ' placeholder="manquant" style="width:100%;min-width:88px;text-align:right;' + (mo ? 'background:#fff3b0;' : v === null ? 'background:#fbeaea;' : '') + '"' + (mo ? ' title="Avant : ' + esc(ecrireNombre(mo.avant) || 'vide') + '"' : '') + '></td>';
              }).join('') + '</tr>';
          }).join('') +
          '</tbody><tfoot><tr><td style="position:sticky;left:0;background:#f4f6f9"><b>Manquants</b></td><td class="small muted">' + lignes.length + ' district(s) affiché(s)</td>' +
          cs.map(function (i) { return '<td class="n" data-manq="' + esc(i.id) + '">' + lignes.filter(function (x) { return valeur(x.district, i.id) === null; }).length + '</td>'; }).join('') + '</tr></tfoot></table></div>' +
          (cs.length * lignes.length > 4000 ? '<p class="small muted">Grand tableau : choisissez une composante ou un indicateur pour un affichage plus rapide.</p>' : '') +
          '</div><div id="gv-histo"></div>';
        m.innerHTML = h;
        barre(); brancher();
      };
      var barre = function () {
        var nm = nbModifs(), inv = $$('input.gv.invalide', m).length;
        var b = $('#gv-barre', m); if (!b) return;
        b.className = 'bandeau ' + (inv ? 'danger' : nm || changees.length ? 'alerte' : 'info') + ' small';
        b.innerHTML = '<span class="ico">' + (inv ? '⚠️' : nm ? '✎' : 'ℹ️') + '</span><div>' + (nm ? '<b>' + nm + ' modification(s) non enregistrée(s)</b> (elles restent en mémoire si vous changez d\'onglet, mais pas si vous fermez la page).' : 'Aucune modification en cours.') +
          (changees.length ? '<br><b>' + changees.length + ' de vos modifications portent sur des valeurs changées dans le Google Sheet depuis</b> (' + esc(changees.slice(0, 6).join(' ; ')) + (changees.length > 6 ? '…' : '') + ') : vérifiez-les (la valeur « avant » est celle du Sheet).' : '') +
          (inv ? '<br><b>' + inv + ' cellule(s) non numérique(s)</b> (en rouge) : corrigez-les avant d\'enregistrer.' : '') + '</div>';
        $('#gv-enr', m).disabled = !nm || !!inv; $('#gv-annuler', m).disabled = !nm;
      };
      var majCellule = function (x) {
        var k = x.dataset.d + '\u0001' + x.dataset.i, v = lireNombre(x.value), av = k in orig ? orig[k] : null;
        x.classList.toggle('invalide', v !== v);
        if (v !== v) { x.style.background = '#f5b5b5'; delete G.modifs[k]; }
        else if ((v === null && av === null) || (v !== null && av !== null && Math.abs(v - av) <= 1e-12 * Math.max(1, Math.abs(av)))) { delete G.modifs[k]; x.style.background = v === null ? '#fbeaea' : ''; x.removeAttribute('title'); }
        else { G.modifs[k] = { district: x.dataset.d, indicateur: x.dataset.i, valeur: v, avant: av }; x.style.background = '#fff3b0'; x.title = 'Avant : ' + (ecrireNombre(av) || 'vide'); }
        var td = $('[data-manq="' + x.dataset.i + '"]', m);
        if (td) td.textContent = $$('input.gv[data-i="' + x.dataset.i + '"]', m).filter(function (y) { return lireNombre(y.value) === null; }).length;
        barre();
      };
      var brancher = function () {
        $('#gv-comp', m).onchange = function () { G.comp = this.value; G.ind = ''; rendre(); };
        $('#gv-ind', m).onchange = function () { G.ind = this.value; rendre(); };
        var tm; $('#gv-rech', m).oninput = function () { var v = this.value; clearTimeout(tm); tm = setTimeout(function () { G.rech = v; rendre(); var r = $('#gv-rech', m); r.focus(); r.setSelectionRange(v.length, v.length); }, 250); };
        $('#gv-manq', m).onchange = function () { G.manq = this.checked; rendre(); };
        $$('input.gv', m).forEach(function (x) {
          x.addEventListener('input', function () { majCellule(x); });
          x.addEventListener('keydown', function (ev) {
            if (ev.key !== 'Enter' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
            var r = Number(x.dataset.r) + (ev.key === 'ArrowUp' || (ev.key === 'Enter' && ev.shiftKey) ? -1 : 1);
            var y = $('input.gv[data-r="' + r + '"][data-c="' + x.dataset.c + '"]', m); if (y) { ev.preventDefault(); y.focus(); y.select(); }
          });
          x.addEventListener('paste', function (ev) {
            var t = (ev.clipboardData || window.clipboardData).getData('text');
            if (!/[\t\n]/.test(t.replace(/\r?\n$/, ''))) return; // une seule valeur : collage normal
            ev.preventDefault();
            var r0 = Number(x.dataset.r), c0 = Number(x.dataset.c), n = 0;
            t.replace(/\r/g, '').replace(/\n$/, '').split('\n').forEach(function (l, dr) {
              l.split('\t').forEach(function (val, dc) {
                var y = $('input.gv[data-r="' + (r0 + dr) + '"][data-c="' + (c0 + dc) + '"]', m);
                if (y) { y.value = val.trim(); majCellule(y); n++; }
              });
            });
            toast(n + ' cellule(s) collée(s) : vérifiez-les puis cliquez sur « Enregistrer ».', 'ok');
          });
        });
        $('#gv-annuler', m).onclick = function () { G.modifs = {}; rendre(); toast('Modifications annulées.', 'ok'); };
        $('#gv-relire', m).onclick = function () {
          var go = function () { var b = $('#gv-relire', m); b.disabled = true; A.chargerDonnees('complet').then(function () { vueGestion(m); toast('Données relues dans le Google Sheet.', 'ok'); }).catch(function (x) { toast(x.message, 'erreur'); }); };
          if (!nbModifs()) return go();
          A.confirmer('Relire le Google Sheet', '<p>Vos ' + nbModifs() + ' modification(s) non enregistrée(s) sont <b>conservées</b> et seront comparées aux valeurs relues.</p>', 'Relire').then(go);
        };
        $('#gv-csv', m).onclick = function () {
          var cs = cols(), qq = function (v) { v = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
          var txt = ['District;Région;' + cs.map(function (i) { return qq(i.id + ' – ' + i.libelle); }).join(';')].concat($$('#gv-table tbody tr', m).map(function (tr) {
            var ins = $$('input.gv', tr); return [qq(ins[0] ? ins[0].dataset.d : ''), qq(tr.children[1].textContent)].concat(ins.map(function (y) { return qq(y.value); })).join(';');
          })).join('\r\n');
          var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + txt], { type: 'text/csv' }));
          a.download = 'donnees_' + (G.ind || (G.comp === '*' ? 'toutes' : G.comp)).replace(/[^\wÀ-ÿ-]+/g, '_') + '.csv'; document.body.appendChild(a); a.click(); a.remove();
        };
        $('#gv-hist', m).onclick = function () {
          var b = this; adm('historiqueValeurs', { max: 300 }, b).then(function (r) {
            var lib = {}; inds.forEach(function (i) { lib[i.id] = i.libelle; });
            $('#gv-histo', m).innerHTML = '<div class="carte"><h2>Historique des modifications (' + r.total + ')</h2><p class="small muted">Les 300 plus récentes, la plus récente en premier. Liste complète : feuille « Historique_valeurs » du Google Sheet. Les imports en masse et les modifications faites directement dans le Sheet n\'y figurent pas (les imports sont notés dans la feuille « Journal »).</p>' +
              (r.lignes.length ? '<div class="table-wrap" style="max-height:420px"><table class="t"><thead><tr><th>Date</th><th>District</th><th>Indicateur</th><th class="n">Ancienne</th><th class="n">Nouvelle</th><th class="wrap">Motif</th></tr></thead><tbody>' +
                r.lignes.map(function (l) { return '<tr><td class="small">' + esc(l.horodatage.replace('T', ' ').slice(0, 16)) + '</td><td>' + esc(l.district) + '</td><td title="' + esc(lib[l.indicateur] || '') + '">' + esc(l.indicateur) + '</td><td class="n">' + (l.ancienne === null ? '<span class="muted">vide</span>' : esc(fmt(l.ancienne))) + '</td><td class="n">' + (l.nouvelle === null ? '<span class="muted">vide</span>' : esc(fmt(l.nouvelle))) + '</td><td class="wrap small">' + esc(l.motif) + '</td></tr>'; }).join('') +
                '</tbody></table></div>' : '<p class="muted">Aucune modification enregistrée depuis cet onglet.</p>') + '</div>';
            $('#gv-histo', m).scrollIntoView({ behavior: 'smooth', block: 'start' });
          }).catch(function (x) { toast(x.message, 'erreur'); });
        };
        $('#gv-enr', m).onclick = function () {
          var mods = Object.keys(G.modifs).map(function (k) { return G.modifs[k]; });
          if (!mods.length) return;
          var lib = {}; inds.forEach(function (i) { lib[i.id] = i.libelle; });
          G.fermerModale = A.modale('<h2>Enregistrer ' + mods.length + ' modification(s)</h2><div class="table-wrap" style="max-height:300px"><table class="t"><thead><tr><th>District</th><th>Indicateur</th><th class="n">Avant</th><th class="n">Après</th></tr></thead><tbody>' +
            mods.map(function (x) { return '<tr><td>' + esc(x.district) + '</td><td title="' + esc(lib[x.indicateur] || '') + '">' + esc(x.indicateur) + '</td><td class="n">' + (x.avant === null ? '<span class="muted">vide</span>' : esc(fmt(x.avant))) + '</td><td class="n"><b>' + (x.valeur === null ? 'vide (manquant)' : esc(fmt(x.valeur))) + '</b></td></tr>'; }).join('') +
            '</tbody></table></div><label class="champ" style="margin-top:10px"><span>Motif (facultatif, gardé dans l\'historique)</span><input type="text" id="gv-motif" maxlength="300" placeholder="ex. correction après vérification DHIS2 du 29/12"></label>' +
            '<p class="small muted">Les classements (feuille « Calculs ») sont recalculés après l\'enregistrement.</p><div class="actions" style="justify-content:flex-end"><button class="btn" data-fermer>Annuler</button><button class="btn primaire" id="gv-ok">Enregistrer dans le Google Sheet</button></div>',
            function (v, fermer) {
              $('#gv-ok', v).onclick = function () {
                var motif = $('#gv-motif', v).value, b = this;
                adm('modifierValeurs', { modifs: mods, motif: motif }, b).then(function (r) {
                  fermer(); G.modifs = {};
                  toast(r.nb + ' valeur(s) enregistrée(s) dans le Google Sheet.' + (r.doublons_retires ? ' ' + r.doublons_retires + ' ligne(s) en double retirée(s).' : ''), 'ok');
                  A.invaliderDonnees(); vueGestion(m);
                }).catch(function (x) { fermer(); if (x && x.message) toast(x.message, 'erreur'); });
              };
            });
        };
      };
      rendre();
    }).catch(function (x) { m.innerHTML = '<div class="bandeau danger"><span class="ico">⚠️</span><div>' + esc(x.message) + '</div></div>'; });
  }

  // ---------------------------------------------------------------- enregistrement
  A.enregistrerVue('connexion', { titre: 'Connexion', num: '⚙', rendu: vueConnexion, sansConnexion: true });
  A.enregistrerVue('indicateurs', { titre: 'Indicateurs & données', num: 'A', rendu: vueIndicateurs });
  A.enregistrerVue('gestion', { titre: 'Gestion des données', num: 'A+', rendu: vueGestion });
  A.enregistrerVue('pilotage', { titre: 'Pilotage du vote', num: 'B', rendu: vuePilotage, suivi: function () { if (!document.querySelector('.voile') && !document.activeElement.matches('input,select')) vuePilotage($('#contenu')); } });
  A.enregistrerVue('retenus', { titre: 'Indicateurs retenus', num: 'C', rendu: vueRetenus });
  A.vues.methodes.rendu = vueMethodesAdmin; A.vues.methodes.suivi = null;
  A.vues.poids.rendu = vuePoidsAdmin; A.vues.poids.suivi = null;
  A.ordreVues = ['connexion', 'indicateurs', 'gestion', 'pilotage', 'vote', 'resultats', 'simulation', 'retenus', 'methodes', 'poids', 'tableau'];
  A.vues.vote.num = 1; A.vues.resultats.num = 2; A.vues.simulation.num = 3; A.vues.retenus.num = 4; A.vues.methodes.num = 5; A.vues.poids.num = 6; A.vues.tableau.num = 7;
  A.vues.vote.separateur = true; A.vues.retenus.separateur = true;
})(App);
