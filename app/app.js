// Rahmen der Oberfläche: Bereiche umschalten und Dateien von außen an das passende Werkzeug geben.
(function () {
	'use strict';

	var TABS = ['anzeigen', 'erstellen', 'zugferd', 'pruefen'];
	var buttons = Array.prototype.slice.call(document.querySelectorAll('.app-tabs button'));
	var active = '';

	function show(tab) {
		if (TABS.indexOf(tab) === -1) {
			tab = 'anzeigen';
		}
		active = tab;
		TABS.forEach(function (t) {
			document.getElementById('tab-' + t).hidden = t !== tab;
		});
		buttons.forEach(function (b) {
			b.setAttribute('aria-selected', b.getAttribute('data-tab') === tab ? 'true' : 'false');
		});
		document.querySelector('.app-main').scrollTop = 0;
		try {
			localStorage.setItem('bereich', tab);
		} catch (e) { /* ohne Merken */ }
	}

	buttons.forEach(function (b) {
		b.addEventListener('click', function () {
			show(b.getAttribute('data-tab'));
		});
	});


	// Eine Datei neben die Ablagefläche fallen zu lassen, soll nichts auslösen.
	['dragover', 'drop'].forEach(function (type) {
		window.addEventListener(type, function (e) {
			e.preventDefault();
		});
	});

	function toBuffer(data) {
		var u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
		return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
	}

	// Gibt eine Datei an das Werkzeug des gewünschten (oder des sichtbaren) Bereichs.
	function openFile(f) {
		var tab = f.tab || active;
		if (tab === 'erstellen') {
			tab = 'anzeigen';
		}
		var buffer = toBuffer(f.data);
		show(tab);
		var root;
		var p;
		if (tab === 'pruefen') {
			root = document.querySelector('.fpr-xrp');
			p = root.fprXrpShow(buffer, f.name);
		} else if (tab === 'zugferd') {
			root = document.querySelector('.fpr-xrz');
			p = root.fprXrz.convert(buffer, f.name);
		} else {
			root = document.querySelector('.fpr-xrv:not(.fpr-xre):not(.fpr-xrz):not(.fpr-xrp)');
			p = root.fprXrvShow(buffer, f.name);
		}
		// Fehlermeldungen zeigt das Werkzeug selbst an.
		Promise.resolve(p).catch(function () {});
	}

	var saved = '';
	try {
		saved = localStorage.getItem('bereich') || '';
	} catch (e) { /* ohne Merken */ }
	show(saved);

	// Erst starten, wenn die Werkzeuge ihre Oberfläche aufgebaut haben
	// (sie tun das bei DOMContentLoaded, und zwar vor diesem Skript).
	function start() {
		// Im Programm gibt es keinen Browser: Hinweistext der Web-Werkzeuge anpassen.
		Array.prototype.forEach.call(document.querySelectorAll('.fpr-xrv-privacy'), function (p) {
			if (/im Browser/.test(p.textContent)) {
				p.textContent = 'Die Datei bleibt auf diesem Gerät: Das Programm überträgt nichts ins Internet.';
			}
		});
		if (window.fprApp) {
			window.fprApp.onDatei(openFile);
			window.fprApp.onBereich(show);
			window.fprApp.bereit();
		}
	}
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', start);
	} else {
		start();
	}
})();
