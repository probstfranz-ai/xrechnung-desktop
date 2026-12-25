// Testhilfe: steuert ein laufendes Programmfenster über die Chromium-Fernsteuerung.
// Start des Programms:  "XRechnung Viewer.exe" [Datei] --remote-debugging-port=9333
// Aufruf:               node scripts/gui-test.js <bild.png> ["JavaScript-Ausdruck"]
'use strict';
const fs = require('fs');

async function main() {
	const png = process.argv[2];
	const expr = process.argv[3] || '';
	let list;
	for (let i = 0; i < 40; i++) {
		try {
			list = await (await fetch('http://127.0.0.1:9333/json')).json();
			if (list.some(function (t) { return t.type === 'page' && /^app:/.test(t.url); })) {
				break;
			}
		} catch (e) { /* noch nicht bereit */ }
		await new Promise(function (r) { setTimeout(r, 250); });
	}
	console.log(list.map(function (t) { return t.type + ' ' + t.url; }).join('\n'));
	const want = process.argv[4] || '^app:';
	const page = list.find(function (t) { return t.type === 'page' && new RegExp(want).test(t.url); });
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise(function (r) { ws.onopen = r; });
	let id = 0;
	const waiting = {};
	ws.onmessage = function (m) {
		const d = JSON.parse(m.data);
		if (d.id && waiting[d.id]) {
			waiting[d.id](d);
		}
	};
	function send(method, params) {
		return new Promise(function (resolve) {
			waiting[++id] = resolve;
			ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
		});
	}
	if (expr) {
		const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
		console.log(JSON.stringify(r.result.result.value !== undefined ? r.result.result.value : r.result, null, 1));
		await new Promise(function (r2) { setTimeout(r2, 800); });
	}
	if (png && png !== '-') {
		const shot = await send('Page.captureScreenshot', { format: 'png' });
		fs.writeFileSync(png, Buffer.from(shot.result.data, 'base64'));
	}
	ws.close();
}
main().catch(function (e) {
	console.error(e);
	process.exit(1);
});
