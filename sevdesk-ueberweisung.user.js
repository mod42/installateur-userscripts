// ==UserScript==
// @name         sevDesk – abweichender Zahlungsempfänger & Termin-Überweisung
// @namespace    https://github.com/mod42/installateur-userscripts
// @homepageURL  https://github.com/mod42/installateur-userscripts
// @downloadURL  https://raw.githubusercontent.com/mod42/installateur-userscripts/main/sevdesk-ueberweisung.user.js
// @updateURL    https://raw.githubusercontent.com/mod42/installateur-userscripts/main/sevdesk-ueberweisung.user.js
// @version      1.0
// @description  sevDesk-Dialog „Überweisung tätigen“: Empfänger nach eigenen Regeln ersetzen (anderer Kontakt oder Namensänderung) und das Fälligkeitsdatum des Belegs als Termin-Überweisung setzen.
// @match        https://my.sevdesk.de/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  /*
   * REGELN
   * Die Regeln liegen nicht im Script, sondern im localStorage von my.sevdesk.de (Schlüssel
   * "tm-sevdesk-ueberweisung-rules"). Bearbeiten über den Link „⚙ Empfänger-Regeln“ im Dialog.
   * Format (JSON-Liste), match ist ein regulärer Ausdruck (ohne Groß-/Kleinschreibung) auf den
   * vorbelegten Empfängernamen (= Lieferant des Belegs); die erste passende Regel gewinnt:
   *
   * { "label": "...", "match": "^Lieferant GmbH", "action": "contact", "search": "Factoring", "contactId": "123" }
   *     -> anderen sevDesk-Kontakt wählen; sevDesk übernimmt Name, IBAN und BIC aus diesem Kontakt.
   *        search = Suchbegriff fürs Feld „An“, contactId = ID des Zielkontakts.
   * { "label": "...", "match": "^Firma Muster$", "action": "replace", "from": "^Firma", "to": "Max" }
   *     -> Teil des Namens ersetzen (from = regulärer Ausdruck), IBAN/BIC bleiben.
   * { "label": "...", "match": "^Firma X$", "action": "name", "to": "Erika Muster" }
   *     -> Namen fest setzen, IBAN/BIC bleiben.
   */
  const STORAGE_KEY = 'tm-sevdesk-ueberweisung-rules';
  const EXAMPLE = [
    { label: 'Beispiel: Lieferant -> Factoring-Kontakt', match: '^Lieferant GmbH$', action: 'contact', search: 'Factoring', contactId: '123456' },
    { label: 'Beispiel: Firma -> Inhaber', match: '^Montagedienst Muster$', action: 'replace', from: '^Montagedienst', to: 'Max' },
  ];

  function loadRules() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      return raw.map((r) => ({
        ...r,
        match: new RegExp(r.match, 'i'),
        from: r.from !== undefined ? new RegExp(r.from) : undefined,
      }));
    } catch (e) {
      console.warn('[sevdesk-ueberweisung] Regeln ungültig:', e);
      return [];
    }
  }

  function editRules() {
    const current = localStorage.getItem(STORAGE_KEY) || JSON.stringify(EXAMPLE, null, 1);
    const input = prompt('Empfänger-Regeln als JSON (Format siehe README des Scripts):', current);
    if (input === null) return;
    try {
      const parsed = JSON.parse(input);
      if (!Array.isArray(parsed)) throw new Error('Liste erwartet');
      parsed.forEach((r) => { new RegExp(r.match); if (r.from !== undefined) new RegExp(r.from); });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
      alert(`${parsed.length} Regel(n) gespeichert. Gilt ab dem nächsten Öffnen des Dialogs.`);
    } catch (e) {
      alert('Nicht gespeichert, JSON oder regulärer Ausdruck ungültig: ' + e.message);
    }
  }

  function addSettingsLink(dialog) {
    if (dialog.querySelector('[data-tm-rules-link]')) return;
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = '⚙ Empfänger-Regeln';
    a.setAttribute('data-tm-rules-link', '');
    a.style.cssText = 'display:inline-block;margin:4px 0;font:12px sans-serif;color:#6b7280;';
    a.addEventListener('click', (e) => { e.preventDefault(); editRules(); });
    const recipient = dialog.querySelector(SEL_RECIPIENT);
    const anchor = recipient && recipient.closest('div');
    (anchor ? anchor.parentElement : dialog).appendChild(a);
  }

  // Fälligkeitsdatum des Belegs automatisch als Ausführungsdatum (Termin-Überweisung) setzen
  const SCHEDULE_BY_DUE_DATE = true;

  const SEL_RECIPIENT = 'input[placeholder="Kontakt suchen"]';
  const SEL_IBAN = 'input[name="iban"]';
  const handled = new WeakSet();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;

  function setReactValue(input, value) {
    input.focus();
    nativeSetter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function waitFor(fn, timeout = 6000, step = 150) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  function toast(dialog, text, ok = true) {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText =
      'margin:8px 0;padding:8px 10px;border-radius:6px;font:13px/1.4 sans-serif;' +
      (ok ? 'background:#e6f4ea;color:#14532d;border:1px solid #86c99a;'
          : 'background:#fdecea;color:#7f1d1d;border:1px solid #f5a3a3;');
    const recipient = dialog.querySelector(SEL_RECIPIENT);
    const anchor = recipient && recipient.closest('div');
    (anchor ? anchor.parentElement : dialog).appendChild(el);
  }

  function matches(rule, name) {
    return rule.match instanceof RegExp ? rule.match.test(name) : name === rule.match;
  }

  // Liefert den gewünschten Empfänger-Text bzw. führt die Kontaktauswahl aus
  async function setRecipient(dialog, input, rule, original) {
    if (rule.action === 'contact') {
      setReactValue(input, rule.search);
      const opt = await waitFor(() => document.querySelector(`[role="option"][id$="-${rule.contactId}"]`));
      if (!opt) return null;
      opt.click();
      await sleep(400);
    } else if (rule.action === 'replace') {
      setReactValue(input, original.replace(rule.from, rule.to));
    } else if (rule.action === 'name') {
      setReactValue(input, rule.to);
    } else {
      return null;
    }
    input.blur();
    return input.value;
  }

  async function applyRule(dialog, input, rule) {
    const original = input.value;
    // sevDesk belegt das Feld beim Öffnen u. U. ein zweites Mal vor -> kurz warten, danach prüfen
    await sleep(1200);
    let wanted = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      wanted = await setRecipient(dialog, input, rule, original);
      if (wanted === null) break;
      await sleep(1000);
      if (input.value === wanted && input.value !== original) break;
    }
    if (wanted === null) {
      toast(dialog, `Regel "${rule.label}": Zielkontakt nicht gefunden – bitte Empfänger manuell wählen.`, false);
      return;
    }
    if (input.value !== wanted) {
      toast(dialog, `Regel "${rule.label}": Empfänger ließ sich nicht dauerhaft setzen – bitte manuell prüfen.`, false);
      return;
    }
    const iban = dialog.querySelector(SEL_IBAN);
    if (!iban || !iban.value) {
      toast(dialog, `Regel "${rule.label}": Empfänger gesetzt, aber keine IBAN – bitte prüfen.`, false);
      return;
    }
    toast(dialog, `Empfänger angepasst (${rule.label}): "${original}" → "${input.value}". Bitte vor dem Absenden prüfen.`);
  }

  async function handleDialog(dialog) {
    if (handled.has(dialog)) return;
    handled.add(dialog);
    // Vorbelegung abwarten
    const input = await waitFor(() => {
      const i = dialog.querySelector(SEL_RECIPIENT);
      return i && i.value ? i : null;
    }, 4000);
    if (!input) return;
    addSettingsLink(dialog);
    const rule = loadRules().find((r) => matches(r, input.value.trim()));
    if (rule) await applyRule(dialog, input, rule);
    if (SCHEDULE_BY_DUE_DATE) await scheduleByDueDate(dialog);
  }

  // ---------- Fälligkeit -> Termin-Überweisung ----------

  function voucherIdFromUrl() {
    const m = location.pathname.match(/\/ex\/(?:detail|edit)\/(?:type\/VOU\/)?id\/(\d+)/);
    return m ? m[1] : null;
  }

  async function fetchDueDate(id) {
    const r = await fetch(`/api/v1/Voucher/${id}`, { credentials: 'include' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const v = ((await r.json()).objects || [])[0];
    return v && v.paymentDeadline ? v.paymentDeadline.slice(0, 10) : null; // YYYY-MM-DD
  }

  const fmt = (iso) => iso.split('-').reverse().join('.');
  const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // TARGET2-Feiertage (an denen SEPA nicht ausgeführt wird): 1.1., Karfreitag, Ostermontag, 1.5., 25.12., 26.12.
  function easterSunday(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(y, month - 1, day);
  }
  function isBankDay(iso) {
    const [y, mo, da] = iso.split('-').map(Number);
    const d = new Date(y, mo - 1, da);
    if (d.getDay() === 0 || d.getDay() === 6) return false;
    const e = easterSunday(y);
    const shift = (n) => isoOf(new Date(e.getFullYear(), e.getMonth(), e.getDate() + n));
    const holidays = [`${y}-01-01`, `${y}-05-01`, `${y}-12-25`, `${y}-12-26`, shift(-2), shift(1)];
    return !holidays.includes(iso);
  }
  function lastBankDayOnOrBefore(iso) {
    const [y, mo, da] = iso.split('-').map(Number);
    const d = new Date(y, mo - 1, da);
    while (!isBankDay(isoOf(d))) d.setDate(d.getDate() - 1);
    return isoOf(d);
  }

  async function scheduleByDueDate(dialog) {
    const id = voucherIdFromUrl();
    if (!id) return; // Dialog nicht aus einer Belegansicht geöffnet
    let due;
    try { due = await fetchDueDate(id); } catch (e) {
      toast(dialog, `Fälligkeit konnte nicht gelesen werden (${e.message}).`, false);
      return;
    }
    if (!due) return; // Beleg ohne Fälligkeit -> nichts tun

    const radio = dialog.querySelector('input[type="radio"][value="scheduled"]');
    if (!radio) return;
    radio.click();
    const dateInput = await waitFor(() => dialog.querySelector('input[aria-label^="Ausführungsdatum"]'), 3000);
    if (!dateInput) { toast(dialog, 'Feld "Ausführungsdatum" nicht gefunden.', false); return; }
    (dateInput.closest('[role="button"]') || dateInput).click();
    const grid = await waitFor(() => document.querySelector('table[role="grid"]'), 3000);
    if (!grid) { toast(dialog, 'Kalender ließ sich nicht öffnen.', false); return; }

    // Zieltag: spätester Bankarbeitstag <= Fälligkeit (Wochenende/TARGET2-Feiertage überspringen)
    const target = lastBankDayOnOrBefore(due);
    // Monat mit dem Zieltag ansteuern
    for (let i = 0; i < 24 && !document.querySelector(`td[data-day="${target}"]`); i++) {
      const next = document.querySelector('[data-testid="navButton-next"]');
      if (!next || next.disabled) break;
      const before = grid.ownerDocument.querySelector('table[role="grid"]')?.getAttribute('aria-label');
      next.click();
      await waitFor(() => document.querySelector('table[role="grid"]')?.getAttribute('aria-label') !== before, 2000, 50);
    }
    const isFree = (td) => !td.classList.contains('rdp-disabled') && !td.hasAttribute('data-disabled')
      && !td.classList.contains('rdp-outside') && td.querySelector('button:not([disabled])');
    const pickable = [...document.querySelectorAll('td[data-day]')]
      .filter((td) => td.dataset.day <= target && isBankDay(td.dataset.day) && isFree(td))
      .sort((a, b) => a.dataset.day.localeCompare(b.dataset.day))
      .map((td) => td.querySelector('button'));
    const btn = pickable.pop();
    if (!btn) {
      // Fälligkeit liegt vor dem frühesten Termin -> Sofort-Überweisung lassen
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const instant = dialog.querySelector('input[type="radio"][value="instant"]');
      if (instant) instant.click();
      toast(dialog, `Fälligkeit ${fmt(due)} ist kein wählbarer Termin mehr – Sofort-Überweisung belassen.`, false);
      return;
    }
    btn.click();
    await sleep(200);
    const chosen = btn.closest('td').dataset.day;
    toast(dialog, chosen === due
      ? `Termin-Überweisung auf Fälligkeit ${fmt(due)} gesetzt.`
      : `Fälligkeit ${fmt(due)} ist kein Bankarbeitstag bzw. nicht wählbar – Termin auf ${fmt(chosen)} vorgezogen.`);
  }

  function scan() {
    document.querySelectorAll('dialog[open]').forEach((d) => {
      if (d.querySelector(SEL_IBAN) && d.querySelector(SEL_RECIPIENT)) handleDialog(d);
    });
  }

  // Dialog-Element wird beim Schließen ggf. wiederverwendet -> beim Schließen freigeben
  document.addEventListener('close', (e) => handled.delete(e.target), true);

  new MutationObserver(scan).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['open'],
  });
  scan();
})();
