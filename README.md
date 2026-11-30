# Installateur-Userscripts

Kleine Userscripts (Tampermonkey/Violentmonkey) für Webportale, die Elektro- und PV-Installateure im Alltag
nutzen. Jedes Script ist einzeln installierbar, versioniert und aktualisiert sich automatisch.

| Script | Seite | Was es macht | Installieren |
|---|---|---|---|
| e-netz Installateurportal – Bitwarden-Fix | e-netz-suedhessen.de/installateurportal | Löst das veraltete Frameset auf und setzt `autocomplete`-Attribute, damit Bitwarden Icon und Auswahlliste anzeigt | [installieren](https://raw.githubusercontent.com/mod42/installateur-userscripts/main/enetz-installateurportal-bitwarden.user.js) |
| UNI ELEKTRO – Bitwarden-Fix | unielektro.de | Entfernt das doppelte (versteckte) Login-Formular auf `/login` und ersetzt `autocomplete="off"` durch korrekte Werte | [installieren](https://raw.githubusercontent.com/mod42/installateur-userscripts/main/unielektro-bitwarden.user.js) |
| Wagner Solar – Bitwarden-Fix | shop.wagner-solar.com | Setzt `autocomplete`-Attribute am per React nachgeladenen Login-Formular (Passwortfeld hat `autocomplete="off"`) | [installieren](https://raw.githubusercontent.com/mod42/installateur-userscripts/main/wagner-solar-bitwarden.user.js) |
| Reonic – Suchfeld leeren (×) | portal.reonic.de | Fügt Suchfeldern ein × zum Löschen des Suchbegriffs hinzu; Esc leert das Feld ebenfalls | [installieren](https://raw.githubusercontent.com/mod42/installateur-userscripts/main/reonic-search-clear.user.js) |
| Solar.web – Firmware-Status | solarweb.com | Zeigt in der Anlagenübersicht je Anlage verfügbare/laufende/fehlgeschlagene Firmware-Updates und Offline-Geräte; Update-Start per Klick (mit Rückfrage) | [installieren](https://raw.githubusercontent.com/mod42/installateur-userscripts/main/solarweb-firmware-status.user.js) |

## Installation

1. [Tampermonkey](https://www.tampermonkey.net/) in Chrome installieren.
2. In neueren Chrome-Versionen unter `chrome://extensions` bei Tampermonkey **„Nutzerscripts zulassen“**
   aktivieren (bzw. den Entwicklermodus).
3. Beim gewünschten Script auf **installieren** klicken – Tampermonkey zeigt dann den Installationsdialog.

Updates holt Tampermonkey selbst (standardmäßig täglich, sofort über „Nach Userscript-Updates suchen“).

## Details

### e-netz Installateurportal

Die Startseite ist ein `<frameset>` ohne `<body>`; das Login liegt im Frame
`/installateurportal/secure/portalaufgabe.jsf`. Bitwarden kann in der Frameset-Hülle kein Inline-Menü
einblenden. Das Script lädt den Frame-Inhalt direkt als Hauptseite.

### UNI ELEKTRO

Auf `/login` existieren zwei Login-Formulare mit identischer Passwort-Feld-ID (sichtbares Seitenformular und
verstecktes Header-Popup). Bitwarden kann dadurch das unsichtbare Formular füllen. Hinweis: Das Popup-Login
wird per JavaScript abgeschickt, daher bietet Bitwarden dort ggf. kein Speichern neuer Passwörter an.

### Wagner Solar

Das Login-Formular (Sana Commerce, React) wird erst nach dem Laden gerendert, bekommt bei jedem Aufruf
zufällige Feld-IDs und markiert das Passwortfeld mit `autocomplete="off"`. Das Script setzt die korrekten
Werte, auch wenn das Formular später (z. B. im Checkout) erneut erscheint.

### Reonic

Das Leeren wird der Seite wie eine normale Eingabe gemeldet (React-kompatibel), die Liste wird also wirklich
zurückgesetzt.

### Solar.web – Firmware-Status

Solar.web zeigt Firmware-Updates nur pro Anlage unter *Einstellungen → Komponenten*. Das Script fragt für alle
Anlagen der Übersicht dieselben Update-Infos ab, die die Komponentenseite nutzt (nacheinander, mit Pause), und
blendet das Ergebnis in der letzten Spalte ein. Ergebnisse werden 15 Minuten im `sessionStorage` gehalten, da sich
die Übersicht selbst neu lädt. „Update starten“ erscheint nur bei Komponenten, die online sind, für die Fronius das
Update freigibt und bei denen nicht bereits ein Update läuft.

Hinweis: Es werden keine offiziellen API-Endpunkte genutzt, sondern die des Solar.web-Frontends. Ändert Fronius
das Frontend, kann das Script ausfallen. Es arbeitet ausschließlich mit der eigenen angemeldeten Sitzung.

## Lizenz

MIT
