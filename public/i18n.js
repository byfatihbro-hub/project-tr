/* Project TR — çok dilli arayüz (i18n)
 * - Türkçe varsayılan. Kaynak metin Türkçe; /lang/<kod>.json içindeki "strings" (TR -> hedef) ve "patterns" (regex) ile çevrilir.
 * - Çeviri dosyasında olmayan metin Türkçe kalır (hiçbir şey bozulmaz). ?i18nlog=1 ile eksik metinler konsola yazılır.
 * - Oyuncu mesajları, kullanıcı adları, araç adları ve müzik başlıkları ÇEVRİLMEZ: [data-noi18n] içindeki her şey atlanır
 *   ve sözlükte olmayan hiçbir metne dokunulmaz.
 * - Yeni dil eklemek: public/lang/<kod>.json oluştur + languages.json'a ekle ("ready": true yap).
 */
(function () {
  'use strict';
  var KEY = 'project_tr_lang', lang = 'tr', dict = {}, pats = [], langs = null, log = /[?&]i18nlog=1/.test(location.search), missing = {};
  try { lang = localStorage.getItem(KEY) || 'tr'; } catch (e) { }
  var ATTRS = ['placeholder', 'title', 'aria-label'];
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1, CODE: 1 };

  function tr(s) {
    if (lang === 'tr' || s == null) return s;
    var str = String(s), m = /^(\s*)([\s\S]*?)(\s*)$/.exec(str), core = m[2];
    if (!core) return str;
    var out = dict[core];
    if (out === undefined) { for (var i = 0; i < pats.length; i++) { if (pats[i][0].test(core)) { out = core.replace(pats[i][0], pats[i][1]); break; } } }
    if (out === undefined) { if (log && /[A-Za-zÇĞİÖŞÜçğıöşü]{3,}/.test(core) && !missing[core]) { missing[core] = 1; console.log('[i18n eksik]', core); } return str; }
    return m[1] + out + m[3];
  }
  function skipped(n) { for (var e = n.nodeType === 1 ? n : n.parentNode; e && e.nodeType === 1; e = e.parentNode) { if (SKIP[e.tagName] || e.hasAttribute('data-noi18n')) return true; } return false; }
  function doText(n) {
    if (skipped(n)) return;
    var cur = n.data;
    if (n.__t !== undefined && cur === n.__t) return;            // bizim yazdığımız değer
    if (lang === 'tr') { if (n.__o !== undefined && cur === n.__t) { n.data = n.__o; } n.__o = undefined; n.__t = undefined; return; }
    var t = tr(cur);
    n.__o = cur; n.__t = t; if (t !== cur) n.data = t;
  }
  function doAttrs(el) {
    if (el.nodeType !== 1 || skipped(el)) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i]; if (!el.hasAttribute(a)) continue;
      var cur = el.getAttribute(a), st = el.__ia || (el.__ia = {});
      if (st[a] && st[a].t === cur) { if (lang === 'tr') { el.setAttribute(a, st[a].o); st[a] = null; } continue; }
      if (lang === 'tr') continue;
      var t = tr(cur); st[a] = { o: cur, t: t }; if (t !== cur) el.setAttribute(a, t);
    }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) { if (SKIP[root.tagName] || root.hasAttribute('data-noi18n')) return; doAttrs(root); }
    var w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: function (n) { if (n.nodeType === 1 && (SKIP[n.tagName] || n.hasAttribute('data-noi18n'))) return NodeFilter.FILTER_REJECT; return NodeFilter.FILTER_ACCEPT; } });
    var n; while ((n = w.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
  }
  var mo = null, pending = false, queue = [];
  function flush() { pending = false; var q = queue; queue = []; q.forEach(walk); }
  function start() {
    if (mo || !window.MutationObserver) return;
    mo = new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) { var m = ms[i]; if (m.type === 'childList') { m.addedNodes.forEach(function (n) { queue.push(n); }); } else if (m.type === 'characterData') queue.push(m.target); else if (m.type === 'attributes') queue.push(m.target); }
      if (!pending) { pending = true; (window.requestAnimationFrame || setTimeout)(flush); }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  // alert / confirm / prompt çevirisi
  ['alert', 'confirm', 'prompt'].forEach(function (k) { var o = window[k]; if (!o || o.__i18n) return; var f = function (m, d) { return k === 'prompt' ? o.call(window, tr(m), d) : o.call(window, tr(m)); }; f.__i18n = 1; window[k] = f; });

  function load(code, cb) {
    if (code === 'tr') { dict = {}; pats = []; cb(); return; }
    fetch('/lang/' + encodeURIComponent(code) + '.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      dict = (j && j.strings) || {}; pats = ((j && j.patterns) || []).map(function (p) { try { return [new RegExp(p[0]), p[1]]; } catch (e) { return null; } }).filter(Boolean); cb();
    }).catch(function () { dict = {}; pats = []; cb(); });
  }
  function apply() { document.documentElement.lang = lang; walk(document.body || document.documentElement); var s = document.getElementById('i18nSel'); if (s) s.value = lang; try { window.dispatchEvent(new CustomEvent('languagechange-tr', { detail: lang })); } catch (e) { } }
  function setLang(code) {
    try { localStorage.setItem(KEY, code); } catch (e) { }
    var old = lang; lang = code;
    load(code, function () { if (old !== 'tr' && code !== old) { /* önce eski çeviriyi geri al */ var l = lang; lang = 'tr'; walk(document.body); lang = l; } apply(); });
  }
  function buildSelector() {
    var sc = document.currentScript || document.querySelector('script[src*="i18n.js"]');
    if (sc && sc.hasAttribute('data-nobtn')) return;
    fetch('/lang/languages.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (j) {
      langs = j.languages || []; var s = document.createElement('select'); s.id = 'i18nSel'; s.setAttribute('data-noi18n', '1'); s.setAttribute('aria-label', 'Language');
      s.style.cssText = 'position:fixed;top:6px;right:6px;z-index:99999;opacity:.75;background:#1b2233;color:#fff;border:1px solid #445;border-radius:8px;padding:3px 4px;font-size:12px;max-width:110px';
      langs.forEach(function (l) { var o = document.createElement('option'); o.value = l.code; o.textContent = '🌐 ' + l.name + (l.ready ? '' : ' (soon)'); if (!l.ready) o.disabled = true; s.appendChild(o); });
      s.value = lang; s.onchange = function () { setLang(s.value); }; (document.body || document.documentElement).appendChild(s);
    }).catch(function () { });
  }
  window.TRi18n = { t: tr, setLang: setLang, get lang() { return lang; }, missing: missing };
  window.t = window.t || tr;
  function init() { start(); load(lang, function () { apply(); buildSelector(); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
