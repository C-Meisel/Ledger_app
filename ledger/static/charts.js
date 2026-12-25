/* Small SVG chart kit, no dependencies.
   Rules (Doumont + dataviz spec): bars from zero, thin marks, 4px rounded data end,
   2px surface gaps, hairline recessive axes, dashed reference lines with name + number,
   direct value labels used sparingly, hover tooltip on every mark. */
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const SURFACE = "#FFFFFF";

  const fmt = {
    usd: (v) => (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 }),
    usd2: (v) => (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    k: (v) => Math.abs(v) >= 10000 ? "$" + (v / 1000).toFixed(0) + "K" : Math.abs(v) >= 1000 ? "$" + (v / 1000).toFixed(1).replace(/\.0$/, "") + "K" : "$" + Math.round(v),
  };

  function el(tag, attrs, parent) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs || {}) if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function text(parent, x, y, s, attrs) {
    const t = el("text", Object.assign({ x, y }, attrs || {}), parent);
    t.textContent = s;
    return t;
  }
  function svgFor(container, h) {
    container.innerHTML = "";
    const w = Math.max(container.clientWidth || 300, 200);
    const svg = el("svg", { viewBox: `0 0 ${w} ${h}`, width: w, height: h, role: "img" }, container);
    return { svg, w };
  }
  // bar with 4px rounded end, square at the baseline (horizontal: rounded right end)
  function hbarPath(x0, x1, y, h, r = 4) {
    if (x1 < x0) [x0, x1] = [x1, x0];
    const w = x1 - x0;
    r = Math.min(r, w, h / 2);
    return `M${x0},${y}H${x1 - r}Q${x1},${y} ${x1},${y + r}V${y + h - r}Q${x1},${y + h} ${x1 - r},${y + h}H${x0}Z`;
  }
  function vbarPath(x, y0, y1, w, r = 4, roundTop = true) {
    const top = Math.min(y0, y1), h = Math.abs(y1 - y0);
    if (!roundTop || h < 1) return `M${x},${top}h${w}v${h}h${-w}Z`;
    r = Math.min(r, h, w / 2);
    return `M${x},${top + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${top + h}Z`;
  }
  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }
  function ticks(max, n = 4) {
    const step = niceMax(max / n);
    const out = [];
    for (let v = 0; v <= max + 1e-9; v += step) out.push(v);
    return out;
  }

  // ---------------------------------------------------------------- tooltip
  const tip = () => document.getElementById("tip");
  function showTip(evt, html) {
    const t = tip();
    t.innerHTML = html;
    t.classList.add("on");
    const pad = 14, r = t.getBoundingClientRect();
    let x = evt.clientX + pad, y = evt.clientY + pad;
    if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - pad;
    t.style.left = x + "px";
    t.style.top = y + "px";
  }
  function hideTip() { tip().classList.remove("on"); }
  function hover(node, htmlFn) {
    node.addEventListener("mousemove", (e) => showTip(e, htmlFn()));
    node.addEventListener("mouseleave", hideTip);
  }
  const row = (k, v) => `<div class="r"><span>${k}</span><span>${v}</span></div>`;

  // ---------------------------------------------------------------- horizontal bars
  // items: [{label, value, color, ref, segments:[{value,color,label}], tip, onClick}]
  // Value labels sit inside the bar end (chosen 2026-12-21 over an x-axis), just outside short or
  // stacked bars, and never beside the reference tick, so a number always reads as its own bar's.
  const cssVar = (k) => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
  const TEXT = parseFloat(cssVar("--text")) || 1;
  // Theme colors for charts without categories: green = the main data, gold = what it is compared with,
  // purple = budget, pace and average lines, grey = background context.
  const theme = { green: cssVar("--bar"), gold: cssVar("--gold"), purple: cssVar("--purple") };
  const CHAR_W = 6.3 * TEXT; // SF Mono at 10.5px, times the page's text size
  function lum(hex) {
    const c = hex.replace("#", "").match(/../g).map((x) => { const v = parseInt(x, 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  // Text on a colored fill: ink or white, whichever reaches 4.5:1 (WCAG AA). On the few mid-tones where neither
  // does, pure black or white: the better of those two is always at least 4.58:1.
  function onColor(hex) {
    const L = lum(hex), white = 1.05 / (L + 0.05), ink = (L + 0.05) / (lum("#16161A") + 0.05), black = (L + 0.05) / 0.05;
    if (Math.max(ink, white) >= 4.5) return ink >= white ? "#16161A" : "#FFFFFF";
    return black >= white ? "#000000" : "#FFFFFF";
  }

  // o.scale: text size, 1 = as in the other charts (the caller sizes labelW, rowH and barH to match).
  function hbars(container, items, o = {}) {
    const k = o.scale || 1, rowH = o.rowH || 22, barH = Math.min(o.barH || 14, 24 * k), labelW = o.labelW || 96, valW = o.valW || 64 * k;
    const h = items.length * rowH + (o.refName ? 16 * k : 4);
    const { svg, w } = svgFor(container, h);
    svg.style.setProperty("--scale", k);
    const plotW = Math.max(40, w - labelW - valW);
    const max = o.max || niceMax(Math.max(1, ...items.map((d) => Math.max(d.value, d.ref || 0))));
    const xs = (v) => labelW + (Math.max(0, v) / max) * plotW;
    el("line", { x1: labelW, x2: labelW, y1: 0, y2: items.length * rowH, class: "axis", stroke: "#C9C7C0" }, svg);
    items.forEach((d, i) => {
      const y = i * rowH + (rowH - barH) / 2;
      const g = el("g", { class: "m" }, svg);
      text(g, labelW - 8, y + barH / 2 + 4 * k, d.label, { "text-anchor": "end", class: "lab" });
      if (d.segments) {
        let x0 = 0;
        d.segments.forEach((s, j) => {
          const a = xs(x0), b = xs(x0 + s.value) - (j < d.segments.length - 1 ? 2 : 0);
          if (b - a > 0.5) el("path", { d: hbarPath(a, b, y, barH, j === d.segments.length - 1 ? 4 : 0), fill: s.color, class: "mark" }, g);
          x0 += s.value;
        });
      } else if (d.value > 0) {
        el("path", { d: hbarPath(labelW, xs(d.value), y, barH), fill: d.color || "#16161A", class: "mark" }, g);
      }
      if (d.ref != null) {
        const xr = xs(d.ref);
        el("line", { x1: xr, x2: xr, y1: y - 3, y2: y + barH + 3, stroke: "#16161A", "stroke-width": 2 }, g);
      }
      const vs = (o.fmt || fmt.usd)(d.value), ty = y + barH / 2 + 3.5 * k;
      const tw = vs.length * CHAR_W * k, xe = xs(d.value);
      let xt = xe - 5; // right edge of the number
      if (d.ref != null) { const xr = xs(d.ref); if (xr < xt + 3 && xr > xt - tw - 3) xt = xr - 5; } // keep clear of the tick
      if (!d.segments && d.value > 0 && xt - labelW >= tw + 5) {
        text(g, xt, ty, vs, { class: "val", "text-anchor": "end", style: `fill:${onColor(d.color || "#16161A")};font-weight:600` });
      } else {
        // too short (or stacked): just past the bar end, hopping over the tick only if they would touch
        let vx = xe + 5;
        if (d.ref != null) { const xr = xs(d.ref); if (xr > vx - 4 && xr < vx + tw + 4) vx = xr + 6; }
        text(g, vx, ty, vs, { class: "val" });
      }
      const hit = el("rect", { x: 0, y: i * rowH, width: w, height: rowH, class: "hit" }, g);
      if (d.onClick) { hit.style.cursor = "pointer"; hit.addEventListener("click", d.onClick); }
      hover(hit, () => d.tip || `<b>${d.label}</b>${row("value", fmt.usd2(d.value))}${d.ref != null ? row(o.refName || "reference", fmt.usd2(d.ref)) : ""}`);
    });
    if (o.refName) {
      const y = items.length * rowH + 12 * k;
      el("line", { x1: labelW, x2: labelW, y1: y - 9 * k, y2: y + 1, stroke: "#16161A", "stroke-width": 2 }, svg);
      text(svg, labelW + 6, y, "= " + o.refName, { class: "ref" });
    }
  }

  // ---------------------------------------------------------------- vertical stacked columns
  // series: [{key,label,color,values:[]}] stacked bottom→top; o.ref = {value,label} or {values:[] per column, label}
  function columns(container, xLabels, series, o = {}) {
    const h = o.height || 220, top = 16, bottom = 22, left = 46, right = o.ref ? 70 : 8;
    const { svg, w } = svgFor(container, h);
    const n = xLabels.length, plotW = w - left - right, plotH = h - top - bottom;
    const totals = xLabels.map((_, i) => series.reduce((s, se) => s + Math.max(0, se.values[i] || 0), 0));
    const refAt = (i) => (o.ref ? (o.ref.values ? o.ref.values[i] : o.ref.value) : null);
    const refMax = o.ref ? Math.max(0, ...(o.ref.values || [o.ref.value]).filter((v) => v != null)) : 0;
    const max = niceMax(Math.max(1, ...totals, refMax));
    const ys = (v) => top + plotH - (v / max) * plotH;
    const band = plotW / n, bw = Math.min(24, band * 0.62);
    const gGrid = el("g", { class: "grid" }, svg);
    ticks(max).forEach((t) => {
      el("line", { x1: left, x2: left + plotW, y1: ys(t), y2: ys(t) }, gGrid);
      text(svg, left - 6, ys(t) + 3.5, fmt.k(t), { "text-anchor": "end" });
    });
    xLabels.forEach((lab, i) => {
      const x = left + band * i + (band - bw) / 2;
      const g = el("g", { class: "m" }, svg);
      let acc = 0;
      const live = series.filter((s) => (s.values[i] || 0) > 0);
      live.forEach((s, j) => {
        const v = s.values[i];
        const isTop = j === live.length - 1;
        const y0 = ys(acc), y1 = ys(acc + v) + (isTop ? 0 : 2);
        if (y0 - y1 > 0.3) el("path", { d: vbarPath(x, y0, y1, bw, 4, isTop), fill: s.color, class: "mark", opacity: o.dim && o.dim(i) ? 0.35 : 1 }, g);
        acc += v;
      });
      text(svg, x + bw / 2, h - 6, lab, { "text-anchor": "middle", "font-weight": o.highlight === i ? 700 : 400, fill: o.highlight === i ? "#16161A" : undefined });
      if (o.labelTotals && totals[i] > 0) text(svg, x + bw / 2, ys(totals[i]) - 4, fmt.k(totals[i]), { "text-anchor": "middle", class: "val" });
      const hit = el("rect", { x: left + band * i, y: top, width: band, height: plotH, class: "hit" }, g);
      if (o.onClick) { hit.style.cursor = "pointer"; hit.addEventListener("click", () => o.onClick(i)); }
      hover(hit, () => {
        const rows = series.filter((s) => s.values[i]).slice().reverse()
          .map((s) => `<div class="r"><span><span class="swatch" style="background:${s.color}"></span> ${s.label}</span><span>${fmt.usd(s.values[i])}</span></div>`).join("");
        return `<b>${o.tipTitle ? o.tipTitle(i) : lab}</b>${rows}${row("total", fmt.usd2(totals[i]))}${refAt(i) != null ? row(o.ref.label, fmt.usd(refAt(i))) : ""}`;
      });
    });
    el("line", { x1: left, x2: left + plotW, y1: ys(0), y2: ys(0), stroke: "#9C9A93" }, svg);
    if (o.ref) {
      // a step line: flat across each column's band, so a budget that changes mid-year shows where it changed
      let d = "";
      xLabels.forEach((_, i) => { const v = refAt(i); if (v == null) return; const x0 = left + band * i, y = ys(v); d += (d ? "L" : "M") + x0.toFixed(1) + "," + y.toFixed(1) + "H" + (x0 + band).toFixed(1); });
      if (d) el("path", { d, class: "refline" }, svg);
      const last = refAt(n - 1);
      if (last != null) {
        text(svg, left + plotW + 4, ys(last) - 2, o.ref.label, { class: "ref" });
        text(svg, left + plotW + 4, ys(last) + 10, fmt.usd(last), { class: "ref" });
      }
    }
  }

  // ---------------------------------------------------------------- signed columns (+ optional line)
  // For values that can go below zero (Big Things fund): bars from a zero line, positive in
  // o.pos, negative in o.neg; o.line = {label, values, color} drawn on the same scale.
  function signedColumns(container, xLabels, values, o = {}) {
    const h = o.height || 220, top = 14, bottom = 22, left = 52, right = o.line ? 92 : 10;
    const { svg, w } = svgFor(container, h);
    const n = xLabels.length, plotW = w - left - right, plotH = h - top - bottom;
    const all = values.filter((v) => v != null).concat(o.line ? o.line.values.filter((v) => v != null) : []);
    const hi = niceMax(Math.max(1, ...all)), lo = Math.min(0, ...all) < 0 ? -niceMax(-Math.min(0, ...all)) : 0;
    const ys = (v) => top + ((hi - v) / (hi - lo)) * plotH;
    const step = niceMax((hi - lo) / 5);
    const gGrid = el("g", { class: "grid" }, svg);
    for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) {
      el("line", { x1: left, x2: left + plotW, y1: ys(t), y2: ys(t) }, gGrid);
      text(svg, left - 6, ys(t) + 3.5, (t < 0 ? "−" : "") + fmt.k(Math.abs(t)), { "text-anchor": "end" });
    }
    const band = plotW / n, bw = Math.min(26, band * 0.62);
    const pos = o.pos || "#1B7F4B", neg = o.neg || "#B3261E";
    xLabels.forEach((lab, i) => {
      const v = values[i], x = left + band * i + (band - bw) / 2;
      const g = el("g", { class: "m" }, svg);
      if (v) {
        const y0 = ys(0), y1 = ys(v);
        el("rect", { x, y: Math.min(y0, y1), width: bw, height: Math.max(0.5, Math.abs(y1 - y0)), rx: 2, fill: v >= 0 ? pos : neg, class: "mark" }, g);
      }
      text(svg, x + bw / 2, h - 6, lab, { "text-anchor": "middle", "font-weight": o.highlight === i ? 700 : 400, fill: o.highlight === i ? "#16161A" : undefined });
      const hit = el("rect", { x: left + band * i, y: top, width: band, height: plotH, class: "hit" }, g);
      hover(hit, () => `<b>${o.tipTitle ? o.tipTitle(i) : lab}</b>${row(o.label || "value", v == null ? "–" : fmt.usd2(v))}${o.line && o.line.values[i] != null ? row(o.line.label, fmt.usd2(o.line.values[i])) : ""}${o.tipExtra ? o.tipExtra(i) : ""}`);
    });
    el("line", { x1: left, x2: left + plotW, y1: ys(0), y2: ys(0), stroke: "#9C9A93" }, svg);
    if (o.line) {
      const pts = o.line.values.map((v, i) => (v == null ? null : [left + band * i + band / 2, ys(v)]));
      const d = pts.reduce((acc, p, i) => (p ? acc + (acc && pts[i - 1] ? "L" : "M") + p[0].toFixed(1) + "," + p[1].toFixed(1) : acc), "");
      el("path", { d, fill: "none", stroke: o.line.color || "#16161A", "stroke-width": 2, "pointer-events": "none" }, svg);
      pts.forEach((p) => p && el("circle", { cx: p[0], cy: p[1], r: 2.5, fill: o.line.color || "#16161A", "pointer-events": "none" }, svg));
      const last = pts.filter(Boolean).pop();
      if (last) {
        text(svg, left + plotW + 14, last[1] - 2, o.line.label, { class: "ref" });
        text(svg, left + plotW + 14, last[1] + 10, fmt.usd(o.line.values.filter((v) => v != null).pop()), { class: "ref" });
      }
    }
  }

  // ---------------------------------------------------------------- lines
  // series: [{label,color,values:[] (null gaps), width, opacity, endLabel, dots}]
  function lines(container, xLabels, series, o = {}) {
    const h = o.height || 200, top = 12, bottom = 22, left = 46, right = o.right || 92;
    const { svg, w } = svgFor(container, h);
    const n = xLabels.length, plotW = w - left - right, plotH = h - top - bottom;
    const all = series.flatMap((s) => s.values.filter((v) => v != null));
    (o.refs || []).forEach((r) => all.push(...(r.values || [r.value])));
    const max = o.max || niceMax(Math.max(1, ...all));
    const xs = (i) => left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const ys = (v) => top + plotH - (v / max) * plotH;
    const gGrid = el("g", { class: "grid" }, svg);
    ticks(max).forEach((t) => {
      el("line", { x1: left, x2: left + plotW, y1: ys(t), y2: ys(t) }, gGrid);
      text(svg, left - 6, ys(t) + 3.5, fmt.k(t), { "text-anchor": "end" });
    });
    el("line", { x1: left, x2: left + plotW, y1: ys(0), y2: ys(0), stroke: "#9C9A93" }, svg);
    const every = o.xEvery || Math.ceil(n / 12);
    xLabels.forEach((lab, i) => { if (lab && (i % every === 0 || o.xShowAll)) text(svg, xs(i), h - 6, lab, { "text-anchor": "middle" }); });
    const refEnds = [];
    (o.refs || []).forEach((r) => {
      const vals = r.values || xLabels.map(() => r.value);
      el("path", { d: vals.map((v, i) => (i ? "L" : "M") + xs(i) + "," + ys(v)).join(""), class: "refline" }, svg);
      const lv = vals[vals.length - 1];
      refEnds.push({ x: xs(n - 1) + 6, y: ys(lv), label: r.label, v: lv });
    });
    const ends = [];
    series.forEach((s) => {
      let d = "", pen = false;
      s.values.forEach((v, i) => {
        if (v == null) { pen = false; return; }
        d += (pen ? "L" : "M") + xs(i).toFixed(1) + "," + ys(v).toFixed(1);
        pen = true;
      });
      el("path", { d, fill: "none", stroke: s.color, "stroke-width": s.width || 2, "stroke-linejoin": "round", "stroke-linecap": "round", opacity: s.opacity || 1 }, svg);
      if (s.area) {
        const idx = s.values.map((v, i) => (v == null ? null : i)).filter((i) => i != null);
        if (idx.length) el("path", { d: d + `L${xs(idx[idx.length - 1])},${ys(0)}L${xs(idx[0])},${ys(0)}Z`, fill: s.color, opacity: 0.1 }, svg);
      }
      let last = -1;
      s.values.forEach((v, i) => { if (v != null) last = i; });
      if (last >= 0 && s.endLabel !== false) {
        el("circle", { cx: xs(last), cy: ys(s.values[last]), r: s.dot || 4, fill: s.color, stroke: SURFACE, "stroke-width": 2 }, svg);
        if (s.endLabel) ends.push({ s, x: xs(last) + 8, y: ys(s.values[last]), v: s.values[last] });
      }
    });
    // end labels: two lines each (name, value), nudged apart so neighbouring lines don't overprint
    const gap = o.compactEnds ? 12 : 24;
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < gap) ends[i].y = ends[i - 1].y + gap;
    // reference names give way to a line's label at the same spot
    refEnds.forEach((r) => {
      const hit = ends.find((e) => Math.abs(e.x - r.x) < 70 && Math.abs(e.y - r.y) < gap);
      if (hit) r.y = r.y <= hit.y ? hit.y - gap : hit.y + gap;
      text(svg, r.x, r.y - 2, r.label, { class: "ref" });
      text(svg, r.x, r.y + 10, fmt.usd(r.v), { class: "ref" });
    });
    ends.forEach((e) => {
      if (o.compactEnds) {
        text(svg, e.x, e.y + 4, `${e.s.endLabel} ${(o.endFmt || fmt.usd)(e.v)}`, { class: "val", style: e.s.labelColor ? `fill:${e.s.labelColor}` : null });
      } else {
        text(svg, e.x, e.y - 2, e.s.endLabel, { class: "lab", "font-size": 11 });
        text(svg, e.x, e.y + 10, (o.endFmt || fmt.usd)(e.v), { class: "val" });
      }
    });
    // crosshair
    const cross = el("line", { y1: top, y2: top + plotH, stroke: "#16161A", "stroke-width": 1, opacity: 0 }, svg);
    const hit = el("rect", { x: left, y: top, width: plotW, height: plotH, class: "hit" }, svg);
    hit.addEventListener("mousemove", (e) => {
      const r = svg.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * w;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - left) / plotW) * (n - 1))));
      cross.setAttribute("x1", xs(i)); cross.setAttribute("x2", xs(i)); cross.setAttribute("opacity", 0.25);
      const rows = series.filter((s) => s.values[i] != null && s.tip !== false)
        .map((s) => `<div class="r"><span><span class="swatch" style="background:${s.color}"></span> ${s.label}</span><span>${fmt.usd(s.values[i])}</span></div>`).join("");
      const refs = (o.refs || []).map((rf) => row(rf.label, fmt.usd((rf.values || [])[i] ?? rf.value))).join("");
      showTip(e, `<b>${o.tipTitle ? o.tipTitle(i) : xLabels[i]}</b>${rows}${refs}`);
    });
    hit.addEventListener("mouseleave", () => { cross.setAttribute("opacity", 0); hideTip(); });
  }

  // ---------------------------------------------------------------- heat table
  // rows: [{label,color,values:[]}], each row shaded within itself (single hue light→dark)
  function heat(container, colLabels, rows, o = {}) {
    const mix = (hex, t) => {
      const c = parseInt(hex.slice(1), 16), r = c >> 16, g = (c >> 8) & 255, b = c & 255;
      const m = (a) => Math.round(255 + (a - 255) * t);
      return "#" + [r, g, b].map((a) => m(a).toString(16).padStart(2, "0")).join("");
    };
    let h = `<table class="grid heat"><thead><tr><th></th>${colLabels.map((c, i) => `<th class="num" ${o.highlight === i ? 'style="color:#16161A"' : ""}>${c}</th>`).join("")}<th class="num">Total</th></tr></thead><tbody>`;
    const colTotals = colLabels.map(() => 0);
    rows.forEach((r) => {
      const max = Math.max(1, ...r.values);
      h += `<tr><td><span class="cat"><span class="swatch" style="background:${r.color}"></span>${r.label}</span></td>`;
      r.values.forEach((v, i) => {
        colTotals[i] += v || 0;
        const t = v > 0 ? 0.12 + 0.78 * (v / max) : 0;
        const bg = v > 0 ? mix(r.color, t) : "#ffffff";
        h += `<td class="cell" style="background:${bg};color:${onColor(bg)}" title="${r.label} · ${colLabels[i]}: ${fmt.usd2(v || 0)}">${v > 0 ? Math.round(v).toLocaleString() : "·"}</td>`;
      });
      h += `<td class="total">${Math.round(r.values.reduce((a, b) => a + (b || 0), 0)).toLocaleString()}</td></tr>`;
    });
    if (o.totalRow !== false) {
      h += `<tr class="sum"><td>${o.totalLabel || "Expenses"}</td>${colTotals.map((v) => `<td class="total">${v ? Math.round(v).toLocaleString() : "·"}</td>`).join("")}<td class="total">${Math.round(colTotals.reduce((a, b) => a + b, 0)).toLocaleString()}</td></tr>`;
    }
    container.innerHTML = h + "</tbody></table>";
  }

  // ---------------------------------------------------------------- small multiples of lines
  function smallLines(container, xLabels, panels, o = {}) {
    container.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.style.display = "grid";
    wrap.style.gridTemplateColumns = "repeat(auto-fill, minmax(190px, 1fr))";
    wrap.style.gap = "6px 14px";
    container.appendChild(wrap);
    panels.forEach((p) => {
      const cell = document.createElement("div");
      cell.innerHTML = `<div class="split" style="font-size:calc(12px * var(--text))"><span class="cat"><span class="swatch" style="background:${p.color}"></span>${p.label}</span><span class="mono small">${fmt.usd(p.values[p.values.length - 1] || 0)}${p.unit ?? "/mo"}</span></div>`;
      const c = document.createElement("div");
      c.className = "chart";
      cell.appendChild(c);
      wrap.appendChild(cell);
      lines(c, xLabels.map((x) => "’" + String(x).slice(2)), [{ label: p.label, color: p.color, values: p.values, area: true }], { height: 104, right: 10, xShowAll: true });
    });
  }

  // ---------------------------------------------------------------- one bar per day (Year tab)
  // days: [{date, value (null = before the records start), tip}], Jan 1 onward; o.slots = days in that year.
  // The axes are fixed (2026-12-22): Jan-Dec across, $0 to o.max up, the same for every year so years compare.
  // Only if some day is over o.max does the axis break, with an "off scale" strip above and the value printed.
  function daily(container, days, o = {}) {
    const h = o.height || 270, left = 60, right = 92, bottom = 24;
    const over = days.some((d) => d.value > (o.max || 600));
    const strip = 30, top = over ? 44 : 14;      // off-scale stubs end at `strip`, the scale starts at `top`
    const { svg, w } = svgFor(container, h);
    const n = days.length, plotW = w - left - right, y0 = h - bottom;
    if (!n) return;
    const max = o.max || 600, step = o.step || max / 3, win = o.avg || 30, slots = o.slots || 366;
    const ys = (v) => y0 - (v / max) * (y0 - top);
    const band = plotW / slots, bw = Math.max(1, band - (band > 3 ? 1 : 0));
    const xAt = (i) => left + band * i;
    const gGrid = el("g", { class: "grid" }, svg);
    for (let t = 0; t <= max + 1e-9; t += step) {
      if (t) el("line", { x1: left, x2: left + plotW, y1: ys(t), y2: ys(t) }, gGrid);
      text(svg, left - 7, ys(t) + 3.5, fmt.usd(t), { "text-anchor": "end" });
    }
    // bars, and the off-scale days
    const row = [-1e9, -1e9];                    // right edge of the last label in each of two label rows
    days.forEach((d, i) => {
      const v = d.value || 0;
      if (v <= 0) return;
      const yt = ys(Math.min(v, max));
      el("rect", { x: xAt(i), y: yt, width: bw, height: Math.max(0.5, y0 - yt), fill: theme.green, class: "mark" }, svg);
      if (v <= max) return;
      el("rect", { x: xAt(i), y: strip, width: bw, height: top - strip - 5, fill: theme.green }, svg);
      const s = fmt.usd(v), half = (s.length * CHAR_W) / 2 + 3, cx = xAt(i) + bw / 2;
      const r = cx - half >= row[0] ? 0 : cx - half >= row[1] ? 1 : 0;
      const x = Math.max(cx, row[r] + half);     // both rows taken: nudge right
      text(svg, x, r ? 12 : 25, s, { class: "val", "text-anchor": "middle" });
      row[r] = x + half;
    });
    // axes: the vertical one is broken between the scale and the off-scale strip
    const ax = { stroke: "#9C9A93", "stroke-width": 1 };
    el("line", { x1: left, x2: left, y1: y0, y2: top, ...ax }, svg);
    if (over) {
      el("line", { x1: left, x2: left, y1: top - 5, y2: strip, ...ax }, svg);
      [top, top - 5].forEach((y) => el("line", { x1: left - 4, x2: left + 4, y1: y + 2, y2: y - 2, ...ax }, svg));
      text(svg, left - 7, strip + 3, "off scale", { "text-anchor": "end" });
    }
    el("line", { x1: left, x2: left + plotW, y1: y0, y2: y0, ...ax }, svg);
    const year = +days[0].date.slice(0, 4);
    let x = 0;
    for (let m = 0; m < 12; m++) {               // ticks between months, names centred under their month
      const len = new Date(year, m + 1, 0).getDate();
      el("line", { x1: xAt(x), x2: xAt(x), y1: y0, y2: y0 + 5, ...ax }, svg);
      text(svg, xAt(x + len / 2), h - 7, o.monthNames[m], { "text-anchor": "middle" });
      x += len;
    }
    el("line", { x1: xAt(x), x2: xAt(x), y1: y0, y2: y0 + 5, ...ax }, svg);
    // trailing average, from a week after the records start
    const first = Math.max(0, days.findIndex((d) => d.value != null));
    const avg = days.map((_, i) => {
      if (i < first + 6) return null;
      const part = days.slice(Math.max(first, i - win + 1), i + 1);
      return part.reduce((t, d) => t + (d.value || 0), 0) / part.length;
    });
    const pts = avg.map((v, i) => (v == null ? null : `${(xAt(i) + bw / 2).toFixed(1)},${ys(Math.min(v, max)).toFixed(1)}`)).filter(Boolean);
    if (pts.length) {
      el("path", { d: "M" + pts.join("L"), fill: "none", stroke: theme.purple, "stroke-width": 2, "stroke-linejoin": "round" }, svg);
      const v = avg[n - 1], y = Math.min(ys(Math.min(v, max)), y0 - 12);
      text(svg, xAt(n) + 8, y - 2, `${win}-day avg`, { class: "lab", "font-size": 11 });
      text(svg, xAt(n) + 8, y + 10, fmt.usd(v) + "/day", { class: "val" });
    }
    const cross = el("line", { y1: top, y2: y0, stroke: "#16161A", "stroke-width": 1, opacity: 0, "pointer-events": "none" }, svg);
    const hit = el("rect", { x: left, y: 0, width: plotW, height: y0, class: "hit" }, svg);
    const at = (e) => { const r = svg.getBoundingClientRect(); return days[Math.floor((((e.clientX - r.left) / r.width) * w - left) / band)]; };
    hit.addEventListener("mousemove", (e) => {
      const d = at(e);
      if (!d) { cross.setAttribute("opacity", 0); hideTip(); return; }
      const cx = xAt(days.indexOf(d)) + bw / 2;
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("opacity", 0.25);
      showTip(e, d.tip);
    });
    hit.addEventListener("mouseleave", () => { cross.setAttribute("opacity", 0); hideTip(); });
    if (o.onClick) { hit.style.cursor = "pointer"; hit.addEventListener("click", (e) => { const d = at(e); if (d) o.onClick(d); }); }
  }

  // ---------------------------------------------------------------- ring: parts of one total
  // parts: [{label, value, color, tip, onClick}], drawn clockwise in the order given (largest first). The
  // first is centred on 3 o'clock, so the small slices fan out on the left, where their labels have room.
  // Outside each slice: name + percent. Inside, only where the text fits: the dollars. Middle: o.total + o.caption.
  // o.scale: text size, 1 = as in the other charts.
  function ring(container, parts, o = {}) {
    const h = o.height || 250, { svg, w } = svgFor(container, h), k = o.scale || 1;
    svg.style.setProperty("--scale", k);
    parts = parts.filter((p) => p.value > 0);
    const cx = w / 2, cy = h / 2, side = 80 * k;                        // side = room for the labels
    if (!parts.length) { text(svg, cx, cy, "No spending yet", { "text-anchor": "middle" }); return; }
    const R = Math.max(48, Math.min(h / 2 - 20 * k, w / 2 - side)), r = R * 0.44, mid = (R + r) / 2;
    const all = parts.reduce((t, p) => t + p.value, 0), TAU = Math.PI * 2;
    // whole percents that add up to 100 (largest remainders get the leftover points)
    const raw = parts.map((p) => (p.value / all) * 100), pct = raw.map(Math.floor);
    raw.map((v, i) => [v - pct[i], i]).sort((a, b) => b[0] - a[0]).slice(0, 100 - pct.reduce((a, b) => a + b, 0)).forEach(([, i]) => pct[i]++);
    const at = (a, rad) => [cx + Math.sin(a) * rad, cy - Math.cos(a) * rad];
    const labels = [];
    let a0 = Math.PI / 2 - (parts[0].value / all) * Math.PI;
    parts.forEach((p, i) => {
      const a1 = a0 + (p.value / all) * TAU, am = (a0 + a1) / 2, big = a1 - a0 > Math.PI ? 1 : 0;
      const g = el("g", { class: "m" }, svg), P = (a, rad) => at(a, rad).map((v) => v.toFixed(2)).join(",");
      const d = parts.length === 1
        ? `M${P(0, R)}A${R},${R} 0 1 1 ${P(Math.PI, R)}A${R},${R} 0 1 1 ${P(0, R)}ZM${P(0, r)}A${r},${r} 0 1 0 ${P(Math.PI, r)}A${r},${r} 0 1 0 ${P(0, r)}Z`
        : `M${P(a0, R)}A${R},${R} 0 ${big} 1 ${P(a1, R)}L${P(a1, r)}A${r},${r} 0 ${big} 0 ${P(a0, r)}Z`;
      const s = el("path", { d, fill: p.color, class: "mark", stroke: SURFACE, "stroke-width": 2, "stroke-linejoin": "round" }, g);
      // dollars inside, if all four corners of the text stay within the slice
      // (looked for from the slice's middle outward: a wide amount may only fit nearer the top or bottom)
      const money = fmt.usd(p.value), hw = (money.length * CHAR_W * k) / 2 + 2, hh = 6 * k;
      const fits = (a) => { const [tx, ty] = at(a, mid); return [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]].every(([dx, dy]) => {
        const x = tx + dx - cx, y = ty + dy - cy, rad = Math.hypot(x, y), off = Math.atan2(x, -y) - am;
        return rad < R - 4 && rad > r + 3 && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < (a1 - a0) / 2;
      }); };
      let spot = null;
      for (let n = 0; n <= 40 && spot == null; n++) for (const a of [am + (n / 80) * (a1 - a0), am - (n / 80) * (a1 - a0)]) if (spot == null && fits(a)) spot = a;
      const [tx, ty] = spot == null ? [0, 0] : at(spot, mid);
      if (spot != null) text(g, tx, ty + 3.7 * k, money, { class: "val", "text-anchor": "middle", "pointer-events": "none", style: `fill:${onColor(p.color)};font-weight:600` });
      hover(s, () => p.tip || `<b>${p.label}</b>${row("spent", fmt.usd2(p.value))}`);
      if (p.onClick) { s.style.cursor = "pointer"; s.addEventListener("click", p.onClick); }
      const [ex, ey] = at(am, R + 9);
      labels.push({ p, pct: pct[i] === 0 ? "<1%" : pct[i] + "%", right: Math.sin(am) >= 0, x: ex, y: ey, y0: ey, edge: at(am, R + 2) });
      a0 = a1;
    });
    // two-line labels, pushed apart where slices are thin; a hairline ties a moved label to its slice
    const gap = 27 * k, lo = 13 * k, hi = h - 14 * k;
    [true, false].forEach((right) => {
      const L = labels.filter((l) => l.right === right).sort((a, b) => a.y - b.y);
      L.forEach((l, i) => { l.y = Math.max(l.y, i ? L[i - 1].y + gap : lo); });
      for (let i = L.length - 1; i >= 0; i--) L[i].y = Math.min(L[i].y, i === L.length - 1 ? hi : L[i + 1].y - gap);
      L.forEach((l) => {
        // keep clear of the ring at the label's final height
        const dy = Math.max(0, Math.abs(l.y - cy) - 11 * k), clear = dy < R + 6 ? Math.sqrt((R + 6) ** 2 - dy * dy) : 0;
        const x = right ? Math.max(l.x, cx + clear) : Math.min(l.x, cx - clear), anchor = right ? "start" : "end";
        if (Math.abs(l.y - l.y0) > 7) el("path", { d: `M${l.edge}L${x + (right ? -3 : 3)},${l.y}`, fill: "none", stroke: "#B9B7B0", "stroke-width": 1 }, svg);
        text(svg, x, l.y - 2 * k, l.p.label, { class: "lab", "text-anchor": anchor });
        text(svg, x, l.y + 11 * k, l.pct, { class: "val", "text-anchor": anchor });
      });
    });
    text(svg, cx, cy + 2 * k, fmt.usd(o.total ?? all), { "text-anchor": "middle", class: "val ring-total" });
    if (o.caption) text(svg, cx, cy + 15 * k, o.caption, { "text-anchor": "middle" });
  }

  window.Charts = { ring, hbars, columns, signedColumns, lines, heat, smallLines, daily, theme, fmt, showTip, hideTip };
})();
