// Kopiert die Werkzeug-Skripte aus dem WordPress-Plugin nach app/web.
// So benutzen Website und Desktop-Programm denselben Code.
'use strict';
const fs = require('fs');
const path = require('path');

const src = path.resolve(__dirname, '..', '..', 'xrechnung-viewer', 'fpr-xrechnung-viewer');
const dst = path.resolve(__dirname, '..', 'app', 'web');

const files = [
	'assets/viewer.css',
	'assets/girocode.js',
	'assets/viewer.js',
	'assets/zugferd.js',
	'assets/ersteller.js',
	'assets/codelisten.js',
	'assets/pruefer.js',
	'assets/beispiel-xrechnung.xml',
	'assets/beispiel-xrechnung-cii.xml',
	'assets/beispiel-fehlerhaft.xml',
	'vendor/jspdf.umd.min.js',
	'vendor/jspdf-LICENSE.txt',
	'vendor/fonts/Arimo-Regular.ttf',
	'vendor/fonts/Arimo-Bold.ttf',
	'vendor/fonts/Arimo-OFL.txt'
];

if (!fs.existsSync(src)) {
	if (fs.existsSync(path.join(dst, 'assets', 'viewer.js'))) {
		console.log('Plugin-Ordner nicht gefunden, vorhandene Kopie in app/web bleibt.');
		process.exit(0);
	}
	console.error('Plugin-Ordner nicht gefunden: ' + src);
	process.exit(1);
}

for (const f of files) {
	const to = path.join(dst, f);
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.copyFileSync(path.join(src, f), to);
}

const php = fs.readFileSync(path.join(src, 'fpr-xrechnung-viewer.php'), 'utf8');
const m = /Version:\s*([0-9.]+)/.exec(php);
fs.writeFileSync(path.join(dst, 'stand.json'), JSON.stringify({ plugin: m ? m[1] : '' }) + '\n');
console.log(files.length + ' Dateien aus Plugin ' + (m ? m[1] : '?') + ' nach app/web kopiert.');
