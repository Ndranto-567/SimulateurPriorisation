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

  function url() { return localStorage.getItem(CLE_URL) || ''; }
  function estDemo() { return url() === 'demo'; }

  function appeler(action, params) {
    var req = Object.assign({ action: action }, params || {});
    var u = url();
    if (!u) return Promise.reject(new Error("Aucun lien de travail n'est configuré."));
    if (u === 'demo') {
      return new Promise(function (ok, ko) {
        setTimeout(function () {
          var r = Logic.traiter(new LocalStore(), JSON.parse(JSON.stringify(req)));
          if (r.ok) ok(r); else ko(new Error(r.erreur));
        }, 120);
      });
    }
    return fetch(u, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(req) })
      .then(function (rep) {
        if (!rep.ok) throw new Error('Le serveur a répondu ' + rep.status + '.');
        return rep.text();
      })
      .then(function (t) {
        var r;
        try { r = JSON.parse(t); } catch (e) {
          throw new Error("Réponse inattendue du serveur. Vérifiez que la Web App est déployée avec l'accès « Tout le monde ».");
        }
        if (!r.ok) throw new Error(r.erreur || 'Erreur inconnue.');
        return r;
      }, function (e) {
        if (e && e.name === 'TypeError') throw new Error('Connexion impossible au serveur (réseau ou lien incorrect).');
        throw e;
      });
  }

  return {
    appeler: appeler, url: url, estDemo: estDemo, idAppareil: idAppareil,
    definirUrl: function (u) { localStorage.setItem(CLE_URL, (u || '').trim()); },
    nom: function () { return localStorage.getItem(CLE_NOM) || ''; },
    definirNom: function (n) { localStorage.setItem(CLE_NOM, (n || '').trim()); },
    viderDemo: function () { localStorage.removeItem(CLE_DB); }
  };
})();
