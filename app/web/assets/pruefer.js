/*!
 * FPR E-Rechnung-Prüfer
 * Prüft XRechnungen und ZUGFeRD-Rechnungen (EN 16931, Syntax UBL oder CII) im Browser
 * gegen die wichtigsten Geschäftsregeln der EN 16931 und der XRechnung 3.0 und
 * erstellt daraus ein Prüfprotokoll (Ansicht und PDF).
 * Die Datei verlässt den Browser nicht.
 */
(function () {
	'use strict';

	var V = window.FprXrv;
	var CL = window.FprXrpCodes || {};
	if (!V) {
		return;
	}

	var RULESET = 'EN 16931 (CEN-Regeln 1.3.13) und XRechnung 3.0.2';
	var XR_ID = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';

	/* ------------------------------------------------------------------ *
	 * 1. XML- und Zahlenhelfer
	 * ------------------------------------------------------------------ */

	function kid(el, name) {
		if (!el) {
			return null;
		}
		for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
			if (c.localName === name) {
				return c;
			}
		}
		return null;
	}

	function kids(el, name) {
		var out = [];
		if (!el) {
			return out;
		}
		for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
			if (c.localName === name) {
				out.push(c);
			}
		}
		return out;
	}

	function at(el, path) {
		if (!path) {
			return el || null;
		}
		var parts = path.split('/');
		var cur = el;
		for (var i = 0; i < parts.length && cur; i++) {
			cur = kid(cur, parts[i]);
		}
		return cur || null;
	}

	function norm(s) {
		return s === null || s === undefined ? '' : String(s).replace(/\s+/g, ' ').trim();
	}

	function val(el, path) {
		var node = at(el, path);
		return node ? norm(node.textContent) : '';
	}

	function has(el, path) {
		return !!at(el, path);
	}

	function att(el, path, name) {
		var node = at(el, path);
		return node && node.hasAttribute(name) ? norm(node.getAttribute(name)) : null;
	}

	var NUM = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

	function isNum(s) {
		return NUM.test(s);
	}

	function n(s) {
		return isNum(s) ? Number(s) : NaN;
	}

	// Kaufmännisch auf zwei Stellen runden, ohne dass 1.005 zu 1.00 wird.
	function r2(x) {
		return Math.round((x + (x >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
	}

	function same(a, b) {
		return Math.abs(a - b) < 0.005;
	}

	function decimals(s) {
		var i = s.indexOf('.');
		return i < 0 ? 0 : s.length - i - 1;
	}

	function amt(x) {
		if (typeof x === 'string') {
			x = n(x);
		}
		if (isNaN(x)) {
			return '?';
		}
		var s = r2(x).toFixed(2).split('.');
		return s[0].replace(/\B(?=(\d{3})+$)/g, '.') + ',' + s[1];
	}

	function inList(list, code) {
		return !!code && code.indexOf(' ') === -1 && String(list || '').indexOf(' ' + code + ' ') !== -1;
	}

	function validIso(s) {
		var m = /^(\d{4})-(\d{2})-(\d{2})(Z|[+-]\d{2}:\d{2})?$/.exec(s);
		if (!m) {
			return false;
		}
		var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
		return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
	}

	function deDate(s) {
		var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
		return m ? m[3] + '.' + m[2] + '.' + m[1] : s;
	}

	function ibanOk(s) {
		s = s.replace(/\s+/g, '');
		if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) {
			return false;
		}
		var t = s.slice(4) + s.slice(0, 4);
		var rem = 0;
		for (var i = 0; i < t.length; i++) {
			var c = t.charCodeAt(i);
			var part = c >= 65 ? String(c - 55) : t.charAt(i);
			for (var j = 0; j < part.length; j++) {
				rem = (rem * 10 + (part.charCodeAt(j) - 48)) % 97;
			}
		}
		return rem === 1;
	}

	// Prüfziffer der Leitweg-ID (ISO 7064, Modulo 97-10); null, wenn der Text keine Leitweg-ID ist.
	function leitwegOk(s) {
		if (!/^\d{2,12}(-[A-Za-z0-9]{1,30})?-\d{2}$/.test(s)) {
			return null;
		}
		var parts = s.split('-');
		var check = parts.pop();
		var body = parts.join('').toUpperCase();
		var rem = 0;
		for (var i = 0; i < body.length; i++) {
			var c = body.charCodeAt(i);
			var part = c >= 65 ? String(c - 55) : body.charAt(i);
			for (var j = 0; j < part.length; j++) {
				rem = (rem * 10 + (part.charCodeAt(j) - 48)) % 97;
			}
		}
		rem = (rem * 100) % 97;
		return 98 - rem === parseInt(check, 10);
	}

	/* ------------------------------------------------------------------ *
	 * 2. Rechnungsdaten aus UBL und CII herauslesen
	 * ------------------------------------------------------------------ */

	var NS = {
		Invoice: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
		CreditNote: 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2',
		CrossIndustryInvoice: 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100'
	};

	function blank(syntax) {
		return {
			syntax: syntax, credit: false, nsOk: true, empties: [],
			customization: '', profile: '', hasProfile: false,
			number: '', issueDate: '', dueDate: '', typeCode: '', currency: '', taxCurrency: '',
			buyerRef: '', taxPointDate: '', periodCode: '', period: null,
			deliveryDate: '', seller: null, buyer: null, payee: null, taxRep: null, shipTo: null,
			hasMeans: false, means: [], terms: null, creditorId: '', directDebit: false, debited: '', mandateId: '',
			allowances: [], taxes: [], taxTotals: [], tot: null, lines: [], attachments: [],
			preceding: [], dates: [], nums: []
		};
	}

	function num(d, label, raw) {
		if (raw !== '') {
			d.nums.push({ label: label, raw: raw });
		}
		return raw;
	}

	function findEmpties(root, skip) {
		var out = [];
		var all = root.getElementsByTagName('*');
		for (var i = 0; i < all.length && out.length < 20; i++) {
			var e = all[i];
			if (!e.firstElementChild && !norm(e.textContent) && !skip(e)) {
				out.push(e.localName + (e.parentNode && e.parentNode.localName ? ' (in ' + e.parentNode.localName + ')' : ''));
			}
		}
		return out;
	}

	/* ---- UBL ---- */

	function ublDate(d, el, path, label) {
		var node = at(el, path);
		if (!node) {
			return '';
		}
		var raw = norm(node.textContent);
		d.dates.push({ label: label, raw: raw, ok: validIso(raw), want: 'JJJJ-MM-TT' });
		return raw;
	}

	function ublAddr(a) {
		return a ? {
			street: val(a, 'StreetName'), city: val(a, 'CityName'), post: val(a, 'PostalZone'),
			country: val(a, 'Country/IdentificationCode')
		} : null;
	}

	function ublParty(p) {
		if (!p) {
			return null;
		}
		var o = {
			name: val(p, 'PartyLegalEntity/RegistrationName'),
			addr: ublAddr(kid(p, 'PostalAddress')),
			legalId: val(p, 'PartyLegalEntity/CompanyID'),
			hasEndpoint: has(p, 'EndpointID'), endpoint: val(p, 'EndpointID'), endpointScheme: att(p, 'EndpointID', 'schemeID'),
			ids: [], sepa: '', vatId: '', taxNo: '', anyTaxId: false, contact: null
		};
		kids(p, 'PartyIdentification').forEach(function (pi) {
			var id = val(pi, 'ID');
			if ((att(pi, 'ID', 'schemeID') || '') === 'SEPA') {
				o.sepa = o.sepa || id;
			} else if (id) {
				o.ids.push(id);
			}
		});
		kids(p, 'PartyTaxScheme').forEach(function (ts) {
			var id = val(ts, 'CompanyID');
			if (!id) {
				return;
			}
			o.anyTaxId = true;
			if (val(ts, 'TaxScheme/ID').toUpperCase() === 'VAT') {
				o.vatId = o.vatId || id;
			} else {
				o.taxNo = o.taxNo || id;
			}
		});
		var c = kid(p, 'Contact');
		if (c) {
			o.contact = { name: val(c, 'Name'), phone: val(c, 'Telephone'), email: val(c, 'ElectronicMail') };
		}
		return o;
	}

	function ublAllowance(d, a, where) {
		var tc = kid(a, 'TaxCategory');
		return {
			where: where,
			ind: val(a, 'ChargeIndicator'),
			charge: val(a, 'ChargeIndicator') === 'true',
			hasAmount: has(a, 'Amount'), amount: num(d, where + ', Betrag', val(a, 'Amount')),
			hasBase: has(a, 'BaseAmount'), base: num(d, where + ', Grundbetrag', val(a, 'BaseAmount')),
			hasPercent: has(a, 'MultiplierFactorNumeric'), percent: num(d, where + ', Prozentsatz', val(a, 'MultiplierFactorNumeric')),
			reason: val(a, 'AllowanceChargeReason'), reasonCode: val(a, 'AllowanceChargeReasonCode'),
			hasCat: !!tc && has(tc, 'ID'), cat: val(tc, 'ID'),
			hasRate: has(tc, 'Percent'), rate: num(d, where + ', Steuersatz', val(tc, 'Percent'))
		};
	}

	function parseUbl(root) {
		var d = blank('UBL');
		d.credit = root.localName === 'CreditNote';
		d.nsOk = root.namespaceURI === NS[root.localName];
		d.empties = findEmpties(root, function (e) {
			return e.localName === 'ID' && e.parentNode && e.parentNode.localName === 'OrderReference';
		});
		d.customization = val(root, 'CustomizationID');
		d.hasProfile = has(root, 'ProfileID');
		d.profile = val(root, 'ProfileID');
		d.number = val(root, 'ID');
		d.issueDate = ublDate(d, root, 'IssueDate', 'Rechnungsdatum (BT-2)');
		d.dueDate = ublDate(d, root, 'DueDate', 'Fälligkeitsdatum (BT-9)') ||
			ublDate(d, root, 'PaymentMeans/PaymentDueDate', 'Fälligkeitsdatum (BT-9)');
		d.typeCode = val(root, d.credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode');
		d.currency = val(root, 'DocumentCurrencyCode');
		d.taxCurrency = val(root, 'TaxCurrencyCode');
		d.buyerRef = val(root, 'BuyerReference');
		d.taxPointDate = ublDate(d, root, 'TaxPointDate', 'Steuerdatum (BT-7)');

		var per = kid(root, 'InvoicePeriod');
		if (per) {
			d.period = {
				start: ublDate(d, per, 'StartDate', 'Beginn des Abrechnungszeitraums (BT-73)'),
				end: ublDate(d, per, 'EndDate', 'Ende des Abrechnungszeitraums (BT-74)')
			};
			d.periodCode = val(per, 'DescriptionCode');
		}

		kids(root, 'BillingReference').forEach(function (b) {
			d.preceding.push({ id: val(b, 'InvoiceDocumentReference/ID') });
		});
		kids(root, 'AdditionalDocumentReference').forEach(function (a) {
			d.attachments.push({
				id: val(a, 'ID'),
				filename: att(a, 'Attachment/EmbeddedDocumentBinaryObject', 'filename'),
				hasUri: has(a, 'Attachment/ExternalReference'), uri: val(a, 'Attachment/ExternalReference/URI')
			});
		});

		d.seller = ublParty(at(root, 'AccountingSupplierParty/Party'));
		d.buyer = ublParty(at(root, 'AccountingCustomerParty/Party'));

		var payee = kid(root, 'PayeeParty');
		if (payee) {
			d.payee = { name: val(payee, 'PartyName/Name') };
			kids(payee, 'PartyIdentification').forEach(function (pi) {
				if ((att(pi, 'ID', 'schemeID') || '') === 'SEPA') {
					d.creditorId = d.creditorId || val(pi, 'ID');
				}
			});
		}
		if (d.seller && d.seller.sepa) {
			d.creditorId = d.creditorId || d.seller.sepa;
		}

		var rep = kid(root, 'TaxRepresentativeParty');
		if (rep) {
			d.taxRep = { name: val(rep, 'PartyName/Name'), addr: ublAddr(kid(rep, 'PostalAddress')), vatId: '' };
			kids(rep, 'PartyTaxScheme').forEach(function (ts) {
				if (val(ts, 'TaxScheme/ID').toUpperCase() === 'VAT') {
					d.taxRep.vatId = d.taxRep.vatId || val(ts, 'CompanyID');
				}
			});
		}

		var del = kid(root, 'Delivery');
		d.deliveryDate = ublDate(d, del, 'ActualDeliveryDate', 'Lieferdatum (BT-72)');
		d.shipTo = ublAddr(at(del, 'DeliveryLocation/Address'));

		kids(root, 'PaymentMeans').forEach(function (pm) {
			var m = {
				hasCode: has(pm, 'PaymentMeansCode'), code: val(pm, 'PaymentMeansCode'),
				accounts: kids(pm, 'PayeeFinancialAccount').map(function (a) {
					return { id: val(a, 'ID'), iban: val(a, 'ID') };
				}),
				card: has(pm, 'CardAccount'), pan: val(pm, 'CardAccount/PrimaryAccountNumberID'),
				mandate: has(pm, 'PaymentMandate'), mandateId: val(pm, 'PaymentMandate/ID'),
				debited: val(pm, 'PaymentMandate/PayerFinancialAccount/ID')
			};
			m.credit = m.accounts.length > 0;
			if (m.mandate) {
				d.directDebit = true;
				d.debited = d.debited || m.debited;
				d.mandateId = d.mandateId || m.mandateId;
			}
			d.means.push(m);
		});
		d.hasMeans = d.means.length > 0;

		var note = at(root, 'PaymentTerms/Note');
		d.terms = note ? note.textContent : null;

		kids(root, 'AllowanceCharge').forEach(function (a, i) {
			d.allowances.push(ublAllowance(d, a, 'Nachlass/Zuschlag ' + (i + 1) + ' auf Rechnungsebene'));
		});

		kids(root, 'TaxTotal').forEach(function (t) {
			d.taxTotals.push({ amount: num(d, 'Gesamtsteuerbetrag', val(t, 'TaxAmount')), cur: att(t, 'TaxAmount', 'currencyID') || '' });
			kids(t, 'TaxSubtotal').forEach(function (s, i) {
				var tc = kid(s, 'TaxCategory');
				var w = 'Steuerzeile ' + (i + 1);
				d.taxes.push({
					hasBase: has(s, 'TaxableAmount'), base: num(d, w + ', Bemessungsgrundlage', val(s, 'TaxableAmount')),
					hasAmount: has(s, 'TaxAmount'), amount: num(d, w + ', Steuerbetrag', val(s, 'TaxAmount')),
					hasCat: !!tc && has(tc, 'ID'), cat: val(tc, 'ID'),
					hasRate: has(tc, 'Percent'), rate: num(d, w + ', Steuersatz', val(tc, 'Percent')),
					reason: val(tc, 'TaxExemptionReason'), reasonCode: val(tc, 'TaxExemptionReasonCode')
				});
			});
		});

		var tot = kid(root, 'LegalMonetaryTotal');
		function total(name, label) {
			return { has: has(tot, name), v: num(d, label, val(tot, name)) };
		}
		d.tot = {
			line: total('LineExtensionAmount', 'Summe der Positionen (BT-106)'),
			allow: total('AllowanceTotalAmount', 'Summe der Nachlässe (BT-107)'),
			charge: total('ChargeTotalAmount', 'Summe der Zuschläge (BT-108)'),
			net: total('TaxExclusiveAmount', 'Nettobetrag (BT-109)'),
			gross: total('TaxInclusiveAmount', 'Bruttobetrag (BT-112)'),
			prepaid: total('PrepaidAmount', 'Vorauszahlung (BT-113)'),
			rounding: total('PayableRoundingAmount', 'Rundungsbetrag (BT-114)'),
			payable: total('PayableAmount', 'Zahlbetrag (BT-115)')
		};

		kids(root, d.credit ? 'CreditNoteLine' : 'InvoiceLine').forEach(function (l, i) {
			var id = val(l, 'ID');
			var w = 'Position ' + (id || '(Nr. ' + (i + 1) + ')');
			var qty = kid(l, 'InvoicedQuantity') || kid(l, 'CreditedQuantity');
			var item = kid(l, 'Item');
			var price = kid(l, 'Price');
			var tc = null;
			kids(item, 'ClassifiedTaxCategory').forEach(function (c) {
				if (!tc && val(c, 'TaxScheme/ID').toUpperCase() === 'VAT') {
					tc = c;
				}
			});
			var lp = kid(l, 'InvoicePeriod');
			d.lines.push({
				where: w, id: id,
				hasQty: !!qty, qty: num(d, w + ', Menge', val(qty)), unit: qty ? att(qty, '', 'unitCode') : null,
				hasNet: has(l, 'LineExtensionAmount'), net: num(d, w + ', Nettobetrag', val(l, 'LineExtensionAmount')),
				name: val(item, 'Name'),
				hasPrice: has(price, 'PriceAmount'), price: num(d, w + ', Nettopreis', val(price, 'PriceAmount')),
				hasGross: has(price, 'AllowanceCharge/BaseAmount'),
				gross: num(d, w + ', Bruttopreis', val(price, 'AllowanceCharge/BaseAmount')),
				hasBaseQty: has(price, 'BaseQuantity'), baseQty: num(d, w + ', Preisbezugsmenge', val(price, 'BaseQuantity')),
				baseUnit: att(price, 'BaseQuantity', 'unitCode'),
				hasCat: !!tc && has(tc, 'ID'), cat: val(tc, 'ID'),
				hasRate: has(tc, 'Percent'), rate: num(d, w + ', Steuersatz', val(tc, 'Percent')),
				period: lp ? {
					start: ublDate(d, lp, 'StartDate', w + ', Beginn des Zeitraums'),
					end: ublDate(d, lp, 'EndDate', w + ', Ende des Zeitraums')
				} : null,
				allowances: kids(l, 'AllowanceCharge').map(function (a, k) {
					return ublAllowance(d, a, w + ', Nachlass/Zuschlag ' + (k + 1));
				}),
				attrs: kids(item, 'AdditionalItemProperty').map(function (a) {
					return { ok: has(a, 'Name') && has(a, 'Value') };
				}),
				stdNoScheme: has(item, 'StandardItemIdentification/ID') && att(item, 'StandardItemIdentification/ID', 'schemeID') === null,
				classNoScheme: kids(item, 'CommodityClassification').some(function (c) {
					return has(c, 'ItemClassificationCode') && att(c, 'ItemClassificationCode', 'listID') === null;
				})
			});
		});
		return d;
	}

	/* ---- CII ---- */

	function ciiDate(d, el, path, label) {
		var node = at(el, path);
		if (!node) {
			return '';
		}
		var s = kid(node, 'DateTimeString') || kid(node, 'DateString') || node;
		var raw = norm(s.textContent);
		var m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
		var iso = m ? m[1] + '-' + m[2] + '-' + m[3] : raw;
		var fmt = s.getAttribute('format');
		d.dates.push({ label: label, raw: raw, ok: !!m && validIso(iso) && (fmt === null || norm(fmt) === '102'), want: 'JJJJMMTT (format="102")' });
		return iso;
	}

	function ciiAddr(a) {
		return a ? {
			street: val(a, 'LineOne'), city: val(a, 'CityName'), post: val(a, 'PostcodeCode'), country: val(a, 'CountryID')
		} : null;
	}

	function ciiParty(p) {
		if (!p) {
			return null;
		}
		var o = {
			name: val(p, 'Name'),
			addr: ciiAddr(kid(p, 'PostalTradeAddress')),
			legalId: val(p, 'SpecifiedLegalOrganization/ID'),
			hasEndpoint: has(p, 'URIUniversalCommunication/URIID'), endpoint: val(p, 'URIUniversalCommunication/URIID'),
			endpointScheme: att(p, 'URIUniversalCommunication/URIID', 'schemeID'),
			ids: kids(p, 'ID').concat(kids(p, 'GlobalID')).map(function (e) { return norm(e.textContent); }).filter(Boolean),
			sepa: '', vatId: '', taxNo: '', anyTaxId: false, contact: null
		};
		kids(p, 'SpecifiedTaxRegistration').forEach(function (r) {
			var id = val(r, 'ID');
			if (!id) {
				return;
			}
			o.anyTaxId = true;
			if ((att(r, 'ID', 'schemeID') || '').toUpperCase() === 'VA') {
				o.vatId = o.vatId || id;
			} else {
				o.taxNo = o.taxNo || id;
			}
		});
		var c = kid(p, 'DefinedTradeContact');
		if (c) {
			o.contact = {
				name: val(c, 'PersonName') || val(c, 'DepartmentName'),
				phone: val(c, 'TelephoneUniversalCommunication/CompleteNumber'),
				email: val(c, 'EmailURIUniversalCommunication/URIID')
			};
		}
		return o;
	}

	function ciiAllowance(d, a, where) {
		var tc = kid(a, 'CategoryTradeTax');
		return {
			where: where,
			ind: val(a, 'ChargeIndicator/Indicator'),
			charge: val(a, 'ChargeIndicator/Indicator') === 'true',
			hasAmount: has(a, 'ActualAmount'), amount: num(d, where + ', Betrag', val(a, 'ActualAmount')),
			hasBase: has(a, 'BasisAmount'), base: num(d, where + ', Grundbetrag', val(a, 'BasisAmount')),
			hasPercent: has(a, 'CalculationPercent'), percent: num(d, where + ', Prozentsatz', val(a, 'CalculationPercent')),
			reason: val(a, 'Reason'), reasonCode: val(a, 'ReasonCode'),
			hasCat: !!tc && has(tc, 'CategoryCode'), cat: val(tc, 'CategoryCode'),
			hasRate: has(tc, 'RateApplicablePercent'), rate: num(d, where + ', Steuersatz', val(tc, 'RateApplicablePercent'))
		};
	}

	function parseCii(root) {
		var d = blank('CII');
		d.nsOk = root.namespaceURI === NS.CrossIndustryInvoice;
		d.empties = findEmpties(root, function (e) {
			return e.localName === 'ApplicableHeaderTradeDelivery';
		});
		var ctx = kid(root, 'ExchangedDocumentContext');
		var doc = kid(root, 'ExchangedDocument');
		var tx = kid(root, 'SupplyChainTradeTransaction');
		var agr = kid(tx, 'ApplicableHeaderTradeAgreement');
		var dlv = kid(tx, 'ApplicableHeaderTradeDelivery');
		var stl = kid(tx, 'ApplicableHeaderTradeSettlement');

		d.customization = val(ctx, 'GuidelineSpecifiedDocumentContextParameter/ID');
		d.hasProfile = has(ctx, 'BusinessProcessSpecifiedDocumentContextParameter/ID');
		d.profile = val(ctx, 'BusinessProcessSpecifiedDocumentContextParameter/ID');
		d.number = val(doc, 'ID');
		d.typeCode = val(doc, 'TypeCode');
		d.credit = d.typeCode === '381';
		d.issueDate = ciiDate(d, doc, 'IssueDateTime', 'Rechnungsdatum (BT-2)');
		d.buyerRef = val(agr, 'BuyerReference');
		d.seller = ciiParty(kid(agr, 'SellerTradeParty'));
		d.buyer = ciiParty(kid(agr, 'BuyerTradeParty'));

		var rep = kid(agr, 'SellerTaxRepresentativeTradeParty');
		if (rep) {
			d.taxRep = { name: val(rep, 'Name'), addr: ciiAddr(kid(rep, 'PostalTradeAddress')), vatId: '' };
			kids(rep, 'SpecifiedTaxRegistration').forEach(function (r) {
				if ((att(r, 'ID', 'schemeID') || '').toUpperCase() === 'VA') {
					d.taxRep.vatId = d.taxRep.vatId || val(r, 'ID');
				}
			});
		}

		kids(agr, 'AdditionalReferencedDocument').forEach(function (a) {
			d.attachments.push({
				id: val(a, 'IssuerAssignedID'),
				filename: att(a, 'AttachmentBinaryObject', 'filename'),
				hasUri: has(a, 'URIID'), uri: val(a, 'URIID')
			});
		});

		d.deliveryDate = ciiDate(d, dlv, 'ActualDeliverySupplyChainEvent/OccurrenceDateTime', 'Lieferdatum (BT-72)');
		d.shipTo = ciiAddr(at(dlv, 'ShipToTradeParty/PostalTradeAddress'));

		d.currency = val(stl, 'InvoiceCurrencyCode');
		d.taxCurrency = val(stl, 'TaxCurrencyCode');
		d.creditorId = val(stl, 'CreditorReferenceID');

		var bp = kid(stl, 'BillingSpecifiedPeriod');
		if (bp) {
			d.period = {
				start: ciiDate(d, bp, 'StartDateTime', 'Beginn des Abrechnungszeitraums (BT-73)'),
				end: ciiDate(d, bp, 'EndDateTime', 'Ende des Abrechnungszeitraums (BT-74)')
			};
		}

		var payee = kid(stl, 'PayeeTradeParty');
		if (payee) {
			d.payee = { name: val(payee, 'Name') };
		}

		var termsEl = kid(stl, 'SpecifiedTradePaymentTerms');
		var desc = kid(termsEl, 'Description');
		d.terms = desc ? desc.textContent : null;
		d.dueDate = ciiDate(d, termsEl, 'DueDateDateTime', 'Fälligkeitsdatum (BT-9)');
		d.mandateId = val(termsEl, 'DirectDebitMandateID');

		kids(stl, 'SpecifiedTradeSettlementPaymentMeans').forEach(function (pm) {
			var acc = kid(pm, 'PayeePartyCreditorFinancialAccount');
			var m = {
				hasCode: has(pm, 'TypeCode'), code: val(pm, 'TypeCode'),
				accounts: acc ? [{ id: val(acc, 'IBANID') || val(acc, 'ProprietaryID'), iban: val(acc, 'IBANID') }] : [],
				card: has(pm, 'ApplicableTradeSettlementFinancialCard'), pan: val(pm, 'ApplicableTradeSettlementFinancialCard/ID'),
				debited: val(pm, 'PayerPartyDebtorFinancialAccount/IBANID'),
				mandateId: d.mandateId
			};
			m.credit = !!acc;
			m.mandate = !!(d.mandateId || d.creditorId || m.debited);
			d.debited = d.debited || m.debited;
			d.means.push(m);
		});
		d.hasMeans = d.means.length > 0;
		d.directDebit = !!(d.mandateId || d.creditorId || d.debited);

		kids(stl, 'ApplicableTradeTax').forEach(function (t, i) {
			var w = 'Steuerzeile ' + (i + 1);
			d.taxes.push({
				hasBase: has(t, 'BasisAmount'), base: num(d, w + ', Bemessungsgrundlage', val(t, 'BasisAmount')),
				hasAmount: has(t, 'CalculatedAmount'), amount: num(d, w + ', Steuerbetrag', val(t, 'CalculatedAmount')),
				hasCat: has(t, 'CategoryCode'), cat: val(t, 'CategoryCode'),
				hasRate: has(t, 'RateApplicablePercent'), rate: num(d, w + ', Steuersatz', val(t, 'RateApplicablePercent')),
				reason: val(t, 'ExemptionReason'), reasonCode: val(t, 'ExemptionReasonCode')
			});
			if (!d.taxPointDate) {
				d.taxPointDate = ciiDate(d, t, 'TaxPointDate', 'Steuerdatum (BT-7)');
			}
			d.periodCode = d.periodCode || val(t, 'DueDateTypeCode');
		});

		kids(stl, 'SpecifiedTradeAllowanceCharge').forEach(function (a, i) {
			d.allowances.push(ciiAllowance(d, a, 'Nachlass/Zuschlag ' + (i + 1) + ' auf Rechnungsebene'));
		});

		kids(stl, 'InvoiceReferencedDocument').forEach(function (r) {
			d.preceding.push({ id: val(r, 'IssuerAssignedID') });
		});

		var sum = kid(stl, 'SpecifiedTradeSettlementHeaderMonetarySummation');
		kids(sum, 'TaxTotalAmount').forEach(function (t) {
			d.taxTotals.push({ amount: num(d, 'Gesamtsteuerbetrag', norm(t.textContent)), cur: norm(t.getAttribute('currencyID') || '') });
		});
		function total(name, label) {
			return { has: has(sum, name), v: num(d, label, val(sum, name)) };
		}
		d.tot = {
			line: total('LineTotalAmount', 'Summe der Positionen (BT-106)'),
			allow: total('AllowanceTotalAmount', 'Summe der Nachlässe (BT-107)'),
			charge: total('ChargeTotalAmount', 'Summe der Zuschläge (BT-108)'),
			net: total('TaxBasisTotalAmount', 'Nettobetrag (BT-109)'),
			gross: total('GrandTotalAmount', 'Bruttobetrag (BT-112)'),
			prepaid: total('TotalPrepaidAmount', 'Vorauszahlung (BT-113)'),
			rounding: total('RoundingAmount', 'Rundungsbetrag (BT-114)'),
			payable: total('DuePayableAmount', 'Zahlbetrag (BT-115)')
		};

		kids(tx, 'IncludedSupplyChainTradeLineItem').forEach(function (l, i) {
			var id = val(l, 'AssociatedDocumentLineDocument/LineID');
			var w = 'Position ' + (id || '(Nr. ' + (i + 1) + ')');
			var prod = kid(l, 'SpecifiedTradeProduct');
			var la = kid(l, 'SpecifiedLineTradeAgreement');
			var ls = kid(l, 'SpecifiedLineTradeSettlement');
			var qty = at(l, 'SpecifiedLineTradeDelivery/BilledQuantity');
			var net = kid(la, 'NetPriceProductTradePrice');
			var gross = kid(la, 'GrossPriceProductTradePrice');
			var tax = kid(ls, 'ApplicableTradeTax');
			var lp = kid(ls, 'BillingSpecifiedPeriod');
			d.lines.push({
				where: w, id: id,
				hasQty: !!qty, qty: num(d, w + ', Menge', val(qty)), unit: qty ? att(qty, '', 'unitCode') : null,
				hasNet: has(ls, 'SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount'),
				net: num(d, w + ', Nettobetrag', val(ls, 'SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount')),
				name: val(prod, 'Name'),
				hasPrice: has(net, 'ChargeAmount'), price: num(d, w + ', Nettopreis', val(net, 'ChargeAmount')),
				hasGross: has(gross, 'ChargeAmount'), gross: num(d, w + ', Bruttopreis', val(gross, 'ChargeAmount')),
				hasBaseQty: has(net, 'BasisQuantity'), baseQty: num(d, w + ', Preisbezugsmenge', val(net, 'BasisQuantity')),
				baseUnit: att(net, 'BasisQuantity', 'unitCode'),
				hasCat: has(tax, 'CategoryCode'), cat: val(tax, 'CategoryCode'),
				hasRate: has(tax, 'RateApplicablePercent'), rate: num(d, w + ', Steuersatz', val(tax, 'RateApplicablePercent')),
				period: lp ? {
					start: ciiDate(d, lp, 'StartDateTime', w + ', Beginn des Zeitraums'),
					end: ciiDate(d, lp, 'EndDateTime', w + ', Ende des Zeitraums')
				} : null,
				allowances: kids(ls, 'SpecifiedTradeAllowanceCharge').map(function (a, k) {
					return ciiAllowance(d, a, w + ', Nachlass/Zuschlag ' + (k + 1));
				}),
				attrs: kids(prod, 'ApplicableProductCharacteristic').map(function (a) {
					return { ok: has(a, 'Description') && has(a, 'Value') };
				}),
				stdNoScheme: has(prod, 'GlobalID') && att(prod, 'GlobalID', 'schemeID') === null,
				classNoScheme: kids(prod, 'DesignatedProductClassification').some(function (c) {
					return has(c, 'ClassCode') && att(c, 'ClassCode', 'listID') === null;
				})
			});
		});
		return d;
	}

	function parse(xmlText) {
		var doc = new DOMParser().parseFromString(xmlText, 'application/xml');
		if (doc.getElementsByTagName('parsererror').length || !doc.documentElement) {
			throw new Error('Die Datei ist kein gültiges XML (nicht wohlgeformt) und kann deshalb nicht geprüft werden. ' +
				'Häufige Ursachen sind ein fehlendes schließendes Element oder ein nicht maskiertes &-Zeichen.');
		}
		var root = doc.documentElement;
		var d;
		if (root.localName === 'Invoice' || root.localName === 'CreditNote') {
			d = parseUbl(root);
		} else if (root.localName === 'CrossIndustryInvoice') {
			d = parseCii(root);
		} else if (root.localName === 'CrossIndustryDocument') {
			throw new Error('Diese Rechnung hat das alte Format ZUGFeRD 1.0. Geprüft werden ZUGFeRD ab Version 2 (Factur-X) und XRechnungen.');
		} else {
			throw new Error('Das ist keine E-Rechnung nach EN 16931: Erwartet wird das Wurzelelement Invoice, CreditNote (UBL) ' +
				'oder CrossIndustryInvoice (CII), gefunden wurde „' + root.localName + '“.');
		}
		d.rootName = root.localName;
		d.isXr = /xrechnung/i.test(d.customization);
		return d;
	}

	/* ------------------------------------------------------------------ *
	 * 3. Prüfregeln
	 * ------------------------------------------------------------------ */

	var RULES = [];

	// level: F = Fehler, W = Warnung, H = Hinweis. fn(d, add) liefert false, wenn die Regel hier nicht anwendbar ist.
	function R(id, level, title, fix, fn) {
		RULES.push({
			id: id, level: level, title: title, fix: fix, fn: fn,
			xr: /^(BR-DE|BR-TMP|PEPPOL)/.test(id), own: /^FPR-/.test(id)
		});
	}

	function need(id, title, fix, get) {
		R(id, 'F', title, fix, function (d, add) {
			var v = get(d);
			if (v === null) {
				return false;
			}
			if (!v) {
				add('Die Angabe fehlt oder ist leer.');
			}
		});
	}

	function allAllowances(d) {
		var out = d.allowances.slice();
		d.lines.forEach(function (l) {
			out = out.concat(l.allowances);
		});
		return out;
	}

	function parties(d) {
		return [['Verkäufer', d.seller], ['Käufer', d.buyer]].filter(function (p) { return p[1]; });
	}

	/* ---- Aufbau und Formate ---- */

	R('FPR-NS', 'F', 'Das Wurzelelement steht im richtigen XML-Namensraum',
		'Den Namensraum des Wurzelelements exakt so angeben, wie ihn UBL 2.1 bzw. CII D16B vorschreibt.',
		function (d, add) {
			if (!d.nsOk) {
				add('Das Element „' + d.rootName + '“ hat nicht den erwarteten Namensraum ' + NS[d.rootName] + '.');
			}
		});

	R('FPR-ZAHL', 'F', 'Zahlen und Beträge sind gültige Dezimalzahlen',
		'Dezimalzahlen mit Punkt und ohne Tausendertrennzeichen schreiben, zum Beispiel 1234.50.',
		function (d, add) {
			d.nums.forEach(function (x) {
				if (!isNum(x.raw)) {
					add('„' + x.raw + '“ ist keine gültige Dezimalzahl.', x.label);
				}
			});
		});

	R('FPR-DATUM', 'F', 'Datumsangaben haben das vorgeschriebene Format',
		'Datum als echtes Kalenderdatum im vorgeschriebenen Format angeben.',
		function (d, add) {
			d.dates.forEach(function (x) {
				if (!x.ok) {
					add('„' + x.raw + '“ ist kein gültiges Datum im Format ' + x.want + '.', x.label);
				}
			});
		});

	R('PEPPOL-EN16931-R008', 'F', 'Die Rechnung enthält keine leeren Elemente',
		'Leere Elemente ganz weglassen, statt sie ohne Inhalt zu übermitteln.',
		function (d, add) {
			d.empties.forEach(function (e) {
				add('Das Element ' + e + ' ist leer.');
			});
		});

	/* ---- Pflichtangaben der EN 16931 ---- */

	need('BR-01', 'Spezifikationskennung (BT-24) ist angegeben',
		'Die Kennung des verwendeten Standards angeben, für eine XRechnung 3.0: ' + XR_ID,
		function (d) { return d.customization; });
	need('BR-02', 'Rechnungsnummer (BT-1) ist angegeben', 'Eine eindeutige Rechnungsnummer angeben.',
		function (d) { return d.number; });
	need('BR-03', 'Rechnungsdatum (BT-2) ist angegeben', 'Das Ausstellungsdatum der Rechnung angeben.',
		function (d) { return d.issueDate; });
	need('BR-04', 'Rechnungsart (BT-3) ist angegeben', 'Den Code der Rechnungsart angeben, zum Beispiel 380 für eine Rechnung.',
		function (d) { return d.typeCode; });
	need('BR-05', 'Währung der Rechnung (BT-5) ist angegeben', 'Den Währungscode angeben, zum Beispiel EUR.',
		function (d) { return d.currency; });
	need('BR-06', 'Name des Verkäufers (BT-27) ist angegeben', 'Den vollständigen Namen des Verkäufers angeben.',
		function (d) { return d.seller && d.seller.name; });
	need('BR-07', 'Name des Käufers (BT-44) ist angegeben', 'Den vollständigen Namen des Käufers angeben.',
		function (d) { return d.buyer && d.buyer.name; });
	need('BR-08', 'Anschrift des Verkäufers (BG-5) ist angegeben', 'Die Postanschrift des Verkäufers ergänzen.',
		function (d) { return d.seller && d.seller.addr; });
	need('BR-09', 'Land des Verkäufers (BT-40) ist angegeben', 'Den zweistelligen Ländercode ergänzen, zum Beispiel DE.',
		function (d) { return d.seller && d.seller.addr ? d.seller.addr.country : null; });
	need('BR-10', 'Anschrift des Käufers (BG-8) ist angegeben', 'Die Postanschrift des Käufers ergänzen.',
		function (d) { return d.buyer && d.buyer.addr; });
	need('BR-11', 'Land des Käufers (BT-55) ist angegeben', 'Den zweistelligen Ländercode ergänzen, zum Beispiel DE.',
		function (d) { return d.buyer && d.buyer.addr ? d.buyer.addr.country : null; });
	need('BR-12', 'Summe der Positionen (BT-106) ist angegeben', 'Die Summe aller Positionsnettobeträge angeben.',
		function (d) { return d.tot.line.has; });
	need('BR-13', 'Nettobetrag der Rechnung (BT-109) ist angegeben', 'Den Gesamtbetrag ohne Umsatzsteuer angeben.',
		function (d) { return d.tot.net.has; });
	need('BR-14', 'Bruttobetrag der Rechnung (BT-112) ist angegeben', 'Den Gesamtbetrag mit Umsatzsteuer angeben.',
		function (d) { return d.tot.gross.has; });
	need('BR-15', 'Zahlbetrag (BT-115) ist angegeben', 'Den fälligen Betrag angeben.',
		function (d) { return d.tot.payable.has; });
	need('BR-16', 'Die Rechnung enthält mindestens eine Position', 'Mindestens eine Rechnungsposition aufnehmen.',
		function (d) { return d.lines.length > 0; });

	R('BR-17', 'F', 'Der abweichende Zahlungsempfänger hat einen Namen (BT-59)',
		'Den Namen des Zahlungsempfängers ergänzen oder die Gruppe weglassen.',
		function (d, add) {
			if (!d.payee) {
				return false;
			}
			if (!d.payee.name) {
				add('Ein Zahlungsempfänger ist angegeben, aber ohne Namen.');
			}
		});

	R('BR-18 bis BR-20, BR-56', 'F', 'Der Steuervertreter des Verkäufers ist vollständig angegeben',
		'Name, Anschrift mit Land und Umsatzsteuer-Identifikationsnummer des Steuervertreters ergänzen.',
		function (d, add) {
			var t = d.taxRep;
			if (!t) {
				return false;
			}
			if (!t.name) {
				add('Der Name des Steuervertreters (BT-62) fehlt.', '', { id: 'BR-18' });
			}
			if (!t.addr) {
				add('Die Anschrift des Steuervertreters (BG-12) fehlt.', '', { id: 'BR-19' });
			} else if (!t.addr.country) {
				add('Das Land des Steuervertreters (BT-69) fehlt.', '', { id: 'BR-20' });
			}
			if (!t.vatId) {
				add('Die Umsatzsteuer-Identifikationsnummer des Steuervertreters (BT-63) fehlt.', '', { id: 'BR-56' });
			}
		});

	R('BR-21 bis BR-26', 'F', 'Jede Position hat Nummer, Menge, Einheit, Nettobetrag, Bezeichnung und Preis',
		'Die fehlende Angabe in der genannten Position ergänzen.',
		function (d, add) {
			if (!d.lines.length) {
				return false;
			}
			d.lines.forEach(function (l) {
				if (!l.id) {
					add('Die Positionsnummer (BT-126) fehlt.', l.where, { id: 'BR-21' });
				}
				if (!l.hasQty) {
					add('Die Menge (BT-129) fehlt.', l.where, { id: 'BR-22' });
				} else if (l.unit === null) {
					add('Die Mengeneinheit (BT-130) fehlt.', l.where, { id: 'BR-23' });
				}
				if (!l.hasNet) {
					add('Der Nettobetrag der Position (BT-131) fehlt.', l.where, { id: 'BR-24' });
				}
				if (!l.name) {
					add('Die Bezeichnung des Artikels (BT-153) fehlt.', l.where, { id: 'BR-25' });
				}
				if (!l.hasPrice) {
					add('Der Nettopreis des Artikels (BT-146) fehlt.', l.where, { id: 'BR-26' });
				}
			});
		});

	R('BR-27, BR-28', 'F', 'Preise sind nicht negativ',
		'Preise immer positiv angeben. Eine Minderung wird über eine negative Menge oder einen Nachlass ausgedrückt.',
		function (d, add) {
			if (!d.lines.length) {
				return false;
			}
			d.lines.forEach(function (l) {
				if (l.hasPrice && n(l.price) < 0) {
					add('Der Nettopreis (BT-146) ist negativ: ' + l.price + '.', l.where, { id: 'BR-27' });
				}
				if (l.hasGross && n(l.gross) < 0) {
					add('Der Bruttopreis (BT-148) ist negativ: ' + l.gross + '.', l.where, { id: 'BR-28' });
				}
			});
		});

	R('BR-29, BR-30', 'F', 'Zeiträume enden nicht vor ihrem Beginn',
		'Beginn und Ende des Zeitraums prüfen und in die richtige Reihenfolge bringen.',
		function (d, add) {
			var seen = false;
			function check(p, where, id) {
				if (!p) {
					return;
				}
				seen = true;
				if (p.start && p.end && validIso(p.start) && validIso(p.end) && p.end < p.start) {
					add('Das Ende (' + deDate(p.end) + ') liegt vor dem Beginn (' + deDate(p.start) + ').', where, { id: id });
				}
			}
			check(d.period, 'Abrechnungszeitraum der Rechnung', 'BR-29');
			d.lines.forEach(function (l) {
				check(l.period, l.where, 'BR-30');
			});
			return seen ? undefined : false;
		});

	R('BR-CO-19, BR-CO-20', 'F', 'Ein angegebener Zeitraum hat Beginn oder Ende',
		'Mindestens Beginn oder Ende des Zeitraums angeben oder die leere Gruppe weglassen.',
		function (d, add) {
			var seen = false;
			if (d.period) {
				seen = true;
				if (!d.period.start && !d.period.end && !(d.syntax === 'UBL' && d.periodCode)) {
					add('Der Abrechnungszeitraum (BG-14) enthält weder Beginn noch Ende.', '', { id: 'BR-CO-19' });
				}
			}
			d.lines.forEach(function (l) {
				if (l.period) {
					seen = true;
					if (!l.period.start && !l.period.end) {
						add('Der Zeitraum der Position (BG-26) enthält weder Beginn noch Ende.', l.where, { id: 'BR-CO-20' });
					}
				}
			});
			return seen ? undefined : false;
		});

	R('BR-31 bis BR-44', 'F', 'Nachlässe und Zuschläge haben Betrag, Grund und Steuerkategorie',
		'Zu jedem Nachlass oder Zuschlag den Betrag und einen Grund (Text oder Code) angeben, auf Rechnungsebene zusätzlich die Steuerkategorie.',
		function (d, add) {
			var list = allAllowances(d);
			if (!list.length) {
				return false;
			}
			d.allowances.forEach(function (a) {
				if (!a.hasAmount) {
					add('Der Betrag fehlt.', a.where, { id: a.charge ? 'BR-36' : 'BR-31' });
				}
				if (!a.hasCat) {
					add('Die Steuerkategorie fehlt.', a.where, { id: a.charge ? 'BR-37' : 'BR-32' });
				}
				if (!a.reason && !a.reasonCode) {
					add('Es fehlt ein Grund (Text oder Code).', a.where, { id: a.charge ? 'BR-38' : 'BR-33' });
				}
			});
			d.lines.forEach(function (l) {
				l.allowances.forEach(function (a) {
					if (!a.hasAmount) {
						add('Der Betrag fehlt.', a.where, { id: a.charge ? 'BR-43' : 'BR-41' });
					}
					if (!a.reason && !a.reasonCode) {
						add('Es fehlt ein Grund (Text oder Code).', a.where, { id: a.charge ? 'BR-44' : 'BR-42' });
					}
				});
			});
		});

	R('BR-45 bis BR-48', 'F', 'Jede Zeile der Steueraufschlüsselung ist vollständig',
		'In jeder Steuerzeile Bemessungsgrundlage, Steuerbetrag, Kategorie und (außer bei Kategorie O) den Steuersatz angeben.',
		function (d, add) {
			if (!d.taxes.length) {
				return false;
			}
			d.taxes.forEach(function (t, i) {
				var w = 'Steuerzeile ' + (i + 1);
				if (!t.hasBase) {
					add('Die Bemessungsgrundlage (BT-116) fehlt.', w, { id: 'BR-45' });
				}
				if (!t.hasAmount) {
					add('Der Steuerbetrag (BT-117) fehlt.', w, { id: 'BR-46' });
				}
				if (!t.hasCat) {
					add('Die Steuerkategorie (BT-118) fehlt.', w, { id: 'BR-47' });
				}
				if (!t.hasRate && t.cat !== 'O') {
					add('Der Steuersatz (BT-119) fehlt.', w, { id: 'BR-48' });
				}
			});
		});

	R('BR-49', 'F', 'Zahlungsanweisungen nennen die Zahlungsart (BT-81)',
		'Den Code der Zahlungsart angeben, zum Beispiel 58 für eine SEPA-Überweisung.',
		function (d, add) {
			if (!d.means.length) {
				return false;
			}
			d.means.forEach(function (m, i) {
				if (!m.hasCode) {
					add('Der Code der Zahlungsart fehlt.', 'Zahlungsanweisung ' + (i + 1));
				}
			});
		});

	R('BR-50, BR-61', 'F', 'Bei Überweisung ist ein Konto angegeben (BT-84)',
		'Bei Zahlungsart 30 oder 58 die IBAN bzw. Kontonummer des Zahlungsempfängers angeben.',
		function (d, add) {
			var relevant = d.means.filter(function (m) { return m.code === '30' || m.code === '58'; });
			if (!relevant.length) {
				return false;
			}
			relevant.forEach(function (m) {
				if (!m.credit) {
					// In CII greift die offizielle Regel nur, wenn die Kontogruppe vorhanden ist; XRechnung meldet das Fehlen über BR-DE-23-a.
					if (d.syntax === 'UBL' || !d.isXr) {
						add('Die Zahlungsart ist ' + m.code + ' (Überweisung), es ist aber kein Konto angegeben.', '',
							{ id: 'BR-61', level: d.syntax === 'UBL' ? 'F' : 'H' });
					}
				} else if (m.accounts.some(function (a) { return !a.id; })) {
					add('Die Kontokennung (IBAN) ist leer.', '', { id: 'BR-50' });
				}
			});
		});

	R('BR-51', 'W', 'Von einer Kartennummer werden höchstens die letzten Stellen übermittelt (BT-87)',
		'Nur die letzten vier bis sechs Stellen der Kartennummer angeben.',
		function (d, add) {
			var cards = d.means.filter(function (m) { return m.card && m.pan; });
			if (!cards.length) {
				return false;
			}
			cards.forEach(function (m) {
				if (m.pan.length > 10) {
					add('Die Kartennummer hat ' + m.pan.length + ' Stellen.');
				}
			});
		});

	R('BR-52, BR-55', 'F', 'Verweise auf Dokumente haben eine Kennung',
		'Zu jedem Anhang und jedem Verweis auf eine vorausgegangene Rechnung eine Kennung angeben.',
		function (d, add) {
			if (!d.attachments.length && !d.preceding.length) {
				return false;
			}
			d.attachments.forEach(function (a, i) {
				if (!a.id) {
					add('Die Kennung (BT-122) fehlt.', 'Anhang ' + (i + 1), { id: 'BR-52' });
				}
			});
			d.preceding.forEach(function (p, i) {
				if (!p.id) {
					add('Die Nummer der vorausgegangenen Rechnung (BT-25) fehlt.', 'Rechnungsverweis ' + (i + 1), { id: 'BR-55' });
				}
			});
		});

	R('BR-53', 'F', 'Bei abweichender Steuerwährung ist der Steuerbetrag in dieser Währung angegeben (BT-111)',
		'Den Gesamtsteuerbetrag zusätzlich in der Steuerwährung angeben oder die Steuerwährung weglassen.',
		function (d, add) {
			if (!d.taxCurrency) {
				return false;
			}
			if (!d.taxTotals.some(function (t) { return t.cur === d.taxCurrency; })) {
				add('Für die Steuerwährung ' + d.taxCurrency + ' fehlt der Gesamtsteuerbetrag.');
			}
		});

	R('BR-54, BR-64, BR-65', 'F', 'Artikelangaben sind vollständig (Merkmale, Kennungen, Klassifikationen)',
		'Zu Artikelmerkmalen Name und Wert angeben, zu Artikelkennungen und Klassifikationen das zugehörige Schema.',
		function (d, add) {
			if (!d.lines.length) {
				return false;
			}
			d.lines.forEach(function (l) {
				if (l.attrs.some(function (a) { return !a.ok; })) {
					add('Ein Artikelmerkmal (BG-32) hat keinen Namen oder keinen Wert.', l.where, { id: 'BR-54' });
				}
				if (l.stdNoScheme) {
					add('Bei der Artikelkennung (BT-157) fehlt das Schema, zum Beispiel 0160 für eine GTIN.', l.where, { id: 'BR-64' });
				}
				if (l.classNoScheme) {
					add('Bei der Klassifikation (BT-158) fehlt das Schema.', l.where, { id: 'BR-65' });
				}
			});
		});

	R('BR-57', 'F', 'Eine Lieferanschrift nennt das Land (BT-80)',
		'Den Ländercode der Lieferanschrift ergänzen.',
		function (d, add) {
			if (!d.shipTo) {
				return false;
			}
			if (!d.shipTo.country) {
				add('Die Lieferanschrift hat kein Land.');
			}
		});

	R('BR-62, BR-63', 'F', 'Elektronische Adressen nennen ihr Schema (BT-34-1, BT-49-1)',
		'Zur elektronischen Adresse das Schema angeben, zum Beispiel EM für eine E-Mail-Adresse.',
		function (d, add) {
			var seen = false;
			parties(d).forEach(function (p) {
				if (p[1].hasEndpoint) {
					seen = true;
					if (p[1].endpointScheme === null) {
						add('Bei der elektronischen Adresse fehlt das Schema.', p[0], { id: p[0] === 'Verkäufer' ? 'BR-62' : 'BR-63' });
					}
				}
			});
			return seen ? undefined : false;
		});

	/* ---- Rechenregeln ---- */

	R('BR-CO-10', 'F', 'Summe der Positionen (BT-106) = Summe aller Positionsnettobeträge',
		'Die Summe der Positionen neu berechnen oder die Nettobeträge der Positionen korrigieren.',
		function (d, add) {
			if (!d.tot.line.has || !d.lines.length) {
				return false;
			}
			if (!isNum(d.tot.line.v) || d.lines.some(function (l) { return l.hasNet && !isNum(l.net); })) {
				return; // ungültige Zahlen meldet schon FPR-ZAHL
			}
			var s = r2(d.lines.reduce(function (a, l) { return a + (n(l.net) || 0); }, 0));
			if (!same(n(d.tot.line.v), s)) {
				add('Angegeben sind ' + amt(d.tot.line.v) + ', die Positionen ergeben zusammen ' + amt(s) + '.');
			}
		});

	R('BR-CO-11, BR-CO-12', 'F', 'Summen der Nachlässe (BT-107) und Zuschläge (BT-108) stimmen',
		'Die Summen der Nachlässe und Zuschläge auf Rechnungsebene neu berechnen. Ohne Nachlässe bzw. Zuschläge entfällt die Summe.',
		function (d, add) {
			var seen = false;
			[[false, d.tot.allow, 'Nachlässe', 'BT-107', 'BR-CO-11'], [true, d.tot.charge, 'Zuschläge', 'BT-108', 'BR-CO-12']].forEach(function (c) {
				var list = d.allowances.filter(function (a) { return a.charge === c[0]; });
				if (!list.length && !c[1].has) {
					return;
				}
				seen = true;
				var s = r2(list.reduce(function (a, x) { return a + (n(x.amount) || 0); }, 0));
				if (!c[1].has) {
					add('Es gibt ' + c[2] + ' auf Rechnungsebene (zusammen ' + amt(s) + '), aber die Summe (' + c[3] + ') fehlt.', '', { id: c[4] });
				} else if (!same(n(c[1].v), s)) {
					add('Als Summe der ' + c[2] + ' (' + c[3] + ') sind ' + amt(c[1].v) + ' angegeben, die einzelnen Beträge ergeben ' + amt(s) + '.', '', { id: c[4] });
				}
			});
			return seen ? undefined : false;
		});

	R('BR-CO-13', 'F', 'Nettobetrag (BT-109) = Summe der Positionen − Nachlässe + Zuschläge',
		'Den Nettobetrag der Rechnung neu berechnen.',
		function (d, add) {
			var t = d.tot;
			if (!t.net.has || !t.line.has) {
				return false;
			}
			var s = r2(n(t.line.v) - (t.allow.has ? n(t.allow.v) : 0) + (t.charge.has ? n(t.charge.v) : 0));
			if (!same(n(t.net.v), s)) {
				add('Angegeben sind ' + amt(t.net.v) + ', rechnerisch ergeben sich ' + amt(s) + '.');
			}
		});

	R('BR-CO-14', 'F', 'Gesamtsteuerbetrag (BT-110) = Summe der Steuerbeträge der Aufschlüsselung',
		'Den Gesamtsteuerbetrag neu berechnen oder die Steuerzeilen korrigieren.',
		function (d, add) {
			var tt = d.taxTotals.filter(function (t) { return !d.currency || !t.cur || t.cur === d.currency; })[0];
			if (!tt || !d.taxes.length) {
				return false;
			}
			var s = r2(d.taxes.reduce(function (a, t) { return a + (n(t.amount) || 0); }, 0));
			if (!same(n(tt.amount), s)) {
				add('Angegeben sind ' + amt(tt.amount) + ', die Steuerzeilen ergeben zusammen ' + amt(s) + '.');
			}
		});

	R('BR-CO-15', 'F', 'Bruttobetrag (BT-112) = Nettobetrag (BT-109) + Gesamtsteuerbetrag (BT-110)',
		'Den Bruttobetrag neu berechnen. Der Gesamtsteuerbetrag muss genau einmal in der Rechnungswährung angegeben sein.',
		function (d, add) {
			var t = d.tot;
			if (!t.gross.has || !t.net.has) {
				return false;
			}
			var tt = d.taxTotals.filter(function (x) { return x.cur === d.currency; });
			if (tt.length !== 1) {
				add('Der Gesamtsteuerbetrag in der Rechnungswährung ' + (d.currency || '(fehlt)') + ' ist ' +
					(tt.length ? tt.length + '-mal' : 'nicht') + ' angegeben. Er muss genau einmal vorkommen (mit currencyID="' + d.currency + '").');
				return;
			}
			var s = r2(n(t.net.v) + n(tt[0].amount));
			if (!same(n(t.gross.v), s)) {
				add('Angegeben sind ' + amt(t.gross.v) + ', Netto ' + amt(t.net.v) + ' plus Steuer ' + amt(tt[0].amount) + ' ergeben ' + amt(s) + '.');
			}
		});

	R('BR-CO-16', 'F', 'Zahlbetrag (BT-115) = Bruttobetrag − Vorauszahlung + Rundung',
		'Den Zahlbetrag neu berechnen.',
		function (d, add) {
			var t = d.tot;
			if (!t.payable.has || !t.gross.has) {
				return false;
			}
			var s = r2(n(t.gross.v) - (t.prepaid.has ? n(t.prepaid.v) : 0) + (t.rounding.has ? n(t.rounding.v) : 0));
			if (!same(n(t.payable.v), s)) {
				add('Angegeben sind ' + amt(t.payable.v) + ', rechnerisch ergeben sich ' + amt(s) + '.');
			}
		});

	R('BR-CO-17', 'F', 'Steuerbetrag je Steuerzeile (BT-117) = Bemessungsgrundlage × Steuersatz',
		'Den Steuerbetrag aus Bemessungsgrundlage und Steuersatz berechnen und auf zwei Stellen runden.',
		function (d, add) {
			if (!d.taxes.length) {
				return false;
			}
			d.taxes.forEach(function (t, i) {
				if (!isNum(t.base) || !isNum(t.amount) || (t.hasRate && !isNum(t.rate))) {
					return;
				}
				var w = 'Steuerzeile ' + (i + 1) + ' (' + t.cat + (t.hasRate ? ', ' + t.rate + ' %' : '') + ')';
				var rate = t.hasRate ? n(t.rate) : 0;
				var want = r2(Math.abs(n(t.base)) * rate / 100);
				var diff = Math.abs(Math.abs(n(t.amount)) - want);
				if (Math.round(rate) === 0 ? Math.round(n(t.amount)) !== 0 : diff >= 1) {
					add('Angegeben sind ' + amt(t.amount) + ' Steuer, aus ' + amt(t.base) + ' × ' + rate + ' % ergeben sich ' + amt(want) + '.', w);
				} else if (diff > 0.005) {
					add('Der Steuerbetrag ' + amt(t.amount) + ' weicht um ' + amt(diff) + ' vom rechnerischen Wert ' + amt(want) +
						' ab. Die offizielle Prüfung toleriert das, viele Empfänger erwarten aber den exakten Wert.', w, { level: 'H' });
				}
			});
		});

	R('BR-CO-18', 'F', 'Die Rechnung enthält eine Steueraufschlüsselung (BG-23)',
		'Für jede verwendete Steuerkategorie eine Zeile in der Steueraufschlüsselung ergänzen.',
		function (d, add) {
			if (!d.taxes.length) {
				add('Die Steueraufschlüsselung fehlt.');
			}
		});

	R('BR-CO-03', 'F', 'Steuerdatum (BT-7) und Code für das Steuerdatum (BT-8) schließen sich aus',
		'Nur eine der beiden Angaben verwenden.',
		function (d, add) {
			if (!d.taxPointDate && !d.periodCode) {
				return false;
			}
			if (d.taxPointDate && d.periodCode) {
				add('Beide Angaben sind vorhanden.');
			}
		});

	R('BR-CO-04', 'F', 'Jede Position hat eine Steuerkategorie (BT-151)',
		'In jeder Position die Umsatzsteuerkategorie angeben, zum Beispiel S für den Regelsteuersatz.',
		function (d, add) {
			if (!d.lines.length) {
				return false;
			}
			d.lines.forEach(function (l) {
				if (!l.hasCat || !l.cat) {
					add('Die Steuerkategorie fehlt.', l.where);
				}
			});
		});

	R('BR-CO-09', 'F', 'Umsatzsteuer-Identifikationsnummern beginnen mit einem Ländercode',
		'Die USt-IdNr. mit dem Länderpräfix schreiben, zum Beispiel DE123456789.',
		function (d, add) {
			var list = [];
			parties(d).forEach(function (p) {
				if (p[1].vatId) {
					list.push([p[0], p[1].vatId]);
				}
			});
			if (d.taxRep && d.taxRep.vatId) {
				list.push(['Steuervertreter', d.taxRep.vatId]);
			}
			if (!list.length) {
				return false;
			}
			list.forEach(function (x) {
				var prefix = x[1].slice(0, 2);
				if (prefix !== 'EL' && !inList(CL.country, prefix)) {
					add('Die USt-IdNr. „' + x[1] + '“ beginnt nicht mit einem gültigen Ländercode.', x[0]);
				}
			});
		});

	R('BR-CO-25', 'H', 'Bei positivem Zahlbetrag ist ein Fälligkeitsdatum (BT-9) oder eine Zahlungsbedingung (BT-20) angegeben',
		'Ein Fälligkeitsdatum oder einen Text mit den Zahlungsbedingungen ergänzen.',
		function (d, add) {
			if (!(n(d.tot.payable.v) > 0)) {
				return false;
			}
			if (!d.dueDate && !norm(d.terms)) {
				add('Es ist weder ein Fälligkeitsdatum noch eine Zahlungsbedingung angegeben. Die EN 16931 verlangt eines von beiden, ' +
					'die offizielle Prüfung beanstandet das Fehlen aber nicht.');
			}
		});

	R('BR-CO-26', 'F', 'Der Verkäufer ist identifizierbar (Kennung, Registernummer oder USt-IdNr.)',
		'Mindestens eine der Angaben ergänzen: Verkäuferkennung (BT-29), Registernummer (BT-30) oder USt-IdNr. (BT-31).',
		function (d, add) {
			var s = d.seller;
			if (!s) {
				return false;
			}
			if (!s.ids.length && !s.legalId && !s.vatId) {
				add('Der Verkäufer hat weder Kennung noch Registernummer noch USt-IdNr.');
			}
		});

	R('BR-DEC', 'F', 'Beträge haben höchstens zwei Nachkommastellen',
		'Den Betrag auf zwei Nachkommastellen runden. Nur Preise und Mengen dürfen genauer sein.',
		function (d, add) {
			function chk(v, label, id) {
				if (isNum(v) && decimals(v) > 2) {
					add('Der Betrag ' + v + ' hat mehr als zwei Nachkommastellen.', label, { id: id });
				}
			}
			d.allowances.forEach(function (a) {
				chk(a.amount, a.where, a.charge ? 'BR-DEC-05' : 'BR-DEC-01');
				chk(a.base, a.where + ' (Grundbetrag)', a.charge ? 'BR-DEC-06' : 'BR-DEC-02');
			});
			var t = d.tot;
			chk(t.line.v, 'Summe der Positionen (BT-106)', 'BR-DEC-09');
			chk(t.allow.v, 'Summe der Nachlässe (BT-107)', 'BR-DEC-10');
			chk(t.charge.v, 'Summe der Zuschläge (BT-108)', 'BR-DEC-11');
			chk(t.net.v, 'Nettobetrag (BT-109)', 'BR-DEC-12');
			d.taxTotals.forEach(function (x) {
				chk(x.amount, 'Gesamtsteuerbetrag', x.cur && x.cur === d.taxCurrency ? 'BR-DEC-15' : 'BR-DEC-13');
			});
			chk(t.gross.v, 'Bruttobetrag (BT-112)', 'BR-DEC-14');
			chk(t.prepaid.v, 'Vorauszahlung (BT-113)', 'BR-DEC-16');
			chk(t.rounding.v, 'Rundungsbetrag (BT-114)', 'BR-DEC-17');
			chk(t.payable.v, 'Zahlbetrag (BT-115)', 'BR-DEC-18');
			d.taxes.forEach(function (x, i) {
				chk(x.base, 'Steuerzeile ' + (i + 1) + ', Bemessungsgrundlage', 'BR-DEC-19');
				chk(x.amount, 'Steuerzeile ' + (i + 1) + ', Steuerbetrag', 'BR-DEC-20');
			});
			d.lines.forEach(function (l) {
				chk(l.net, l.where + ', Nettobetrag', 'BR-DEC-23');
				l.allowances.forEach(function (a) {
					chk(a.amount, a.where, a.charge ? 'BR-DEC-27' : 'BR-DEC-24');
					chk(a.base, a.where + ' (Grundbetrag)', a.charge ? 'BR-DEC-28' : 'BR-DEC-25');
				});
			});
		});

	/* ---- Regeln je Umsatzsteuerkategorie ---- */

	var CATS = {
		S: { p: 'S', name: 'Regelsteuersatz' },
		Z: { p: 'Z', name: 'Nullsatz' },
		E: { p: 'E', name: 'steuerbefreit' },
		AE: { p: 'AE', name: 'Reverse Charge' },
		K: { p: 'IC', name: 'innergemeinschaftliche Lieferung' },
		G: { p: 'G', name: 'Ausfuhr' },
		O: { p: 'O', name: 'nicht steuerbar' }
	};

	function catLabel(c) {
		return c + ' (' + CATS[c].name + ')';
	}

	// Alle Stellen, an denen eine Steuerkategorie verwendet wird: kind 2 = Position, 3 = Nachlass, 4 = Zuschlag.
	function catUses(d) {
		var out = [];
		d.lines.forEach(function (l) {
			if (l.cat) {
				out.push({ kind: 2, cat: l.cat, rate: l.rate, hasRate: l.hasRate, where: l.where, amount: n(l.net) || 0,
					bad: l.hasNet && !isNum(l.net) });
			}
		});
		d.allowances.forEach(function (a) {
			if (a.cat) {
				out.push({ kind: a.charge ? 4 : 3, cat: a.cat, rate: a.rate, hasRate: a.hasRate, where: a.where,
					amount: (a.charge ? 1 : -1) * (n(a.amount) || 0) });
			}
		});
		return out;
	}

	function sameRate(a, b) {
		return isNum(a) && isNum(b) && Math.abs(n(a) - n(b)) < 1e-9;
	}

	R('BR-x-01', 'F', 'Jede verwendete Steuerkategorie hat ihre Zeile in der Steueraufschlüsselung',
		'Für jede in Positionen, Nachlässen oder Zuschlägen verwendete Steuerkategorie genau eine Steuerzeile anlegen ' +
		'(bei Kategorie S je Steuersatz eine) und nicht verwendete Steuerzeilen entfernen.',
		function (d, add) {
			var uses = catUses(d);
			if (!uses.length && !d.taxes.length) {
				return false;
			}
			Object.keys(CATS).forEach(function (c) {
				var used = uses.filter(function (u) { return u.cat === c; });
				var rows = d.taxes.filter(function (t) { return t.cat === c; });
				var id = 'BR-' + CATS[c].p + '-01';
				if (c === 'S') {
					if (used.length && !rows.length) {
						add('Kategorie ' + catLabel(c) + ' wird verwendet, es gibt dafür aber keine Steuerzeile.', '', { id: id });
					} else if (!used.length && rows.length) {
						add('Es gibt eine Steuerzeile der Kategorie ' + catLabel(c) + ', die Kategorie wird aber nirgends verwendet.', '', { id: id });
					}
				} else if (used.length && rows.length !== 1) {
					add('Kategorie ' + catLabel(c) + ' wird verwendet, in der Steueraufschlüsselung gibt es dafür ' +
						(rows.length ? rows.length + ' Zeilen statt genau einer.' : 'aber keine Zeile.'), '', { id: id });
				}
			});
		});

	R('BR-x-02 bis -04', 'F', 'Die zur Steuerkategorie gehörenden Steuernummern sind angegeben',
		'Je nach Kategorie die USt-IdNr. oder Steuernummer des Verkäufers und gegebenenfalls die USt-IdNr. des Käufers ergänzen. ' +
		'Bei Kategorie O (nicht steuerbar) dürfen dagegen keine USt-IdNrn. enthalten sein.',
		function (d, add) {
			var uses = catUses(d);
			if (!uses.length) {
				return false;
			}
			var s = d.seller || {};
			var b = d.buyer || {};
			var repVat = d.taxRep ? d.taxRep.vatId : '';
			var done = {};
			uses.forEach(function (u) {
				var c = u.cat;
				if (!CATS[c] || done[c + u.kind]) {
					return;
				}
				done[c + u.kind] = true;
				var id = 'BR-' + CATS[c].p + '-0' + u.kind;
				var what = 'Kategorie ' + catLabel(c) + ' wird verwendet';
				if (c === 'S' || c === 'Z' || c === 'E') {
					if (!s.anyTaxId && !repVat) {
						add(what + ', es fehlt aber die USt-IdNr. (BT-31) oder Steuernummer (BT-32) des Verkäufers.', u.where, { id: id });
					}
				} else if (c === 'AE') {
					if (!s.anyTaxId && !repVat) {
						add(what + ', es fehlt aber die USt-IdNr. oder Steuernummer des Verkäufers.', u.where, { id: id });
					}
					if (!b.vatId && !b.legalId) {
						add(what + ', es fehlt aber die USt-IdNr. (BT-48) oder Registernummer (BT-47) des Käufers.', u.where, { id: id });
					}
				} else if (c === 'K') {
					if (!s.vatId && !repVat) {
						add(what + ', es fehlt aber die USt-IdNr. des Verkäufers (BT-31).', u.where, { id: id });
					}
					if (!b.vatId) {
						add(what + ', es fehlt aber die USt-IdNr. des Käufers (BT-48).', u.where, { id: id });
					}
				} else if (c === 'G') {
					if (!s.vatId && !repVat) {
						add(what + ', es fehlt aber die USt-IdNr. des Verkäufers (BT-31).', u.where, { id: id });
					}
				} else if (c === 'O') {
					if (s.vatId || repVat || b.vatId) {
						add(what + '. Dann darf die Rechnung keine USt-IdNr. von Verkäufer, Steuervertreter oder Käufer enthalten. ' +
							'Für Kleinunternehmer ist meist Kategorie E mit Befreiungsgrund die passende Wahl.', u.where, { id: id });
					}
				}
			});
		});

	R('BR-x-05 bis -07', 'F', 'Der Steuersatz passt zur Steuerkategorie',
		'Bei Kategorie S einen Steuersatz größer als 0 angeben, bei Z, E, AE, K und G den Satz 0. Bei Kategorie O entfällt der Steuersatz.',
		function (d, add) {
			var uses = catUses(d);
			if (!uses.length) {
				return false;
			}
			uses.forEach(function (u) {
				var c = u.cat;
				if (!CATS[c]) {
					return;
				}
				var id = 'BR-' + CATS[c].p + '-0' + (u.kind + 3);
				if (c === 'S') {
					if (!(n(u.rate) > 0)) {
						add('Kategorie S verlangt einen Steuersatz größer als 0, angegeben ist ' + (u.hasRate ? '„' + u.rate + '“' : 'keiner') + '.', u.where, { id: id });
					}
				} else if (c === 'O') {
					if (u.hasRate) {
						add('Bei Kategorie O darf kein Steuersatz angegeben werden.', u.where, { id: id });
					}
				} else if (n(u.rate) !== 0) {
					add('Kategorie ' + c + ' verlangt den Steuersatz 0, angegeben ist ' + (u.hasRate ? '„' + u.rate + '“' : 'keiner') + '.', u.where, { id: id });
				}
			});
		});

	R('BR-x-08', 'F', 'Die Bemessungsgrundlage je Steuerzeile (BT-116) entspricht den zugehörigen Positionen',
		'Die Bemessungsgrundlage aus den Nettobeträgen der Positionen dieser Kategorie zuzüglich Zuschlägen und abzüglich Nachlässen berechnen.',
		function (d, add) {
			if (!d.taxes.length || !d.lines.length) {
				return false;
			}
			var uses = catUses(d);
			d.taxes.forEach(function (t, i) {
				if (!CATS[t.cat] || !isNum(t.base) || (t.cat === 'S' && !isNum(t.rate))) {
					return;
				}
				var mine = uses.filter(function (u) {
					return u.cat === t.cat && (t.cat !== 'S' || sameRate(u.rate, t.rate));
				});
				var w = 'Steuerzeile ' + (i + 1) + ' (' + t.cat + (t.hasRate ? ', ' + t.rate + ' %' : '') + ')';
				var id = 'BR-' + CATS[t.cat].p + '-08';
				if (t.cat === 'S' && !mine.length) {
					add('Zu dieser Steuerzeile gibt es keine Position und keinen Nachlass oder Zuschlag mit demselben Steuersatz.', w, { id: id });
					return;
				}
				if (mine.some(function (u) { return u.bad; })) {
					return; // ungültige Zahlen meldet schon FPR-ZAHL
				}
				var s = r2(mine.reduce(function (a, u) { return a + u.amount; }, 0));
				var diff = Math.abs(n(t.base) - s);
				// Die offiziellen Regeln sind je nach Syntax und Kategorie exakt oder lassen eine Abweichung unter 1 zu.
				var tolerant = d.syntax === 'UBL' ? t.cat === 'S' : (t.cat !== 'S' && t.cat !== 'O');
				if (tolerant ? diff >= 1 : diff > 0.005) {
					add('Angegeben sind ' + amt(t.base) + ', die zugehörigen Positionen, Zuschläge und Nachlässe ergeben ' + amt(s) + '.', w, { id: id });
				} else if (diff > 0.005) {
					add('Die Bemessungsgrundlage ' + amt(t.base) + ' weicht um ' + amt(diff) + ' vom rechnerischen Wert ' + amt(s) +
						' ab. Die offizielle Prüfung toleriert das, viele Empfänger erwarten aber den exakten Wert.', w, { id: id, level: 'H' });
				}
			});
		});

	R('BR-x-09', 'F', 'Bei steuerfreien Kategorien ist der Steuerbetrag 0',
		'In Steuerzeilen der Kategorien Z, E, AE, K, G und O den Steuerbetrag 0 angeben.',
		function (d, add) {
			var rows = d.taxes.filter(function (t) { return CATS[t.cat] && t.cat !== 'S'; });
			if (!rows.length) {
				return false;
			}
			rows.forEach(function (t) {
				if (isNum(t.amount) && n(t.amount) !== 0) {
					add('Der Steuerbetrag ist ' + amt(t.amount) + ' statt 0.', 'Steuerzeile Kategorie ' + t.cat, { id: 'BR-' + CATS[t.cat].p + '-09' });
				}
			});
		});

	R('BR-x-10', 'F', 'Befreiungsgründe stehen genau dort, wo sie verlangt sind',
		'Bei E, AE, K, G und O einen Befreiungsgrund (Text BT-120 oder Code BT-121) angeben, bei S und Z keinen.',
		function (d, add) {
			var rows = d.taxes.filter(function (t) { return CATS[t.cat]; });
			if (!rows.length) {
				return false;
			}
			rows.forEach(function (t) {
				var hasReason = !!(t.reason || t.reasonCode);
				var id = 'BR-' + CATS[t.cat].p + '-10';
				if ((t.cat === 'S' || t.cat === 'Z') && hasReason) {
					add('Bei Kategorie ' + t.cat + ' darf kein Befreiungsgrund angegeben sein.', 'Steuerzeile Kategorie ' + t.cat, { id: id });
				} else if (t.cat !== 'S' && t.cat !== 'Z' && !hasReason) {
					add('Bei Kategorie ' + catLabel(t.cat) + ' fehlt der Befreiungsgrund.', 'Steuerzeile Kategorie ' + t.cat, { id: id });
				}
			});
		});

	R('BR-IC-11, BR-IC-12', 'F', 'Innergemeinschaftliche Lieferung nennt Lieferdatum und Bestimmungsland',
		'Lieferdatum (BT-72) oder Abrechnungszeitraum (BG-14) sowie das Land der Lieferanschrift (BT-80) ergänzen.',
		function (d, add) {
			if (!d.taxes.some(function (t) { return t.cat === 'K'; })) {
				return false;
			}
			if (!d.deliveryDate && !(d.period && (d.period.start || d.period.end))) {
				add('Es fehlt das Lieferdatum oder der Abrechnungszeitraum.', '', { id: 'BR-IC-11' });
			}
			if (!d.shipTo || !d.shipTo.country) {
				add('Es fehlt das Land der Lieferanschrift.', '', { id: 'BR-IC-12' });
			}
		});

	R('BR-O-11 bis -14', 'F', 'Kategorie O (nicht steuerbar) wird nicht mit anderen Kategorien gemischt',
		'Eine Rechnung mit Kategorie O darf keine anderen Steuerkategorien enthalten. Andernfalls für die steuerfreien Teile Kategorie E verwenden.',
		function (d, add) {
			if (!d.taxes.some(function (t) { return t.cat === 'O'; })) {
				return false;
			}
			if (d.taxes.some(function (t) { return t.cat && t.cat !== 'O'; })) {
				add('Die Steueraufschlüsselung enthält neben O weitere Kategorien.', '', { id: 'BR-O-11' });
			}
			catUses(d).forEach(function (u) {
				if (u.cat !== 'O') {
					add('Hier wird Kategorie ' + u.cat + ' verwendet.', u.where, { id: 'BR-O-1' + u.kind });
				}
			});
		});

	/* ---- Codelisten ---- */

	R('BR-CL-01', 'F', 'Der Code der Rechnungsart (BT-3) stammt aus der zulässigen Liste',
		'Einen gültigen Code verwenden, zum Beispiel 380 (Rechnung), 381 (Gutschrift) oder 384 (Rechnungskorrektur).',
		function (d, add) {
			if (!d.typeCode) {
				return false;
			}
			var ok = d.syntax === 'CII' ? inList(CL.typeInv, d.typeCode) || inList(CL.typeCn, d.typeCode)
				: inList(d.credit ? CL.typeCn : CL.typeInv, d.typeCode);
			if (!ok) {
				add('Der Code „' + d.typeCode + '“ ist für ' + (d.syntax === 'UBL' ? (d.credit ? 'eine UBL-Gutschrift (CreditNote)' : 'eine UBL-Rechnung (Invoice)') : 'eine Rechnung') + ' nicht zulässig.');
			}
		});

	R('BR-CL-04, BR-CL-05', 'F', 'Währungscodes sind gültig (ISO 4217)',
		'Den dreistelligen Währungscode in Großbuchstaben angeben, zum Beispiel EUR.',
		function (d, add) {
			if (!d.currency && !d.taxCurrency) {
				return false;
			}
			if (d.currency && !inList(CL.currency, d.currency)) {
				add('„' + d.currency + '“ ist kein gültiger Währungscode.', 'Währung der Rechnung (BT-5)', { id: 'BR-CL-04' });
			}
			if (d.taxCurrency && !inList(CL.currency, d.taxCurrency)) {
				add('„' + d.taxCurrency + '“ ist kein gültiger Währungscode.', 'Steuerwährung (BT-6)', { id: 'BR-CL-05' });
			}
		});

	R('BR-CL-14', 'F', 'Ländercodes sind gültig (ISO 3166-1)',
		'Den zweistelligen Ländercode in Großbuchstaben angeben, zum Beispiel DE, AT oder CH.',
		function (d, add) {
			var list = [];
			parties(d).forEach(function (p) {
				if (p[1].addr && p[1].addr.country) {
					list.push([p[0], p[1].addr.country]);
				}
			});
			if (d.taxRep && d.taxRep.addr && d.taxRep.addr.country) {
				list.push(['Steuervertreter', d.taxRep.addr.country]);
			}
			if (d.shipTo && d.shipTo.country) {
				list.push(['Lieferanschrift', d.shipTo.country]);
			}
			if (!list.length) {
				return false;
			}
			list.forEach(function (x) {
				if (!inList(CL.country, x[1])) {
					add('„' + x[1] + '“ ist kein gültiger Ländercode.', x[0]);
				}
			});
		});

	R('BR-CL-16', 'F', 'Der Code der Zahlungsart (BT-81) ist gültig',
		'Einen Code der Liste UNTDID 4461 verwenden, zum Beispiel 58 (SEPA-Überweisung), 59 (SEPA-Lastschrift) oder 30 (Überweisung).',
		function (d, add) {
			var list = d.means.filter(function (m) { return m.code; });
			if (!list.length) {
				return false;
			}
			list.forEach(function (m) {
				if (!inList(CL.means, m.code)) {
					add('„' + m.code + '“ ist kein gültiger Code für die Zahlungsart.');
				}
			});
		});

	R('BR-CL-17, BR-CL-18', 'F', 'Codes der Steuerkategorien sind gültig',
		'Einen der Codes S, Z, E, AE, K, G, O, L oder M verwenden.',
		function (d, add) {
			var seen = false;
			d.taxes.forEach(function (t, i) {
				if (t.cat) {
					seen = true;
					if (!inList(CL.vatCat, t.cat)) {
						add('„' + t.cat + '“ ist kein gültiger Code.', 'Steuerzeile ' + (i + 1), { id: 'BR-CL-17' });
					}
				}
			});
			catUses(d).forEach(function (u) {
				seen = true;
				if (!inList(CL.vatCat, u.cat)) {
					add('„' + u.cat + '“ ist kein gültiger Code.', u.where, { id: u.kind === 2 ? 'BR-CL-18' : 'BR-CL-17' });
				}
			});
			return seen ? undefined : false;
		});

	var UNIT_HINTS = {
		STK: 'C62 oder H87 (Stück)', ST: 'C62 oder H87 (Stück)', PCS: 'C62 oder H87 (Stück)', PCE: 'C62 oder H87 (Stück)',
		STD: 'HUR (Stunde)', H: 'HUR (Stunde)', STUNDE: 'HUR (Stunde)', KG: 'KGM (Kilogramm)', M: 'MTR (Meter)',
		L: 'LTR (Liter)', TAG: 'DAY (Tag)', PAUSCHAL: 'LS (pauschal)', PSCH: 'LS (pauschal)', KM: 'KMT (Kilometer)',
		M2: 'MTK (Quadratmeter)', QM: 'MTK (Quadratmeter)', MONAT: 'MON (Monat)'
	};

	R('BR-CL-23', 'W', 'Mengeneinheiten sind gültige Codes (UN/ECE-Empfehlung 20/21)',
		'Statt freier Abkürzungen die genormten Codes verwenden, zum Beispiel C62 oder H87 für Stück, HUR für Stunde, KGM für Kilogramm, LS für pauschal.',
		function (d, add) {
			var seen = false;
			d.lines.forEach(function (l) {
				[[l.unit, 'Menge'], [l.baseUnit, 'Preisbezugsmenge']].forEach(function (x) {
					if (x[0] === null || x[0] === undefined) {
						return;
					}
					seen = true;
					if (!inList(CL.unit, x[0])) {
						var hint = UNIT_HINTS[x[0].toUpperCase()];
						add('„' + x[0] + '“ ist kein gültiger Einheitencode (' + x[1] + ')' + (hint ? '. Gemeint ist vermutlich ' + hint : '') + '.', l.where);
					}
				});
			});
			return seen ? undefined : false;
		});

	R('BR-CL-25', 'F', 'Das Schema elektronischer Adressen ist gültig',
		'Ein Schema der Liste EAS verwenden, zum Beispiel EM (E-Mail-Adresse), 0204 (Leitweg-ID), 9930 (deutsche USt-IdNr.) oder 0088 (GLN).',
		function (d, add) {
			var seen = false;
			parties(d).forEach(function (p) {
				if (p[1].endpointScheme) {
					seen = true;
					if (!inList(CL.eas, p[1].endpointScheme)) {
						add('„' + p[1].endpointScheme + '“ ist kein gültiges Schema.', p[0]);
					}
				}
			});
			return seen ? undefined : false;
		});

	/* ---- XRechnung (nationale Regeln und Peppol-Regeln der XRechnung 3.0) ---- */

	R('BR-DE-21', 'W', 'Die Spezifikationskennung (BT-24) entspricht der XRechnung 3.0',
		'Für eine XRechnung 3.0 exakt diese Kennung verwenden: ' + XR_ID,
		function (d, add) {
			var c = d.customization;
			if (c !== XR_ID && c.indexOf(XR_ID + '#conformant#urn:xeinkauf.de:kosit:extension:xrechnung_3.0') !== 0 &&
				c.indexOf(XR_ID + '#compliant#urn:xeinkauf.de:kosit:xrechnung:cvd_') !== 0) {
				add('Angegeben ist „' + c + '“. Das ist nicht die Kennung der XRechnung 3.0, sondern zum Beispiel die einer älteren Version. ' +
					'Der offizielle Validator für XRechnung 3.0 weist solche Dateien ab. Die Datei wurde trotzdem nach den Regeln der Version 3.0 geprüft.',
					'', { level: 'F' });
			}
		});

	R('PEPPOL-EN16931-R001', 'F', 'Der Geschäftsprozess (BT-23) ist angegeben',
		'Die Prozesskennung ergänzen, üblich ist urn:fdc:peppol.eu:2017:poacc:billing:01:1.0.',
		function (d, add) {
			if (!d.hasProfile) {
				add('Die Angabe des Geschäftsprozesses fehlt.');
			}
		});

	R('BR-DE-15', 'F', 'Die Käuferreferenz (BT-10) ist angegeben',
		'Die Leitweg-ID des Empfängers eintragen. Ohne Leitweg-ID (Rechnung an ein Unternehmen) eine vom Käufer genannte Referenz ' +
		'wie Bestell- oder Kundennummer angeben.',
		function (d, add) {
			if (!d.buyerRef) {
				add('Die Käuferreferenz fehlt oder ist leer.');
			}
		});

	R('FPR-LEITWEG', 'H', 'Eine Leitweg-ID in der Käuferreferenz hat eine stimmige Prüfziffer',
		'Die Leitweg-ID beim Auftraggeber nachfragen und exakt übernehmen.',
		function (d, add) {
			var ok = leitwegOk(d.buyerRef);
			if (ok === null) {
				return false;
			}
			if (!ok) {
				add('„' + d.buyerRef + '“ sieht aus wie eine Leitweg-ID, die Prüfziffer passt aber nicht. Vermutlich ein Tippfehler.');
			}
		});

	R('PEPPOL-EN16931-R020, -R010', 'F', 'Elektronische Adressen von Verkäufer (BT-34) und Käufer (BT-49) sind angegeben',
		'Für beide Seiten eine elektronische Adresse mit Schema angeben, zum Beispiel eine E-Mail-Adresse mit Schema EM.',
		function (d, add) {
			if (d.seller && !d.seller.hasEndpoint) {
				add('Die elektronische Adresse des Verkäufers fehlt.', 'Verkäufer', { id: 'PEPPOL-EN16931-R020' });
			}
			if (d.buyer && !d.buyer.hasEndpoint) {
				add('Die elektronische Adresse des Käufers fehlt.', 'Käufer', { id: 'PEPPOL-EN16931-R010' });
			}
		});

	R('BR-DE-2, BR-DE-5 bis -7', 'F', 'Der Ansprechpartner des Verkäufers ist mit Name, Telefon und E-Mail angegeben',
		'Beim Verkäufer eine Kontaktstelle mit Name (BT-41), Telefonnummer (BT-42) und E-Mail-Adresse (BT-43) ergänzen.',
		function (d, add) {
			var s = d.seller;
			if (!s) {
				return false;
			}
			if (!s.contact) {
				add('Die Kontaktangaben des Verkäufers (BG-6) fehlen vollständig.', '', { id: 'BR-DE-2' });
				return;
			}
			if (!s.contact.name) {
				add('Der Name der Kontaktstelle (BT-41) fehlt.', '', { id: 'BR-DE-5' });
			}
			if (!s.contact.phone) {
				add('Die Telefonnummer (BT-42) fehlt.', '', { id: 'BR-DE-6' });
			}
			if (!s.contact.email) {
				add('Die E-Mail-Adresse (BT-43) fehlt.', '', { id: 'BR-DE-7' });
			}
		});

	R('BR-DE-27, BR-DE-28', 'W', 'Telefonnummer und E-Mail-Adresse des Verkäufers sind plausibel',
		'Eine Telefonnummer mit mindestens drei Ziffern und eine E-Mail-Adresse der Form name@domain.tld angeben.',
		function (d, add) {
			var c = d.seller && d.seller.contact;
			if (!c) {
				return false;
			}
			if (!c.phone && !c.email) {
				return false; // das Fehlen melden schon BR-DE-6 und BR-DE-7
			}
			if (c.phone && !/.*([0-9].*){3,}.*/.test(c.phone)) {
				add('Die Telefonnummer „' + c.phone + '“ enthält weniger als drei Ziffern.', '', { id: 'BR-DE-27' });
			}
			if (c.email && !/^[^@\s]+@([^@.\s]+\.)+[^@.\s]+$/.test(c.email)) {
				add('„' + c.email + '“ ist keine plausible E-Mail-Adresse.', '', { id: 'BR-DE-28' });
			}
		});

	R('BR-DE-3, -4, -8, -9', 'F', 'Ort und Postleitzahl von Verkäufer und Käufer sind angegeben',
		'In beiden Anschriften Ort und Postleitzahl ergänzen.',
		function (d, add) {
			var s = d.seller && d.seller.addr;
			var b = d.buyer && d.buyer.addr;
			if (!s && !b) {
				return false;
			}
			if (s && !s.city) {
				add('Der Ort des Verkäufers (BT-37) fehlt.', '', { id: 'BR-DE-3' });
			}
			if (s && !s.post) {
				add('Die Postleitzahl des Verkäufers (BT-38) fehlt.', '', { id: 'BR-DE-4' });
			}
			if (b && !b.city) {
				add('Der Ort des Käufers (BT-52) fehlt.', '', { id: 'BR-DE-8' });
			}
			if (b && !b.post) {
				add('Die Postleitzahl des Käufers (BT-53) fehlt.', '', { id: 'BR-DE-9' });
			}
		});

	R('BR-DE-10, BR-DE-11', 'F', 'Eine Lieferanschrift nennt Ort und Postleitzahl',
		'Ort (BT-77) und Postleitzahl (BT-78) der Lieferanschrift ergänzen oder die Lieferanschrift weglassen.',
		function (d, add) {
			if (!d.shipTo) {
				return false;
			}
			if (!d.shipTo.city) {
				add('Der Ort der Lieferanschrift fehlt.', '', { id: 'BR-DE-10' });
			}
			if (!d.shipTo.post) {
				add('Die Postleitzahl der Lieferanschrift fehlt.', '', { id: 'BR-DE-11' });
			}
		});

	R('BR-DE-14', 'F', 'Jede Steuerzeile nennt den Steuersatz (BT-119)',
		'In jeder Zeile der Steueraufschlüsselung den Steuersatz angeben, bei steuerfreien Umsätzen 0.',
		function (d, add) {
			if (!d.taxes.length) {
				return false;
			}
			d.taxes.forEach(function (t, i) {
				if (!t.hasRate || t.rate === '') {
					add('Der Steuersatz fehlt.', 'Steuerzeile ' + (i + 1) + ' (Kategorie ' + t.cat + ')');
				}
			});
		});

	R('BR-DE-16', 'F', 'Der Verkäufer nennt USt-IdNr., Steuernummer oder einen Steuervertreter',
		'Die USt-IdNr. (BT-31) oder die Steuernummer (BT-32) des Verkäufers ergänzen.',
		function (d, add) {
			var codes = ' S Z E AE K G L M ';
			var used = catUses(d).some(function (u) { return codes.indexOf(' ' + u.cat + ' ') !== -1; });
			if (!used) {
				return false;
			}
			if (!(d.seller && d.seller.anyTaxId) && !d.taxRep) {
				add('Es ist weder eine USt-IdNr. noch eine Steuernummer des Verkäufers noch ein Steuervertreter angegeben.');
			}
		});

	R('BR-DE-17', 'W', 'Die Rechnungsart (BT-3) ist eine der für XRechnung üblichen',
		'Einen der Codes 380 (Rechnung), 381 (Gutschrift), 384 (Korrektur), 389 (Selbstfakturierung), 326 (Teilrechnung), ' +
		'875, 876 oder 877 (Bauleistungen) verwenden.',
		function (d, add) {
			if (!d.typeCode) {
				return false;
			}
			if (' 326 380 384 389 381 875 876 877 '.indexOf(' ' + d.typeCode + ' ') === -1) {
				add('Der Code „' + d.typeCode + '“ gehört nicht zu den für XRechnung vorgesehenen Rechnungsarten.');
			}
		});

	R('BR-DE-26', 'W', 'Eine Rechnungskorrektur (Code 384) verweist auf die ursprüngliche Rechnung',
		'Die Nummer der korrigierten Rechnung als vorausgegangene Rechnung (BG-3) angeben.',
		function (d, add) {
			if (d.typeCode !== '384') {
				return false;
			}
			if (!d.preceding.length) {
				add('Der Verweis auf die vorausgegangene Rechnung fehlt.');
			}
		});

	R('BR-DE-1', 'F', 'Die Rechnung enthält Zahlungsanweisungen (BG-16)',
		'Die Zahlungsart mit Code angeben, zum Beispiel 58 (SEPA-Überweisung) mit IBAN.',
		function (d, add) {
			if (!d.hasMeans) {
				add('Die Angaben zur Zahlung fehlen.');
			}
		});

	R('BR-DE-23 bis -25', 'F', 'Zahlungsart und Zahlungsangaben passen zusammen',
		'Zur Überweisung (30, 58) nur Kontodaten, zur Kartenzahlung (48, 54, 55) nur Kartendaten und zur Lastschrift (59) nur Lastschriftdaten angeben.',
		function (d, add) {
			var list = d.means.filter(function (m) { return /^(30|58|48|54|55|59)$/.test(m.code); });
			if (!list.length) {
				return false;
			}
			list.forEach(function (m) {
				if (m.code === '30' || m.code === '58') {
					if (!m.credit) {
						add('Zahlungsart ' + m.code + ' (Überweisung): Die Kontodaten (BG-17) fehlen.', '', { id: 'BR-DE-23-a' });
					}
					if (m.card || m.mandate) {
						add('Zahlungsart ' + m.code + ' (Überweisung): Es sind zusätzlich Karten- oder Lastschriftdaten angegeben.', '', { id: 'BR-DE-23-b' });
					}
				} else if (m.code === '59') {
					if (!m.mandate) {
						add('Zahlungsart 59 (Lastschrift): Die Lastschriftdaten (BG-19) fehlen.', '', { id: 'BR-DE-25-a' });
					}
					if (m.credit || m.card) {
						add('Zahlungsart 59 (Lastschrift): Es sind zusätzlich Überweisungs- oder Kartendaten angegeben.', '', { id: 'BR-DE-25-b' });
					}
				} else {
					if (!m.card) {
						add('Zahlungsart ' + m.code + ' (Karte): Die Kartendaten (BG-18) fehlen.', '', { id: 'BR-DE-24-a' });
					}
					if (m.credit || m.mandate) {
						add('Zahlungsart ' + m.code + ' (Karte): Es sind zusätzlich Überweisungs- oder Lastschriftdaten angegeben.', '', { id: 'BR-DE-24-b' });
					}
				}
			});
		});

	R('BR-DE-30, BR-DE-31, PEPPOL-EN16931-R061', 'F', 'Eine Lastschrift nennt Gläubiger-ID, belastetes Konto und Mandatsreferenz',
		'Gläubiger-Identifikationsnummer (BT-90), IBAN des belasteten Kontos (BT-91) und Mandatsreferenz (BT-89) ergänzen.',
		function (d, add) {
			var debitCode = d.means.some(function (m) { return m.code === '49' || m.code === '59'; });
			if (!d.directDebit && !debitCode) {
				return false;
			}
			if (d.directDebit && !d.creditorId) {
				add('Die Gläubiger-Identifikationsnummer fehlt.', '', { id: 'BR-DE-30' });
			}
			if (d.directDebit && !d.debited) {
				add('Die IBAN des belasteten Kontos fehlt.', '', { id: 'BR-DE-31' });
			}
			if (debitCode && !d.mandateId) {
				add('Die Mandatsreferenz fehlt.', '', { id: 'PEPPOL-EN16931-R061' });
			}
		});

	R('BR-DE-19, BR-DE-20', 'W', 'IBAN bei SEPA-Zahlungen ist gültig',
		'Die IBAN in Großbuchstaben angeben und auf Tippfehler prüfen.',
		function (d, add) {
			var seen = false;
			d.means.forEach(function (m) {
				if (m.code === '58') {
					seen = true;
					var iban = m.accounts.length ? m.accounts[0].iban : '';
					if (!ibanOk(iban)) {
						add('„' + iban + '“ ist keine gültige IBAN.','Konto des Zahlungsempfängers', { id: 'BR-DE-19' });
					}
				} else if (m.code === '59') {
					seen = true;
					if (!ibanOk(m.debited)) {
						add('„' + m.debited + '“ ist keine gültige IBAN.', 'Belastetes Konto', { id: 'BR-DE-20' });
					}
				}
			});
			return seen ? undefined : false;
		});

	R('BR-DE-18', 'F', 'Skonto-Angaben in den Zahlungsbedingungen haben das vorgeschriebene Format',
		'Skonto als eigene Zeile schreiben, exakt in der Form #SKONTO#TAGE=14#PROZENT=2.00# (Großbuchstaben, Punkt als Dezimalzeichen, ' +
		'zwei Nachkommastellen) und danach einen Zeilenumbruch setzen.',
		function (d, add) {
			if (d.terms === null) {
				return false;
			}
			var lines = d.terms.split(/\r?\n/).filter(function (l) { return norm(l).charAt(0) === '#'; });
			if (!lines.length) {
				return false;
			}
			var re = /^#(SKONTO)#TAGE=([0-9]+#PROZENT=[0-9]+\.[0-9]{2})(#BASISBETRAG=-?[0-9]+\.[0-9]{2})?#$/;
			var parts = d.terms.split(/#.+#/);
			var endOk = /^\s*\n/.test(parts[parts.length - 1]);
			lines.forEach(function (l) {
				if (!re.test(norm(l))) {
					add('Die Zeile „' + norm(l) + '“ entspricht nicht dem Format für Skonto-Angaben.');
				}
			});
			if (!endOk) {
				add('Nach der letzten Skonto-Zeile fehlt der Zeilenumbruch.');
			}
		});

	R('BR-DE-22', 'F', 'Dateinamen eingebetteter Anhänge sind eindeutig',
		'Jedem eingebetteten Anhang einen eigenen Dateinamen geben.',
		function (d, add) {
			var names = d.attachments.map(function (a) { return a.filename; }).filter(function (f) { return f !== null; });
			if (!names.length) {
				return false;
			}
			names.forEach(function (f, i) {
				if (names.indexOf(f) < i) {
					add('Der Dateiname „' + f + '“ kommt mehrfach vor.');
				}
			});
		});

	R('BR-TMP-2', 'F', 'Externe Anhänge verweisen auf eine vollständige Adresse (BT-124)',
		'Eine absolute Adresse mit Schema angeben, zum Beispiel https://…',
		function (d, add) {
			var list = d.attachments.filter(function (a) { return a.hasUri; });
			if (!list.length) {
				return false;
			}
			list.forEach(function (a) {
				if (!/^([a-zA-Z])([a-zA-Z0-9+.-])+:.*/.test(a.uri)) {
					add('„' + a.uri + '“ ist keine absolute Adresse mit Schema.', 'Anhang ' + a.id);
				}
			});
		});

	R('PEPPOL-EN16931-R110, -R111', 'F', 'Zeiträume der Positionen liegen im Abrechnungszeitraum der Rechnung',
		'Den Zeitraum der Position oder den Abrechnungszeitraum der Rechnung anpassen, sodass die Position darin liegt.',
		function (d, add) {
			var p = d.period;
			var lines = d.lines.filter(function (l) { return l.period; });
			if (!p || !lines.length) {
				return false;
			}
			lines.forEach(function (l) {
				if (p.start && l.period.start && l.period.start < p.start) {
					add('Der Zeitraum der Position beginnt am ' + deDate(l.period.start) + ', der Abrechnungszeitraum der Rechnung erst am ' + deDate(p.start) + '.', l.where, { id: 'PEPPOL-EN16931-R110' });
				}
				if (p.end && l.period.end && l.period.end > p.end) {
					add('Der Zeitraum der Position endet am ' + deDate(l.period.end) + ', der Abrechnungszeitraum der Rechnung schon am ' + deDate(p.end) + '.', l.where, { id: 'PEPPOL-EN16931-R111' });
				}
			});
		});

	R('PEPPOL-EN16931-R040 bis -R043', 'F', 'Prozentuale Nachlässe und Zuschläge sind in sich stimmig',
		'Prozentsatz und Grundbetrag immer gemeinsam angeben. Der Betrag muss dem Grundbetrag mal Prozentsatz entsprechen.',
		function (d, add) {
			var list = allAllowances(d);
			if (!list.length) {
				return false;
			}
			list.forEach(function (a) {
				if (a.ind !== 'true' && a.ind !== 'false') {
					add('Das Kennzeichen Nachlass/Zuschlag muss „true“ oder „false“ lauten, angegeben ist „' + a.ind + '“.', a.where, { id: 'PEPPOL-EN16931-R043' });
				}
				if (a.hasPercent && !a.hasBase) {
					add('Ein Prozentsatz ist angegeben, der Grundbetrag fehlt.', a.where, { id: 'PEPPOL-EN16931-R041' });
				} else if (!a.hasPercent && a.hasBase) {
					add('Ein Grundbetrag ist angegeben, der Prozentsatz fehlt.', a.where, { id: 'PEPPOL-EN16931-R042' });
				} else if (a.hasPercent && a.hasBase && isNum(a.base) && isNum(a.percent)) {
					var want = n(a.base) * n(a.percent) / 100;
					if (Math.abs((n(a.amount) || 0) - want) > 0.02 + 1e-9) {
						add('Der Betrag ' + amt(a.amount) + ' passt nicht zu ' + amt(a.base) + ' × ' + a.percent + ' % = ' + amt(want) + '.', a.where, { id: 'PEPPOL-EN16931-R040' });
					}
				}
			});
		});

	R('PEPPOL-EN16931-R120', 'W', 'Nettobetrag der Position = Menge × Preis + Zuschläge − Nachlässe',
		'Den Nettobetrag der Position neu berechnen. Abweichungen entstehen oft durch einen gerundeten Einzelpreis; ' +
		'dann den Preis mit mehr Nachkommastellen angeben.',
		function (d, add) {
			if (!d.lines.length) {
				return false;
			}
			d.lines.forEach(function (l) {
				if (!isNum(l.net) || !isNum(l.qty) || !isNum(l.price)) {
					return;
				}
				var base = l.hasBaseQty && isNum(l.baseQty) && n(l.baseQty) !== 0 ? n(l.baseQty) : 1;
				var want = n(l.qty) * (n(l.price) / base);
				l.allowances.forEach(function (a) {
					want += (a.charge ? 1 : -1) * (n(a.amount) || 0);
				});
				if (Math.abs(n(l.net) - want) > 0.02 + 1e-9) {
					add('Angegeben sind ' + amt(l.net) + ', aus Menge ' + l.qty + ' × Preis ' + l.price +
						(base !== 1 ? ' je ' + l.baseQty : '') + (l.allowances.length ? ' mit Nachlässen/Zuschlägen' : '') + ' ergeben sich ' + amt(want) + '.', l.where);
				}
			});
		});

	R('PEPPOL-EN16931-R121', 'F', 'Die Preisbezugsmenge (BT-149) ist größer als 0',
		'Eine positive Bezugsmenge angeben oder die Angabe weglassen (dann gilt 1).',
		function (d, add) {
			var list = d.lines.filter(function (l) { return l.hasBaseQty; });
			if (!list.length) {
				return false;
			}
			list.forEach(function (l) {
				if (!(n(l.baseQty) > 0)) {
					add('Die Preisbezugsmenge ist „' + l.baseQty + '“.', l.where);
				}
			});
		});

	R('BR-DE-TMP-32', 'H', 'Liefer- oder Leistungsdatum ist angegeben',
		'Das Lieferdatum (BT-72), einen Abrechnungszeitraum (BG-14) oder in jeder Position einen Zeitraum angeben. ' +
		'Das Umsatzsteuerrecht verlangt den Zeitpunkt der Leistung auf der Rechnung.',
		function (d, add) {
			var everyLine = d.lines.length > 0 && d.lines.every(function (l) { return l.period; });
			if (!d.deliveryDate && !d.period && !everyLine) {
				add('Es ist weder ein Lieferdatum noch ein Abrechnungs- oder Leistungszeitraum angegeben.');
			}
		});

	/* ---- Regeln ausführen ---- */

	var ORDER = { F: 0, W: 1, H: 2 };

	function check(d) {
		var results = [];
		var findings = [];
		RULES.forEach(function (rule) {
			var res = { rule: rule, status: 'ok', issues: [] };
			if (rule.xr && !d.isXr) {
				res.status = 'skip';
			} else {
				var out;
				try {
					out = rule.fn(d, function (text, where, o) {
						o = o || {};
						res.issues.push({ id: o.id || rule.id, level: o.level || rule.level, text: text, where: where || '', rule: rule });
					});
				} catch (e) {
					out = false;
				}
				if (out === false && !res.issues.length) {
					res.status = 'na';
				} else if (res.issues.length) {
					res.status = res.issues.reduce(function (a, i) { return ORDER[i.level] < ORDER[a] ? i.level : a; }, 'H');
				}
			}
			results.push(res);
			findings = findings.concat(res.issues);
		});
		findings.sort(function (a, b) { return ORDER[a.level] - ORDER[b.level]; });
		var count = { F: 0, W: 0, H: 0 };
		findings.forEach(function (f) { count[f.level]++; });
		return {
			results: results, findings: findings, count: count,
			checked: results.filter(function (r) { return r.status !== 'skip' && r.status !== 'na'; }).length,
			passed: results.filter(function (r) { return r.status === 'ok'; }).length,
			total: RULES.length
		};
	}

	/* ------------------------------------------------------------------ *
	 * 4. Angaben zur Datei und Gesamtergebnis
	 * ------------------------------------------------------------------ */

	function profileName(d) {
		var c = d.customization;
		if (!c) {
			return 'nicht angegeben';
		}
		if (/xrechnung_3\.0/.test(c)) {
			return /extension/.test(c) ? 'XRechnung 3.0 mit Extension' : 'XRechnung 3.0';
		}
		if (/xrechnung/i.test(c)) {
			return 'XRechnung (andere Version)';
		}
		if (/peppol\.eu:2017:poacc:billing:3\.0/.test(c)) {
			return 'Peppol BIS Billing 3.0';
		}
		if (/factur-x\.eu:1p0:extended|:extended$/i.test(c)) {
			return 'ZUGFeRD/Factur-X, Profil EXTENDED';
		}
		if (/factur-x\.eu:1p0:basicwl/i.test(c)) {
			return 'ZUGFeRD/Factur-X, Profil BASIC WL';
		}
		if (/factur-x\.eu:1p0:basic/i.test(c)) {
			return 'ZUGFeRD/Factur-X, Profil BASIC';
		}
		if (/factur-x\.eu:1p0:minimum/i.test(c)) {
			return 'ZUGFeRD/Factur-X, Profil MINIMUM';
		}
		if (c === 'urn:cen.eu:en16931:2017') {
			return 'EN 16931 (zum Beispiel ZUGFeRD/Factur-X, Profil EN 16931)';
		}
		return 'unbekannt';
	}

	function buildReport(d, meta) {
		var res = check(d);
		var c = res.count;
		var verdict;
		var tone;
		function pl(k, one, many) {
			return k + ' ' + (k === 1 ? one : many);
		}
		if (c.F) {
			tone = 'F';
			verdict = pl(c.F, 'Fehler', 'Fehler') + ' gefunden';
		} else if (c.W) {
			tone = 'W';
			verdict = 'Keine Fehler, ' + pl(c.W, 'Warnung', 'Warnungen');
		} else {
			tone = 'OK';
			verdict = 'Keine Fehler gefunden';
		}
		var sub = [];
		if (c.F && c.W) {
			sub.push(pl(c.W, 'Warnung', 'Warnungen'));
		}
		if (c.H) {
			sub.push(pl(c.H, 'Hinweis', 'Hinweise'));
		}
		var explain = c.F
			? 'Die Rechnung verstößt gegen Regeln, die als Fehler gelten. Empfänger und Portale lehnen solche Rechnungen in der Regel ab.'
			: (c.W ? 'Die geprüften Pflichtregeln sind eingehalten. Die Warnungen sollten trotzdem behoben werden.'
				: 'Alle hier geprüften Regeln sind eingehalten.');

		var notes = [];
		if (!d.isXr) {
			notes.push('Die Datei weist sich nicht als XRechnung aus (Profil: ' + profileName(d) + '). Geprüft wurden deshalb nur die Regeln der ' +
				'EN 16931, nicht die zusätzlichen deutschen Regeln der XRechnung.');
		}
		if (/minimum|basicwl/i.test(d.customization)) {
			notes.push('Die Profile MINIMUM und BASIC WL enthalten keine Rechnungspositionen und gelten in Deutschland nicht als ' +
				'vollwertige E-Rechnung. Ein Teil der Fehler ergibt sich allein aus dem Profil.');
		}
		if (meta.embedded) {
			notes.push('Geprüft wurde die in der PDF-Datei eingebettete XML-Datei „' + meta.embedded + '“. Ob die PDF-Datei selbst dem Format ' +
				'PDF/A-3 entspricht und ob ihr sichtbarer Inhalt zu den XML-Daten passt, wurde nicht geprüft.');
		}

		var sellerName = d.seller ? d.seller.name : '';
		var buyerName = d.buyer ? d.buyer.name : '';
		var facts = [
			['Datei', meta.fileName + (meta.size ? ' (' + Math.max(1, Math.round(meta.size / 1024)) + ' KB)' : '')],
			['SHA-256', meta.hash],
			['Format', (d.syntax === 'UBL' ? 'UBL 2.1 (' + d.rootName + ')' : 'UN/CEFACT CII') + (meta.embedded ? ', eingebettet in PDF' : '')],
			['Profil', profileName(d)],
			['Kennung (BT-24)', d.customization],
			['Rechnungsnummer', d.number],
			['Rechnungsdatum', deDate(d.issueDate)],
			['Verkäufer', sellerName],
			['Käufer', buyerName],
			['Zahlbetrag', d.tot.payable.v && isNum(d.tot.payable.v) ? amt(d.tot.payable.v) + ' ' + d.currency : d.tot.payable.v],
			['Geprüft am', meta.created],
			['Regelwerk', RULESET + ' (Auswahl von ' + res.total + ' Regelgruppen)']
		].filter(function (f) { return f[1]; });

		return {
			d: d, res: res, tone: tone, verdict: verdict, sub: sub.join(', '), explain: explain, notes: notes, facts: facts, meta: meta,
			scope: 'Geprüft wurden ' + res.checked + ' Regelgruppen, die auf diese Rechnung zutreffen: Pflichtangaben, Rechenregeln, ' +
				'Steuerkategorien und Codelisten der EN 16931' + (d.isXr ? ' sowie die deutschen Regeln der XRechnung 3.0' : '') + '. ' +
				'Nicht geprüft wurden das XML-Schema (Reihenfolge und Vollständigkeit aller Elemente), selten genutzte Regeln und ' +
				'Erweiterungen (Extension). Ein Protokoll ohne Fehler ist deshalb ein gutes Zeichen, aber keine Garantie und kein ' +
				'Ersatz für die Prüfung mit dem offiziellen Validator der KoSIT. Das Protokoll ist keine Steuer- oder Rechtsberatung.'
		};
	}

	var LEVEL_NAME = { F: 'Fehler', W: 'Warnung', H: 'Hinweis' };
	var LEVEL_PLURAL = { F: 'Fehler', W: 'Warnungen', H: 'Hinweise' };
	var STATUS_NAME = { ok: 'bestanden', F: 'Fehler', W: 'Warnung', H: 'Hinweis', na: 'nicht anwendbar', skip: 'nicht geprüft' };

	/* ------------------------------------------------------------------ *
	 * 5. Prüfprotokoll als PDF
	 * ------------------------------------------------------------------ */

	var INK = '#1a1a1a';
	var GRAY = '#606a73';
	var LIGHT = '#8a939b';
	var RULE = '#c8d0d8';
	var FILL = '#edf1f5';
	var ACCENT = '#075985';
	var TONE = {
		F: { ink: '#a3261b', fill: '#fdecea' },
		W: { ink: '#8a5a00', fill: '#fff4d6' },
		H: { ink: '#075985', fill: '#eaf4fb' },
		OK: { ink: '#1b6e3c', fill: '#e7f6ec' }
	};

	function layoutReport(rep) {
		var L = 20;
		var Rt = 190;
		var W = Rt - L;
		var LIMIT = 276;
		var cv = new V.Canvas();
		var y = 0;

		function c(s) {
			return V.clean(s);
		}

		function newPage() {
			cv.addPage();
			y = 22;
		}

		function ensure(h) {
			if (y + h > LIMIT) {
				newPage();
			}
		}

		function para(str, o) {
			o = o || {};
			var size = o.size || 8.5;
			var step = o.step || size * 0.46;
			var x = o.x || L;
			V.wrap(c(str), (o.w || Rt - x), size, !!o.bold).forEach(function (l) {
				ensure(step);
				cv.text(x, y, l, { size: size, bold: !!o.bold, color: o.color || INK });
				y += step;
			});
		}

		function heading(str, color) {
			ensure(16);
			y += 3;
			cv.text(L, y, c(str), { size: 11, bold: true, color: color || ACCENT });
			cv.line(L, y + 1.8, Rt, y + 1.8, 0.2, RULE);
			y += 7.5;
		}

		newPage();

		/* Kopf */
		cv.text(L, y, 'Prüfprotokoll E-Rechnung', { size: 17, bold: true, color: ACCENT });
		y += 6;
		cv.text(L, y, c('erstellt am ' + rep.meta.created + ' mit dem E-Rechnung-Prüfer' + (rep.meta.site ? ' auf ' + rep.meta.site : '')),
			{ size: 8, color: GRAY });
		y += 7;

		/* Ergebnis */
		var tone = TONE[rep.tone];
		var exp = V.wrap(c(rep.explain), W - 10, 8.5, false);
		var boxH = 13 + exp.length * 3.9 + (rep.sub ? 4.4 : 0);
		cv.rect(L, y, W, boxH, tone.fill);
		cv.rect(L, y, 1.4, boxH, tone.ink);
		var by = y + 7.5;
		cv.text(L + 5, by, c('Ergebnis: ' + rep.verdict), { size: 13, bold: true, color: tone.ink });
		by += 5.5;
		if (rep.sub) {
			cv.text(L + 5, by, c('außerdem ' + rep.sub), { size: 8.5, bold: true, color: tone.ink });
			by += 4.4;
		}
		exp.forEach(function (l) {
			cv.text(L + 5, by, l, { size: 8.5 });
			by += 3.9;
		});
		y += boxH + 5;

		/* Datei */
		heading('Geprüfte Datei');
		rep.facts.forEach(function (f) {
			var lines = V.wrap(c(f[1]), Rt - 58, 8.5, false);
			lines.forEach(function (l, i) {
				ensure(4.2);
				if (i === 0) {
					cv.text(L, y, c(f[0]), { size: 8, color: GRAY });
				}
				cv.text(58, y, l, { size: 8.5 });
				y += 4.2;
			});
		});
		y += 2;
		rep.notes.forEach(function (nt) {
			para(nt, { size: 8.5, color: GRAY });
			y += 1.5;
		});

		/* Befunde */
		['F', 'W', 'H'].forEach(function (lv) {
			var list = rep.res.findings.filter(function (f) { return f.level === lv; });
			if (!list.length) {
				return;
			}
			heading(LEVEL_PLURAL[lv] + ' (' + list.length + ')', TONE[lv].ink);
			list.forEach(function (f, i) {
				var head = V.wrap(c((i + 1) + '. Regel: ' + f.rule.title), W - 4, 9, true);
				ensure(head.length * 4.2 + 9);
				cv.rect(L, y - 3.1, 1, head.length * 4.2, TONE[lv].ink);
				head.forEach(function (l) {
					cv.text(L + 3, y, l, { size: 9, bold: true });
					y += 4.2;
				});
				para('Regel ' + f.id + (f.rule.own ? ' (Zusatzprüfung)' : '') + (f.where ? '  ·  Stelle: ' + f.where : ''), { x: L + 3, size: 7.5, color: GRAY, step: 3.6 });
				para(f.text, { x: L + 3 });
				para('Abhilfe: ' + f.rule.fix, { x: L + 3, color: GRAY });
				y += 2.6;
			});
		});
		if (!rep.res.findings.length) {
			heading('Befunde');
			para('Keine Fehler, Warnungen oder Hinweise.');
		}

		/* Prüfumfang */
		heading('Prüfumfang und Grenzen');
		para(rep.scope);

		/* Regelliste */
		heading('Alle Regeln im Überblick');
		var colId = L;
		var colTitle = L + 46;
		var colRes = Rt;
		function tableHead() {
			cv.rect(L, y - 3.6, W, 5.4, FILL);
			cv.text(colId + 1, y, 'Regel', { size: 7.5, bold: true });
			cv.text(colTitle, y, 'Inhalt', { size: 7.5, bold: true });
			cv.text(colRes - 1, y, 'Ergebnis', { size: 7.5, bold: true, align: 'right' });
			y += 5.2;
		}
		tableHead();
		rep.res.results.forEach(function (r) {
			var idLines = V.wrap(c(r.rule.id), 44, 7, false);
			var tLines = V.wrap(c(r.rule.title), colRes - colTitle - 26, 7.5, false);
			var rows = Math.max(idLines.length, tLines.length);
			if (y + rows * 3.4 > LIMIT) {
				newPage();
				tableHead();
			}
			var st = r.status;
			var col = TONE[st] ? TONE[st].ink : (st === 'ok' ? TONE.OK.ink : LIGHT);
			idLines.forEach(function (l, i) {
				cv.text(colId + 1, y + i * 3.4, l, { size: 7, color: GRAY });
			});
			tLines.forEach(function (l, i) {
				cv.text(colTitle, y + i * 3.4, l, { size: 7.5, color: st === 'na' || st === 'skip' ? LIGHT : INK });
			});
			cv.text(colRes - 1, y, STATUS_NAME[st] + (r.issues.length > 1 ? ' (' + r.issues.length + ')' : ''),
				{ size: 7.5, bold: st !== 'ok' && st !== 'na' && st !== 'skip', color: col, align: 'right' });
			y += rows * 3.4 + 1;
			cv.line(L, y - 2.6, Rt, y - 2.6, 0.1, RULE);
		});

		/* Fußzeilen */
		var total = cv.pages.length;
		var foot = V.fit(c('Prüfprotokoll · ' + rep.meta.fileName + (rep.d.number ? ' · Rechnung ' + rep.d.number : '')), 130, 6.5, false);
		cv.pages.forEach(function (page, idx) {
			cv.line(L, 283, Rt, 283, 0.2, LIGHT, page);
			cv.text(L, 287, foot, { size: 6.5, color: GRAY }, page);
			cv.text(Rt, 287, 'Seite ' + (idx + 1) + ' von ' + total, { size: 6.5, color: GRAY, align: 'right' }, page);
			cv.text(L, 290.4, c('Automatische Prüfung im Browser, ohne Gewähr. Maßgeblich ist die Prüfung durch den Rechnungsempfänger.'),
				{ size: 6, color: LIGHT }, page);
		});

		return { pages: cv.pages, title: c('Prüfprotokoll ' + (rep.d.number || rep.meta.fileName)) };
	}

	/* ------------------------------------------------------------------ *
	 * 6. Oberfläche
	 * ------------------------------------------------------------------ */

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

	function renderReport(box, rep) {
		box.textContent = '';

		var verdict = el('div', 'fpr-xrp-verdict fpr-xrp-tone-' + rep.tone);
		verdict.appendChild(el('p', 'fpr-xrp-verdict-title', rep.verdict));
		if (rep.sub) {
			verdict.appendChild(el('p', 'fpr-xrp-verdict-sub', 'außerdem ' + rep.sub));
		}
		verdict.appendChild(el('p', 'fpr-xrp-verdict-text', rep.explain));
		box.appendChild(verdict);

		rep.notes.forEach(function (nt) {
			box.appendChild(el('p', 'fpr-xrp-note', nt));
		});

		var facts = el('dl', 'fpr-xrp-facts');
		rep.facts.forEach(function (f) {
			facts.appendChild(el('dt', '', f[0]));
			facts.appendChild(el('dd', f[0] === 'SHA-256' || f[0] === 'Kennung (BT-24)' ? 'fpr-xrp-mono' : '', f[1]));
		});
		box.appendChild(facts);

		['F', 'W', 'H'].forEach(function (lv) {
			var list = rep.res.findings.filter(function (f) { return f.level === lv; });
			if (!list.length) {
				return;
			}
			box.appendChild(el('h3', 'fpr-xrp-h fpr-xrp-h-' + lv, LEVEL_PLURAL[lv] + ' (' + list.length + ')'));
			var ol = el('ol', 'fpr-xrp-list');
			list.forEach(function (f) {
				var li = el('li', 'fpr-xrp-item fpr-xrp-tone-' + lv);
				li.appendChild(el('p', 'fpr-xrp-item-title', 'Regel: ' + f.rule.title));
				var metaLine = el('p', 'fpr-xrp-item-meta');
				metaLine.appendChild(el('span', 'fpr-xrp-badge', f.id));
				if (f.rule.own) {
					metaLine.appendChild(el('span', '', 'Zusatzprüfung'));
				}
				if (f.where) {
					metaLine.appendChild(el('span', '', 'Stelle: ' + f.where));
				}
				li.appendChild(metaLine);
				li.appendChild(el('p', 'fpr-xrp-item-text', f.text));
				var fix = el('p', 'fpr-xrp-item-fix');
				fix.appendChild(el('strong', '', 'Abhilfe: '));
				fix.appendChild(document.createTextNode(f.rule.fix));
				li.appendChild(fix);
				ol.appendChild(li);
			});
			box.appendChild(ol);
		});

		box.appendChild(el('h3', 'fpr-xrp-h', 'Prüfumfang und Grenzen'));
		box.appendChild(el('p', 'fpr-xrp-scope', rep.scope));

		var det = el('details', 'fpr-xrp-details');
		det.appendChild(el('summary', '', 'Alle ' + rep.res.total + ' Regelgruppen im Überblick (' + rep.res.passed + ' bestanden)'));
		var wrapDiv = el('div', 'fpr-xrp-tablewrap');
		var table = el('table', 'fpr-xrp-table');
		var thead = el('thead');
		var hr = el('tr');
		['Regel', 'Inhalt', 'Ergebnis'].forEach(function (h) {
			var th = el('th', '', h);
			th.scope = 'col';
			hr.appendChild(th);
		});
		thead.appendChild(hr);
		table.appendChild(thead);
		var tbody = el('tbody');
		rep.res.results.forEach(function (r) {
			var tr = el('tr', 'fpr-xrp-st-' + r.status);
			tr.appendChild(el('td', 'fpr-xrp-mono', r.rule.id));
			tr.appendChild(el('td', '', r.rule.title));
			tr.appendChild(el('td', 'fpr-xrp-st', STATUS_NAME[r.status] + (r.issues.length > 1 ? ' (' + r.issues.length + ')' : '')));
			tbody.appendChild(tr);
		});
		table.appendChild(tbody);
		wrapDiv.appendChild(table);
		det.appendChild(wrapDiv);
		box.appendChild(det);
	}

	function initChecker(root) {
		if (root.getAttribute('data-ready')) {
			return;
		}
		root.setAttribute('data-ready', '1');
		root.textContent = '';

		var sampleUrl = root.getAttribute('data-sample') || '';
		var badUrl = root.getAttribute('data-sample-bad') || '';
		var site = root.getAttribute('data-site') || '';
		var current = null;

		var drop = el('div', 'fpr-xrv-drop');
		var input = el('input');
		input.type = 'file';
		input.accept = '.xml,.pdf,text/xml,application/xml,application/pdf';
		input.className = 'fpr-xrv-input';
		input.id = 'fpr-xrp-file-' + Math.random().toString(36).slice(2, 8);

		drop.appendChild(el('p', 'fpr-xrv-drop-title', 'XRechnung (XML) oder ZUGFeRD-PDF zum Prüfen hier ablegen'));
		var pick = el('label', 'fpr-xrv-btn fpr-xrv-btn-primary', 'Datei auswählen');
		pick.setAttribute('for', input.id);
		drop.appendChild(pick);

		function sampleLink(url, label, name) {
			var b = el('button', 'fpr-xrv-link', label);
			b.type = 'button';
			b.addEventListener('click', function () {
				setBusy(true);
				fetch(url).then(function (r) {
					if (!r.ok) {
						throw new Error('Die Beispielrechnung konnte nicht geladen werden.');
					}
					return r.arrayBuffer();
				}).then(function (buf) {
					return show(buf, name);
				}).catch(fail);
			});
			return b;
		}
		if (sampleUrl || badUrl) {
			var samples = el('div', 'fpr-xrp-samples');
			if (sampleUrl) {
				samples.appendChild(sampleLink(sampleUrl, 'Beispielrechnung prüfen', 'beispiel-xrechnung.xml'));
			}
			if (badUrl) {
				samples.appendChild(sampleLink(badUrl, 'Beispiel mit Fehlern prüfen', 'beispiel-fehlerhaft.xml'));
			}
			drop.appendChild(samples);
		}
		drop.appendChild(el('p', 'fpr-xrv-privacy',
			'Die Datei bleibt auf diesem Gerät: Sie wird nur im Browser geprüft und nicht hochgeladen.'));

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
		var btnSave = el('button', 'fpr-xrv-btn fpr-xrv-btn-primary', 'Prüfprotokoll speichern (PDF)');
		var btnOpen = el('button', 'fpr-xrv-btn', 'Protokoll öffnen');
		var btnOther = el('label', 'fpr-xrv-btn', 'Andere Datei');
		btnSave.type = 'button';
		btnOpen.type = 'button';
		btnOther.setAttribute('for', input.id);
		actions.appendChild(btnSave);
		actions.appendChild(btnOpen);
		actions.appendChild(btnOther);
		bar.appendChild(barInfo);
		bar.appendChild(actions);
		var report = el('div', 'fpr-xrp-report');
		result.appendChild(bar);
		result.appendChild(report);

		root.appendChild(input);
		root.appendChild(drop);
		root.appendChild(msg);
		root.appendChild(result);

		function setBusy(on) {
			root.classList.toggle('fpr-xrv-busy', !!on);
		}

		function fail(err) {
			setBusy(false);
			msg.textContent = (err && err.message) || 'Die Datei konnte nicht geprüft werden.';
			msg.hidden = false;
		}

		function show(buffer, fileName) {
			msg.hidden = true;
			var size = buffer.byteLength;
			if (V.isPdf(buffer)) {
				return V.extractInvoiceXml(buffer).then(function (found) {
					return showXml(found.buffer, fileName, found.name, size);
				});
			}
			return Promise.resolve().then(function () {
				return showXml(buffer, fileName, '', size);
			});
		}

		function showXml(buffer, fileName, embedded, size) {
			var d = parse(V.decodeXml(buffer));
			return V.sha256(buffer).then(function (hash) {
				var rep = buildReport(d, {
					fileName: fileName, embedded: embedded, size: size, hash: hash, created: V.nowText(), site: site
				});
				var base = (d.number || fileName.replace(/\.(xml|pdf)$/i, '') || 'rechnung')
					.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'rechnung';
				current = { rep: rep, name: 'pruefprotokoll-' + base + '.pdf' };
				renderReport(report, rep);
				barTitle.textContent = 'Prüfergebnis: ' + rep.verdict;
				barFile.textContent = fileName + ' · ' + profileName(d) + ' · ' + d.syntax;
				result.hidden = false;
				root.classList.add('fpr-xrv-loaded');
				setBusy(false);
			});
		}

		function loadFile(file) {
			if (!file) {
				return;
			}
			if (file.size > V.maxBytes) {
				fail(new Error('Die Datei ist zu groß (mehr als 20 MB).'));
				return;
			}
			setBusy(true);
			file.arrayBuffer().then(function (buf) {
				return show(buf, file.name);
			}).catch(fail);
		}

		function pdf() {
			if (!window.jspdf || !window.jspdf.jsPDF) {
				fail(new Error('Die PDF-Bibliothek wurde nicht geladen. Bitte die Seite neu laden.'));
				return null;
			}
			var doc = V.renderPdf(layoutReport(current.rep));
			doc.setProperties({ creator: 'E-Rechnung-Prüfer' });
			return doc;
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
			var doc = current && pdf();
			if (doc) {
				doc.save(current.name);
			}
		});
		btnOpen.addEventListener('click', function () {
			var doc = current && pdf();
			if (doc && !window.open(doc.output('bloburl'), '_blank')) {
				doc.save(current.name);
			}
		});

		// Für Tests und eigene Einbindungen.
		root.fprXrpLoad = loadFile;
		root.fprXrpShow = function (buffer, name) {
			setBusy(true);
			return show(buffer, name).catch(function (e) {
				fail(e);
				throw e;
			});
		};
		root.fprXrpReport = function () {
			return current ? current.rep : null;
		};
		root.fprXrpPdf = function () {
			return current ? pdf() : null;
		};
	}

	function initAll() {
		Array.prototype.forEach.call(document.querySelectorAll('.fpr-xrp'), initChecker);
	}

	window.FprXrp = { parse: parse, check: check, buildReport: buildReport, layoutReport: layoutReport, rules: RULES };

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', initAll);
	} else {
		initAll();
	}
})();
