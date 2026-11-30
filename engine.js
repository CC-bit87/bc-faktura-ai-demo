/*
 * Browser port of the checking and matching rules in src/bcfaktura (validate.py,
 * matching.py). The Python package is the real tool; this file only powers the
 * web demo. tests/test_web_parity.py runs both on the same invoices and fails if
 * they disagree.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BCF = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const LINE_TOLERANCE = 0.05;
  const TOTAL_TOLERANCE = 0.1;
  const VENDOR_NAME_THRESHOLD = 0.85;
  const ITEM_NAME_THRESHOLD = 0.8;
  const HISTORY_THRESHOLD = 0.7;
  const AMBIGUITY_MARGIN = 0.03;
  const CVR_WEIGHTS = [2, 7, 6, 5, 4, 3, 2, 1];

  const num = (v) => Number(v);
  const kr = (v) =>
    num(v).toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const iso = (d) => d; // dates are ISO strings throughout

  // ---- validate.py ----------------------------------------------------------

  function isValidCvr(cvr) {
    if (!/^[1-9]\d{7}$/.test(cvr)) return false;
    let sum = 0;
    for (let i = 0; i < 8; i++) sum += Number(cvr[i]) * CVR_WEIGHTS[i];
    return sum % 11 === 0;
  }

  function addDays(isoDate, days) {
    const d = new Date(isoDate + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function validate(inv, today) {
    const findings = [];
    const add = (severity, code, message) => findings.push({ severity, code, message });

    if (!inv.lines.length) add("error", "no_lines", "Fakturaen har ingen linjer.");

    inv.lines.forEach((line, idx) => {
      const i = idx + 1;
      const expected = num(line.quantity) * num(line.unit_price);
      if (Math.abs(expected - num(line.line_amount)) > LINE_TOLERANCE + 1e-9) {
        add("error", "line_sum",
          `Linje ${i} (${line.description}): ${kr(line.quantity)} x ${kr(line.unit_price)} = ` +
          `${kr(expected)}, men linjebeløbet er ${kr(line.line_amount)}.`);
      }
      if (inv.currency === "DKK" && ![0, 25].includes(num(line.vat_percent))) {
        add("warning", "vat_rate",
          `Linje ${i} har ${line.vat_percent}% moms, som ikke er en dansk standardsats.`);
      }
    });

    const linesTotal = inv.lines.reduce((s, l) => s + num(l.line_amount), 0);
    if (inv.lines.length && Math.abs(linesTotal - num(inv.subtotal)) > TOTAL_TOLERANCE + 1e-9) {
      add("error", "subtotal",
        `Linjerne giver ${kr(linesTotal)}, men fakturaens subtotal er ${kr(inv.subtotal)}.`);
    }
    const expectedVat = inv.lines.reduce(
      (s, l) => s + (num(l.line_amount) * num(l.vat_percent)) / 100, 0);
    if (inv.lines.length && Math.abs(expectedVat - num(inv.vat_amount)) > TOTAL_TOLERANCE + 1e-9) {
      add("error", "vat_amount",
        `Momsen burde være ${kr(expectedVat)} ud fra linjerne, men fakturaen siger ` +
        `${kr(inv.vat_amount)}.`);
    }
    if (Math.abs(num(inv.subtotal) + num(inv.vat_amount) - num(inv.total)) >
        TOTAL_TOLERANCE + 1e-9) {
      add("error", "total",
        `Subtotal ${kr(inv.subtotal)} + moms ${kr(inv.vat_amount)} giver ikke totalen ` +
        `${kr(inv.total)}.`);
    }

    if (!inv.vendor_cvr) add("warning", "cvr_missing", "Der står intet CVR-nummer på fakturaen.");
    else if (!isValidCvr(inv.vendor_cvr)) {
      add("warning", "cvr_invalid",
        `CVR ${inv.vendor_cvr} består ikke kontrolcifferet (modulus 11).`);
    }

    if (inv.invoice_date > today) {
      add("warning", "date_future", `Fakturadatoen ${iso(inv.invoice_date)} er i fremtiden.`);
    } else if (inv.invoice_date < addDays(today, -365)) {
      add("warning", "date_old", `Fakturadatoen ${iso(inv.invoice_date)} er over et år gammel.`);
    }
    if (inv.due_date && inv.due_date < inv.invoice_date) {
      add("error", "due_before_invoice", "Forfaldsdatoen ligger før fakturadatoen.");
    }
    return findings;
  }

  // ---- difflib.SequenceMatcher.ratio(), ported for identical scores --------

  function ratio(aStr, bStr) {
    const a = Array.from(aStr);
    const b = Array.from(bStr);
    const la = a.length;
    const lb = b.length;
    if (la + lb === 0) return 1;

    const b2j = new Map();
    b.forEach((ch, j) => {
      if (!b2j.has(ch)) b2j.set(ch, []);
      b2j.get(ch).push(j);
    });
    if (lb >= 200) {
      // difflib's "autojunk": very common characters are ignored as match seeds.
      const ntest = Math.floor(lb / 100) + 1;
      for (const [ch, idxs] of [...b2j]) if (idxs.length > ntest) b2j.delete(ch);
    }

    function longest(alo, ahi, blo, bhi) {
      let besti = alo;
      let bestj = blo;
      let bestsize = 0;
      let j2len = new Map();
      for (let i = alo; i < ahi; i++) {
        const next = new Map();
        for (const j of b2j.get(a[i]) || []) {
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j2len.get(j - 1) || 0) + 1;
          next.set(j, k);
          if (k > bestsize) {
            besti = i - k + 1;
            bestj = j - k + 1;
            bestsize = k;
          }
        }
        j2len = next;
      }
      while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
        besti--; bestj--; bestsize++;
      }
      while (besti + bestsize < ahi && bestj + bestsize < bhi &&
             a[besti + bestsize] === b[bestj + bestsize]) {
        bestsize++;
      }
      return [besti, bestj, bestsize];
    }

    let matches = 0;
    const queue = [[0, la, 0, lb]];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop();
      const [i, j, k] = longest(alo, ahi, blo, bhi);
      if (k) {
        matches += k;
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    return (2 * matches) / (la + lb);
  }

  // ---- matching.py ----------------------------------------------------------

  const W = "\\p{L}\\p{N}\\p{M}_"; // what Python's \w matches
  const LEGAL_FORMS = new RegExp(
    `(?<![${W}])(?:(?:a/s|aps|ivs|i/s|k/s|p/s|amba|ltd|gmbh|ab|as)(?![${W}])` +
    `|a\\.m\\.b\\.a\\.(?=[${W}]))`, "gu");
  const NON_WORD = new RegExp(`[^${W}]+`, "gu");

  const normalise = (name) =>
    name.toLowerCase().replace(LEGAL_FORMS, " ").replace(NON_WORD, " ").trim()
      .split(/\s+/u).filter(Boolean).join(" ");
  const similarity = (a, b) => ratio(normalise(a), normalise(b));
  const digits = (v) => String(v || "").replace(/\D/g, "");
  const isBlocked = (row) => !["", "False", "false"].includes(String(row.blocked ?? "").trim());
  const pct = (x) => `${Math.round(x * 100)}%`;

  function bestBy(rows, score) {
    let best = null;
    for (const row of rows) {
      const s = score(row);
      if (best === null || s > best[0]) best = [s, row];
    }
    return best;
  }

  function matchVendor(name, cvr, vendors) {
    const toVendor = (r) => ({ id: r.id, number: r.number, display_name: r.displayName,
                               cvr: digits(r.taxRegistrationNumber) || null });
    const blocked = (r) => isBlocked(r)
      ? [{ severity: "error", code: "vendor_blocked",
           message: `Kreditor ${r.number} er spærret (${r.blocked}) i BC.` }]
      : [];

    if (cvr) {
      const byCvr = vendors.filter((r) => digits(r.taxRegistrationNumber) === cvr);
      if (byCvr.length === 1) {
        const r = byCvr[0];
        return { vendor: toVendor(r), reason: `CVR ${cvr} matcher kreditor ${r.number}`,
                 findings: blocked(r) };
      }
      if (byCvr.length > 1) {
        const numbers = byCvr.map((r) => r.number).join(", ");
        return { vendor: null, reason: "CVR-nummeret findes på flere kreditorer", findings: [{
          severity: "error", code: "vendor_duplicate_cvr",
          message: `CVR ${cvr} står på flere kreditorer (${numbers}). Ryd op i stamdata.` }] };
      }
    }

    // Stable sort, highest score first, like Python's sorted(reverse=True).
    const scored = vendors.map((r) => [similarity(name, r.displayName), r])
      .sort((x, y) => y[0] - x[0]);
    if (scored.length && scored[0][0] >= VENDOR_NAME_THRESHOLD) {
      const [bestScore, best] = scored[0];
      const runnerUp = scored.length > 1 ? scored[1][0] : 0;
      if (bestScore - runnerUp >= AMBIGUITY_MARGIN) {
        const findings = blocked(best);
        if (cvr) {
          findings.push({ severity: "warning", code: "vendor_cvr_missing_in_bc",
            message: `Kreditor ${best.number} blev fundet på navn, men CVR ${cvr} står ikke ` +
                     "på kreditorkortet. Overvej at tilføje det." });
        }
        return { vendor: toVendor(best),
                 reason: `Navnet ligner kreditor ${best.number} (${pct(bestScore)})`, findings };
      }
    }
    return { vendor: null, reason: "Ingen kreditor fundet", findings: [{
      severity: "error", code: "vendor_not_found",
      message: `Kunne ikke finde '${name}'${cvr ? ` (CVR ${cvr})` : ""} blandt kreditorerne ` +
               "i BC. Opret kreditoren først." }] };
  }

  function historyFromInvoices(invoices) {
    const out = [];
    for (const inv of invoices) {
      for (const l of inv.purchaseInvoiceLines || []) {
        if ((l.lineType === "Item" || l.lineType === "Account") && l.lineObjectNumber) {
          out.push({ description: l.description || "", target: l.lineType,
                     number: String(l.lineObjectNumber) });
        }
      }
    }
    return out;
  }

  function matchLine(line, items, history) {
    const active = items.filter((i) => !isBlocked(i));
    if (line.supplier_item_no) {
      for (const item of active) {
        if (line.supplier_item_no === item.number || line.supplier_item_no === item.gtin) {
          return { target: "Item", number: item.number,
                   reason: `Varenummer ${line.supplier_item_no} findes i BC` };
        }
      }
    }
    if (history.length) {
      const [score, past] = bestBy(history, (h) => similarity(line.description, h.description));
      if (score >= HISTORY_THRESHOLD) {
        return { target: past.target, number: past.number,
                 reason: `Samme slags linje som tidligere: '${past.description}'` };
      }
    }
    if (active.length) {
      const [score, item] = bestBy(active, (i) => similarity(line.description, i.displayName));
      if (score >= ITEM_NAME_THRESHOLD) {
        return { target: "Item", number: item.number,
                 reason: `Beskrivelsen ligner vare ${item.number} (${pct(score)})` };
      }
    }
    const accounts = history.filter((h) => h.target === "Account");
    if (accounts.length) {
      const counts = new Map();
      for (const h of accounts) counts.set(h.number, (counts.get(h.number) || 0) + 1);
      let top = null;
      for (const [n, c] of counts) if (top === null || c > top[1]) top = [n, c];
      return { target: "Account", number: top[0],
               reason: `Leverandørens faste konto (${top[1]} af ${accounts.length} tidligere ` +
                       "kontolinjer)" };
    }
    return null;
  }

  function matchLines(lines, items, history) {
    const matched = [];
    const findings = [];
    lines.forEach((line, idx) => {
      let result = matchLine(line, items, history);
      if (result === null) {
        findings.push({ severity: "error", code: "line_unmatched",
          message: `Linje ${idx + 1} (${line.description}) kunne ikke konteres automatisk.` });
        result = { target: "Comment", number: null, reason: "Ikke konteret" };
      }
      matched.push({ source: line, ...result });
    });
    return { matched, findings };
  }

  // ---- pipeline.py, against an in-memory Business Central -------------------

  function analyse(inv, bc, today) {
    const findings = validate(inv, today);
    const vm = matchVendor(inv.vendor_name, inv.vendor_cvr, bc.vendors);
    findings.push(...vm.findings);

    let history = [];
    if (vm.vendor) {
      const existing = bc.purchaseInvoices.find((p) =>
        p.vendorNumber === vm.vendor.number && p.vendorInvoiceNumber === inv.invoice_number);
      if (existing) {
        findings.push({ severity: "error", code: "duplicate",
          message: `Faktura ${inv.invoice_number} fra ${vm.vendor.number} findes allerede i BC ` +
                   `som ${existing.number} (status ${existing.status}).` });
      }
      history = historyFromInvoices(
        bc.purchaseInvoices.filter((p) => p.vendorNumber === vm.vendor.number)
          .sort((x, y) => (x.invoiceDate < y.invoiceDate ? 1 : x.invoiceDate > y.invoiceDate ? -1 : 0))
          .slice(0, 10));
    }
    const lm = matchLines(inv.lines, bc.items, history);
    findings.push(...lm.findings);
    return {
      invoice: inv, vendor: vm.vendor, vendor_reason: vm.reason, lines: lm.matched, findings,
      has_errors: findings.some((f) => f.severity === "error"),
    };
  }

  function createDraft(result, bc) {
    if (result.has_errors || !result.vendor) throw new Error("Kladden oprettes ikke ved fejl.");
    const number = String(Math.max(108000, ...bc.purchaseInvoices.map((p) => Number(p.number))) + 1);
    const inv = result.invoice;
    const draft = {
      id: `draft-${number}`, number, status: "Draft", vendorNumber: result.vendor.number,
      vendorInvoiceNumber: inv.invoice_number, invoiceDate: inv.invoice_date,
      purchaseInvoiceLines: result.lines.map((l) => ({
        lineType: l.target, lineObjectNumber: l.number, description: l.source.description,
        quantity: num(l.source.quantity), directUnitCost: num(l.source.unit_price),
      })),
      totalAmountIncludingTax: num(inv.total),
    };
    bc.purchaseInvoices.push(draft);
    return draft;
  }

  return { isValidCvr, validate, ratio, normalise, similarity, matchVendor, matchLine,
           analyse, createDraft, kr };
});
