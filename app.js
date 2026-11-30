/* UI for the web demo. The rules live in engine.js and ubl.js. */
(function () {
  "use strict";

  const DEMO = window.DEMO;
  const { analyse, createDraft, kr } = window.BCF;

  const LABELS = {
    "01_nordisk_kontor_NK-56002.pdf": ["Kontorartikler", "En ren faktura med varer og et gebyr"],
    "02_vejle_fragt_F-9044.pdf": ["Fragt", "Konteres ud fra leverandørens tidligere fakturaer"],
    "03_elektro_syd_ES-1187.pdf": ["Elektronik", "Der er gemt en regnefejl i den"],
    "04_skyhuset_SH-2026-11.xml": ["Webhotel", "E-faktura, og kreditoren mangler CVR i BC"],
    "05_vejle_fragt_F-8930_dublet.xml": ["Fragt igen", "Den er allerede bogført i BC"],
  };
  const STEP_GROUPS = [
    ["read", "Fakturaen er læst", []],
    ["check", "Beløb, moms, CVR og datoer er regnet efter",
      ["no_lines", "line_sum", "subtotal", "vat_amount", "total", "vat_rate", "cvr_missing",
       "cvr_invalid", "date_future", "date_old", "due_before_invoice"]],
    ["vendor", "Kreditoren er fundet i Business Central",
      ["vendor_blocked", "vendor_duplicate_cvr", "vendor_not_found", "vendor_cvr_missing_in_bc"]],
    ["dup", "Tjekket for dubletter", ["duplicate"]],
    ["lines", "Hver linje har fået en vare eller konto", ["line_unmatched", "line_default_account"]],
  ];
  const TARGET = { Item: "Vare", Account: "Konto", Comment: "Ingen" };
  const SOURCE = {
    "pdf+llm": "PDF læst af sprogmodel",
    oioubl: "OIOUBL e-faktura, læst direkte",
    peppol: "Peppol e-faktura, læst direkte",
  };

  const $ = (sel) => document.querySelector(sel);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const sleep = (ms) => new Promise((r) => setTimeout(r, reduceMotion ? 0 : ms));

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c != null) node.append(c);
    return node;
  }

  let bc = clone(DEMO.bc);
  let run = 0; // cancels an animation when a new invoice is picked

  // ---- Business Central table ------------------------------------------------

  function renderBc(highlight) {
    const vendorName = (n) => bc.vendors.find((v) => v.number === n)?.displayName || n;
    const rows = [...bc.purchaseInvoices].sort((a, b) => Number(b.number) - Number(a.number));
    const body = $("#bc-table tbody");
    body.replaceChildren(...rows.map((p) => {
      const total = p.totalAmountIncludingTax ?? 1.25 * (p.purchaseInvoiceLines || []).reduce(
        (s, l) => s + (l.lineType === "Comment" ? 0 : l.quantity * l.directUnitCost), 0);
      const isDraft = p.status === "Draft";
      return el("tr", { class: p.number === highlight ? "new" : "" },
        el("td", { text: p.number }),
        el("td", { text: `${p.vendorNumber} ${vendorName(p.vendorNumber)}` }),
        el("td", { text: p.vendorInvoiceNumber }),
        el("td", { text: p.invoiceDate }),
        el("td", { class: "num", text: kr(total) }),
        el("td", {}, el("span", { class: `status ${isDraft ? "draft" : ""}`,
                                  text: isDraft ? "Kladde" : "Betalt" })));
    }));
  }

  // ---- picking an invoice -----------------------------------------------------

  function renderSamples() {
    $("#samples").replaceChildren(...DEMO.samples.map((s) => {
      const [title, hint] = LABELS[s.file] || [s.file, ""];
      const button = el("button", { class: "sample", type: "button", "aria-pressed": "false" },
        el("span", { class: "kind", text: s.kind === "pdf" ? "PDF" : "E-faktura" }),
        el("strong", { text: title }),
        el("span", { class: "hint", text: hint }));
      button.addEventListener("click", () => pickSample(s, button));
      return button;
    }));
  }

  function markPicked(button) {
    document.querySelectorAll(".sample").forEach((b) => b.setAttribute("aria-pressed", "false"));
    if (button) button.setAttribute("aria-pressed", "true");
    // Clear the previous result at once, so it never shows next to a new invoice.
    run++;
    $("#steps").replaceChildren();
    $("#result").replaceChildren();
  }

  async function pickSample(sample, button) {
    markPicked(button);
    const url = `samples/${encodeURIComponent(sample.file)}`;
    if (sample.kind === "pdf") {
      showPdf(url, sample.file);
      await process(clone(sample.extraction));
    } else {
      try {
        const xml = await (await fetch(url)).text();
        await showAndProcessXml(xml, sample.file);
      } catch (err) {
        showError(err);
      }
    }
  }

  async function pickFile(file) {
    markPicked(null);
    if (!/\.xml$/i.test(file.name)) {
      showError(new Error("Demoen kan kun læse e-fakturaer (.xml) selv. PDF'er kræver " +
        "sprogmodellen, som kører i det rigtige program."));
      return;
    }
    await showAndProcessXml(await file.text(), file.name);
  }

  async function showAndProcessXml(xml, name) {
    let invoice = null;
    try {
      invoice = window.parseUbl(xml);
    } catch (err) {
      showXml(xml, name, null);
      showError(err);
      return;
    }
    showXml(xml, name, invoice);
    await process(invoice);
  }

  // ---- left panel: the document ----------------------------------------------

  function showPdf(url, name) {
    $("#work").hidden = false;
    $("#doc").replaceChildren(
      el("img", { class: "preview", src: url.replace(/\.pdf$/, ".png"),
                  alt: `Første side af fakturaen ${name}` }),
      el("a", { class: "open", href: url, target: "_blank", rel: "noopener",
                text: "Åbn PDF'en i et nyt vindue" }));
  }

  // An e-invoice is data, so draw it as a readable invoice and keep the XML one click away.
  function showXml(xml, name, inv) {
    $("#work").hidden = false;
    const raw = el("details", { class: "raw" },
      el("summary", { text: "Vis selve XML-filen" }),
      el("pre", { text: xml.length > 20000 ? xml.slice(0, 20000) + "\n…" : xml }));
    const intro = el("p", { class: "reason", text: `${name} er en e-faktura. Den er data og ` +
      "ikke et billede, så den kan læses præcist uden AI. Herunder er den vist som en faktura." });
    if (!inv) {
      raw.open = true;
      $("#doc").replaceChildren(intro, raw);
      return;
    }
    const sheet = el("div", { class: "sheet" },
      el("div", { class: "sheet-head" },
        el("div", {}, el("strong", { text: inv.vendor_name }),
           el("div", { text: inv.vendor_cvr ? `CVR-nr. ${inv.vendor_cvr}` : "Intet CVR-nr." })),
        el("div", { class: "sheet-meta" },
          el("strong", { text: "FAKTURA" }),
          el("div", { text: `Nr. ${inv.invoice_number}` }),
          el("div", { text: `Dato ${inv.invoice_date}` }),
          inv.due_date ? el("div", { text: `Forfald ${inv.due_date}` }) : null)),
      el("table", {},
        el("thead", {}, el("tr", {},
          el("th", { text: "Beskrivelse" }), el("th", { class: "num", text: "Antal" }),
          el("th", { class: "num", text: "Á pris" }), el("th", { class: "num", text: "Beløb" }))),
        el("tbody", {}, inv.lines.map((l) => el("tr", {},
          el("td", { text: l.description }),
          el("td", { class: "num", text: kr(l.quantity) }),
          el("td", { class: "num", text: kr(l.unit_price) }),
          el("td", { class: "num", text: kr(l.line_amount) }))))),
      el("dl", { class: "sheet-total" },
        el("dt", { text: "Subtotal" }), el("dd", { text: kr(inv.subtotal) }),
        el("dt", { text: "Moms" }), el("dd", { text: kr(inv.vat_amount) }),
        el("dt", { text: `Total ${inv.currency}` }), el("dd", { text: kr(inv.total) })));
    $("#doc").replaceChildren(intro, sheet, raw);
  }

  function showError(err) {
    $("#work").hidden = false;
    $("#steps").replaceChildren();
    $("#result").replaceChildren(el("p", { class: "error-box", text: err.message }));
  }

  // ---- right panel: what the tool does -----------------------------------------

  async function process(invoice) {
    const myRun = ++run;
    const result = analyse(invoice, bc, DEMO.today);
    const codes = new Map(result.findings.map((f) => [f.code, f.severity]));

    $("#result").replaceChildren();
    const items = STEP_GROUPS.map(([key, label]) =>
      el("li", { "data-step": key }, el("span", { class: "mark", text: "·" }), el("span", { text: label })));
    $("#steps").replaceChildren(...items);
    $("#work").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });

    for (const [i, [, , group]] of STEP_GROUPS.entries()) {
      await sleep(350);
      if (myRun !== run) return;
      const severities = group.map((c) => codes.get(c)).filter(Boolean);
      const state = severities.includes("error") ? "err" : severities.includes("warning") ? "warn" : "ok";
      items[i].classList.add("done", state);
      items[i].firstChild.textContent = { ok: "✓", warn: "!", err: "✗" }[state];
      if (i === 0) items[i].append(" ", el("small", { text: `(${SOURCE[invoice.source] || invoice.source})` }));
    }
    await sleep(200);
    if (myRun !== run) return;
    renderResult(result);
  }

  function renderResult(result) {
    const inv = result.invoice;
    const facts = el("dl", { class: "facts" },
      el("dt", { text: "Leverandør" }), el("dd", { text: inv.vendor_name }),
      el("dt", { text: "Kreditor i BC" }),
      el("dd", {}, result.vendor ? `${result.vendor.number} ${result.vendor.display_name}` : "Ikke fundet",
         el("div", { class: "reason", text: result.vendor_reason })),
      el("dt", { text: "Fakturanr." }), el("dd", { text: inv.invoice_number }),
      el("dt", { text: "Dato" }), el("dd", { text: inv.invoice_date + (inv.due_date ? `, forfald ${inv.due_date}` : "") }),
      el("dt", { text: "Total" }),
      el("dd", { text: `${kr(inv.subtotal)} + moms ${kr(inv.vat_amount)} = ${kr(inv.total)} ${inv.currency}` }));

    const table = el("div", { class: "table-scroll" }, el("table", {},
      el("thead", {}, el("tr", {},
        el("th", { text: "Linje" }), el("th", { class: "num", text: "Antal" }),
        el("th", { class: "num", text: "Beløb" }), el("th", { text: "Bogføres på" }))),
      el("tbody", {}, result.lines.map((l) => el("tr", {},
        el("td", { text: l.source.description }),
        el("td", { class: "num", text: kr(l.source.quantity) }),
        el("td", { class: "num", text: kr(l.source.line_amount) }),
        el("td", {},
          el("span", { class: `target ${l.target === "Comment" ? "none" : ""}`,
                       text: `${TARGET[l.target]} ${l.number || ""}`.trim() }),
          el("div", { class: "reason", text: l.reason })))))));

    const findings = result.findings.length
      ? el("ul", { class: "findings" }, result.findings.map((f) =>
          el("li", { class: f.severity, text: `${f.severity === "error" ? "Fejl" : "Advarsel"}: ${f.message}` })))
      : null;

    const verdict = el("p", {
      class: `verdict ${result.has_errors ? "err" : "ok"}`,
      text: result.has_errors
        ? "Der er fejl, så der bliver ikke oprettet noget i Business Central."
        : "Klar. Kladden kan oprettes, og bogholderen godkender den bagefter.",
    });
    const button = el("button", { class: "primary", type: "button", text: "Opret kladde i Business Central" });
    button.disabled = result.has_errors;
    button.addEventListener("click", () => {
      const draft = createDraft(result, bc);
      button.disabled = true;
      verdict.textContent = `Kladde ${draft.number} er oprettet. I Business Central åbner bogholderen ` +
        "den nu, kigger den igennem og bogfører. Prøv at vælge samme faktura igen.";
      renderBc(draft.number);
      $("#bc-table").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    });

    $("#result").replaceChildren(facts, table, findings || "", verdict, button);
  }

  // ---- wiring ----------------------------------------------------------------

  const drop = $("#drop");
  const input = $("#file");
  input.addEventListener("change", () => input.files[0] && pickFile(input.files[0]));
  drop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); }
  });
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => {
    e.preventDefault(); drop.classList.add("over");
  }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, () => drop.classList.remove("over")));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) pickFile(file);
  });
  $("#reset").addEventListener("click", () => {
    run++;
    bc = clone(DEMO.bc);
    markPicked(null);
    $("#work").hidden = true;
    renderBc();
  });

  renderSamples();
  renderBc();
})();
