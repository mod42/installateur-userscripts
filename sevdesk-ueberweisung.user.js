// ==UserScript==
// @name         sevDesk – abweichender Zahlungsempfänger & Termin-Überweisung
// @namespace    https://github.com/mod42/installateur-userscripts
// @homepageURL  https://github.com/mod42/installateur-userscripts
// @downloadURL  https://raw.githubusercontent.com/mod42/installateur-userscripts/main/sevdesk-ueberweisung.user.js
// @updateURL    https://raw.githubusercontent.com/mod42/installateur-userscripts/main/sevdesk-ueberweisung.user.js
// @version      1.4
// @description  sevDesk-Dialog „Überweisung tätigen“: Empfänger nach eigenen Regeln oder per Knopf ersetzen (anderer Kontakt oder Namensänderung, optional mit Zusatz im Verwendungszweck) und das Fälligkeitsdatum des Belegs als Termin-Überweisung setzen.
// @match        https://my.sevdesk.de/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  /*
   * EINSTELLUNGEN
   * Regeln und Knöpfe liegen nicht im Script, sondern im localStorage von my.sevdesk.de
   * (Schlüssel "tm-sevdesk-ueberweisung-rules" und "tm-sevdesk-ueberweisung-buttons").
   * Bearbeiten über den Link „⚙ Einstellungen“ im Dialog, als JSON-Objekt { "rules": [...], "buttons": [...] }.
   *
   * rules – greifen automatisch beim Öffnen. match ist ein regulärer Ausdruck (ohne Groß-/Kleinschreibung)
   * auf den vorbelegten Empfängernamen (= Lieferant des Belegs); die erste passende Regel gewinnt:
   * { "label": "...", "match": "^Lieferant GmbH", "action": "contact", "search": "Factoring", "contactId": "123" }
   *     -> anderen sevDesk-Kontakt wählen; sevDesk übernimmt Name, IBAN und BIC aus diesem Kontakt.
   *        search = Suchbegriff fürs Feld „An“, contactId = ID des Zielkontakts.
   * { "label": "...", "match": "^Firma Muster$", "action": "replace", "from": "^Firma", "to": "Max" }
   *     -> Teil des Namens ersetzen (from = regulärer Ausdruck), IBAN/BIC bleiben.
   * { "label": "...", "match": "^Firma X$", "action": "name", "to": "Erika Muster" }
   *     -> Namen fest setzen, IBAN/BIC bleiben.
   *
   * buttons – erscheinen als Knöpfe unter dem Feld „An“ und greifen erst per Klick. Gleiche Aktionen
   * "contact" und "name" wie bei den Regeln, zusätzlich optional:
   *   "purposeSuffix": Text, der an den Verwendungszweck angehängt wird.
   *   "purposePrefix": Text, der dem Verwendungszweck vorangestellt wird.
   * { "label": "An Max Muster (Erstattung)", "action": "contact", "search": "Max Muster", "contactId": "123",
   *   "purposeSuffix": "Erstattung Auslage" }
   */
  const STORAGE_KEY = 'tm-sevdesk-ueberweisung-rules';
  const BUTTONS_KEY = 'tm-sevdesk-ueberweisung-buttons';
  const EXAMPLE = {
    rules: [
      { label: 'Beispiel: Lieferant -> Factoring-Kontakt', match: '^Lieferant GmbH$', action: 'contact', search: 'Factoring', contactId: '123456' },
      { label: 'Beispiel: Firma -> Inhaber', match: '^Montagedienst Muster$', action: 'replace', from: '^Montagedienst', to: 'Max' },
    ],
    buttons: [
      { label: 'An Max Muster (Erstattung)', action: 'contact', search: 'Max Muster', contactId: '123456', purposeSuffix: 'Erstattung Auslage' },
    ],
  };

  const readJson = (key) => {
    try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { return []; }
  };

  function loadRules() {
    try {
      return readJson(STORAGE_KEY).map((r) => ({
        ...r,
        match: new RegExp(r.match, 'i'),
        from: r.from !== undefined ? new RegExp(r.from) : undefined,
      }));
    } catch (e) {
      console.warn('[sevdesk-ueberweisung] Regeln ungültig:', e);
      return [];
    }
  }

  function editSettings() {
    const hasAny = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(BUTTONS_KEY);
    const current = hasAny ? { rules: readJson(STORAGE_KEY), buttons: readJson(BUTTONS_KEY) } : EXAMPLE;
    const input = prompt('Einstellungen als JSON {"rules": [...], "buttons": [...]} (Format siehe README):', JSON.stringify(current));
    if (input === null) return;
    try {
      const parsed = JSON.parse(input);
      const rules = Array.isArray(parsed) ? parsed : parsed.rules || [];
      const buttons = Array.isArray(parsed) ? readJson(BUTTONS_KEY) : parsed.buttons || [];
      if (!Array.isArray(rules) || !Array.isArray(buttons)) throw new Error('rules und buttons müssen Listen sein');
      rules.forEach((r) => { new RegExp(r.match); if (r.from !== undefined) new RegExp(r.from); });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rules));
      localStorage.setItem(BUTTONS_KEY, JSON.stringify(buttons));
      alert(`${rules.length} Regel(n) und ${buttons.length} Knopf/Knöpfe gespeichert. Gilt ab dem nächsten Öffnen des Dialogs.`);
    } catch (e) {
      alert('Nicht gespeichert, JSON oder regulärer Ausdruck ungültig: ' + e.message);
    }
  }

  async function runButton(dialog, cfg) {
    const input = dialog.querySelector(SEL_RECIPIENT);
    if (!input) return;
    const original = input.value;
    const result = await setRecipient(dialog, input, cfg, original);
    if (result === null) {
      toast(dialog, `„${cfg.label}“: Zielkontakt nicht gefunden – bitte Empfänger manuell wählen.`, false);
      return;
    }
    let purposeNote = '';
    const purpose = dialog.querySelector('input[name="purpose"]');
    if (purpose && (cfg.purposePrefix || cfg.purposeSuffix)) {
      let text = purpose.value;
      if (cfg.purposePrefix && !text.startsWith(cfg.purposePrefix)) text = `${cfg.purposePrefix} ${text}`;
      if (cfg.purposeSuffix && !text.endsWith(cfg.purposeSuffix)) text = `${text} ${cfg.purposeSuffix}`;
      text = text.trim();
      if (text !== purpose.value) {
        setReactValue(purpose, text);
        purpose.blur();
        purposeNote = `, Verwendungszweck: "${purpose.value}"`;
      }
    }
    const iban = dialog.querySelector(SEL_IBAN);
    if (!iban || !iban.value) {
      toast(dialog, `„${cfg.label}“: Empfänger gesetzt, aber keine IBAN – bitte prüfen.`, false);
      return;
    }
    toast(dialog, `Empfänger auf "${input.value}" gesetzt${purposeNote}. Bitte vor dem Absenden prüfen.`);
  }

  function addControls(dialog) {
    if (dialog.querySelector('[data-tm-rules-link]')) return;
    const recipient = dialog.querySelector(SEL_RECIPIENT);
    const anchor = recipient && recipient.closest('div');
    const host = anchor ? anchor.parentElement : dialog;

    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0;';
    for (const cfg of readJson(BUTTONS_KEY)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = cfg.label || 'Empfänger setzen';
      b.style.cssText = 'padding:4px 10px;border:1px solid #c7c9d1;border-radius:6px;background:#fff;'
        + 'font:12px sans-serif;cursor:pointer;';
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); runButton(dialog, cfg); });
      bar.appendChild(b);
    }
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = '⚙ Einstellungen';
    a.setAttribute('data-tm-rules-link', '');
    a.style.cssText = 'font:12px sans-serif;color:#6b7280;';
    a.addEventListener('click', (e) => { e.preventDefault(); editSettings(); });
    bar.appendChild(a);
    host.appendChild(bar);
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
    if (await waitFor(() => dialog.querySelector(SEL_RECIPIENT), 4000)) addControls(dialog);
    const input = await waitFor(() => {
      const i = dialog.querySelector(SEL_RECIPIENT);
      return i && i.value ? i : null;
    }, 4000);
    if (!input) return;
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
  async function scheduleByDueDate(dialog) {
    const id = voucherIdFromUrl();
    if (!id) return; // Dialog nicht aus einer Belegansicht geöffnet
    let due;
    try { due = await fetchDueDate(id); } catch (e) {
      toast(dialog, `Fälligkeit konnte nicht gelesen werden (${e.message}).`, false);
      return;
    }
    if (!due) return; // Beleg ohne Fälligkeit -> nichts tun

    // Termin-Überweisung ist frühestens morgen möglich; ältere Fälligkeit -> nichts anfassen
    const t = new Date();
    t.setDate(t.getDate() + 1);
    const tomorrow = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    if (due < tomorrow) {
      toast(dialog, `Fälligkeit ${fmt(due)} ist erreicht oder vorbei – Sofort-Überweisung belassen.`, false);
      return;
    }

    const radio = dialog.querySelector('input[type="radio"][value="scheduled"]');
    if (!radio) return;
    radio.click();
    const dateInput = await waitFor(() => dialog.querySelector('input[aria-label^="Ausführungsdatum"]'), 3000);
    if (!dateInput) { toast(dialog, 'Feld "Ausführungsdatum" nicht gefunden.', false); return; }
    (dateInput.closest('[role="button"]') || dateInput).click();
    const grid = await waitFor(() => document.querySelector('table[role="grid"]'), 3000);
    if (!grid) { toast(dialog, 'Kalender ließ sich nicht öffnen.', false); return; }

    // Monat der Fälligkeit ansteuern (nur vorwärts, höchstens 24 Monate)
    const targetMonth = due.slice(0, 7);
    const shownMonth = () => {
      // Tag aus der Monatsmitte, damit angezeigte Nachbarmonatstage nicht stören
      const days = document.querySelectorAll('table[role="grid"] td[data-day]');
      const td = days[Math.floor(days.length / 2)];
      return td ? td.dataset.day.slice(0, 7) : null;
    };
    for (let i = 0; i < 24 && shownMonth() && shownMonth() < targetMonth; i++) {
      const next = document.querySelector('[data-testid="navButton-next"]');
      if (!next || next.disabled) break;
      const before = shownMonth();
      next.click();
      if (!(await waitFor(() => shownMonth() !== before, 2000, 50))) break;
    }
    const td = document.querySelector(`td[data-day="${due}"]`);
    const btn = td && !td.classList.contains('rdp-disabled') && td.querySelector('button:not([disabled])');
    if (!btn) {
      const instant = dialog.querySelector('input[type="radio"][value="instant"]');
      if (instant) instant.click();
      toast(dialog, `Fälligkeit ${fmt(due)} ist im Kalender nicht wählbar – Sofort-Überweisung belassen.`, false);
      return;
    }
    btn.click();
    await sleep(200);
    toast(dialog, `Termin-Überweisung auf Fälligkeit ${fmt(due)} gesetzt.`);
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
