/* Browser port of src/bcfaktura/ubl.py: OIOUBL 2.1 / Peppol BIS 3 invoices. */
(function (root) {
  "use strict";

  const NS = {
    inv: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
    cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
    cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  };

  // Follow a path like "cac:Item/cbc:Name" through direct children only, like ElementTree.
  function find(node, path) {
    let current = node;
    for (const step of path.split("/")) {
      const [prefix, local] = step.split(":");
      current = Array.from(current?.children || []).find(
        (c) => c.namespaceURI === NS[prefix] && c.localName === local) || null;
      if (!current) return null;
    }
    return current;
  }
  const findAll = (node, step) => {
    const [prefix, local] = step.split(":");
    return Array.from(node.children).filter(
      (c) => c.namespaceURI === NS[prefix] && c.localName === local);
  };
  const text = (node, path) => {
    const v = find(node, path)?.textContent.trim();
    return v ? v : null;
  };
  const amount = (v, fallback) => {
    if (v === null || v === undefined) {
      if (fallback === undefined) throw new Error("Mangler et beløb i e-fakturaen.");
      return fallback;
    }
    if (!/^-?\d+(\.\d+)?$/.test(v)) throw new Error(`Ugyldigt beløb: '${v}'`);
    return v;
  };
  const digitsOrNull = (v) => (v ? v.replace(/\D/g, "") || null : null);

  function parseLine(node) {
    const quantity = amount(text(node, "cbc:InvoicedQuantity"), "1");
    const lineAmount = amount(text(node, "cbc:LineExtensionAmount"));
    const price = text(node, "cac:Price/cbc:PriceAmount");
    const base = Number(amount(text(node, "cac:Price/cbc:BaseQuantity"), "1"));
    let unitPrice;
    if (price !== null) unitPrice = String(Number(amount(price)) / base);
    else if (Number(quantity)) unitPrice = String(Number(lineAmount) / Number(quantity));
    else unitPrice = lineAmount;
    const vat = text(node, "cac:Item/cac:ClassifiedTaxCategory/cbc:Percent") ||
                text(node, "cac:TaxTotal/cac:TaxSubtotal/cac:TaxCategory/cbc:Percent");
    return {
      description: text(node, "cac:Item/cbc:Description") || text(node, "cac:Item/cbc:Name") ||
                   "(uden beskrivelse)",
      quantity, unit_price: unitPrice, line_amount: lineAmount, vat_percent: amount(vat, "25"),
      supplier_item_no: text(node, "cac:Item/cac:SellersItemIdentification/cbc:ID"),
    };
  }

  function parseUbl(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) {
      throw new Error("Filen er ikke gyldig XML.");
    }
    const rootEl = doc.documentElement;
    if (rootEl.namespaceURI !== NS.inv || rootEl.localName !== "Invoice") {
      throw new Error(`Filen er ikke en UBL-faktura (rod-element: ${rootEl.localName}).`);
    }
    const party = find(rootEl, "cac:AccountingSupplierParty/cac:Party");
    if (!party) throw new Error("E-fakturaen mangler leverandøren (AccountingSupplierParty).");
    const totals = find(rootEl, "cac:LegalMonetaryTotal");
    if (!totals) throw new Error("E-fakturaen mangler LegalMonetaryTotal.");
    const required = (path) => {
      const v = text(rootEl, path);
      if (!v) throw new Error(`Mangler ${path} i e-fakturaen.`);
      return v;
    };
    const customization = text(rootEl, "cbc:CustomizationID") || "";
    return {
      vendor_name: text(party, "cac:PartyName/cbc:Name") ||
                   text(party, "cac:PartyLegalEntity/cbc:RegistrationName") ||
                   "(ukendt leverandør)",
      vendor_cvr: digitsOrNull(text(party, "cac:PartyLegalEntity/cbc:CompanyID") ||
                               text(party, "cac:PartyTaxScheme/cbc:CompanyID") ||
                               text(party, "cbc:EndpointID")),
      invoice_number: required("cbc:ID"),
      invoice_date: required("cbc:IssueDate"),
      due_date: text(rootEl, "cbc:DueDate") || text(rootEl, "cac:PaymentMeans/cbc:PaymentDueDate"),
      currency: (text(rootEl, "cbc:DocumentCurrencyCode") || "DKK").toUpperCase(),
      lines: findAll(rootEl, "cac:InvoiceLine").map(parseLine),
      subtotal: amount(text(totals, "cbc:TaxExclusiveAmount") ||
                       text(totals, "cbc:LineExtensionAmount")),
      vat_amount: amount(text(rootEl, "cac:TaxTotal/cbc:TaxAmount"), "0"),
      total: amount(text(totals, "cbc:TaxInclusiveAmount") || text(totals, "cbc:PayableAmount")),
      source: customization.includes("peppol") ? "peppol" : "oioubl",
    };
  }

  root.parseUbl = parseUbl;
})(typeof self !== "undefined" ? self : this);
