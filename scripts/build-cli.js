// Übersetzt den Konsolen-Starter cli/xrechnung.cs nach cli/bin/xrechnung.exe.
// Benutzt den C#-Compiler von .NET Framework 4, der zu Windows gehört.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const win = process.env.WINDIR || 'C:\\Windows';
const csc = ['Framework64', 'Framework'].map(function (f) {
	return path.join(win, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe');
}).find(fs.existsSync);

if (!csc) {
	console.error('csc.exe (.NET Framework 4) wurde nicht gefunden.');
	process.exit(1);
}
const out = path.join(root, 'cli', 'bin', 'xrechnung.exe');
fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync(csc, ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu', '/codepage:65001',
	'/out:' + out, path.join(root, 'cli', 'xrechnung.cs')], { stdio: 'inherit' });
console.log('Starter übersetzt: ' + out);
