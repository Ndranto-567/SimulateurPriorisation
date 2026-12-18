/*
 * api.js — Accès au backend.
 *   - mode « distant » : Web App Google Apps Script (URL https://script.google.com/macros/s/.../exec)
 *   - mode « démo »    : même logique (logic.js) exécutée dans le navigateur, stockage localStorage.
 *     Les pages admin.html et index.html ouvertes dans le même navigateur partagent les données démo.
 */
var Api = (function () {
  'use strict';
  var CLE_URL = 'pev_api', CLE_APP = 'pev_id_appareil', CLE_NOM = 'pev_nom', CLE_DB = 'pev_demo_db';

  function idAppareil() {
    var id = localStorage.getItem(CLE_APP);
    if (!id) {
      var r = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() :
        'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var v = Math.random() * 16 | 0; return (c === 'x' ? v : (v & 3 | 8)).toString(16); });
      id = 'APP-' + r.toUpperCase();
      localStorage.setItem(CLE_APP, id);
    }
    return id;
  }

  // ---------- stockage démo ----------
  function LocalStore() {
    var db;
    try { db = JSON.parse(localStorage.getItem(CLE_DB) || 'null'); } catch (e) { db = null; }
    this.db = db || { tables: {}, config: {} };
  }
  LocalStore.prototype.save = function () { localStorage.setItem(CLE_DB, JSON.stringify(this.db)); };
  LocalStore.prototype.read = function (t) { return JSON.parse(JSON.stringify(this.db.tables[t] || [])); };
  LocalStore.prototype.write = function (t, rows) { this.db.tables[t] = JSON.parse(JSON.stringify(rows)); this.save(); };
  LocalStore.prototype.append = function (t, rows) { this.db.tables[t] = (this.db.tables[t] || []).concat(JSON.parse(JSON.stringify(rows))); this.save(); };
  LocalStore.prototype.getConfig = function () { return JSON.parse(JSON.stringify(this.db.config)); };
  LocalStore.prototype.setConfig = function (m) { for (var k in m) this.db.config[k] = m[k]; this.save(); };
  LocalStore.prototype.withLock = function (fn) { return fn(); };
  LocalStore.prototype.now = function () {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  };
  LocalStore.prototype.adminKey = function () { return 'demo'; };

  // Seules sont acceptées : l'URL d'une Web App Apps Script, « demo », ou un serveur local de test
  function urlValide(u) { return u === 'demo' || /^https:\/\/script\.google(usercontent)?\.com\/.+/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u); }
  // adresse publiée avec le site (config.js), utilisée quand aucun lien n'a été ouvert sur cet appareil
  function urlConfig() { var c = window.PEV_CONFIG && window.PEV_CONFIG.api ? String(window.PEV_CONFIG.api).trim() : ''; return c && c !== 'demo' && urlValide(c) ? c : ''; }
  function url() {
    var u = localStorage.getItem(CLE_URL) || '';
    if (u && !urlValide(u)) { localStorage.removeItem(CLE_URL); u = ''; }
    return u || urlConfig();
  }
  function estDemo() { return url() === 'demo'; }

  // Nouvel essai automatique : « serveur occupé » (rien n'a été écrit, verrou non obtenu) pour toute action ;
  // coupure réseau seulement pour les lectures et le vote (renvoyé avec le même identifiant, donc jamais compté deux fois).
  var SURS = { etat: 1, donnees: 1, acces: 1 };
  function appeler(action, params, essai) {
    essai = essai || 0;
    var rejouer = function (e) {
      var sur = SURS[action] || (action === 'voter' && params && params.id_requete);
      if (essai < 3 && (e.occupe || (e.reseau && sur))) {
        var attente = 1500 * Math.pow(2, essai) + Math.floor(Math.random() * 1000);
        return new Promise(function (ok) { setTimeout(ok, attente); }).then(function () { return appeler(action, params, essai + 1); });
      }
      throw e;
    };
    return appelerUneFois(action, params).catch(rejouer);
  }
  function appelerUneFois(action, params) {
    var req = Object.assign({ action: action }, params || {});
    if (req.code === undefined && localStorage.getItem('pev_code')) req.code = localStorage.getItem('pev_code');
    // page administrateur : la clé (envoyée dans le corps POST, jamais dans l'adresse) ouvre aussi l'accès quand un code d'atelier est actif
    if (window.APP_MODE === 'admin' && req.cle === undefined) { var ka = sessionStorage.getItem('pev_admin_cle') || localStorage.getItem('pev_admin_cle'); if (ka) req.cle = ka; }
    var u = url();
    if (!u) return Promise.reject(new Error("Aucun lien de travail n'est configuré."));
    if (u === 'demo') {
      return new Promise(function (ok, ko) {
        setTimeout(function () {
          var r = Logic.traiter(new LocalStore(), JSON.parse(JSON.stringify(req)));
          if (r.ok) ok(r); else { var e1 = new Error(r.erreur); if (r.conflit) e1.conflit = r.conflit; ko(e1); }
        }, 120);
      });
    }
    return fetch(u, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(req) })
      .then(function (rep) {
        if (rep.status === 405 || rep.status === 404) throw new Error('Le lien de travail ne correspond pas à une Web App Google Apps Script active (code ' + rep.status + '). Utilisez le lien ou le code QR donné par l\'administrateur.');
        if (!rep.ok) throw new Error('Le serveur a répondu ' + rep.status + '.');
        return rep.text();
      })
      .then(function (t) {
        var r;
        try { r = JSON.parse(t); } catch (e) {
          throw new Error("Réponse inattendue du serveur. Vérifiez que la Web App est déployée avec l'accès « Tout le monde ».");
        }
        if (!r.ok) { var er = new Error(r.erreur || 'Erreur inconnue.'); if (r.code_requis) er.codeRequis = true; if (r.conflit) er.conflit = r.conflit; if (r.occupe) er.occupe = true; throw er; }
        if (ecouteur) { try { ecouteur(r); } catch (x) { /* ignoré */ } }
        return r;
      }, function (e) {
        if (e && e.name === 'TypeError') { var en = new Error('Connexion impossible au serveur (réseau ou lien incorrect).'); en.reseau = true; throw en; }
        throw e;
      });
  }

  var ecouteur = null; // appelé avec chaque réponse réussie du serveur (révision des données)
  return {
    surReponse: function (f) { ecouteur = f; },
    appeler: appeler, url: url, urlConfig: urlConfig, urlValide: urlValide, estDemo: estDemo, idAppareil: idAppareil,
    definirUrl: function (u) { u = (u || '').trim(); if (u && !urlValide(u)) throw new Error('Lien invalide : il doit s\'agir de l\'URL de la Web App Google Apps Script (https://script.google.com/macros/s/…/exec).'); localStorage.setItem(CLE_URL, u); },
    oublierUrl: function () { localStorage.removeItem(CLE_URL); },
    nom: function () { return localStorage.getItem(CLE_NOM) || ''; },
    code: function () { return localStorage.getItem('pev_code') || ''; },
    definirCode: function (c) { c = (c || '').trim(); if (c) localStorage.setItem('pev_code', c); else localStorage.removeItem('pev_code'); },
    definirNom: function (n) { localStorage.setItem(CLE_NOM, (n || '').trim()); },
    viderDemo: function () { localStorage.removeItem(CLE_DB); }
  };
})();
