/*!
 * FPR ZUGFeRD-Ersteller
 * Macht aus einer XRechnung im CII-Format eine ZUGFeRD-PDF (PDF/A-3 mit eingebetteter XML).
 * Läuft vollständig im Browser, die Datei wird nicht hochgeladen.
 * Benutzt Parser, Layout und Vorschau aus viewer.js (window.FprXrv).
 */
(function () {
	'use strict';

	var X = window.FprXrv;
	if (!X) {
		return;
	}

	var K = 72 / 25.4;            // mm -> pt
	var PAGE_H = 297;
	var MAX_BYTES = 20 * 1024 * 1024;
	var FX_NS = 'urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#';
	var PRODUCER = 'FPR ZUGFeRD-Ersteller';

	/* ------------------------------------------------------------------ *
	 * 1. Bytes und Zahlen
	 * ------------------------------------------------------------------ */

	function ascii(str) {
		var a = new Uint8Array(str.length);
		for (var i = 0; i < str.length; i++) {
			a[i] = str.charCodeAt(i) & 255;
		}
		return a;
	}

	function concat(parts) {
		var total = 0;
		parts.forEach(function (p) {
			total += p.length;
		});
		var out = new Uint8Array(total);
		var pos = 0;
		parts.forEach(function (p) {
			out.set(p, pos);
			pos += p.length;
		});
		return out;
	}

	function hex(n, len) {
		var s = n.toString(16).toUpperCase();
		while (s.length < len) {
			s = '0' + s;
		}
		return s;
	}

	function num(v) {
		var s = v.toFixed(3).replace(/\.?0+$/, '');
		return s === '-0' || s === '' ? '0' : s;
	}

	function rgb(color) {
		var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color || '') || [0, '00', '00', '00'];
		return [1, 2, 3].map(function (i) {
			return num(parseInt(m[i], 16) / 255);
		}).join(' ');
	}

	// PDF-Textstring als UTF-16BE in Hex-Schreibweise.
	function pdfText(str) {
		var out = '<FEFF';
		for (var i = 0; i < str.length; i++) {
			out += hex(str.charCodeAt(i), 4);
		}
		return out + '>';
	}

	function xmlEsc(s) {
		return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	}

	function deflate(bytes) {
		if (typeof window.CompressionStream !== 'function') {
			return Promise.resolve(null);
		}
		try {
			var cs = new window.CompressionStream('deflate');
			var writer = cs.writable.getWriter();
			writer.write(bytes);
			writer.close();
			return new Response(cs.readable).arrayBuffer().then(function (buf) {
				return new Uint8Array(buf);
			}).catch(function () {
				return null;
			});
		} catch (e) {
			return Promise.resolve(null);
		}
	}

	// Liefert Daten und den passenden Filter-Eintrag für ein Stream-Objekt.
	function pack(bytes) {
		return deflate(bytes).then(function (z) {
			return z && z.length < bytes.length ?
				{ data: z, filter: ' /Filter /FlateDecode' } :
				{ data: bytes, filter: '' };
		});
	}

	/* ------------------------------------------------------------------ *
	 * 2. TrueType-Schrift lesen und auf die benutzten Zeichen kürzen
	 * ------------------------------------------------------------------ */

	function Font(buffer, psName, res) {
		var d = new DataView(buffer);
		this.d = d;
		this.bytes = new Uint8Array(buffer);
		this.psName = psName;
		this.res = res;
		this.used = {};   // Glyphennummer -> Unicode
		this.tables = {};
		var count = d.getUint16(4);
		for (var i = 0; i < count; i++) {
			var p = 12 + 16 * i;
			var tag = String.fromCharCode(d.getUint8(p), d.getUint8(p + 1), d.getUint8(p + 2), d.getUint8(p + 3));
			this.tables[tag] = { off: d.getUint32(p + 8), len: d.getUint32(p + 12) };
		}
		var t = this.tables;
		['head', 'hhea', 'hmtx', 'maxp', 'loca', 'glyf', 'cmap'].forEach(function (name) {
			if (!t[name]) {
				throw new Error('Die Schriftdatei ist unvollst\u00E4ndig.');
			}
		});
		this.upem = d.getUint16(t.head.off + 18);
		this.bbox = [36, 38, 40, 42].map(function (o) {
			return d.getInt16(t.head.off + o);
		});
		this.longLoca = d.getInt16(t.head.off + 50) === 1;
		this.ascent = d.getInt16(t.hhea.off + 4);
		this.descent = d.getInt16(t.hhea.off + 6);
		this.numHM = d.getUint16(t.hhea.off + 34);
		this.numGlyphs = d.getUint16(t.maxp.off + 4);
		this.capHeight = Math.round(this.ascent * 0.79);
		if (t['OS/2'] && d.getUint16(t['OS/2'].off) >= 2 && t['OS/2'].len >= 90) {
			this.capHeight = d.getInt16(t['OS/2'].off + 88) || this.capHeight;
		}
		this.cmap = this.readCmap();
	}

	Font.prototype.readCmap = function () {
		var d = this.d;
		var base = this.tables.cmap.off;
		var n = d.getUint16(base + 2);
		var sub = 0;
		for (var i = 0; i < n; i++) {
			var p = base + 4 + 8 * i;
			var platform = d.getUint16(p);
			var encoding = d.getUint16(p + 2);
			var off = base + d.getUint32(p + 4);
			if (d.getUint16(off) === 4 && (!sub || (platform === 3 && encoding === 1))) {
				sub = off;
			}
		}
		if (!sub) {
			throw new Error('Die Schriftdatei enth\u00E4lt keine lesbare Zeichentabelle.');
		}
		var segs = d.getUint16(sub + 6) / 2;
		var endAt = sub + 14;
		var startAt = endAt + 2 * segs + 2;
		var deltaAt = startAt + 2 * segs;
		var rangeAt = deltaAt + 2 * segs;
		var map = {};
		for (var s = 0; s < segs; s++) {
			var end = d.getUint16(endAt + 2 * s);
			var start = d.getUint16(startAt + 2 * s);
			var delta = d.getUint16(deltaAt + 2 * s);
			var range = d.getUint16(rangeAt + 2 * s);
			for (var c = start; c <= end && c !== 0xFFFF; c++) {
				var g;
				if (range === 0) {
					g = (c + delta) & 0xFFFF;
				} else {
					g = d.getUint16(rangeAt + 2 * s + range + 2 * (c - start));
					if (g) {
						g = (g + delta) & 0xFFFF;
					}
				}
				if (g) {
					map[c] = g;
				}
			}
		}
		return map;
	};

	Font.prototype.advance = function (g) {
		var i = g < this.numHM ? g : this.numHM - 1;
		return this.d.getUint16(this.tables.hmtx.off + 4 * i);
	};

	// Text -> Glyphennummern (hex) und Breite in Einheiten der Schriftgröße.
	Font.prototype.encode = function (str) {
		var out = '';
		var width = 0;
		for (var i = 0; i < str.length; i++) {
			var c = str.charCodeAt(i);
			var g = this.cmap[c];
			if (!g && c === 0xA0) {
				c = 0x20;
				g = this.cmap[c];
			}
			if (!g) {
				c = 0x3F;
				g = this.cmap[c];
			}
			if (this.used[g] === undefined) {
				this.used[g] = c;
			}
			out += hex(g, 4);
			width += this.advance(g);
		}
		return { hex: out, width: width / this.upem };
	};

	Font.prototype.glyphRange = function (g) {
		var d = this.d;
		var loca = this.tables.loca.off;
		var glyf = this.tables.glyf.off;
		if (this.longLoca) {
			return [glyf + d.getUint32(loca + 4 * g), glyf + d.getUint32(loca + 4 * g + 4)];
		}
		return [glyf + 2 * d.getUint16(loca + 2 * g), glyf + 2 * d.getUint16(loca + 2 * g + 2)];
	};

	function tableSum(bytes) {
		var sum = 0;
		var n = bytes.length;
		for (var i = 0; i < n; i += 4) {
			sum = (sum + (((bytes[i] << 24) | ((bytes[i + 1] || 0) << 16) | ((bytes[i + 2] || 0) << 8) | (bytes[i + 3] || 0)) >>> 0)) >>> 0;
		}
		return sum;
	}

	// Neue Schriftdatei mit denselben Glyphennummern, aber nur den benutzten Umrissen.
	Font.prototype.subset = function (gids) {
		var self = this;
		var d = this.d;
		var keep = {};
		var stack = [0].concat(gids);
		while (stack.length) {
			var g = stack.pop();
			if (keep[g] || g >= this.numGlyphs) {
				continue;
			}
			keep[g] = true;
			var r = this.glyphRange(g);
			if (r[1] > r[0] && d.getInt16(r[0]) < 0) {
				var p = r[0] + 10;
				for (;;) {
					var flags = d.getUint16(p);
					stack.push(d.getUint16(p + 2));
					p += 4 + (flags & 1 ? 4 : 2);
					if (flags & 8) {
						p += 2;
					} else if (flags & 0x40) {
						p += 4;
					} else if (flags & 0x80) {
						p += 8;
					}
					if (!(flags & 0x20)) {
						break;
					}
				}
			}
		}

		var loca = new Uint8Array(4 * (this.numGlyphs + 1));
		var locaView = new DataView(loca.buffer);
		var pieces = [];
		var pos = 0;
		for (var i = 0; i < this.numGlyphs; i++) {
			locaView.setUint32(4 * i, pos);
			if (keep[i]) {
				var range = this.glyphRange(i);
				var len = range[1] - range[0];
				if (len > 0) {
					var padded = new Uint8Array((len + 3) & ~3);
					padded.set(this.bytes.subarray(range[0], range[1]));
					pieces.push(padded);
					pos += padded.length;
				}
			}
		}
		locaView.setUint32(4 * this.numGlyphs, pos);
		var glyf = concat(pieces);

		var head = new Uint8Array(this.bytes.subarray(this.tables.head.off, this.tables.head.off + this.tables.head.len));
		var headView = new DataView(head.buffer);
		headView.setUint32(8, 0);
		headView.setInt16(50, 1);

		var names = ['cvt ', 'fpgm', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'prep'].filter(function (n) {
			return !!self.tables[n];
		});
		var data = {};
		names.forEach(function (n) {
			if (n === 'glyf') {
				data[n] = glyf;
			} else if (n === 'loca') {
				data[n] = loca;
			} else if (n === 'head') {
				data[n] = head;
			} else {
				data[n] = self.bytes.subarray(self.tables[n].off, self.tables[n].off + self.tables[n].len);
			}
		});

		var count = names.length;
		var size = 12 + 16 * count;
		names.forEach(function (n) {
			size += (data[n].length + 3) & ~3;
		});
		var out = new Uint8Array(size);
		var view = new DataView(out.buffer);
		var sel = Math.floor(Math.log(count) / Math.LN2);
		view.setUint32(0, 0x00010000);
		view.setUint16(4, count);
		view.setUint16(6, 16 << sel);
		view.setUint16(8, sel);
		view.setUint16(10, 16 * count - (16 << sel));
		var offset = 12 + 16 * count;
		var headAt = 0;
		names.forEach(function (n, idx) {
			var p = 12 + 16 * idx;
			for (var c = 0; c < 4; c++) {
				out[p + c] = n.charCodeAt(c);
			}
			view.setUint32(p + 4, tableSum(data[n]));
			view.setUint32(p + 8, offset);
			view.setUint32(p + 12, data[n].length);
			out.set(data[n], offset);
			if (n === 'head') {
				headAt = offset;
			}
			offset += (data[n].length + 3) & ~3;
		});
		view.setUint32(headAt + 8, (0xB1B0AFBA - tableSum(out)) >>> 0);
		return out;
	};

	/* ------------------------------------------------------------------ *
	 * 3. Farbprofil (sRGB, ICC Version 2) für die Ausgabebedingung
	 * ------------------------------------------------------------------ */

	function srgbProfile() {
		function fixed(v) {
			return Math.round(v * 65536);
		}
		function tagXyz(x, y, z) {
			var b = new Uint8Array(20);
			var v = new DataView(b.buffer);
			b.set(ascii('XYZ '));
			v.setInt32(8, fixed(x));
			v.setInt32(12, fixed(y));
			v.setInt32(16, fixed(z));
			return b;
		}
		function tagDesc(text) {
			var b = new Uint8Array((90 + text.length + 1 + 3) & ~3);
			var v = new DataView(b.buffer);
			b.set(ascii('desc'));
			v.setUint32(8, text.length + 1);
			b.set(ascii(text), 12);
			return b;
		}
		function tagText(text) {
			var b = new Uint8Array((8 + text.length + 1 + 3) & ~3);
			b.set(ascii('text'));
			b.set(ascii(text), 8);
			return b;
		}
		function tagCurve() {
			var n = 1024;
			var b = new Uint8Array(12 + 2 * n);
			var v = new DataView(b.buffer);
			b.set(ascii('curv'));
			v.setUint32(8, n);
			for (var i = 0; i < n; i++) {
				var x = i / (n - 1);
				var y = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
				v.setUint16(12 + 2 * i, Math.round(y * 65535));
			}
			return b;
		}

		var curve = tagCurve();
		var tags = [
			['desc', tagDesc('sRGB IEC61966-2.1')],
			['cprt', tagText('No copyright, use freely')],
			['wtpt', tagXyz(0.9505, 1, 1.0891)],
			['rXYZ', tagXyz(0.4360747, 0.2225045, 0.0139322)],
			['gXYZ', tagXyz(0.3850649, 0.7168786, 0.0971045)],
			['bXYZ', tagXyz(0.1430804, 0.0606169, 0.7141733)],
			['rTRC', curve],
			['gTRC', curve],
			['bTRC', curve]
		];
		var dataStart = 128 + 4 + 12 * tags.length;
		var size = dataStart;
		var offsets = [];
		tags.forEach(function (t, i) {
			if (t[1] === curve && i > 6) {
				offsets.push(offsets[6]);
				return;
			}
			offsets.push(size);
			size += t[1].length;
		});
		var out = new Uint8Array(size);
		var v = new DataView(out.buffer);
		v.setUint32(0, size);
		v.setUint32(8, 0x02100000);
		out.set(ascii('mntrRGB XYZ '), 12);
		v.setUint16(24, 2026);
		v.setUint16(26, 1);
		v.setUint16(28, 1);
		out.set(ascii('acsp'), 36);
		v.setInt32(68, fixed(0.9642));
		v.setInt32(72, fixed(1));
		v.setInt32(76, fixed(0.8249));
		v.setUint32(128, tags.length);
		tags.forEach(function (t, i) {
			var p = 132 + 12 * i;
			out.set(ascii(t[0]), p);
			v.setUint32(p + 4, offsets[i]);
			v.setUint32(p + 8, t[1].length);
			if (!(t[1] === curve && i > 6)) {
				out.set(t[1], offsets[i]);
			}
		});
		return out;
	}

	/* ------------------------------------------------------------------ *
	 * 4. ZUGFeRD-Profil und Metadaten
	 * ------------------------------------------------------------------ */

	// Liest die Spezifikationskennung (BT-24) und leitet Profil und Dateinamen ab.
	function profileOf(xmlText) {
		var dom = new DOMParser().parseFromString(xmlText, 'application/xml');
		var nodes = dom.getElementsByTagNameNS('*', 'GuidelineSpecifiedDocumentContextParameter');
		var id = '';
		if (nodes.length) {
			var ids = nodes[0].getElementsByTagNameNS('*', 'ID');
			id = ids.length ? (ids[0].textContent || '').trim() : '';
		}
		var g = id.toLowerCase();
		var p = { guideline: id, file: 'factur-x.xml', version: '1.0', relation: 'Alternative', level: '' };
		if (g.indexOf('xrechnung') !== -1) {
			var m = /xrechnung_(\d+\.\d+)/.exec(g);
			p.level = 'XRECHNUNG';
			p.file = 'xrechnung.xml';
			p.version = m ? m[1] : '3.0';
		} else if (g.indexOf('extended') !== -1) {
			p.level = 'EXTENDED';
		} else if (g.indexOf('basicwl') !== -1) {
			p.level = 'BASIC WL';
			p.relation = 'Data';
		} else if (g.indexOf('basic') !== -1) {
			p.level = 'BASIC';
		} else if (g.indexOf('minimum') !== -1) {
			p.level = 'MINIMUM';
			p.relation = 'Data';
		} else if (g.indexOf('urn:cen.eu:en16931:2017') === 0) {
			p.level = 'EN 16931';
		}
		return p;
	}

	function stamps(d) {
		function p(n) {
			return (n < 10 ? '0' : '') + n;
		}
		var off = -d.getTimezoneOffset();
		var sign = off < 0 ? '-' : '+';
		var hh = p(Math.floor(Math.abs(off) / 60));
		var mm = p(Math.abs(off) % 60);
		var date = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
		var time = p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
		return {
			pdf: 'D:' + date.replace(/-/g, '') + time.replace(/:/g, '') + sign + hh + '\'' + mm + '\'',
			xmp: date + 'T' + time + sign + hh + ':' + mm
		};
	}

	function xmpPacket(o) {
		function prop(name, text) {
			return '<rdf:li rdf:parseType="Resource"><pdfaProperty:name>' + name + '</pdfaProperty:name>' +
				'<pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category>' +
				'<pdfaProperty:description>' + text + '</pdfaProperty:description></rdf:li>';
		}
		var xml = '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
			'<x:xmpmeta xmlns:x="adobe:ns:meta/">\n<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
			'<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">' +
			'<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>\n' +
			'<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
			'<dc:format>application/pdf</dc:format>' +
			'<dc:title><rdf:Alt><rdf:li xml:lang="x-default">' + xmlEsc(o.title) + '</rdf:li></rdf:Alt></dc:title>' +
			'<dc:creator><rdf:Seq><rdf:li>' + xmlEsc(o.author) + '</rdf:li></rdf:Seq></dc:creator>' +
			'</rdf:Description>\n' +
			'<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">' +
			'<xmp:CreatorTool>' + xmlEsc(o.creator) + '</xmp:CreatorTool>' +
			'<xmp:CreateDate>' + o.date.xmp + '</xmp:CreateDate><xmp:ModifyDate>' + o.date.xmp + '</xmp:ModifyDate>' +
			'</rdf:Description>\n' +
			'<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">' +
			'<pdf:Producer>' + xmlEsc(PRODUCER) + '</pdf:Producer></rdf:Description>\n' +
			'<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" ' +
			'xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">' +
			'<pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">' +
			'<pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>' +
			'<pdfaSchema:namespaceURI>' + FX_NS + '</pdfaSchema:namespaceURI>' +
			'<pdfaSchema:prefix>fx</pdfaSchema:prefix>' +
			'<pdfaSchema:property><rdf:Seq>' +
			prop('DocumentFileName', 'The name of the embedded XML document') +
			prop('DocumentType', 'The type of the hybrid document in capital letters, e.g. INVOICE or ORDER') +
			prop('Version', 'The actual version of the standard applying to the embedded XML document') +
			prop('ConformanceLevel', 'The conformance level of the embedded XML document') +
			'</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>\n' +
			'<rdf:Description rdf:about="" xmlns:fx="' + FX_NS + '">' +
			'<fx:DocumentType>INVOICE</fx:DocumentType>' +
			'<fx:DocumentFileName>' + o.profile.file + '</fx:DocumentFileName>' +
			'<fx:Version>' + o.profile.version + '</fx:Version>' +
			'<fx:ConformanceLevel>' + o.profile.level + '</fx:ConformanceLevel></rdf:Description>\n' +
			'</rdf:RDF>\n</x:xmpmeta>\n';
		for (var i = 0; i < 20; i++) {
			xml += '                                                                                                    \n';
		}
		return new TextEncoder().encode(xml + '<?xpacket end="w"?>');
	}

	/* ------------------------------------------------------------------ *
	 * 5. PDF schreiben
	 * ------------------------------------------------------------------ */

	function Pdf() {
		this.objects = [null];
	}
	Pdf.prototype.alloc = function () {
		this.objects.push(null);
		return this.objects.length - 1;
	};
	Pdf.prototype.put = function (n, dict, stream) {
		var parts = [ascii(n + ' 0 obj\n')];
		if (stream) {
			parts.push(ascii('<< ' + dict + ' /Length ' + stream.length + ' >>\nstream\n'), stream, ascii('\nendstream\n'));
		} else {
			parts.push(ascii('<< ' + dict + ' >>\n'));
		}
		parts.push(ascii('endobj\n'));
		this.objects[n] = concat(parts);
		return n;
	};
	Pdf.prototype.add = function (dict, stream) {
		return this.put(this.alloc(), dict, stream);
	};
	Pdf.prototype.finish = function (root, info, id) {
		var parts = [ascii('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n')];
		var pos = parts[0].length;
		var offsets = [];
		for (var n = 1; n < this.objects.length; n++) {
			offsets[n] = pos;
			parts.push(this.objects[n]);
			pos += this.objects[n].length;
		}
		var xref = 'xref\n0 ' + this.objects.length + '\n0000000000 65535 f \n';
		for (var i = 1; i < this.objects.length; i++) {
			var o = String(offsets[i]);
			while (o.length < 10) {
				o = '0' + o;
			}
			xref += o + ' 00000 n \n';
		}
		xref += 'trailer\n<< /Size ' + this.objects.length + ' /Root ' + root + ' 0 R /Info ' + info +
			' 0 R /ID [<' + id + '> <' + id + '>] >>\nstartxref\n' + pos + '\n%%EOF\n';
		parts.push(ascii(xref));
		return concat(parts);
	};

	function pageContent(page, fonts) {
		var out = [];
		page.forEach(function (op) {
			if (op.t === 'rect') {
				out.push(rgb(op.fill) + ' rg ' + num(op.x * K) + ' ' + num((PAGE_H - op.y - op.h) * K) + ' ' +
					num(op.w * K) + ' ' + num(op.h * K) + ' re f');
			} else if (op.t === 'line') {
				out.push(rgb(op.color) + ' RG ' + num(op.w * K) + ' w ' + num(op.x1 * K) + ' ' + num((PAGE_H - op.y1) * K) +
					' m ' + num(op.x2 * K) + ' ' + num((PAGE_H - op.y2) * K) + ' l S');
			} else {
				var font = op.bold ? fonts.bold : fonts.regular;
				var enc = font.encode(op.s);
				var x = op.x * K;
				if (op.align === 'right') {
					x -= enc.width * op.size;
				} else if (op.align === 'center') {
					x -= enc.width * op.size / 2;
				}
				out.push('BT /' + font.res + ' ' + num(op.size) + ' Tf ' + rgb(op.color) + ' rg ' + num(x) + ' ' +
					num((PAGE_H - op.y) * K) + ' Td <' + enc.hex + '> Tj ET');
			}
		});
		return ascii(out.join('\n') + '\n');
	}

	function putFont(pdf, font, objNo, tag) {
		var gids = Object.keys(font.used).map(Number).sort(function (a, b) {
			return a - b;
		});
		var scale = 1000 / font.upem;
		var name = tag + '+' + font.psName;
		var program = font.subset(gids);

		var map = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
			'/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
			'/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
			'1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
		for (var i = 0; i < gids.length; i += 100) {
			var chunk = gids.slice(i, i + 100);
			map += chunk.length + ' beginbfchar\n' + chunk.map(function (g) {
				return '<' + hex(g, 4) + '> <' + hex(font.used[g], 4) + '>';
			}).join('\n') + '\nendbfchar\n';
		}
		map += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';

		return Promise.all([pack(program), pack(ascii(map))]).then(function (packed) {
			var file = pdf.add('/Length1 ' + program.length + packed[0].filter, packed[0].data);
			var desc = pdf.add('/Type /FontDescriptor /FontName /' + name + ' /Flags 4 /FontBBox [' +
				font.bbox.map(function (v) {
					return Math.round(v * scale);
				}).join(' ') + '] /ItalicAngle 0 /Ascent ' + Math.round(font.ascent * scale) +
				' /Descent ' + Math.round(font.descent * scale) + ' /CapHeight ' + Math.round(font.capHeight * scale) +
				' /StemV ' + (font.res === 'F2' ? 120 : 80) + ' /FontFile2 ' + file + ' 0 R');
			var widths = gids.map(function (g) {
				return g + ' [' + num(font.advance(g) * scale) + ']';
			}).join(' ');
			var cid = pdf.add('/Type /Font /Subtype /CIDFontType2 /BaseFont /' + name +
				' /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ' + desc +
				' 0 R /DW 1000 /W [' + widths + '] /CIDToGIDMap /Identity');
			var uni = pdf.add(packed[1].filter.trim(), packed[1].data);
			pdf.put(objNo, '/Type /Font /Subtype /Type0 /BaseFont /' + name + ' /Encoding /Identity-H /DescendantFonts [' +
				cid + ' 0 R] /ToUnicode ' + uni + ' 0 R');
		});
	}

	/**
	 * Baut die ZUGFeRD-PDF.
	 * o: { layout, fonts: {regular, bold} (ArrayBuffer), xml (Uint8Array, unverändert eingebettet),
	 *      profile, title, author, creator, hash }
	 */
	function buildPdf(o) {
		var pdf = new Pdf();
		var fonts = {
			regular: new Font(o.fonts.regular, 'Arimo-Regular', 'F1'),
			bold: new Font(o.fonts.bold, 'Arimo-Bold', 'F2')
		};
		var date = stamps(new Date());
		var seed = (o.hash || '').replace(/[^0-9a-f]/gi, '');
		while (seed.length < 32) {
			seed += hex(Math.floor(Math.random() * 65536), 4);
		}
		function tag(from) {
			return seed.substr(from, 6).toUpperCase().replace(/[0-9A-F]/g, function (ch) {
				return String.fromCharCode(65 + parseInt(ch, 16));
			});
		}

		var catalog = pdf.alloc();
		var pagesNo = pdf.alloc();
		var fontNo = { F1: pdf.alloc(), F2: pdf.alloc() };
		var contents = o.layout.pages.map(function (page) {
			return pageContent(page, fonts);
		});
		var usedFonts = ['regular', 'bold'].filter(function (k) {
			return Object.keys(fonts[k].used).length > 0;
		});
		var resources = '/Font << ' + usedFonts.map(function (k) {
			return '/' + fonts[k].res + ' ' + fontNo[fonts[k].res] + ' 0 R';
		}).join(' ') + ' >>';

		return Promise.all(contents.map(pack)).then(function (packed) {
			var kids = packed.map(function (p) {
				var content = pdf.add(p.filter.trim(), p.data);
				return pdf.add('/Type /Page /Parent ' + pagesNo + ' 0 R /MediaBox [0 0 ' + num(210 * K) + ' ' + num(PAGE_H * K) +
					'] /Resources << ' + resources + ' >> /Contents ' + content + ' 0 R');
			});
			pdf.put(pagesNo, '/Type /Pages /Count ' + kids.length + ' /Kids [' + kids.map(function (k) {
				return k + ' 0 R';
			}).join(' ') + ']');
			return Promise.all(usedFonts.map(function (k, i) {
				return putFont(pdf, fonts[k], fontNo[fonts[k].res], tag(6 * i));
			}));
		}).then(function () {
			// Nicht benutzte Schrift: Platzhalterobjekt, damit die Nummerierung lückenlos bleibt.
			['F1', 'F2'].forEach(function (res) {
				if (!pdf.objects[fontNo[res]]) {
					pdf.put(fontNo[res], '/Type /FprUnused');
				}
			});
			return Promise.all([pack(srgbProfile()), pack(o.xml)]);
		}).then(function (packed) {
			var icc = pdf.add('/N 3' + packed[0].filter, packed[0].data);
			var intent = pdf.add('/Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) ' +
				'/Info (sRGB IEC61966-2.1) /DestOutputProfile ' + icc + ' 0 R');
			var embedded = pdf.add('/Type /EmbeddedFile /Subtype /text#2Fxml /Params << /ModDate (' + date.pdf +
				') /Size ' + o.xml.length + ' >>' + packed[1].filter, packed[1].data);
			var spec = pdf.add('/Type /Filespec /F (' + o.profile.file + ') /UF (' + o.profile.file + ') /Desc ' +
				pdfText('Rechnungsdaten im Format UN/CEFACT CII (' + o.profile.level + ')') +
				' /AFRelationship /' + o.profile.relation + ' /EF << /F ' + embedded + ' 0 R /UF ' + embedded + ' 0 R >>');
			var meta = pdf.add('/Type /Metadata /Subtype /XML', xmpPacket({
				title: o.title, author: o.author, creator: o.creator, date: date, profile: o.profile
			}));
			var info = pdf.add('/Title ' + pdfText(o.title) + ' /Author ' + pdfText(o.author) + ' /Creator ' +
				pdfText(o.creator) + ' /Producer ' + pdfText(PRODUCER) + ' /CreationDate (' + date.pdf + ') /ModDate (' + date.pdf + ')');
			pdf.put(catalog, '/Type /Catalog /Pages ' + pagesNo + ' 0 R /Metadata ' + meta + ' 0 R /OutputIntents [' + intent +
				' 0 R] /Lang (de-DE) /ViewerPreferences << /DisplayDocTitle true >> /AF [' + spec + ' 0 R] ' +
				'/Names << /EmbeddedFiles << /Names [(' + o.profile.file + ') ' + spec + ' 0 R] >> >>');
			return pdf.finish(catalog, info, seed.substr(0, 32).toUpperCase());
		});
	}

	/* ------------------------------------------------------------------ *
	 * 6. Oberfläche
	 * ------------------------------------------------------------------ */

	var fontCache = {};

	// Lädt die beiden Schriftdateien einmal je Adresse.
	function loadFonts(fontUrl) {
		if (!fontCache[fontUrl]) {
			fontCache[fontUrl] = Promise.all(['Arimo-Regular.ttf', 'Arimo-Bold.ttf'].map(function (name) {
				return fetch(fontUrl + name).then(function (r) {
					if (!r.ok) {
						throw new Error('Die Schriftdatei f\u00FCr das PDF konnte nicht geladen werden. Bitte die Seite neu laden.');
					}
					return r.arrayBuffer();
				});
			})).then(function (list) {
				return { regular: list[0], bold: list[1] };
			});
			fontCache[fontUrl].catch(function () {
				delete fontCache[fontUrl];
			});
		}
		return fontCache[fontUrl];
	}

	function noticeText(profile) {
		return 'ZUGFeRD-Rechnung (Profil ' + profile.level + ') \u2013 die Rechnungsdaten sind als ' +
			profile.file + ' in diese PDF eingebettet; bei Abweichungen gilt die XML-Datei.';
	}

	// Vom E-Rechnung-Ersteller (ersteller.js) mitbenutzte Funktionen.
	window.FprXrz = {
		buildPdf: buildPdf,
		profileOf: profileOf,
		loadFonts: loadFonts,
		noticeText: noticeText
	};

	function el(tag, cls, text) {
		var e = document.createElement(tag);
		if (cls) {
			e.className = cls;
		}
		if (text) {
			e.textContent = text;
		}
		return e;
	}

	function sizeText(bytes) {
		return bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' :
			(bytes / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB';
	}

	function initZugferd(root) {
		if (root.getAttribute('data-ready')) {
			return;
		}
		root.setAttribute('data-ready', '1');
		root.textContent = '';

		var sampleUrl = root.getAttribute('data-sample') || '';
		var fontUrl = root.getAttribute('data-fonts') || '';
		var site = root.getAttribute('data-site') || '';
		var creator = 'ZUGFeRD-Ersteller' + (site ? ' auf ' + site : '');
		var current = null; // { bytes, name }

		var drop = el('div', 'fpr-xrv-drop');
		var input = el('input');
		input.type = 'file';
		input.accept = '.xml,text/xml,application/xml';
		input.className = 'fpr-xrv-input';
		input.id = 'fpr-xrz-file-' + Math.random().toString(36).slice(2, 8);
		drop.appendChild(el('p', 'fpr-xrv-drop-title', 'XRechnung im CII-Format (XML-Datei) hier ablegen'));
		var pick = el('label', 'fpr-xrv-btn fpr-xrv-btn-primary', 'Datei ausw\u00E4hlen');
		pick.setAttribute('for', input.id);
		drop.appendChild(pick);
		if (sampleUrl) {
			var sample = el('button', 'fpr-xrv-link', 'Mit Beispielrechnung ausprobieren');
			sample.type = 'button';
			sample.addEventListener('click', function () {
				setBusy(true);
				fetch(sampleUrl).then(function (r) {
					if (!r.ok) {
						throw new Error('Die Beispielrechnung konnte nicht geladen werden.');
					}
					return r.arrayBuffer();
				}).then(function (buf) {
					return convert(buf, 'beispiel-xrechnung-cii.xml');
				}).catch(fail);
			});
			drop.appendChild(sample);
		}
		drop.appendChild(el('p', 'fpr-xrv-privacy',
			'Die Datei bleibt auf diesem Ger\u00E4t: Sie wird nur im Browser verarbeitet und nicht hochgeladen.'));

		var msg = el('div', 'fpr-xrv-msg');
		msg.setAttribute('role', 'alert');
		msg.hidden = true;

		var result = el('div', 'fpr-xrv-result');
		result.hidden = true;
		var bar = el('div', 'fpr-xrv-bar');
		var barInfo = el('div', 'fpr-xrv-bar-info');
		var barTitle = el('strong', 'fpr-xrv-bar-title');
		var barFile = el('span', 'fpr-xrv-bar-file');
		barInfo.appendChild(barTitle);
		barInfo.appendChild(barFile);
		var actions = el('div', 'fpr-xrv-actions');
		var btnSave = el('button', 'fpr-xrv-btn fpr-xrv-btn-primary', 'ZUGFeRD-PDF speichern');
		var btnOther = el('label', 'fpr-xrv-btn', 'Andere Datei');
		btnSave.type = 'button';
		btnOther.setAttribute('for', input.id);
		actions.appendChild(btnSave);
		actions.appendChild(btnOther);
		bar.appendChild(barInfo);
		bar.appendChild(actions);
		var pages = el('div', 'fpr-xrv-pages');
		result.appendChild(bar);
		result.appendChild(pages);

		root.appendChild(input);
		root.appendChild(drop);
		root.appendChild(msg);
		root.appendChild(result);

		function setBusy(on) {
			root.classList.toggle('fpr-xrv-busy', !!on);
		}

		function fail(err) {
			setBusy(false);
			current = null;
			result.hidden = true;
			root.classList.remove('fpr-xrv-loaded');
			msg.textContent = (err && err.message) || 'Die Datei konnte nicht verarbeitet werden.';
			msg.hidden = false;
		}

		function convert(buffer, fileName) {
			msg.hidden = true;
			var head = new Uint8Array(buffer.slice(0, 4));
			if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) {
				throw new Error('Das ist bereits eine PDF-Datei. Hier wird eine XRechnung im XML-Format erwartet.');
			}
			var xmlText = X.decodeXml(buffer);
			var inv = X.parseInvoice(xmlText);
			if (inv.syntax !== 'CII') {
				throw new Error('Diese XRechnung ist im UBL-Format geschrieben. Eine ZUGFeRD-PDF darf nur eine Rechnung ' +
					'im CII-Format enthalten. Eine Umwandlung von UBL nach CII gibt es hier nicht, weil dabei Angaben ' +
					'der Rechnung verloren gehen k\u00F6nnten.');
			}
			var profile = profileOf(xmlText);
			if (!profile.level) {
				throw new Error('Das Profil der Rechnung wurde nicht erkannt' +
					(profile.guideline ? ' (Kennung \u201E' + profile.guideline + '\u201C)' : '') +
					'. Erwartet wird eine XRechnung oder eine Rechnung nach EN 16931.');
			}
			return Promise.all([X.sha256(buffer), loadFonts(fontUrl)]).then(function (res) {
				var layout = X.layoutInvoice(inv, {
					created: X.nowText(),
					fileName: fileName.replace(/[\u0000-\u001F]/g, ' '),
					hash: res[0],
					credit: 'ZUGFeRD-PDF erstellt mit dem ' + creator,
					notice: noticeText(profile)
				});
				return buildPdf({
					layout: layout,
					fonts: res[1],
					xml: new Uint8Array(buffer),
					profile: profile,
					title: layout.title,
					author: (inv.seller && inv.seller.name) || 'Rechnungssteller',
					creator: creator,
					hash: res[0]
				}).then(function (bytes) {
					var base = (inv.number || fileName.replace(/\.xml$/i, '') || 'rechnung')
						.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'rechnung';
					current = { bytes: bytes, name: base + '-zugferd.pdf', profile: profile };
					pages.textContent = '';
					layout.pages.forEach(function (page, i) {
						pages.appendChild(X.renderSvg(page, 'Seite ' + (i + 1) + ' von ' + layout.pages.length));
					});
					barTitle.textContent = layout.title;
					barFile.textContent = 'PDF/A-3 mit eingebetteter ' + profile.file + ' \u00B7 Profil ' + profile.level +
						' \u00B7 ' + (layout.pages.length === 1 ? '1 Seite' : layout.pages.length + ' Seiten') +
						' \u00B7 ' + sizeText(bytes.length);
					result.hidden = false;
					root.classList.add('fpr-xrv-loaded');
					setBusy(false);
				});
			});
		}

		function loadFile(file) {
			if (!file) {
				return;
			}
			if (file.size > MAX_BYTES) {
				fail(new Error('Die Datei ist zu gro\u00DF (mehr als 20 MB).'));
				return;
			}
			setBusy(true);
			file.arrayBuffer().then(function (buf) {
				return convert(buf, file.name);
			}).catch(fail);
		}

		input.addEventListener('change', function () {
			loadFile(input.files && input.files[0]);
			input.value = '';
		});
		['dragenter', 'dragover'].forEach(function (type) {
			root.addEventListener(type, function (e) {
				e.preventDefault();
				root.classList.add('fpr-xrv-over');
			});
		});
		['dragleave', 'drop'].forEach(function (type) {
			root.addEventListener(type, function (e) {
				e.preventDefault();
				if (type === 'drop' || !root.contains(e.relatedTarget)) {
					root.classList.remove('fpr-xrv-over');
				}
			});
		});
		root.addEventListener('drop', function (e) {
			var files = e.dataTransfer && e.dataTransfer.files;
			loadFile(files && files[0]);
		});

		btnSave.addEventListener('click', function () {
			if (!current) {
				return;
			}
			var url = URL.createObjectURL(new Blob([current.bytes], { type: 'application/pdf' }));
			var a = el('a');
			a.href = url;
			a.download = current.name;
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(function () {
				URL.revokeObjectURL(url);
			}, 10000);
		});

		// Für Tests und eigene Einbindungen.
		root.fprXrz = {
			load: loadFile,
			convert: function (buffer, name) {
				setBusy(true);
				return Promise.resolve().then(function () {
					return convert(buffer, name);
				}).catch(function (e) {
					fail(e);
					throw e;
				});
			},
			current: function () {
				return current;
			}
		};
	}

	function initAll() {
		Array.prototype.forEach.call(document.querySelectorAll('.fpr-xrz'), initZugferd);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', initAll);
	} else {
		initAll();
	}
})();
