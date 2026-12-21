/*
 * optim.js — Recherche automatique d'un paramétrage (modes de classement, poids, et en option choix des indicateurs)
 * qui couvre le plus d'enfants zéro dose avec le moins de districts « Priorité 1 ».
 *
 * Mêmes règles que engine.js / feuille « Calculs » : score 0-100 par indicateur selon son mode, score composite
 * = moyenne pondérée (valeur neutre ou renormalisation pour les manquants), P1 = score ≥ moyenne + k × écart-type.
 * Le meilleur paramétrage trouvé est ensuite recalculé avec Engine.calculer (contrôle).
 *
 * Méthode : recherche locale aléatoire (plusieurs départs, petits changements de poids ou de mode, acceptation
 * occasionnelle d'un recul pour ne pas rester bloqué). Graine fixe : deux lancements identiques donnent le même résultat.
 * Ce n'est pas une preuve d'optimalité : c'est le meilleur paramétrage trouvé parmi plusieurs dizaines de milliers essayés.
 */
var Optim = (function () {
  'use strict';
  var E = (typeof Engine !== 'undefined') ? Engine : (typeof require !== 'undefined' ? require('./engine.js') : null);

  var MODES = [
    { methode: 'percentile', parametre: '' },
    { methode: 'minmax', parametre: '' },
    { methode: 'zscore', parametre: '' },
    { methode: 'quantiles', parametre: '5' },
    { methode: 'valeur', parametre: '' }
  ];
  var NOMS_MODES = { percentile: 'Rang percentile', minmax: 'Min-max', zscore: 'Score z (loi normale)', quantiles: 'Quantiles', valeur: 'Valeur absolue', seuils: 'Seuils' };

  function graine(s) { // mulberry32
    var a = s >>> 0;
    return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  var RE_EFF = /^effectif$/i, RE_EQ = /^(équité|equite)$/i;
  function eligible(i, sys) { return sys === 'e' ? !RE_EQ.test(i.type || '') : !RE_EFF.test(i.type || ''); }

  /*
   * opts = {
   *   districts, valeurs, candidats: [indicateurs avec id, composante, type, sens, methode, parametre, poids_effectif, poids_equite],
   *   actuels: [ids utilisés au départ], zd: 'I01', config: { k_ecart_type, manquants, valeur_neutre },
   *   systeme: 'effectif' | 'equite' | 'union',
   *   objectif: { type: 'budget', n: 15 } | { type: 'cible', pct: 50 },
   *   leviers: { modes: true, poids: true, indicateurs: false },
   *   gardeFous: { wMin: 5, wMax: 50, parComposante: true },
   *   iterations: 30000, departs: 6, graine: 1
   * }
   */
  function creer(opts) {
    var dists = opts.districts, cfg = opts.config || {};
    var k = Number(cfg.k_ecart_type); if (!isFinite(k)) k = 1;
    var neutre = Number(cfg.valeur_neutre); if (!isFinite(neutre)) neutre = 50;
    var renorm = cfg.manquants === 'renormaliser';
    var sysE = opts.systeme !== 'equite', sysQ = opts.systeme !== 'effectif';
    var lev = Object.assign({ modes: true, poids: true, indicateurs: false, k: false }, opts.leviers || {});
    var gf = Object.assign({ wMin: 5, wMax: 50, parComposante: true }, opts.gardeFous || {});
    var obj = opts.objectif || { type: 'budget', n: 15 };
    var rnd = graine(opts.graine || 1);
    var nD = dists.length;

    var idx = {};
    (opts.valeurs || []).forEach(function (v) { if (typeof v[2] === 'number' && isFinite(v[2])) idx[v[0] + '\u0001' + v[1]] = v[2]; });
    var zd = dists.map(function (d) { var x = idx[d.district + '\u0001' + opts.zd]; return typeof x === 'number' && x > 0 ? x : 0; });
    var zdNegatifs = dists.filter(function (d) { var x = idx[d.district + '\u0001' + opts.zd]; return typeof x === 'number' && x < 0; }).map(function (d) { return d.district; });
    var zdManquants = dists.filter(function (d) { return idx[d.district + '\u0001' + opts.zd] === undefined; }).map(function (d) { return d.district; });
    var zdTot = zd.reduce(function (s, x) { return s + x; }, 0);

    // candidats avec au moins une valeur ; scores précalculés pour chaque mode autorisé
    var cand = opts.candidats.filter(function (i) { return dists.some(function (d) { return idx[d.district + '\u0001' + i.id] !== undefined; }); });
    var C = cand.length;
    var modesDe = cand.map(function (i) {
      var propre = { methode: i.methode || 'percentile', parametre: i.parametre || '' };
      var l = lev.modes ? MODES.slice() : [propre];
      if (lev.modes && !MODES.some(function (m) { return m.methode === propre.methode && String(m.parametre) === String(propre.parametre); })) l.push(propre);
      return l;
    });
    var S = cand.map(function (i, c) {
      var brut = dists.map(function (d) { var x = idx[d.district + '\u0001' + i.id]; return x === undefined ? null : x; });
      return modesDe[c].map(function (m) { return E.scoresIndicateur({ sens: i.sens, methode: m.methode, parametre: m.parametre }, brut); });
    });
    var elE = cand.map(function (i) { return eligible(i, 'e'); }), elQ = cand.map(function (i) { return eligible(i, 'q'); });
    var compDe = cand.map(function (i) { return i.composante; });
    var comps = {}; compDe.forEach(function (c) { comps[c] = true; });

    // ---------- évaluation d'une configuration { actif[], mode[], we[], wq[] } ----------
    var se = new Float64Array(nD), sq = new Float64Array(nD), okE = new Uint8Array(nD), okQ = new Uint8Array(nD);
    function composite(cf, w, el, out, ok) { // renvoie le seuil P1 = moyenne + k × écart-type (k propre à la configuration)
      var tot = 0, c, r;
      for (r = 0; r < nD; r++) { out[r] = 0; ok[r] = 0; }
      var den = renorm ? new Float64Array(nD) : null;
      for (c = 0; c < C; c++) {
        if (!cf.actif[c] || !el[c] || !(w[c] > 0)) continue;
        var s = S[c][cf.mode[c]], wc = w[c]; tot += wc;
        for (r = 0; r < nD; r++) {
          var v = s[r];
          if (v === null) { if (!renorm) out[r] += wc * neutre; }
          else { out[r] += wc * v; if (renorm) den[r] += wc; }
        }
      }
      for (r = 0; r < nD; r++) {
        if (renorm) { if (den[r] > 0) { out[r] /= den[r]; ok[r] = 1; } }
        else if (tot > 0) { out[r] /= tot; ok[r] = 1; }
      }
      // seuil P1 = moyenne + k × écart-type (échantillon)
      var n = 0, m = 0, q = 0;
      for (r = 0; r < nD; r++) if (ok[r]) { n++; m += out[r]; }
      if (n < 2) return Infinity;
      m /= n;
      for (r = 0; r < nD; r++) if (ok[r]) q += (out[r] - m) * (out[r] - m);
      return m + cf.k * Math.sqrt(q / (n - 1));
    }
    function evaluer(cf) {
      var tE = sysE ? composite(cf, cf.we, elE, se, okE) : Infinity;
      var tQ = sysQ ? composite(cf, cf.wq, elQ, sq, okQ) : Infinity;
      var n = 0, z = 0;
      for (var r = 0; r < nD; r++) {
        // même tolérance que la comparaison « ≥ » du tableur (arrondi à 1e-9)
        var p1 = (sysE && okE[r] && se[r] >= tE) || (sysQ && okQ[r] && sq[r] >= tQ);
        if (p1) { n++; z += zd[r]; }
      }
      return { n: n, zd: z, pct: zdTot ? 100 * z / zdTot : 0 };
    }
    var ciblePct = obj.type === 'cible' ? (Number(obj.nombre) > 0 && zdTot ? 100 * Number(obj.nombre) / zdTot : (Number(obj.pct) || 50)) : null;
    function note(ev) {
      if (obj.type === 'cible') {
        var cible = ciblePct;
        return ev.pct >= cible - 1e-9 ? 1e6 - ev.n * 1e3 + ev.pct : ev.pct * 1e3 - ev.n;
      }
      var N = Number(obj.n) || 1;
      return ev.n <= N ? 1e6 + ev.pct * 1e3 - ev.n : -(ev.n - N) * 1e3 + ev.pct;
    }

    // ---------- poids : normalisation à 100 avec bornes ----------
    function projeter(w, el, actif) {
      var ids = []; for (var c = 0; c < C; c++) if (actif[c] && el[c]) ids.push(c); else w[c] = 0;
      if (!ids.length) return;
      var lo = Math.min(gf.wMin, 100 / ids.length), hi = Math.max(gf.wMax, 100 / ids.length);
      for (var it = 0; it < 30; it++) {
        var t = 0; ids.forEach(function (c) { w[c] = Math.max(1e-9, w[c]); t += w[c]; });
        ids.forEach(function (c) { w[c] = 100 * w[c] / t; });
        var ok = true; ids.forEach(function (c) { if (w[c] < lo - 1e-9) { w[c] = lo; ok = false; } else if (w[c] > hi + 1e-9) { w[c] = hi; ok = false; } });
        if (ok) break;
      }
      var s = 0; ids.forEach(function (c) { s += w[c]; }); ids.forEach(function (c) { w[c] = 100 * w[c] / s; });
    }
    function copie(cf) { return { actif: cf.actif.slice(), mode: cf.mode.slice(), we: cf.we.slice(), wq: cf.wq.slice(), k: cf.k }; }
    var K_MIN = 0, K_MAX = 3;
    function arrK(x) { return Math.min(K_MAX, Math.max(K_MIN, Math.round(x * 20) / 20)); } // pas de 0,05
    function valide(actif) {
      var nE = 0, nQ = 0, parC = {};
      for (var c = 0; c < C; c++) if (actif[c]) { if (elE[c]) nE++; if (elQ[c]) nQ++; parC[compDe[c]] = true; }
      if (sysE && !nE) return false;
      if (sysQ && !nQ) return false;
      if (gf.parComposante && lev.indicateurs) for (var x in comps) if (!parC[x]) return false;
      return true;
    }

    // configuration de départ : paramétrage actuel
    var actuels = {}; (opts.actuels || cand.map(function (i) { return i.id; })).forEach(function (id) { actuels[id] = true; });
    var depart = { actif: cand.map(function (i) { return !!actuels[i.id]; }), mode: cand.map(function () { return 0; }),
      we: cand.map(function (i) { return Number(i.poids_effectif) || 0; }), wq: cand.map(function (i) { return Number(i.poids_equite) || 0; }), k: k };
    cand.forEach(function (i, c) {
      var p = modesDe[c].map(function (m) { return m.methode + '|' + m.parametre; }).indexOf((i.methode || 'percentile') + '|' + (i.parametre || ''));
      depart.mode[c] = p < 0 ? 0 : p;
    });
    var evActuel = evaluer(depart);
    var initial = copie(depart);
    // les poids de départ peuvent ne pas respecter les garde-fous : on part de leur projection
    if (lev.poids) { projeter(initial.we, elE, initial.actif); projeter(initial.wq, elQ, initial.actif); }

    var meilleur = null, meilleureNote = -Infinity, front = {}, nbEval = 0;
    function retenir(cf, ev) {
      nbEval++;
      var nt = note(ev);
      if (nt > meilleureNote) { meilleureNote = nt; meilleur = { cf: copie(cf), ev: ev }; }
      var f = front[ev.n];
      if (!f || ev.zd > f.ev.zd) front[ev.n] = { cf: copie(cf), ev: ev };
      return nt;
    }
    function aleatoire() {
      var cf = copie(initial);
      if (lev.indicateurs) { do { for (var c = 0; c < C; c++) cf.actif[c] = rnd() < 0.5; } while (!valide(cf.actif)); }
      if (lev.modes) for (var c2 = 0; c2 < C; c2++) cf.mode[c2] = Math.floor(rnd() * modesDe[c2].length);
      if (lev.poids) { for (var c3 = 0; c3 < C; c3++) { cf.we[c3] = rnd() * 100; cf.wq[c3] = rnd() * 100; } }
      if (lev.poids || lev.indicateurs) { projeter(cf.we, elE, cf.actif); projeter(cf.wq, elQ, cf.actif); }
      if (lev.k) cf.k = arrK(0.3 + rnd() * 1.7);
      return cf;
    }
    function voisin(cf) {
      var v = copie(cf), types = [];
      if (lev.poids) types.push('poids', 'poids', 'poids');
      if (lev.modes && C) types.push('mode', 'mode');
      if (lev.indicateurs) types.push('ind');
      if (lev.k) types.push('k', 'k');
      var t = types[Math.floor(rnd() * types.length)];
      if (t === 'k') { var nk = arrK(v.k + (rnd() < 0.5 ? -1 : 1) * (0.05 + Math.floor(rnd() * 4) * 0.05)); if (nk === v.k) return null; v.k = nk; return v; }
      if (t === 'mode') { var c = Math.floor(rnd() * C); v.mode[c] = Math.floor(rnd() * modesDe[c].length); return v; }
      if (t === 'ind') {
        var c1 = Math.floor(rnd() * C); v.actif[c1] = !v.actif[c1];
        if (!valide(v.actif)) return null;
        if (v.actif[c1]) { v.we[c1] = gf.wMin + rnd() * 15; v.wq[c1] = gf.wMin + rnd() * 15; }
        projeter(v.we, elE, v.actif); projeter(v.wq, elQ, v.actif); return v;
      }
      var w = (sysE && (!sysQ || rnd() < 0.5)) ? v.we : v.wq, el = w === v.we ? elE : elQ;
      var ids = []; for (var x = 0; x < C; x++) if (v.actif[x] && el[x]) ids.push(x);
      if (ids.length < 2) return null;
      var a = ids[Math.floor(rnd() * ids.length)], b = ids[Math.floor(rnd() * ids.length)];
      if (a === b) return null;
      var d = (0.5 + rnd() * 19.5) * (rnd() < 0.3 ? 2 : 1);
      w[a] -= d; w[b] += d; projeter(w, el, v.actif); return v;
    }

    var total = Math.max(1000, Number(opts.iterations) || 30000), departs = Math.max(1, Number(opts.departs) || 6);
    var parDepart = Math.ceil(total / departs), fait = 0, courant = null, noteCourante = -Infinity, dansDepart = 0, numDepart = 0;
    retenir(depart, evActuel);
    function nouveauDepart() {
      courant = numDepart === 0 ? copie(initial) : aleatoire(); numDepart++; dansDepart = 0;
      noteCourante = retenir(courant, evaluer(courant));
    }
    function etape(n) {
      var fin = Math.min(total, fait + (n || 2000));
      while (fait < fin) {
        if (!courant || dansDepart >= parDepart) nouveauDepart();
        var v = voisin(courant); fait++; dansDepart++;
        if (!v) continue;
        var nt = retenir(v, evaluer(v));
        var temp = 1 - dansDepart / parDepart;
        // amélioration acceptée ; recul accepté rarement au début de chaque départ
        if (nt >= noteCourante || rnd() < 0.02 * temp) { courant = v; noteCourante = nt; }
      }
      return { fait: fait, total: total, termine: fait >= total };
    }

    function versIndicateurs(cf) {
      var out = [];
      cand.forEach(function (i, c) {
        if (!cf.actif[c]) return;
        var m = modesDe[c][cf.mode[c]];
        var pe = elE[c] ? cf.we[c] : 0, pq = elQ[c] ? cf.wq[c] : 0;
        if (!sysE) pe = Number(i.poids_effectif) || 0;
        if (!sysQ) pq = Number(i.poids_equite) || 0;
        out.push(Object.assign({}, i, { methode: m.methode, parametre: m.parametre, poids_effectif: pe, poids_equite: pq }));
      });
      // poids de l'autre système (non optimisé) ramenés à 100 sur les indicateurs gardés
      ['poids_effectif', 'poids_equite'].forEach(function (cle) {
        var t = 0; out.forEach(function (i) { t += i[cle]; });
        if (t > 0) out.forEach(function (i) { i[cle] = Math.round(1e6 * 100 * i[cle] / t) / 1e6; });
      });
      return out;
    }
    // contrôle : recalcul complet avec le moteur du simulateur
    function controle(inds, kk) {
      var res = E.calculer({ indicateurs: inds, districts: dists, valeurs: opts.valeurs, config: Object.assign({}, cfg, { k_ecart_type: kk }) });
      var cle = opts.systeme === 'effectif' ? 'classe_effectif' : opts.systeme === 'equite' ? 'classe_equite' : 'classe_union';
      var n = 0, z = 0, p1 = [];
      res.lignes.forEach(function (l, r) { if (l[cle] === 'Priorité 1') { n++; z += zd[r]; p1.push({ district: l.district, region: l.region, zd: zd[r] }); } });
      p1.sort(function (a, b) { return b.zd - a.zd; });
      return { n: n, zd: z, pct: zdTot ? 100 * z / zdTot : 0, p1: p1 };
    }
    // référence théorique : les N districts qui ont le plus de zéro dose (aucun paramétrage ne peut faire mieux à N égal)
    function plafond(n) {
      var t = zd.slice().sort(function (a, b) { return b - a; }), z = 0;
      for (var i = 0; i < Math.min(n, t.length); i++) z += t[i];
      return zdTot ? 100 * z / zdTot : 0;
    }
    function nPourPct(p) {
      var t = zd.slice().sort(function (a, b) { return b - a; }), z = 0;
      for (var i = 0; i < t.length; i++) { z += t[i]; if (zdTot && 100 * z / zdTot >= p - 1e-9) return i + 1; }
      return t.length;
    }
    // liste des districts ayant le plus de zéro dose, avec le cumul : le plus petit ensemble qui atteint un objectif
    function classementZD() {
      var l = dists.map(function (d, r) { return { district: d.district, region: d.region, zd: zd[r] }; }).sort(function (a, b) { return b.zd - a.zd; }), c = 0;
      l.forEach(function (x, j) { c += x.zd; x.rang = j + 1; x.cumul = c; x.pct_cumul = zdTot ? 100 * c / zdTot : 0; });
      return l;
    }
    function resultat() {
      var inds = versIndicateurs(meilleur.cf), ctl = controle(inds, meilleur.cf.k);
      var indsActuels = versIndicateurs(depart), ctlActuel = controle(indsActuels, depart.k);
      var f = Object.keys(front).map(Number).sort(function (a, b) { return a - b; }).map(function (n) {
        return { n: n, zd: front[n].ev.zd, pct: front[n].ev.pct, plafond: plafond(n), indicateurs: versIndicateurs(front[n].cf), k: front[n].cf.k };
      });
      // ne garder que les points efficaces (aucun autre point avec moins de districts et plus de zéro dose)
      var eff = [], best = -1;
      f.forEach(function (p) { if (p.n > 0 && p.zd > best) { eff.push(p); best = p.zd; } });
      // districts P1 de chaque point (pour additionner d'autres données, ex. la cible 0-11 mois)
      eff.forEach(function (p) { p.p1 = controle(p.indicateurs, p.k).p1.map(function (x) { return x.district; }); });
      var atteint = obj.type === 'cible' ? ctl.pct >= ciblePct - 1e-9 : ctl.n <= (Number(obj.n) || 1);
      var nMin = obj.type === 'cible' ? nPourPct(ciblePct) : null, czd = classementZD();
      return {
        meilleur: { indicateurs: inds, k: meilleur.cf.k, n: ctl.n, zd: ctl.zd, pct: ctl.pct, p1: ctl.p1, plafond: plafond(ctl.n), objectif_atteint: atteint },
        actuel: { indicateurs: indsActuels, k: depart.k, n: ctlActuel.n, zd: ctlActuel.zd, pct: ctlActuel.pct, plafond: plafond(ctlActuel.n), p1: ctlActuel.p1 },
        cible: obj.type === 'cible' ? { pct: ciblePct, nombre: zdTot * ciblePct / 100, n_min: nMin, districts_min: czd.slice(0, nMin) } : null,
        classement_zd: czd,
        front: eff, zd_total: zdTot, zd_manquants: zdManquants, zd_negatifs: zdNegatifs, nb_evaluations: nbEval, n_districts: nD,
        n_min_pour_cible: nMin,
        candidats_sans_donnees: opts.candidats.filter(function (i) { return cand.indexOf(i) < 0; }).map(function (i) { return i.id; })
      };
    }
    return { etape: etape, resultat: resultat, evaluerActuel: function () { return evActuel; } };
  }

  /* Exécution complète d'un coup (tests, Node). */
  function optimiser(opts) { var o = creer(opts); while (!o.etape(5000).termine) { /* suite */ } return o.resultat(); }

  return { creer: creer, optimiser: optimiser, MODES: MODES, NOMS_MODES: NOMS_MODES };
})();
if (typeof module !== 'undefined') module.exports = Optim;
