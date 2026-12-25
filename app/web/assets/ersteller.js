/*!
 * FPR E-Rechnung-Ersteller
 * Erzeugt aus einem Formular eine XRechnung 3.0 als XML-Datei, wahlweise in UBL 2.1 oder UN/CEFACT CII.
 * Alle Eingaben bleiben im Browser; Vorschau und PDF kommen aus dem XRechnung Viewer.
 */
(function () {
	'use strict';

	var CUSTOMIZATION = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
	var PROFILE = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';
	var SMALL_BUSINESS_REASON = 'Kein Ausweis von Umsatzsteuer, da Kleinunternehmer gem\u00E4\u00DF \u00A7 19 UStG';

	var UNITS = [
		['C62', 'St\u00FCck'], ['HUR', 'Stunde'], ['DAY', 'Tag'], ['MON', 'Monat'], ['LS', 'pauschal'],
		['KGM', 'kg'], ['MTR', 'm'], ['MTK', 'm\u00B2'], ['LTR', 'Liter'], ['KMT', 'km']
	];
	var COUNTRIES = [
		['DE', 'Deutschland'], ['AT', '\u00D6sterreich'], ['CH', 'Schweiz'], ['BE', 'Belgien'], ['DK', 'D\u00E4nemark'],
		['FR', 'Frankreich'], ['IT', 'Italien'], ['LU', 'Luxemburg'], ['NL', 'Niederlande'], ['PL', 'Polen'],
		['ES', 'Spanien'], ['CZ', 'Tschechien'], ['GB', 'Vereinigtes K\u00F6nigreich'], ['US', 'USA']
	];
	var RATES = ['19', '7'];

	/* ------------------------------------------------------------------ *
	 * Rechnen ohne Gleitkommazahlen
	 * ------------------------------------------------------------------ */

	// "1.234,56" oder "1234.56" -> ganze Zahl mit `scale` Nachkommastellen, sonst null.
	function toScaled(text, scale) {
		var s = String(text).trim().replace(/\s+/g, '');
		if (s.indexOf(',') !== -1) {
			s = s.replace(/\./g, '').replace(',', '.');
		}
		var m = /^(\d+)(?:\.(\d*))?$/.exec(s);
		if (!m) {
			return null;
		}
		var frac = m[2] || '';
		if (frac.length > scale) {
			if (/[^0]/.test(frac.slice(scale))) {
				return null;
			}
			frac = frac.slice(0, scale);
		}
		while (frac.length < scale) {
			frac += '0';
		}
		return BigInt(m[1] + frac);
	}

	function roundDiv(n, d) {
		return (n * 2n + d) / (d * 2n);
	}

	function fromScaled(n, scale, minDec) {
		var s = n.toString();
		while (s.length <= scale) {
			s = '0' + s;
		}
		var int = s.slice(0, s.length - scale);
		var frac = s.slice(s.length - scale);
		while (frac.length > minDec && frac.charAt(frac.length - 1) === '0') {
			frac = frac.slice(0, -1);
		}
		return int + (frac ? '.' + frac : '');
	}

	function cents(n) {
		return fromScaled(n, 2, 2);
	}

	function ibanValid(iban) {
		var s = iban.replace(/\s+/g, '').toUpperCase();
		if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) {
			return false;
		}
		var moved = s.slice(4) + s.slice(0, 4);
		var digits = '';
		for (var i = 0; i < moved.length; i++) {
			var c = moved.charCodeAt(i);
			digits += c >= 65 ? String(c - 55) : moved.charAt(i);
		}
		return BigInt(digits) % 97n === 1n;
	}

	/* ------------------------------------------------------------------ *
	 * XML schreiben
	 * ------------------------------------------------------------------ */

	function esc(s) {
		return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
			.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
	}

	function Xml() {
		this.out = [];
		this.depth = 0;
	}
	Xml.prototype.pad = function () {
		return new Array(this.depth + 1).join('  ');
	};
	Xml.prototype.attrs = function (a) {
		var s = '';
		Object.keys(a || {}).forEach(function (k) {
			s += ' ' + k + '="' + esc(a[k]) + '"';
		});
		return s;
	};
	// Element mit Textinhalt; leere Werte werden ausgelassen.
	Xml.prototype.leaf = function (name, value, a) {
		if (value === '' || value === null || value === undefined) {
			return this;
		}
		this.out.push(this.pad() + '<' + name + this.attrs(a) + '>' + esc(value) + '</' + name + '>');
		return this;
	};
	Xml.prototype.open = function (name, a) {
		this.out.push(this.pad() + '<' + name + this.attrs(a) + '>');
		this.depth++;
		return this;
	};
	Xml.prototype.close = function (name) {
		this.depth--;
		this.out.push(this.pad() + '</' + name + '>');
		return this;
	};

	function taxCategory(x, name, d, rate) {
		x.open(name);
		x.leaf('cbc:ID', d.small ? 'E' : 'S');
		x.leaf('cbc:Percent', d.small ? '0' : rate);
		if (d.small && name === 'cac:TaxCategory') {
			x.leaf('cbc:TaxExemptionReason', SMALL_BUSINESS_REASON);
		}
		x.open('cac:TaxScheme').leaf('cbc:ID', 'VAT').close('cac:TaxScheme');
		x.close(name);
	}

	function address(x, p) {
		x.open('cac:PostalAddress');
		x.leaf('cbc:StreetName', p.street);
		x.leaf('cbc:CityName', p.city);
		x.leaf('cbc:PostalZone', p.zip);
		x.open('cac:Country').leaf('cbc:IdentificationCode', p.country).close('cac:Country');
		x.close('cac:PostalAddress');
	}

	function buildXml(d) {
		var cur = { currencyID: 'EUR' };
		var x = new Xml();
		x.out.push('<?xml version="1.0" encoding="UTF-8"?>');
		x.open('ubl:Invoice', {
			'xmlns:ubl': 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
			'xmlns:cac': 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
			'xmlns:cbc': 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2'
		});
		x.leaf('cbc:CustomizationID', CUSTOMIZATION);
		x.leaf('cbc:ProfileID', PROFILE);
		x.leaf('cbc:ID', d.number);
		x.leaf('cbc:IssueDate', d.date);
		x.leaf('cbc:DueDate', d.due);
		x.leaf('cbc:InvoiceTypeCode', '380');
		x.leaf('cbc:Note', d.note);
		x.leaf('cbc:DocumentCurrencyCode', 'EUR');
		x.leaf('cbc:BuyerReference', d.reference);
		if (d.serviceTo) {
			x.open('cac:InvoicePeriod');
			x.leaf('cbc:StartDate', d.serviceFrom);
			x.leaf('cbc:EndDate', d.serviceTo);
			x.close('cac:InvoicePeriod');
		}
		if (d.order) {
			x.open('cac:OrderReference').leaf('cbc:ID', d.order).close('cac:OrderReference');
		}

		var s = d.seller;
		x.open('cac:AccountingSupplierParty').open('cac:Party');
		x.leaf('cbc:EndpointID', s.email, { schemeID: 'EM' });
		address(x, s);
		if (s.vatId) {
			x.open('cac:PartyTaxScheme').leaf('cbc:CompanyID', s.vatId);
			x.open('cac:TaxScheme').leaf('cbc:ID', 'VAT').close('cac:TaxScheme').close('cac:PartyTaxScheme');
		}
		if (s.taxNumber) {
			x.open('cac:PartyTaxScheme').leaf('cbc:CompanyID', s.taxNumber);
			x.open('cac:TaxScheme').leaf('cbc:ID', 'FC').close('cac:TaxScheme').close('cac:PartyTaxScheme');
		}
		x.open('cac:PartyLegalEntity');
		x.leaf('cbc:RegistrationName', s.name);
		x.leaf('cbc:CompanyID', s.register);
		x.close('cac:PartyLegalEntity');
		x.open('cac:Contact');
		x.leaf('cbc:Name', s.contact);
		x.leaf('cbc:Telephone', s.phone);
		x.leaf('cbc:ElectronicMail', s.email);
		x.close('cac:Contact');
		x.close('cac:Party').close('cac:AccountingSupplierParty');

		var b = d.buyer;
		x.open('cac:AccountingCustomerParty').open('cac:Party');
		if (b.email) {
			x.leaf('cbc:EndpointID', b.email, { schemeID: 'EM' });
		} else {
			x.leaf('cbc:EndpointID', d.reference, { schemeID: '0204' });
		}
		if (b.customerNo) {
			x.open('cac:PartyIdentification').leaf('cbc:ID', b.customerNo).close('cac:PartyIdentification');
		}
		address(x, b);
		if (b.vatId) {
			x.open('cac:PartyTaxScheme').leaf('cbc:CompanyID', b.vatId);
			x.open('cac:TaxScheme').leaf('cbc:ID', 'VAT').close('cac:TaxScheme').close('cac:PartyTaxScheme');
		}
		x.open('cac:PartyLegalEntity').leaf('cbc:RegistrationName', b.name).close('cac:PartyLegalEntity');
		x.close('cac:Party').close('cac:AccountingCustomerParty');

		if (!d.serviceTo) {
			x.open('cac:Delivery').leaf('cbc:ActualDeliveryDate', d.serviceFrom).close('cac:Delivery');
		}

		x.open('cac:PaymentMeans');
		x.leaf('cbc:PaymentMeansCode', '58');
		x.leaf('cbc:PaymentID', d.number);
		x.open('cac:PayeeFinancialAccount');
		x.leaf('cbc:ID', d.iban);
		x.leaf('cbc:Name', d.holder || s.name);
		if (d.bic) {
			x.open('cac:FinancialInstitutionBranch').leaf('cbc:ID', d.bic).close('cac:FinancialInstitutionBranch');
		}
		x.close('cac:PayeeFinancialAccount');
		x.close('cac:PaymentMeans');
		if (d.terms) {
			x.open('cac:PaymentTerms').leaf('cbc:Note', d.terms).close('cac:PaymentTerms');
		}

		x.open('cac:TaxTotal');
		x.leaf('cbc:TaxAmount', cents(d.taxTotal), cur);
		d.taxes.forEach(function (t) {
			x.open('cac:TaxSubtotal');
			x.leaf('cbc:TaxableAmount', cents(t.base), cur);
			x.leaf('cbc:TaxAmount', cents(t.tax), cur);
			taxCategory(x, 'cac:TaxCategory', d, t.rate);
			x.close('cac:TaxSubtotal');
		});
		x.close('cac:TaxTotal');

		x.open('cac:LegalMonetaryTotal');
		x.leaf('cbc:LineExtensionAmount', cents(d.net), cur);
		x.leaf('cbc:TaxExclusiveAmount', cents(d.net), cur);
		x.leaf('cbc:TaxInclusiveAmount', cents(d.gross), cur);
		x.leaf('cbc:PayableAmount', cents(d.gross), cur);
		x.close('cac:LegalMonetaryTotal');

		d.lines.forEach(function (l, i) {
			x.open('cac:InvoiceLine');
			x.leaf('cbc:ID', String(i + 1));
			x.leaf('cbc:InvoicedQuantity', fromScaled(l.qty, 4, 0), { unitCode: l.unit });
			x.leaf('cbc:LineExtensionAmount', cents(l.net), cur);
			x.open('cac:Item');
			x.leaf('cbc:Description', l.description);
			x.leaf('cbc:Name', l.name);
			taxCategory(x, 'cac:ClassifiedTaxCategory', d, l.rate);
			x.close('cac:Item');
			x.open('cac:Price').leaf('cbc:PriceAmount', fromScaled(l.price, 4, 2), cur).close('cac:Price');
			x.close('cac:InvoiceLine');
		});

		x.close('ubl:Invoice');
		return x.out.join('\n') + '\n';
	}

	/* ---- Dieselbe Rechnung in der Schreibweise UN/CEFACT CII ---- */

	function ciiDate(x, name, iso) {
		x.open(name);
		x.leaf('udt:DateTimeString', iso.replace(/-/g, ''), { format: '102' });
		x.close(name);
	}

	function ciiAddress(x, p) {
		x.open('ram:PostalTradeAddress');
		x.leaf('ram:PostcodeCode', p.zip);
		x.leaf('ram:LineOne', p.street);
		x.leaf('ram:CityName', p.city);
		x.leaf('ram:CountryID', p.country);
		x.close('ram:PostalTradeAddress');
	}

	function ciiTaxId(x, id, scheme) {
		if (id) {
			x.open('ram:SpecifiedTaxRegistration').leaf('ram:ID', id, { schemeID: scheme }).close('ram:SpecifiedTaxRegistration');
		}
	}

	function buildCii(d) {
		var x = new Xml();
		var s = d.seller;
		var b = d.buyer;
		x.out.push('<?xml version="1.0" encoding="UTF-8"?>');
		x.open('rsm:CrossIndustryInvoice', {
			'xmlns:rsm': 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100',
			'xmlns:ram': 'urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100',
			'xmlns:udt': 'urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100',
			'xmlns:qdt': 'urn:un:unece:uncefact:data:standard:QualifiedDataType:100'
		});

		x.open('rsm:ExchangedDocumentContext');
		x.open('ram:BusinessProcessSpecifiedDocumentContextParameter').leaf('ram:ID', PROFILE)
			.close('ram:BusinessProcessSpecifiedDocumentContextParameter');
		x.open('ram:GuidelineSpecifiedDocumentContextParameter').leaf('ram:ID', CUSTOMIZATION)
			.close('ram:GuidelineSpecifiedDocumentContextParameter');
		x.close('rsm:ExchangedDocumentContext');

		x.open('rsm:ExchangedDocument');
		x.leaf('ram:ID', d.number);
		x.leaf('ram:TypeCode', '380');
		ciiDate(x, 'ram:IssueDateTime', d.date);
		if (d.note) {
			x.open('ram:IncludedNote').leaf('ram:Content', d.note).close('ram:IncludedNote');
		}
		x.close('rsm:ExchangedDocument');

		x.open('rsm:SupplyChainTradeTransaction');
		d.lines.forEach(function (l, i) {
			x.open('ram:IncludedSupplyChainTradeLineItem');
			x.open('ram:AssociatedDocumentLineDocument').leaf('ram:LineID', String(i + 1)).close('ram:AssociatedDocumentLineDocument');
			x.open('ram:SpecifiedTradeProduct');
			x.leaf('ram:Name', l.name);
			x.leaf('ram:Description', l.description);
			x.close('ram:SpecifiedTradeProduct');
			x.open('ram:SpecifiedLineTradeAgreement').open('ram:NetPriceProductTradePrice');
			x.leaf('ram:ChargeAmount', fromScaled(l.price, 4, 2));
			x.close('ram:NetPriceProductTradePrice').close('ram:SpecifiedLineTradeAgreement');
			x.open('ram:SpecifiedLineTradeDelivery');
			x.leaf('ram:BilledQuantity', fromScaled(l.qty, 4, 0), { unitCode: l.unit });
			x.close('ram:SpecifiedLineTradeDelivery');
			x.open('ram:SpecifiedLineTradeSettlement');
			x.open('ram:ApplicableTradeTax');
			x.leaf('ram:TypeCode', 'VAT');
			x.leaf('ram:CategoryCode', d.small ? 'E' : 'S');
			x.leaf('ram:RateApplicablePercent', d.small ? '0' : l.rate);
			x.close('ram:ApplicableTradeTax');
			x.open('ram:SpecifiedTradeSettlementLineMonetarySummation').leaf('ram:LineTotalAmount', cents(l.net))
				.close('ram:SpecifiedTradeSettlementLineMonetarySummation');
			x.close('ram:SpecifiedLineTradeSettlement');
			x.close('ram:IncludedSupplyChainTradeLineItem');
		});

		x.open('ram:ApplicableHeaderTradeAgreement');
		x.leaf('ram:BuyerReference', d.reference);
		x.open('ram:SellerTradeParty');
		x.leaf('ram:Name', s.name);
		if (s.register) {
			x.open('ram:SpecifiedLegalOrganization').leaf('ram:ID', s.register).close('ram:SpecifiedLegalOrganization');
		}
		x.open('ram:DefinedTradeContact');
		x.leaf('ram:PersonName', s.contact);
		x.open('ram:TelephoneUniversalCommunication').leaf('ram:CompleteNumber', s.phone).close('ram:TelephoneUniversalCommunication');
		x.open('ram:EmailURIUniversalCommunication').leaf('ram:URIID', s.email).close('ram:EmailURIUniversalCommunication');
		x.close('ram:DefinedTradeContact');
		ciiAddress(x, s);
		x.open('ram:URIUniversalCommunication').leaf('ram:URIID', s.email, { schemeID: 'EM' }).close('ram:URIUniversalCommunication');
		ciiTaxId(x, s.vatId, 'VA');
		ciiTaxId(x, s.taxNumber, 'FC');
		x.close('ram:SellerTradeParty');
		x.open('ram:BuyerTradeParty');
		x.leaf('ram:ID', b.customerNo);
		x.leaf('ram:Name', b.name);
		ciiAddress(x, b);
		x.open('ram:URIUniversalCommunication');
		if (b.email) {
			x.leaf('ram:URIID', b.email, { schemeID: 'EM' });
		} else {
			x.leaf('ram:URIID', d.reference, { schemeID: '0204' });
		}
		x.close('ram:URIUniversalCommunication');
		ciiTaxId(x, b.vatId, 'VA');
		x.close('ram:BuyerTradeParty');
		if (d.order) {
			x.open('ram:BuyerOrderReferencedDocument').leaf('ram:IssuerAssignedID', d.order).close('ram:BuyerOrderReferencedDocument');
		}
		x.close('ram:ApplicableHeaderTradeAgreement');

		if (d.serviceTo) {
			x.out.push(x.pad() + '<ram:ApplicableHeaderTradeDelivery/>');
		} else {
			x.open('ram:ApplicableHeaderTradeDelivery').open('ram:ActualDeliverySupplyChainEvent');
			ciiDate(x, 'ram:OccurrenceDateTime', d.serviceFrom);
			x.close('ram:ActualDeliverySupplyChainEvent').close('ram:ApplicableHeaderTradeDelivery');
		}

		x.open('ram:ApplicableHeaderTradeSettlement');
		x.leaf('ram:PaymentReference', d.number);
		x.leaf('ram:InvoiceCurrencyCode', 'EUR');
		x.open('ram:SpecifiedTradeSettlementPaymentMeans');
		x.leaf('ram:TypeCode', '58');
		x.open('ram:PayeePartyCreditorFinancialAccount');
		x.leaf('ram:IBANID', d.iban);
		x.leaf('ram:AccountName', d.holder || s.name);
		x.close('ram:PayeePartyCreditorFinancialAccount');
		if (d.bic) {
			x.open('ram:PayeeSpecifiedCreditorFinancialInstitution').leaf('ram:BICID', d.bic)
				.close('ram:PayeeSpecifiedCreditorFinancialInstitution');
		}
		x.close('ram:SpecifiedTradeSettlementPaymentMeans');
		d.taxes.forEach(function (t) {
			x.open('ram:ApplicableTradeTax');
			x.leaf('ram:CalculatedAmount', cents(t.tax));
			x.leaf('ram:TypeCode', 'VAT');
			if (d.small) {
				x.leaf('ram:ExemptionReason', SMALL_BUSINESS_REASON);
			}
			x.leaf('ram:BasisAmount', cents(t.base));
			x.leaf('ram:CategoryCode', d.small ? 'E' : 'S');
			x.leaf('ram:RateApplicablePercent', d.small ? '0' : t.rate);
			x.close('ram:ApplicableTradeTax');
		});
		if (d.serviceTo) {
			x.open('ram:BillingSpecifiedPeriod');
			ciiDate(x, 'ram:StartDateTime', d.serviceFrom);
			ciiDate(x, 'ram:EndDateTime', d.serviceTo);
			x.close('ram:BillingSpecifiedPeriod');
		}
		if (d.terms || d.due) {
			x.open('ram:SpecifiedTradePaymentTerms');
			x.leaf('ram:Description', d.terms);
			if (d.due) {
				ciiDate(x, 'ram:DueDateDateTime', d.due);
			}
			x.close('ram:SpecifiedTradePaymentTerms');
		}
		x.open('ram:SpecifiedTradeSettlementHeaderMonetarySummation');
		x.leaf('ram:LineTotalAmount', cents(d.net));
		x.leaf('ram:TaxBasisTotalAmount', cents(d.net));
		x.leaf('ram:TaxTotalAmount', cents(d.taxTotal), { currencyID: 'EUR' });
		x.leaf('ram:GrandTotalAmount', cents(d.gross));
		x.leaf('ram:DuePayableAmount', cents(d.gross));
		x.close('ram:SpecifiedTradeSettlementHeaderMonetarySummation');
		x.close('ram:ApplicableHeaderTradeSettlement');

		x.close('rsm:SupplyChainTradeTransaction');
		x.close('rsm:CrossIndustryInvoice');
		return x.out.join('\n') + '\n';
	}

	/* ------------------------------------------------------------------ *
	 * Oberfläche
	 * ------------------------------------------------------------------ */

	var uid = 0;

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

	function today(offsetDays) {
		var d = new Date();
		d.setDate(d.getDate() + (offsetDays || 0));
		function p(n) {
			return (n < 10 ? '0' : '') + n;
		}
		return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
	}

	function initCreator(root) {
		if (root.getAttribute('data-ready')) {
			return;
		}
		root.setAttribute('data-ready', '1');
		root.textContent = '';

		var site = root.getAttribute('data-site') || '';
		var fontUrl = root.getAttribute('data-fonts') || '';
		var fields = {};
		var current = null; // { xml, layout, baseName }

		var form = el('form', 'fpr-xre-form');
		form.noValidate = true;

		/* ---- Bausteine ---- */
		function field(parent, key, label, o) {
			o = o || {};
			var wrap = el('div', 'fpr-xre-field' + (o.wide ? ' fpr-xre-wide' : ''));
			var id = 'fpr-xre-' + (++uid);
			var lab = el('label', '', label + (o.required ? ' *' : ''));
			lab.setAttribute('for', id);
			var input;
			if (o.options) {
				input = el('select');
				o.options.forEach(function (opt) {
					var op = el('option', '', opt[1]);
					op.value = opt[0];
					input.appendChild(op);
				});
			} else if (o.area) {
				input = el('textarea');
				input.rows = 2;
			} else {
				input = el('input');
				input.type = o.type || 'text';
				if (o.mode) {
					input.inputMode = o.mode;
				}
			}
			input.id = id;
			if (o.value) {
				input.value = o.value;
			}
			if (o.complete) {
				input.autocomplete = o.complete;
			}
			if (o.max) {
				input.maxLength = o.max;
			}
			wrap.appendChild(lab);
			wrap.appendChild(input);
			if (o.hint) {
				var hint = el('small', 'fpr-xre-hint', o.hint);
				hint.id = id + '-h';
				input.setAttribute('aria-describedby', hint.id);
				wrap.appendChild(hint);
			}
			parent.appendChild(wrap);
			if (key) {
				fields[key] = input;
			}
			return input;
		}

		function group(title, intro) {
			var fs = el('fieldset', 'fpr-xre-group');
			fs.appendChild(el('legend', '', title));
			if (intro) {
				fs.appendChild(el('p', 'fpr-xre-intro', intro));
			}
			var grid = el('div', 'fpr-xre-grid');
			fs.appendChild(grid);
			form.appendChild(fs);
			return grid;
		}

		/* ---- Kopfzeile mit Hilfen ---- */
		var tools = el('div', 'fpr-xre-tools');
		var btnSample = el('button', 'fpr-xrv-link', 'Beispieldaten einf\u00FCgen');
		btnSample.type = 'button';
		var loadInput = el('input', 'fpr-xrv-input');
		loadInput.type = 'file';
		loadInput.accept = '.xml,text/xml,application/xml';
		loadInput.id = 'fpr-xre-' + (++uid);
		var btnLoad = el('label', 'fpr-xrv-link', 'Vorhandene XRechnung laden');
		btnLoad.setAttribute('for', loadInput.id);
		var btnReset = el('button', 'fpr-xrv-link', 'Formular leeren');
		btnReset.type = 'button';
		tools.appendChild(btnSample);
		tools.appendChild(loadInput);
		tools.appendChild(btnLoad);
		tools.appendChild(btnReset);
		form.appendChild(tools);

		/* ---- Rechnung ---- */
		var g = group('Rechnung');
		field(g, 'number', 'Rechnungsnummer', { required: true, max: 60 });
		field(g, 'date', 'Rechnungsdatum', { required: true, type: 'date', value: today() });
		field(g, 'serviceFrom', 'Leistungsdatum', { required: true, type: 'date', value: today(),
			hint: 'Tag der Lieferung oder Leistung, bei einem Zeitraum der erste Tag.' });
		field(g, 'serviceTo', 'Leistungszeitraum bis', { type: 'date', hint: 'Nur bei einem Zeitraum ausf\u00FCllen.' });
		field(g, 'due', 'F\u00E4llig am', { type: 'date', value: today(14) });
		field(g, 'order', 'Bestellnummer des Kunden', { max: 60 });
		field(g, 'reference', 'Leitweg-ID oder K\u00E4uferreferenz', { required: true, wide: true, max: 100,
			hint: 'Bei Beh\u00F6rden die Leitweg-ID. Sonst eine Angabe, die der Kunde zuordnen kann, zum Beispiel Kundennummer oder Bestellnummer.' });

		/* ---- Verkäufer ---- */
		g = group('Rechnungssteller (Verk\u00E4ufer)');
		field(g, 's.name', 'Name oder Firma', { required: true, wide: true, complete: 'organization', max: 200 });
		field(g, 's.street', 'Stra\u00DFe und Hausnummer', { required: true, wide: true, complete: 'street-address', max: 200 });
		field(g, 's.zip', 'PLZ', { required: true, complete: 'postal-code', max: 12 });
		field(g, 's.city', 'Ort', { required: true, complete: 'address-level2', max: 100 });
		field(g, 's.country', 'Land', { options: COUNTRIES });
		field(g, 's.register', 'Handelsregisternummer', { hint: 'Falls vorhanden, zum Beispiel HRB 12345.', max: 60 });
		field(g, 's.vatId', 'USt-IdNr.', { hint: 'Zum Beispiel DE123456789.', max: 20 });
		field(g, 's.taxNumber', 'Steuernummer', { hint: 'USt-IdNr. oder Steuernummer ist Pflicht.', max: 30 });
		field(g, 's.contact', 'Ansprechpartner', { required: true, complete: 'name', max: 100 });
		field(g, 's.phone', 'Telefon', { required: true, type: 'tel', complete: 'tel', max: 40 });
		field(g, 's.email', 'E-Mail', { required: true, type: 'email', complete: 'email', wide: true, max: 120 });

		/* ---- Käufer ---- */
		g = group('Rechnungsempf\u00E4nger (K\u00E4ufer)');
		field(g, 'b.name', 'Name oder Firma', { required: true, wide: true, max: 200 });
		field(g, 'b.street', 'Stra\u00DFe und Hausnummer', { wide: true, max: 200 });
		field(g, 'b.zip', 'PLZ', { required: true, max: 12 });
		field(g, 'b.city', 'Ort', { required: true, max: 100 });
		field(g, 'b.country', 'Land', { options: COUNTRIES });
		field(g, 'b.customerNo', 'Kundennummer', { max: 60 });
		field(g, 'b.email', 'E-Mail f\u00FCr den Rechnungsempfang', { type: 'email', max: 120,
			hint: 'Pflicht, wenn oben keine Leitweg-ID steht.' });
		field(g, 'b.vatId', 'USt-IdNr. des K\u00E4ufers', { max: 20 });

		/* ---- Positionen ---- */
		var posGroup = el('fieldset', 'fpr-xre-group');
		posGroup.appendChild(el('legend', '', 'Positionen'));
		var smallWrap = el('label', 'fpr-xre-check');
		var small = el('input');
		small.type = 'checkbox';
		smallWrap.appendChild(small);
		smallWrap.appendChild(document.createTextNode(' Kleinunternehmer nach \u00A7 19 UStG (Rechnung ohne Umsatzsteuer)'));
		posGroup.appendChild(smallWrap);
		var lineBox = el('div', 'fpr-xre-lines');
		posGroup.appendChild(lineBox);
		var btnAdd = el('button', 'fpr-xrv-btn', '+ Position hinzuf\u00FCgen');
		btnAdd.type = 'button';
		posGroup.appendChild(btnAdd);
		var sumBox = el('div', 'fpr-xre-sums');
		sumBox.setAttribute('aria-live', 'polite');
		posGroup.appendChild(sumBox);
		form.appendChild(posGroup);

		var lines = [];

		function addLine(values) {
			values = values || {};
			var row = el('div', 'fpr-xre-line');
			var f = {};
			var saved = fields;
			fields = f;
			field(row, 'name', 'Bezeichnung', { required: true, value: values.name, max: 200 }).parentNode.classList.add('fpr-xre-l-name');
			field(row, 'qty', 'Menge', { required: true, value: values.qty || '1', mode: 'decimal' });
			field(row, 'unit', 'Einheit', { options: UNITS });
			field(row, 'price', 'Einzelpreis netto (\u20AC)', { required: true, value: values.price, mode: 'decimal' });
			field(row, 'rate', 'USt', { options: RATES.map(function (r) { return [r, r + ' %']; }) });
			field(row, 'description', 'Beschreibung (optional)', { value: values.description, max: 1000 }).parentNode.classList.add('fpr-xre-l-desc');
			fields = saved;
			if (values.unit) {
				f.unit.value = values.unit;
				if (f.unit.value !== values.unit) {
					f.unit.value = 'C62';
				}
			}
			if (values.rate) {
				f.rate.value = values.rate;
				if (f.rate.value !== values.rate) {
					f.rate.value = RATES[0];
				}
			}
			var del = el('button', 'fpr-xrv-link fpr-xre-del', 'Position entfernen');
			del.type = 'button';
			var entry = { row: row, f: f };
			del.addEventListener('click', function () {
				if (lines.length > 1) {
					lines.splice(lines.indexOf(entry), 1);
					row.remove();
					renumber();
					updateSums();
				}
			});
			row.appendChild(del);
			lineBox.appendChild(row);
			lines.push(entry);
			renumber();
			return entry;
		}

		function renumber() {
			lines.forEach(function (l, i) {
				l.row.setAttribute('aria-label', 'Position ' + (i + 1));
				l.row.setAttribute('role', 'group');
				l.row.querySelector('.fpr-xre-del').hidden = lines.length < 2;
				l.f.rate.disabled = small.checked;
			});
		}

		/* ---- Zahlung ---- */
		g = group('Zahlung per \u00DCberweisung');
		field(g, 'iban', 'IBAN', { required: true, wide: true, max: 42 });
		field(g, 'bic', 'BIC', { max: 11 });
		field(g, 'holder', 'Kontoinhaber', { hint: 'Leer lassen, wenn es der Rechnungssteller ist.', max: 100 });
		field(g, 'terms', 'Zahlungsbedingungen', { area: true, wide: true, value: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.', max: 500 });
		field(g, 'note', 'Hinweis auf der Rechnung', { area: true, wide: true, max: 1000 });

		g = group('Dateiformat');
		var format = field(g, '', 'Format der XML-Datei', {
			wide: true,
			options: [['ubl', 'XRechnung als XML, Schreibweise UBL (Standard)'], ['cii', 'XRechnung als XML, Schreibweise CII']].concat(
				window.FprXrz && fontUrl ? [['zugferd', 'ZUGFeRD-PDF (lesbare PDF mit eingebetteter XML)']] : []),
			hint: 'UBL und CII sind reine XML-Dateien mit demselben Inhalt. Die ZUGFeRD-PDF kann jeder \u00F6ffnen und lesen; die XML-Datei (CII) steckt darin.'
		});

		// Wechselt das Format, wird eine schon erstellte Rechnung neu geschrieben.
		format.addEventListener('change', function () {
			if (current) {
				create();
			}
		});

		/* ---- Abschluss ---- */
		var errors = el('div', 'fpr-xrv-msg');
		errors.setAttribute('role', 'alert');
		errors.tabIndex = -1;
		errors.hidden = true;
		form.appendChild(errors);
		var submit = el('button', 'fpr-xrv-btn fpr-xrv-btn-primary fpr-xre-submit', 'E-Rechnung erstellen');
		submit.type = 'submit';
		form.appendChild(submit);
		form.appendChild(el('p', 'fpr-xrv-privacy',
			'Alle Eingaben bleiben auf diesem Ger\u00E4t: Die Rechnung entsteht im Browser, es wird nichts hochgeladen oder gespeichert.'));

		/* ---- Ergebnis ---- */
		var result = el('div', 'fpr-xrv-result');
		result.hidden = true;
		var bar = el('div', 'fpr-xrv-bar');
		var barInfo = el('div', 'fpr-xrv-bar-info');
		var barTitle = el('strong', 'fpr-xrv-bar-title');
		var barFile = el('span', 'fpr-xrv-bar-file');
		barInfo.appendChild(barTitle);
		barInfo.appendChild(barFile);
		var actions = el('div', 'fpr-xrv-actions');
		var btnZf = el('button', 'fpr-xrv-btn fpr-xrv-btn-primary', 'ZUGFeRD-PDF herunterladen');
		var btnXml = el('button', 'fpr-xrv-btn fpr-xrv-btn-primary', 'XML herunterladen');
		var btnPdf = el('button', 'fpr-xrv-btn', 'PDF-Ansicht speichern');
		btnZf.type = 'button';
		btnZf.hidden = true;
		btnXml.type = 'button';
		btnPdf.type = 'button';
		actions.appendChild(btnZf);
		actions.appendChild(btnXml);
		actions.appendChild(btnPdf);
		bar.appendChild(barInfo);
		bar.appendChild(actions);
		var pages = el('div', 'fpr-xrv-pages');
		result.appendChild(bar);
		var NOTE_XML = 'Die XML-Datei ist die Rechnung und geh\u00F6rt an den Kunden und in die eigene Ablage. Das PDF ist nur eine lesbare Ansicht.';
		var NOTE_ZF = 'Die ZUGFeRD-PDF ist die Rechnung: Sie enth\u00E4lt die lesbare Seite und die XML-Datei. Sie geh\u00F6rt an den Kunden und in die eigene Ablage.';
		var note = el('p', 'fpr-xre-note', NOTE_XML);
		result.appendChild(note);
		result.appendChild(pages);

		root.appendChild(form);
		root.appendChild(result);

		/* ---- Lesen und Prüfen ---- */
		function val(key) {
			return fields[key].value.replace(/\s+/g, ' ').trim();
		}

		function collect() {
			var problems = [];
			function need(key, label) {
				if (!val(key)) {
					problems.push({ input: fields[key], text: label + ' fehlt.' });
				}
			}
			function bad(input, text) {
				problems.push({ input: input, text: text });
			}

			var d = {
				number: val('number'), date: val('date'), due: val('due'),
				serviceFrom: val('serviceFrom'), serviceTo: val('serviceTo'),
				order: val('order'), reference: val('reference'),
				note: fields.note.value.trim(), terms: fields.terms.value.trim(),
				iban: val('iban').replace(/\s+/g, '').toUpperCase(), bic: val('bic').replace(/\s+/g, '').toUpperCase(),
				holder: val('holder'), small: small.checked,
				seller: {
					name: val('s.name'), street: val('s.street'), zip: val('s.zip'), city: val('s.city'),
					country: val('s.country'), register: val('s.register'),
					vatId: val('s.vatId').replace(/\s+/g, '').toUpperCase(), taxNumber: val('s.taxNumber'),
					contact: val('s.contact'), phone: val('s.phone'), email: val('s.email')
				},
				buyer: {
					name: val('b.name'), street: val('b.street'), zip: val('b.zip'), city: val('b.city'),
					country: val('b.country'), customerNo: val('b.customerNo'), email: val('b.email'),
					vatId: val('b.vatId').replace(/\s+/g, '').toUpperCase()
				},
				lines: []
			};

			need('number', 'Rechnungsnummer');
			need('date', 'Rechnungsdatum');
			need('serviceFrom', 'Leistungsdatum');
			need('reference', 'Leitweg-ID oder K\u00E4uferreferenz');
			if (d.serviceTo && d.serviceFrom && d.serviceTo < d.serviceFrom) {
				bad(fields.serviceTo, 'Das Ende des Leistungszeitraums liegt vor dem Beginn.');
			}
			if (d.due && d.date && d.due < d.date) {
				bad(fields.due, 'Das F\u00E4lligkeitsdatum liegt vor dem Rechnungsdatum.');
			}

			need('s.name', 'Name des Rechnungsstellers');
			need('s.street', 'Stra\u00DFe des Rechnungsstellers');
			need('s.zip', 'PLZ des Rechnungsstellers');
			need('s.city', 'Ort des Rechnungsstellers');
			if (!d.seller.vatId && !d.seller.taxNumber) {
				bad(fields['s.vatId'], 'USt-IdNr. oder Steuernummer des Rechnungsstellers fehlt.');
			} else if (d.seller.vatId && !/^[A-Z]{2}[A-Z0-9]{2,13}$/.test(d.seller.vatId)) {
				bad(fields['s.vatId'], 'Die USt-IdNr. beginnt mit dem L\u00E4nderk\u00FCrzel, zum Beispiel DE123456789.');
			}
			need('s.contact', 'Ansprechpartner');
			need('s.phone', 'Telefon');
			if (d.seller.phone && d.seller.phone.replace(/\D/g, '').length < 3) {
				bad(fields['s.phone'], 'Die Telefonnummer braucht mindestens drei Ziffern.');
			}
			need('s.email', 'E-Mail des Rechnungsstellers');
			if (d.seller.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.seller.email)) {
				bad(fields['s.email'], 'Die E-Mail-Adresse des Rechnungsstellers ist ung\u00FCltig.');
			}

			need('b.name', 'Name des Rechnungsempf\u00E4ngers');
			need('b.zip', 'PLZ des Rechnungsempf\u00E4ngers');
			need('b.city', 'Ort des Rechnungsempf\u00E4ngers');
			if (d.buyer.email) {
				if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.buyer.email)) {
					bad(fields['b.email'], 'Die E-Mail-Adresse des Rechnungsempf\u00E4ngers ist ung\u00FCltig.');
				}
			} else if (d.reference && !window.FprXrv.isLeitwegId(d.reference)) {
				bad(fields['b.email'], 'E-Mail f\u00FCr den Rechnungsempfang fehlt (Pflicht ohne Leitweg-ID).');
			}
			if (d.buyer.vatId && !/^[A-Z]{2}[A-Z0-9]{2,13}$/.test(d.buyer.vatId)) {
				bad(fields['b.vatId'], 'Die USt-IdNr. des K\u00E4ufers beginnt mit dem L\u00E4nderk\u00FCrzel.');
			}

			var net = 0n;
			var byRate = {};
			lines.forEach(function (l, i) {
				var n = 'Position ' + (i + 1) + ': ';
				var name = l.f.name.value.replace(/\s+/g, ' ').trim();
				var qty = toScaled(l.f.qty.value, 4);
				var price = toScaled(l.f.price.value, 4);
				if (!name) {
					bad(l.f.name, n + 'Bezeichnung fehlt.');
				}
				if (qty === null || qty === 0n) {
					bad(l.f.qty, n + 'Menge ist keine g\u00FCltige Zahl (h\u00F6chstens 4 Nachkommastellen).');
				}
				if (price === null) {
					bad(l.f.price, n + 'Einzelpreis ist keine g\u00FCltige Zahl (h\u00F6chstens 4 Nachkommastellen).');
				}
				if (qty === null || price === null) {
					return;
				}
				var lineNet = roundDiv(qty * price, 1000000n);
				var rate = d.small ? '0' : l.f.rate.value;
				d.lines.push({
					name: name, description: l.f.description.value.replace(/\s+/g, ' ').trim(),
					qty: qty, unit: l.f.unit.value, price: price, net: lineNet, rate: rate
				});
				net += lineNet;
				byRate[rate] = (byRate[rate] || 0n) + lineNet;
			});

			d.taxes = Object.keys(byRate).sort(function (a, b2) { return Number(b2) - Number(a); }).map(function (rate) {
				return { rate: rate, base: byRate[rate], tax: roundDiv(byRate[rate] * BigInt(rate), 100n) };
			});
			d.net = net;
			d.taxTotal = d.taxes.reduce(function (sum, t) { return sum + t.tax; }, 0n);
			d.gross = d.net + d.taxTotal;

			need('iban', 'IBAN');
			if (d.iban && !ibanValid(d.iban)) {
				bad(fields.iban, 'Die IBAN ist nicht g\u00FCltig (Pr\u00FCfziffer stimmt nicht).');
			}
			if (d.bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(d.bic)) {
				bad(fields.bic, 'Die BIC hat 8 oder 11 Zeichen.');
			}
			if (!d.due && !d.terms) {
				bad(fields.due, 'F\u00E4lligkeitsdatum oder Zahlungsbedingungen angeben.');
			}
			return { data: d, problems: problems };
		}

		function fmtEuro(n) {
			var s = cents(n).split('.');
			return s[0].replace(/\B(?=(\d{3})+$)/g, '.') + ',' + s[1] + ' \u20AC';
		}

		function updateSums() {
			var c = collect();
			var d = c.data;
			sumBox.textContent = '';
			function row(label, value, strong) {
				var r = el('div', 'fpr-xre-sum' + (strong ? ' fpr-xre-sum-total' : ''));
				r.appendChild(el('span', '', label));
				r.appendChild(el('span', '', value));
				sumBox.appendChild(r);
			}
			row('Netto', fmtEuro(d.net));
			d.taxes.forEach(function (t) {
				if (!d.small) {
					row(t.rate + ' % USt auf ' + fmtEuro(t.base), fmtEuro(t.tax));
				}
			});
			row(d.small ? 'Rechnungsbetrag (ohne USt)' : 'Rechnungsbetrag', fmtEuro(d.gross), true);
		}

		function showErrors(problems) {
			Array.prototype.forEach.call(form.querySelectorAll('[aria-invalid]'), function (i) {
				i.removeAttribute('aria-invalid');
			});
			errors.textContent = '';
			if (!problems.length) {
				errors.hidden = true;
				return;
			}
			errors.appendChild(el('strong', '', problems.length === 1 ? 'Bitte eine Angabe pr\u00FCfen:' :
				'Bitte ' + problems.length + ' Angaben pr\u00FCfen:'));
			var list = el('ul');
			problems.forEach(function (p) {
				p.input.setAttribute('aria-invalid', 'true');
				var li = el('li');
				var a = el('a', '', p.text);
				a.href = '#' + p.input.id;
				a.addEventListener('click', function (e) {
					e.preventDefault();
					p.input.focus();
				});
				li.appendChild(a);
				list.appendChild(li);
			});
			errors.appendChild(list);
			errors.hidden = false;
			errors.focus();
		}

		function create() {
			var c = collect();
			updateSums();
			showErrors(c.problems);
			if (c.problems.length) {
				result.hidden = true;
				current = null;
				return Promise.resolve(false);
			}
			var isZf = format.value === 'zugferd';
			var isCii = isZf || format.value === 'cii';
			var xml = isCii ? buildCii(c.data) : buildXml(c.data);
			var bytes = new TextEncoder().encode(xml);
			var base = c.data.number.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'rechnung';
			var inv = window.FprXrv.parseInvoice(xml);
			var creator = 'E-Rechnung-Ersteller' + (site ? ' auf ' + site : '');
			var profile = isZf ? window.FprXrz.profileOf(xml) : null;
			return Promise.all([
				window.FprXrv.sha256(bytes.buffer),
				isZf ? window.FprXrz.loadFonts(fontUrl) : null
			]).then(function (res) {
				var hash = res[0];
				var layout = window.FprXrv.layoutInvoice(inv, {
					created: window.FprXrv.nowText(),
					fileName: isZf ? profile.file : base + '.xml',
					hash: hash,
					credit: (isZf ? 'ZUGFeRD-PDF' : 'PDF') + ' erstellt mit dem ' + creator,
					notice: isZf ? window.FprXrz.noticeText(profile) : ''
				});
				if (!isZf) {
					return { layout: layout, pdf: null };
				}
				return window.FprXrz.buildPdf({
					layout: layout,
					fonts: res[1],
					xml: bytes,
					profile: profile,
					title: layout.title,
					author: c.data.seller.name,
					creator: creator,
					hash: hash
				}).then(function (pdf) {
					return { layout: layout, pdf: pdf };
				});
			}).then(function (made) {
				var layout = made.layout;
				current = { xml: xml, layout: layout, baseName: base, pdf: made.pdf };
				btnZf.hidden = !isZf;
				btnPdf.hidden = isZf;
				btnXml.textContent = isZf ? 'Nur XML herunterladen' : 'XML herunterladen';
				btnXml.classList.toggle('fpr-xrv-btn-primary', !isZf);
				note.textContent = isZf ? NOTE_ZF : NOTE_XML;
				pages.textContent = '';
				layout.pages.forEach(function (page, i) {
					pages.appendChild(window.FprXrv.renderSvg(page, 'Seite ' + (i + 1) + ' von ' + layout.pages.length));
				});
				barTitle.textContent = layout.title;
				barFile.textContent = isZf ?
					base + '-zugferd.pdf \u00B7 ZUGFeRD (PDF/A-3, Profil ' + profile.level + ') \u00B7 ' + fmtEuro(c.data.gross) :
					base + '.xml \u00B7 XRechnung 3.0 (' + (isCii ? 'CII' : 'UBL') + ') \u00B7 ' + fmtEuro(c.data.gross);
				result.hidden = false;
				result.scrollIntoView({ behavior: 'smooth', block: 'start' });
				return true;
			}).catch(function (err) {
				result.hidden = true;
				current = null;
				showErrors([{ input: format, text: (err && err.message) || 'Die Datei konnte nicht erstellt werden.' }]);
				return false;
			});
		}

		/* ---- Formular füllen ---- */
		function setAll(values, lineValues, isSmall) {
			Object.keys(fields).forEach(function (k) {
				var input = fields[k];
				var v = values[k];
				if (input.tagName === 'SELECT') {
					input.value = v || input.options[0].value;
					if (input.selectedIndex < 0) {
						input.selectedIndex = 0;
					}
				} else {
					input.value = v || '';
				}
			});
			small.checked = !!isSmall;
			lines.splice(0).forEach(function (l) {
				l.row.remove();
			});
			(lineValues.length ? lineValues : [{}]).forEach(addLine);
			showErrors([]);
			result.hidden = true;
			current = null;
			renumber();
			updateSums();
		}

		function sampleData() {
			setAll({
				number: 'RE-2027-0001', date: today(), serviceFrom: today(-3), due: today(14),
				order: 'B-4711', reference: 'K-1001',
				's.name': 'Muster IT-Service GmbH', 's.street': 'Beispielweg 7', 's.zip': '80331', 's.city': 'M\u00FCnchen',
				's.country': 'DE', 's.register': 'HRB 123456', 's.vatId': 'DE123456789',
				's.contact': 'Erika Beispiel', 's.phone': '+49 89 1234567-0', 's.email': 'rechnung@muster-it.example',
				'b.name': 'Beispielkunde AG', 'b.street': 'Marktplatz 1', 'b.zip': '12345', 'b.city': 'Beispielstadt',
				'b.country': 'DE', 'b.customerNo': 'K-1001', 'b.email': 'eingang@beispielkunde.example',
				iban: 'DE02 1203 0000 0000 2020 51', bic: 'BYLADEM1001',
				terms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.', note: 'Vielen Dank f\u00FCr Ihren Auftrag.'
			}, [
				{ name: 'Beratung vor Ort', description: 'Analyse und Einrichtung', qty: '3,5', unit: 'HUR', price: '85,00', rate: '19' },
				{ name: 'Fachbuch', qty: '2', unit: 'C62', price: '34,95', rate: '7' }
			], false);
		}

		function fromInvoice(inv) {
			var s = inv.seller;
			var b = inv.buyer;
			var acc = inv.payment.accounts[0] || {};
			function iso(v) {
				var m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(v || '');
				return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
			}
			function addr(p, prefix, out) {
				var a = p.address || { lines: [] };
				out[prefix + 'street'] = a.lines.join(', ');
				out[prefix + 'zip'] = a.postCode;
				out[prefix + 'city'] = a.city;
				out[prefix + 'country'] = a.country;
			}
			var v = {
				number: inv.number, date: iso(inv.issueDate), due: iso(inv.dueDate),
				serviceFrom: iso(inv.periodStart || inv.deliveryDate), serviceTo: inv.periodStart ? iso(inv.periodEnd) : '',
				order: inv.orderRef, reference: inv.buyerReference,
				's.name': s.name, 's.register': s.legalId, 's.vatId': s.vatId, 's.taxNumber': s.taxNumber,
				's.contact': s.contact.name, 's.phone': s.contact.phone, 's.email': s.contact.email,
				'b.name': b.name, 'b.customerNo': b.id, 'b.vatId': b.vatId,
				'b.email': /@/.test(b.endpoint) ? b.endpoint : b.contact.email,
				iban: acc.iban, bic: acc.bic, holder: acc.name && acc.name !== s.name ? acc.name : '',
				terms: inv.payment.terms, note: inv.notes.join('\n')
			};
			addr(s, 's.', v);
			addr(b, 'b.', v);
			var isSmall = inv.taxes.some(function (t) { return t.category === 'E'; });
			setAll(v, inv.lines.map(function (l) {
				return {
					name: l.name, description: l.description, qty: l.quantity.replace('.', ','), unit: l.unit,
					price: l.price.replace('.', ','), rate: String(Number(l.taxPercent || 0))
				};
			}), isSmall);
		}

		/* ---- Ereignisse ---- */
		form.addEventListener('submit', function (e) {
			e.preventDefault();
			create().catch(function (err) {
				showErrors([{ input: submit, text: (err && err.message) || 'Die Rechnung konnte nicht erstellt werden.' }]);
			});
		});
		form.addEventListener('input', function (e) {
			if (lineBox.contains(e.target) || e.target === small) {
				updateSums();
			}
		});
		small.addEventListener('change', function () {
			renumber();
			updateSums();
		});
		btnAdd.addEventListener('click', function () {
			addLine().f.name.focus();
			updateSums();
		});
		btnSample.addEventListener('click', sampleData);
		btnReset.addEventListener('click', function () {
			setAll({ date: today(), serviceFrom: today(), due: today(14), terms: 'Zahlbar innerhalb von 14 Tagen ohne Abzug.' }, [], false);
		});
		loadInput.addEventListener('change', function () {
			var file = loadInput.files && loadInput.files[0];
			loadInput.value = '';
			if (!file) {
				return;
			}
			file.arrayBuffer().then(function (buf) {
				fromInvoice(window.FprXrv.parseInvoice(window.FprXrv.decodeXml(buf)));
			}).catch(function (err) {
				showErrors([{ input: btnSample, text: (err && err.message) || 'Die Datei konnte nicht gelesen werden.' }]);
			});
		});
		btnXml.addEventListener('click', function () {
			if (!current) {
				return;
			}
			var url = URL.createObjectURL(new Blob([current.xml], { type: 'application/xml' }));
			var a = el('a');
			a.href = url;
			a.download = current.baseName + '.xml';
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(function () {
				URL.revokeObjectURL(url);
			}, 1000);
		});
		btnZf.addEventListener('click', function () {
			if (!current || !current.pdf) {
				return;
			}
			var url = URL.createObjectURL(new Blob([current.pdf], { type: 'application/pdf' }));
			var a = el('a');
			a.href = url;
			a.download = current.baseName + '-zugferd.pdf';
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(function () {
				URL.revokeObjectURL(url);
			}, 10000);
		});
		btnPdf.addEventListener('click', function () {
			if (current) {
				window.FprXrv.renderPdf(current.layout).save(current.baseName + '.pdf');
			}
		});

		addLine();
		updateSums();

		// Für Tests und eigene Einbindungen.
		root.fprXre = {
			sample: sampleData,
			create: create,
			xml: function () { return current ? current.xml : null; },
			pdf: function () { return current ? current.pdf : null; },
			format: format,
			fields: fields,
			lines: lines,
			small: small
		};
	}

	function initAll() {
		if (!window.FprXrv) {
			return;
		}
		Array.prototype.forEach.call(document.querySelectorAll('.fpr-xre'), initCreator);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', initAll);
	} else {
		initAll();
	}
})();
