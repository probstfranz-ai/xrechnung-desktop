/*!
 * FPR GiroCode-Generator
 * Erzeugt aus Empfänger, IBAN, Betrag und Verwendungszweck einen GiroCode
 * (EPC-QR-Code nach EPC069-12) für die SEPA-Überweisung per Banking-App.
 * Der QR-Code wird im Browser berechnet; es wird nichts hochgeladen oder gespeichert.
 */
(function () {
	'use strict';

	/* ------------------------------------------------------------------ *
	 * QR-Code: Byte-Modus, Fehlerkorrektur M, Versionen 1 bis 13
	 * (mehr lässt der GiroCode nicht zu). Andere Werkzeuge (WLAN, vCard)
	 * dürfen über den zweiten Parameter von makeQr bis Version 20 gehen.
	 * ------------------------------------------------------------------ */

	var MAX_VERSION = 13;
	var TOP_VERSION = 20;
	// Je Version (Index): Korrekturwörter je Block und Anzahl der Blöcke bei Stufe M.
	var EC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
	var NUM_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];

	function rawCodewords(version) {
		var bits = (16 * version + 128) * version + 64;
		if (version >= 2) {
			var n = Math.floor(version / 7) + 2;
			bits -= (25 * n - 10) * n - 55;
			if (version >= 7) {
				bits -= 36;
			}
		}
		return Math.floor(bits / 8);
	}

	function dataCodewords(version) {
		return rawCodewords(version) - EC_PER_BLOCK[version] * NUM_BLOCKS[version];
	}

	function alignmentPositions(version) {
		if (version === 1) {
			return [];
		}
		var size = version * 4 + 17;
		var count = Math.floor(version / 7) + 2;
		var step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
		var result = [6];
		for (var pos = size - 7; result.length < count; pos -= step) {
			result.splice(1, 0, pos);
		}
		return result;
	}

	// Rechnen im Körper GF(2^8) mit dem Polynom 0x11D (Reed-Solomon).
	function gfMul(x, y) {
		var z = 0;
		for (var i = 7; i >= 0; i--) {
			z = (z << 1) ^ ((z >>> 7) * 0x11D);
			z ^= ((y >>> i) & 1) * x;
		}
		return z;
	}

	function rsDivisor(degree) {
		var result = [];
		var i, j;
		for (i = 0; i < degree - 1; i++) {
			result.push(0);
		}
		result.push(1);
		var root = 1;
		for (i = 0; i < degree; i++) {
			for (j = 0; j < result.length; j++) {
				result[j] = gfMul(result[j], root);
				if (j + 1 < result.length) {
					result[j] ^= result[j + 1];
				}
			}
			root = gfMul(root, 2);
		}
		return result;
	}

	function rsRemainder(data, divisor) {
		var result = divisor.map(function () { return 0; });
		data.forEach(function (b) {
			var factor = b ^ result.shift();
			result.push(0);
			divisor.forEach(function (coef, i) {
				result[i] ^= gfMul(coef, factor);
			});
		});
		return result;
	}

	// Teilt die Datenwörter in Blöcke, hängt die Korrekturwörter an und verschränkt alles.
	function addErrorCorrection(data, version) {
		var numBlocks = NUM_BLOCKS[version];
		var ecLen = EC_PER_BLOCK[version];
		var raw = rawCodewords(version);
		var numShort = numBlocks - raw % numBlocks;
		var shortLen = Math.floor(raw / numBlocks);
		var divisor = rsDivisor(ecLen);
		var blocks = [];
		var i, k;
		for (i = 0, k = 0; i < numBlocks; i++) {
			var len = shortLen - ecLen + (i < numShort ? 0 : 1);
			var dat = data.slice(k, k + len);
			k += len;
			var ecc = rsRemainder(dat, divisor);
			if (i < numShort) {
				dat.push(0); // Platzhalter, wird beim Verschränken übersprungen
			}
			blocks.push(dat.concat(ecc));
		}
		var result = [];
		for (i = 0; i < blocks[0].length; i++) {
			for (var j = 0; j < blocks.length; j++) {
				if (i !== shortLen - ecLen || j >= numShort) {
					result.push(blocks[j][i]);
				}
			}
		}
		return result;
	}

	var MASKS = [
		function (x, y) { return (x + y) % 2 === 0; },
		function (x, y) { return y % 2 === 0; },
		function (x, y) { return x % 3 === 0; },
		function (x, y) { return (x + y) % 3 === 0; },
		function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; },
		function (x, y) { return x * y % 2 + x * y % 3 === 0; },
		function (x, y) { return (x * y % 2 + x * y % 3) % 2 === 0; },
		function (x, y) { return ((x + y) % 2 + x * y % 3) % 2 === 0; }
	];

	var FINDER_A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
	var FINDER_B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];

	function matches(line, at, pattern) {
		for (var i = 0; i < pattern.length; i++) {
			if ((line[at + i] ? 1 : 0) !== pattern[i]) {
				return false;
			}
		}
		return true;
	}

	// Strafpunkte nach ISO 18004, damit die am besten lesbare Maske gewählt wird.
	function penalty(mod, size) {
		var result = 0;
		var x, y, a, b;
		for (var dir = 0; dir < 2; dir++) {
			for (a = 0; a < size; a++) {
				var line = [];
				for (b = 0; b < size; b++) {
					line.push(dir ? mod[b][a] : mod[a][b]);
				}
				var run = 1;
				for (b = 1; b <= size; b++) {
					if (b < size && line[b] === line[b - 1]) {
						run++;
					} else {
						if (run >= 5) {
							result += run - 2;
						}
						run = 1;
					}
				}
				for (b = 0; b + 11 <= size; b++) {
					if (matches(line, b, FINDER_A) || matches(line, b, FINDER_B)) {
						result += 40;
					}
				}
			}
		}
		var dark = 0;
		for (y = 0; y < size; y++) {
			for (x = 0; x < size; x++) {
				if (mod[y][x]) {
					dark++;
				}
				if (x + 1 < size && y + 1 < size && mod[y][x] === mod[y][x + 1] &&
					mod[y][x] === mod[y + 1][x] && mod[y][x] === mod[y + 1][x + 1]) {
					result += 3;
				}
			}
		}
		var total = size * size;
		result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
		return result;
	}

	/**
	 * bytes: Array oder Uint8Array mit dem Inhalt.
	 * maxVersion: höchste erlaubte Version, ohne Angabe 13 (GiroCode), höchstens 20.
	 * Liefert { version, size, mask, modules[y][x] } oder null, wenn der Inhalt zu lang ist.
	 */
	function makeQr(bytes, maxVersion) {
		var version, capacity;
		var limit = Math.min(maxVersion || MAX_VERSION, TOP_VERSION);
		for (version = 1; ; version++) {
			if (version > limit) {
				return null;
			}
			capacity = dataCodewords(version) * 8;
			if (4 + (version < 10 ? 8 : 16) + bytes.length * 8 <= capacity) {
				break;
			}
		}

		var bits = [];
		function push(value, length) {
			for (var n = length - 1; n >= 0; n--) {
				bits.push((value >>> n) & 1);
			}
		}
		var i, x, y;
		push(4, 4); // Byte-Modus
		push(bytes.length, version < 10 ? 8 : 16);
		for (i = 0; i < bytes.length; i++) {
			push(bytes[i], 8);
		}
		push(0, Math.min(4, capacity - bits.length));
		push(0, (8 - bits.length % 8) % 8);
		for (var pad = 0xEC; bits.length < capacity; pad ^= 0xEC ^ 0x11) {
			push(pad, 8);
		}
		var data = [];
		for (i = 0; i < bits.length; i += 8) {
			var byte = 0;
			for (var n = 0; n < 8; n++) {
				byte = (byte << 1) | bits[i + n];
			}
			data.push(byte);
		}
		var codewords = addErrorCorrection(data, version);

		var size = version * 4 + 17;
		var mod = [];
		var fn = [];
		for (y = 0; y < size; y++) {
			mod.push([]);
			fn.push([]);
			for (x = 0; x < size; x++) {
				mod[y].push(false);
				fn[y].push(false);
			}
		}
		function setFn(px, py, dark) {
			mod[py][px] = dark;
			fn[py][px] = true;
		}

		function drawFormat(mask) {
			var value = mask; // Stufe M hat die Kennung 00
			var rem = value;
			var k;
			for (k = 0; k < 10; k++) {
				rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
			}
			var fbits = ((value << 10) | rem) ^ 0x5412;
			function bit(k2) {
				return ((fbits >>> k2) & 1) !== 0;
			}
			for (k = 0; k <= 5; k++) {
				setFn(8, k, bit(k));
			}
			setFn(8, 7, bit(6));
			setFn(8, 8, bit(7));
			setFn(7, 8, bit(8));
			for (k = 9; k < 15; k++) {
				setFn(14 - k, 8, bit(k));
			}
			for (k = 0; k < 8; k++) {
				setFn(size - 1 - k, 8, bit(k));
			}
			for (k = 8; k < 15; k++) {
				setFn(8, size - 15 + k, bit(k));
			}
			setFn(8, size - 8, true);
		}

		// Taktlinien
		for (i = 0; i < size; i++) {
			setFn(6, i, i % 2 === 0);
			setFn(i, 6, i % 2 === 0);
		}
		// Suchmuster in drei Ecken
		[[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
			for (var dy = -4; dy <= 4; dy++) {
				for (var dx = -4; dx <= 4; dx++) {
					var dist = Math.max(Math.abs(dx), Math.abs(dy));
					var xx = c[0] + dx;
					var yy = c[1] + dy;
					if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
						setFn(xx, yy, dist !== 2 && dist !== 4);
					}
				}
			}
		});
		// Ausrichtungsmuster
		var align = alignmentPositions(version);
		align.forEach(function (ay, ai) {
			align.forEach(function (ax, aj) {
				var last = align.length - 1;
				if ((ai === 0 && aj === 0) || (ai === 0 && aj === last) || (ai === last && aj === 0)) {
					return;
				}
				for (var dy = -2; dy <= 2; dy++) {
					for (var dx = -2; dx <= 2; dx++) {
						setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
					}
				}
			});
		});
		drawFormat(0);
		if (version >= 7) {
			var vrem = version;
			for (i = 0; i < 12; i++) {
				vrem = (vrem << 1) ^ ((vrem >>> 11) * 0x1F25);
			}
			var vbits = (version << 12) | vrem;
			for (i = 0; i < 18; i++) {
				var dark = ((vbits >>> i) & 1) !== 0;
				var va = size - 11 + i % 3;
				var vb = Math.floor(i / 3);
				setFn(va, vb, dark);
				setFn(vb, va, dark);
			}
		}

		// Datenwörter im Zickzack von rechts unten nach links eintragen
		var pos = 0;
		for (var right = size - 1; right >= 1; right -= 2) {
			if (right === 6) {
				right = 5;
			}
			for (var vert = 0; vert < size; vert++) {
				for (var j = 0; j < 2; j++) {
					x = right - j;
					y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
					if (!fn[y][x] && pos < codewords.length * 8) {
						mod[y][x] = ((codewords[pos >>> 3] >>> (7 - (pos & 7))) & 1) !== 0;
						pos++;
					}
				}
			}
		}

		function applyMask(mask) {
			for (var my = 0; my < size; my++) {
				for (var mx = 0; mx < size; mx++) {
					if (!fn[my][mx] && MASKS[mask](mx, my)) {
						mod[my][mx] = !mod[my][mx];
					}
				}
			}
		}

		var best = 0;
		var bestScore = Infinity;
		for (i = 0; i < 8; i++) {
			applyMask(i);
			drawFormat(i);
			var score = penalty(mod, size);
			if (score < bestScore) {
				best = i;
				bestScore = score;
			}
			applyMask(i); // zurücknehmen
		}
		applyMask(best);
		drawFormat(best);

		return { version: version, size: size, mask: best, modules: mod };
	}

	var QUIET = 4; // freier Rand in Modulen

	function svgPath(qr) {
		var d = '';
		for (var y = 0; y < qr.size; y++) {
			for (var x = 0; x < qr.size; x++) {
				if (qr.modules[y][x]) {
					var start = x;
					while (x + 1 < qr.size && qr.modules[y][x + 1]) {
						x++;
					}
					var len = x - start + 1;
					d += 'M' + (start + QUIET) + ' ' + (y + QUIET) + 'h' + len + 'v1h-' + len + 'z';
				}
			}
		}
		return d;
	}

	function svgString(qr, pixelsPerModule) {
		var n = qr.size + QUIET * 2;
		var px = n * (pixelsPerModule || 10);
		return '<svg xmlns="http://www.w3.org/2000/svg" width="' + px + '" height="' + px + '" viewBox="0 0 ' + n + ' ' + n +
			'" shape-rendering="crispEdges"><rect width="' + n + '" height="' + n + '" fill="#fff"/><path fill="#000" d="' +
			svgPath(qr) + '"/></svg>';
	}

	function toCanvas(qr, target) {
		var n = qr.size + QUIET * 2;
		var scale = Math.max(4, Math.round((target || 1024) / n));
		var canvas = document.createElement('canvas');
		canvas.width = canvas.height = n * scale;
		var ctx = canvas.getContext('2d');
		ctx.fillStyle = '#fff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.fillStyle = '#000';
		for (var y = 0; y < qr.size; y++) {
			for (var x = 0; x < qr.size; x++) {
				if (qr.modules[y][x]) {
					ctx.fillRect((x + QUIET) * scale, (y + QUIET) * scale, scale, scale);
				}
			}
		}
		return canvas;
	}

	/* ------------------------------------------------------------------ *
	 * GiroCode (EPC069-12)
	 * ------------------------------------------------------------------ */

	var MAX_BYTES = 331;
	// Zeichen, die im SEPA-Zahlungsverkehr deutscher Banken zugelassen sind.
	var SEPA_OTHER = /[^A-Za-z0-9\/\-?:().,'+ ÄÖÜäöüß&*$%]/g;

	function utf8(text) {
		return new TextEncoder().encode(text);
	}

	function cleanIban(text) {
		return String(text).replace(/[\s.\-]+/g, '').toUpperCase();
	}

	function fmtIban(iban) {
		return iban.replace(/(.{4})(?=.)/g, '$1 ');
	}

	// Liefert '' oder einen Fehlertext.
	function ibanError(iban) {
		if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) {
			return 'Eine IBAN beginnt mit zwei Buchstaben für das Land und zwei Prüfziffern, zum Beispiel DE12, und hat 15 bis 34 Zeichen.';
		}
		if (iban.slice(0, 2) === 'DE' && iban.length !== 22) {
			return 'Eine deutsche IBAN hat 22 Zeichen, eingegeben sind ' + iban.length + '.';
		}
		var moved = iban.slice(4) + iban.slice(0, 4);
		var rem = 0;
		for (var i = 0; i < moved.length; i++) {
			var c = moved.charCodeAt(i);
			var digits = c >= 65 ? String(c - 55) : moved.charAt(i);
			for (var k = 0; k < digits.length; k++) {
				rem = (rem * 10 + Number(digits.charAt(k))) % 97;
			}
		}
		return rem === 1 ? '' : 'Die IBAN ist nicht gültig (Prüfziffer stimmt nicht). Bitte auf Tippfehler prüfen.';
	}

	// "1.234,56", "1234.5" oder "12" -> Cent als ganze Zahl; null, wenn nicht lesbar.
	function parseAmount(text) {
		var s = String(text).replace(/\s|€|EUR/gi, '');
		if (s.indexOf(',') !== -1) {
			s = s.replace(/\./g, '').replace(',', '.');
		} else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
			s = s.replace(/\./g, '');
		}
		var m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
		if (!m) {
			return null;
		}
		return Number(m[1]) * 100 + Number(((m[2] || '') + '00').slice(0, 2));
	}

	function fmtAmount(cents) {
		var euro = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+$)/g, '.');
		return euro + ',' + ('0' + cents % 100).slice(-2);
	}

	/**
	 * d: { name, iban, bic, cents (Zahl oder null), text }
	 * Liefert den Inhalt des QR-Codes als Text.
	 */
	function payload(d) {
		var lines = [
			'BCD',
			d.bic ? '001' : '002', // Version 001 verlangt eine BIC, 002 nicht
			'1', // Zeichensatz UTF-8
			'SCT',
			d.bic || '',
			d.name,
			d.iban,
			d.cents ? 'EUR' + Math.floor(d.cents / 100) + '.' + ('0' + d.cents % 100).slice(-2) : '',
			'', // Zweck-Code
			'', // strukturierte Referenz
			d.text || '',
			'' // Hinweis an den Zahler
		];
		while (lines[lines.length - 1] === '') {
			lines.pop();
		}
		return lines.join('\n');
	}

	/* ------------------------------------------------------------------ *
	 * Oberfläche
	 * ------------------------------------------------------------------ */

	function el(tag, cls, text) {
		var node = document.createElement(tag);
		if (cls) {
			node.className = cls;
		}
		if (text != null) {
			node.textContent = text;
		}
		return node;
	}

	function download(blob, name) {
		var url = URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.href = url;
		a.download = name;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
	}

	function slug(text) {
		return text.toLowerCase()
			.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
			.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
	}

	var uid = 0;

	function initGenerator(root) {
		if (root.fprGcReady) {
			return;
		}
		root.fprGcReady = true;
		root.textContent = '';
		var showSample = root.getAttribute('data-sample') !== 'nein';

		var fields = {};
		var errs = {};
		var touched = {};
		var current = null;

		var layout = el('div', 'fpr-gc-layout');
		var form = el('form', 'fpr-gc-form');
		form.noValidate = true;
		form.addEventListener('submit', function (e) { e.preventDefault(); });

		function field(key, label, o) {
			var id = 'fpr-gc-' + (++uid);
			var wrap = el('div', 'fpr-gc-field');
			var lab = el('label', '', label + (o.required ? '' : ' (optional)'));
			lab.htmlFor = id;
			var input = el('input');
			input.type = 'text';
			input.id = id;
			input.maxLength = o.max;
			input.autocomplete = 'off';
			input.spellcheck = false;
			if (o.mode) {
				input.inputMode = o.mode;
			}
			if (o.placeholder) {
				input.placeholder = o.placeholder;
			}
			var err = el('div', 'fpr-gc-err');
			err.id = id + '-err';
			err.hidden = true;
			err.setAttribute('role', 'alert');
			wrap.appendChild(lab);
			wrap.appendChild(input);
			if (o.hint) {
				var hint = el('div', 'fpr-gc-hint', o.hint);
				hint.id = id + '-hint';
				input.setAttribute('aria-describedby', hint.id + ' ' + err.id);
				wrap.appendChild(hint);
			} else {
				input.setAttribute('aria-describedby', err.id);
			}
			wrap.appendChild(err);
			form.appendChild(wrap);
			fields[key] = input;
			errs[key] = err;
			input.addEventListener('input', update);
			input.addEventListener('change', function () {
				touched[key] = true;
				tidy(key);
				update();
			});
			return input;
		}

		field('name', 'Empfänger', { required: true, max: 70, hint: 'Kontoinhaber, höchstens 70 Zeichen.' });
		field('iban', 'IBAN', { required: true, max: 42, placeholder: 'DE00 0000 0000 0000 0000 00' });
		field('bic', 'BIC', { max: 11, hint: 'Im Euro-Raum nicht nötig. Bei Konten in anderen Ländern, zum Beispiel in der Schweiz, mit angeben.' });
		field('amount', 'Betrag in Euro', { max: 16, mode: 'decimal', placeholder: '0,00',
			hint: 'Ohne Betrag trägt der Zahler ihn selbst in der Banking-App ein.' });
		field('text', 'Verwendungszweck', { max: 140, hint: 'Zum Beispiel Rechnungsnummer und Kundennummer, höchstens 140 Zeichen.' });

		var tools = el('div', 'fpr-gc-tools');
		var btnSample = el('button', 'fpr-xrv-link', 'Beispiel eintragen');
		btnSample.type = 'button';
		var btnReset = el('button', 'fpr-xrv-link', 'Felder leeren');
		btnReset.type = 'button';
		if (showSample) {
			tools.appendChild(btnSample);
		}
		tools.appendChild(btnReset);
		form.appendChild(tools);

		/* ---- Ausgabe ---- */
		var out = el('div', 'fpr-gc-out');
		var code = el('div', 'fpr-gc-code');
		var empty = el('p', 'fpr-gc-empty');
		var caption = el('p', 'fpr-gc-caption', 'Mit der Banking-App scannen (Funktion „Fotoüberweisung“ oder „QR-Code scannen“).');
		var summary = el('dl', 'fpr-gc-summary');
		var warn = el('p', 'fpr-gc-warn');
		warn.hidden = true;
		var actions = el('div', 'fpr-xrv-actions fpr-gc-actions');
		var btnPng = el('button', 'fpr-xrv-btn fpr-xrv-btn-primary', 'Als Bild speichern (PNG)');
		btnPng.type = 'button';
		var btnSvg = el('button', 'fpr-xrv-btn', 'Als SVG speichern');
		btnSvg.type = 'button';
		var btnCopy = el('button', 'fpr-xrv-btn', 'Bild kopieren');
		btnCopy.type = 'button';
		var canCopy = !!(navigator.clipboard && navigator.clipboard.write && window.ClipboardItem);
		actions.appendChild(btnPng);
		actions.appendChild(btnSvg);
		if (canCopy) {
			actions.appendChild(btnCopy);
		}
		var details = el('details', 'fpr-gc-details');
		details.appendChild(el('summary', '', 'Inhalt des Codes anzeigen'));
		var raw = el('pre', 'fpr-gc-raw');
		details.appendChild(raw);
		var status = el('p', 'fpr-gc-status');
		status.setAttribute('aria-live', 'polite');

		out.appendChild(code);
		out.appendChild(empty);
		out.appendChild(caption);
		out.appendChild(summary);
		out.appendChild(warn);
		out.appendChild(actions);
		out.appendChild(status);
		out.appendChild(details);

		layout.appendChild(form);
		layout.appendChild(out);
		root.appendChild(layout);
		root.appendChild(el('p', 'fpr-xrv-privacy',
			'Der Code entsteht in deinem Browser. Deine Eingaben werden nicht hochgeladen und nicht gespeichert.'));

		// Bringt eine Eingabe nach dem Verlassen des Feldes in die übliche Schreibweise.
		function tidy(key) {
			var input = fields[key];
			var v = input.value.replace(/\s+/g, ' ').trim();
			if (key === 'iban') {
				v = fmtIban(cleanIban(v));
			} else if (key === 'bic') {
				v = v.replace(/\s+/g, '').toUpperCase();
			} else if (key === 'amount' && v) {
				var cents = parseAmount(v);
				if (cents) {
					v = fmtAmount(cents);
				}
			}
			input.value = v;
		}

		function read() {
			var d = {
				name: fields.name.value.replace(/\s+/g, ' ').trim(),
				iban: cleanIban(fields.iban.value),
				bic: fields.bic.value.replace(/\s+/g, '').toUpperCase(),
				cents: null,
				text: fields.text.value.replace(/\s+/g, ' ').trim()
			};
			var problems = {};
			if (!d.name) {
				problems.name = 'Bitte den Empfänger eintragen.';
			}
			if (!d.iban) {
				problems.iban = 'Bitte die IBAN eintragen.';
			} else {
				var ibanMsg = ibanError(d.iban);
				if (ibanMsg) {
					problems.iban = ibanMsg;
				}
			}
			if (d.bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(d.bic)) {
				problems.bic = 'Eine BIC hat 8 oder 11 Zeichen, zum Beispiel BYLADEM1001.';
			}
			var amount = fields.amount.value.trim();
			if (amount) {
				d.cents = parseAmount(amount);
				if (d.cents === null) {
					problems.amount = 'Bitte den Betrag als Zahl mit höchstens zwei Nachkommastellen eintragen, zum Beispiel 119,00.';
				} else if (d.cents < 1) {
					problems.amount = 'Der Betrag muss mindestens 0,01 Euro sein. Für einen Code ohne Betrag das Feld leer lassen.';
				}
			}
			return { d: d, problems: problems };
		}

		function update() {
			var r = read();
			var d = r.d;
			var blocked = false;
			var text = '';
			var bytes = null;

			if (!Object.keys(r.problems).length) {
				text = payload(d);
				bytes = utf8(text);
				if (bytes.length > MAX_BYTES) {
					r.problems.text = 'Der Inhalt ist zu lang für einen GiroCode (' + bytes.length + ' von höchstens ' + MAX_BYTES +
						' Bytes). Bitte Verwendungszweck oder Empfänger kürzen.';
					touched.text = true;
				}
			}

			Object.keys(fields).forEach(function (key) {
				var msg = r.problems[key];
				var show = !!msg && !!touched[key];
				errs[key].textContent = show ? msg : '';
				errs[key].hidden = !show;
				if (show) {
					fields[key].setAttribute('aria-invalid', 'true');
				} else {
					fields[key].removeAttribute('aria-invalid');
				}
				if (msg) {
					blocked = true;
				}
			});

			var qr = blocked ? null : makeQr(bytes);
			current = qr ? { qr: qr, text: text, name: d.name } : null;
			status.textContent = '';

			code.textContent = '';
			code.hidden = !qr;
			empty.hidden = !!qr;
			caption.hidden = summary.hidden = actions.hidden = details.hidden = !qr;
			warn.hidden = true;
			if (!qr) {
				var shown = Object.keys(fields).some(function (key) { return !errs[key].hidden; });
				empty.textContent = shown ? 'Bitte die markierten Felder prüfen.' :
					'Empfänger und IBAN eintragen, dann erscheint hier der GiroCode.';
				return;
			}

			var holder = document.createElement('div');
			holder.innerHTML = svgString(qr);
			var svg = holder.firstChild;
			svg.removeAttribute('width');
			svg.removeAttribute('height');
			svg.setAttribute('role', 'img');
			svg.setAttribute('aria-label', 'GiroCode für eine Überweisung an ' + d.name);
			code.appendChild(svg);

			summary.textContent = '';
			[['Empfänger', d.name], ['IBAN', fmtIban(d.iban)], ['BIC', d.bic],
				['Betrag', d.cents ? fmtAmount(d.cents) + ' €' : 'offen, trägt der Zahler ein'],
				['Verwendungszweck', d.text]].forEach(function (pair) {
				if (pair[1]) {
					summary.appendChild(el('dt', '', pair[0]));
					summary.appendChild(el('dd', '', pair[1]));
				}
			});
			raw.textContent = text;

			var odd = (d.name + d.text).match(SEPA_OTHER);
			if (odd) {
				var seen = [];
				odd.forEach(function (ch) {
					if (seen.indexOf(ch) === -1) {
						seen.push(ch);
					}
				});
				warn.textContent = 'Hinweis: Nicht jede Bank verarbeitet diese Zeichen: ' + seen.join(' ') +
					' – am besten ersetzen, zum Beispiel é durch e.';
				warn.hidden = false;
			}
		}

		function fileName() {
			var s = current ? slug(current.name) : '';
			return 'girocode' + (s ? '-' + s : '');
		}

		btnPng.addEventListener('click', function () {
			if (current) {
				toCanvas(current.qr).toBlob(function (blob) { download(blob, fileName() + '.png'); }, 'image/png');
			}
		});
		btnSvg.addEventListener('click', function () {
			if (current) {
				download(new Blob([svgString(current.qr)], { type: 'image/svg+xml' }), fileName() + '.svg');
			}
		});
		btnCopy.addEventListener('click', function () {
			if (!current) {
				return;
			}
			var pending = new Promise(function (resolve) { toCanvas(current.qr).toBlob(resolve, 'image/png'); });
			navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pending })]).then(function () {
				status.textContent = 'Das Bild liegt in der Zwischenablage.';
			}, function () {
				status.textContent = 'Kopieren hat nicht geklappt. Bitte das Bild speichern.';
			});
		});

		function fill(values) {
			Object.keys(fields).forEach(function (key) {
				fields[key].value = values[key] || '';
				touched[key] = !!values[key];
				if (values[key]) {
					tidy(key);
				}
			});
			update();
		}

		btnSample.addEventListener('click', function () {
			fill({ name: 'Muster & Söhne GmbH', iban: 'DE02120300000000202051', amount: '119,00',
				text: 'Rechnung RE-2026-0042, Kundennummer 10815' });
		});
		btnReset.addEventListener('click', function () {
			fill({});
			fields.name.focus();
		});

		root.fprGcFill = fill; // für Tests
		update();
	}

	function initAll() {
		Array.prototype.forEach.call(document.querySelectorAll('.fpr-gc:not(.fpr-qr)'), initGenerator);
	}

	window.FprGiro = {
		makeQr: makeQr, svgString: svgString, toCanvas: toCanvas,
		payload: payload, ibanError: ibanError, parseAmount: parseAmount
	};

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', initAll);
	} else {
		initAll();
	}
})();
