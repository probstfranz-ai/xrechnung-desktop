# XRechnung Viewer für Windows

E-Rechnungen ansehen, prüfen, erstellen und in ZUGFeRD umwandeln – als ein Windows-Programm
mit Oberfläche und Kommandozeile. Das Programm arbeitet ohne Internet: Rechnungen werden nur
auf dem eigenen Rechner verarbeitet.

![XRechnung Viewer: eine XRechnung als lesbare Rechnung](vorschau/ansehen.png)

- **Ansehen:** XRechnung (XML, UBL oder CII) und ZUGFeRD-PDF als lesbare Rechnung anzeigen und als PDF speichern
- **Prüfen:** Pflichtangaben, Rechenregeln und Codelisten der EN 16931 und der XRechnung 3.0 prüfen, Prüfprotokoll als PDF
- **Erstellen:** eine XRechnung aus einem Formular schreiben
- **In ZUGFeRD umwandeln:** aus einer XRechnung (CII) eine PDF mit eingebetteter XML machen

| Prüfen | Erstellen | In ZUGFeRD umwandeln |
| --- | --- | --- |
| ![Prüfergebnis](vorschau/pruefen.png) | ![Formular](vorschau/erstellen.png) | ![ZUGFeRD](vorschau/zugferd.png) |

## Herunterladen

- Installer: [aktuelle Version unter Releases](https://github.com/probstfranz-ai/xrechnung-desktop/releases/latest)
- Beschreibung und Download auf der Website: [fpr-info.de/xrechnung-viewer-windows](https://fpr-info.de/xrechnung-viewer-windows/)

Dieselben Werkzeuge laufen ohne Installation im Browser:
[XRechnung Viewer](https://fpr-info.de/xrechnung-viewer/),
[E-Rechnung prüfen](https://fpr-info.de/e-rechnung-pruefen/),
[E-Rechnung erstellen](https://fpr-info.de/e-rechnung-erstellen/) und
[ZUGFeRD erstellen](https://fpr-info.de/zugferd-erstellen/).

Der Prüfer ist eine Vorprüfung und ersetzt nicht den
[offiziellen Validator der KoSIT](https://xeinkauf.de/xrechnung/). Die Nutzung erfolgt ohne Gewähr.

## Herkunft der Werkzeuge

Die Werkzeuge selbst sind die unveränderten Skripte des WordPress-Plugins von
[fpr-info.de](https://fpr-info.de/) (`../xrechnung-viewer/fpr-xrechnung-viewer`); `scripts/sync.js`
kopiert sie nach `app/web`. Das Plugin liegt nicht in diesem Repository, die kopierten Skripte
unter `app/web` schon.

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
