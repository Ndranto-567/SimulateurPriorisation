/*
 * engine.js — Calcul des scores et du classement des districts.
 * Reproduit exactement les formules écrites dans la feuille « Calculs » du Google Sheet
 * (voir genererCalculs dans Code.gs), pour l'affichage hors ligne, le mode démo
 * et le contrôle de cohérence avec le Google Sheet.
 */
var Engine = (function () {
  'use strict';

  // Fonction de répartition de la loi normale centrée réduite (algorithme de Hart 1968, précision ~1e-14)
  function normCdf(z) {
    var x = Math.abs(z), c;
    if (x > 37) c = 0;
    else {
      var e = Math.exp(-x * x / 2);
      if (x < 7.07106781186547) {
        var n = 3.52624965998911e-02 * x + 0.700383064443688;
        n = n * x + 6.37396220353165; n = n * x + 33.912866078383; n = n * x + 112.079291497871;
        n = n * x + 221.213596169931; n = n * x + 220.206867912376;
        var d = 8.83883476483184e-02 * x + 1.75566716318264;
        d = d * x + 16.064177579207; d = d * x + 86.7807322029461; d = d * x + 296.564248779674;
        d = d * x + 637.333633378831; d = d * x + 793.826512519948; d = d * x + 440.413735824752;
        c = e * n / d;
      } else {
        var b = x + 0.65; b = x + 4 / b; b = x + 3 / b; b = x + 2 / b; b = x + 1 / b;
        c = e / b / 2.506628274631;
      }
    }
    return z > 0 ? 1 - c : c;
  }

  function nums(vals) { return vals.filter(function (v) { return typeof v === 'number' && isFinite(v); }); }
  function mean(a) { var s = 0; a.forEach(function (v) { s += v; }); return a.length ? s / a.length : NaN; }
  function stdevS(a) {
    if (a.length < 2) return NaN;
    var m = mean(a), s = 0; a.forEach(function (v) { s += (v - m) * (v - m); });
    return Math.sqrt(s / (a.length - 1));
  }
  function round9(v) { return Math.round(v * 1e9) / 1e9; }

  // Rang percentile exact : nb de valeurs strictement inférieures / (n − 1)  (= PERCENTRANK.INC sans arrondi)
  function percentrank(sorted, x) {
    var n = sorted.length;
    if (n < 2) return 1;
    var lo = 0, hi = n;
    while (lo < hi) { var m = (lo + hi) >> 1; if (sorted[m] < x) lo = m + 1; else hi = m; }
    var r;
    if (lo < n && sorted[lo] === x) r = lo / (n - 1);
    else {
      // interpolation (x absent du tableau ; ne se produit pas ici)
      if (lo === 0 || lo === n) return NaN;
      var a = sorted[lo - 1], b = sorted[lo];
      r = ((lo - 1) + (x - a) / (b - a)) / (n - 1);
    }
    return r;
  }

  function parseSeuils(p) {
    return String(p || '').split(/[;|]/).map(function (x) { return Number(String(x).trim().replace(',', '.')); })
      .filter(function (x) { return isFinite(x); });
  }

  /* Calcule le score 0-100 (plus grand = plus prioritaire) de chaque valeur d'un indicateur */
  function scoresIndicateur(ind, valeurs) {
    var v = nums(valeurs);
    var sorted = v.slice().sort(function (a, b) { return a - b; });
    var mn = sorted[0], mx = sorted[sorted.length - 1], m = mean(v), sd = stdevS(v);
    var neg = ind.sens === '-';
    var seuils = parseSeuils(ind.parametre);
    var k = Math.round(Number(ind.parametre)) || 5;
    return valeurs.map(function (x) {
      if (typeof x !== 'number' || !isFinite(x)) return null;
      switch (ind.methode) {
        case 'minmax':
          if (mx === mn) return 50;
          return neg ? 100 * (mx - x) / (mx - mn) : 100 * (x - mn) / (mx - mn);
        case 'zscore':
          if (!(sd > 0)) return 50;
          var z = (x - m) / sd;
          return 100 * normCdf(neg ? -z : z);
        case 'seuils':
          var nb = seuils.length;
          if (!nb) return null;
          var c = 0; seuils.forEach(function (t) { if (x >= t) c++; });
          return neg ? 100 * (nb - c) / nb : 100 * c / nb;
        case 'quantiles':
          var pr = percentrank(sorted, x);
          if (neg) pr = 1 - pr;
          var cls = Math.min(k, 1 + Math.floor(round9(k * pr)));
          return 100 * (cls - 1) / (k - 1);
        case 'valeur':
          // classement direct par la valeur brute ; score proportionnel à la valeur (0 = aucun, 100 = valeur maximale)
          if (mn < 0) { if (mx === mn) return 50; return neg ? 100 * (mx - x) / (mx - mn) : 100 * (x - mn) / (mx - mn); }
          if (!(mx > 0)) return 50;
          return neg ? 100 * (mx - x) / mx : 100 * x / mx;
        default: // percentile
          var p = 100 * percentrank(sorted, x);
          return neg ? 100 - p : p;
      }
    });
  }

  function rangs(vals) { // RANK décroissant (ex aequo = même rang)
    return vals.map(function (v) {
      if (typeof v !== 'number') return null;
      var r = 1; vals.forEach(function (w) { if (typeof w === 'number' && w > v) r++; }); return r;
    });
  }

  /*
   * opts = { indicateurs: [retenus], districts: [{region, district}], valeurs: [[district, indicateur, valeur]],
   *          config: { k_ecart_type, manquants, valeur_neutre } }
   */
  function calculer(opts) {
    var inds = opts.indicateurs, dists = opts.districts, cfg = opts.config || {};
    var k = Number(cfg.k_ecart_type); if (!isFinite(k)) k = 1;
    var neutre = Number(cfg.valeur_neutre); if (!isFinite(neutre)) neutre = 50;
    var renorm = cfg.manquants === 'renormaliser';
    var idx = {};
    (opts.valeurs || []).forEach(function (v) {
      if (typeof v[2] === 'number' && isFinite(v[2])) idx[v[0] + '\u0001' + v[1]] = v[2];
    });
    var brut = {}, score = {};
    inds.forEach(function (i) {
      brut[i.id] = dists.map(function (d) { var x = idx[d.district + '\u0001' + i.id]; return x === undefined ? null : x; });
      score[i.id] = scoresIndicateur(i, brut[i.id]);
    });
    function composite(cle) {
      return dists.map(function (d, r) {
        var num = 0, den = 0, tot = 0;
        inds.forEach(function (i) {
          var w = Number(i[cle]) || 0, s = score[i.id][r];
          tot += w;
          if (s === null) { if (!renorm) num += w * neutre; }
          else { num += w * s; den += w; }
        });
        if (renorm) return den === 0 ? null : num / den;
        return tot === 0 ? null : num / tot;
      });
    }
    var se = composite('poids_effectif'), sq = composite('poids_equite');
    function stats(a) { var n = nums(a); var m = mean(n), sd = stdevS(n); return { moyenne: m, ecart_type: sd, seuil_p1: m + k * sd }; }
    var ste = stats(se), stq = stats(sq);
    function classe(s, st) {
      if (s === null) return 'Données insuffisantes';
      if (s >= st.seuil_p1) return 'Priorité 1';
      if (s >= st.moyenne) return 'Priorité 2';
      return 'Priorité 3';
    }
    var re = rangs(se), rq = rangs(sq);
    var ecart = dists.map(function (d, r) {
      if (se[r] === null || sq[r] === null) return null;
      return Math.max((se[r] - ste.moyenne) / ste.ecart_type, (sq[r] - stq.moyenne) / stq.ecart_type);
    });
    var ru = rangs(ecart);
    var ecartMin = dists.map(function (d, r) {
      if (se[r] === null || sq[r] === null) return null;
      return Math.min((se[r] - ste.moyenne) / ste.ecart_type, (sq[r] - stq.moyenne) / stq.ecart_type);
    });
    var ri = rangs(ecartMin);
    var lignes = dists.map(function (d, r) {
      var ce = classe(se[r], ste), cq = classe(sq[r], stq), cu;
      if (ce === 'Priorité 1' || cq === 'Priorité 1') cu = 'Priorité 1';
      else if (ce === 'Priorité 2' || cq === 'Priorité 2') cu = 'Priorité 2';
      else if (ce === 'Données insuffisantes' && cq === 'Données insuffisantes') cu = 'Données insuffisantes';
      else cu = 'Priorité 3';
      // noyau robuste (intersection) : P1 si P1 en effectif ET en équité ; P2 si au moins P2 dans les deux
      var ok2 = function (c) { return c === 'Priorité 1' || c === 'Priorité 2'; }, ci;
      if (ce === 'Priorité 1' && cq === 'Priorité 1') ci = 'Priorité 1';
      else if (ok2(ce) && ok2(cq)) ci = 'Priorité 2';
      else if (ce === 'Données insuffisantes' && cq === 'Données insuffisantes') ci = 'Données insuffisantes';
      else ci = 'Priorité 3';
      var motif = (ce === 'Priorité 1' && cq === 'Priorité 1') ? 'Effectif et équité' : ce === 'Priorité 1' ? 'Effectif seul' : cq === 'Priorité 1' ? 'Équité seul' : '';
      var manq = inds.filter(function (i) { return brut[i.id][r] === null; }).map(function (i) { return i.id; });
      var b = {}, s = {};
      inds.forEach(function (i) { b[i.id] = brut[i.id][r]; s[i.id] = score[i.id][r]; });
      return {
        region: d.region, district: d.district, brut: b, score: s, manquants: manq,
        score_effectif: se[r], score_equite: sq[r], rang_effectif: re[r], rang_equite: rq[r],
        classe_effectif: ce, classe_equite: cq, ecart_reduit_max: ecart[r], rang_union: ru[r], classe_union: cu, motif: motif,
        ecart_reduit_min: ecartMin[r], rang_intersection: ri[r], classe_intersection: ci
      };
    });
    return { lignes: lignes, stats: { effectif: ste, equite: stq, k: k } };
  }

  return { calculer: calculer, scoresIndicateur: scoresIndicateur, normCdf: normCdf, percentrank: percentrank, stdevS: stdevS };
})();
if (typeof module !== 'undefined') module.exports = Engine;
