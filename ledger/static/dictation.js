/* Load dictation (⌥D): a dictated file or text becomes draft entries (dictation.py), each one approved, edited or skipped.
   Drafts live only in this window until approved. Closing the popup keeps them; quitting Ledger drops them. */
const Dictation = (() => {
  let drafts = [], unused = [];
  const EXAMPLE = "Okay, starting with my credit card. Yesterday, Green Basket Market $54.10, Bluebird Coffee 6.25, and a ride home, 17 dollars. " +
    "Two days ago, dinner at Olive and Thyme, forty eight sixty, bus fare 2.75. Now my debit card. Kite festival, 22, today. The hardware store, I forget how much.";
  const DONE = { added: "Added", skipped: "Skipped" };
  const problem = (d) => (!d.description.trim() ? "Add an item name" : !(d.amount > 0) ? "Add a price" : !d.date ? "Add a date" : "");
  const ready = () => drafts.filter((d) => !d.state && !d.flag && !problem(d));

  function open() {
    closeQuick(); closeSettings();
    $("#dictation").classList.add("on");
    draw();
    if (!drafts.length) setTimeout(() => $("#dict-text").focus(), 0);
  }

  async function read() {
    const text = $("#dict-text").value;
    if (!text.trim()) { toast("Load a file or say something first"); return; }
    try {
      const r = await api.send("POST", "/api/dictation", { text });
      if (!r.drafts.length) { toast("No prices heard, so there is nothing to draft"); return; }
      ({ drafts, unused } = r);
      draw();
    } catch (err) { toast(err.message); }
  }

  async function load(file) {
    if (!file) return;
    const text = file.size < 1e6 ? await file.text() : "\0";
    if (/[\0\uFFFD]/.test(text)) { toast(`${file.name} is not a text file. Export the dictation as text and load that.`); return; }
    $("#dict-text").value = text;
    read();
  }

  // ---------------------------------------------------------------- the review table
  const subOptions = (d) => {
    const subs = S.meta.subcategories[d.category] || [];
    return [...(subs.includes(d.subcategory) ? [] : [d.subcategory]), ...subs].map((s) => `<option ${s === d.subcategory ? "selected" : ""}>${esc(s)}</option>`).join("");
  };
  function rowHTML(d, i) {
    if (d.state) {
      return `<tr class="gone" data-i="${i}"><td class="mono">${d.date}</td><td>${esc(d.description)}</td><td class="num mono">${fmt.usd2(d.amount || 0)}</td>
        <td colspan="2">${label(d.category)} · ${esc(d.subcategory)}</td><td class="do">${DONE[d.state]} <button class="btn ghost" data-do="undo">Undo</button></td></tr>`;
    }
    return `<tr class="${d.flag ? "flag" : ""}" data-i="${i}">
      <td><input class="field d-date" data-f="date" type="date" aria-label="Date" value="${d.date}"></td>
      <td><input class="field" data-f="description" aria-label="Item" spellcheck="false" value="${esc(d.description)}">
        <div class="heard">“${esc(d.heard)}”${d.notes.length ? ` <b>${esc(d.notes.join(" · "))}</b>` : ""}</div></td>
      <td><input class="field d-amt" data-f="amount" inputmode="decimal" aria-label="Price" value="${d.amount ? d.amount.toFixed(2) : ""}"></td>
      <td><select class="field d-cat" data-f="category" aria-label="Category">${Object.keys(CAT()).map((k) => `<option value="${k}" ${k === d.category ? "selected" : ""}>${label(k)}</option>`).join("")}</select></td>
      <td><select class="field d-sub" data-f="subcategory" aria-label="Subcategory">${subOptions(d)}</select></td>
      <td class="do"><button class="btn" data-do="add">Add</button> <button class="btn ghost" data-do="skip">Skip</button></td></tr>`;
  }

  function summary() {
    const n = (s) => drafts.filter((d) => d.state === s).length, left = drafts.filter((d) => !d.state), flagged = left.filter((d) => d.flag).length;
    $("#dict-sum").textContent = left.length
      ? `${left.length} to review${flagged ? `, ${flagged} of them marked to check first` : ""} · ${n("added")} added · ${n("skipped")} skipped`
      : `All done: ${n("added")} added, ${n("skipped")} skipped.`;
    const k = ready().length;
    $("#dict-all").textContent = !left.length ? "Done" : k === left.length ? `Add all ${k}` : `Add the ${k} not marked`;
    $("#dict-all").disabled = left.length > 0 && !k;
    $("#dict-back").textContent = left.length ? "Back to the text" : "New dictation";
  }

  function draw() {
    const on = drafts.length > 0;
    $("#dict-in").hidden = on; $("#dict-out").hidden = !on;
    if (!on) return;
    summary();
    $("#dict-rows").innerHTML = `<table class="grid drafts"><thead><tr><th>Date</th><th>Item</th><th class="num">Price</th><th>Category</th><th>Subcategory</th><th></th></tr></thead><tbody>${drafts.map(rowHTML).join("")}</tbody></table>`;
    $("#dict-unused").textContent = unused.length ? `Heard but not used, no price: ${unused.map((u) => `“${u}”`).join(", ")}` : "";
  }

  async function change(e) {
    const tr = e.target.closest("tr[data-i]"), f = e.target.dataset.f;
    if (!tr || !f) return;
    const d = drafts[+tr.dataset.i], v = e.target.value;
    if (f === "amount") {
      d.amount = Math.round(Number(v.replace(/[$,\s]/g, "")) * 100) / 100 || null;
      e.target.value = d.amount ? d.amount.toFixed(2) : "";
    } else d[f] = v;
    const resub = () => { $("[data-f=category]", tr).value = d.category; $("[data-f=subcategory]", tr).innerHTML = subOptions(d); };
    if (f === "category") { d.catTouched = true; d.subcategory = (S.meta.subcategories[v] || ["Uncategorized"])[0]; resub(); }
    if (f === "subcategory") d.catTouched = true;
    if (f === "description" && v.trim() && !d.catTouched && !/\d/.test(v)) {      // a corrected name: look its category up again
      const p = await api.send("POST", "/api/parse", { text: v });
      if (d.description !== v || d.catTouched) return;
      Object.assign(d, { category: p.category, subcategory: p.subcategory, tags: p.tags });
      resub();
    }
    summary();
  }

  async function save(d) {
    const tags = d.tags.filter((t) => t !== "groceries");
    if (d.subcategory === "Groceries") tags.push("groceries");
    const r = await api.send("POST", "/api/transactions",
      { date: d.date, description: d.description.trim(), amount: d.amount, category: d.category, subcategory: d.subcategory, tags });
    d.state = "added"; d.id = r.id;
  }
  async function undo(d) {
    if (d.state === "added") await api.send("DELETE", "/api/transactions/" + d.id);
    d.state = null;
  }

  async function act(e) {
    const what = e.target.dataset.do;
    if (!what) return;
    const d = drafts[+e.target.closest("tr").dataset.i];
    if (d.busy) return;
    if (what === "add" && problem(d)) { toast(problem(d)); return; }
    d.busy = true;
    try {
      if (what === "add") await save(d); else if (what === "undo") await undo(d); else d.state = "skipped";
    } catch (err) { toast("Not saved: " + err.message); }
    d.busy = false;
    draw(); render();
  }

  async function addAll() {
    if (drafts.every((d) => d.state)) { reset(); closeQuick(); return; }
    const list = ready(), done = [];
    $("#dict-all").disabled = true;
    try { for (const d of list) { await save(d); done.push(d); } }
    catch (err) { toast(`Stopped after ${done.length}: ${err.message}`); draw(); render(); return; }
    draw(); render();
    toast(`Added ${done.length} entr${done.length === 1 ? "y" : "ies"}`, async () => { for (const d of done) if (d.state === "added") await undo(d); draw(); });
  }

  function reset() { drafts = []; unused = []; $("#dict-text").value = ""; $("#dict-file").value = ""; }
  function back() {
    if (drafts.every((d) => d.state)) reset();
    drafts = []; draw();
    $("#dict-text").focus();
  }

  function bind() {
    const box = $("#dict-text");
    $("#dict-read").addEventListener("click", read);
    $("#dict-load").addEventListener("click", () => $("#dict-file").click());
    $("#dict-file").addEventListener("change", (e) => { load(e.target.files[0]); e.target.value = ""; });
    $("#dict-back").addEventListener("click", back);
    $("#dict-all").addEventListener("click", addAll);
    $("#dict-rows").addEventListener("change", change);
    $("#dict-rows").addEventListener("click", act);
    const ex = $("#dict-example");
    ex.hidden = !S.meta.demo;
    ex.addEventListener("click", () => { box.value = EXAMPLE; });
    // a file dropped anywhere on the popup is loaded; without this the window would open it instead of Ledger
    const pop = $("#dictation");
    pop.addEventListener("dragover", (e) => { e.preventDefault(); box.classList.add("drop"); });
    pop.addEventListener("dragleave", () => box.classList.remove("drop"));
    pop.addEventListener("drop", (e) => { e.preventDefault(); box.classList.remove("drop"); if (!drafts.length) load(e.dataTransfer.files[0]); });
  }

  return { bind, open };
})();
