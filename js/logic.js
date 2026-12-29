/*
 * logic.js — Logique « serveur » de l'atelier de priorisation PEV.
 *
 * Ce fichier est partagé :
 *   - par le backend Google Apps Script (il est recopié tel quel dans Code.gs) ;
 *   - par le mode démonstration du navigateur (stockage local).
 * Il ne dépend d'aucun environnement : toutes les lectures/écritures passent
 * par un objet « store » (voir SheetStore dans Code.gs et LocalStore dans api.js).
 *
 * Interface attendue du store :
 *   read(table) -> [objets]           write(table, lignes)      append(table, lignes)
 *   getConfig() -> {cle: valeur}      setConfig({cle: valeur})
 *   withLock(fn)                      now() -> texte ISO
 *   adminKey() -> clé admin attendue  (facultatif) genererCalculs(etat), lireCalculs()
 */
var Logic = (function () {
  'use strict';

  var SCHEMA = {
    Composantes: ['id', 'nom', 'ordre', 'couleur'],
    Indicateurs: ['id', 'composante', 'libelle', 'type', 'unite', 'sens', 'source', 'actif', 'retenu',
      'methode', 'parametre', 'poids_effectif', 'poids_equite', 'ordre'],
    Districts: ['region', 'district', 'code_carte'],
    Alias_districts: ['alias', 'district', 'ajoute_le'],
    Donnees: ['district', 'indicateur', 'valeur', 'periode', 'source'],
    Votes: ['horodatage', 'id_bulletin', 'tour', 'id_appareil', 'nom', 'composante', 'indicateur', 'nature'],
    Resultats_figes: ['tour', 'composante', 'indicateur', 'voix', 'rang', 'gagnant', 'horodatage'],
    Propositions_methodes: ['horodatage', 'id_appareil', 'nom', 'indicateur', 'methode', 'parametre', 'commentaire'],
    Journal: ['horodatage', 'action', 'detail'],
    Parametrages: ['id', 'horodatage', 'nom', 'auteur', 'id_appareil', 'description', 'contenu'],
    Historique_valeurs: ['horodatage', 'district', 'indicateur', 'ancienne_valeur', 'nouvelle_valeur', 'motif'],
    Resultats_tests: ['id_parametrage', 'nom_parametrage', 'horodatage', 'region', 'district', 'score_effectif', 'rang_effectif', 'classe_effectif',
      'score_equite', 'rang_equite', 'classe_equite', 'ecart_reduit_max', 'rang_union', 'classe_union', 'motif_union',
      'ecart_reduit_min', 'rang_intersection', 'classe_intersection', 'donnees_manquantes', 'scores_indicateurs']
  };

  var CONFIG_DEFAUT = {
    titre: 'Atelier de priorisation des indicateurs du PEV',
    vote_ouvert: 'NON',
    tour_actif: 1,
    nb_tours: 3,
    mode_tirage: 'sans_remise',
    votes_max_par_appareil: 1,
    report_abstention: 'OUI',
    votes_clos: 'NON',
    k_ecart_type: 1,
    manquants: 'neutre',
    valeur_neutre: 50,
    rafraichissement_s: 8,
    lien_utilisateur: '',
    parametres_valides: 'NON',
    maj: ''
  };

  var CONFIG_DESCRIPTION = {
    titre: "Titre affiché dans l'application",
    vote_ouvert: 'OUI = les participants peuvent voter au tour actif',
    tour_actif: 'Numéro du tour en cours',
    nb_tours: 'Nombre de tours prévus',
    mode_tirage: "sans_remise = l'indicateur gagnant d'un tour est retiré des listes des tours suivants ; avec_remise = tous les indicateurs restent en lice et les voix s'additionnent",
    votes_max_par_appareil: "Nombre de bulletins acceptés par appareil et par tour",
    report_abstention: "OUI = une abstention dans une composante donne un choix supplémentaire dans une autre composante",
    votes_clos: 'OUI = votes définitivement fermés, classement figé',
    k_ecart_type: 'Priorité 1 si score ≥ moyenne + k × écart-type',
    manquants: "neutre = une donnée manquante reçoit le score neutre ; renormaliser = l'indicateur manquant est ignoré et les poids restants sont ramenés à 100",
    valeur_neutre: 'Score attribué à une donnée manquante (mode neutre)',
    rafraichissement_s: 'Intervalle de rafraîchissement des résultats (secondes)',
    lien_utilisateur: 'Lien de travail à transmettre aux participants',
    parametres_valides: 'OUI quand méthodes et poids ont été validés en plénière',
    maj: 'Horodatage de la dernière modification'
  };

  var METHODES = {
    percentile: { nom: 'Rang percentile', param: false },
    minmax: { nom: 'Normalisation min-max', param: false },
    zscore: { nom: 'Score z (loi normale)', param: false },
    seuils: { nom: 'Seuils fixes', param: true },
    quantiles: { nom: 'Classes de quantiles', param: true },
    valeur: { nom: 'Valeur absolue (ordre croissant / décroissant)', param: false }
  };

  // ---------- utilitaires ----------
  function err(msg) { var e = new Error(msg); e.utilisateur = true; return e; }
  function str(v) { return v === null || v === undefined ? '' : String(v).trim(); }
  function num(v, def) {
    if (v === '' || v === null || v === undefined) return def;
    var n = Number(String(v).replace(',', '.'));
    return isFinite(n) ? n : def;
  }
  function oui(v) { return str(v).toUpperCase() === 'OUI'; }
  function config(store) {
    var c = store.getConfig() || {};
    var out = {};
    for (var k in CONFIG_DEFAUT) out[k] = (c[k] === undefined || c[k] === '') ? CONFIG_DEFAUT[k] : c[k];
    out.tour_actif = num(out.tour_actif, 1);
    out.nb_tours = num(out.nb_tours, 3);
    out.votes_max_par_appareil = num(out.votes_max_par_appareil, 1);
    out.k_ecart_type = num(out.k_ecart_type, 1);
    out.valeur_neutre = num(out.valeur_neutre, 50);
    out.rafraichissement_s = num(out.rafraichissement_s, 8);
    out.code_atelier_actif = !!str(c.code_atelier);
    return out;
  }
  function journal(store, action, detail) {
    try { store.append('Journal', [{ horodatage: store.now(), action: action, detail: detail || '' }]); } catch (e) { /* le journal ne doit jamais bloquer */ }
  }
  function indicateurs(store) {
    return store.read('Indicateurs').map(function (r) {
      return {
        id: str(r.id), composante: str(r.composante), libelle: str(r.libelle), type: str(r.type),
        unite: str(r.unite), sens: str(r.sens) === '-' ? '-' : '+', source: str(r.source),
        actif: str(r.actif) === '' ? true : oui(r.actif), retenu: oui(r.retenu),
        methode: METHODES[str(r.methode)] ? str(r.methode) : 'percentile', parametre: str(r.parametre),
        poids_effectif: num(r.poids_effectif, 0), poids_equite: num(r.poids_equite, 0), ordre: num(r.ordre, 0)
      };
    }).filter(function (i) { return i.id; }).sort(function (a, b) { return a.ordre - b.ordre; });
  }
  function composantes(store) {
    return store.read('Composantes').map(function (r) {
      return { id: str(r.id), nom: str(r.nom), ordre: num(r.ordre, 0), couleur: str(r.couleur) };
    }).filter(function (c) { return c.id; }).sort(function (a, b) { return a.ordre - b.ordre; });
  }
  function egaux(a, b) { // comparaison à temps constant (durée indépendante du contenu de la clé)
    a = String(a); b = String(b);
    var d = a.length ^ b.length;
    for (var i = 0; i < b.length; i++) d |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
    return d === 0;
  }
  function cleAdminValide(store, req) { var at = store.adminKey(); return !!(at && req && req.cle && egaux(str(req.cle), at)); }
  function verifierAdmin(store, req) {
    if (req && req._adminOk) return;
    var attendu = store.adminKey();
    if (!attendu) throw err("Aucune clé administrateur n'est définie dans le script (propriété ADMIN_KEY).");
    if (store.bloque && store.bloque('admin')) throw err('Trop d\'essais de clé administrateur incorrects : accès administrateur suspendu 15 minutes.');
    if (!egaux(str(req.cle), attendu)) { if (store.echec) store.echec('admin'); throw err('Clé administrateur incorrecte.'); }
    req._adminOk = true;
  }
  function cleFaible(k) { k = String(k || ''); return k.length < 16 || /changez|^demo$|^admin|^secret$|^1234/i.test(k); }

  // ---------- résultats des votes ----------
  function compterTour(votes, tour) {
    var voix = {}, abst = {}, bulletins = {}, participants = {};
    votes.forEach(function (v) {
      if (num(v.tour, 0) !== tour) return;
      bulletins[str(v.id_bulletin)] = true;
      participants[str(v.id_appareil) + '|' + str(v.nom)] = true;
      if (str(v.nature) === 'abstention') { abst[str(v.composante)] = (abst[str(v.composante)] || 0) + 1; return; }
      var id = str(v.indicateur);
      if (id) voix[id] = (voix[id] || 0) + 1;
    });
    return { voix: voix, abstentions: abst, nb_bulletins: Object.keys(bulletins).length, nb_participants: Object.keys(participants).length };
  }

  // Classement d'une liste d'indicateurs selon un dictionnaire de voix (rang « olympique » : ex aequo = même rang)
  function classer(liste, voix) {
    var l = liste.map(function (i) { return { indicateur: i.id, voix: voix[i.id] || 0 }; });
    l.sort(function (a, b) { return b.voix - a.voix || a.indicateur.localeCompare(b.indicateur); });
    var rang = 0, prec = null;
    l.forEach(function (x, k) { if (x.voix !== prec) { rang = k + 1; prec = x.voix; } x.rang = rang; });
    return l;
  }

  function resultats(store, cfg, inds, comps) {
    var votes = store.read('Votes');
    var figes = store.read('Resultats_figes');
    var actifs = inds.filter(function (i) { return i.actif; });
    var toursFiges = {};
    figes.forEach(function (f) { toursFiges[num(f.tour, 0)] = true; });
    var listeToursFiges = Object.keys(toursFiges).map(Number).sort(function (a, b) { return a - b; });

    // gagnants des tours figés
    var gagnants = {}; // id -> tour
    figes.forEach(function (f) { if (oui(f.gagnant) && !gagnants[str(f.indicateur)]) gagnants[str(f.indicateur)] = num(f.tour, 0); });

    // exclus du tour actif (sans remise : gagnants des tours précédents)
    var exclus = {};
    if (cfg.mode_tirage === 'sans_remise') {
      for (var id in gagnants) if (gagnants[id] < cfg.tour_actif) exclus[id] = gagnants[id];
    }

    var tour = compterTour(votes, cfg.tour_actif);
    var cumul = {};
    votes.forEach(function (v) { if (str(v.nature) !== 'abstention' && str(v.indicateur)) cumul[str(v.indicateur)] = (cumul[str(v.indicateur)] || 0) + 1; });

    var parComp = comps.map(function (c) {
      var liste = actifs.filter(function (i) { return i.composante === c.id; });
      var enLice = liste.filter(function (i) { return !exclus[i.id]; });
      var live = classer(enLice, tour.voix);
      // classement final de la composante
      var final;
      if (cfg.mode_tirage === 'sans_remise') {
        var tires = liste.filter(function (i) { return gagnants[i.id]; })
          .sort(function (a, b) { return gagnants[a.id] - gagnants[b.id] || (cumul[b.id] || 0) - (cumul[a.id] || 0); });
        var reste = classer(liste.filter(function (i) { return !gagnants[i.id]; }), cumul);
        final = [];
        var r = 0, precTour = null;
        tires.forEach(function (i, k) {
          if (gagnants[i.id] !== precTour) { r = k + 1; precTour = gagnants[i.id]; }
          final.push({ indicateur: i.id, voix: cumul[i.id] || 0, rang: r, tour_gagne: gagnants[i.id] });
        });
        var base = tires.length;
        reste.forEach(function (x) { final.push({ indicateur: x.indicateur, voix: x.voix, rang: base + x.rang, tour_gagne: null }); });
      } else {
        final = classer(liste, cumul).map(function (x) { x.tour_gagne = gagnants[x.indicateur] || null; return x; });
      }
      return {
        composante: c.id, live: live, final: final,
        abstentions: tour.abstentions[c.id] || 0,
        exclus: liste.filter(function (i) { return exclus[i.id]; }).map(function (i) { return { indicateur: i.id, tour: exclus[i.id] }; })
      };
    });

    var figesParTour = {};
    figes.forEach(function (f) {
      var t = num(f.tour, 0);
      (figesParTour[t] = figesParTour[t] || []).push({ composante: str(f.composante), indicateur: str(f.indicateur), voix: num(f.voix, 0), rang: num(f.rang, 0), gagnant: oui(f.gagnant) });
    });
    return {
      tour_actif: cfg.tour_actif, vote_ouvert: oui(cfg.vote_ouvert), votes_clos: oui(cfg.votes_clos),
      nb_bulletins: tour.nb_bulletins, nb_participants: tour.nb_participants,
      composantes: parComp, tours_figes: listeToursFiges, figes: figesParTour
    };
  }

  // ---------- actions publiques ----------
  function etat(store, req) {
    var cfg = config(store);
    var inds = indicateurs(store), comps = composantes(store);
    var res = resultats(store, cfg, inds, comps);
    var out = {
      config: cfg, composantes: comps, indicateurs: inds, resultats: res,
      methodes: METHODES, initialise: comps.length > 0
    };
    if (req && req.id_appareil) {
      var n = {};
      store.read('Votes').forEach(function (v) {
        if (str(v.id_appareil) === str(req.id_appareil) && num(v.tour, 0) === cfg.tour_actif) n[str(v.id_bulletin)] = true;
      });
      out.appareil = { bulletins_tour: Object.keys(n).length, restant: Math.max(0, cfg.votes_max_par_appareil - Object.keys(n).length) };
    }
    return out;
  }

  /* req.bulletin = { composantes: { <id>: { abstention: bool, choix: [ids] } } } */
  function voter(store, req) {
    var nom = str(req.nom), app = str(req.id_appareil);
    if (!nom) throw err('Le nom du participant est obligatoire.');
    if (!app) throw err("Identifiant d'appareil manquant.");
    return store.withLock(function () {
      var cfg = config(store);
      if (oui(cfg.votes_clos)) throw err('Les votes sont clos.');
      if (!oui(cfg.vote_ouvert)) throw err("Le vote n'est pas ouvert.");
      if (num(req.tour, -1) !== cfg.tour_actif) throw err('Le tour a changé (tour actif : ' + cfg.tour_actif + '). Rechargez la fiche.');
      var inds = indicateurs(store), comps = composantes(store);
      var res = resultats(store, cfg, inds, comps);
      var exclus = {};
      res.composantes.forEach(function (c) { c.exclus.forEach(function (x) { exclus[x.indicateur] = true; }); });
      var parId = {};
      inds.forEach(function (i) { parId[i.id] = i; });

      var deja = {}, idReq = /^[A-Za-z0-9_-]{8,60}$/.test(str(req.id_requete)) ? 'B-' + str(req.id_requete) : '';
      store.read('Votes').forEach(function (v) {
        if (str(v.id_appareil) === app && num(v.tour, 0) === cfg.tour_actif) deja[str(v.id_bulletin)] = true;
      });
      // même bulletin renvoyé (réponse perdue, nouvel essai automatique) : déjà enregistré, on ne le compte pas deux fois
      if (idReq && deja[idReq]) return { ok: true, id_bulletin: idReq, deja_enregistre: true, restant: Math.max(0, cfg.votes_max_par_appareil - Object.keys(deja).length) };
      if (Object.keys(deja).length >= cfg.votes_max_par_appareil) {
        throw err('Nombre maximal de bulletins atteint pour cet appareil au tour ' + cfg.tour_actif + ' (' + cfg.votes_max_par_appareil + ').');
      }

      var b = (req.bulletin && req.bulletin.composantes) || {};
      var nbAbst = 0, nbSupp = 0, vus = {}, lignes = [];
      var idB = idReq || ('B' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36));
      var h = store.now();
      // une composante sans indicateur actif disponible (vide, ou tous retirés en tirage sans remise) n'est pas soumise au vote
      comps.filter(function (c) { return inds.some(function (i) { return i.actif && !exclus[i.id] && i.composante === c.id; }); }).forEach(function (c) {
        var e = b[c.id] || { abstention: false, choix: [] };
        var choix = (e.choix || []).map(str).filter(Boolean);
        if (e.abstention) {
          if (choix.length) throw err('Composante « ' + c.nom + ' » : abstention et choix sont incompatibles.');
          nbAbst++;
          lignes.push({ horodatage: h, id_bulletin: idB, tour: cfg.tour_actif, id_appareil: app, nom: nom, composante: c.id, indicateur: '', nature: 'abstention' });
          return;
        }
        if (!choix.length) throw err('Composante « ' + c.nom + ' » : choisissez un indicateur ou abstenez-vous.');
        choix.forEach(function (id, k) {
          var i = parId[id];
          if (!i || !i.actif) throw err('Indicateur inconnu ou inactif : ' + id);
          if (i.composante !== c.id) throw err("L'indicateur " + id + " n'appartient pas à la composante « " + c.nom + ' ».');
          if (exclus[id]) throw err("L'indicateur " + id + ' a déjà été retenu à un tour précédent (tirage sans remise).');
          if (vus[id]) throw err("L'indicateur " + id + ' est choisi deux fois.');
          vus[id] = true;
          if (k > 0) nbSupp++;
          lignes.push({ horodatage: h, id_bulletin: idB, tour: cfg.tour_actif, id_appareil: app, nom: nom, composante: c.id, indicateur: id, nature: k === 0 ? 'choix' : 'report' });
        });
      });
      if (nbSupp > 0 && !oui(cfg.report_abstention)) throw err("Le report d'abstention n'est pas autorisé : un seul indicateur par composante.");
      if (nbSupp > nbAbst) throw err('Trop de choix supplémentaires : ' + nbSupp + ' pour ' + nbAbst + ' abstention(s).');
      store.append('Votes', lignes);
      return { ok: true, id_bulletin: idB, restant: cfg.votes_max_par_appareil - Object.keys(deja).length - 1 };
    });
  }

  function proposerMethode(store, req) {
    var nom = str(req.nom);
    if (!nom) throw err('Le nom du participant est obligatoire.');
    var props = (req.propositions || []).filter(function (p) { return METHODES[str(p.methode)]; });
    if (!props.length) throw err('Aucune proposition valide.');
    var h = store.now();
    store.append('Propositions_methodes', props.map(function (p) {
      return { horodatage: h, id_appareil: str(req.id_appareil), nom: nom, indicateur: str(p.indicateur), methode: str(p.methode), parametre: str(p.parametre), commentaire: str(p.commentaire) };
    }));
    return { ok: true, nb: props.length };
  }

  function propositions(store) {
    var t = {};
    store.read('Propositions_methodes').forEach(function (p) {
      var k = str(p.indicateur);
      t[k] = t[k] || {};
      var m = str(p.methode) + (str(p.parametre) ? ' (' + str(p.parametre) + ')' : '');
      t[k][m] = (t[k][m] || 0) + 1;
    });
    return t;
  }

  function donnees(store, req) {
    var cfg = config(store);
    var inds = indicateurs(store);
    var filtre = req && req.tous ? null : {};
    if (filtre) inds.forEach(function (i) { if (i.retenu) filtre[i.id] = true; });
    var vals = store.read('Donnees').filter(function (d) { return !filtre || filtre[str(d.indicateur)]; })
      .map(function (d) { var v = num(d.valeur, null); return [str(d.district), str(d.indicateur), v]; });
    var out = {
      config: cfg, indicateurs: inds, composantes: composantes(store),
      districts: store.read('Districts').map(function (d) { return { region: str(d.region), district: str(d.district), code_carte: str(d.code_carte) }; }),
      valeurs: vals, propositions: propositions(store), parametrages: listeParametrages(store),
      alias_districts: store.read('Alias_districts').map(function (r) { return [str(r.alias), str(r.district)]; }).filter(function (x) { return x[0] && x[1]; })
    };
    if (store.lireCalculs) { try { out.calculs_sheet = store.lireCalculs(); } catch (e) { out.calculs_sheet = null; } }
    return out;
  }

  // ---------- actions administrateur ----------
  function initialiser(store, req) {
    verifierAdmin(store, req);
    return store.withLock(function () {
      if (store.preparer) store.preparer(SCHEMA, CONFIG_DESCRIPTION);
      var cfg = store.getConfig() || {};
      var manque = {};
      for (var k in CONFIG_DEFAUT) if (cfg[k] === undefined || cfg[k] === '') manque[k] = CONFIG_DEFAUT[k];
      if (Object.keys(manque).length) store.setConfig(manque);
      var s = req.seed;
      if (s && (req.remplacer || store.read('Indicateurs').length === 0)) {
        var comps = [], vus = {};
        var couleurs = ['#1b6ca8', '#b5541c', '#2f7d4f', '#7a4fa0', '#a8326e', '#5b6b2f'];
        s.indicateurs.forEach(function (i) {
          if (!vus[i.composante]) { vus[i.composante] = true; comps.push({ id: i.composante, nom: i.composante, ordre: comps.length + 1, couleur: couleurs[comps.length % couleurs.length] }); }
        });
        store.write('Composantes', comps);
        store.write('Indicateurs', s.indicateurs.map(function (i, k) {
          return { id: i.id, composante: i.composante, libelle: i.libelle, type: i.type, unite: i.unite, sens: i.sens || '+', source: i.source,
            actif: i.actif === false ? 'NON' : 'OUI', retenu: 'NON', methode: 'percentile', parametre: '', poids_effectif: 0, poids_equite: 0, ordre: k + 1 };
        }));
        store.write('Districts', s.districts.map(function (d) { return { region: d.region, district: d.district, code_carte: d.district }; }));
        store.write('Donnees', s.valeurs.map(function (v) {
          return { district: v[0], indicateur: v[1], valeur: v[2] === null ? '' : v[2], periode: '', source: s.source || '' };
        }));
        journal(store, 'initialiser', 'Données de départ chargées (' + s.indicateurs.length + ' indicateurs, ' + s.districts.length + ' districts)');
      } else {
        journal(store, 'initialiser', 'Structure vérifiée');
      }
      return { ok: true };
    });
  }

  function verifier(store, req) { verifierAdmin(store, req); return { ok: true, cle_faible: cleFaible(store.adminKey()), code_atelier_actif: !!str((store.getConfig() || {}).code_atelier) }; }

  var CLES_MODIFIABLES = ['titre', 'nb_tours', 'mode_tirage', 'votes_max_par_appareil', 'report_abstention', 'k_ecart_type',
    'manquants', 'valeur_neutre', 'rafraichissement_s', 'lien_utilisateur'];

  function sauverConfig(store, req) {
    verifierAdmin(store, req);
    var c = req.config || {}, maj = {};
    CLES_MODIFIABLES.forEach(function (k) { if (c[k] !== undefined) maj[k] = c[k]; });
    if (maj.mode_tirage && ['sans_remise', 'avec_remise'].indexOf(maj.mode_tirage) < 0) throw err('Mode de tirage invalide.');
    if (maj.nb_tours !== undefined && !(num(maj.nb_tours, 0) >= 1)) throw err('Le nombre de tours doit être ≥ 1.');
    if (maj.votes_max_par_appareil !== undefined && !(num(maj.votes_max_par_appareil, 0) >= 1)) throw err('Le nombre de votes par appareil doit être ≥ 1.');
    if (maj.manquants && ['neutre', 'renormaliser'].indexOf(maj.manquants) < 0) throw err('Traitement des données manquantes invalide.');
    var cfg = config(store);
    if (Number(cfg.tour_actif) > 1 || store.read('Votes').length) {
      if (maj.mode_tirage && maj.mode_tirage !== cfg.mode_tirage) throw err('Le mode de tirage ne peut plus être changé : des votes existent. Réinitialisez les votes d\'abord.');
    }
    if (c.code_atelier !== undefined && c.code_atelier !== null) {
      var code = str(c.code_atelier);
      if (code && (code.length < 4 || code.length > 40)) throw err('Le code d\'atelier doit compter de 4 à 40 caractères.');
      maj.code_atelier = code;
    }
    maj.maj = store.now();
    store.setConfig(maj);
    if (maj.code_atelier !== undefined) maj.code_atelier = maj.code_atelier ? '(défini)' : '(supprimé)';
    journal(store, 'config', JSON.stringify(maj));
    var calc = null;
    if (indicateurs(store).some(function (i) { return i.retenu; })) calc = regenerer(store);
    return { ok: true, calculs: calc };
  }

  function sauverIndicateurs(store, req) {
    verifierAdmin(store, req);
    var liste = req.indicateurs || [], comps = req.composantes;
    var ids = {};
    liste.forEach(function (i) {
      if (!str(i.id) || !str(i.libelle) || !str(i.composante)) throw err('Chaque indicateur doit avoir un code, un libellé et une composante.');
      if (ids[str(i.id)]) throw err('Code en double : ' + i.id);
      ids[str(i.id)] = true;
    });
    return store.withLock(function () {
      verifierVersions(store, req, ['Composantes', 'Indicateurs']);
      if (comps) {
        store.write('Composantes', comps.map(function (c, k) { return { id: str(c.id), nom: str(c.nom) || str(c.id), ordre: k + 1, couleur: str(c.couleur) }; }));
      }
      var existants = {};
      indicateurs(store).forEach(function (i) { existants[i.id] = i; });
      store.write('Indicateurs', liste.map(function (i, k) {
        var e = existants[str(i.id)] || {};
        function v(n, d) { return i[n] !== undefined ? i[n] : (e[n] !== undefined ? e[n] : d); }
        return {
          id: str(i.id), composante: str(i.composante), libelle: str(i.libelle), type: str(v('type', '')), unite: str(v('unite', '')),
          sens: v('sens', '+') === '-' ? '-' : '+', source: str(v('source', '')), actif: v('actif', true) ? 'OUI' : 'NON',
          retenu: v('retenu', false) ? 'OUI' : 'NON', methode: v('methode', 'percentile'), parametre: str(v('parametre', '')),
          poids_effectif: num(v('poids_effectif', 0), 0), poids_equite: num(v('poids_equite', 0), 0), ordre: k + 1
        };
      }));
      journal(store, 'indicateurs', liste.length + ' indicateurs enregistrés');
      return { ok: true };
    });
  }

  /* req.valeurs = [[district, indicateur, valeur], ...] ; req.remplacer_indicateurs = [ids] à remplacer entièrement */
  function importerDonnees(store, req) {
    verifierAdmin(store, req);
    var vals = req.valeurs || [];
    return store.withLock(function () {
      var districts = {};
      store.read('Districts').forEach(function (d) { districts[str(d.district)] = true; });
      var inconnus = {};
      if (req.districts) {
        // ajout éventuel de districts
        var exist = store.read('Districts');
        req.districts.forEach(function (d) {
          if (!districts[str(d.district)]) { exist.push({ region: str(d.region), district: str(d.district), code_carte: str(d.code_carte || d.district) }); districts[str(d.district)] = true; }
        });
        store.write('Districts', exist);
      }
      vals.forEach(function (v) { if (!districts[str(v[0])]) inconnus[str(v[0])] = true; });
      if (req.alias && req.alias.length) {
        var dejaA = {};
        store.read('Alias_districts').forEach(function (r) { dejaA[Noms.cle(r.alias)] = true; });
        var nouveaux = [];
        req.alias.forEach(function (x) {
          var al = str(x[0]), di = str(x[1]), kk = Noms.cle(al);
          if (!al || !districts[di] || !kk || dejaA[kk]) return;
          dejaA[kk] = true; nouveaux.push({ alias: al, district: di, ajoute_le: store.now() });
        });
        if (nouveaux.length) { store.append('Alias_districts', nouveaux); journal(store, 'alias', nouveaux.length + ' correspondance(s) de noms de districts mémorisée(s)'); }
      }
      if (Object.keys(inconnus).length) throw err('Districts inconnus : ' + Object.keys(inconnus).slice(0, 10).join(', ') + (Object.keys(inconnus).length > 10 ? '…' : '') + '. Vérifiez l\'orthographe ou ajoutez-les.');
      var cible = {};
      vals.forEach(function (v) { cible[str(v[1])] = true; });
      (req.remplacer_indicateurs || []).forEach(function (id) { cible[str(id)] = true; });
      var garde = store.read('Donnees').filter(function (d) { return !cible[str(d.indicateur)]; });
      var src = str(req.source), per = str(req.periode);
      vals.forEach(function (v) {
        var x = v[2];
        garde.push({ district: str(v[0]), indicateur: str(v[1]), valeur: (x === null || x === undefined || x === '') ? '' : num(x, ''), periode: per, source: src });
      });
      store.write('Donnees', garde);
      journal(store, 'donnees', vals.length + ' valeurs importées pour ' + Object.keys(cible).join(', '));
      var calc = indicateurs(store).some(function (i) { return i.retenu; }) ? regenerer(store) : null;
      return { ok: true, nb: vals.length, calculs: calc };
    });
  }

  function piloterVote(store, req) {
    verifierAdmin(store, req);
    return store.withLock(function () {
      var cfg = config(store);
      var op = str(req.operation);
      var maj = {};
      if (op === 'ouvrir') {
        if (oui(cfg.votes_clos)) throw err('Les votes sont clos. Rouvrez-les d\'abord.');
        var figeT = store.read('Resultats_figes').some(function (f) { return num(f.tour, 0) === cfg.tour_actif; });
        if (figeT) throw err('Le tour ' + cfg.tour_actif + ' est déjà figé. Passez au tour suivant.');
        maj.vote_ouvert = 'OUI';
      } else if (op === 'suspendre') {
        maj.vote_ouvert = 'NON';
      } else if (op === 'fermer_tour') {
        figerTour(store, cfg);
        maj.vote_ouvert = 'NON';
      } else if (op === 'tour_suivant') {
        var fige = store.read('Resultats_figes').some(function (f) { return num(f.tour, 0) === cfg.tour_actif; });
        if (!fige) throw err('Fermez d\'abord le tour ' + cfg.tour_actif + '.');
        if (cfg.tour_actif >= cfg.nb_tours) throw err('Dernier tour atteint (' + cfg.nb_tours + '). Augmentez le nombre de tours ou clôturez les votes.');
        maj.tour_actif = cfg.tour_actif + 1;
        maj.vote_ouvert = req.ouvrir ? 'OUI' : 'NON';
      } else if (op === 'clore') {
        var figeC = store.read('Resultats_figes').some(function (f) { return num(f.tour, 0) === cfg.tour_actif; });
        if (!figeC && store.read('Votes').some(function (v) { return num(v.tour, 0) === cfg.tour_actif; })) figerTour(store, cfg);
        maj.vote_ouvert = 'NON';
        maj.votes_clos = 'OUI';
      } else if (op === 'rouvrir') {
        maj.votes_clos = 'NON';
      } else if (op === 'reinitialiser') {
        if (str(req.confirmation) !== 'REINITIALISER') throw err('Confirmation manquante.');
        store.write('Votes', []);
        store.write('Resultats_figes', []);
        maj.tour_actif = 1; maj.vote_ouvert = 'NON'; maj.votes_clos = 'NON';
      } else {
        throw err('Opération inconnue : ' + op);
      }
      maj.maj = store.now();
      store.setConfig(maj);
      journal(store, 'vote:' + op, JSON.stringify(maj));
      return { ok: true };
    });
  }

  function figerTour(store, cfg) {
    var inds = indicateurs(store), comps = composantes(store);
    var res = resultats(store, cfg, inds, comps);
    var h = store.now();
    var lignes = [];
    res.composantes.forEach(function (c) {
      var max = c.live.length ? c.live[0].voix : 0;
      c.live.forEach(function (x) {
        lignes.push({ tour: cfg.tour_actif, composante: c.composante, indicateur: x.indicateur, voix: x.voix, rang: x.rang,
          gagnant: (max > 0 && x.voix === max) ? 'OUI' : 'NON', horodatage: h });
      });
    });
    var autres = store.read('Resultats_figes').filter(function (f) { return num(f.tour, 0) !== cfg.tour_actif; });
    store.write('Resultats_figes', autres.concat(lignes));
  }

  // ---------- conflits d'écriture ----------
  // req.versions_connues = versions des feuilles au moment où la page a chargé les données qu'elle renvoie.
  // Si l'une des feuilles que l'action va réécrire a changé depuis (autre administrateur, modification manuelle),
  // on refuse, sauf si l'utilisateur confirme (req.forcer).
  function verifierVersions(store, req, tables) {
    if (!store.versions || !req.versions_connues || req.forcer) return;
    var v = store.versions() || {}, k = req.versions_connues, changees = [];
    tables.forEach(function (t) { if (k[t] !== undefined && (Number(v[t]) || 0) !== (Number(k[t]) || 0)) changees.push(t); });
    if (!changees.length) return;
    var j = store.read('Journal'), der = j.length ? j[j.length - 1] : null;
    var e = err('Conflit d\'écriture : la feuille ' + changees.join(', ') + ' a été modifiée depuis le chargement de cette page' +
      (der ? ' (dernière action enregistrée : « ' + str(der.action) + ' » le ' + str(der.horodatage) + ')' : '') + '. Rien n\'a été enregistré.');
    e.conflit = { feuilles: changees, derniere: der ? { horodatage: str(der.horodatage), action: str(der.action), detail: str(der.detail).slice(0, 160) } : null };
    throw e;
  }

  function sauverRetenus(store, req) {
    verifierAdmin(store, req);
    var ids = {};
    (req.retenus || []).forEach(function (id) { ids[str(id)] = true; });
    return store.withLock(function () {
      verifierVersions(store, req, ['Indicateurs']);
      var rows = store.read('Indicateurs').map(function (r) { r.retenu = ids[str(r.id)] ? 'OUI' : 'NON'; return r; });
      store.write('Indicateurs', rows);
      journal(store, 'retenus', Object.keys(ids).join(', '));
      return { ok: true };
    });
  }

  function verifierParametre(methode, p) {
    if (methode === 'seuils') {
      var s = String(p || '').split(/[;|]/).map(function (x) { return Number(String(x).trim().replace(',', '.')); });
      if (!s.length || s.some(function (x) { return !isFinite(x); })) throw err('Seuils invalides : « ' + p + ' » (exemple : 50;80).');
      for (var k = 1; k < s.length; k++) if (s[k] <= s[k - 1]) throw err('Les seuils doivent être croissants : « ' + p + ' ».');
    }
    if (methode === 'quantiles') {
      var q = Number(p);
      if (!(q >= 2 && q <= 10 && Math.round(q) === q)) throw err('Nombre de classes de quantiles invalide : « ' + p + ' » (entier de 2 à 10).');
    }
  }

  function sauverMethodes(store, req) {
    verifierAdmin(store, req);
    var m = {};
    (req.methodes || []).forEach(function (x) {
      if (!METHODES[str(x.methode)]) throw err('Méthode inconnue : ' + x.methode);
      verifierParametre(str(x.methode), str(x.parametre));
      m[str(x.indicateur)] = x;
    });
    return store.withLock(function () {
      verifierVersions(store, req, ['Indicateurs']);
      var rows = store.read('Indicateurs').map(function (r) {
        var x = m[str(r.id)];
        if (x) { r.methode = str(x.methode); r.parametre = str(x.parametre); if (x.sens) r.sens = x.sens === '-' ? '-' : '+'; }
        return r;
      });
      store.write('Indicateurs', rows);
      journal(store, 'methodes', JSON.stringify(req.methodes));
      var calc = regenerer(store);
      return { ok: true, calculs: calc };
    });
  }

  function sauverPoids(store, req) {
    verifierAdmin(store, req);
    var p = {}, te = 0, tq = 0;
    (req.poids || []).forEach(function (x) {
      var e = num(x.poids_effectif, NaN), q = num(x.poids_equite, NaN);
      if (!(e >= 0) || !(q >= 0)) throw err('Poids invalide pour ' + x.indicateur + ' (nombre ≥ 0 attendu).');
      p[str(x.indicateur)] = { e: e, q: q }; te += e; tq += q;
    });
    if (Math.abs(te - 100) > 0.01) throw err('Le total des poids « orienté effectif » vaut ' + Math.round(te * 100) / 100 + ' au lieu de 100.');
    if (Math.abs(tq - 100) > 0.01) throw err('Le total des poids « orienté équité » vaut ' + Math.round(tq * 100) / 100 + ' au lieu de 100.');
    return store.withLock(function () {
      verifierVersions(store, req, ['Indicateurs']);
      var rows = store.read('Indicateurs').map(function (r) {
        var x = p[str(r.id)];
        if (x) { r.poids_effectif = x.e; r.poids_equite = x.q; } else if (oui(r.retenu)) { r.poids_effectif = 0; r.poids_equite = 0; }
        return r;
      });
      store.write('Indicateurs', rows);
      store.setConfig({ parametres_valides: req.valider ? 'OUI' : 'NON', maj: store.now() });
      journal(store, 'poids', JSON.stringify(req.poids));
      var calc = regenerer(store);
      return { ok: true, calculs: calc };
    });
  }

  function regenerer(store) {
    if (!store.genererCalculs) return null;
    var cfg = config(store);
    var inds = indicateurs(store).filter(function (i) { return i.retenu; });
    var districts = store.read('Districts').map(function (d) { return { region: str(d.region), district: str(d.district) }; });
    return store.genererCalculs({ config: cfg, indicateurs: inds, districts: districts });
  }

  function genererFormules(store, req) {
    verifierAdmin(store, req);
    return { ok: true, calculs: regenerer(store) };
  }

  function listeVotes(store, req) {
    verifierAdmin(store, req);
    return { votes: store.read('Votes'), propositions: store.read('Propositions_methodes'), journal: store.read('Journal').slice(-200) };
  }

  // ---------- paramétrages enregistrés (simulateur) ----------
  function listeParametrages(store) {
    return store.read('Parametrages').map(function (r) {
      var c = null;
      try { c = JSON.parse(str(r.contenu)); } catch (e) { c = null; }
      return { id: str(r.id), horodatage: str(r.horodatage), nom: str(r.nom), auteur: str(r.auteur), id_appareil: str(r.id_appareil), description: str(r.description), contenu: c };
    }).filter(function (p) { return p.id && p.contenu; });
  }
  var CHAMPS_RES = ['score_effectif', 'rang_effectif', 'classe_effectif', 'score_equite', 'rang_equite', 'classe_equite', 'ecart_reduit_max', 'rang_union',
    'classe_union', 'motif_union', 'ecart_reduit_min', 'rang_intersection', 'classe_intersection', 'donnees_manquantes', 'scores_indicateurs'];
  function lignesResultats(resultats, id, nom, quand) {
    if (!resultats) return [];
    if (!Array.isArray(resultats)) throw err('Résultats du test illisibles.');
    if (resultats.length > 2000) throw err('Trop de lignes de résultats.');
    return resultats.map(function (r) {
      var l = { id_parametrage: id, nom_parametrage: nom, horodatage: quand, region: str(r.region), district: str(r.district) };
      CHAMPS_RES.forEach(function (c) { var v = r[c]; l[c] = (v === null || v === undefined) ? '' : (typeof v === 'number' ? v : str(v)); });
      return l;
    });
  }
  /* Import d'un fichier JSON « données » exporté par l'application (sauvegarde ou transfert entre classeurs).
     req.sauvegarde : contenu du fichier ; req.parties : { indicateurs, valeurs, officiel, parametrages } (booléens) ;
     req.correspondances : { nom de district du fichier : district du classeur } (noms déjà rapprochés et validés par l'administrateur).
     Rien n'est jamais supprimé : un indicateur ou un paramétrage absent du fichier est conservé. */
  function importerSauvegarde(store, req) {
    verifierAdmin(store, req);
    var sv = req.sauvegarde, pa = req.parties || {};
    if (!sv || typeof sv !== 'object' || sv.type !== 'donnees-priorisation-pev') throw err('Fichier non reconnu : un fichier « données » exporté par cette application est attendu.');
    if (!pa.indicateurs && !pa.valeurs && !pa.officiel && !pa.parametrages) throw err('Cochez au moins une partie à importer.');
    var corr = req.correspondances || {};
    return store.withLock(function () {
      if (pa.indicateurs || pa.officiel) verifierVersions(store, req, ['Composantes', 'Indicateurs']);
      var bilan = { composantes_ajoutees: [], indicateurs_ajoutes: [], indicateurs_mis_a_jour: [], valeurs: 0, indicateurs_valeurs: [], valeurs_ignorees: 0,
        indicateurs_inconnus: [], officiel: 0, parametrages_ajoutes: [], parametrages_deja: [] };
      var inds = store.read('Indicateurs'), parId = {};
      inds.forEach(function (r) { parId[str(r.id)] = r; });
      if (pa.indicateurs) {
        var comps = store.read('Composantes'), cId = {};
        comps.forEach(function (c) { cId[str(c.id)] = c; });
        (sv.composantes || []).forEach(function (c) {
          var id = str(c.id); if (!id) return;
          if (cId[id]) { if (str(c.nom)) cId[id].nom = str(c.nom); if (str(c.couleur)) cId[id].couleur = str(c.couleur); }
          else { cId[id] = { id: id, nom: str(c.nom) || id, ordre: comps.length + 1, couleur: str(c.couleur) || '#5b6b2f' }; comps.push(cId[id]); bilan.composantes_ajoutees.push(id); }
        });
        (sv.indicateurs || []).forEach(function (i) {
          var id = str(i.id); if (!id || !str(i.libelle) || !str(i.composante)) return;
          if (!cId[str(i.composante)]) { cId[str(i.composante)] = { id: str(i.composante), nom: str(i.composante), ordre: comps.length + 1, couleur: '#5b6b2f' }; comps.push(cId[str(i.composante)]); bilan.composantes_ajoutees.push(str(i.composante)); }
          var desc = { composante: str(i.composante), libelle: str(i.libelle), type: str(i.type), unite: str(i.unite), sens: i.sens === '-' ? '-' : '+', source: str(i.source), actif: i.actif === false ? 'NON' : 'OUI' };
          var e = parId[id];
          if (e) {
            var change = Object.keys(desc).some(function (k) { return str(e[k]) !== str(desc[k]) && !(k === 'actif' && oui(e[k]) === oui(desc[k])) && !(k === 'sens' && (str(e[k]) === '-' ? '-' : '+') === desc[k]); });
            Object.keys(desc).forEach(function (k) { e[k] = desc[k]; });
            if (change) bilan.indicateurs_mis_a_jour.push(id);
          } else {
            var n = Object.assign({ id: id, retenu: 'NON', methode: 'percentile', parametre: '', poids_effectif: 0, poids_equite: 0, ordre: inds.length + 1 }, desc);
            inds.push(n); parId[id] = n; bilan.indicateurs_ajoutes.push(id);
          }
        });
        store.write('Composantes', comps.map(function (c, k) { return { id: str(c.id), nom: str(c.nom), ordre: k + 1, couleur: str(c.couleur) }; }));
      }
      if (pa.officiel) {
        var off = {};
        (sv.indicateurs || []).forEach(function (i) { if (parId[str(i.id)]) off[str(i.id)] = i; });
        inds.forEach(function (r) {
          var i = off[str(r.id)];
          if (!i) { r.retenu = 'NON'; return; }
          r.retenu = i.retenu ? 'OUI' : 'NON';
          if (METHODES[str(i.methode)]) { try { verifierParametre(str(i.methode), str(i.parametre)); r.methode = str(i.methode); r.parametre = str(i.parametre); } catch (x) { /* mode invalide : conservé */ } }
          r.poids_effectif = num(i.poids_effectif, 0); r.poids_equite = num(i.poids_equite, 0);
          if (i.retenu) bilan.officiel++;
        });
        store.setConfig({ parametres_valides: 'NON', maj: store.now() });
        if (sv.config && num(sv.config.k_ecart_type, NaN) >= 0) store.setConfig({ k_ecart_type: num(sv.config.k_ecart_type, 1) });
      }
      if (pa.indicateurs || pa.officiel) store.write('Indicateurs', inds);
      if (pa.valeurs) {
        var connus = {};
        store.read('Districts').forEach(function (d) { connus[str(d.district)] = true; });
        var parInd = {}, inconnus = {};
        (sv.valeurs || []).forEach(function (v) {
          var di = corr[str(v[0])] || (connus[str(v[0])] ? str(v[0]) : ''), id = str(v[1]);
          if (!parId[id]) { inconnus[id] = true; bilan.valeurs_ignorees++; return; }
          if (!di || !connus[di]) { bilan.valeurs_ignorees++; return; }
          var x = v[2];
          (parInd[id] = parInd[id] || {})[di] = (x === null || x === undefined || x === '') ? '' : num(x, '');
        });
        var ids = Object.keys(parInd);
        if (ids.length) {
          var garde = store.read('Donnees').filter(function (d) { return !parInd[str(d.indicateur)]; });
          var src = 'Import JSON' + (sv.exporte_le ? ' (export du ' + str(sv.exporte_le).slice(0, 10) + ')' : '');
          ids.forEach(function (id) { for (var di in parInd[id]) { garde.push({ district: di, indicateur: id, valeur: parInd[id][di], periode: '', source: src }); bilan.valeurs++; } });
          store.write('Donnees', garde);
        }
        bilan.indicateurs_valeurs = ids; bilan.indicateurs_inconnus = Object.keys(inconnus);
      }
      if (pa.parametrages) {
        var rows = store.read('Parametrages'), noms = {};
        rows.forEach(function (r) { noms[str(r.nom).toLowerCase()] = true; });
        var nouv = [];
        (sv.parametrages || []).forEach(function (p, k) {
          var nom = str(p.nom).slice(0, 100); if (!nom || !p.contenu) return;
          if (noms[nom.toLowerCase()]) { bilan.parametrages_deja.push(nom); return; }
          var c = typeof p.contenu === 'string' ? p.contenu : JSON.stringify(p.contenu);
          if (c.length > 45000) return;
          noms[nom.toLowerCase()] = true;
          nouv.push({ id: 'P' + Date.now().toString(36) + k + Math.floor(Math.random() * 1e4).toString(36), horodatage: str(p.horodatage) || store.now(), nom: nom,
            auteur: str(p.auteur).slice(0, 80) || 'Import', id_appareil: str(p.id_appareil).slice(0, 80), description: str(p.description).slice(0, 500), contenu: c });
          bilan.parametrages_ajoutes.push(nom);
        });
        if (nouv.length) store.append('Parametrages', nouv);
      }
      journal(store, 'import_json', 'Fichier du ' + str(sv.exporte_le).slice(0, 16) + ' : ' + bilan.indicateurs_ajoutes.length + ' indicateur(s) ajouté(s), ' + bilan.indicateurs_mis_a_jour.length + ' mis à jour, ' +
        bilan.valeurs + ' valeur(s), ' + bilan.parametrages_ajoutes.length + ' paramétrage(s)' + (pa.officiel ? ', paramétrage officiel repris' : ''));
      var calc = (pa.valeurs || pa.officiel) && indicateurs(store).some(function (i) { return i.retenu; }) ? regenerer(store) : null;
      bilan.ok = true; bilan.calculs = calc;
      return bilan;
    });
  }

  function enregistrerParametrage(store, req) {
    var nom = str(req.nom_parametrage), auteur = str(req.nom), app = str(req.id_appareil);
    if (!nom) throw err('Donnez un nom au paramétrage.');
    if (!auteur) throw err('Le nom du participant est obligatoire.');
    if (!req.contenu || typeof req.contenu !== 'object') throw err('Paramétrage vide.');
    if (nom.length > 100) throw err('Nom du paramétrage trop long (100 caractères au plus).');
    if (str(req.description).length > 500) throw err('Commentaire trop long (500 caractères au plus).');
    var contenu = JSON.stringify(req.contenu);
    if (contenu.length > 45000) throw err('Paramétrage trop volumineux.');
    var estAdmin = false;
    estAdmin = cleAdminValide(store, req);
    return store.withLock(function () {
      var rows = store.read('Parametrages');
      var meme = rows.filter(function (r) { return str(r.nom).toLowerCase() === nom.toLowerCase(); })[0];
      if (!meme && !estAdmin) {
        if (rows.length >= 500) throw err('Nombre maximal de paramétrages atteint (500) : demandez à l\'administrateur d\'en supprimer.');
        if (rows.filter(function (r) { return str(r.id_appareil) === app; }).length >= 50) throw err('Cet appareil a déjà enregistré 50 paramétrages : supprimez-en avant d\'en ajouter.');
      }
      if (meme && !estAdmin && str(meme.id_appareil) !== app) throw err('Le nom « ' + nom + ' » est déjà utilisé par un autre participant. Choisissez un autre nom.');
      var ligne = { id: meme ? str(meme.id) : 'P' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), horodatage: store.now(), nom: nom, auteur: auteur,
        id_appareil: app, description: str(req.description), contenu: contenu };
      if (meme) store.write('Parametrages', rows.map(function (r) { return str(r.id) === ligne.id ? ligne : r; }));
      else store.append('Parametrages', [ligne]);
      var res = lignesResultats(req.resultats, ligne.id, nom, ligne.horodatage);
      var autres = store.read('Resultats_tests').filter(function (r) { return str(r.id_parametrage) !== ligne.id; });
      if (meme) store.write('Resultats_tests', autres.concat(res));
      else if (res.length) store.append('Resultats_tests', res);
      journal(store, 'parametrage', (meme ? 'mis à jour : ' : 'enregistré : ') + nom + ' (' + auteur + ')');
      return { ok: true, id: ligne.id, remplace: !!meme, lignes_resultats: res.length };
    });
  }
  function supprimerParametrage(store, req) {
    var id = str(req.id), app = str(req.id_appareil), estAdmin = false;
    estAdmin = cleAdminValide(store, req);
    return store.withLock(function () {
      var rows = store.read('Parametrages');
      var cible = rows.filter(function (r) { return str(r.id) === id; })[0];
      if (!cible) throw err('Paramétrage introuvable.');
      if (!estAdmin && str(cible.id_appareil) !== app) throw err('Seul son auteur (même appareil) ou l\'administrateur peut supprimer ce paramétrage.');
      store.write('Parametrages', rows.filter(function (r) { return str(r.id) !== id; }));
      store.write('Resultats_tests', store.read('Resultats_tests').filter(function (r) { return str(r.id_parametrage) !== id; }));
      journal(store, 'parametrage', 'supprimé : ' + str(cible.nom));
      return { ok: true };
    });
  }

  // effacement des données de test (n'affecte ni les indicateurs, ni les données des districts, ni les méthodes et poids)
  // ---------- gestion des valeurs une à une (onglet « Gestion des données » de la page admin) ----------
  // modifs = [{ district, indicateur, valeur (nombre ou null = vider), avant (valeur vue par la page) }].
  // Une cellule changée entre-temps dans le Sheet (par un autre administrateur ou à la main) bloque l'enregistrement
  // (conflit), sauf « forcer ». Chaque changement est tracé dans la feuille « Historique_valeurs ».
  function egalVal(a, b) {
    if (a === null || a === undefined || b === null || b === undefined) return (a === null || a === undefined) && (b === null || b === undefined);
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  function modifierValeurs(store, req) {
    verifierAdmin(store, req);
    var mods = req.modifs;
    if (!mods || !mods.length) throw err('Aucune modification à enregistrer.');
    if (mods.length > 5000) throw err('Trop de modifications en une fois (5 000 au maximum).');
    var motif = str(req.motif).slice(0, 300);
    return store.withLock(function () {
      var dist = {}, inds = {};
      store.read('Districts').forEach(function (d) { dist[str(d.district)] = true; });
      store.read('Indicateurs').forEach(function (i) { inds[str(i.id)] = true; });
      var rows = store.read('Donnees'), idx = {}, doublons = {};
      rows.forEach(function (r, k) { var c = str(r.district) + '\u0001' + str(r.indicateur); if (idx[c] === undefined) idx[c] = k; else doublons[k] = c; });
      var vues = {}, conflits = [], ok = [];
      mods.forEach(function (m) {
        var d = str(m.district), i = str(m.indicateur), c = d + '\u0001' + i;
        if (!dist[d]) throw err('District inconnu : ' + d);
        if (!inds[i]) throw err('Indicateur inconnu : ' + i);
        if (vues[c]) throw err('Valeur modifiée deux fois : ' + d + ' / ' + i);
        vues[c] = true;
        var v = m.valeur === null || m.valeur === undefined || m.valeur === '' ? null : Number(m.valeur);
        if (v !== null && !isFinite(v)) throw err('Valeur non numérique pour ' + d + ' / ' + i + ' : ' + m.valeur);
        var actuel = idx[c] === undefined ? null : num(rows[idx[c]].valeur, null);
        if (!req.forcer && m.hasOwnProperty('avant') && !egalVal(actuel, m.avant === '' ? null : m.avant)) conflits.push(d + ' / ' + i + ' : ' + (actuel === null ? 'vide' : actuel) + ' dans le Sheet');
        if (!egalVal(actuel, v)) ok.push({ c: c, d: d, i: i, v: v, actuel: actuel });
      });
      if (conflits.length) {
        var e = err('Conflit d\'écriture : ' + conflits.length + ' valeur(s) ont changé dans le Google Sheet depuis le chargement de cette page (' + conflits.slice(0, 5).join(' ; ') + (conflits.length > 5 ? '…' : '') + '). Rien n\'a été enregistré.');
        e.conflit = { feuilles: ['Donnees (' + conflits.length + ' valeur(s) changée(s) entre-temps)'], derniere: { horodatage: '', action: 'valeurs changées', detail: conflits.slice(0, 5).join(' ; ') } };
        throw e;
      }
      if (!ok.length) return { ok: true, nb: 0 };
      var quand = store.now(), hist = [], touche = {};
      ok.forEach(function (x) {
        var k = idx[x.c];
        if (k === undefined) { rows.push({ district: x.d, indicateur: x.i, valeur: x.v === null ? '' : x.v, periode: '', source: 'saisie manuelle (admin)' }); idx[x.c] = rows.length - 1; }
        else rows[k].valeur = x.v === null ? '' : x.v;
        touche[x.c] = true;
        hist.push({ horodatage: quand, district: x.d, indicateur: x.i, ancienne_valeur: x.actuel === null ? '' : x.actuel, nouvelle_valeur: x.v === null ? '' : x.v, motif: motif });
      });
      // une ligne en double pour un district/indicateur modifié serait additionnée dans « Calculs » : on la retire
      var nbDbl = 0;
      rows = rows.filter(function (r, k) { if (doublons[k] && touche[doublons[k]]) { nbDbl++; return false; } return true; });
      store.write('Donnees', rows);
      store.append('Historique_valeurs', hist);
      var parInd = {};
      ok.forEach(function (x) { parInd[x.i] = (parInd[x.i] || 0) + 1; });
      journal(store, 'valeurs', ok.length + ' valeur(s) modifiée(s) (' + Object.keys(parInd).map(function (i) { return i + ' : ' + parInd[i]; }).join(', ') + ')' + (motif ? ' – motif : ' + motif : '') + (nbDbl ? ' ; ' + nbDbl + ' ligne(s) en double retirée(s)' : ''));
      var calc = indicateurs(store).some(function (i) { return i.retenu; }) ? regenerer(store) : null;
      return { ok: true, nb: ok.length, doublons_retires: nbDbl, calculs: calc };
    });
  }
  function historiqueValeurs(store, req) {
    verifierAdmin(store, req);
    var h = store.read('Historique_valeurs');
    var max = Math.min(Math.max(Number(req.max) || 300, 1), 2000);
    return { ok: true, total: h.length, lignes: h.slice(-max).reverse().map(function (r) {
      return { horodatage: str(r.horodatage), district: str(r.district), indicateur: str(r.indicateur), ancienne: num(r.ancienne_valeur, null), nouvelle: num(r.nouvelle_valeur, null), motif: str(r.motif) };
    }) };
  }

  function effacerTests(store, req) {
    verifierAdmin(store, req);
    if (str(req.confirmation) !== 'EFFACER') throw err('Confirmation manquante : tapez EFFACER.');
    var o = req.quoi || {}, fait = [];
    return store.withLock(function () {
      if (o.votes) {
        store.write('Votes', []); store.write('Resultats_figes', []);
        store.setConfig({ tour_actif: 1, vote_ouvert: 'NON', votes_clos: 'NON', maj: store.now() });
        fait.push('votes et résultats figés (retour au tour 1)');
      }
      if (o.propositions) { store.write('Propositions_methodes', []); fait.push('propositions de méthodes'); }
      if (o.parametrages) { store.write('Parametrages', []); store.write('Resultats_tests', []); fait.push('paramétrages enregistrés et résultats des tests'); }
      if (o.journal) { store.write('Journal', []); fait.push('journal'); }
      if (!fait.length) throw err('Cochez au moins un élément à effacer.');
      journal(store, 'effacement', 'Effacé : ' + fait.join(', '));
      return { ok: true, efface: fait };
    });
  }

  // traçabilité : écrit dans le Google Sheet les données sources des indicateurs et leur recalcul par formules
  function ecrireSources(store, req) {
    verifierAdmin(store, req);
    var s = req.sources;
    if (!s || !Array.isArray(s.annuelles) || !Array.isArray(s.districts) || !Array.isArray(s.indicateurs) || !s.parametres) throw err('Données sources absentes ou incomplètes.');
    if (s.annuelles.length > 5000 || s.districts.length > 500 || s.indicateurs.length > 60) throw err('Données sources trop volumineuses.');
    if (!store.ecrireSources) throw err('Disponible seulement avec le Google Sheet (pas en mode démonstration).');
    return store.withLock(function () {
      var maj = req.maj_indicateurs && Array.isArray(s.nouveaux_indicateurs) ? majNouveauxIndicateurs(store, s) : null;
      var r = store.ecrireSources(s, maj ? maj.ids : null);
      journal(store, 'sources', 'Données sources écrites (' + s.annuelles.length + ' lignes district × année, ' + s.districts.length + ' districts)');
      r.ok = true; r.indicateurs = maj; return r;
    });
  }

  // Ajoute ou met à jour les indicateurs calculés depuis les sources (ex. I21 appui des PTF, I22 abandon DHIS2-ECV),
  // renomme l'indicateur d'origine si demandé, remplace leurs valeurs dans Donnees. Les autres indicateurs ne changent pas.
  function majNouveauxIndicateurs(store, s) {
    var norm = function (x) { return Noms.cle(str(x)); };
    var comps = store.read('Composantes').filter(function (c) { return str(c.id); });
    var rows = store.read('Indicateurs').filter(function (r) { return str(r.id); });
    var ids = {}, faits = [], renommes = [];
    (s.renommer || []).forEach(function (rn) {
      rows.forEach(function (r) {
        if (str(r.id) === str(rn.id) && str(r.libelle).indexOf(str(rn.suffixe).trim()) < 0) { r.libelle = str(r.libelle) + str(rn.suffixe); renommes.push(str(r.id)); }
      });
    });
    s.nouveaux_indicateurs.forEach(function (def) {
      // composante : retrouvée par code ou par nom (sans tenir compte des accents ni des majuscules), sinon créée
      var c = comps.filter(function (x) { return norm(x.id) === norm(def.composante) || norm(x.nom) === norm(def.composante); })[0];
      if (!c) { c = { id: str(def.composante), nom: str(def.composante), ordre: comps.length + 1, couleur: '#7a4fa0' }; comps.push(c); }
      var ex = rows.filter(function (r) { return norm(r.libelle) === norm(def.libelle); })[0];
      if (ex) {
        ex.composante = c.id; ex.source = str(def.source); ex.unite = ex.unite || str(def.unite); ex.type = ex.type || str(def.type);
        ids[def.cle] = str(ex.id); faits.push(str(ex.id) + ' (mis à jour)'); return;
      }
      var pris = {}; rows.forEach(function (r) { pris[str(r.id)] = true; });
      var id = str(def.id), n = 21;
      while (pris[id]) { id = 'I' + (n < 10 ? '0' : '') + n; n++; }
      var nv = { id: id, composante: c.id, libelle: str(def.libelle), type: str(def.type), unite: str(def.unite), sens: def.sens === '-' ? '-' : '+', source: str(def.source),
        actif: 'OUI', retenu: 'NON', methode: 'percentile', parametre: '', poids_effectif: 0, poids_equite: 0, ordre: 0 };
      var pos = -1; rows.forEach(function (r, k) { if (def.apres && str(r.id) === str(def.apres)) pos = k; });
      if (pos >= 0) rows.splice(pos + 1, 0, nv); else rows.push(nv);
      ids[def.cle] = id; faits.push(id + ' (ajouté)');
    });
    rows.forEach(function (r, k) { r.ordre = k + 1; });
    comps.forEach(function (c, k) { c.ordre = k + 1; });
    store.write('Composantes', comps);
    store.write('Indicateurs', rows);
    // valeurs
    var connus = {}; store.read('Districts').forEach(function (d) { connus[str(d.district)] = true; });
    var cibles = {}; Object.keys(ids).forEach(function (k) { cibles[ids[k]] = true; });
    var garde = store.read('Donnees').filter(function (d) { return !cibles[str(d.indicateur)]; });
    var nb = 0, inconnus = {};
    Object.keys(ids).forEach(function (cle) {
      var def = s.nouveaux_indicateurs.filter(function (x) { return x.cle === cle; })[0];
      ((s.nouvelles_valeurs || {})[cle] || []).forEach(function (v) {
        if (!connus[str(v[0])]) { inconnus[str(v[0])] = true; return; }
        garde.push({ district: str(v[0]), indicateur: ids[cle], valeur: (v[1] === null || v[1] === undefined) ? '' : num(v[1], ''), periode: '', source: str(def.source) });
        nb++;
      });
    });
    store.write('Donnees', garde);
    journal(store, 'indicateurs', 'Indicateurs issus des sources : ' + faits.join(', ') + (renommes.length ? ' ; renommé : ' + renommes.join(', ') : '') + ' ; ' + nb + ' valeurs');
    if (indicateurs(store).some(function (i) { return i.retenu; })) { try { regenerer(store); } catch (e) { /* le contrôle des calculs le signalera */ } }
    return { ids: ids, faits: faits, renommes: renommes, valeurs: nb, districts_inconnus: Object.keys(inconnus) };
  }

  var ACTIONS = {
    etat: etat, voter: voter, proposerMethode: proposerMethode, donnees: donnees,
    verifier: verifier, initialiser: initialiser, sauverConfig: sauverConfig, sauverIndicateurs: sauverIndicateurs,
    importerDonnees: importerDonnees, piloterVote: piloterVote, sauverRetenus: sauverRetenus,
    sauverMethodes: sauverMethodes, sauverPoids: sauverPoids, genererFormules: genererFormules, listeVotes: listeVotes,
    enregistrerParametrage: enregistrerParametrage, supprimerParametrage: supprimerParametrage,
    acces: function () { return { ok: true }; },
    effacerTests: effacerTests, ecrireSources: ecrireSources, importerSauvegarde: importerSauvegarde,
    modifierValeurs: modifierValeurs, historiqueValeurs: historiqueValeurs
  };
  var PUBLIQUES = { acces: 1, etat: 1, voter: 1, proposerMethode: 1, donnees: 1, enregistrerParametrage: 1, supprimerParametrage: 1 };

  function limiterTailles(req) {
    var LIM = { nom: 80, id_appareil: 80, nom_parametrage: 100, description: 500, commentaire: 500, cle: 200, code: 60 };
    for (var k in req) {
      var v = req[k];
      if (typeof v === 'string' && v.length > (LIM[k] || 2000)) throw err('Champ « ' + k + ' » trop long.');
    }
  }
  function verifierCodeAtelier(store, req) {
    var code = str((store.getConfig() || {}).code_atelier);
    if (!code || cleAdminValide(store, req)) return;
    if (store.bloque && store.bloque('code')) { var e0 = err('Trop d\'essais de code d\'atelier incorrects : réessayez dans 15 minutes.'); e0.code_requis = true; throw e0; }
    if (!egaux(str(req.code), code)) {
      if (str(req.code) && store.echec) store.echec('code');
      var e = err(str(req.code) ? 'Code d\'atelier incorrect.' : 'Cet atelier est protégé : saisissez le code d\'atelier donné par l\'organisateur.');
      e.code_requis = true; throw e;
    }
  }

  function traiter(store, req) {
    req = req || {};
    delete req._adminOk;
    var f = ACTIONS[req.action];
    try {
      if (!f) throw err('Action inconnue : ' + req.action);
      limiterTailles(req);
      if (!PUBLIQUES[req.action]) verifierAdmin(store, req); // toute action non publique exige la clé
      else verifierCodeAtelier(store, req);
      var r = f(store, req);
      r = r || {};
      r.ok = r.ok !== false;
      if (store.versions && typeof r === 'object') { try { r.versions = store.versions(); } catch (x) { /* ignoré */ } }
      return r;
    } catch (e) {
      var rep = { ok: false, erreur: e.utilisateur ? e.message : ('Erreur interne : ' + (e && e.message ? e.message : e)) };
      if (e && e.code_requis) rep.code_requis = true;
      if (e && e.conflit) rep.conflit = e.conflit;
      if (e && e.occupe) rep.occupe = true;
      return rep;
    }
  }


  // ---------- rapprochement des noms de districts (orthographes variables) ----------
  var Noms = (function () {
    var ROMAINS = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8' };
    var VIDES = { district: 1, ds: 1, sanitaire: 1, sds: 1, de: 1, du: 1, d: 1, l: 1, la: 1, le: 1, des: 1 };
    // points cardinaux : français ↔ malgache (variante proposée, jamais appliquée sans validation)
    var CARDINAUX = { nord: 'avaratra', sud: 'atsimo', est: 'atsinanana', ouest: 'andrefana', centre: 'afovoany', avaratra: 'nord', atsimo: 'sud', atsinanana: 'est', andrefana: 'ouest', afovoany: 'centre' };
    // anciens noms ou noms usuels de villes (variante proposée, jamais appliquée sans validation)
    var SYNONYMES = { tulear: 'toliary', toliara: 'toliary', tamatave: 'toamasina', majunga: 'mahajanga', diego: 'antsiranana', diegosuarez: 'antsiranana',
      tananarive: 'antananarivo', tana: 'antananarivo', fortdauphin: 'taolagnaro', tolagnaro: 'taolagnaro', fenoarivo: 'fenerive', fenerivo: 'fenerive',
      nosyboraha: 'saintemarie', ilesaintemarie: 'saintemarie', ville: 'renivohitra' };
    function sansAccents(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
    function jetons(s) {
      return sansAccents(s).toLowerCase().replace(/[’'`´\-_.,;:\/\\()\[\]"]+/g, ' ').split(/\s+/).filter(Boolean)
        .map(function (t) { return ROMAINS[t] || t; }).filter(function (t) { return !VIDES[t]; });
    }
    function cle(s) { return jetons(s).join(''); }
    function parties(nom) { // « Port-Berge (Boriziny-Vaovao) » → nom complet, partie hors parenthèses, partie entre parenthèses
      var p = [nom], m = String(nom).match(/^(.*?)\((.*)\)\s*$/);
      if (m) { p.push(m[1]); p.push(m[2]); }
      return p;
    }
    function lev(a, b) {
      if (a === b) return 0; if (!a.length) return b.length; if (!b.length) return a.length;
      var prev = [], cur = [], i, j;
      for (j = 0; j <= b.length; j++) prev[j] = j;
      for (i = 1; i <= a.length; i++) {
        cur = [i];
        for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
        prev = cur;
      }
      return prev[b.length];
    }
    function sim(a, b) { var m = Math.max(a.length, b.length); return m ? 1 - lev(a, b) / m : 1; }
    function variantes(s) {
      var t = jetons(s), out = {};
      var tr = function (f) { var v = t.map(f).join(''); if (v && v !== t.join('')) out[v] = 1; };
      tr(function (x) { return CARDINAUX[x] || x; });
      tr(function (x) { return SYNONYMES[x] || x; });
      tr(function (x) { return SYNONYMES[x] || CARDINAUX[x] || x; });
      var c = t.join(''); Object.keys(SYNONYMES).forEach(function (k) { if (c.indexOf(k) === 0 && k.length > 3) out[SYNONYMES[k] + c.slice(k.length)] = 1; });
      return Object.keys(out);
    }
    /** Prépare l'index : districts [{district, region}], alias [[saisi, district]] */
    function index(districts, alias) {
      var ix = { exact: {}, cles: {}, alias: {}, liste: [] };
      districts.forEach(function (d) {
        ix.exact[String(d.district).toLowerCase()] = d.district;
        parties(d.district).forEach(function (p) { var k = cle(p); if (!k) return; (ix.cles[k] = ix.cles[k] || {})[d.district] = 1; });
        ix.liste.push({ district: d.district, region: d.region, cle: cle(d.district), cleRegion: cle(d.region) });
      });
      (alias || []).forEach(function (a) { var k = cle(a[0]); if (k) ix.alias[k] = a[1]; });
      return ix;
    }
    /** Rapproche un nom saisi. niveau : exact | sur | alias (déjà validé) | suggestion (à valider) | aucun */
    function rapprocher(ix, saisi, region) {
      var s = String(saisi || '').trim();
      if (!s) return { niveau: 'aucun' };
      var ex = ix.exact[s.toLowerCase()];
      if (ex) return { niveau: 'exact', district: ex };
      var k = cle(s);
      var c = ix.cles[k] ? Object.keys(ix.cles[k]) : [];
      if (c.length === 1) return { niveau: 'sur', district: c[0], raison: 'mêmes lettres (accents, majuscules, tirets, espaces, chiffres romains)' };
      if (ix.alias[k]) return { niveau: 'alias', district: ix.alias[k], raison: 'correspondance déjà validée' };
      var kr = cle(region);
      var parmi = function (noms) { if (noms.length < 2 || !kr) return noms; var f = noms.filter(function (n) { return ix.liste.some(function (l) { return l.district === n && l.cleRegion === kr; }); }); return f.length ? f : noms; };
      if (c.length > 1) { var cr = parmi(c); return { niveau: 'suggestion', district: cr[0], autres: cr.slice(1), raison: 'plusieurs districts possibles' }; }
      var vs = variantes(s);
      for (var i = 0; i < vs.length; i++) {
        var cv = ix.cles[vs[i]] ? parmi(Object.keys(ix.cles[vs[i]])) : [];
        if (cv.length) return { niveau: 'suggestion', district: cv[0], raison: 'nom traduit ou ancien nom' };
      }
      if (k.length >= 5) { // nom incomplet : « Manakara » pour « Manakara Atsimo », « Boriziny » pour « Port-Berge (Boriziny-Vaovao) »
        var pre = parmi(ix.liste.filter(function (l) { return parties(l.district).some(function (p) { return cle(p).indexOf(k) === 0; }); }).map(function (l) { return l.district; }));
        if (pre.length) return { niveau: 'suggestion', district: pre[0], autres: pre.slice(1, 3), raison: pre.length > 1 ? 'nom incomplet : plusieurs districts possibles' : 'nom incomplet' };
      }
      var best = ix.liste.map(function (l) {
        var sc = sim(k, l.cle);
        parties(l.district).slice(1).forEach(function (p) { sc = Math.max(sc, sim(k, cle(p))); });
        if (kr && l.cleRegion === kr) sc += 0.03; // la région départage les noms proches
        return { district: l.district, score: sc };
      }).sort(function (a, b) { return b.score - a.score; });
      if (best.length && best[0].score >= 0.7) return { niveau: 'suggestion', district: best[0].district, score: Math.min(1, best[0].score), autres: best.slice(1, 3).filter(function (b) { return b.score >= 0.7; }).map(function (b) { return b.district; }), raison: 'orthographe proche (' + Math.round(100 * Math.min(1, best[0].score)) + ' %)' };
      return { niveau: 'aucun' };
    }
    return { cle: cle, index: index, rapprocher: rapprocher, similarite: sim };
  })();

  return {
    Noms: Noms, SCHEMA: SCHEMA, CONFIG_DEFAUT: CONFIG_DEFAUT, CONFIG_DESCRIPTION: CONFIG_DESCRIPTION, METHODES: METHODES,
    PUBLIQUES: PUBLIQUES, traiter: traiter, limiterTailles: limiterTailles, config: config
  };
})();
if (typeof module !== 'undefined') module.exports = Logic;
