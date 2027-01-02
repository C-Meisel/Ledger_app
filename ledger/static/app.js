/* Ledger front end. Plain JS; talks to the local Flask API. */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const { fmt, theme } = Charts;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const api = {
  get: (u) => fetch(u).then((r) => r.json()),
  send: (method, u, body) => fetch(u, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText); return j; }),
};

const S = { meta: null, view: "dash", period: null, year: null, draft: null, tripSel: null };
const CAT = () => S.meta.categories;
// Column order of the month sheets, left to right (the server's JSON arrives alphabetized); Investments has its own sheet.
const SHEET_ORDER = ["food", "living", "car", "misc", "beer", "income", "big", "philanthropy", "invest"];
const EXP = () => Object.keys(CAT()).filter((k) => CAT()[k].in_expenses);
const color = (k) => CAT()[k]?.color || "#999";
const label = (k) => CAT()[k]?.label || k;
const todayISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const periodLabel = (p) => `${MON[+p.slice(5, 7) - 1]} ${p.slice(0, 4)}`;
const catSwatch = (k) => `<span class="cat"><span class="swatch" style="background:${color(k)}"></span>${label(k)}</span>`;
const tagHTML = (tags) => (tags || []).map((t) => `<span class="tagpill ${t.startsWith("trip:") ? "trip" : ""}">${esc(t.startsWith("trip:") ? "✈ " + t.slice(5) : t)}</span>`).join("");
const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);
// Budget in force for a ledger month "YYYY-MM": the last era (Settings) starting on or before its 1st.
function budgetFor(period) {
  const eras = (S.meta.budgets || []).filter((e) => e.start <= period + "-01");
  const e = eras[eras.length - 1];
  return e || { monthly: S.meta.settings.monthly_budget, weekly: S.meta.settings.weekly_budget, job: "", home: "" };
}
const ym = (y, m) => `${y}-${String(m).padStart(2, "0")}`;

// ------------------------------------------------------------------ boot
async function loadMeta() {
  const meta = await api.get("/api/meta");
  const rank = (k) => (SHEET_ORDER.indexOf(k) + 1) || 99;
  meta.categories = Object.fromEntries(Object.entries(meta.categories).sort((a, b) => rank(a[0]) - rank(b[0])));
  S.meta = meta;
}

// Ledger can stay open for days. Once the date changes, whatever still shows the old day, month or year moves
// on, so a new year gets its tabs without a restart. A past month or year you picked stays. Waits while you edit.
async function checkNewDay() {
  const old = S.day, t = todayISO(), a = document.activeElement;
  const editing = a && (a.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && (a.value || a.id !== "e-name")));
  if (t === old || editing || $("#e-name").value) return;
  S.day = t;
  try { await loadMeta(); } catch { S.day = old; return; }     // try again at the next check
  if (S.period === old.slice(0, 7)) S.period = t.slice(0, 7);
  ["year", "investYear", "btYear"].forEach((k) => { if (S[k] === +old.slice(0, 4)) S[k] = +t.slice(0, 4); });
  if ($("#e-date").value === old) $("#e-date").value = t;
  render();
}

async function boot() {
  await loadMeta();
  const t = S.day = todayISO();
  S.period = t.slice(0, 7);
  S.year = +t.slice(0, 4);
  bindChrome();
  bindDemo();
  bindCommand();
  Dictation.bind();
  setView(location.hash.slice(1) || "focus");      // the app window opens without a #tab, so in focus mode
  let rz;
  window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => render(), 150); });
  window.addEventListener("focus", checkNewDay);
  setInterval(checkNewDay, 60000);
}

function bindChrome() {
  $$(".tab").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
  window.addEventListener("hashchange", () => setView(location.hash.slice(1)));
  // Keys (2026-12-21). ⌥ combos are read from e.code, because on a Mac ⌥T types "†" and so on.
  // ⌥F focus mode on / off · ⌥D load dictation (dictation.js). Focus mode has no tabs, so the tab keys are off in it.
  // ⌥N new entry · ⌥T new to-do · ⌥1–⌥0 or 1–0 a tab · [ ] or ⌃⇥ / ⌃⇧⇥ previous / next tab · / entry bar
  document.addEventListener("keydown", (e) => {
    const a = document.activeElement;
    const typing = /INPUT|SELECT|TEXTAREA/.test(a.tagName) || a.isContentEditable;
    const plainAlt = e.altKey && !e.metaKey && !e.ctrlKey;
    const tabs = S.view !== "focus";
    if (plainAlt && e.code === "KeyF") { e.preventDefault(); toggleFocus(); }
    else if (plainAlt && e.code === "KeyD") { e.preventDefault(); Dictation.open(); }
    else if (plainAlt && e.code === "KeyN") { e.preventDefault(); openQuickEntry(); }
    else if (plainAlt && e.code === "KeyT") { e.preventDefault(); openQuickTodo(); }
    else if (tabs && plainAlt && /^Digit[0-9]$/.test(e.code)) { e.preventDefault(); closeQuick(); setView(VIEWS[(+e.code.slice(5) + 9) % 10]); }
    else if (e.ctrlKey && e.key === "Tab") { e.preventDefault(); if (tabs) stepView(e.shiftKey ? -1 : 1); }
    else if (tabs && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === "[" || e.key === "]")) stepView(e.key === "[" ? -1 : 1);
    else if (e.key === "/" && !typing) { e.preventDefault(); if (tabs) setView("dash"); $("#e-name").focus(); }
    else if (tabs && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && /^[0-9]$/.test(e.key)) setView(VIEWS[(+e.key + 9) % 10]);
    else if (e.key === "Escape") { if (!$("#e-ac").classList.contains("on")) { a.blur(); closeSettings(); closeQuick(); } }
  });
  $$(".modal-bg").forEach((bg) => bg.addEventListener("mousedown", (e) => { if (e.target === bg) { closeSettings(); closeQuick(); } }));
  $("#qt-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("#qt-text").value.trim();
    if (!text) return;
    await api.send("POST", "/api/todos", { text });
    $("#qt-text").value = "";
    closeQuick();
    toast(`To-do added: ${text}`);
    if (S.view === "todo") renderTodo();
  });
  $("#s-era-add").addEventListener("click", () => { const rows = readEras(); const last = rows[rows.length - 1] || {}; rows.push({ ...last, start: todayISO() }); drawEras(rows); });
  $("#open-settings").addEventListener("click", openSettings);
  $("#focus-exit").addEventListener("click", toggleFocus);
  $("#focus-prev").addEventListener("click", () => focusMonth(prevPeriod(S.focusPeriod || todayISO().slice(0, 7))));
  $("#focus-next").addEventListener("click", () => focusMonth(nextPeriod(S.focusPeriod || todayISO().slice(0, 7))));
  $("#focus-now").addEventListener("click", () => focusMonth(null));
  $("#hk-focus").addEventListener("click", toggleFocus);
  $("#open-dictation").addEventListener("click", () => Dictation.open());
  $("#hk-dictation").addEventListener("click", () => Dictation.open());
  $("#hk-entry").addEventListener("click", openQuickEntry);
  $("#hk-todo").addEventListener("click", openQuickTodo);
  $("#note-add").addEventListener("click", async () => {
    await api.send("POST", "/api/notes", { title: "New note" });
    await renderNotes();
    const cells = $$("#notes-table td[data-f=title]");
    const td = cells[cells.length - 1];
    if (td) { td.focus(); document.getSelection().selectAllChildren(td); }
  });
  $("#todo-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const inp = $("#todo-new"), text = inp.value.trim();
    if (!text) return;
    await api.send("POST", "/api/todos", { text });
    inp.value = "";
    renderTodo();
  });
  $("#s-cancel").addEventListener("click", closeSettings);
  $("#s-save").addEventListener("click", saveSettings);
  $("#toast-undo").addEventListener("click", () => S.undo && S.undo());
}

// Demo mode is a second server with made-up data (demo.py). This button, at the right of the hotkey bar, goes
// there and back. In the demo the whole bar is gold, so its numbers are not mistaken for real ones.
function bindDemo() {
  const b = $("#demo-toggle"), demo = S.meta.demo;
  b.addEventListener("click", async () => {
    if (demo) { if (demo.home) location.href = demo.home + location.hash; return; }
    b.disabled = true;
    toast("Starting demo mode…");
    const r = await fetch("/api/demo", { method: "POST" }).then((x) => x.json()).catch(() => ({ error: "Quit Ledger (⌘Q) and reopen it to load demo mode" }));
    b.disabled = false;
    if (r.url) location.href = r.url + location.hash; else toast(r.error);
  });
  if (!demo) return;
  document.body.classList.add("demo");
  document.title = "Ledger demo";
  b.innerHTML = `<b>DEMO</b> made-up data${demo.home ? " <u>Exit</u>" : ""}`;
  b.title = demo.home ? "Back to your own ledger" : "";
  $("#c-h-months").closest(".panel").querySelector("h2").textContent = `Monthly expenses since ${S.meta.years[0]}`;
}

const VIEWS = ["dash", "month", "year", "invest", "bt", "history", "trips", "review", "notes", "todo"];
function stepView(d) { closeQuick(); setView(VIEWS[(VIEWS.indexOf(S.view) + d + VIEWS.length) % VIEWS.length]); }

// ------------------------------------------------------------------ quick popups (⌥T to-do, ⌥N entry)
// The entry popup borrows the dashboard's own entry form (moved into the popup and back), so it works the
// same: autocomplete, dictation, category guessing. On the Dashboard and in focus mode ⌥N just jumps to the bar.
const entryHome = () => ({ dash: $("#entry-home"), focus: $("#entry-focus") })[S.view];
function openQuickTodo() {
  closeQuick(); closeSettings();
  $("#quick-todo").classList.add("on");
  setTimeout(() => $("#qt-text").focus(), 0);
}
function openQuickEntry() {
  closeQuick(); closeSettings();
  if (entryHome()) { $("#e-name").focus(); return; }
  $("#entry-popup-slot").appendChild($("#entry-box"));
  $("#quick-entry").classList.add("on");
  setTimeout(() => $("#e-name").focus(), 0);
}
function closeQuick() {
  $("#quick-todo").classList.remove("on");
  $("#dictation").classList.remove("on");
  if ($("#quick-entry").classList.contains("on")) {
    $("#quick-entry").classList.remove("on");
    $("#entry-home").appendChild($("#entry-box"));
    closeAutocomplete();
  }
}

// Focus mode is a view without a tab. Leaving it goes back to the tab you came from.
function toggleFocus() {
  closeQuick(); closeSettings();
  setView(S.view === "focus" ? S.lastTab || "dash" : "focus");
}

function setView(v) {
  if (!document.getElementById("view-" + v)) v = "dash";
  S.view = v;
  const focus = v === "focus";
  if (!focus) S.lastTab = v;
  S.focusPeriod = null;                          // focus mode always starts on this month
  document.body.classList.toggle("focus", focus);
  $("#hk-focus-label").textContent = focus ? "All tabs" : "Focus mode";
  if (entryHome() && !entryHome().contains($("#entry-box"))) { closeQuick(); entryHome().appendChild($("#entry-box")); }
  history.replaceState(null, "", "#" + v);
  $$(".tab").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  $$(".view").forEach((s) => s.classList.toggle("active", s.id === "view-" + v));
  render();
  if (focus) $("#e-name").focus();
}

function render() {
  return ({ focus: renderFocus, dash: renderDash, month: renderMonth, year: renderYear, invest: renderInvest, bt: renderBT, history: renderHistory, trips: renderTrips, review: renderReview, notes: renderNotes, todo: renderTodo })[S.view]();
}

function toast(msg, undo) {
  $("#toast-msg").textContent = msg;
  $("#toast-undo").style.display = undo ? "" : "none";
  S.undo = undo ? async () => { await undo(); $("#toast").classList.remove("on"); render(); } : null;
  $("#toast").classList.add("on");
  clearTimeout(S.toastT);
  S.toastT = setTimeout(() => $("#toast").classList.remove("on"), 6000);
}

// ------------------------------------------------------------------ KPI helper
function kpi(lab, value, note, meter) {
  let m = "";
  if (meter) {
    const pct = Math.min(100, (meter.value / meter.max) * 100);
    m = `<div class="meter"><span class="${meter.value > meter.max ? "over" : ""}" style="width:${pct}%"></span>${meter.pace != null ? `<i style="left:${Math.min(100, meter.pace * 100)}%" title="even pace"></i>` : ""}</div>`;
  }
  return `<div class="kpi"><div class="label">${lab}</div><div class="value">${value}</div>${note ? `<div class="note">${note}</div>` : ""}${m}</div>`;
}

// A dollar amount you can click and type over inside a KPI tile. Enter or clicking away saves, Esc puts it back.
// Shows whole dollars; the exact amount appears while editing.
const money = (id, v, title) => `<input class="money" id="${id}" value="${fmt.usd(v)}" data-v="${v}" title="${title}" inputmode="decimal" autocomplete="off" spellcheck="false">`;
function bindMoney(id, save) {
  const el = $("#" + id), was = +el.dataset.v;
  el.addEventListener("focus", () => { el.value = was ? String(was) : ""; el.select(); });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); el.blur(); }
    if (e.key === "Escape") { e.stopPropagation(); el.value = String(was); el.blur(); }
  });
  el.addEventListener("blur", async () => {
    if (S.swapping) return;                       // the tile is being redrawn, not left
    const txt = el.value.replace(/[$,\s]/g, ""), v = Math.round((txt === "" ? 0 : Number(txt)) * 100) / 100;
    el.value = fmt.usd(was);
    if (v === was) return;
    if (!(v >= 0)) return toast("That is not an amount. Nothing changed.");
    el.value = fmt.usd(v);
    try { await save(v, was); } catch (err) { el.value = fmt.usd(was); toast(err.message); }
  });
}
// Redraw a KPI strip without losing the box being typed in (Tab from one savings box to the other saves and redraws).
function setKpis(box, html, bind) {
  const a = document.activeElement, id = box.contains(a) && a.classList.contains("money") ? a.id : null, txt = id && a.value;
  S.swapping = true; box.innerHTML = html; S.swapping = false;
  bind();
  if (id && $("#" + id)) { const el = $("#" + id); el.focus(); if (txt !== a.dataset.v && !(txt === "" && !+a.dataset.v)) { el.value = txt; el.setSelectionRange(txt.length, txt.length); } }
}
// Saved so far against the goal: shared by the Dashboard tile and the Month tab
function goalNote(saved, goal) {
  if (!goal) return { note: "no goal set", meter: "" };
  return { note: saved >= goal ? `<b class="under">goal met</b>${saved > goal ? ` · ${fmt.usd(saved - goal)} extra` : ""}` : `<b>${fmt.usd(goal - saved)}</b> to go`,
    meter: `<div class="meter"><span class="${saved >= goal ? "met" : ""}" style="width:${Math.min(100, (saved / goal) * 100)}%"></span></div>` };
}
// Savings = the Investments category, split by account. Each account's amount is typed in place and saved as an
// Investments entry. `rows` may hold other categories too. withTotal: the total gets a part of its own (focus mode).
function savingsTile(id, title, period, rows, goal, withTotal) {
  const mine = rows.filter((r) => r.category === "invest"), saved = sum(mine.map((r) => r.amount)), gn = goalNote(saved, goal);
  const accounts = S.meta.savings_accounts || [], part = (name, value) => `<div><div class="sub">${name}</div><div class="value">${value}</div></div>`;
  const html = `<div class="kpi kpi-split"><div class="split-head"><div class="label">${title}</div>` +
    `<div class="goal" title="Set on the Dashboard">Goal ${goal ? fmt.usd(goal) : "–"}</div></div><div class="halves">` +
    (withTotal ? part("Total", fmt.usd(saved)) : "") +
    accounts.map((a, i) => part(esc(a), money(id + i, sum(mine.filter((r) => r.subcategory === a).map((r) => r.amount)), "Click to type this month's amount"))).join("") + "</div>" +
    `<div class="note">${withTotal ? "" : `total <b>${fmt.usd2(saved)}</b> · `}${gn.note}</div>${gn.meter}</div>`;
  return { html, bind: () => accounts.forEach((a, i) => bindMoney(id + i, (v) => saveSavings(period, a, v))) };
}
async function saveGoal(period, goal) {
  const before = S.meta.settings.budget_eras;
  const put = (r) => { S.meta.settings = r.settings; S.meta.budgets = r.budgets; };
  put(await api.send("PUT", "/api/savings-goal", { period, goal }));
  const b = budgetFor(period);
  toast(`Savings goal ${fmt.usd(goal)} from ${periodLabel(period)} · budget now ${fmt.usd(b.monthly)}/month, ${fmt.usd(b.weekly)}/week`, async () => {
    await api.send("PUT", "/api/settings", { budget_eras: before });
    put(await api.get("/api/meta"));
  });
  render();
}
async function saveSavings(period, account, amount) {
  const put = (v) => api.send("PUT", "/api/savings", { period, account, amount: v });
  const r = await put(amount);
  toast(`${account} ${fmt.usd2(amount)} for ${periodLabel(period)} · saved to Investments`, () => put(r.before));
  render();
}

// ================================================================== ENTRY FORM
// Five boxes: Item · Price · Date · Category · Subcategory (+ optional tags).
// Typing an item looks it up in your history and fills Category/Subcategory unless you set them yourself.
// A whole dictated line typed into Item ("Trader Joes 45 yesterday") is split into the boxes on Enter.
const E = { catTouched: false, subTouched: false, ac: [], acIdx: -1 };

function bindCommand() {
  const name = $("#e-name"), price = $("#e-price"), date = $("#e-date"), cat = $("#e-cat"), sub = $("#e-sub");
  cat.innerHTML = Object.keys(CAT()).map((k) => `<option value="${k}">${label(k)}</option>`).join("");
  date.value = todayISO();
  fillSubs("misc");
  cat.value = "misc";

  let t;
  name.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = name.value.trim();
      await loadAutocomplete(q);
      if (q && !/\d/.test(q)) await inferCategory(q);   // a plain item name: guess category from history
    }, 140);
  });
  name.addEventListener("keydown", (e) => {
    const n = E.ac.length;
    if (e.key === "ArrowDown" && n) { e.preventDefault(); E.acIdx = (E.acIdx + 1) % n; drawAutocomplete(); }
    else if (e.key === "ArrowUp" && n) { e.preventDefault(); E.acIdx = (E.acIdx - 1 + n) % n; drawAutocomplete(); }
    else if (e.key === "Enter" && E.acIdx >= 0 && n) { e.preventDefault(); pickSuggestion(E.ac[E.acIdx]); }
    else if (e.key === "Tab" && E.acIdx >= 0 && n) { pickSuggestion(E.ac[E.acIdx], false); }
    else if (e.key === "Escape") { if (E.ac.length) e.stopPropagation(); closeAutocomplete(); }   // first Esc closes the list only
  });
  name.addEventListener("blur", () => setTimeout(closeAutocomplete, 150));
  cat.addEventListener("change", () => { E.catTouched = true; E.subTouched = false; fillSubs(cat.value); });
  sub.addEventListener("change", () => {
    if (sub.value === "__new") {
      const v = prompt("New subcategory name:");
      if (v) { S.meta.subcategories[cat.value] = [...(S.meta.subcategories[cat.value] || []), v]; fillSubs(cat.value, v); }
      else fillSubs(cat.value);
    }
    E.subTouched = true;
  });
  $("#entry").addEventListener("submit", (e) => { e.preventDefault(); commit(); });
  // Enter in any box adds the entry (selects included)
  [price, date, cat, sub, $("#e-tags")].forEach((x) => x.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commit(); }
  }));
}

function fillSubs(catKey, selected) {
  const subs = S.meta.subcategories[catKey] || [];
  $("#e-sub").innerHTML = subs.map((s) => `<option>${esc(s)}</option>`).join("") + `<option value="__new">New subcategory…</option>`;
  if (selected && !subs.includes(selected)) $("#e-sub").insertAdjacentHTML("afterbegin", `<option>${esc(selected)}</option>`);
  if (selected) $("#e-sub").value = selected;
  $(".f-cat").style.setProperty("--cat", color(catKey));
  // the date is when the money moved (spent or received), not when it was typed in
  $("#e-date-label").textContent = catKey === "income" ? "Received on" : "Spent on";
}

function setCategory(catKey, subName) {
  if (!E.catTouched) { $("#e-cat").value = catKey; fillSubs(catKey, subName); }
  else if (!E.subTouched && catKey === $("#e-cat").value) fillSubs(catKey, subName);
}

async function inferCategory(text) {
  const p = await api.send("POST", "/api/parse", { text });
  if (p.description.toLowerCase() === $("#e-name").value.trim().toLowerCase() || p.notes.length) setCategory(p.category, p.subcategory);
}

async function loadAutocomplete(q) {
  E.ac = q.length >= 2 ? await api.get("/api/suggest?q=" + encodeURIComponent(q.replace(/[\d$.,]+.*$/, "").trim() || q)) : [];
  E.ac = E.ac.filter((r) => r.description.toLowerCase() !== q.toLowerCase()).slice(0, 6);
  E.acIdx = -1;
  drawAutocomplete();
}

function drawAutocomplete() {
  const box = $("#e-ac");
  if (!E.ac.length) { box.classList.remove("on"); box.innerHTML = ""; return; }
  box.innerHTML = E.ac.map((r, i) => `<div class="ac-row ${i === E.acIdx ? "sel" : ""}" data-i="${i}">
      <span class="ac-name">${esc(r.description)}</span>
      <span class="ac-meta">${catSwatch(r.category)} <span class="small">${esc(r.subcategory)}</span></span>
      <span class="ac-price mono">~${fmt.usd2(r.avg)} · ${r.n}×</span></div>`).join("");
  box.classList.add("on");
  $$(".ac-row", box).forEach((row) => row.addEventListener("mousedown", (e) => { e.preventDefault(); pickSuggestion(E.ac[+row.dataset.i]); }));
}
function closeAutocomplete() { E.ac = []; E.acIdx = -1; drawAutocomplete(); }

function pickSuggestion(r, focusPrice = true) {
  $("#e-name").value = r.description;
  E.catTouched = false; E.subTouched = false;
  setCategory(r.category, r.subcategory);
  if (!$("#e-price").value) $("#e-price").placeholder = Number(r.avg).toFixed(2);
  closeAutocomplete();
  if (focusPrice) $("#e-price").focus();
}

function resetEntry(keepDate = true) {
  $("#e-name").value = "";
  $("#e-price").value = "";
  $("#e-price").placeholder = "0.00";
  $("#e-tags").value = "";
  if (!keepDate) $("#e-date").value = todayISO();
  E.catTouched = false; E.subTouched = false;
  closeAutocomplete();
}

async function commit() {
  const name = $("#e-name").value.trim();
  let priceTxt = $("#e-price").value.replace(/[$,\s]/g, "");
  // Whole line in the Item box (typed or dictated): split it into the boxes first.
  if (!priceTxt && /\d/.test(name)) {
    const p = await api.send("POST", "/api/parse", { text: name });
    if (p.amount != null) {
      $("#e-name").value = p.description;
      $("#e-price").value = p.amount.toFixed(2);
      $("#e-date").value = p.date;
      E.catTouched = false; E.subTouched = false;
      setCategory(p.category, p.subcategory);
      if (p.tags.length) $("#e-tags").value = p.tags.filter((t) => t !== "groceries").join(", ");
      priceTxt = String(p.amount);
    }
  }
  if (!$("#e-name").value.trim()) { toast("Add an item name"); $("#e-name").focus(); return; }
  if (!priceTxt || isNaN(+priceTxt)) { toast("Add a price"); $("#e-price").focus(); return; }
  const tags = $("#e-tags").value.split(",").map((s) => s.trim()).filter(Boolean);
  if ($("#e-sub").value === "Groceries" && !tags.includes("groceries")) tags.push("groceries");
  const body = {
    description: $("#e-name").value.trim(), amount: +priceTxt, date: $("#e-date").value || todayISO(),
    category: $("#e-cat").value, subcategory: $("#e-sub").value === "__new" ? "" : $("#e-sub").value, tags,
  };
  let saved;
  try { saved = await api.send("POST", "/api/transactions", body); }
  catch (err) { toast("Not saved: " + err.message); return; }
  resetEntry(true);   // keep the date: handy when typing in a run of charges from one day
  const inPopup = $("#quick-entry").classList.contains("on");
  if (inPopup) closeQuick(); else $("#e-name").focus();
  toast(`Added ${saved.description} ${fmt.usd2(saved.amount)} → ${label(saved.category)} / ${saved.subcategory} · ${saved.date}`,
    () => api.send("DELETE", "/api/transactions/" + saved.id));
  render();
}

// ================================================================== DASHBOARD
// Big Things fund, as on the sheets: each month BT = income − expenses − philanthropy − investments.
const signed = (v) => `<span class="${v >= 0 ? "under" : "over"}">${v >= 0 ? "+" : ""}${fmt.usd(v)}</span>`;
function btMonthKpi(bt, m, mon) {
  if (!bt || !bt.month) return kpi(`${mon} Big Things Fund`, "–", "restart Ledger to load");
  const x = bt.month;
  return kpi(`${mon} Big Things Fund`, signed(x.bt),
    `income ${fmt.usd(m.income)} − spend ${fmt.usd(m.expenses)}${x.investments ? ` − invested ${fmt.usd(x.investments)}` : ""}${m.categories.philanthropy ? ` − giving ${fmt.usd(m.categories.philanthropy)}` : ""}`);
}
function btYearKpi(bt) {
  if (!bt) return kpi(`${S.year} Big Things Fund to date`, "–", "restart Ledger to load");
  return kpi(`${bt.year} Big Things Fund to date`, `<span class="${bt.balance >= 0 ? "" : "over"}">${fmt.usd(bt.balance)}</span>`,
    `${signed(bt.ytd)} ${bt.rollover < 0 ? "−" : "+"} <b>${fmt.usd(Math.abs(bt.rollover))}</b> from ${bt.year - 1}`);
}

// "Dec 21–27", or "Dec 28–Jan 3" across months
const weekDates = (w) => {
  const a = new Date(w.start + "T12:00"), b = new Date(w.end + "T12:00");
  return `${MON[a.getMonth()]} ${a.getDate()}–${a.getMonth() === b.getMonth() ? "" : MON[b.getMonth()] + " "}${b.getDate()}`;
};
const weekKpi = (d, title = "This week") => {
  const wk = d.this_week || { total: 0 };
  return kpi(title, `${fmt.usd(wk.total)}<small> / ${fmt.usd(d.weekly_budget)}</small>`,
    wk.total <= d.weekly_budget ? `<b class="under">${fmt.usd(d.weekly_budget - wk.total)}</b> left this week` : `<b class="over">${fmt.usd(wk.total - d.weekly_budget)}</b> over this week`,
    { value: wk.total, max: d.weekly_budget, pace: ((new Date(d.today + "T12:00").getDay() + 6) % 7 + 1) / 7 });
};
// Even pace: starts at rent on day 1 (rent is gone at once) and reaches the monthly budget on the last day.
const evenPace = (m, day) => m.rent + ((m.budget - m.rent) * (day - 1)) / (m.days - 1);
const monthKpi = (d, over) => {      // over: the month has ended, so nothing is "left" and there is no pace
  const m = d.month;
  return kpi(`${MON[+d.period.slice(5) - 1]} spend`, `${fmt.usd(m.expenses)}<small> / ${fmt.usd(m.budget)}</small>`,
    m.expenses <= m.budget ? `<b class="under">${fmt.usd(m.budget - m.expenses)}</b> ${over ? "under budget" : `left · day ${m.day} of ${m.days}`}` : `<b class="over">${fmt.usd(m.expenses - m.budget)}</b> over budget`,
    { value: m.expenses, max: m.budget, pace: over ? null : evenPace(m, m.day) / m.budget });
};
// Income with net under it. Net = income − expenses, as on the Month and Year tabs.
const incomeKpi = (d) => {
  const mon = MON[+d.period.slice(5) - 1], { income, expenses } = d.month;
  return `<div class="kpi"><div class="label">${mon} income</div><div class="value">${fmt.usd(income)}</div>
    <div class="label net">${mon} net</div><div class="value ${income - expenses >= 0 ? "under" : "over"}">${fmt.usd(income - expenses)}</div></div>`;
};
// A past month has no "this week": its average week instead, over the same categories as the weekly budget.
const avgWeekKpi = (d) => {
  const avg = (sum(d.weekly_categories.map((k) => d.month.categories[k])) / d.month.days) * 7, b = d.weekly_budget;
  return kpi(`${MON[+d.period.slice(5) - 1]} average week`, `${fmt.usd(avg)}<small> / ${fmt.usd(b)}</small>`,
    avg <= b ? `<b class="under">${fmt.usd(b - avg)}</b> under budget` : `<b class="over">${fmt.usd(avg - b)}</b> over budget`, { value: avg, max: b });
};
// Each week of the month against the weekly budget, stacked by category. `sub` = the line under the title.
function weekBars(box, sub, d, height, scale = 1) {
  const cats = (w) => d.weekly_categories.filter((k) => w.categories[k]);
  const exclNames = (d.settings.weekly_excludes || []).map(label).join(", ");
  sub.textContent = `All but ${exclNames || "nothing"} · tick = ${fmt.usd(d.weekly_budget)} budget`;
  Charts.hbars(box, d.weeks.map((w) => ({
    label: (w.current ? "▸ " : "") + weekDates(w), value: w.total, ref: d.weekly_budget,
    segments: cats(w).map((k) => ({ value: w.categories[k], color: color(k) })),
    tip: `<b>${weekDates(w)}</b>` + cats(w).map((k) => `<div class="r"><span><span class="swatch" style="background:${color(k)}"></span> ${label(k)}</span><span>${fmt.usd2(w.categories[k])}</span></div>`).join("") + `<div class="r"><span>total</span><span>${fmt.usd2(w.total)}</span></div><div class="r"><span>budget</span><span>${fmt.usd(d.weekly_budget)}</span></div>`,
  })), { refName: "weekly budget", scale, labelW: 92 * scale, rowH: Math.min(38 * scale, Math.floor((height - 20 * scale) / d.weeks.length)), barH: 18 * scale });
}
// Share of this month's spending by category. `onClick` is left out in focus mode, where there is nowhere to go.
function monthRing(box, d, height, onClick, scale) {
  const mc = EXP().map((k) => ({ k, v: d.month.categories[k] || 0, a: d.avg12[k] || 0 })).sort((a, b) => b.v - a.v || b.a - a.a);
  Charts.ring(box, mc.map((c) => ({ label: label(c.k), value: c.v, color: color(c.k), onClick,
    tip: `<b>${label(c.k)}</b><div class="r"><span>spent</span><span>${fmt.usd2(c.v)}</span></div><div class="r"><span>12-month average</span><span>${fmt.usd2(c.a)}</span></div>` })),
    { height, scale, total: d.month.expenses, caption: "spent" });
}

// ================================================================== FOCUS MODE
// The month shown: S.focusPeriod, or null for this month. The entry bar is not tied to it.
function focusMonth(p) {
  const now = todayISO().slice(0, 7);
  if (p && p < `${S.meta.years[0] || now.slice(0, 4)}-01`) return;
  S.focusPeriod = p && p < now ? p : null;
  renderFocus();
}
async function renderFocus() {
  const now = todayISO().slice(0, 7), past = S.focusPeriod, p = past || now;
  $("#focus-month").textContent = new Date(p + "-15T12:00").toLocaleDateString("en-US", { month: "long", year: "numeric" });
  $("#focus-prev").disabled = p <= `${S.meta.years[0] || now.slice(0, 4)}-01`;
  $("#focus-next").disabled = $("#focus-now").hidden = !past;
  // a past month is read as of its last day
  const [d, inv] = await Promise.all([api.get("/api/dashboard" + (past ? `?today=${p}-${new Date(+p.slice(0, 4), +p.slice(5), 0).getDate()}` : "")),
    api.get(`/api/transactions?category=invest&period=${p}`)]);
  if (S.view !== "focus" || S.focusPeriod !== past) return;      // left, or another month was picked meanwhile
  if (past) {      // the budget in force on the 1st, as on the Month tab
    const era = budgetFor(p);
    Object.assign(d, { era, weekly_budget: era.weekly, weeks: d.weeks.map((w) => ({ ...w, current: false })) });
    d.month.budget = era.monthly;
  }
  const mon = MON[+d.period.slice(5) - 1], sv = savingsTile("f-acc", `${mon} savings`, d.period, inv, d.era.house_saving || 0, true);
  setKpis($("#focus-kpis"),
    (past ? avgWeekKpi(d) : weekKpi(d, d.this_week ? `This week (${weekDates(d.this_week)})` : undefined)) + monthKpi(d, past) + incomeKpi(d) + sv.html, sv.bind);
  $("#focus-month-title").textContent = `${mon} by category`;
  // text 50% bigger than on the Dashboard, to read at a glance
  $("#focus-weeks-title").textContent = `${mon} by week`;
  weekBars($("#c-focus-weeks"), $("#focus-weeks-sub"), d, 312, 1.5);
  monthRing($("#c-focus-cats"), d, 345, undefined, 1.5);
}

async function renderDash() {
  const [d, y, py] = await Promise.all([api.get("/api/dashboard"), api.get("/api/year/" + S.year), api.get("/api/year/" + (S.year - 1))]);
  const m = d.month;
  const curMonth = +d.period.slice(5);
  const ytd = sum(y.months.slice(0, curMonth).map((x) => x.expenses));

  const goal = d.era.house_saving || 0, saved = m.categories.invest || 0, gn = goalNote(saved, goal);
  setKpis($("#kpis"),
    weekKpi(d) + monthKpi(d) +
    btMonthKpi(d.bt, m, MON[curMonth - 1]) +
    btYearKpi(d.bt) +
    kpi(`${S.year} avg / month`, fmt.usd(ytd / curMonth), `${S.year - 1}: <b>${fmt.usd(sum(py.months.map((x) => x.expenses)) / Math.max(1, py.months.filter((x) => x.has_data).length))}</b>/mo`) +
    `<div class="kpi"><div class="label">Savings goal / month</div><div class="value">${money("d-goal", goal, "Click to change the goal, from this month on")}</div>` +
      `<div class="note"><b>${fmt.usd(saved)}</b> saved in ${MON[curMonth - 1]} · ${gn.note}</div>${gn.meter}</div>`,
    () => bindMoney("d-goal", (v) => saveGoal(d.period, v)));

  // One screen: weekly budget · this month by category · month pace · spend per month.
  // (Category YTD and the category x month grid live on the Year tab; latest entries = the last 5 charges above.)
  const DH = 230;   // chart height, so the four panels line up and the page fits one screen
  $("#dash-year-title").textContent = `Spend per month · ${S.year}`;
  Charts.columns($("#c-year-months"), MON.map((x) => x[0]),
    [{ key: "exp", label: "Expenses", color: theme.green, values: y.months.map((x, i) => (i < curMonth ? x.expenses : 0)) }],
    { height: DH, ref: { values: MON.map((_, i) => budgetFor(ym(S.year, i + 1)).monthly), label: "budget" }, highlight: curMonth - 1, labelTotals: false,
      tipTitle: (i) => `${MON[i]} ${S.year}`, onClick: (i) => { S.period = ym(S.year, i + 1); setView("month"); } });

  $("#dash-month-title").textContent = `${MON[curMonth - 1]} by category`;
  monthRing($("#c-month-cats"), d, DH, () => { S.period = d.period; setView("month"); });

  weekBars($("#c-weeks"), $("#week-sub"), d, DH);

  // pace: cumulative spend this month vs even pace, and last month
  const [txs, prev] = await Promise.all([api.get(`/api/transactions?period=${d.period}`), api.get(`/api/transactions?period=${prevPeriod(d.period)}`)]);
  const cum = (rows, days) => { const a = Array(days).fill(0); rows.filter((r) => EXP().includes(r.category)).forEach((r) => { const i = Math.min(days, Math.max(1, +r.date.slice(8, 10))) - 1; a[i] += r.amount; }); let s = 0; return a.map((v) => (s += v)); };
  const thisCum = cum(txs, m.days).map((v, i) => (i < m.day ? v : null));
  const prevDays = new Date(+d.period.slice(0, 4), curMonth - 1, 0).getDate();
  const prevCum = cum(prev, prevDays).slice(0, m.days);
  Charts.lines($("#c-pace"), Array.from({ length: m.days }, (_, i) => (i === 0 || (i + 1) % 5 === 0 ? String(i + 1) : "")),
    [{ label: periodLabel(prevPeriod(d.period)), color: theme.gold, values: prevCum, width: 2, endLabel: MON[(curMonth + 10) % 12] },
     { label: MON[curMonth - 1], color: theme.green, values: thisCum, width: 2.5, endLabel: MON[curMonth - 1], area: true }],
    { height: DH, refs: [{ label: "even pace", values: Array.from({ length: m.days }, (_, i) => evenPace(m, i + 1)) }], xShowAll: true, tipTitle: (i) => `Day ${i + 1}` });

  renderLastCharges(d.last_charges, d.today);
}

// Last 5 charges under the entry bar: what's already in, so you know where to pick up on the card statement.
function renderLastCharges(rows, today) {
  const box = $("#last-charges");
  if (!rows || !rows.length) { box.innerHTML = ""; return; }
  const day = (iso) => {
    const d = new Date(iso + "T12:00");
    const ago = Math.round((new Date(today + "T12:00") - d) / 864e5);
    const rel = ago === 0 ? "today" : ago === 1 ? "yesterday" : `${ago} days ago`;
    return `<span class="lc-date">${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</span><span class="lc-ago">${rel}</span>`;
  };
  box.innerHTML = `<div class="lc-head"><span>LAST 5 CHARGES</span><span>newest charge: ${day(rows[0].date)}</span></div>
    <table class="grid lc"><tbody>${rows.map((r) => `<tr data-id="${r.id}">
      <td class="lc-d">${day(r.date)}</td>
      <td class="edit" data-f="description">${esc(r.description)}</td>
      <td class="edit" data-f="category">${catSwatch(r.category)} <span class="small">${esc(r.subcategory)}</span></td>
      <td class="num edit" data-f="amount">${fmt.usd2(r.amount)}</td>
      <td><button class="rowbtn" data-del="${r.id}" title="Delete">✕</button></td></tr>`).join("")}</tbody></table>`;
  bindTxTable(box, rows);
}

function prevPeriod(p) { let y = +p.slice(0, 4), m = +p.slice(5) - 1; if (!m) { m = 12; y--; } return `${y}-${String(m).padStart(2, "0")}`; }
function nextPeriod(p) { let y = +p.slice(0, 4), m = +p.slice(5) + 1; if (m > 12) { m = 1; y++; } return `${y}-${String(m).padStart(2, "0")}`; }

// ================================================================== TRANSACTION TABLE (shared)
function txTable(rows, o = {}) {
  if (!rows.length) return `<div class="empty">No entries.</div>`;
  const cols = o.compact
    ? ["date", "description", "category", "amount"]
    : ["date", "description", "amount", "category", "subcategory", "tags"];
  const head = { date: "Date", description: "Item", amount: "Price", category: "Category", subcategory: "Subcategory", tags: "Tags" };
  let h = `<table class="grid"><thead><tr>${cols.map((c) => `<th class="${c === "amount" ? "num" : ""}">${head[c]}</th>`).join("")}<th></th></tr></thead><tbody>`;
  rows.forEach((r) => {
    h += `<tr data-id="${r.id}">` + cols.map((c) => {
      if (c === "date") return `<td class="mono muted edit" data-f="date">${r.date.slice(5)}${o.compact ? "" : ""}</td>`;
      if (c === "amount") return `<td class="num edit" data-f="amount">${fmt.usd2(r.amount)}</td>`;
      if (c === "category") return `<td class="edit" data-f="category">${catSwatch(r.category)}${o.compact ? ` <span class="small">${esc(r.subcategory)}</span>` : ""}</td>`;
      if (c === "subcategory") return `<td class="edit" data-f="subcategory">${esc(r.subcategory)}</td>`;
      if (c === "tags") return `<td class="edit" data-f="tags">${tagHTML(r.tags)}</td>`;
      return `<td class="edit" data-f="description">${esc(r.description)}</td>`;
    }).join("") + `<td><button class="rowbtn" data-del="${r.id}" title="Delete">✕</button></td></tr>`;
  });
  return h + "</tbody></table>";
}

function bindTxTable(container, rows) {
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  container.querySelectorAll("button[data-del]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const r = byId[b.dataset.del];
    if (!confirm(`Delete “${r.description}” ${fmt.usd2(r.amount)} on ${r.date}?`)) return;
    await api.send("DELETE", "/api/transactions/" + r.id);
    toast(`Deleted ${r.description}`, () => api.send("POST", "/api/transactions", { ...r, period: r.period }));
    render();
  }));
  container.querySelectorAll("td.edit").forEach((td) => td.addEventListener("click", () => {
    if (td.querySelector("input,select")) return;
    const r = byId[td.closest("tr").dataset.id], f = td.dataset.f;
    let inp;
    if (f === "category") {
      inp = document.createElement("select");
      inp.innerHTML = Object.keys(CAT()).map((k) => `<option value="${k}" ${k === r.category ? "selected" : ""}>${label(k)}</option>`).join("");
    } else if (f === "subcategory") {
      inp = document.createElement("select");
      const subs = [...new Set([...(S.meta.subcategories[r.category] || []), r.subcategory])];
      inp.innerHTML = subs.map((s) => `<option ${s === r.subcategory ? "selected" : ""}>${esc(s)}</option>`).join("") + `<option value="__new">New subcategory…</option>`;
    } else {
      inp = document.createElement("input");
      inp.type = f === "date" ? "date" : f === "amount" ? "number" : "text";
      if (f === "amount") inp.step = "0.01";
      inp.value = f === "tags" ? r.tags.join(", ") : r[f];
    }
    inp.className = "inline";
    td.innerHTML = "";
    td.appendChild(inp);
    inp.focus();
    let done = false;
    const save = async () => {
      if (done) return; done = true;
      let v = inp.value;
      if (v === "__new") { v = prompt("New subcategory name:"); if (!v) return render(); S.meta.subcategories[r.category] = [...(S.meta.subcategories[r.category] || []), v]; }
      const body = { [f]: f === "tags" ? v.split(",").map((s) => s.trim()).filter(Boolean) : v };
      if (f === "category") body.subcategory = "";
      const same = f === "subcategory" || f === "category"
        ? rows.filter((x) => x.description.toLowerCase().trim() === r.description.toLowerCase().trim() && x.category === r.category).length : 0;
      if ((f === "subcategory" || f === "category") && same > 1 && confirm(`Apply to all ${same}+ rows named “${r.description}”?`)) body.apply_to_same_item = true;
      try { await api.send("PATCH", "/api/transactions/" + r.id, body); } catch (err) { alert(err.message); }
      render();
    };
    inp.addEventListener("blur", save);
    inp.addEventListener("change", () => { if (inp.tagName === "SELECT") save(); });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); if (e.key === "Escape") { done = true; render(); } });
  }));
}

// ================================================================== MONTH
async function renderMonth() {
  const p = S.period;
  const firstP = `${S.meta.years[0]}-01`;
  const sel = $("#month-pick");
  if (!sel.options.length || sel.dataset.built !== S.meta.today) {
    let opts = [], q = todayISO().slice(0, 7);
    while (q >= firstP) { opts.push(q); q = prevPeriod(q); }
    sel.innerHTML = opts.map((o) => `<option value="${o}">${periodLabel(o)}</option>`).join("");
    sel.dataset.built = S.meta.today;
    sel.onchange = () => { S.period = sel.value; renderMonth(); };
    $("#month-prev").onclick = () => { S.period = prevPeriod(S.period); renderMonth(); };
    $("#month-next").onclick = () => { if (S.period < todayISO().slice(0, 7)) { S.period = nextPeriod(S.period); renderMonth(); } };
  }
  sel.value = p;
  $("#month-title").textContent = periodLabel(p).toUpperCase();
  const [rows, hist, bt] = await Promise.all([api.get(`/api/transactions?period=${p}&sort=date_asc`), api.get("/api/history"),
    api.get("/api/bigthings/" + p.slice(0, 4)).catch(() => null)]);
  const filter = S.monthFilter || "all";
  // Transit is a subcategory with a tab of its own, next to Misc where it is entered
  const tabName = (k) => (k === "all" ? "All" : k === "transit" ? "Transit" : label(k));
  const tabs = ["all", ...Object.keys(CAT()).flatMap((k) => (k === "misc" ? [k, "transit"] : [k]))];
  $("#month-cat-filter").innerHTML = tabs.map((k) => `<button data-k="${k}" class="${filter === k ? "on" : ""}">${tabName(k)}</button>`).join("");
  $$("#month-cat-filter button").forEach((b) => (b.onclick = () => { S.monthFilter = b.dataset.k; renderMonth(); }));

  const byCat = {};
  rows.forEach((r) => (byCat[r.category] = (byCat[r.category] || 0) + r.amount));
  const exp = sum(EXP().map((k) => byCat[k])), inc = byCat.income || 0, budget = budgetFor(p).monthly;
  // 12 months before this one, for averages
  const idx = hist.months.findIndex((x) => x.period === p);
  const before = hist.months.filter((x) => x.period < p).slice(-12);
  const avg = (k) => (before.length ? sum(before.map((x) => x.categories[k])) / before.length : 0);
  const sv = savingsTile("m-acc", "Savings", p, rows, budgetFor(p).house_saving || 0);
  // Big Things fund for this month: income − expenses − philanthropy − investments; balance after the month
  const btm = bt && bt.months.find((x) => x.period === p);
  const btKpi = btm
    ? kpi(`${MON[+p.slice(5) - 1]} Big Things Fund`, signed(btm.bt), `balance after ${MON[+p.slice(5) - 1]}: <b>${fmt.usd(btm.balance)}</b>`)
    : kpi("Big Things Fund", "–", "restart Ledger to load");
  if (p !== S.period) return;   // another month was picked meanwhile
  setKpis($("#month-kpis"),
    kpi("Expenses", fmt.usd2(exp), `${exp <= budget ? '<b class="under">' + fmt.usd(budget - exp) + "</b> under" : '<b class="over">' + fmt.usd(exp - budget) + "</b> over"} ${fmt.usd(budget)} budget`, { value: exp, max: budget }) +
    kpi("Income", fmt.usd2(inc), "") +
    kpi("Net", `<span class="${inc - exp >= 0 ? "under" : "over"}">${fmt.usd2(inc - exp)}</span>`, inc > 0 ? `saved ${Math.round(((inc - exp) / inc) * 100)}% of income` : "") +
    sv.html +
    btKpi, sv.bind);

  const shown = filter === "all" ? rows : rows.filter((r) => (filter === "transit" ? r.subcategory === "Transit" : r.category === filter));
  $("#month-cat-total").innerHTML = filter === "all" ? ""
    : `<span class="swatch" style="background:${color(filter === "transit" ? "misc" : filter)}"></span><span class="name">${tabName(filter)}</span><span class="amt">${fmt.usd2(sum(shown.map((r) => r.amount)))}</span>`;
  $("#month-table").innerHTML = txTable(shown);
  bindTxTable($("#month-table"), rows);

  const cats = EXP().map((k) => ({ k, v: byCat[k] || 0 })).sort((a, b) => b.v - a.v);
  Charts.hbars($("#c-m-cats"), cats.map((c) => ({ label: label(c.k), value: c.v, ref: avg(c.k), color: color(c.k), onClick: () => { S.monthFilter = c.k; renderMonth(); } })), { refName: "12-month average", labelW: 92 });
  const subs = {};
  rows.filter((r) => EXP().includes(r.category)).forEach((r) => { const key = r.category + "|" + r.subcategory; subs[key] = (subs[key] || 0) + r.amount; });
  const subItems = Object.entries(subs).sort((a, b) => b[1] - a[1]).slice(0, 14);
  Charts.hbars($("#c-m-subs"), subItems.map(([k, v]) => ({ label: k.split("|")[1], value: v, color: color(k.split("|")[0]) })), { labelW: 162, rowH: 20, barH: 12 });
  const days = new Date(+p.slice(0, 4), +p.slice(5), 0).getDate();
  const dayCats = EXP().filter((k) => k !== "living");
  Charts.columns($("#c-m-days"), Array.from({ length: days }, (_, i) => ((i + 1) % 5 === 0 || i === 0 ? String(i + 1) : "")),
    dayCats.map((k) => ({ key: k, label: label(k), color: color(k), values: Array.from({ length: days }, (_, i) => sum(rows.filter((r) => r.category === k && +r.date.slice(8) === i + 1 && r.date.slice(0, 7) === p).map((r) => r.amount))) })),
    { height: 170, tipTitle: (i) => `${MON[+p.slice(5) - 1]} ${i + 1}` });
}

// ================================================================== YEAR
async function renderYear() {
  $("#year-pick").innerHTML = S.meta.years.map((y) => `<button class="${y === S.year ? "on" : ""}" data-y="${y}">${y}</button>`).join("");
  $$("#year-pick button").forEach((b) => (b.onclick = () => { S.year = +b.dataset.y; renderYear(); }));
  const [y, py] = await Promise.all([api.get("/api/year/" + S.year), api.get("/api/year/" + (S.year - 1))]);
  const live = y.months.filter((x) => x.has_data);
  const n = Math.max(1, live.length);              // to divide by
  const exp = sum(y.months.map((x) => x.expenses)), inc = sum(y.months.map((x) => x.income));
  const budgets = MON.map((_, i) => budgetFor(ym(S.year, i + 1)).monthly);
  const liveIdx = y.months.map((x, i) => (x.has_data ? i : -1)).filter((i) => i >= 0);
  const budget = liveIdx.length ? sum(liveIdx.map((i) => budgets[i])) / liveIdx.length : budgets[0];
  const pyExpSame = sum(liveIdx.map((i) => py.months[i].expenses));
  $("#year-kpis").innerHTML =
    kpi(`${S.year} expenses`, fmt.usd(exp), live.length ? `${n} month${n > 1 ? "s" : ""} of data` : "nothing entered yet") +
    kpi("Income", fmt.usd(inc), "") +
    kpi("Net · savings rate", `<span class="${inc - exp >= 0 ? "under" : "over"}">${fmt.usd(inc - exp)}</span>`, inc ? `${Math.round(((inc - exp) / inc) * 100)}% of income kept` : "") +
    kpi("Average / month", fmt.usd(exp / n), `budget ${fmt.usd(budget)}${new Set(liveIdx.map((i) => budgets[i])).size > 1 ? " (average of the year's eras)" : ""}`) +
    kpi(`vs. ${S.year - 1}`, `${exp - pyExpSame >= 0 ? "+" : ""}${fmt.usd(exp - pyExpSame)}`, pyExpSame ? `same months: ${fmt.usd(pyExpSame)} (${exp >= pyExpSame ? "+" : ""}${Math.round(((exp - pyExpSame) / pyExpSame) * 100)}%)` : "no data");

  const order = ["living", "food", "car", "misc", "beer", "big"].filter((k) => EXP().includes(k));
  $("#lg-year").innerHTML = order.slice().reverse().map((k) => `<span><span class="swatch" style="background:${color(k)}"></span>${label(k)}</span>`).join("");
  Charts.columns($("#c-y-stack"), MON, order.map((k) => ({ key: k, label: label(k), color: color(k), values: y.months.map((x) => x.categories[k]) })),
    { height: 260, ref: { values: budgets, label: "budget" }, labelTotals: true, tipTitle: (i) => `${MON[i]} ${S.year}`, onClick: (i) => { S.period = ym(S.year, i + 1); setView("month"); } });
  Charts.lines($("#c-y-inout"), MON, [
    { label: "Income", color: theme.gold, values: y.months.map((x) => (x.has_data ? x.income : null)), endLabel: "Income" },
    { label: "Expenses", color: theme.green, values: y.months.map((x) => (x.has_data ? x.expenses : null)), endLabel: "Expenses" },
  ], { height: 260, xShowAll: true, tipTitle: (i) => `${MON[i]} ${S.year}` });

  const cats = EXP().map((k) => ({ k, v: sum(y.months.map((x) => x.categories[k])), p: sum(liveIdx.map((i) => py.months[i].categories[k])) })).sort((a, b) => b.v - a.v);
  cats.push({ k: "philanthropy", v: sum(y.months.map((x) => x.categories.philanthropy)), p: sum(liveIdx.map((i) => py.months[i].categories.philanthropy)) });
  Charts.hbars($("#c-y-cats"), cats.map((c) => ({ label: label(c.k), value: c.v, ref: c.p, color: color(c.k) })), { refName: `${S.year - 1}, same months`, labelW: 100 });
  const subs = y.subcategories.filter((s) => EXP().includes(s.category)).slice(0, 18);
  Charts.hbars($("#c-y-subs"), subs.map((s) => ({ label: s.subcategory, value: s.total, color: color(s.category),
    tip: `<b>${esc(s.subcategory)}</b><div class="r"><span>${label(s.category)}</span><span>${fmt.usd2(s.total)}</span></div><div class="r"><span>entries</span><span>${s.n}</span></div>`,
    onClick: () => { $("#h-cat").value = s.category; S.histSub = s.subcategory; $("#h-year").value = S.year; setView("history"); } })), { labelW: 160, rowH: 20, barH: 12 });
  Charts.heat($("#y-heat"), MON.map((x) => x.slice(0, 3)), order.map((k) => ({ label: label(k), color: color(k), values: y.months.map((x) => x.categories[k]) })));
  $("#y-top").innerHTML = txTable(y.top);
  bindTxTable($("#y-top"), y.top);
  renderYoY();
  renderYearDays();
}

// Spending by day over the whole year, and by day of the week. By day has two views: "everyday" (default; the
// same rows as the weekday chart, so one plain axis fits every year) and "all" (everything but Living).
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
async function renderYearDays() {
  const Y = S.year;
  const [cur, wd, pwd] = await Promise.all([api.get("/api/daily?year=" + Y), api.get("/api/weekday?year=" + Y), api.get("/api/weekday?year=" + (Y - 1))]);
  if (Y !== S.year) return;   // another year was picked meanwhile
  const everyday = S.dailyView !== "all";
  $$("#y-daily-seg button").forEach((b) => { b.classList.toggle("on", (b.dataset.v === "all") !== everyday); b.onclick = () => { S.dailyView = b.dataset.v; renderYearDays(); }; });
  $("#y-daily-sub").textContent = everyday ? "Dollars per day, without Living, Big Expenses and outliers · line = 30-day average" : "Dollars per day, without Living (rent, utilities) · line = 30-day average";
  const nonLiving = EXP().filter((k) => k !== "living");
  const cats = everyday ? wd.categories : nonLiving;
  const allBy = Object.fromEntries(cur.days.map((d) => [d.date, d.categories]));
  const byDate = everyday ? wd.daily : allBy;
  const today = todayISO();
  const end = String(Y) === today.slice(0, 4) ? today : `${Y}-12-31`;
  // the first year on record starts part way through: those earlier days are unknown, not $0
  const from = Y === S.meta.years[0] && cur.days.length ? cur.days[0].date : `${Y}-01-01`;
  const row = (k, v) => `<div class="r"><span>${k}</span><span>${v}</span></div>`;
  const catRow = (k, v) => row(`<span class="swatch" style="background:${color(k)}"></span> ${label(k)}`, fmt.usd2(v));
  const days = [];
  for (const d = new Date(`${Y}-01-01T12:00`); ; d.setDate(d.getDate() + 1)) {
    const iso = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    if (iso > end) break;
    const c = byDate[iso] || {}, v = iso < from ? null : sum(cats.map((k) => c[k]));
    const a = allBy[iso] || {}, left = sum(nonLiving.map((k) => a[k])) - (v || 0);
    days.push({ date: iso, value: v, tip: `<b>${DOW[(d.getDay() + 6) % 7]} ${MON[d.getMonth()]} ${d.getDate()}</b>` + (v == null ? "no records yet" :
      cats.filter((k) => c[k]).map((k) => catRow(k, c[k])).join("") + row("total", fmt.usd2(v)) + (left > 0.005 ? row("big or outlier (not shown)", fmt.usd2(left)) : "") + (a.living ? row("Living (not shown)", fmt.usd2(a.living)) : "")) });
  }
  $("#y-daily-title").textContent = `Spending by day · ${Y}`;
  Charts.daily($("#c-y-daily"), days, { height: 270, avg: 30, max: everyday ? 320 : 600, step: everyday ? 100 : 200, slots: new Date(Y, 1, 29).getDate() === 29 ? 366 : 365, monthNames: MON,
    onClick: (d) => { S.period = d.date.slice(0, 7); setView("month"); } });

  // day of the week: everyday spending only. The server leaves out Living, Big Expenses and 5-sigma purchases.
  const has = pwd.days.some((x) => x.total);
  $("#lg-dow").innerHTML = wd.categories.map((k) => `<span><span class="swatch" style="background:${color(k)}"></span>${label(k)}</span>`).join("");
  $("#y-dow-sub").textContent = `Average per weekday, without Living, Big Expenses and outliers`;
  Charts.hbars($("#c-y-dow"), wd.days.map((x, w) => ({
    label: DOW[w], value: x.total, ref: has ? pwd.days[w].total : null,
    segments: wd.categories.filter((k) => x.categories[k] > 0).map((k) => ({ value: x.categories[k], color: color(k) })),
    tip: `<b>${DOW[w]} · ${Y}</b>` + wd.categories.filter((k) => x.categories[k] > 0).map((k) => catRow(k, x.categories[k])).join("") +
      row(`average ${DOW[w]}`, fmt.usd2(x.total)) + row(`${DOW[w]}s counted`, x.n) + (has ? row(Y - 1, fmt.usd2(pwd.days[w].total)) : ""),
  })), { refName: has ? `${Y - 1}` : null, labelW: 40, rowH: 25, barH: 15 });
  const cutName = (t) => (t.length > 26 ? t.slice(0, 25).trim() + "…" : t);
  $("#y-dow-out").innerHTML = wd.outliers.length
    ? `Outliers left out (over ${fmt.usd(wd.cutoff)} = mean + 5σ): ` + wd.outliers.map((r) => `<span title="${esc(r.description)} · ${r.date}">${esc(cutName(r.description))} ${fmt.usd(r.amount)}</span>`).join(" · ")
    : "No outliers this year (mean + 5σ).";
}

// Year over year: spend ratios (as on the Total sheets, row 21) and food per day / per meal (rows 41–44).
async function renderYoY() {
  const d = await api.get("/api/yoy");
  $("#yoy-checks").textContent = d.paychecks_per_year;
  const pct = (v) => (v == null ? `<span class="muted">–</span>` : `${Math.round(v * 1000) / 10}%`);
  const rows = d.years.slice().reverse();
  let h = `<table class="grid"><thead><tr><th>Year</th><th class="num">Days</th><th class="num">Expenses</th><th class="num">Income</th>
    <th class="num">Real spend ratio</th><th class="num">Take home / paycheck</th><th class="num">Spend ratio after tax</th>
    <th class="num">Food</th><th class="num">Food / day</th><th class="num">Per meal · 2 a day</th><th class="num">Per meal · 3 a day</th></tr></thead><tbody>`;
  rows.forEach((r) => {
    const cur = r.year === S.year;
    h += `<tr${cur ? ' style="font-weight:600"' : ""}><td class="mono">${r.year}${r.months < 12 ? ` <span class="small muted">${r.months} mo</span>` : ""}</td>
      <td class="num muted">${r.days}</td><td class="num">${fmt.usd(r.expenses)}</td><td class="num">${fmt.usd(r.income)}</td>
      <td class="num"><span class="${r.real_ratio > 1 ? "over" : ""}">${pct(r.real_ratio)}</span></td>
      <td class="num edit th-edit" data-y="${r.year}" title="Click to set take-home pay per paycheck for ${r.year}">${r.take_home ? fmt.usd2(r.take_home) : '<span class="muted">set…</span>'}</td>
      <td class="num">${pct(r.after_tax_ratio)}</td>
      <td class="num">${fmt.usd(r.food)}</td><td class="num">${r.food_per_day == null ? "–" : fmt.usd2(r.food_per_day)}</td>
      <td class="num">${r.food_per_meal_2 == null ? "–" : fmt.usd2(r.food_per_meal_2)}</td><td class="num">${r.food_per_meal_3 == null ? "–" : fmt.usd2(r.food_per_meal_3)}</td></tr>`;
  });
  $("#y-yoy").innerHTML = h + "</tbody></table>";
  $$("#y-yoy .th-edit").forEach((td) => (td.onclick = async () => {
    const y = td.dataset.y, cur = (S.meta.settings.take_home || {})[y];
    const v = prompt(`Take-home pay per paycheck in ${y} (leave empty to clear):`, cur ?? "");
    if (v === null) return;
    const th = Object.assign({}, S.meta.settings.take_home || {});
    const num = parseFloat(String(v).replace(/[$,]/g, ""));
    if (isNaN(num)) delete th[y]; else th[y] = num;
    S.meta.settings = await api.send("PUT", "/api/settings", { take_home: th });
    renderYoY();
  }));
}

// ================================================================== INVESTMENTS
const ACCOUNT_COLORS = [theme.gold, theme.green, theme.purple, "#B9B7B0"];
async function renderInvest() {
  const d = await api.get("/api/investments");
  const years = d.years.map((x) => x.year);
  if (!S.investYear || !years.includes(S.investYear)) S.investYear = years.includes(S.year) ? S.year : years[years.length - 1];
  const Y = S.investYear;
  $("#invest-pick").innerHTML = years.map((y) => `<button class="${y === Y ? "on" : ""}" data-y="${y}">${y}</button>`).join("");
  $$("#invest-pick button").forEach((b) => (b.onclick = () => { S.investYear = +b.dataset.y; renderInvest(); }));
  const acc = d.accounts, col = (a) => ACCOUNT_COLORS[acc.indexOf(a) % ACCOUNT_COLORS.length];
  const yr = d.years.find((x) => x.year === Y) || { accounts: {}, total: 0 };
  const months = MON.map((_, i) => d.months.find((m) => m.period === `${Y}-${String(i + 1).padStart(2, "0")}`) || { accounts: {}, total: 0 });
  const nMonths = months.filter((m) => m.total).length;
  const allTime = sum(d.years.map((x) => x.total));
  const py = d.years.find((x) => x.year === Y - 1);
  $("#invest-kpis").innerHTML =
    kpi(`${Y} invested`, fmt.usd(yr.total), py ? `${Y - 1}: <b>${fmt.usd(py.total)}</b>` : "") +
    acc.slice(0, 2).map((a) => kpi(`${a} · ${Y}`, fmt.usd(yr.accounts[a] || 0), `all years: <b>${fmt.usd(sum(d.years.map((x) => x.accounts[a])))}</b>`)).join("") +
    kpi("Average / month", fmt.usd(nMonths ? yr.total / nMonths : 0), `${nMonths} month${nMonths === 1 ? "" : "s"} with transfers in ${Y}`) +
    kpi("All years", fmt.usd(allTime), `${years[0]}–${years[years.length - 1]}`);
  $("#lg-invest").innerHTML = acc.map((a) => `<span><span class="swatch" style="background:${col(a)}"></span>${esc(a)}</span>`).join("");
  $("#invest-month-title").textContent = `Invested per month · ${Y}`;
  Charts.columns($("#c-inv-months"), MON, acc.map((a) => ({ key: a, label: a, color: col(a), values: months.map((m) => m.accounts[a] || 0) })),
    { height: 240, labelTotals: true, tipTitle: (i) => `${MON[i]} ${Y}` });
  Charts.columns($("#c-inv-years"), years.map(String), acc.map((a) => ({ key: a, label: a, color: col(a), values: d.years.map((x) => x.accounts[a] || 0) })),
    { height: 240, labelTotals: true, highlight: years.indexOf(Y), onClick: (i) => { S.investYear = years[i]; renderInvest(); } });
  const rows = d.rows.filter((r) => r.date.startsWith(String(Y)));
  $("#inv-rows").innerHTML = txTable(rows);
  rows.forEach((r) => { const s = $(`#inv-rows tr[data-id="${r.id}"] .swatch`); if (s) s.style.background = col(r.subcategory); });   // same colors as the charts
  bindTxTable($("#inv-rows"), rows);
}

// ================================================================== BIG THINGS FUND
async function renderBT() {
  const all = await api.get("/api/bigthings");
  const years = all.years.map((x) => x.year);
  const thisYear = new Date().getFullYear();
  if (!S.btYear || !years.includes(S.btYear)) S.btYear = years.includes(thisYear) ? thisYear : years[years.length - 1];
  const Y = S.btYear;
  $("#bt-pick").innerHTML = years.map((y) => `<button class="${y === Y ? "on" : ""}" data-y="${y}">${y}</button>`).join("");
  $$("#bt-pick button").forEach((b) => (b.onclick = () => { S.btYear = +b.dataset.y; renderBT(); }));
  const b = await api.get("/api/bigthings/" + Y);
  const live = Y === thisYear ? b.months.filter((m) => m.period <= todayISO().slice(0, 7)) : b.months;
  const last = live[live.length - 1] || { bt: 0, balance: b.rollover };
  const nLive = live.filter((m) => m.has_data).length || 1;
  $("#bt-kpis").innerHTML =
    kpi(Y === thisYear ? "Balance now" : `Balance end of ${Y}`, `<span class="${b.balance < 0 ? "over" : ""}">${fmt.usd(b.balance)}</span>`, `carried in ${fmt.usd(b.rollover)} ${signed(b.ytd)} this year`) +
    kpi(`${MON[+last.period?.slice(5) - 1] || ""} ${Y}`.trim(), signed(last.bt), Y === thisYear ? "this month so far" : "last month of the year") +
    kpi(`${Y} change`, signed(b.ytd), `${live.filter((m) => m.bt > 0).length} months up · ${live.filter((m) => m.bt < 0).length} down`) +
    kpi(`Carried in from ${Y - 1}`, fmt.usd(b.rollover), b.rollover_on_sheet ? "from your Total sheet (BT rollover)" : `${Y - 1}'s end balance in the app`) +
    kpi("Average / month", signed(b.ytd / nLive), `invested ${fmt.usd(sum(live.map((m) => m.investments)))} in ${Y}`);
  $("#bt-chart-title").textContent = `Each month · ${Y}`;
  const vals = MON.map((_, i) => (live[i] && live[i].has_data ? live[i].bt : null));
  Charts.signedColumns($("#c-bt"), MON, vals, {
    height: 260, label: "left over", line: { label: "balance", values: MON.map((_, i) => (live[i] ? live[i].balance : null)) },
    tipTitle: (i) => `${MON[i]} ${Y}`,
    tipExtra: (i) => live[i] ? ["income", "expenses", "philanthropy", "investments"].map((k) => `<div class="r"><span>${k}</span><span>${fmt.usd2(live[i][k])}</span></div>`).join("") : "",
  });
  $("#bt-years").innerHTML = `<table class="grid"><thead><tr><th>Year</th><th class="num">Carried in</th><th class="num">Change</th><th class="num">End balance</th></tr></thead><tbody>` +
    all.years.slice().reverse().map((x) => `<tr class="bt-year" data-y="${x.year}" style="cursor:pointer${x.year === Y ? ";font-weight:600" : ""}"><td class="mono">${x.year}</td>
      <td class="num">${fmt.usd(x.rollover)}${x.rollover_on_sheet ? "" : ' <span class="small muted" title="no rollover on that year\'s Total sheet; carried from the year before">*</span>'}</td>
      <td class="num">${signed(x.ytd)}</td><td class="num">${fmt.usd(x.balance)}</td></tr>`).join("") + "</tbody></table>" +
    `<p class="small muted">* no rollover typed on that year's Total sheet, so the app carries the year before's end balance.</p>`;
  $$("#bt-years .bt-year").forEach((tr) => (tr.onclick = () => { S.btYear = +tr.dataset.y; renderBT(); }));
  $("#bt-table-title").textContent = `Month by month · ${Y}`;
  $("#bt-months").innerHTML = `<table class="grid"><thead><tr><th>Month</th><th class="num">Income</th><th class="num">Expenses</th><th class="num">Philanthropy</th><th class="num">Investments</th><th class="num">Left over (BT)</th><th class="num">Balance</th></tr></thead><tbody>` +
    `<tr><td class="muted">Carried in</td><td></td><td></td><td></td><td></td><td></td><td class="num">${fmt.usd2(b.rollover)}</td></tr>` +
    live.map((m) => `<tr><td>${periodLabel(m.period)}</td><td class="num">${fmt.usd2(m.income)}</td><td class="num">${fmt.usd2(m.expenses)}</td><td class="num">${fmt.usd2(m.philanthropy)}</td><td class="num">${fmt.usd2(m.investments)}</td><td class="num">${signed(m.bt)}</td><td class="num">${fmt.usd2(m.balance)}</td></tr>`).join("") +
    "</tbody></table>";
}

// ================================================================== NOTES
async function renderNotes() {
  const { notes } = await api.get("/api/notes");
  if (!notes.length) { $("#notes-table").innerHTML = `<div class="empty">No notes yet.</div>`; return; }
  $("#notes-table").innerHTML = `<table class="grid notes"><thead><tr><th style="width:26%">Note</th><th class="num" style="width:12%">Amount</th><th>Details</th><th style="width:11%">Updated</th><th></th></tr></thead><tbody>` +
    notes.map((n) => `<tr data-id="${n.id}"><td contenteditable="true" data-f="title">${esc(n.title)}</td>
      <td class="num" contenteditable="true" data-f="amount">${n.amount == null ? "" : fmt.usd2(n.amount)}</td>
      <td contenteditable="true" data-f="body">${esc(n.body)}</td><td class="mono small muted">${esc((n.updated_at || "").slice(0, 10))}</td>
      <td><button class="rowbtn" data-del="${n.id}" title="Delete">✕</button></td></tr>`).join("") + "</tbody></table>";
  $$("#notes-table td[contenteditable]").forEach((td) => {
    const before = td.textContent;
    td.addEventListener("keydown", (e) => { if (e.key === "Enter" && td.dataset.f !== "body") { e.preventDefault(); td.blur(); } });
    td.addEventListener("blur", async () => {
      const v = td.textContent.trim();
      if (v === before.trim()) return;
      const f = td.dataset.f, id = td.closest("tr").dataset.id;
      let val = v;
      if (f === "amount") { val = v === "" ? null : parseFloat(v.replace(/[$,−]/g, (c) => (c === "−" ? "-" : ""))); if (val !== null && isNaN(val)) { toast("Amount must be a number"); return renderNotes(); } }
      await api.send("PATCH", "/api/notes/" + id, { [f]: val });
      toast("Note saved");
      renderNotes();
    });
  });
  $$("#notes-table [data-del]").forEach((b) => (b.onclick = async () => {
    const n = await api.send("DELETE", "/api/notes/" + b.dataset.del);
    toast(`Deleted note “${n.title}”`, () => api.send("POST", "/api/notes", { title: n.title, amount: n.amount, body: n.body }));
    renderNotes();
  }));
}

// ================================================================== HISTORY
async function renderHistory() {
  const [h, daily] = await Promise.all([api.get("/api/history"), api.get("/api/daily")]);
  const ms = h.months.filter((m) => m.period >= "2019-09" && m.period <= todayISO().slice(0, 7));
  const roll = ms.map((_, i) => (i >= 11 ? sum(ms.slice(i - 11, i + 1).map((x) => x.expenses)) / 12 : null));
  Charts.lines($("#c-h-months"), ms.map((m) => (m.period.endsWith("-01") ? m.period.slice(0, 4) : "")),
    [{ label: "Month", color: theme.gold, values: ms.map((m) => m.expenses), width: 1.25, endLabel: false },
     { label: "12-mo average", color: theme.green, values: roll, width: 2.5, endLabel: "12-mo avg" }],
    { height: 280, xShowAll: true, refs: [{ label: "budget", values: ms.map((m) => budgetFor(m.period).monthly) }], tipTitle: (i) => periodLabel(ms[i].period) });
  renderHistYoY(daily.days);
  renderHistYears(h);
  const years = h.years.map((y) => y.year);
  const perMo = (y, v) => (v || 0) / Math.max(1, y.months);
  Charts.smallLines($("#c-h-small"), years, [
    ...[...EXP(), "income"].map((k) => ({ label: label(k), color: k === "income" ? theme.gold : color(k), values: h.years.map((y) => perMo(y, y.categories[k])) })),
    { label: "Transit", color: color("misc"), values: h.years.map((y) => perMo(y, y.transit)) },
    { label: "Big Things fund", color: theme.green, values: h.years.map((y) => y.bt_balance), unit: " now" },
  ]);
  renderRecords();

  // filters
  const fill = (sel, items, cur) => { if (sel.options.length <= 1) sel.insertAdjacentHTML("beforeend", items.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")); if (cur != null) sel.value = cur; };
  const hy = $("#h-year"), hyWas = hy.value;
  hy.length = 1;                                   // built again each time: a new year may have started
  fill(hy, S.meta.years.slice().reverse().map((y) => [y, y]), hyWas);
  fill($("#h-cat"), Object.keys(CAT()).map((k) => [k, label(k)]));
  fill($("#h-trip"), S.meta.trips.map((t) => ["trip:" + t, t]));
  const subSel = $("#h-sub");
  const cat = $("#h-cat").value;
  const subs = cat ? S.meta.subcategories[cat] || [] : [...new Set(Object.values(S.meta.subcategories).flat())].sort();
  subSel.innerHTML = `<option value="">all subcategories</option>` + subs.map((s) => `<option>${esc(s)}</option>`).join("");
  if (S.histSub) { subSel.value = S.histSub; S.histSub = null; }
  else if (S.histSubKeep) subSel.value = S.histSubKeep;
  ["#h-year", "#h-cat", "#h-sub", "#h-trip"].forEach((s) => ($(s).onchange = () => { S.histSubKeep = $("#h-sub").value; loadHistTable(); if (s === "#h-cat") renderHistory(); }));
  let t; $("#h-q").oninput = () => { clearTimeout(t); t = setTimeout(loadHistTable, 200); };
  loadHistTable();
}

// Year over year: spending so far in each year, day by day, one line per year (expenses, all categories).
// 2019 is left out: the sheets start in September.
async function renderHistYoY(days) {
  const today = todayISO(), thisY = +today.slice(0, 4);
  const byYear = {};
  days.forEach((d) => { const y = +d.date.slice(0, 4); (byYear[y] = byYear[y] || {})[d.date] = sum(Object.values(d.categories)); });
  const years = Object.keys(byYear).map(Number).filter((y) => y >= 2020).sort();
  const doy = (iso) => Math.round((new Date(iso + "T12:00") - new Date(iso.slice(0, 4) + "-01-01T12:00")) / 864e5);
  // running total by day of the year; past years run to Dec 31, this year to today
  const vals = years.map((y) => {
    const a = Array(366).fill(0);
    Object.entries(byYear[y]).forEach(([d, v]) => (a[Math.min(365, doy(d))] += v));
    const lastIdx = y === thisY ? doy(today) : doy(`${y}-12-31`);
    let run = 0;
    return a.map((v, i) => (i > lastIdx ? null : (run += v)));
  });
  const series = years.map((y, k) => {
    const isNow = y === thisY, isPrev = y === thisY - 1;
    return { label: String(y), values: vals[k], color: isNow ? theme.green : isPrev ? theme.gold : "#CFCDC6", width: isNow ? 2.5 : isPrev ? 2 : 1.25,
      endLabel: String(y), labelColor: isNow ? "#16161A" : "#8A8B90", dot: isNow ? 4 : 2.5 };
  });
  const labels = Array.from({ length: 366 }, (_, i) => { const d = new Date(2024, 0, 1 + i); return d.getDate() === 1 ? MON[d.getMonth()] : ""; });
  Charts.lines($("#c-h-yoy"), labels, series, { height: 280, xShowAll: true, right: 110, compactEnds: true, endFmt: fmt.k,
    tipTitle: (i) => { const d = new Date(2024, 0, 1 + i); return `By ${MON[d.getMonth()]} ${d.getDate()}`; } });
  const nowS = vals[years.indexOf(thisY)], prevS = vals[years.indexOf(thisY - 1)];
  const t = doy(today);
  if (nowS && prevS && prevS[t] != null) {
    const dlt = nowS[t] - prevS[t];
    $("#h-yoy-sub").innerHTML = `Spending so far in each year, day by day · by today: ${thisY} <b class="mono">${fmt.usd(nowS[t])}</b>, ${thisY - 1} <b class="mono">${fmt.usd(prevS[t])}</b> (<span class="${dlt > 0 ? "over" : "under"}">${dlt >= 0 ? "+" : ""}${fmt.usd(dlt)}</span>)`;
  }
}

// Each year, per month on average: expenses, change vs the year before, income, left over, invested, fund at year end.
function renderHistYears(h) {
  const rows = h.years.filter((y) => y.year >= 2019);
  const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
  let html = `<table class="grid"><thead><tr><th>Year</th><th class="num">Months</th><th class="num">Spent / mo</th><th class="num">Change</th>
    <th class="num">Income / mo</th><th class="num">Kept</th><th class="num">Invested</th><th class="num">Big Things at end</th></tr></thead><tbody>`;
  rows.slice().reverse().forEach((y) => {
    const i = rows.indexOf(y), p = rows[i - 1];
    const spm = y.expenses / Math.max(1, y.months), ipm = (y.income || 0) / Math.max(1, y.months);
    const ch = p ? pct(spm, p.expenses / Math.max(1, p.months)) : null;
    const kept = y.income ? Math.round(((y.income - y.expenses) / y.income) * 100) : null;
    html += `<tr${y.year === S.year ? ' style="font-weight:600"' : ""}><td class="mono">${y.year}</td><td class="num muted">${y.months}</td>
      <td class="num">${fmt.usd(spm)}</td><td class="num">${ch == null ? '<span class="muted">–</span>' : `<span class="${ch > 0 ? "over" : "under"}">${ch > 0 ? "+" : ""}${ch}%</span>`}</td>
      <td class="num">${fmt.usd(ipm)}</td><td class="num">${kept == null ? "–" : kept + "%"}</td><td class="num">${fmt.usd(y.invested || 0)}</td><td class="num">${fmt.usd(y.bt_balance)}</td></tr>`;
  });
  $("#h-years").innerHTML = html + "</tbody></table>";
}

// Records: superlatives over all time or one year.
async function renderRecords() {
  const yrs = S.meta.years.filter((y) => y >= 2019);
  const pick = S.supYear || "";
  $("#sup-pick").innerHTML = [["", "All time"], ...yrs.slice().reverse().map((y) => [String(y), String(y)])].map(([v, t]) => `<button class="${pick === v ? "on" : ""}" data-y="${v}">${t}</button>`).join("");
  $$("#sup-pick button").forEach((b) => (b.onclick = () => { S.supYear = b.dataset.y; renderRecords(); }));
  const d = await api.get("/api/superlatives" + (pick ? "?year=" + pick : ""));
  if (d.empty) { $("#sup").innerHTML = `<div class="empty">No expenses.</div>`; return; }
  const day = (iso) => { const x = new Date(iso + "T12:00"); return `${DOW[(x.getDay() + 6) % 7]} ${MON[x.getMonth()]} ${x.getDate()}${pick ? "" : ", " + x.getFullYear()}`; };
  const short = (iso) => { const x = new Date(iso + "T12:00"); return `${MON[x.getMonth()]} ${x.getDate()}${pick ? "" : " " + x.getFullYear()}`; };
  const mon = (m) => (m ? periodLabel(m.period) : "–");
  const tiles = [
    kpi("Most spent in a day", fmt.usd(d.top_day.total), `${day(d.top_day.date)} · ${d.top_day.n} entr${d.top_day.n === 1 ? "y" : "ies"}`),
    kpi("Most entries in a day", String(d.busy_day.n), `${day(d.busy_day.date)} · ${fmt.usd(d.busy_day.total)}`),
    kpi("Priciest week", fmt.usd(d.top_week.total), `week of ${short(d.top_week.start)}`),
    kpi("Longest stretch, no spending", `${d.no_spend.days} day${d.no_spend.days === 1 ? "" : "s"}`, d.no_spend.days ? `${short(d.no_spend.from)} – ${short(d.no_spend.to)}` : ""),
    kpi("Longest spending streak", `${d.spend_streak.days} days`, `${short(d.spend_streak.from)} – ${short(d.spend_streak.to)}`),
    kpi("Month with the most spent", d.month_hi ? fmt.usd(d.month_hi.total) : "–", `${mon(d.month_hi)}${d.month_hi ? ` · ${d.month_hi.n} entries` : ""}`),
    kpi("Month with the least spent", d.month_lo ? fmt.usd(d.month_lo.total) : "–", `${mon(d.month_lo)}${d.month_lo ? ` · ${d.month_lo.n} entries` : ""}`),
    kpi("Month with the most entries", d.month_many ? String(d.month_many.n) : "–", `${mon(d.month_many)}${d.month_many ? ` · ${fmt.usd(d.month_many.total)}` : ""}`),
    kpi("Month with the fewest entries", d.month_few ? String(d.month_few.n) : "–", `${mon(d.month_few)}${d.month_few ? ` · ${fmt.usd(d.month_few.total)}` : ""}`),
    kpi("Bought most often", d.favorite ? esc(d.favorite.name) : "–", d.favorite ? `${d.favorite.n} times · ${fmt.usd(d.favorite.total)}` : ""),
  ];
  const list = (rows) => `<table class="grid"><tbody>${rows.map((r) => `<tr><td class="mono muted">${r.date}</td><td>${esc(r.description)}</td><td>${catSwatch(r.category)} <span class="small">${esc(r.subcategory)}</span></td><td class="num">${fmt.usd2(r.amount)}</td></tr>`).join("")}</tbody></table>`;
  $("#sup-sub").textContent = `Expenses only (not income, investments or giving) · ${short(d.first)} – ${short(d.last)}: ${d.days_with_spend.toLocaleString()} of ${d.days.toLocaleString()} days had spending · months count once they are over`;
  $("#sup").innerHTML = `<div class="sup-grid">${tiles.join("")}</div>
    <div class="sup-lists"><div><h3>Top 5 single expenses <span style="font-weight:400;letter-spacing:0;text-transform:none">· rent left out</span></h3>${list(d.top5)}</div>
    <div><h3>Bottom 5 expenses <span style="font-weight:400;letter-spacing:0;text-transform:none">· over $0.01</span></h3>${list(d.bottom5)}</div></div>`;
}

async function loadHistTable() {
  const q = new URLSearchParams();
  if ($("#h-q").value) q.set("q", $("#h-q").value);
  if ($("#h-year").value) q.set("year", $("#h-year").value);
  if ($("#h-cat").value) q.set("category", $("#h-cat").value);
  if ($("#h-sub").value) q.set("subcategory", $("#h-sub").value);
  if ($("#h-trip").value) q.set("tag", $("#h-trip").value);
  const rows = await api.get("/api/transactions?" + q);
  const shown = rows.slice(0, 1500);
  $("#h-count").textContent = `${rows.length.toLocaleString()} entries · ${fmt.usd2(sum(rows.filter((r) => r.category !== "income").map((r) => r.amount)))} spent${rows.length > shown.length ? " · showing newest 1,500" : ""}`;
  const html = txTable(shown).replace(/<td class="mono muted edit" data-f="date">(\d\d-\d\d)<\/td>/g, "$&");
  $("#h-table").innerHTML = html;
  // show full dates in history
  $$("#h-table td[data-f=date]").forEach((td, i) => (td.textContent = shown[i].date));
  bindTxTable($("#h-table"), shown);
}

// ================================================================== TRIPS
async function renderTrips() {
  const trips = await api.get("/api/trips");
  const order = ["big", "living", "food", "beer", "misc", "car"];
  $("#lg-trips").innerHTML = order.map((k) => `<span><span class="swatch" style="background:${color(k)}"></span>${label(k)}</span>`).join("");
  const pick = (t) => { S.tripSel = t.name; renderTripDetail(t); };
  Charts.hbars($("#c-trips"), trips.map((t) => ({
    label: t.name, value: t.total, segments: order.filter((k) => t.categories[k]).map((k) => ({ value: t.categories[k], color: color(k) })), onClick: () => pick(t),
    tip: `<b>${esc(t.name)}</b>` + order.filter((k) => t.categories[k]).map((k) => `<div class="r"><span><span class="swatch" style="background:${color(k)}"></span> ${label(k)}</span><span>${fmt.usd2(t.categories[k])}</span></div>`).join("") + `<div class="r"><span>total</span><span>${fmt.usd2(t.total)}</span></div>`,
  })), { labelW: 162, rowH: 21, barH: 13 });
  const perDay = trips.slice().sort((a, b) => b.per_day - a.per_day);
  Charts.hbars($("#c-trips-day"), perDay.map((t) => ({ label: t.name, value: t.per_day, color: theme.green, onClick: () => pick(t),
    tip: `<b>${esc(t.name)}</b><div class="r"><span>per day</span><span>${fmt.usd2(t.per_day)}</span></div><div class="r"><span>days</span><span>${t.days} (${t.days_source})</span></div><div class="r"><span>total</span><span>${fmt.usd2(t.total)}</span></div>` })), { labelW: 162, rowH: 21, barH: 13 });

  let h = `<table class="grid"><thead><tr><th>Trip</th><th>Dates</th><th class="num">Total</th><th class="num">Days</th><th class="num">Per day</th><th class="num">Rows</th></tr></thead><tbody>`;
  trips.slice().reverse().forEach((t) => {
    h += `<tr data-n="${esc(t.name)}" style="cursor:pointer"><td><b>${esc(t.name)}</b></td><td class="mono muted">${t.first.slice(5)} → ${t.last.slice(5)}</td><td class="num">${fmt.usd2(t.total)}</td>
      <td class="num"><input class="field" data-days="${esc(t.name)}" value="${t.days}" style="width:54px;text-align:right" title="${t.days_source}"></td><td class="num">${fmt.usd(t.per_day)}</td><td class="num muted">${t.n}</td></tr>`;
  });
  $("#trips-table").innerHTML = h + "</tbody></table>";
  $$("#trips-table tr[data-n]").forEach((tr) => tr.addEventListener("click", (e) => { if (e.target.tagName !== "INPUT") pick(trips.find((t) => t.name === tr.dataset.n)); }));
  $$("#trips-table input[data-days]").forEach((inp) => inp.addEventListener("change", async () => {
    const td = { ...(S.meta.settings.trip_days || {}), [inp.dataset.days]: parseFloat(inp.value) || 1 };
    S.meta.settings = await api.send("PUT", "/api/settings", { trip_days: td });
    renderTrips();
  }));
  const sel = trips.find((t) => t.name === S.tripSel) || trips[trips.length - 1];
  if (sel) renderTripDetail(sel);
}

async function renderTripDetail(t) {
  $("#trip-detail-title").textContent = `${t.name} · ${fmt.usd2(t.total)}`;
  const rows = await api.get("/api/transactions?sort=date_asc&tag=" + encodeURIComponent("trip:" + t.name));
  const subs = Object.entries(t.subcategories).sort((a, b) => b[1] - a[1]);
  const box = $("#trip-detail");
  box.innerHTML = `<div class="chart" id="c-trip-subs"></div><div class="scroll" style="max-height:420px;margin-top:8px" id="trip-rows"></div>`;
  const subCat = {}; rows.forEach((r) => (subCat[r.subcategory] = r.category));
  Charts.hbars($("#c-trip-subs"), subs.map(([s, v]) => ({ label: s, value: v, color: color(subCat[s]) })), { labelW: 162, rowH: 19, barH: 11 });
  $("#trip-rows").innerHTML = txTable(rows);
  $$("#trip-rows td[data-f=date]").forEach((td, i) => (td.textContent = rows[i].date));
  bindTxTable($("#trip-rows"), rows);
}

// ================================================================== REVIEW
async function renderReview() {
  const rows = await api.get("/api/review");
  const f = S.reviewFilter || "all";
  const cats = [...new Set(rows.map((r) => r.category))];
  $("#review-filter").innerHTML = ["all", ...cats].map((k) => `<button class="${f === k ? "on" : ""}" data-k="${k}">${k === "all" ? "All" : label(k)}</button>`).join("");
  $$("#review-filter button").forEach((b) => (b.onclick = () => { S.reviewFilter = b.dataset.k; renderReview(); }));
  const shown = (f === "all" ? rows : rows.filter((r) => r.category === f)).slice(0, 400);
  $("#review-count").textContent = `${rows.length} item names · ${fmt.usd(sum(rows.map((r) => r.total)))} · ${sum(rows.map((r) => r.n))} rows`;
  let h = `<table class="grid"><thead><tr><th>Item</th><th class="num">Rows</th><th class="num">Total</th><th>Last seen</th><th>Category</th><th>Subcategory</th><th></th></tr></thead><tbody>`;
  shown.forEach((r, i) => {
    const catOpts = Object.keys(CAT()).map((k) => `<option value="${k}" ${k === r.category ? "selected" : ""}>${label(k)}</option>`).join("");
    const subOpts = (S.meta.subcategories[r.category] || []).map((s) => `<option ${s === r.subcategory ? "selected" : ""}>${esc(s)}</option>`).join("") + `<option value="__new">New…</option>`;
    h += `<tr data-i="${i}"><td>${esc(r.description)}</td><td class="num muted">${r.n}</td><td class="num">${fmt.usd2(r.total)}</td><td class="mono muted">${r.last}</td>
      <td><select class="field rv-cat">${catOpts}</select></td><td><select class="field rv-sub">${subOpts}</select></td><td><button class="btn ghost rv-save">Apply</button></td></tr>`;
  });
  $("#review-table").innerHTML = h + "</tbody></table>";
  $$("#review-table tr[data-i]").forEach((tr) => {
    const r = shown[+tr.dataset.i];
    const cs = tr.querySelector(".rv-cat"), ss = tr.querySelector(".rv-sub");
    cs.onchange = () => { ss.innerHTML = (S.meta.subcategories[cs.value] || []).map((s) => `<option>${esc(s)}</option>`).join("") + `<option value="__new">New…</option>`; };
    ss.onchange = () => { if (ss.value === "__new") { const v = prompt("New subcategory name:"); if (v) { ss.insertAdjacentHTML("afterbegin", `<option selected>${esc(v)}</option>`); S.meta.subcategories[cs.value].push(v); } } };
    tr.querySelector(".rv-save").onclick = async () => {
      const res = await api.send("POST", "/api/recategorize", { description: r.description, category: r.category, new_category: cs.value, new_subcategory: ss.value });
      toast(`${r.description}: ${res.updated} rows → ${label(cs.value)} / ${ss.value}`);
      tr.remove();
    };
  });
}

// ================================================================== SETTINGS
// Budget eras: one row per job x home. Monthly = take home x checks - house saving; weekly = (monthly - rent) x 12 / 52.
const ERA_COLS = [["start", "From", "date"], ["job", "Job", "text"], ["home", "Home", "text"], ["take_home", "Take home", "num"],
  ["checks", "Checks / mo", "num"], ["house_saving", "House saving", "num"], ["rent", "Rent", "num"]];
function eraMath(rows) {
  let prev = null;
  return rows.map((r) => {
    const th = r.take_home === "" || r.take_home == null ? null : +r.take_home;
    const monthly = th == null ? (prev ?? S.meta.settings.monthly_budget) : th * (+r.checks || 1) - (+r.house_saving || 0);
    prev = monthly;
    return { monthly, weekly: ((monthly - (+r.rent || 0)) * 12) / 52, inherited: th == null };
  });
}
function drawEras(rows) {
  rows.sort((a, b) => (a.start || "").localeCompare(b.start || ""));
  const math = eraMath(rows), nowStart = (rows.filter((r) => r.start <= todayISO()).pop() || {}).start;
  $("#s-eras").innerHTML = `<thead><tr>${ERA_COLS.map(([, t, k]) => `<th class="${k === "num" ? "num" : ""}">${t}</th>`).join("")}<th class="num">Monthly</th><th class="num">Weekly</th><th></th></tr></thead><tbody>` +
    rows.map((r, i) => `<tr data-i="${i}" class="${r.start === nowStart ? "now" : ""}">${ERA_COLS.map(([k, , t]) =>
      `<td class="${t === "num" ? "num" : ""}"><input data-k="${k}" type="${t === "date" ? "date" : t === "num" ? "number" : "text"}" step="0.01" value="${esc(r[k] ?? "")}"></td>`).join("")}
      <td class="num mono" title="${math[i].inherited ? "no take home: keeps the row before's budget" : ""}">${fmt.usd2(math[i].monthly)}${math[i].inherited ? "*" : ""}</td><td class="num mono">${fmt.usd2(math[i].weekly)}</td>
      <td><button class="rowbtn" type="button" data-del="${i}" title="Delete row">✕</button></td></tr>`).join("") + "</tbody>";
  $$("#s-eras input").forEach((inp) => inp.addEventListener("change", () => drawEras(readEras())));
  $$("#s-eras [data-del]").forEach((b) => (b.onclick = () => { const r = readEras(); r.splice(+b.dataset.del, 1); drawEras(r); }));
}
function readEras() {
  return $$("#s-eras tbody tr").map((tr) => Object.fromEntries(ERA_COLS.map(([k, , t]) => {
    const v = $(`input[data-k=${k}]`, tr).value.trim();
    return [k, t === "num" ? (v === "" ? null : +v) : v];
  })));
}
function openSettings() {
  const s = S.meta.settings;
  closeQuick();
  drawEras((s.budget_eras || []).map((e) => ({ ...e })));
  $("#s-weekstart").value = s.week_start;
  $("#s-focus").checked = S.view === "focus";
  $("#s-excl").innerHTML = EXP().map((k) => `<label style="display:inline-flex;grid-template-columns:none;gap:4px;margin:0 10px 0 0"><input type="checkbox" value="${k}" ${(s.weekly_excludes || []).includes(k) ? "checked" : ""}>${label(k)}</label>`).join("");
  $("#settings").classList.add("on");
  const now = $("#s-eras tr.now");
  if (now) $(".eras-wrap").scrollTop = now.offsetTop - $(".eras-wrap").clientHeight + 2 * now.offsetHeight;   // today's era in view
}
function closeSettings() { $("#settings").classList.remove("on"); }
async function saveSettings() {
  const eras = readEras().filter((r) => r.start);
  S.meta.settings = await api.send("PUT", "/api/settings", {
    budget_eras: eras, week_start: $("#s-weekstart").value,
    weekly_excludes: $$("#s-excl input:checked").map((i) => i.value),
  });
  S.meta.budgets = (await api.get("/api/meta")).budgets;
  closeSettings();
  if ($("#s-focus").checked !== (S.view === "focus")) toggleFocus(); else render();
}

boot();

// ================================================================== TO-DO
async function renderTodo() {
  const { todos } = await api.get("/api/todos");
  const open = todos.filter((t) => !t.done), done = todos.filter((t) => t.done);
  const day = (s) => { const d = new Date((s || "").replace(" ", "T")); return isNaN(d) ? "" : `${MON[d.getMonth()]} ${d.getDate()}`; };
  const item = (t) => `<li class="todo ${t.done ? "done" : ""}" data-id="${t.id}">
      <input type="checkbox" ${t.done ? "checked" : ""} title="${t.done ? "Mark not done" : "Mark done"}">
      <span class="t" contenteditable="true" spellcheck="true">${esc(t.text)}</span>
      <span class="when">${t.done ? "done " + day(t.done_at) : day(t.created_at)}</span>
      <button class="rowbtn" data-del title="Delete">✕</button></li>`;
  $("#todo-list").innerHTML =
    (open.length ? `<ul class="todos">${open.map(item).join("")}</ul>` : `<div class="empty">Nothing to do.</div>`) +
    (done.length ? `<div class="todo-head">Done · ${done.length}</div><ul class="todos">${done.map(item).join("")}</ul>` : "");
  $$("#todo-list li.todo").forEach((li) => {
    const id = li.dataset.id, t = $(".t", li), before = t.textContent;
    $("input", li).onchange = async (e) => { await api.send("PATCH", "/api/todos/" + id, { done: e.target.checked }); renderTodo(); };
    t.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); t.blur(); } if (e.key === "Escape") { t.textContent = before; t.blur(); } });
    t.addEventListener("blur", async () => {
      const v = t.textContent.trim();
      if (v === before.trim()) return;
      if (!v) { t.textContent = before; return; }
      await api.send("PATCH", "/api/todos/" + id, { text: v });
      renderTodo();
    });
    $("[data-del]", li).onclick = async () => {
      const r = await api.send("DELETE", "/api/todos/" + id);
      toast(`Deleted “${r.text}”`, () => api.send("POST", "/api/todos", { text: r.text, done: !!r.done, done_at: r.done_at }));
      renderTodo();
    };
  });
}
