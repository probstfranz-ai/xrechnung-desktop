# XRechnung Viewer (Desktop)

Die vier E-Rechnungs-Werkzeuge von fpr-info.de als ein Windows-Programm mit Oberfläche
und Kommandozeile. Die Werkzeuge selbst sind die unveränderten Skripte des WordPress-Plugins
(`../xrechnung-viewer/fpr-xrechnung-viewer`); `scripts/sync.js` kopiert sie nach `app/web`.

## Bauen

```powershell
npm install
node node_modules/electron/install.js
npm run dist
```

Die zweite Zeile ist nötig, weil npm das Installationsskript von Electron nicht von selbst ausführt.
Ergebnis: `dist\XRechnung-Viewer-Setup-<Version>.exe`. Für eine neue Version die Nummer in
`package.json` erhöhen.

## Installieren

| Aufruf | Wirkung |
| --- | --- |
| `XRechnung-Viewer-Setup-1.0.3.exe` | mit Assistent |
| `XRechnung-Viewer-Setup-1.0.3.exe /S /currentuser` | still, nur für den angemeldeten Benutzer, ohne Adminrechte |
| `XRechnung-Viewer-Setup-1.0.3.exe /S /allusers` | still, für alle Benutzer (braucht Adminrechte) |
| `... /S /allusers /D=C:\Programme\XRechnung Viewer` | anderer Zielordner (`/D=` als letztes, ohne Anführungszeichen) |
| `"<Zielordner>\Uninstall XRechnung Viewer.exe" /S /currentuser` | still deinstallieren (bzw. `/allusers`) |

Der Installer trägt das Programm bei `.xml` und `.pdf` unter „Öffnen mit“ ein, ohne das
Standardprogramm zu ändern, und nimmt den Ordner mit `xrechnung.exe` in den PATH auf.

## Kommandozeile

```
xrechnung zugferd rechnung.xml              XRechnung (CII) -> ZUGFeRD-PDF
xrechnung pruefen rechnung.xml --pdf        prüfen, Prüfprotokoll als PDF
xrechnung pruefen C:\Eingang\*.xml --json   mehrere Dateien, Ergebnis als JSON
xrechnung pdf rechnung.xml                  lesbare Ansicht als PDF
xrechnung xml zugferd.pdf                   eingebettete XML herausholen
xrechnung hilfe
```

Rückgabewert: 0 = in Ordnung, 1 = Prüfung hat Fehler gefunden, 2 = Datei nicht verarbeitet
oder falscher Aufruf.

## Aufbau

- `main.js` – Hauptprozess: Fenster, Menü, Kommandozeile (unsichtbares Fenster mit `app/cli.html`)
- `app/` – Oberfläche (`index.html`, `app.js`, `app.css`) und die kopierten Web-Werkzeuge (`web/`)
- `cli/xrechnung.cs` – Konsolen-Starter; reicht Ausgabe und Rückgabewert des Hauptprogramms durch
- `build/installer.nsh` – „Öffnen mit“ und PATH im Installer
- `scripts/gui-test.js` – Testhilfe: Fenster fernsteuern und Bildschirmfoto machen
