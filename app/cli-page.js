// Brücke zwischen Kommandozeile (main.js) und den Web-Werkzeugen.
(function () {
	'use strict';

	function fromB64(b64) {
		var bin = atob(b64);
		var u8 = new Uint8Array(bin.length);
		for (var i = 0; i < bin.length; i++) {
			u8[i] = bin.charCodeAt(i);
		}
		return u8.buffer;
	}

	function toB64(data) {
		var u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
		var s = '';
		for (var i = 0; i < u8.length; i += 0x8000) {
			s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
		}
		return btoa(s);
	}

	var LEVEL = { F: 'Fehler', W: 'Warnung', H: 'Hinweis' };

	var commands = {
		zugferd: function (buf, name) {
			var root = document.getElementById('z');
			return root.fprXrz.convert(buf, name).then(function () {
				var c = root.fprXrz.current();
				return { data: toB64(c.bytes), info: 'ZUGFeRD-PDF, Profil ' + c.profile.level };
			});
		},
		pdf: function (buf, name) {
			var root = document.getElementById('v');
			return root.fprXrvShow(buf, name).then(function () {
				return { data: toB64(root.fprXrvPdf().output('arraybuffer')), info: 'Ansicht als PDF' };
			});
		},
		xml: function (buf) {
			var V = window.FprXrv;
			if (!V.isPdf(buf)) {
				throw new Error('Das ist keine PDF-Datei. Erwartet wird eine ZUGFeRD-PDF.');
			}
			return V.extractInvoiceXml(buf).then(function (found) {
				return { data: toB64(found.buffer), info: 'eingebettete Datei ' + found.name };
			});
		},
		pruefen: function (buf, name, opt) {
			var root = document.getElementById('p');
			return root.fprXrpShow(buf, name).then(function () {
				var rep = root.fprXrpReport();
				var issues = [];
				rep.res.results.forEach(function (r) {
					r.issues.forEach(function (i) {
						issues.push({ id: i.id, level: i.level, levelName: LEVEL[i.level] || i.level, text: i.text, where: i.where || '' });
					});
				});
				var order = { F: 0, W: 1, H: 2 };
				issues.sort(function (a, b) {
					return (order[a.level] || 0) - (order[b.level] || 0);
				});
				var profile = '';
				rep.facts.forEach(function (f) {
					if (f[0] === 'Profil') {
						profile = f[1];
					}
				});
				var out = {
					check: {
						verdict: rep.verdict,
						sub: rep.sub,
						errors: rep.res.count.F || 0,
						warnings: rep.res.count.W || 0,
						hints: rep.res.count.H || 0,
						checked: rep.res.checked,
						profile: profile,
						syntax: rep.d.syntax,
						number: rep.d.number || '',
						sha256: rep.meta.hash,
						issues: issues
					}
				};
				if (opt && opt.pdf) {
					out.data = toB64(root.fprXrpPdf().output('arraybuffer'));
				}
				return out;
			});
		}
	};

	window.fprCli = {
		run: function (cmd, b64, name, opt) {
			return Promise.resolve().then(function () {
				return commands[cmd](fromB64(b64), name, opt);
			}).catch(function (e) {
				return { error: (e && e.message) || 'Die Datei konnte nicht verarbeitet werden.' };
			});
		}
	};
})();
