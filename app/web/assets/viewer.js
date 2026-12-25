/*!
 * FPR XRechnung Viewer
 * Liest XRechnungen (EN 16931, Syntax UBL oder UN/CEFACT CII) im Browser,
 * zeigt sie als A4-Rechnung an und erzeugt daraus ein PDF.
 * Die Datei verlässt den Browser nicht.
 */
(function () {
	'use strict';

	/* ------------------------------------------------------------------ *
	 * 1. Text- und XML-Helfer
	 * ------------------------------------------------------------------ */

	// Zeichen, die die PDF-Standardschrift (WinAnsi) zusätzlich zu Latin-1 kennt.
	var WINANSI_EXTRA = '\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D' +
		'\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178';

	function pdfSafe(s) {
		var out = '';
		for (var i = 0; i < s.length; i++) {
			var ch = s.charAt(i);
			var code = s.charCodeAt(i);
			if (ch === '\n') {
				out += ch;
			} else if (code === 0x09 || code === 0xA0 || code === 0x202F || code === 0x2007 || code === 0x2009) {
				out += ' ';
			} else if (code === 0x2011 || code === 0x2010 || code === 0x2212) {
				out += '-';
			} else if (code === 0xAD || code === 0x200B || code === 0x200C || code === 0x200D || code === 0xFEFF) {
				// unsichtbare Zeichen entfallen
			} else if (code < 0x20 || (code >= 0x7F && code < 0xA0)) {
				// Steuerzeichen entfallen
			} else if (code <= 0xFF || WINANSI_EXTRA.indexOf(ch) !== -1) {
				out += ch;
			} else {
				if (code >= 0xD800 && code <= 0xDBFF) {
					i++; // Ersatzzeichenpaar als ein Zeichen behandeln
				}
				out += '?';
			}
		}
		return out;
	}

	function clean(s) {
		if (s === null || s === undefined) {
			return '';
		}
		s = String(s).replace(/\r\n?/g, '\n');
		s = pdfSafe(s);
		s = s.replace(/[ ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n');
		return s.trim();
	}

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

	// Pfad aus lokalen Elementnamen, z. B. "Party/PostalAddress".
	function at(el, path) {
		var parts = path.split('/');
		var cur = el;
		for (var i = 0; i < parts.length && cur; i++) {
			cur = kid(cur, parts[i]);
		}
		return cur;
	}

	function all(el, path) {
		var parts = path.split('/');
		var last = parts.pop();
		var base = parts.length ? at(el, parts.join('/')) : el;
		return kids(base, last);
	}

	function txt(el, path) {
		var node = path ? at(el, path) : el;
		return node ? clean(node.textContent) : '';
	}

	function attr(el, path, name) {
		var node = path ? at(el, path) : el;
		return node && node.hasAttribute(name) ? clean(node.getAttribute(name)) : '';
	}

	/* ------------------------------------------------------------------ *
	 * 2. Datenmodell (EN 16931) aus UBL und CII
	 * ------------------------------------------------------------------ */

	function blankInvoice() {
		return {
			syntax: '', typeCode: '380', number: '', issueDate: '', dueDate: '', currency: 'EUR',
			buyerReference: '', periodStart: '', periodEnd: '', deliveryDate: '',
			orderRef: '', salesOrderRef: '', contractRef: '', projectRef: '',
			despatchRef: '', receivingRef: '', tenderRef: '', objectRef: '', accountingRef: '',
			preceding: [], notes: [],
			seller: null, buyer: null, payee: null, taxRep: null, delivery: null,
			payment: {
				meansCode: '', meansText: '', remittance: '', accounts: [], mandate: '',
				creditorId: '', debitedAccount: '', card: '', cardHolder: '', terms: ''
			},
			allowances: [], taxes: [], totals: {}, lines: [], attachments: []
		};
	}

	function blankParty() {
		return {
			name: '', tradingName: '', address: null, vatId: '', taxNumber: '',
			legalId: '', legalInfo: '', id: '', endpoint: '',
			contact: { name: '', phone: '', email: '' }
		};
	}

	/* ---- UBL ---- */

	function ublAddress(a) {
		if (!a) {
			return null;
		}
		var lines = [txt(a, 'StreetName'), txt(a, 'AdditionalStreetName')];
		kids(a, 'AddressLine').forEach(function (l) {
			lines.push(txt(l, 'Line'));
		});
		return {
			lines: lines.filter(Boolean),
			postCode: txt(a, 'PostalZone'),
			city: txt(a, 'CityName'),
			region: txt(a, 'CountrySubentity'),
			country: txt(a, 'Country/IdentificationCode').toUpperCase()
		};
	}

	function ublParty(p, inv) {
		if (!p) {
			return null;
		}
		var party = blankParty();
		party.name = txt(p, 'PartyLegalEntity/RegistrationName');
		party.tradingName = txt(p, 'PartyName/Name');
		party.address = ublAddress(kid(p, 'PostalAddress'));
		party.legalId = txt(p, 'PartyLegalEntity/CompanyID');
		party.legalInfo = txt(p, 'PartyLegalEntity/CompanyLegalForm');
		party.endpoint = txt(p, 'EndpointID');
		party.contact = {
			name: txt(p, 'Contact/Name'),
			phone: txt(p, 'Contact/Telephone'),
			email: txt(p, 'Contact/ElectronicMail')
		};
		kids(p, 'PartyIdentification').forEach(function (pi) {
			var id = txt(pi, 'ID');
			if (attr(pi, 'ID', 'schemeID').toUpperCase() === 'SEPA') {
				if (inv && !inv.payment.creditorId) {
					inv.payment.creditorId = id;
				}
			} else if (!party.id) {
				party.id = id;
			}
		});
		kids(p, 'PartyTaxScheme').forEach(function (ts) {
			var id = txt(ts, 'CompanyID');
			if (txt(ts, 'TaxScheme/ID').toUpperCase() === 'VAT') {
				party.vatId = party.vatId || id;
			} else {
				party.taxNumber = party.taxNumber || id;
			}
		});
		if (!party.name) {
			party.name = party.tradingName;
			party.tradingName = '';
		}
		return party;
	}

	function ublAllowance(a) {
		return {
			isCharge: txt(a, 'ChargeIndicator').toLowerCase() === 'true',
			amount: txt(a, 'Amount'),
			base: txt(a, 'BaseAmount'),
			percent: txt(a, 'MultiplierFactorNumeric'),
			reason: txt(a, 'AllowanceChargeReason'),
			reasonCode: txt(a, 'AllowanceChargeReasonCode')
		};
	}

	function ublLines(parent, credit, depth, out) {
		var names = depth ? ['SubInvoiceLine', 'SubCreditNoteLine'] : [credit ? 'CreditNoteLine' : 'InvoiceLine'];
		names.forEach(function (name) {
			kids(parent, name).forEach(function (l) {
				var qty = kid(l, 'InvoicedQuantity') || kid(l, 'CreditedQuantity');
				var item = kid(l, 'Item');
				var price = kid(l, 'Price');
				var std = at(item || l, 'StandardItemIdentification/ID');
				out.push({
					depth: depth,
					id: txt(l, 'ID'),
					note: kids(l, 'Note').map(function (n) { return txt(n); }).filter(Boolean).join('\n'),
					quantity: txt(qty),
					unit: qty ? attr(qty, '', 'unitCode') : '',
					net: txt(l, 'LineExtensionAmount'),
					accountingRef: txt(l, 'AccountingCost'),
					periodStart: txt(l, 'InvoicePeriod/StartDate'),
					periodEnd: txt(l, 'InvoicePeriod/EndDate'),
					orderLineRef: txt(l, 'OrderLineReference/LineID'),
					allowances: kids(l, 'AllowanceCharge').map(ublAllowance),
					name: txt(item, 'Name'),
					description: txt(item, 'Description'),
					sellerItemId: txt(item, 'SellersItemIdentification/ID'),
					buyerItemId: txt(item, 'BuyersItemIdentification/ID'),
					standardId: txt(std),
					standardScheme: std ? attr(std, '', 'schemeID') : '',
					classifications: kids(item, 'CommodityClassification').map(function (c) {
						return txt(c, 'ItemClassificationCode');
					}).filter(Boolean),
					origin: txt(item, 'OriginCountry/IdentificationCode'),
					attributes: kids(item, 'AdditionalItemProperty').map(function (a) {
						return { name: txt(a, 'Name'), value: txt(a, 'Value') };
					}),
					taxCategory: txt(item, 'ClassifiedTaxCategory/ID'),
					taxPercent: txt(item, 'ClassifiedTaxCategory/Percent'),
					price: txt(price, 'PriceAmount'),
					priceBaseQty: txt(price, 'BaseQuantity'),
					priceBaseUnit: attr(price, 'BaseQuantity', 'unitCode'),
					grossPrice: txt(price, 'AllowanceCharge/BaseAmount'),
					priceDiscount: txt(price, 'AllowanceCharge/Amount')
				});
				ublLines(l, credit, depth + 1, out);
			});
		});
		return out;
	}

	function parseUbl(root) {
		var credit = root.localName === 'CreditNote';
		var inv = blankInvoice();
		inv.syntax = 'UBL';
		inv.typeCode = txt(root, credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode') || (credit ? '381' : '380');
		inv.number = txt(root, 'ID');
		inv.issueDate = txt(root, 'IssueDate');
		inv.dueDate = txt(root, 'DueDate') || txt(root, 'PaymentMeans/PaymentDueDate');
		inv.currency = txt(root, 'DocumentCurrencyCode') || 'EUR';
		inv.buyerReference = txt(root, 'BuyerReference');
		inv.accountingRef = txt(root, 'AccountingCost');
		inv.periodStart = txt(root, 'InvoicePeriod/StartDate');
		inv.periodEnd = txt(root, 'InvoicePeriod/EndDate');
		inv.orderRef = txt(root, 'OrderReference/ID');
		inv.salesOrderRef = txt(root, 'OrderReference/SalesOrderID');
		inv.contractRef = txt(root, 'ContractDocumentReference/ID');
		inv.projectRef = txt(root, 'ProjectReference/ID');
		inv.despatchRef = txt(root, 'DespatchDocumentReference/ID');
		inv.receivingRef = txt(root, 'ReceiptDocumentReference/ID');
		inv.tenderRef = txt(root, 'OriginatorDocumentReference/ID');
		inv.notes = kids(root, 'Note').map(function (n) { return txt(n); }).filter(Boolean);

		kids(root, 'BillingReference').forEach(function (b) {
			var id = txt(b, 'InvoiceDocumentReference/ID');
			if (id) {
				inv.preceding.push({ id: id, date: txt(b, 'InvoiceDocumentReference/IssueDate') });
			}
		});

		kids(root, 'AdditionalDocumentReference').forEach(function (d) {
			if (txt(d, 'DocumentTypeCode') === '130') {
				inv.objectRef = txt(d, 'ID');
				return;
			}
			inv.attachments.push({
				id: txt(d, 'ID'),
				description: txt(d, 'DocumentDescription'),
				filename: attr(d, 'Attachment/EmbeddedDocumentBinaryObject', 'filename'),
				uri: txt(d, 'Attachment/ExternalReference/URI')
			});
		});

		inv.seller = ublParty(at(root, 'AccountingSupplierParty/Party'), inv);
		inv.buyer = ublParty(at(root, 'AccountingCustomerParty/Party'), null);

		var payee = kid(root, 'PayeeParty');
		if (payee) {
			inv.payee = { name: txt(payee, 'PartyName/Name'), id: '' };
			kids(payee, 'PartyIdentification').forEach(function (pi) {
				if (attr(pi, 'ID', 'schemeID').toUpperCase() === 'SEPA') {
					inv.payment.creditorId = inv.payment.creditorId || txt(pi, 'ID');
				} else {
					inv.payee.id = inv.payee.id || txt(pi, 'ID');
				}
			});
		}

		var rep = kid(root, 'TaxRepresentativeParty');
		if (rep) {
			inv.taxRep = {
				name: txt(rep, 'PartyName/Name'),
				vatId: txt(rep, 'PartyTaxScheme/CompanyID'),
				address: ublAddress(kid(rep, 'PostalAddress'))
			};
		}

		var del = kid(root, 'Delivery');
		if (del) {
			inv.deliveryDate = txt(del, 'ActualDeliveryDate');
			var delAddr = ublAddress(at(del, 'DeliveryLocation/Address'));
			var delName = txt(del, 'DeliveryParty/PartyName/Name');
			if (delAddr || delName) {
				inv.delivery = { name: delName, address: delAddr };
			}
		}

		kids(root, 'PaymentMeans').forEach(function (pm) {
			var pay = inv.payment;
			if (!pay.meansCode) {
				pay.meansCode = txt(pm, 'PaymentMeansCode');
				pay.meansText = attr(pm, 'PaymentMeansCode', 'name');
			}
			pay.remittance = pay.remittance || txt(pm, 'PaymentID');
			kids(pm, 'PayeeFinancialAccount').forEach(function (acc) {
				pay.accounts.push({
					iban: txt(acc, 'ID'),
					name: txt(acc, 'Name'),
					bic: txt(acc, 'FinancialInstitutionBranch/ID')
				});
			});
			pay.mandate = pay.mandate || txt(pm, 'PaymentMandate/ID');
			pay.debitedAccount = pay.debitedAccount || txt(pm, 'PaymentMandate/PayerFinancialAccount/ID');
			pay.card = pay.card || txt(pm, 'CardAccount/PrimaryAccountNumberID');
			pay.cardHolder = pay.cardHolder || txt(pm, 'CardAccount/HolderName');
		});
		inv.payment.terms = kids(root, 'PaymentTerms').map(function (t) {
			return txt(t, 'Note');
		}).filter(Boolean).join('\n');

		inv.allowances = kids(root, 'AllowanceCharge').map(ublAllowance);

		var taxTotals = kids(root, 'TaxTotal');
		var taxTotal = taxTotals.filter(function (t) { return kid(t, 'TaxSubtotal'); })[0] || taxTotals[0] || null;
		kids(taxTotal, 'TaxSubtotal').forEach(function (s) {
			inv.taxes.push({
				base: txt(s, 'TaxableAmount'),
				amount: txt(s, 'TaxAmount'),
				category: txt(s, 'TaxCategory/ID'),
				percent: txt(s, 'TaxCategory/Percent'),
				reason: txt(s, 'TaxCategory/TaxExemptionReason')
			});
		});

		var tot = kid(root, 'LegalMonetaryTotal');
		inv.totals = {
			lineTotal: txt(tot, 'LineExtensionAmount'),
			allowanceTotal: txt(tot, 'AllowanceTotalAmount'),
			chargeTotal: txt(tot, 'ChargeTotalAmount'),
			taxExclusive: txt(tot, 'TaxExclusiveAmount'),
			taxTotal: txt(taxTotal, 'TaxAmount'),
			taxInclusive: txt(tot, 'TaxInclusiveAmount'),
			prepaid: txt(tot, 'PrepaidAmount'),
			rounding: txt(tot, 'PayableRoundingAmount'),
			payable: txt(tot, 'PayableAmount')
		};

		inv.lines = ublLines(root, credit, 0, []);
		return inv;
	}

	/* ---- CII ---- */

	function ciiDate(el, path) {
		var node = path ? at(el, path) : el;
		return node ? (txt(node, 'DateTimeString') || txt(node)) : '';
	}

	function ciiAddress(a) {
		if (!a) {
			return null;
		}
		return {
			lines: [txt(a, 'LineOne'), txt(a, 'LineTwo'), txt(a, 'LineThree')].filter(Boolean),
			postCode: txt(a, 'PostcodeCode'),
			city: txt(a, 'CityName'),
			region: txt(a, 'CountrySubDivisionName'),
			country: txt(a, 'CountryID').toUpperCase()
		};
	}

	function ciiParty(p) {
		if (!p) {
			return null;
		}
		var party = blankParty();
		party.name = txt(p, 'Name');
		party.tradingName = txt(p, 'SpecifiedLegalOrganization/TradingBusinessName');
		party.address = ciiAddress(kid(p, 'PostalTradeAddress'));
		party.legalId = txt(p, 'SpecifiedLegalOrganization/ID');
		party.legalInfo = txt(p, 'Description');
		party.id = txt(p, 'ID') || txt(p, 'GlobalID');
		party.endpoint = txt(p, 'URIUniversalCommunication/URIID');
		var c = kid(p, 'DefinedTradeContact');
		party.contact = {
			name: txt(c, 'PersonName') || txt(c, 'DepartmentName'),
			phone: txt(c, 'TelephoneUniversalCommunication/CompleteNumber'),
			email: txt(c, 'EmailURIUniversalCommunication/URIID')
		};
		kids(p, 'SpecifiedTaxRegistration').forEach(function (r) {
			var id = txt(r, 'ID');
			if (attr(r, 'ID', 'schemeID').toUpperCase() === 'VA') {
				party.vatId = party.vatId || id;
			} else {
				party.taxNumber = party.taxNumber || id;
			}
		});
		return party;
	}

	function ciiAllowance(a) {
		return {
			isCharge: txt(a, 'ChargeIndicator/Indicator').toLowerCase() === 'true',
			amount: txt(a, 'ActualAmount'),
			base: txt(a, 'BasisAmount'),
			percent: txt(a, 'CalculationPercent'),
			reason: txt(a, 'Reason'),
			reasonCode: txt(a, 'ReasonCode')
		};
	}

	function parseCii(root) {
		var inv = blankInvoice();
		inv.syntax = 'CII';
		var doc = kid(root, 'ExchangedDocument');
		var tx = kid(root, 'SupplyChainTradeTransaction');
		var agr = kid(tx, 'ApplicableHeaderTradeAgreement');
		var dlv = kid(tx, 'ApplicableHeaderTradeDelivery');
		var stl = kid(tx, 'ApplicableHeaderTradeSettlement');

		inv.typeCode = txt(doc, 'TypeCode') || '380';
		inv.number = txt(doc, 'ID');
		inv.issueDate = ciiDate(doc, 'IssueDateTime');
		inv.notes = kids(doc, 'IncludedNote').map(function (n) {
			var code = txt(n, 'SubjectCode');
			var content = txt(n, 'Content');
			return content ? (code ? '#' + code + '#' : '') + content : '';
		}).filter(Boolean);

		inv.buyerReference = txt(agr, 'BuyerReference');
		inv.seller = ciiParty(kid(agr, 'SellerTradeParty'));
		inv.buyer = ciiParty(kid(agr, 'BuyerTradeParty'));
		inv.salesOrderRef = txt(agr, 'SellerOrderReferencedDocument/IssuerAssignedID');
		inv.orderRef = txt(agr, 'BuyerOrderReferencedDocument/IssuerAssignedID');
		inv.contractRef = txt(agr, 'ContractReferencedDocument/IssuerAssignedID');
		inv.projectRef = [txt(agr, 'SpecifiedProcuringProject/ID'), txt(agr, 'SpecifiedProcuringProject/Name')]
			.filter(Boolean).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(' - ');

		var rep = kid(agr, 'SellerTaxRepresentativeTradeParty');
		if (rep) {
			inv.taxRep = {
				name: txt(rep, 'Name'),
				vatId: txt(rep, 'SpecifiedTaxRegistration/ID'),
				address: ciiAddress(kid(rep, 'PostalTradeAddress'))
			};
		}

		kids(agr, 'AdditionalReferencedDocument').forEach(function (d) {
			var type = txt(d, 'TypeCode');
			if (type === '130') {
				inv.objectRef = txt(d, 'IssuerAssignedID');
			} else if (type === '50') {
				inv.tenderRef = txt(d, 'IssuerAssignedID');
			} else {
				inv.attachments.push({
					id: txt(d, 'IssuerAssignedID'),
					description: txt(d, 'Name'),
					filename: attr(d, 'AttachmentBinaryObject', 'filename'),
					uri: txt(d, 'URIID')
				});
			}
		});

		inv.deliveryDate = ciiDate(dlv, 'ActualDeliverySupplyChainEvent/OccurrenceDateTime');
		inv.despatchRef = txt(dlv, 'DespatchAdviceReferencedDocument/IssuerAssignedID');
		inv.receivingRef = txt(dlv, 'ReceivingAdviceReferencedDocument/IssuerAssignedID');
		var ship = kid(dlv, 'ShipToTradeParty');
		if (ship) {
			var shipAddr = ciiAddress(kid(ship, 'PostalTradeAddress'));
			if (shipAddr || txt(ship, 'Name')) {
				inv.delivery = { name: txt(ship, 'Name'), address: shipAddr };
			}
		}

		inv.currency = txt(stl, 'InvoiceCurrencyCode') || 'EUR';
		inv.accountingRef = txt(stl, 'ReceivableSpecifiedTradeAccountingAccount/ID');
		inv.periodStart = ciiDate(stl, 'BillingSpecifiedPeriod/StartDateTime');
		inv.periodEnd = ciiDate(stl, 'BillingSpecifiedPeriod/EndDateTime');

		var pay = inv.payment;
		pay.creditorId = txt(stl, 'CreditorReferenceID');
		pay.remittance = txt(stl, 'PaymentReference');
		var payee = kid(stl, 'PayeeTradeParty');
		if (payee) {
			inv.payee = { name: txt(payee, 'Name'), id: txt(payee, 'ID') || txt(payee, 'GlobalID') };
		}
		kids(stl, 'SpecifiedTradeSettlementPaymentMeans').forEach(function (pm) {
			if (!pay.meansCode) {
				pay.meansCode = txt(pm, 'TypeCode');
				pay.meansText = txt(pm, 'Information');
			}
			var acc = kid(pm, 'PayeePartyCreditorFinancialAccount');
			if (acc) {
				pay.accounts.push({
					iban: txt(acc, 'IBANID') || txt(acc, 'ProprietaryID'),
					name: txt(acc, 'AccountName'),
					bic: txt(pm, 'PayeeSpecifiedCreditorFinancialInstitution/BICID')
				});
			}
			pay.debitedAccount = pay.debitedAccount || txt(pm, 'PayerPartyDebtorFinancialAccount/IBANID');
			pay.card = pay.card || txt(pm, 'ApplicableTradeSettlementFinancialCard/ID');
			pay.cardHolder = pay.cardHolder || txt(pm, 'ApplicableTradeSettlementFinancialCard/CardholderName');
		});
		var terms = [];
		kids(stl, 'SpecifiedTradePaymentTerms').forEach(function (t) {
			var d = txt(t, 'Description');
			if (d) {
				terms.push(d);
			}
			inv.dueDate = inv.dueDate || ciiDate(t, 'DueDateDateTime');
			pay.mandate = pay.mandate || txt(t, 'DirectDebitMandateID');
		});
		pay.terms = terms.join('\n');

		kids(stl, 'ApplicableTradeTax').forEach(function (t) {
			inv.taxes.push({
				base: txt(t, 'BasisAmount'),
				amount: txt(t, 'CalculatedAmount'),
				category: txt(t, 'CategoryCode'),
				percent: txt(t, 'RateApplicablePercent'),
				reason: txt(t, 'ExemptionReason')
			});
		});
		inv.allowances = kids(stl, 'SpecifiedTradeAllowanceCharge').map(ciiAllowance);

		kids(stl, 'InvoiceReferencedDocument').forEach(function (d) {
			var id = txt(d, 'IssuerAssignedID');
			if (id) {
				inv.preceding.push({ id: id, date: ciiDate(d, 'FormattedIssueDateTime') });
			}
		});

		var sum = kid(stl, 'SpecifiedTradeSettlementHeaderMonetarySummation');
		var taxTotals = kids(sum, 'TaxTotalAmount');
		var taxTotal = taxTotals.filter(function (t) {
			return (t.getAttribute('currencyID') || '') === inv.currency;
		})[0] || taxTotals[0] || null;
		inv.totals = {
			lineTotal: txt(sum, 'LineTotalAmount'),
			allowanceTotal: txt(sum, 'AllowanceTotalAmount'),
			chargeTotal: txt(sum, 'ChargeTotalAmount'),
			taxExclusive: txt(sum, 'TaxBasisTotalAmount'),
			taxTotal: txt(taxTotal),
			taxInclusive: txt(sum, 'GrandTotalAmount'),
			prepaid: txt(sum, 'TotalPrepaidAmount'),
			rounding: txt(sum, 'RoundingAmount'),
			payable: txt(sum, 'DuePayableAmount')
		};

		kids(tx, 'IncludedSupplyChainTradeLineItem').forEach(function (l) {
			var prod = kid(l, 'SpecifiedTradeProduct');
			var la = kid(l, 'SpecifiedLineTradeAgreement');
			var ls = kid(l, 'SpecifiedLineTradeSettlement');
			var net = kid(la, 'NetPriceProductTradePrice');
			var gross = kid(la, 'GrossPriceProductTradePrice');
			inv.lines.push({
				depth: 0,
				id: txt(l, 'AssociatedDocumentLineDocument/LineID'),
				note: all(l, 'AssociatedDocumentLineDocument/IncludedNote').map(function (n) {
					return txt(n, 'Content');
				}).filter(Boolean).join('\n'),
				quantity: txt(l, 'SpecifiedLineTradeDelivery/BilledQuantity'),
				unit: attr(l, 'SpecifiedLineTradeDelivery/BilledQuantity', 'unitCode'),
				net: txt(ls, 'SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount'),
				accountingRef: txt(ls, 'ReceivableSpecifiedTradeAccountingAccount/ID'),
				periodStart: ciiDate(ls, 'BillingSpecifiedPeriod/StartDateTime'),
				periodEnd: ciiDate(ls, 'BillingSpecifiedPeriod/EndDateTime'),
				orderLineRef: txt(la, 'BuyerOrderReferencedDocument/LineID'),
				allowances: kids(ls, 'SpecifiedTradeAllowanceCharge').map(ciiAllowance),
				name: txt(prod, 'Name'),
				description: txt(prod, 'Description'),
				sellerItemId: txt(prod, 'SellerAssignedID'),
				buyerItemId: txt(prod, 'BuyerAssignedID'),
				standardId: txt(prod, 'GlobalID'),
				standardScheme: attr(prod, 'GlobalID', 'schemeID'),
				classifications: kids(prod, 'DesignatedProductClassification').map(function (c) {
					return txt(c, 'ClassCode');
				}).filter(Boolean),
				origin: txt(prod, 'OriginTradeCountry/ID'),
				attributes: kids(prod, 'ApplicableProductCharacteristic').map(function (a) {
					return { name: txt(a, 'Description'), value: txt(a, 'Value') };
				}),
				taxCategory: txt(ls, 'ApplicableTradeTax/CategoryCode'),
				taxPercent: txt(ls, 'ApplicableTradeTax/RateApplicablePercent'),
				price: txt(net, 'ChargeAmount'),
				priceBaseQty: txt(net, 'BasisQuantity'),
				priceBaseUnit: attr(net, 'BasisQuantity', 'unitCode'),
				grossPrice: txt(gross, 'ChargeAmount'),
				priceDiscount: txt(gross, 'AppliedTradeAllowanceCharge/ActualAmount')
			});
		});
		return inv;
	}

	function parseInvoice(xmlText) {
		var doc = new DOMParser().parseFromString(xmlText, 'application/xml');
		if (doc.getElementsByTagName('parsererror').length || !doc.documentElement) {
			throw new Error('Die Datei ist kein gültiges XML und kann nicht gelesen werden.');
		}
		var root = doc.documentElement;
		var inv;
		if (root.localName === 'Invoice' || root.localName === 'CreditNote') {
			inv = parseUbl(root);
		} else if (root.localName === 'CrossIndustryInvoice') {
			inv = parseCii(root);
		} else if (root.localName === 'CrossIndustryDocument') {
			throw new Error('Diese Rechnung hat das alte Format ZUGFeRD 1.0. Der Viewer liest ZUGFeRD ab Version 2 ' +
				'(Factur-X) und XRechnungen.');
		} else {
			throw new Error('Das ist keine XRechnung: Erwartet wird eine Rechnung im Format UBL oder CII, ' +
				'gefunden wurde das Element „' + clean(root.localName) + '“.');
		}
		if (!inv.seller) {
			inv.seller = blankParty();
		}
		if (!inv.buyer) {
			inv.buyer = blankParty();
		}
		return inv;
	}

	/* ------------------------------------------------------------------ *
	 * 3. Formate und Klartexte
	 * ------------------------------------------------------------------ */

	// Dezimalzahl als Text formatieren, ohne über Gleitkommazahlen zu rechnen.
	function fmtNum(v, minDec, maxDec) {
		if (v === '' || v === null || v === undefined) {
			return '';
		}
		var m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(String(v).trim());
		if (!m || (m[2] === '' && !m[3])) {
			return String(v);
		}
		var frac = m[3] || '';
		if (maxDec !== undefined && frac.length > maxDec) {
			return fmtNum(Number(v).toFixed(maxDec), minDec, maxDec);
		}
		var int = m[2].replace(/^0+(?=\d)/, '') || '0';
		while (frac.length > minDec && frac.charAt(frac.length - 1) === '0') {
			frac = frac.slice(0, -1);
		}
		while (frac.length < minDec) {
			frac += '0';
		}
		var zero = /^0*$/.test(int) && /^0*$/.test(frac);
		int = int.replace(/\B(?=(\d{3})+$)/g, '.');
		return (m[1] === '-' && !zero ? '-' : '') + int + (frac ? ',' + frac : '');
	}

	function isZero(v) {
		return v === '' || v === null || v === undefined || Number(v) === 0;
	}

	function negate(v) {
		v = String(v).trim();
		if (isZero(v)) {
			return v;
		}
		return v.charAt(0) === '-' ? v.slice(1) : '-' + v;
	}

	function curSymbol(code) {
		return code === 'EUR' ? '\u20AC' : code;
	}

	function money(v, cur) {
		return v === '' ? '' : fmtNum(v, 2, 2) + '\u00A0' + curSymbol(cur);
	}

	function percent(v) {
		return fmtNum(v, 0, 2) + '\u00A0%';
	}

	function fmtDate(s) {
		var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s) || /^(\d{4})(\d{2})(\d{2})$/.exec(s);
		return m ? m[3] + '.' + m[2] + '.' + m[1] : s;
	}

	function fmtPeriod(a, b) {
		if (a && b) {
			return a === b ? fmtDate(a) : fmtDate(a) + ' \u2013 ' + fmtDate(b);
		}
		return a ? 'ab ' + fmtDate(a) : (b ? 'bis ' + fmtDate(b) : '');
	}

	function fmtIban(s) {
		var compact = s.replace(/\s+/g, '');
		if (!/^[A-Za-z]{2}\d{2}[A-Za-z0-9]{10,30}$/.test(compact)) {
			return s;
		}
		return compact.toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');
	}

	var UNITS = {
		C62: 'Stk', H87: 'Stk', EA: 'Stk', XPP: 'Stk', NAR: 'Stk', PCE: 'Stk', XSTK: 'Stk',
		HUR: 'Std', MIN: 'Min', SEC: 's', DAY: 'Tag(e)', WEE: 'Wo.', MON: 'Mon.', ANN: 'Jahr(e)',
		KGM: 'kg', GRM: 'g', TNE: 't', MGM: 'mg',
		MTR: 'm', CMT: 'cm', MMT: 'mm', KMT: 'km', MTK: 'm\u00B2', MTQ: 'm\u00B3',
		LTR: 'l', MLT: 'ml', HLT: 'hl',
		KWH: 'kWh', MWH: 'MWh', KWT: 'kW', WHR: 'Wh',
		LS: 'pausch.', SET: 'Set', PR: 'Paar', NPR: 'Paar', P1: '%', E49: 'AT', LM: 'lfm',
		XPK: 'Pack.', PK: 'Pack.', XBX: 'Kiste', XCT: 'Karton', XPX: 'Palette', XBG: 'Beutel',
		XBO: 'Flasche', XRO: 'Rolle', XCS: 'Kiste', XBE: 'B\u00FCndel', XCA: 'Dose'
	};

	function unitName(code) {
		return Object.prototype.hasOwnProperty.call(UNITS, code) ? UNITS[code] : code;
	}

	var PAYMENT_MEANS = {
		'1': 'Nicht festgelegt', '10': 'Barzahlung', '20': 'Scheck', '30': '\u00DCberweisung',
		'31': 'Lastschrift', '42': '\u00DCberweisung', '48': 'Kartenzahlung', '49': 'Lastschrift',
		'54': 'Kreditkarte', '55': 'Debitkarte', '57': 'Dauerauftrag', '58': 'SEPA-\u00DCberweisung',
		'59': 'SEPA-Lastschrift', '68': 'Online-Bezahldienst', '97': 'Verrechnung', 'ZZZ': 'Nach Vereinbarung'
	};

	var DOC_TYPES = {
		'380': 'Rechnung', '381': 'Gutschrift', '384': 'Rechnungskorrektur', '389': 'Gutschrift (Selbstfakturierung)',
		'326': 'Teilrechnung', '875': 'Abschlagsrechnung', '876': 'Teilschlussrechnung', '877': 'Schlussrechnung',
		'386': 'Vorauszahlungsrechnung', '383': 'Belastungsanzeige', '751': 'Rechnungsinformation'
	};

	function docTitle(inv) {
		return DOC_TYPES[inv.typeCode] || 'Rechnung';
	}

	function countryName(code) {
		if (!code) {
			return '';
		}
		try {
			return clean(new Intl.DisplayNames(['de'], { type: 'region' }).of(code)) || code;
		} catch (e) {
			return code;
		}
	}

	function isLeitwegId(s) {
		return /^\d{2,12}(-[A-Za-z0-9]{1,30})?-\d{2}$/.test(s);
	}

	function taxLabel(t, cur) {
		var base = money(t.base, cur);
		switch (t.category) {
			case 'S': return 'zzgl. ' + percent(t.percent) + ' USt auf ' + base;
			case 'Z': return '0 % USt (Nullsatz) auf ' + base;
			case 'E': return 'steuerbefreit: ' + base;
			case 'AE': return 'Reverse Charge, 0 % USt auf ' + base;
			case 'K': return 'innergem. Lieferung, 0 % USt auf ' + base;
			case 'G': return 'Ausfuhr, 0 % USt auf ' + base;
			case 'O': return 'nicht steuerbar: ' + base;
			default: return (t.percent ? percent(t.percent) + ' ' : '') + 'Steuer (' + t.category + ') auf ' + base;
		}
	}

	function termLines(terms) {
		return terms.split('\n').map(function (line) {
			var m = /^#SKONTO#TAGE=(\d+)#PROZENT=([\d.]+)(?:#BASISBETRAG=([\d.]+))?#$/i.exec(line.trim());
			if (!m) {
				return line.trim();
			}
			return fmtNum(m[2], 2, 2) + ' % Skonto bei Zahlung innerhalb von ' + m[1] + ' Tagen' +
				(m[3] ? ' (Basisbetrag ' + fmtNum(m[3], 2, 2) + ')' : '');
		}).filter(Boolean);
	}

	function addressLines(a) {
		if (!a) {
			return [];
		}
		var out = a.lines.slice();
		var city = [a.postCode, a.city].filter(Boolean).join(' ');
		if (city) {
			out.push(city);
		}
		return out;
	}

	function allowanceLabel(a) {
		var label = a.isCharge ? 'Zuschlag' : 'Nachlass';
		if (a.percent && !isZero(a.percent)) {
			label += ' ' + percent(a.percent);
		}
		if (a.reason) {
			label += ' (' + a.reason + ')';
		}
		return label;
	}

	/* ------------------------------------------------------------------ *
	 * 4. Seitenmodell: Zeichenbefehle in Millimetern
	 * ------------------------------------------------------------------ */

	var PT = 0.3528;          // 1 pt in mm
	var LEFT = 25;            // linker Rand
	var RIGHT = 190;          // rechter Rand
	var WIDTH = RIGHT - LEFT;
	var LIMIT = 262;          // unterste Grundlinie des Inhalts
	var TOP_NEXT = 32;        // Beginn des Inhalts auf Folgeseiten

	var INK = '#1a1a1a';
	var GRAY = '#606a73';
	var LIGHT = '#8a939b';
	var RULE = '#c8d0d8';
	var FILL = '#edf1f5';
	var ACCENT = '#075985';
	var RED = '#b3261e';

	var measureDoc = null;
	var widthCache = {};

	function textWidth(str, size, bold) {
		var key = (bold ? 'b' : 'n') + size + '|' + str;
		if (widthCache[key] !== undefined) {
			return widthCache[key];
		}
		if (!measureDoc) {
			measureDoc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
		}
		measureDoc.setFont('helvetica', bold ? 'bold' : 'normal');
		measureDoc.setFontSize(size);
		var w = measureDoc.getTextWidth(str);
		widthCache[key] = w;
		return w;
	}

	function breakWord(word, maxW, size, bold) {
		var parts = [];
		var cur = '';
		for (var i = 0; i < word.length; i++) {
			if (cur && textWidth(cur + word.charAt(i), size, bold) > maxW) {
				parts.push(cur);
				cur = '';
			}
			cur += word.charAt(i);
		}
		if (cur) {
			parts.push(cur);
		}
		return parts;
	}

	function wrap(str, maxW, size, bold) {
		var out = [];
		String(str).split('\n').forEach(function (para) {
			var line = '';
			para.split(' ').forEach(function (word) {
				if (!word) {
					return;
				}
				var candidate = line ? line + ' ' + word : word;
				if (textWidth(candidate, size, bold) <= maxW) {
					line = candidate;
					return;
				}
				if (line) {
					out.push(line);
					line = '';
				}
				if (textWidth(word, size, bold) <= maxW) {
					line = word;
				} else {
					var pieces = breakWord(word, maxW, size, bold);
					line = pieces.pop();
					out.push.apply(out, pieces);
				}
			});
			if (line) {
				out.push(line);
			}
		});
		return out;
	}

	function fit(str, maxW, size, bold) {
		if (textWidth(str, size, bold) <= maxW) {
			return str;
		}
		while (str.length > 1 && textWidth(str + '\u2026', size, bold) > maxW) {
			str = str.slice(0, -1);
		}
		return str + '\u2026';
	}

	function Canvas() {
		this.pages = [];
		this.page = null;
	}
	Canvas.prototype.addPage = function () {
		this.page = [];
		this.pages.push(this.page);
	};
	Canvas.prototype.text = function (x, y, str, o, page) {
		if (!str) {
			return;
		}
		o = o || {};
		(page || this.page).push({
			t: 'text', x: x, y: y, s: str, size: o.size || 8, bold: !!o.bold,
			color: o.color || INK, align: o.align || 'left'
		});
	};
	Canvas.prototype.line = function (x1, y1, x2, y2, w, color, page) {
		(page || this.page).push({ t: 'line', x1: x1, y1: y1, x2: x2, y2: y2, w: w || 0.2, color: color || RULE });
	};
	Canvas.prototype.rect = function (x, y, w, h, fill, page) {
		(page || this.page).push({ t: 'rect', x: x, y: y, w: w, h: h, fill: fill || FILL });
	};

	/* ------------------------------------------------------------------ *
	 * 5. Layout der Rechnung
	 * ------------------------------------------------------------------ */

	// Spalten der Positionstabelle
	var COL_POS = LEFT + 1.5;
	var COL_DESC = LEFT + 12;
	var COL_DESC_W = 68;
	var COL_QTY = 128;      // rechtsbündig
	var COL_PRICE = 150;    // rechtsbündig
	var COL_TAX = 164;      // rechtsbündig
	var COL_TOTAL = RIGHT - 1.5; // rechtsbündig

	function layoutInvoice(inv, meta) {
		var cv = new Canvas();
		var y = 0;
		var cur = inv.currency;
		var seller = inv.seller;
		var buyer = inv.buyer;
		var title = docTitle(inv);
		var isCredit = inv.typeCode === '381';
		var sellerDisplay = seller.tradingName || seller.name;

		function newPage() {
			cv.addPage();
			y = TOP_NEXT;
		}

		function ensure(h) {
			if (y + h > LIMIT) {
				newPage();
				return true;
			}
			return false;
		}

		/* ---- Seite 1: Briefkopf ---- */
		cv.addPage();

		var headSize = 15;
		while (headSize > 9 && textWidth(sellerDisplay, headSize, true) > 100) {
			headSize -= 0.5;
		}
		cv.text(LEFT, 27, fit(sellerDisplay, 100, headSize, true), { size: headSize, bold: true, color: ACCENT });
		if (seller.tradingName && seller.name && seller.name !== seller.tradingName) {
			cv.text(LEFT, 32.5, fit(seller.name, 100, 7, false), { size: 7, color: GRAY });
		}

		var hy = 20;
		var headLines = addressLines(seller.address);
		if (seller.contact.phone) {
			headLines.push('Tel. ' + seller.contact.phone);
		}
		if (seller.contact.email) {
			headLines.push(seller.contact.email);
		}
		headLines.slice(0, 7).forEach(function (l) {
			cv.text(RIGHT, hy, fit(l, 58, 7, false), { size: 7, color: GRAY, align: 'right' });
			hy += 3.3;
		});

		/* ---- Anschriftfeld ---- */
		var back = fit([seller.name || sellerDisplay].concat(addressLines(seller.address)).join(' \u00B7 '), 85, 6, false);
		cv.text(LEFT, 49.5, back, { size: 6, color: GRAY });
		cv.line(LEFT, 50.6, LEFT + Math.min(85, textWidth(back, 6, false)), 50.6, 0.15, LIGHT);

		var ay = 56;
		wrap(buyer.name || buyer.tradingName, 85, 10, true).slice(0, 3).forEach(function (l) {
			cv.text(LEFT, ay, l, { size: 10, bold: true });
			ay += 4.6;
		});
		var addr = [];
		if (buyer.tradingName && buyer.name && buyer.tradingName !== buyer.name) {
			addr.push(buyer.tradingName);
		}
		if (buyer.contact.name) {
			addr.push('z. Hd. ' + buyer.contact.name);
		}
		addr = addr.concat(addressLines(buyer.address));
		if (buyer.address && buyer.address.country && seller.address &&
			buyer.address.country !== seller.address.country) {
			addr.push(countryName(buyer.address.country));
		}
		addr.slice(0, 8).forEach(function (l) {
			cv.text(LEFT, ay, fit(l, 85, 10, false), { size: 10 });
			ay += 4.6;
		});

		/* ---- Informationsblock ---- */
		var info = [];
		function addInfo(label, value, bold) {
			if (value) {
				info.push({ label: label, value: value, bold: bold });
			}
		}
		addInfo(isCredit ? 'Gutschrift-Nr.' : 'Rechnungs-Nr.', inv.number, true);
		addInfo('Datum', fmtDate(inv.issueDate));
		addInfo('Leistungszeitraum', fmtPeriod(inv.periodStart, inv.periodEnd));
		addInfo('Lieferdatum', fmtDate(inv.deliveryDate));
		addInfo('F\u00E4llig am', fmtDate(inv.dueDate));
		addInfo('Kundennummer', buyer.id);
		addInfo(isLeitwegId(inv.buyerReference) ? 'Leitweg-ID' : 'K\u00E4uferreferenz', inv.buyerReference);
		addInfo('Bestellnummer', inv.orderRef);
		addInfo('Auftragsnummer', inv.salesOrderRef);
		addInfo('Vertragsnummer', inv.contractRef);
		addInfo('Projekt', inv.projectRef);
		addInfo('Lieferschein', inv.despatchRef);
		addInfo('Wareneingang', inv.receivingRef);
		addInfo('Vergabenummer', inv.tenderRef);
		addInfo('Objektkennung', inv.objectRef);
		addInfo('Kostenstelle', inv.accountingRef);
		inv.preceding.forEach(function (p) {
			addInfo('Bezug auf Rechnung', p.id + (p.date ? ' vom ' + fmtDate(p.date) : ''));
		});
		addInfo('Ansprechpartner', seller.contact.name);
		addInfo('USt-IdNr. K\u00E4ufer', buyer.vatId);

		var iy = 56;
		info.forEach(function (row) {
			cv.text(125, iy, row.label, { size: 7, color: GRAY });
			wrap(row.value, 40, 8, row.bold).slice(0, 3).forEach(function (l) {
				cv.text(150, iy, l, { size: 8, bold: row.bold });
				iy += 4.4;
			});
		});

		/* ---- Titel ---- */
		y = Math.max(ay, iy, 92) + 7;
		var titleText = title + (inv.number ? ' Nr. ' + inv.number : '');
		cv.text(LEFT, y, fit(titleText, WIDTH, 13, true), { size: 13, bold: true, color: ACCENT });
		y += 7;

		/* ---- Positionstabelle ---- */
		function tableHead() {
			cv.rect(LEFT, y, WIDTH, 6, FILL);
			var o = { size: 7.5, bold: true };
			var r = { size: 7.5, bold: true, align: 'right' };
			cv.text(COL_POS, y + 4.1, 'Pos.', o);
			cv.text(COL_DESC, y + 4.1, 'Bezeichnung', o);
			cv.text(COL_QTY, y + 4.1, 'Menge', r);
			cv.text(COL_PRICE, y + 4.1, 'Einzelpreis', r);
			cv.text(COL_TAX, y + 4.1, 'USt', r);
			cv.text(COL_TOTAL, y + 4.1, 'Gesamtpreis', r);
			y += 6;
		}

		function tablePage() {
			newPage();
			tableHead();
		}

		function lineRows(l) {
			var indent = Math.min(l.depth, 3) * 3;
			var w = COL_DESC_W - indent;
			var rows = [];
			function add(str, o) {
				wrap(str, w, o.size, o.bold).forEach(function (s) {
					rows.push({ s: s, size: o.size, bold: o.bold, color: o.color, step: o.step, x: COL_DESC + indent });
				});
			}
			var main = { size: 8, bold: true, color: INK, step: 3.6 };
			var det = { size: 6.5, bold: false, color: GRAY, step: 2.9 };
			add(l.name || l.description || 'Position ' + l.id, main);
			if (l.description && l.name) {
				add(l.description, det);
			}
			var ids = [];
			if (l.sellerItemId) {
				ids.push('Art.-Nr.: ' + l.sellerItemId);
			}
			if (l.buyerItemId) {
				ids.push('Ihre Art.-Nr.: ' + l.buyerItemId);
			}
			if (l.standardId) {
				ids.push((l.standardScheme === '0160' ? 'GTIN' : 'ID') + ': ' + l.standardId);
			}
			if (ids.length) {
				add(ids.join(' \u00B7 '), det);
			}
			if (l.classifications.length) {
				add('Klassifikation: ' + l.classifications.join(', '), det);
			}
			l.attributes.forEach(function (a) {
				if (a.name || a.value) {
					add([a.name, a.value].filter(Boolean).join(': '), det);
				}
			});
			var period = fmtPeriod(l.periodStart, l.periodEnd);
			if (period) {
				add('Zeitraum: ' + period, det);
			}
			if (l.orderLineRef) {
				add('Bestellposition: ' + l.orderLineRef, det);
			}
			if (l.accountingRef) {
				add('Kostenstelle: ' + l.accountingRef, det);
			}
			if (l.origin) {
				add('Ursprungsland: ' + countryName(l.origin), det);
			}
			if (l.priceDiscount && !isZero(l.priceDiscount)) {
				add('Listenpreis ' + fmtNum(l.grossPrice, 2, 4) + ', Preisnachlass ' + fmtNum(l.priceDiscount, 2, 4), det);
			}
			l.allowances.forEach(function (a) {
				add(allowanceLabel(a) + ': ' + money(a.isCharge ? a.amount : negate(a.amount), cur), det);
			});
			if (l.note) {
				add(l.note, det);
			}
			return rows;
		}

		tableHead();
		inv.lines.forEach(function (l) {
			var rows = lineRows(l);
			var hasBase = l.priceBaseQty && !isZero(l.priceBaseQty) && Number(l.priceBaseQty) !== 1;
			if (hasBase && rows.length < 2) {
				rows.push({ s: '', size: 6.5, step: 2.9, x: COL_DESC });
			}
			var height = 4.2 + 2.4;
			rows.forEach(function (r, i) {
				if (i) {
					height += r.step;
				}
			});
			if (y + height > LIMIT && height <= 80) {
				tablePage();
			}

			y += 4.2;
			if (y > LIMIT) {
				tablePage();
				y += 4.2;
			}
			var num = { size: 8, align: 'right' };
			cv.text(COL_POS, y, fit(l.id, 9.5, 8, false), { size: 8 });
			if (l.quantity) {
				cv.text(COL_QTY, y, fmtNum(l.quantity, 2, 4) + (l.unit ? ' ' + unitName(l.unit) : ''), num);
			}
			cv.text(COL_PRICE, y, fmtNum(l.price, 2, 4), num);
			cv.text(COL_TAX, y, l.taxPercent !== '' ? percent(l.taxPercent) : l.taxCategory, num);
			cv.text(COL_TOTAL, y, fmtNum(l.net, 2, 2), num);

			rows.forEach(function (r, i) {
				if (i) {
					y += r.step;
					if (y > LIMIT) {
						tablePage();
						y += 4.2;
					}
				}
				cv.text(r.x, y, r.s, r);
				if (i === 1 && hasBase) {
					cv.text(COL_PRICE, y, 'je ' + fmtNum(l.priceBaseQty, 0, 4) + ' ' +
						unitName(l.priceBaseUnit || l.unit), { size: 6.5, color: GRAY, align: 'right' });
				}
			});
			y += 2.4;
			cv.line(LEFT, y, RIGHT, y, 0.15, RULE);
		});
		cv.line(LEFT, y, RIGHT, y, 0.35, LIGHT);
		y += 5;

		/* ---- Summenblock ---- */
		var tot = inv.totals;
		var sums = [];
		var SX = 106;
		function addSum(label, value, o) {
			o = o || {};
			var room = COL_TOTAL - SX - textWidth(value, 8, !!o.bold) - 4;
			sums.push({ lines: wrap(label, room, o.big ? 10 : 8, !!o.bold), value: value, bold: !!o.bold, rule: !!o.rule, big: !!o.big });
		}
		if (tot.lineTotal !== '') {
			addSum('Summe Positionen', money(tot.lineTotal, cur));
		}
		if (inv.allowances.length) {
			inv.allowances.forEach(function (a) {
				addSum(allowanceLabel(a), money(a.isCharge ? a.amount : negate(a.amount), cur));
			});
		} else {
			if (!isZero(tot.allowanceTotal)) {
				addSum('Nachl\u00E4sse', money(negate(tot.allowanceTotal), cur));
			}
			if (!isZero(tot.chargeTotal)) {
				addSum('Zuschl\u00E4ge', money(tot.chargeTotal, cur));
			}
		}
		if (tot.taxExclusive !== '') {
			addSum('Nettobetrag', money(tot.taxExclusive, cur), { rule: true });
		}
		inv.taxes.forEach(function (t) {
			addSum(taxLabel(t, cur), money(t.amount, cur));
		});
		if (!inv.taxes.length && tot.taxTotal !== '') {
			addSum('Umsatzsteuer', money(tot.taxTotal, cur));
		}
		if (tot.taxInclusive !== '') {
			addSum('Gesamtbetrag (brutto)', money(tot.taxInclusive, cur), { bold: true, rule: true });
		}
		if (!isZero(tot.prepaid)) {
			addSum('abzgl. bereits gezahlt', money(negate(tot.prepaid), cur));
		}
		if (!isZero(tot.rounding)) {
			addSum('Rundung', money(tot.rounding, cur));
		}
		if (tot.payable !== '') {
			addSum(isCredit ? 'Gutschriftsbetrag' : 'Zahlbetrag', money(tot.payable, cur), { big: true });
		}

		var sumH = 0;
		sums.forEach(function (s) {
			s.h = s.big ? 8.5 : 4.6 + (s.lines.length - 1) * 3.6;
			sumH += s.h;
		});
		ensure(sumH + 2);
		sums.forEach(function (s) {
			if (s.big) {
				y += 1;
				cv.rect(SX - 2, y, RIGHT - SX + 2, 7.5, FILL);
				cv.line(SX - 2, y, RIGHT, y, 0.35, ACCENT);
				cv.line(SX - 2, y + 7.5, RIGHT, y + 7.5, 0.35, ACCENT);
				cv.text(SX, y + 5.1, s.lines[0], { size: 10, bold: true, color: ACCENT });
				cv.text(COL_TOTAL, y + 5.1, s.value, { size: 10, bold: true, color: ACCENT, align: 'right' });
				y += 7.5;
				return;
			}
			if (s.rule) {
				cv.line(SX - 2, y + 0.6, RIGHT, y + 0.6, 0.2, LIGHT);
			}
			var by = y + 3.9;
			s.lines.forEach(function (l, i) {
				cv.text(SX, by + i * 3.6, l, { size: 8, bold: s.bold });
			});
			cv.text(COL_TOTAL, by, s.value, { size: 8, bold: s.bold, align: 'right' });
			y += s.h;
		});
		y += 7;

		/* ---- Abschnitte unter der Tabelle ---- */
		// Ein Abschnitt bleibt mit seinem Inhalt zusammen, solange dieser auf eine Seite passt.
		function section(name, bodyHeight) {
			ensure(8 + Math.min(bodyHeight || 5, 150));
			cv.text(LEFT, y, name, { size: 8.5, bold: true, color: ACCENT });
			cv.line(LEFT, y + 1.6, RIGHT, y + 1.6, 0.15, RULE);
			y += 6.2;
		}

		function keyValue(label, value, maxWidth) {
			if (!value) {
				return;
			}
			var lines = wrap(value, maxWidth || RIGHT - 62, 8, false);
			lines.forEach(function (l, i) {
				ensure(4.2);
				if (i === 0) {
					cv.text(LEFT, y, label, { size: 7, color: GRAY });
				}
				cv.text(62, y, l, { size: 8 });
				y += 4.2;
			});
		}

		function keyValueHeight(pairs, maxWidth) {
			var h = 0;
			pairs.forEach(function (p) {
				if (p[1]) {
					h += wrap(p[1], maxWidth || RIGHT - 62, 8, false).length * 4.2;
				}
			});
			return h;
		}

		function paragraphsHeight(texts) {
			var h = 0;
			texts.forEach(function (t) {
				h += wrap(t, WIDTH, 8, false).length * 3.8 + 1.6;
			});
			return h;
		}

		function paragraph(text) {
			wrap(text, WIDTH, 8, false).forEach(function (l) {
				ensure(4);
				cv.text(LEFT, y, l, { size: 8 });
				y += 3.8;
			});
			y += 1.6;
		}

		var pay = inv.payment;

		/**
		 * GiroCode nach EPC069-12 aus den Zahlungsangaben der Rechnung.
		 * Nur für Rechnungen in Euro mit positivem Zahlbetrag, Überweisung und gültiger IBAN.
		 */
		function giroQr() {
			var G = window.FprGiro;
			var acc = pay.accounts[0];
			if (!G || !acc || isCredit || meta.giro === false || inv.currency !== 'EUR' || typeof TextEncoder === 'undefined') {
				return null;
			}
			if (pay.meansCode && pay.meansCode !== '30' && pay.meansCode !== '58') {
				return null;
			}
			var iban = String(acc.iban || '').replace(/\s+/g, '').toUpperCase();
			var m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(inv.totals.payable || '').trim());
			if (!m || G.ibanError(iban)) {
				return null;
			}
			var cents = Number(m[1]) * 100 + Number(((m[2] || '') + '00').slice(0, 2));
			var oneLine = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
			var name = oneLine(acc.name || (inv.payee && inv.payee.name) || inv.seller.name).slice(0, 70);
			var bic = String(acc.bic || '').replace(/\s+/g, '').toUpperCase();
			if (!cents || !name) {
				return null;
			}
			var text = G.payload({
				name: name,
				iban: iban,
				bic: /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic) ? bic : '',
				cents: cents,
				text: oneLine(pay.remittance || inv.number).slice(0, 140)
			});
			var bytes = new TextEncoder().encode(text);
			return bytes.length > 331 ? null : G.makeQr(bytes);
		}

		var terms = termLines(pay.terms);
		var meansName = PAYMENT_MEANS[pay.meansCode] || pay.meansText || '';
		if (terms.length || meansName || pay.accounts.length || pay.remittance || pay.mandate || pay.card) {
			var pairs = [['Zahlungsbedingungen', terms.join('\n')], ['Zahlungsart', meansName]];
			pay.accounts.forEach(function (acc) {
				pairs.push(['Kontoinhaber', acc.name], ['IBAN', fmtIban(acc.iban)], ['BIC', acc.bic]);
			});
			pairs.push(
				['Verwendungszweck', pay.remittance],
				['Mandatsreferenz', pay.mandate],
				['Gl\u00E4ubiger-ID', pay.creditorId],
				['Belastetes Konto', fmtIban(pay.debitedAccount)],
				['Karte', [pay.card, pay.cardHolder].filter(Boolean).join(' \u00B7 ')]
			);
			// GiroCode (EPC-QR-Code) für die Überweisung, wenn die Rechnung dafür taugt.
			var qr = giroQr();
			var QR = 30;
			var kvWidth = qr ? RIGHT - 62 - QR - 6 : 0;
			var kvHeight = keyValueHeight(pairs, kvWidth);
			section('Zahlungsinformationen', qr ? Math.max(kvHeight, QR + 8) : kvHeight);
			var qrPage = cv.page;
			var qrTop = y - 3;
			pairs.forEach(function (p) {
				keyValue(p[0], p[1], kvWidth);
			});
			if (qr) {
				var qx = RIGHT - QR;
				var mod = QR / qr.size;
				for (var qr_r = 0; qr_r < qr.size; qr_r++) {
					for (var qr_c = 0; qr_c < qr.size; qr_c++) {
						if (!qr.modules[qr_r][qr_c]) {
							continue;
						}
						var run = 1;
						while (qr_c + run < qr.size && qr.modules[qr_r][qr_c + run]) {
							run++;
						}
						// Minimal überlappen, damit zwischen den Feldern keine hellen Haarlinien entstehen.
						cv.rect(qx + qr_c * mod, qrTop + qr_r * mod, run * mod + 0.02, mod + 0.02, '#000000', qrPage);
						qr_c += run;
					}
				}
				cv.text(qx, qrTop + QR + 3.2, 'GiroCode zum Bezahlen', { size: 6, bold: true, color: GRAY }, qrPage);
				cv.text(qx, qrTop + QR + 5.8, 'aus den Rechnungsdaten erzeugt', { size: 5.5, color: GRAY }, qrPage);
				if (cv.page === qrPage) {
					y = Math.max(y, qrTop + QR + 8);
				}
			}
			y += 3;
		}

		var reasons = inv.taxes.filter(function (t) { return t.reason; });
		var notes = inv.notes.map(function (n) { return n.replace(/^#[A-Za-z0-9]{2,4}#/, '').trim(); }).filter(Boolean);
		if (reasons.length || notes.length) {
			var hints = reasons.map(function (t) { return 'Steuerhinweis: ' + t.reason; }).concat(notes);
			section('Hinweise', paragraphsHeight(hints));
			hints.forEach(paragraph);
			y += 1.5;
		}

		if (inv.delivery) {
			section('Lieferanschrift');
			paragraph([inv.delivery.name].concat(addressLines(inv.delivery.address)).filter(Boolean).join(', '));
			y += 1.5;
		}

		if (inv.payee && inv.payee.name && inv.payee.name !== seller.name) {
			section('Zahlungsempf\u00E4nger');
			paragraph(inv.payee.name + (inv.payee.id ? ' (Kennung ' + inv.payee.id + ')' : ''));
			y += 1.5;
		}

		if (inv.taxRep && inv.taxRep.name) {
			section('Steuerlicher Vertreter des Verk\u00E4ufers');
			paragraph([inv.taxRep.name].concat(addressLines(inv.taxRep.address)).filter(Boolean).join(', ') +
				(inv.taxRep.vatId ? ' \u00B7 USt-IdNr. ' + inv.taxRep.vatId : ''));
			y += 1.5;
		}

		if (inv.attachments.length) {
			var files = inv.attachments.map(function (a) {
				var parts = [a.id, a.description].filter(Boolean).join(' \u2013 ');
				var where = a.filename || a.uri;
				return parts + (where ? (parts ? ' (' + where + ')' : where) : '');
			}).filter(Boolean);
			section('Anlagen', paragraphsHeight(files));
			files.forEach(paragraph);
		}

		/* ---- Kopf, Fußzeile und Marken auf allen Seiten ---- */
		var footCols = [[], [], [], []];
		footCols[0] = [seller.name || sellerDisplay].concat(addressLines(seller.address));
		if (seller.address && seller.address.country && seller.address.country !== 'DE') {
			footCols[0].push(countryName(seller.address.country));
		}
		if (seller.contact.name) {
			footCols[1].push(seller.contact.name);
		}
		if (seller.contact.phone) {
			footCols[1].push('Tel.: ' + seller.contact.phone);
		}
		if (seller.contact.email) {
			footCols[1].push(seller.contact.email);
		}
		if (seller.vatId) {
			footCols[2].push('USt-IdNr.: ' + seller.vatId);
		}
		if (seller.taxNumber) {
			footCols[2].push('Steuernr.: ' + seller.taxNumber);
		}
		if (seller.legalId) {
			footCols[2].push('Register: ' + seller.legalId);
		}
		if (seller.legalInfo) {
			footCols[2].push(seller.legalInfo);
		}
		if (pay.accounts.length) {
			var acc0 = pay.accounts[0];
			footCols[3].push(acc0.name || seller.name || sellerDisplay);
			if (acc0.iban) {
				footCols[3].push('IBAN: ' + fmtIban(acc0.iban));
			}
			if (acc0.bic) {
				footCols[3].push('BIC: ' + acc0.bic);
			}
		}
		var footX = [LEFT, 67, 109, 150];
		var footW = [39, 39, 38, 40];

		var total = cv.pages.length;
		cv.pages.forEach(function (page, idx) {
			// Hinweiszeilen oben
			cv.text(LEFT, 8, meta.notice || ('Lesbare Ansicht einer XRechnung (' + inv.syntax +
				') \u2013 rechtlich ma\u00DFgeblich ist allein die XML-Datei.'), { size: 6, bold: true, color: RED }, page);
			cv.text(LEFT, 10.6, fit('Ansicht erzeugt am ' + meta.created + (meta.fileName ? ' \u00B7 Datei: ' + meta.fileName : ''),
				WIDTH, 5.5, false), { size: 5.5, color: RED }, page);
			if (meta.hash) {
				cv.text(LEFT, 13.2, 'SHA-256 der XML-Datei: ' + meta.hash, { size: 5.5, color: RED }, page);
			}

			if (idx === 0) {
				// Falz- und Lochmarken
				cv.line(4, 105, 8, 105, 0.15, LIGHT, page);
				cv.line(4, 210, 8, 210, 0.15, LIGHT, page);
				cv.line(4, 148.5, 10, 148.5, 0.15, LIGHT, page);
			} else {
				cv.text(LEFT, 23, fit(titleText, 110, 9, true), { size: 9, bold: true, color: ACCENT }, page);
				cv.text(RIGHT, 23, fit(sellerDisplay, 50, 8, false), { size: 8, color: GRAY, align: 'right' }, page);
				cv.line(LEFT, 25, RIGHT, 25, 0.15, RULE, page);
			}

			// Fußzeile
			cv.line(LEFT, 268, RIGHT, 268, 0.2, LIGHT, page);
			footCols.forEach(function (col, c) {
				var fy = 271.6;
				var count = 0;
				col.forEach(function (entry, i) {
					wrap(entry, footW[c], 6, i === 0).forEach(function (l) {
						if (count < 6) {
							cv.text(footX[c], fy, l, { size: 6, bold: i === 0, color: i === 0 ? INK : GRAY }, page);
							fy += 2.7;
							count++;
						}
					});
				});
			});
			cv.text(LEFT, 291, meta.credit, { size: 6, color: LIGHT }, page);
			cv.text(RIGHT, 291, 'Seite ' + (idx + 1) + ' von ' + total, { size: 6, color: GRAY, align: 'right' }, page);
		});

		return { pages: cv.pages, title: titleText };
	}

	/* ------------------------------------------------------------------ *
	 * 6. Ausgabe: SVG-Vorschau und PDF aus denselben Zeichenbefehlen
	 * ------------------------------------------------------------------ */

	var SVG_NS = 'http://www.w3.org/2000/svg';

	function svgEl(name, attrs) {
		var el = document.createElementNS(SVG_NS, name);
		Object.keys(attrs).forEach(function (k) {
			el.setAttribute(k, attrs[k]);
		});
		return el;
	}

	function renderSvg(page, label) {
		var svg = svgEl('svg', { viewBox: '0 0 210 297', 'class': 'fpr-xrv-page', role: 'img', 'aria-label': label });
		svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 210, height: 297, fill: '#fff' }));
		page.forEach(function (op) {
			if (op.t === 'rect') {
				svg.appendChild(svgEl('rect', { x: op.x, y: op.y, width: op.w, height: op.h, fill: op.fill }));
			} else if (op.t === 'line') {
				svg.appendChild(svgEl('line', {
					x1: op.x1, y1: op.y1, x2: op.x2, y2: op.y2, stroke: op.color, 'stroke-width': op.w
				}));
			} else {
				var a = {
					x: op.x, y: op.y, fill: op.color,
					'font-size': (op.size * PT).toFixed(3),
					'font-weight': op.bold ? 700 : 400
				};
				if (op.align === 'right') {
					a['text-anchor'] = 'end';
				}
				// Breite wie im PDF erzwingen, damit Vorschau und PDF auch mit anderer Schrift übereinstimmen.
				if (op.s.length > 1) {
					a.textLength = textWidth(op.s, op.size, op.bold).toFixed(3);
					a.lengthAdjust = 'spacingAndGlyphs';
				}
				var t = svgEl('text', a);
				t.textContent = op.s;
				svg.appendChild(t);
			}
		});
		return svg;
	}

	function renderPdf(layout) {
		var doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
		layout.pages.forEach(function (page, idx) {
			if (idx) {
				doc.addPage();
			}
			page.forEach(function (op) {
				if (op.t === 'rect') {
					doc.setFillColor(op.fill);
					doc.rect(op.x, op.y, op.w, op.h, 'F');
				} else if (op.t === 'line') {
					doc.setDrawColor(op.color);
					doc.setLineWidth(op.w);
					doc.line(op.x1, op.y1, op.x2, op.y2);
				} else {
					doc.setFont('helvetica', op.bold ? 'bold' : 'normal');
					doc.setFontSize(op.size);
					doc.setTextColor(op.color);
					doc.text(op.s, op.x, op.y, { align: op.align });
				}
			});
		});
		doc.setProperties({ title: layout.title, creator: 'XRechnung Viewer' });
		return doc;
	}

	/* ------------------------------------------------------------------ *
	 * 7. Datei lesen
	 * ------------------------------------------------------------------ */

	var MAX_BYTES = 20 * 1024 * 1024;

	function decodeXml(buffer) {
		var bytes = new Uint8Array(buffer);
		var enc = 'utf-8';
		if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
			enc = 'utf-16le';
		} else if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
			enc = 'utf-16be';
		} else {
			var head = '';
			for (var i = 0; i < Math.min(bytes.length, 200); i++) {
				head += String.fromCharCode(bytes[i]);
			}
			var m = /^\s*(?:\xEF\xBB\xBF)?<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(head);
			if (m) {
				enc = m[1].toLowerCase();
			}
		}
		var text;
		try {
			text = new TextDecoder(enc).decode(bytes);
		} catch (e) {
			text = new TextDecoder('utf-8').decode(bytes);
		}
		return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
	}

	/* ------------------------------------------------------------------ *
	 * 7b. ZUGFeRD: eingebettete XML aus einer PDF-Datei herauslösen
	 * ------------------------------------------------------------------ */

	function isPdf(buffer) {
		var h = new Uint8Array(buffer.slice(0, 5));
		return h[0] === 0x25 && h[1] === 0x50 && h[2] === 0x44 && h[3] === 0x46;
	}

	function inflate(bytes) {
		if (typeof window.DecompressionStream !== 'function') {
			return Promise.reject(new Error('Dieser Browser kann PDF-Dateien nicht entpacken. Bitte einen aktuellen Browser verwenden.'));
		}
		var ds = new window.DecompressionStream('deflate');
		var writer = ds.writable.getWriter();
		writer.write(bytes).catch(function () {});
		writer.close().catch(function () {});
		var reader = ds.readable.getReader();
		var chunks = [];
		function pump() {
			return reader.read().then(function (r) {
				if (r.done) {
					return null;
				}
				chunks.push(r.value);
				return pump();
			});
		}
		// Ein Fehler ganz am Ende (z. B. ein überzähliges Byte) soll die schon gelesenen Daten nicht verwerfen.
		return pump().catch(function (e) {
			if (!chunks.length) {
				throw e;
			}
		}).then(function () {
			var total = 0;
			chunks.forEach(function (c) {
				total += c.length;
			});
			var out = new Uint8Array(total);
			var pos = 0;
			chunks.forEach(function (c) {
				out.set(c, pos);
				pos += c.length;
			});
			return out;
		});
	}

	// Ende eines Wörterbuchs << ... >> ab Position p (zeigt auf "<<"); -1, wenn keines gefunden wird.
	function pdfDictEnd(text, p) {
		var depth = 0;
		var limit = Math.min(text.length, p + 200000);
		for (var i = p; i < limit; i++) {
			var c = text.charAt(i);
			if (c === '(') {
				var level = 1;
				for (i++; i < limit && level > 0; i++) {
					var d = text.charAt(i);
					if (d === '\\') {
						i++;
					} else if (d === '(') {
						level++;
					} else if (d === ')') {
						level--;
					}
				}
				i--;
			} else if (c === '<' && text.charAt(i + 1) === '<') {
				depth++;
				i++;
			} else if (c === '>' && text.charAt(i + 1) === '>') {
				depth--;
				i++;
				if (depth === 0) {
					return i + 1;
				}
			}
		}
		return -1;
	}

	// Alle Stream-Objekte der PDF: { dict, start, len }.
	function pdfStreams(text) {
		var list = [];
		var re = /(\d+)[ \t\r\n]+(\d+)[ \t\r\n]+obj\b/g;
		var m;
		while ((m = re.exec(text))) {
			var p = re.lastIndex;
			while (/[ \t\r\n]/.test(text.charAt(p))) {
				p++;
			}
			if (text.substr(p, 2) !== '<<') {
				continue;
			}
			var end = pdfDictEnd(text, p);
			if (end < 0) {
				continue;
			}
			var q = end;
			while (/[ \t\r\n]/.test(text.charAt(q))) {
				q++;
			}
			if (text.substr(q, 6) !== 'stream') {
				continue;
			}
			q += 6;
			if (text.charAt(q) === '\r') {
				q++;
			}
			if (text.charAt(q) === '\n') {
				q++;
			}
			var dict = text.slice(p, end);
			var len = -1;
			var lm = /\/Length[ \t\r\n]+(\d+)(?:[ \t\r\n]+(\d+)[ \t\r\n]+R)?/.exec(dict);
			if (lm && lm[2] !== undefined) {
				var ref = new RegExp('(?:^|[\\r\\n \\t])' + lm[1] + '[ \\t\\r\\n]+' + lm[2] + '[ \\t\\r\\n]+obj[ \\t\\r\\n]+(\\d+)').exec(text);
				len = ref ? parseInt(ref[1], 10) : -1;
			} else if (lm) {
				len = parseInt(lm[1], 10);
			}
			if (len < 0 || !/^[\r\n]{0,2}endstream/.test(text.substr(q + len, 12))) {
				var stop = text.indexOf('endstream', q);
				if (stop < 0) {
					continue;
				}
				len = stop - q;
				if (text.charAt(q + len - 1) === '\n') {
					len--;
				}
				if (text.charAt(q + len - 1) === '\r') {
					len--;
				}
			}
			list.push({ dict: dict, start: q, len: len });
			re.lastIndex = q + len;
		}
		return list;
	}

	/**
	 * Sucht in einer PDF die eingebettete Rechnung (ZUGFeRD / Factur-X / XRechnung).
	 * Liefert { buffer, name } der XML-Datei.
	 */
	function extractInvoiceXml(buffer) {
		var bytes = new Uint8Array(buffer);
		var text = new TextDecoder('latin1').decode(bytes);
		var streams = pdfStreams(text).filter(function (s) {
			return s.len > 20 && s.len <= MAX_BYTES &&
				!/\/Subtype[ \t\r\n]*\/Image|\/Length1\b|\/Type[ \t\r\n]*\/(XObject|ObjStm|XRef|Metadata)\b/.test(s.dict);
		});
		var marked = streams.filter(function (s) {
			return /\/Type[ \t\r\n]*\/EmbeddedFile\b/.test(s.dict);
		});
		var rest = streams.filter(function (s) {
			return marked.indexOf(s) === -1;
		}).slice(0, 400);
		var queue = marked.concat(rest);
		var nameMatch = /\/U?F[ \t\r\n]*\(([^()\\]{1,80}\.xml)\)/i.exec(text);

		function decode(s) {
			var raw = bytes.subarray(s.start, s.start + s.len);
			var fm = /\/Filter[ \t\r\n]*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(s.dict);
			var filters = fm ? (fm[1].match(/\/[A-Za-z0-9]+/g) || []) : [];
			if (!filters.length) {
				return Promise.resolve(raw);
			}
			if (filters.length === 1 && /^\/(FlateDecode|Fl)$/.test(filters[0])) {
				return inflate(raw);
			}
			return Promise.resolve(null);
		}

		function next(i) {
			if (i >= queue.length) {
				if (/\/Encrypt[ \t\r\n]*(<<|\d+[ \t\r\n]+\d+[ \t\r\n]+R)/.test(text)) {
					throw new Error('Diese PDF-Datei ist verschl\u00FCsselt und kann nicht gelesen werden.');
				}
				throw new Error('In dieser PDF-Datei steckt keine eingebettete Rechnung. Es ist vermutlich ein gew\u00F6hnliches PDF ' +
					'und keine ZUGFeRD-Rechnung.');
			}
			return decode(queue[i]).catch(function () {
				return null;
			}).then(function (data) {
				if (data && data.length > 20) {
					var head = new TextDecoder('latin1').decode(data.subarray(0, 6000)).replace(/\u0000/g, '');
					if (/<(?:[A-Za-z0-9_.-]+:)?(CrossIndustryInvoice|CrossIndustryDocument|Invoice|CreditNote)[\s>]/.test(head)) {
						var copy = new Uint8Array(data.length);
						copy.set(data);
						return { buffer: copy.buffer, name: nameMatch ? nameMatch[1] : 'eingebettete XML-Datei' };
					}
				}
				return next(i + 1);
			});
		}
		return Promise.resolve().then(function () {
			return next(0);
		});
	}

	function sha256(buffer) {
		if (!window.crypto || !window.crypto.subtle) {
			return Promise.resolve('');
		}
		return window.crypto.subtle.digest('SHA-256', buffer).then(function (digest) {
			return Array.prototype.map.call(new Uint8Array(digest), function (b) {
				return (b < 16 ? '0' : '') + b.toString(16);
			}).join('');
		}).catch(function () {
			return '';
		});
	}

	function nowText() {
		var d = new Date();
		function p(n) {
			return (n < 10 ? '0' : '') + n;
		}
		return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear() + ', ' +
			p(d.getHours()) + ':' + p(d.getMinutes()) + ' Uhr';
	}

	/* ------------------------------------------------------------------ *
	 * 8. Oberfläche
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

	function initViewer(root) {
		if (root.getAttribute('data-ready')) {
			return;
		}
		root.setAttribute('data-ready', '1');
		root.textContent = '';

		var sampleUrl = root.getAttribute('data-sample') || '';
		var site = root.getAttribute('data-site') || '';
		var credit = 'PDF erstellt mit dem XRechnung Viewer' + (site ? ' auf ' + site : '');
		var current = null; // { layout, baseName }

		/* Ablagefläche */
		var drop = el('div', 'fpr-xrv-drop');
		var input = el('input');
		input.type = 'file';
		input.accept = '.xml,.pdf,text/xml,application/xml,application/pdf';
		input.className = 'fpr-xrv-input';
		input.id = 'fpr-xrv-file-' + Math.random().toString(36).slice(2, 8);

		drop.appendChild(el('p', 'fpr-xrv-drop-title', 'XRechnung (XML) oder ZUGFeRD-PDF hier ablegen'));
		var pick = el('label', 'fpr-xrv-btn fpr-xrv-btn-primary', 'Datei ausw\u00E4hlen');
		pick.setAttribute('for', input.id);
		drop.appendChild(pick);
		if (sampleUrl) {
			var sample = el('button', 'fpr-xrv-link', 'Beispielrechnung ansehen');
			sample.type = 'button';
			sample.addEventListener('click', function () {
				setBusy(true);
				fetch(sampleUrl).then(function (r) {
					if (!r.ok) {
						throw new Error('Die Beispielrechnung konnte nicht geladen werden.');
					}
					return r.arrayBuffer();
				}).then(function (buf) {
					return show(buf, 'beispiel-xrechnung.xml');
				}).catch(fail);
			});
			drop.appendChild(sample);
		}
		drop.appendChild(el('p', 'fpr-xrv-privacy',
			'Die Datei bleibt auf diesem Ger\u00E4t: Sie wird nur im Browser verarbeitet und nicht hochgeladen.'));

		var msg = el('div', 'fpr-xrv-msg');
		msg.setAttribute('role', 'alert');
		msg.hidden = true;

		/* Ergebnis */
		var result = el('div', 'fpr-xrv-result');
		result.hidden = true;
		var bar = el('div', 'fpr-xrv-bar');
		var barInfo = el('div', 'fpr-xrv-bar-info');
		var barTitle = el('strong', 'fpr-xrv-bar-title');
		var barFile = el('span', 'fpr-xrv-bar-file');
		barInfo.appendChild(barTitle);
		barInfo.appendChild(barFile);
		var actions = el('div', 'fpr-xrv-actions');
		var btnSave = el('button', 'fpr-xrv-btn fpr-xrv-btn-primary', 'PDF speichern');
		var btnOpen = el('button', 'fpr-xrv-btn', 'PDF \u00F6ffnen');
		var btnXml = el('button', 'fpr-xrv-btn', 'XML speichern');
		var btnOther = el('label', 'fpr-xrv-btn', 'Andere Datei');
		btnSave.type = 'button';
		btnOpen.type = 'button';
		btnXml.type = 'button';
		btnXml.hidden = true;
		btnOther.setAttribute('for', input.id);
		actions.appendChild(btnSave);
		actions.appendChild(btnOpen);
		actions.appendChild(btnXml);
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
			msg.textContent = (err && err.message) || 'Die Datei konnte nicht verarbeitet werden.';
			msg.hidden = false;
		}

		// Nimmt eine XML-Datei oder eine ZUGFeRD-PDF entgegen.
		function show(buffer, fileName) {
			msg.hidden = true;
			if (isPdf(buffer)) {
				return extractInvoiceXml(buffer).then(function (found) {
					return showXml(found.buffer, fileName, found.name);
				});
			}
			return Promise.resolve().then(function () {
				return showXml(buffer, fileName, '');
			});
		}

		// embedded: Name der XML-Datei, wenn sie aus einer PDF stammt.
		function showXml(buffer, fileName, embedded) {
			if (!window.jspdf || !window.jspdf.jsPDF) {
				throw new Error('Die PDF-Bibliothek wurde nicht geladen. Bitte die Seite neu laden.');
			}
			var inv = parseInvoice(decodeXml(buffer));
			return sha256(buffer).then(function (hash) {
				var layout = layoutInvoice(inv, {
					created: nowText(),
					fileName: clean(fileName + (embedded ? ' (darin ' + embedded + ')' : '')),
					hash: hash,
					credit: credit,
					notice: embedded ? 'Ansicht der in einer ZUGFeRD-PDF eingebetteten XML-Datei (' + inv.syntax +
						') \u2013 bei Abweichungen vom sichtbaren PDF gelten die XML-Daten.' : ''
				});
				var base = (inv.number || fileName.replace(/\.(xml|pdf)$/i, '') || 'rechnung')
					.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'rechnung';
				current = { layout: layout, baseName: base, xml: embedded ? buffer : null };
				btnXml.hidden = !embedded;

				pages.textContent = '';
				layout.pages.forEach(function (page, i) {
					pages.appendChild(renderSvg(page, 'Seite ' + (i + 1) + ' von ' + layout.pages.length));
				});
				barTitle.textContent = layout.title;
				barFile.textContent = fileName + ' \u00B7 ' + (embedded ? 'ZUGFeRD-PDF, eingebettet: ' + embedded + ' \u00B7 ' : '') +
					inv.syntax + ' \u00B7 ' +
					(layout.pages.length === 1 ? '1 Seite' : layout.pages.length + ' Seiten');
				result.hidden = false;
				root.classList.add('fpr-xrv-loaded');
				setBusy(false);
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
				return show(buf, file.name);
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
			if (current) {
				renderPdf(current.layout).save(current.baseName + '.pdf');
			}
		});
		btnXml.addEventListener('click', function () {
			if (current && current.xml) {
				var url = URL.createObjectURL(new Blob([current.xml], { type: 'application/xml' }));
				var a = el('a');
				a.href = url;
				a.download = current.baseName + '.xml';
				document.body.appendChild(a);
				a.click();
				a.remove();
				setTimeout(function () {
					URL.revokeObjectURL(url);
				}, 10000);
			}
		});
		btnOpen.addEventListener('click', function () {
			if (current) {
				var url = renderPdf(current.layout).output('bloburl');
				if (!window.open(url, '_blank')) {
					renderPdf(current.layout).save(current.baseName + '.pdf');
				}
			}
		});

		// Für Tests und eigene Einbindungen: Datei per Skript übergeben.
		root.fprXrvLoad = loadFile;
		root.fprXrvShow = function (buffer, name) {
			setBusy(true);
			return show(buffer, name).catch(function (e) {
				fail(e);
				throw e;
			});
		};
		root.fprXrvXml = function () {
			return current ? current.xml : null;
		};
		root.fprXrvPdf = function () {
			return current ? renderPdf(current.layout) : null;
		};
	}

	function initAll() {
		Array.prototype.forEach.call(document.querySelectorAll('.fpr-xrv:not(.fpr-xre):not(.fpr-xrz):not(.fpr-xrp):not(.fpr-gc):not(.fpr-br):not(.fpr-of):not(.fpr-qr):not(.fpr-sk):not(.fpr-cm):not(.fpr-pw)'), initViewer);
	}

	// Vom E-Rechnung-Ersteller (ersteller.js) mitbenutzte Funktionen.
	window.FprXrv = {
		parseInvoice: parseInvoice,
		layoutInvoice: layoutInvoice,
		renderSvg: renderSvg,
		renderPdf: renderPdf,
		decodeXml: decodeXml,
		sha256: sha256,
		isPdf: isPdf,
		extractInvoiceXml: extractInvoiceXml,
		nowText: nowText,
		isLeitwegId: isLeitwegId,
		// Vom E-Rechnung-Prüfer (pruefer.js) für das Prüfprotokoll mitbenutzt.
		Canvas: Canvas,
		wrap: wrap,
		fit: fit,
		textWidth: textWidth,
		clean: clean,
		maxBytes: MAX_BYTES
	};

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', initAll);
	} else {
		initAll();
	}
})();
