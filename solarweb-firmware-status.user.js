// ==UserScript==
// @name         Solar.web – Firmware-Status in der Anlagenübersicht
// @namespace    https://github.com/mod42/installateur-userscripts
// @homepageURL  https://github.com/mod42/installateur-userscripts
// @downloadURL  https://raw.githubusercontent.com/mod42/installateur-userscripts/main/solarweb-firmware-status.user.js
// @updateURL    https://raw.githubusercontent.com/mod42/installateur-userscripts/main/solarweb-firmware-status.user.js
// @version      1.2
// @description  Zeigt in der Fronius-Solar.web-Anlagenübersicht je Anlage verfügbare, laufende und fehlgeschlagene Firmware-Updates sowie Offline-Geräte; Updates lassen sich per Klick starten.
// @match        https://www.solarweb.com/PvSystems/Widgets*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const CACHE_KEY = 'pvd_fw_cache_v1';
  const CACHE_TTL_MS = 15 * 60 * 1000;   // Ergebnisse 15 min wiederverwenden (Seite lädt sich selbst neu)
  const CONCURRENCY = 3;                 // gleichzeitige Abfragen – Solar.web nicht fluten
  const DELAY_MS = 200;                  // Pause je Abfrage-Strang
  const FAMILY = { Gen24Main: 'GEN24', Battery: 'Batterie', Datamanager: 'Datamanager', InverterLn: 'WR (Snap)' };

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const $ = window.jQuery;

  // ---------- Styles ----------
  const css = document.createElement('style');
  css.textContent = `
    .pvd-fw{margin-top:4px;font-size:11px;line-height:1.35}
    .pvd-fw .ok{color:#2e7d32}.pvd-fw .upd{color:#e65100;font-weight:600}
    .pvd-fw .err{color:#c62828;font-weight:600}.pvd-fw .run{color:#1565c0}.pvd-fw .off{color:#757575}
    .pvd-fw button{margin-left:6px;padding:0 6px;font-size:11px;cursor:pointer;border:1px solid #e65100;background:#fff;color:#e65100;border-radius:3px}
    .pvd-fw button:disabled{opacity:.5;cursor:default}
    #pvd-fw-bar{margin:8px 0;font-size:12px}
    #pvd-fw-bar button{margin-right:8px;padding:2px 8px;cursor:pointer}`;
  document.head.appendChild(css);

  // ---------- Daten holen ----------
  async function loadComponentsPage(pvSystemId) {
    const html = await (await fetch('/PvSystemComponents/Components?pvSystemId=' + pvSystemId, { credentials: 'include' })).text();
    const pick = k => {
      const m = html.match(new RegExp(k + "\\s*[:=]\\s*['\"]([^'\"]+)['\"]"));
      return m ? m[1].replace(/&amp;/g, '&') : null;
    };
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tokenInput = doc.querySelector('input[name="__RequestVerificationToken"]');
    return { infoUrl: pick('getUpdateInfosUrl'), startUrl: pick('startUpdateUrl'), token: tokenInput ? tokenInput.value : null };
  }

  // Adresse der Update-Abfrage einmal aus einer Komponentenseite lernen, danach nur noch die ID einsetzen.
  let infoTemplate = null;   // z. B. "/Firmware/…?pvSystemId={ID}"

  async function fetchInfo(url) {
    const r = await fetch(url, {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' }
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (!j || !j.data || !Array.isArray(j.data.UpdateInfos)) throw new Error('unerwartete Antwort');
    return j;
  }

  async function checkSystem(pvSystemId) {
    let j = null;
    if (infoTemplate) {
      try { j = await fetchInfo(infoTemplate.replace('{ID}', encodeURIComponent(pvSystemId))); }
      catch { j = null; }                 // Fallback: Komponentenseite laden
    }
    if (!j) {
      const p = await loadComponentsPage(pvSystemId);
      if (!p.infoUrl) return { error: 'keine Update-Info (nur Gastrechte?)' };
      if (!infoTemplate && p.infoUrl.includes(pvSystemId)) infoTemplate = p.infoUrl.split(pvSystemId).join('{ID}');
      j = await fetchInfo(p.infoUrl);
    }
    const items = (j.data && j.data.UpdateInfos || []).map(u => {
      const a = u.AvailableUpdate || {};
      return {
        componentId: u.ComponentId, dataSourceId: u.DataSourceId, family: u.UpdateFamily,
        online: u.IsOnline, status: u.UpdateStatus,
        installed: a.InstalledVersion, available: a.UpdateVersion,
        newer: !!a.NewerVersionAvailable, allowed: !!a.IsUpdateAllowed
      };
    });
    return { items };
  }

  async function startUpdate(pvSystemId, items) {
    const p = await loadComponentsPage(pvSystemId);
    if (!p.startUrl) throw new Error('Start-URL nicht gefunden');
    const body = new URLSearchParams();
    body.set('devices', JSON.stringify(items.map(i => ({
      componentId: i.componentId, dataSourceId: i.dataSourceId, firmwareVersion: i.available
    }))));
    body.set('pvSystemId', pvSystemId);
    if (p.token) body.set('__RequestVerificationToken', p.token);
    const r = await fetch(p.startUrl, {
      method: 'POST', credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  }

  // ---------- Cache ----------
  const loadCache = () => {
    try { const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null'); return c && Date.now() - c.at < CACHE_TTL_MS ? c : null; }
    catch { return null; }
  };
  const saveCache = c => { try { sessionStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch {} };

  // ---------- Darstellung ----------
  function dedupe(items) {
    const seen = new Set();
    return items.filter(i => { const k = [i.family, i.installed, i.available, i.status, i.online].join('|'); if (seen.has(k)) return false; seen.add(k); return true; });
  }

  function render(row, result) {
    const cell = row.querySelector('td:last-child');
    if (!cell) return;
    let box = cell.querySelector('.pvd-fw');
    if (!box) { box = document.createElement('div'); box.className = 'pvd-fw'; cell.appendChild(box); }
    box.innerHTML = '';
    if (!result) { box.innerHTML = '<span class="off">…</span>'; return; }
    if (result.error) { box.innerHTML = `<span class="off">${result.error}</span>`; return; }

    const items = dedupe(result.items);
    const lines = [];
    const offline = items.some(i => !i.online);
    if (offline) lines.push('<span class="off">● offline</span>');
    items.filter(i => i.status === 'Failed').forEach(i => lines.push(`<span class="err">✗ ${FAMILY[i.family] || i.family}: Update fehlgeschlagen</span>`));
    items.filter(i => i.status === 'InProgress').forEach(i => lines.push(`<span class="run">⏳ ${FAMILY[i.family] || i.family}: Update läuft</span>`));
    const upd = items.filter(i => i.newer);
    upd.forEach(i => lines.push(`<span class="upd">↑ ${FAMILY[i.family] || i.family}: ${i.installed} → ${i.available}</span>`));
    if (!lines.length) lines.push('<span class="ok">✓ aktuell</span>');
    box.innerHTML = lines.join('<br>');

    // Update-Button: nur für online, erlaubt, nicht bereits laufend
    const startable = result.items.filter(i => i.newer && i.online && i.allowed && i.status !== 'InProgress');
    if (startable.length) {
      const btn = document.createElement('button');
      btn.textContent = 'Update starten';
      btn.addEventListener('click', async ev => {
        ev.stopPropagation(); ev.preventDefault();          // Zeilenklick (Anlage öffnen) verhindern
        const name = row.querySelectorAll('td')[1]?.innerText.trim();
        const list = dedupe(startable).map(i => `• ${FAMILY[i.family] || i.family}: ${i.installed} → ${i.available}`).join('\n');
        if (!confirm(`Firmware-Update für „${name}“ starten?\n\n${list}\n\nWährend des Updates darf die Anlage nicht vom Netz getrennt werden.`)) return;
        btn.disabled = true; btn.textContent = 'wird gestartet…';
        try {
          await startUpdate(row.id, startable);
          btn.textContent = 'gestartet ✓';
          startable.forEach(i => { i.status = 'InProgress'; i.newer = false; });
          const c = loadCache(); if (c) { c.results[row.id] = result; saveCache(c); }
        } catch (e) {
          btn.disabled = false; btn.textContent = 'Fehler – erneut';
          alert('Update-Start fehlgeschlagen: ' + e.message + '\nBitte in Solar.web unter Einstellungen → Komponenten prüfen.');
        }
      });
      box.appendChild(document.createElement('br'));
      box.appendChild(btn);
    }
  }

  // ---------- Steuerung ----------
  let results = {};
  let scanning = false;

  function allRows() {
    try { return $('table').first().DataTable().rows().nodes().toArray().filter(n => n.id); }
    catch { return [...document.querySelectorAll('table tbody tr[id]')]; }
  }

  function renderAll() { allRows().forEach(r => render(r, results[r.id])); updateSummary(); }

  function updateSummary() {
    const el = document.getElementById('pvd-fw-summary'); if (!el) return;
    const vals = Object.values(results).filter(r => r && r.items);
    const nUpd = vals.filter(r => r.items.some(i => i.newer)).length;
    const nErr = vals.filter(r => r.items.some(i => i.status === 'Failed')).length;
    const nOff = vals.filter(r => r.items.some(i => !i.online)).length;
    const c = loadCache();
    el.textContent = scanning ? `prüfe… ${vals.length}/${allRows().length}`
      : `${nUpd} mit Update · ${nErr} fehlgeschlagen · ${nOff} offline` + (c ? ` · Stand ${new Date(c.at).toLocaleTimeString('de-DE')}` : '');
  }

  async function scan(force) {
    if (scanning) return;
    const cached = !force && loadCache();
    // Zwischenstand übernehmen: fertige Anlagen nicht erneut abfragen
    results = cached ? cached.results : {};
    if (cached && cached.infoTemplate) infoTemplate = cached.infoTemplate;
    const startedAt = cached ? cached.at : Date.now();
    const rows = allRows();
    renderAll();
    const todo = rows.filter(r => !(r.id in results));
    if (!todo.length) return;

    scanning = true;
    const persist = () => saveCache({ at: startedAt, results, infoTemplate });
    const checkRow = async row => {
      try { results[row.id] = await checkSystem(row.id); }
      catch (e) { results[row.id] = { error: 'Fehler: ' + e.message }; }
      render(row, results[row.id]); updateSummary(); persist();
    };
    // erste Anlage allein, damit die Abfrage-Adresse gelernt wird; danach CONCURRENCY parallel
    await checkRow(todo[0]);
    let next = 1;
    const worker = async () => {
      while (next < todo.length) {
        const row = todo[next++];
        await checkRow(row);
        await sleep(DELAY_MS);
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    scanning = false;
    updateSummary();
  }

  function addBar() {
    if (document.getElementById('pvd-fw-bar')) return;
    const table = document.querySelector('table'); if (!table) return;
    const bar = document.createElement('div');
    bar.id = 'pvd-fw-bar';
    bar.innerHTML = `<button id="pvd-fw-rescan">Firmware neu prüfen</button><button id="pvd-fw-filter">nur mit Handlungsbedarf</button><span id="pvd-fw-summary"></span>`;
    table.parentElement.insertBefore(bar, table);
    document.getElementById('pvd-fw-rescan').onclick = () => scan(true);
    let filtered = false;
    document.getElementById('pvd-fw-filter').onclick = e => {
      filtered = !filtered;
      e.target.textContent = filtered ? 'alle anzeigen' : 'nur mit Handlungsbedarf';
      const dt = $('table').first().DataTable();
      dt.rows().nodes().toArray().forEach(n => {
        const r = results[n.id];
        const need = r && r.items && r.items.some(i => i.newer || i.status === 'Failed' || i.status === 'InProgress' || !i.online);
        n.style.display = filtered && !need ? 'none' : '';
      });
      if (filtered) dt.page.len(-1).draw(false);
    };
  }

  async function init() {
    for (let i = 0; i < 40 && !(document.querySelector('table tbody tr[id]') && $ && $.fn.dataTable); i++) await sleep(250);
    if (!document.querySelector('table tbody tr[id]')) return;
    addBar();
    try { $('table').first().on('draw.dt', renderAll); } catch {}
    // Solar.web aktualisiert die Tabelle periodisch und schreibt dabei die Zellen neu (ohne draw-Event).
    // Fehlende Statuszeilen daher bei jeder Änderung im tbody wieder einsetzen.
    const tbody = document.querySelector('table tbody');
    if (tbody) {
      let pending = false;
      new MutationObserver(() => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
          pending = false;
          allRows().forEach(r => { if (r.id in results && !r.querySelector('.pvd-fw')) render(r, results[r.id]); });
        });
      }).observe(tbody, { childList: true, subtree: true });
    }
    scan(false);
  }

  init();
})();
