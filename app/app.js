// Rahmen der Oberfläche: Bereiche umschalten und Dateien von außen an das passende Werkzeug geben.
(function () {
	'use strict';

	var TABS = ['anzeigen', 'erstellen', 'zugferd', 'pruefen'];
	var buttons = Array.prototype.slice.call(document.querySelectorAll('.app-tabs button'));
	var active = '';
	var MAX_BYTES = 20 * 1024 * 1024;

	// Die zuletzt geöffnete Datei gilt für „Ansehen“ und „Prüfen“ gemeinsam: Wer eine Rechnung
	// ansieht und dann auf „Prüfen“ wechselt (oder umgekehrt), muss sie nicht noch einmal öffnen.
	var current = null; // { id, name, buffer }
	var shown = {};     // Bereich -> id der Datei, die dort gerade angezeigt wird
	var counter = 0;

	function toolRoot(tab) {
		if (tab === 'pruefen') {
			return document.querySelector('.fpr-xrp');
		}
		if (tab === 'zugferd') {
			return document.querySelector('.fpr-xrz');
		}
		return document.querySelector('.fpr-xrv:not(.fpr-xre):not(.fpr-xrz):not(.fpr-xrp)');
	}

	function remember(tab, name, buffer) {
		current = { id: ++counter, name: name, buffer: buffer };
		shown[tab] = current.id;
	}

	// Übergibt die aktuelle Datei an das Werkzeug eines Bereichs.
	function loadCurrent(tab) {
		var root = toolRoot(tab);
		var buffer = current.buffer.slice(0);
		var p;
		shown[tab] = current.id;
		if (tab === 'pruefen') {
			p = root.fprXrpShow(buffer, current.name);
		} else if (tab === 'zugferd') {
			p = root.fprXrz.convert(buffer, current.name);
		} else {
			p = root.fprXrvShow(buffer, current.name);
		}
		// Fehlermeldungen zeigt das Werkzeug selbst an.
		Promise.resolve(p).catch(function () {});
	}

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
		if ((tab === 'anzeigen' || tab === 'pruefen') && current && shown[tab] !== current.id) {
			loadCurrent(tab);
		}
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

	// Datei von außen („Öffnen mit“, Menü, zweiter Programmstart): an das Werkzeug des
	// gewünschten (oder des sichtbaren) Bereichs geben.
	function openFile(f) {
		var tab = f.tab || active;
		if (tab === 'erstellen') {
			tab = 'anzeigen';
		}
		remember(tab, f.name, toBuffer(f.data));
		shown[tab] = 0; // show() lädt sie gleich; beim ZUGFeRD-Bereich unten von Hand
		show(tab);
		if (tab === 'zugferd') {
			loadCurrent(tab);
		}
	}

	// Merkt sich Dateien, die direkt in einem Werkzeug geöffnet werden: über „Datei auswählen“,
	// per Ablegen oder über den Link zur Beispielrechnung.
	function watch(tab) {
		var root = toolRoot(tab);
		function take(file) {
			if (!file || file.size > MAX_BYTES) {
				return;
			}
			file.arrayBuffer().then(function (buffer) {
				remember(tab, file.name, buffer);
			}).catch(function () {});
		}
		root.addEventListener('change', function (e) {
			if (e.target && e.target.type === 'file') {
				take(e.target.files && e.target.files[0]);
			}
		}, true);
		root.addEventListener('drop', function (e) {
			take(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
		}, true);
		root.addEventListener('click', function (e) {
			var link = e.target && e.target.closest && e.target.closest('button.fpr-xrv-link');
			if (!link) {
				return;
			}
			var url = root.getAttribute('data-sample');
			var links = root.querySelectorAll('.fpr-xrp-samples .fpr-xrv-link');
			if (links.length > 1 && links[1] === link) {
				url = root.getAttribute('data-sample-bad');
			}
			if (!url) {
				return;
			}
			fetch(url).then(function (r) {
				return r.arrayBuffer();
			}).then(function (buffer) {
				remember(tab, url.split('/').pop(), buffer);
			}).catch(function () {});
		}, true);
	}

	var saved = '';
	try {
		saved = localStorage.getItem('bereich') || '';
	} catch (e) { /* ohne Merken */ }
	show(saved);

	// Erst starten, wenn die Werkzeuge ihre Oberfläche aufgebaut haben
	// (sie tun das bei DOMContentLoaded, und zwar vor diesem Skript).
	function start() {
		['anzeigen', 'zugferd', 'pruefen'].forEach(watch);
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
