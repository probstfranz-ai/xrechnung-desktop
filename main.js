// XRechnung Viewer – Desktop-Programm.
// Ein Programm, zwei Betriebsarten:
//   ohne --cli : Fenster mit den vier Werkzeugen (ansehen, erstellen, ZUGFeRD, prüfen)
//   mit  --cli : Kommandozeile; dieselben Werkzeuge laufen in einem unsichtbaren Fenster
// Die Werkzeuge selbst sind die unveränderten Skripte der Website (app/web, siehe scripts/sync.js).
'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const APP_DIR = path.join(__dirname, 'app');
const START = 'app://xrv/index.html';
const isCli = process.argv.includes('--cli');
const MAX_BYTES = 20 * 1024 * 1024;

protocol.registerSchemesAsPrivileged([
	{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

// Liefert die Dateien aus dem Ordner app/ unter app://xrv/… aus und sperrt alles andere.
function prepareSession(ses) {
	ses.protocol.handle('app', function (request) {
		let rel;
		try {
			rel = decodeURIComponent(new URL(request.url).pathname);
		} catch (e) {
			return new Response('', { status: 400 });
		}
		const file = path.normalize(path.join(APP_DIR, rel));
		if (file !== APP_DIR && !file.startsWith(APP_DIR + path.sep)) {
			return new Response('', { status: 403 });
		}
		return net.fetch(pathToFileURL(file).toString());
	});
	// Das Programm braucht kein Internet: Anfragen ins Netz werden gar nicht erst gesendet.
	ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, function (details, done) {
		done({ cancel: true });
	});
	ses.setPermissionRequestHandler(function (wc, permission, done) {
		done(permission === 'clipboard-sanitized-write');
	});
}

/* -------------------------------------------------------------------- *
 * Kommandozeile
 * -------------------------------------------------------------------- */

const HELP = [
	'XRechnung Viewer ' + app.getVersion() + ' – Kommandozeile',
	'',
	'Aufruf:',
	'  xrechnung zugferd <Datei.xml …>   XRechnung (CII) in eine ZUGFeRD-PDF umwandeln',
	'  xrechnung pruefen <Datei …>       E-Rechnung prüfen (XML oder ZUGFeRD-PDF)',
	'  xrechnung pdf <Datei …>           lesbare Ansicht der Rechnung als PDF speichern',
	'  xrechnung xml <Datei.pdf …>       eingebettete XML aus einer ZUGFeRD-PDF holen',
	'  xrechnung gui [Datei]             Programmfenster öffnen',
	'  xrechnung hilfe | version',
	'',
	'Optionen:',
	'  -o, --ausgabe <Datei>   Name der Ausgabedatei (nur bei einer Eingabedatei)',
	'  -d, --ordner <Ordner>   Ausgabeordner (Standard: Ordner der Eingabedatei)',
	'      --pdf               nur „pruefen“: Prüfprotokoll als PDF speichern',
	'      --json              nur „pruefen“: Ergebnis als JSON ausgeben',
	'  -q, --still             keine Meldungen, nur der Rückgabewert',
	'',
	'Als Eingabe gehen einzelne Dateien, Muster wie *.xml und ganze Ordner.',
	'Ohne -o heißen die Ausgaben <Name>-zugferd.pdf, <Name>-pruefprotokoll.pdf,',
	'<Name>.pdf (bei PDF-Eingabe <Name>-ansicht.pdf) und <Name>.xml.',
	'',
	'Rückgabewert: 0 = in Ordnung, 1 = Prüfung hat Fehler gefunden,',
	'              2 = Datei konnte nicht verarbeitet werden oder falscher Aufruf.',
	'',
	'Beispiele:',
	'  xrechnung zugferd rechnung.xml',
	'  xrechnung pruefen rechnung.xml --pdf -o protokoll.pdf',
	'  xrechnung pruefen C:\\Eingang\\*.xml --json',
	'',
	'Hinweis: Die Prüfung ist eine Vorprüfung der wichtigsten Regeln der EN 16931 und',
	'der XRechnung. Sie ersetzt nicht den offiziellen Validator der KoSIT.'
].join('\n');

function cliArgs() {
	// Der Starter xrechnung.exe übergibt die Argumente in einer Umgebungsvariablen,
	// damit Chromium sie nicht als eigene Schalter deutet.
	if (typeof process.env.XRECHNUNG_ARGS === 'string') {
		return process.env.XRECHNUNG_ARGS === '' ? [] : process.env.XRECHNUNG_ARGS.split('\u001f');
	}
	const i = process.argv.indexOf('--cli');
	return process.argv.slice(i + 1);
}

function parseCli(args) {
	const o = { cmd: '', inputs: [], out: '', dir: '', pdf: false, json: false, quiet: false };
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		const low = a.toLowerCase();
		if (low === '-o' || low === '--ausgabe' || low === '--out' || low === '--output') {
			o.out = args[++i] || '';
			if (!o.out) {
				throw new Error('Nach ' + a + ' fehlt der Dateiname.');
			}
		} else if (low === '-d' || low === '--ordner' || low === '--dir') {
			o.dir = args[++i] || '';
			if (!o.dir) {
				throw new Error('Nach ' + a + ' fehlt der Ordner.');
			}
		} else if (low === '--pdf') {
			o.pdf = true;
		} else if (low === '--json') {
			o.json = true;
		} else if (low === '-q' || low === '--still' || low === '--quiet') {
			o.quiet = true;
		} else if (low === '-h' || low === '--help' || low === '--hilfe' || low === '/?' || low === '-?') {
			o.cmd = 'hilfe';
		} else if (low === '-v' || low === '--version') {
			o.cmd = 'version';
		} else if (/^--?[a-z]/i.test(a) && !fs.existsSync(a)) {
			throw new Error('Unbekannte Option: ' + a);
		} else if (!o.cmd) {
			o.cmd = low;
		} else {
			o.inputs.push(a);
		}
	}
	const alias = { 'prüfen': 'pruefen', check: 'pruefen', validate: 'pruefen', convert: 'zugferd', help: 'hilfe', extract: 'xml', ansicht: 'pdf' };
	o.cmd = alias[o.cmd] || o.cmd;
	return o;
}

// Macht aus Dateien, Mustern (*.xml) und Ordnern eine Liste von Dateien.
function expandInputs(inputs, exts) {
	const list = [];
	inputs.forEach(function (arg) {
		if (/[*?]/.test(path.basename(arg))) {
			const dir = path.dirname(arg);
			const re = new RegExp('^' + path.basename(arg).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
			let names = [];
			try {
				names = fs.readdirSync(dir);
			} catch (e) {
				throw new Error('Ordner nicht gefunden: ' + dir);
			}
			const hits = names.filter(function (n) {
				return re.test(n) && fs.statSync(path.join(dir, n)).isFile();
			}).sort();
			if (!hits.length) {
				throw new Error('Keine Datei passt auf das Muster: ' + arg);
			}
			hits.forEach(function (n) {
				list.push(path.join(dir, n));
			});
		} else if (fs.existsSync(arg) && fs.statSync(arg).isDirectory()) {
			const hits = fs.readdirSync(arg).filter(function (n) {
				return exts.includes(path.extname(n).toLowerCase()) && fs.statSync(path.join(arg, n)).isFile();
			}).sort();
			if (!hits.length) {
				throw new Error('Im Ordner liegt keine passende Datei (' + exts.join(', ') + '): ' + arg);
			}
			hits.forEach(function (n) {
				list.push(path.join(arg, n));
			});
		} else {
			list.push(arg);
		}
	});
	return list;
}

function outName(cmd, file) {
	const ext = path.extname(file);
	const stem = path.basename(file, ext);
	if (cmd === 'zugferd') {
		return stem + '-zugferd.pdf';
	}
	if (cmd === 'pruefen') {
		return stem + '-pruefprotokoll.pdf';
	}
	if (cmd === 'xml') {
		return stem + '.xml';
	}
	return stem + (ext.toLowerCase() === '.pdf' ? '-ansicht.pdf' : '.pdf');
}

async function runCli() {
	const out = [];
	const err = [];
	let opt;
	function finish(code) {
		// Zeilen für die Fehlerausgabe bekommen ein Kennzeichen, das der Starter auswertet.
		const viaStarter = typeof process.env.XRECHNUNG_ARGS === 'string';
		const text = out.join('\n') + (out.length ? '\n' : '');
		const etext = err.map(function (l) {
			return l.split('\n').map(function (x) {
				return (viaStarter ? '\u0001' : '') + x;
			}).join('\n');
		}).join('\n') + (err.length ? '\n' : '');
		let pending = 2;
		function done() {
			if (--pending === 0) {
				app.exit(code);
			}
		}
		process.stdout.write(text, done);
		if (viaStarter) {
			process.stdout.write(etext, done);
		} else {
			process.stderr.write(etext, done);
		}
	}

	try {
		opt = parseCli(cliArgs());
	} catch (e) {
		err.push('Fehler: ' + e.message, 'Hilfe: xrechnung hilfe');
		return finish(2);
	}
	if (!opt.cmd || opt.cmd === 'hilfe') {
		out.push(HELP);
		return finish(0);
	}
	if (opt.cmd === 'version') {
		out.push(app.getVersion());
		return finish(0);
	}
	if (!['zugferd', 'pruefen', 'pdf', 'xml'].includes(opt.cmd)) {
		err.push('Fehler: Unbekannter Befehl „' + opt.cmd + '“.', 'Hilfe: xrechnung hilfe');
		return finish(2);
	}

	let files;
	try {
		if (!opt.inputs.length) {
			throw new Error('Es wurde keine Datei angegeben.');
		}
		files = expandInputs(opt.inputs, opt.cmd === 'zugferd' ? ['.xml'] : (opt.cmd === 'xml' ? ['.pdf'] : ['.xml', '.pdf']));
		if (opt.out && files.length > 1) {
			throw new Error('-o geht nur mit einer einzelnen Eingabedatei. Für mehrere Dateien bitte -d <Ordner> verwenden.');
		}
		if (opt.dir) {
			fs.mkdirSync(opt.dir, { recursive: true });
		}
	} catch (e) {
		err.push('Fehler: ' + e.message);
		return finish(2);
	}

	const ses = session.fromPartition('cli');
	prepareSession(ses);
	const win = new BrowserWindow({
		show: false,
		webPreferences: { session: ses, backgroundThrottling: false, contextIsolation: true, sandbox: true }
	});
	try {
		await win.loadURL('app://xrv/cli.html');
	} catch (e) {
		err.push('Fehler: Das Programm konnte nicht gestartet werden (' + e.message + ').');
		return finish(2);
	}

	const wantPdf = opt.cmd === 'pruefen' && (opt.pdf || !!opt.out);
	const json = [];
	let code = 0;
	for (const file of files) {
		const label = files.length > 1 ? path.basename(file) + ': ' : '';
		try {
			if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
				throw new Error('Datei nicht gefunden: ' + file);
			}
			if (fs.statSync(file).size > MAX_BYTES) {
				throw new Error('Die Datei ist zu groß (mehr als 20 MB).');
			}
			const b64 = fs.readFileSync(file).toString('base64');
			const res = await win.webContents.executeJavaScript(
				'window.fprCli.run(' + JSON.stringify(opt.cmd) + ',' + JSON.stringify(b64) + ',' +
				JSON.stringify(path.basename(file)) + ',' + JSON.stringify({ pdf: wantPdf }) + ')', true);
			if (res.error) {
				throw new Error(res.error);
			}
			let target = '';
			if (res.data) {
				target = opt.out ? path.resolve(opt.out) : path.resolve(opt.dir || path.dirname(file), outName(opt.cmd, file));
				if (path.resolve(file).toLowerCase() === target.toLowerCase()) {
					throw new Error('Die Ausgabe würde die Eingabedatei überschreiben: ' + target);
				}
				fs.mkdirSync(path.dirname(target), { recursive: true });
				fs.writeFileSync(target, Buffer.from(res.data, 'base64'));
			}
			if (opt.cmd === 'pruefen') {
				if (res.check.errors > 0) {
					code = Math.max(code, 1);
				}
				if (opt.json) {
					json.push(Object.assign({ datei: path.resolve(file) }, res.check, target ? { protokoll: target } : {}));
				} else {
					out.push((files.length > 1 ? path.basename(file) : 'Ergebnis') + ': ' + res.check.verdict +
						(res.check.sub ? ' (' + res.check.sub + ')' : ''));
					out.push('  ' + res.check.profile + ' · ' + res.check.syntax + (res.check.number ? ' · Rechnung ' + res.check.number : ''));
					res.check.issues.forEach(function (i) {
						out.push('  ' + (i.levelName + '       ').slice(0, 8) + ' ' + i.id + ': ' + i.text + (i.where ? ' [' + i.where + ']' : ''));
					});
					if (target) {
						out.push('  Prüfprotokoll: ' + target);
					}
				}
			} else {
				out.push(label + (res.info ? res.info + ' → ' : '') + target);
			}
		} catch (e) {
			code = 2;
			if (opt.json && opt.cmd === 'pruefen') {
				json.push({ datei: path.resolve(file), fehler: e.message });
			}
			err.push(label + 'Fehler: ' + e.message);
		}
	}
	if (opt.json && opt.cmd === 'pruefen') {
		out.length = 0;
		out.push(JSON.stringify(files.length === 1 ? json[0] : json, null, 2));
	} else if (opt.quiet) {
		out.length = 0;
		err.length = 0;
	}
	finish(code);
}

/* -------------------------------------------------------------------- *
 * Oberfläche
 * -------------------------------------------------------------------- */

let mainWindow = null;
let pendingFile = null;

// Erstes Argument, das eine vorhandene Datei ist („Öffnen mit“ übergibt den Pfad so).
function fileFromArgs(args, cwd) {
	for (const a of args.slice(1)) {
		if (a && a[0] !== '-' && !/^[a-z]+:\/\//i.test(a)) {
			const p = path.resolve(cwd || process.cwd(), a);
			try {
				if (fs.statSync(p).isFile() && /\.(xml|pdf)$/i.test(p)) {
					return p;
				}
			} catch (e) { /* kein Dateipfad */ }
		}
	}
	return null;
}

function readForRenderer(file) {
	const stat = fs.statSync(file);
	if (stat.size > MAX_BYTES) {
		throw new Error('Die Datei ist zu groß (mehr als 20 MB).');
	}
	return { name: path.basename(file), data: fs.readFileSync(file) };
}

function sendFile(file, tab) {
	if (!mainWindow) {
		return;
	}
	try {
		const f = readForRenderer(file);
		mainWindow.webContents.send('datei', { name: f.name, data: f.data, tab: tab || '' });
	} catch (e) {
		dialog.showErrorBox('XRechnung Viewer', 'Die Datei konnte nicht geöffnet werden:\n' + file + '\n\n' + e.message);
	}
}

async function openDialog() {
	const r = await dialog.showOpenDialog(mainWindow, {
		title: 'E-Rechnung öffnen',
		properties: ['openFile'],
		filters: [
			{ name: 'E-Rechnungen (XML, PDF)', extensions: ['xml', 'pdf'] },
			{ name: 'Alle Dateien', extensions: ['*'] }
		]
	});
	if (!r.canceled && r.filePaths[0]) {
		sendFile(r.filePaths[0], '');
	}
}

function showTab(tab) {
	if (mainWindow) {
		mainWindow.webContents.send('bereich', tab);
	}
}

function cliInfo() {
	dialog.showMessageBox(mainWindow, {
		type: 'info',
		title: 'Kommandozeile',
		message: 'XRechnung Viewer auf der Kommandozeile',
		detail: 'Der Befehl heißt „xrechnung“ und steht nach der Installation in jeder neu geöffneten Eingabeaufforderung oder PowerShell bereit.\n\n' +
			'xrechnung zugferd rechnung.xml\n' +
			'xrechnung pruefen rechnung.xml --pdf\n' +
			'xrechnung pdf rechnung.xml\n' +
			'xrechnung xml rechnung.pdf\n\n' +
			'Alle Optionen zeigt: xrechnung hilfe',
		buttons: ['OK']
	});
}

function about() {
	let stand = '';
	try {
		stand = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'web', 'stand.json'), 'utf8')).plugin;
	} catch (e) { /* ohne Angabe */ }
	dialog.showMessageBox(mainWindow, {
		type: 'info',
		title: 'Über XRechnung Viewer',
		message: 'XRechnung Viewer ' + app.getVersion(),
		detail: 'E-Rechnungen ansehen, erstellen, prüfen und in ZUGFeRD umwandeln.\n' +
			'Alle Dateien bleiben auf diesem Gerät, das Programm überträgt nichts ins Internet.\n\n' +
			(stand ? 'Stand der Werkzeuge: Web-Version ' + stand + '\n' : '') +
			'Die Prüfung ist eine Vorprüfung und ersetzt nicht den Validator der KoSIT.\n\n' +
			'Franz Probst · fpr-info.de\n' +
			'Enthält jsPDF (MIT) und die Schrift Arimo (SIL Open Font License).',
		buttons: ['OK']
	});
}

function buildMenu() {
	const tabs = [['anzeigen', 'Ansehen'], ['pruefen', 'Prüfen'], ['erstellen', 'Erstellen'], ['zugferd', 'In ZUGFeRD umwandeln']];
	Menu.setApplicationMenu(Menu.buildFromTemplate([
		{
			label: '&Datei',
			submenu: [
				{ label: 'Öffnen …', accelerator: 'CmdOrCtrl+O', click: openDialog },
				{ type: 'separator' },
				{ label: 'Beenden', role: 'quit' }
			]
		},
		{
			label: '&Bearbeiten',
			submenu: [
				{ label: 'Rückgängig', role: 'undo' },
				{ label: 'Wiederholen', role: 'redo' },
				{ type: 'separator' },
				{ label: 'Ausschneiden', role: 'cut' },
				{ label: 'Kopieren', role: 'copy' },
				{ label: 'Einfügen', role: 'paste' },
				{ label: 'Alles auswählen', role: 'selectAll' }
			]
		},
		{
			label: '&Ansicht',
			submenu: tabs.map(function (t, i) {
				return { label: t[1], accelerator: 'CmdOrCtrl+' + (i + 1), click: function () { showTab(t[0]); } };
			}).reduce(function (list, item, i) {
				// Trennlinie wie in der Reiterleiste: nach „Prüfen“
				return list.concat(i === 2 ? [{ type: 'separator' }, item] : [item]);
			}, []).concat([
				{ type: 'separator' },
				{ label: 'Vergrößern', role: 'zoomIn', accelerator: 'CmdOrCtrl+Plus' },
				{ label: 'Verkleinern', role: 'zoomOut' },
				{ label: 'Originalgröße', role: 'resetZoom' },
				{ type: 'separator' },
				{ label: 'Vollbild', role: 'togglefullscreen' }
			])
		},
		{
			label: '&Hilfe',
			submenu: [
				{ label: 'Kommandozeile …', click: cliInfo },
				{ label: 'Website fpr-info.de', click: function () { shell.openExternal('https://fpr-info.de/e-rechnung-werkzeuge/'); } },
				{ type: 'separator' },
				{ label: 'Über XRechnung Viewer', click: about }
			]
		}
	]));
}

function createWindow() {
	prepareSession(session.defaultSession);
	mainWindow = new BrowserWindow({
		width: 1180,
		height: 900,
		minWidth: 640,
		minHeight: 480,
		show: false,
		backgroundColor: '#f3f6fb',
		title: 'XRechnung Viewer',
		icon: path.join(APP_DIR, 'icon.png'),
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			contextIsolation: true,
			sandbox: true,
			spellcheck: false
		}
	});
	mainWindow.once('ready-to-show', function () {
		mainWindow.show();
	});
	mainWindow.on('closed', function () {
		mainWindow = null;
	});
	// Die Seite bleibt, wo sie ist: keine Navigation zu abgelegten Dateien oder Links.
	mainWindow.webContents.on('will-navigate', function (e, target) {
		if (target !== START) {
			e.preventDefault();
		}
	});
	// „PDF öffnen“ / „Protokoll öffnen“: eigenes Fenster mit der PDF-Anzeige.
	mainWindow.webContents.setWindowOpenHandler(function (details) {
		if (/^blob:app:\/\/xrv\//.test(details.url)) {
			return {
				action: 'allow',
				overrideBrowserWindowOptions: {
					width: 900, height: 1000, title: 'PDF – XRechnung Viewer', autoHideMenuBar: true,
					icon: path.join(APP_DIR, 'icon.png'),
					webPreferences: { contextIsolation: true, sandbox: true }
				}
			};
		}
		if (/^https:\/\/fpr-info\.de\//.test(details.url)) {
			shell.openExternal(details.url);
		}
		return { action: 'deny' };
	});
	mainWindow.loadURL(START);
}

if (isCli) {
	app.disableHardwareAcceleration();
	app.whenReady().then(runCli).catch(function (e) {
		process.stderr.write('Fehler: ' + (e && e.message) + '\n', function () {
			app.exit(2);
		});
	});
	app.on('window-all-closed', function () { /* das Ende bestimmt runCli */ });
} else if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	pendingFile = fileFromArgs(process.argv, process.cwd());
	app.on('second-instance', function (e, argv, cwd) {
		if (mainWindow) {
			if (mainWindow.isMinimized()) {
				mainWindow.restore();
			}
			mainWindow.focus();
			const f = fileFromArgs(argv, cwd);
			if (f) {
				sendFile(f, 'anzeigen');
			}
		}
	});
	ipcMain.on('bereit', function () {
		if (pendingFile) {
			sendFile(pendingFile, 'anzeigen');
			pendingFile = null;
		}
	});
	ipcMain.on('oeffnen', openDialog);
	app.whenReady().then(function () {
		buildMenu();
		createWindow();
	});
	app.on('window-all-closed', function () {
		app.quit();
	});
}
