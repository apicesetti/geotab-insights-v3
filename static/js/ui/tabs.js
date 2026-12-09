// Pestañas de análisis: Resumen, Combustible y ralentí, Seguridad,
// Conductores, Recorridos + modales de detalle.
//
// Criterios de UX que siguen todas las pantallas:
// - Cada indicador muestra valor + variación (flecha, número y palabra) y,
//   cuando hace falta, una frase que dice qué significa.
// - La explicación de cómo se calcula algo va en el ícono "?" (Hint), no en
//   párrafos debajo de cada título.
// - Un solo eje Y por gráfico. Cuando hay que comparar magnitudes distintas
//   (eventos vs km) se indexan a 100.
// - Todo lo que es una fila (vehículo, conductor) se puede abrir con un click.
(function (GI) {
  "use strict";
  // Leaflet propio (MyGeotab carga otro Leaflet en la misma página y puede pisar window.L)
  const L = GI.L || window.L;
  const React = GI.React, ReactDOM = GI.ReactDOM;
  const { useState, useMemo, useEffect } = React;
  const html = GI.html;
  const { Kpi, Delta, Panel, Info, DataTable, ChartView, Segmented, Modal } = GI;
  const fmtDay = dk => GI.parseDayKey(dk).toLocaleDateString("es-AR");
  const n0 = v => GI.fmtNum(v, 0), n1 = v => GI.fmtNum(v, 1), n2 = v => GI.fmtNum(v, 2);
  const GRAN_WORD = { day: "día", week: "semana", month: "mes" };
  const GRAN_PLURAL = { day: "días", week: "semanas", month: "meses" };
  const VS = "vs 1.ª mitad";
  // Un período incompleto (ej. una semana con solo el sábado y el domingo del
  // período) se dibuja igual, pero con el punto hueco y la línea punteada, y
  // el tooltip avisa cuántos días tiene: su valor es menos confiable.
  const rateOf = (s, v) => v;
  function partialStyle(series, color) {
    const p = series.map(s => !!s.partial);
    return {
      pointBackgroundColor: p.map(x => (x ? "#ffffff" : color)), pointBorderColor: color, pointRadius: p.map(x => (x ? 4 : 3)),
      segment: { borderDash: ctx => (p[ctx.p0DataIndex] || p[ctx.p1DataIndex] ? [5, 4] : undefined) },
    };
  }
  const partialTip = series => ({ afterLabel: c => { const s = series[c.dataIndex]; return s && s.partial ? "Período incompleto: " + (s.days || 0) + " de " + (s.expectedDays || "?") + " días" : ""; } });

  // Comparación 1.ª vs 2.ª mitad del período, solo con buckets completos.
  // num/den: funciones sobre un bucket; el resultado es Σnum/Σden de cada mitad.
  function halves(view, num, den) {
    const full = view.series.filter(s => !s.partial && s.km > 0);
    if (full.length < 2) return { a: null, b: null, ch: null };
    const h = Math.floor(full.length / 2);
    const A = full.slice(0, h), B = full.slice(h);
    const ratio = arr => {
      const d = den ? GI.sum(arr, den) : arr.length;
      return d ? GI.sum(arr, num) / d : null;
    };
    const a = ratio(A), b = ratio(B);
    return { a, b, ch: GI.pctChange(a, b) };
  }
  const H = {
    km: v => halves(v, s => s.km),
    risk: v => halves(v, s => s.weighted * 100, s => s.km),
    idlePct: v => halves(v, s => s.idleH * 100, s => s.idleH + s.drivingH),
    l100: v => halves(v, s => (s.l100 != null ? s.l100 : 0), s => (s.l100 != null ? 1 : 0)),
  };

  function changeWords(ch, goodWhenDown) {
    if (ch == null) return null;
    if (Math.abs(ch) < 3) return { tone: "flat", word: "se mantuvo" };
    const down = ch < 0;
    return { tone: (goodWhenDown ? down : !down) ? "good" : "bad", word: (down ? "bajó " : "subió ") + GI.fmtNum(Math.abs(ch), 0) + "%" };
  }

  function Verdict({ tone, tag, children }) {
    return html`<div className=${"verdict-line " + (tone || "")}><span className="vtag">${tag}</span><span>${children}</span></div>`;
  }

  // ======================= RESUMEN =======================
  const METRICS = {
    risk: { label: "Índice de riesgo", unit: "pts/100 km", color: "#0078d3", dec: 2 },
    idlePct: { label: "Ralentí", unit: "% del tiempo en marcha", color: "#0078d3", dec: 1 },
    l100: { label: "Consumo", unit: "L/100 km", color: "#0078d3", dec: 1 },
    km: { label: "Kilómetros", unit: "km", color: "#0078d3", dec: 0 },
  };

  function TrendChart({ view, metric, height }) {
    const m = METRICS[metric];
    const bar = metric === "km";
    return html`<${ChartView} height=${height || 300} config=${{
      type: bar ? "bar" : "line",
      data: {
        labels: view.series.map(s => s.label),
        datasets: [{ label: m.label + " (" + m.unit + ")", data: view.series.map(s => s[metric] == null ? null : bar ? GI.round(s[metric], m.dec) : rateOf(s, GI.round(s[metric], m.dec))),
          borderColor: m.color, backgroundColor: bar ? view.series.map(s => (s.partial ? m.color + "80" : m.color)) : m.color + "1f", fill: !bar, tension: 0.3, spanGaps: true,
          ...(bar ? {} : partialStyle(view.series, m.color)) }],
      },
      options: {
        plugins: { legend: { display: false }, tooltip: { callbacks: partialTip(view.series) }, milestones: { items: GI.milestoneMarks(view.milestones, view.series, view.gran) } },
        scales: { y: { beginAtZero: true, title: { display: true, text: m.unit } } },
      },
    }} />`;
  }

  function Findings({ items, onGo }) {
    if (!items.length) return html`<div className="empty">Nada fuera de lo esperado en este período.</div>`;
    const order = { oportunidad: 0, logro: 1, dato: 2 };
    const icon = { oportunidad: "!", logro: "✓", dato: "i" };
    const linkText = { combustible: "Ver vehículos", ralenti: "Ver vehículos", seguridad: "Ver eventos", conductores: "Ver conductores", tendencia: null, datos: null };
    return html`<div className="findings">${[...items].sort((a, b) => order[a.type] - order[b.type]).map((f, i) => html`
      <div key=${i} className=${"finding " + f.type}>
        <span className="ficon" aria-hidden="true">${icon[f.type]}</span>
        <div className="finding-title">${f.title}</div>
        <div className="finding-text">${f.text}</div>
        ${f.target && linkText[f.area] ? html`<button className="btn link" onClick=${() => onGo(f.target.tab)}>${linkText[f.area]}</button>` : null}
      </div>`)}</div>`;
  }

  // ---------- ¿Por qué cambió el riesgo? ----------
  function signed(v, dec) { return (v > 0 ? "+" : v < 0 ? "−" : "") + GI.fmtNum(Math.abs(v), dec == null ? 2 : dec); }

  function ContribCell({ v, max }) {
    const w = max > 0 ? Math.min(100, (Math.abs(v) / max) * 100) : 0;
    return html`<span className="contrib"><span className="contrib-bar"><span className=${"contrib-fill " + (v > 0 ? "bad" : "good")} style=${{ width: w + "%" }}></span></span>
      <span className=${"contrib-v " + (v > 0 ? "bad" : v < 0 ? "good" : "")}>${signed(v)}</span></span>`;
  }

  function WhyTable({ title, rows, kind, up, L, onPick, hint }) {
    L = L || ["1.ª", "2.ª"];
    const top = rows.filter(r => Math.abs(r.contrib) >= 0.005).slice(0, 8);
    const max = Math.max(0, ...top.map(r => Math.abs(r.contrib)));
    const evCols = kind === "cat" || kind === "rule";
    const cols = [{ key: "name", label: kind === "cat" ? "Categoría" : kind === "rule" ? "Regla" : kind === "drv" ? "Conductor" : "Vehículo",
      fmt: r => kind === "cat" || kind === "rule" ? html`<span className="dot" style=${{ background: GI.catColor(kind === "rule" ? r.cat : r.key) }}></span>${r.name}${kind === "rule" && r.n[0] === 0 && r.n[1] >= 3 ? html` <span className="tag-warn">sin eventos antes</span>` : ""}` : r.name }];
    if (evCols) cols.push(
      { key: "n0", label: "Eventos " + L[0].toLowerCase(), align: "num", value: r => r.n[0], fmt: r => n0(r.n[0]) },
      { key: "n1", label: "Eventos " + L[1].toLowerCase(), align: "num", value: r => r.n[1], fmt: r => n0(r.n[1]) });
    else cols.push(
      { key: "km", label: "Km " + L[0].toLowerCase() + " → " + L[1].toLowerCase(), align: "num", value: r => r.km[1], fmt: r => html`${n0(r.km[0])} → ${n0(r.km[1])}` },
      { key: "ev", label: "Infracciones", align: "num", value: r => r.n[1], fmt: r => html`${n0(r.n[0])} → ${n0(r.n[1])}` },
      { key: "rate", label: "Riesgo propio", align: "num", value: r => r.rate[1], title: "pts/100 km de ese " + (kind === "drv" ? "conductor" : "vehículo") + " en cada parte",
        fmt: r => html`${r.rate[0] == null ? "–" : n2(r.rate[0])} → ${r.rate[1] == null ? "–" : n2(r.rate[1])}` });
    cols.push({ key: "contrib", label: "Aporte al cambio", align: "num", value: r => r.contrib, title: "Cuántos pts/100 km del cambio total explica. Rojo empuja hacia arriba, verde hacia abajo.",
      fmt: r => html`<${ContribCell} v=${r.contrib} max=${max} />` });
    return html`<div className="why-block"><h3>${title}</h3>${hint ? html`<p className="muted small" style=${{ margin: "0 0 6px" }}>${hint}</p>` : null}<${DataTable} rows=${top} rowKey=${r => r.key} defaultSort=${{ key: "contrib", dir: up ? "desc" : "asc" }} columns=${cols} onRowClick=${onPick || undefined}
      empty="Sin cambios relevantes." /></div>`;
  }

  function RiskWhy({ view, onClose, onDriver }) {
    // Hitos dentro del período: por defecto se compara antes/después del último.
    const first = view.model.dayKeys[0], last = view.model.dayKeys[view.model.dayKeys.length - 1];
    const ms = (view.milestones || []).filter(m => m.date > first && m.date <= last).sort((x, y) => (x.date < y.date ? 1 : -1));
    const [cmp, setCmp] = useState(ms.length ? "m:" + ms[0].id : "half");
    const mSel = cmp.startsWith("m:") ? ms.find(m => "m:" + m.id === cmp) : null;
    const rc = useMemo(() => GI.riskChange(view.model, view.ids, view.gran, view.driverOk, mSel ? { date: mSel.date, title: mSel.title } : null), [view, cmp]);
    const picker = html`<label className="inline why-cmp">Comparar
      <select value=${cmp} onChange=${e => setCmp(e.target.value)} aria-label="Qué comparar">
        <option value="half">1.ª mitad vs 2.ª mitad del período</option>
        ${ms.map(m => html`<option key=${m.id} value=${"m:" + m.id}>Antes y después de: ${m.title} (${fmtDay(m.date)})</option>`)}
      </select></label>`;
    if (!rc) return html`<${Modal} title="¿Por qué cambió el riesgo?" onClose=${onClose}>${picker}<p>No hay suficientes datos de los dos lados para comparar.</p><//>`;
    const d = rc.b - rc.a;
    const ptsCh = GI.pctChange(rc.pts[0], rc.pts[1]);
    const kmCh = GI.pctChange(rc.km[0], rc.km[1]);
    const up = d > 0;
    const L = mSel ? ["Antes", "Después"] : ["1.ª mitad", "2.ª mitad"];
    const pushers = list => list.filter(x => (up ? x.contrib > 0 : x.contrib < 0)).slice(0, 2);
    const words = (ch, plural) => ch == null ? "–" : Math.abs(ch) < 3 ? (plural ? "se mantuvieron" : "se mantuvo") : (ch < 0 ? (plural ? "bajaron " : "bajó ") : (plural ? "subieron " : "subió ")) + GI.fmtNum(Math.abs(ch), 0) + "%";
    const sg2 = v => (v > 0 ? "+" : v < 0 ? "−" : "") + n2(Math.abs(v));
    const pctOf = v => GI.fmtNum(Math.abs(rc.b - rc.a) > 1e-9 ? (Math.abs(v) / Math.abs(rc.b - rc.a)) * 100 : 0, 0) + "%";
    // Lectura: qué parte del cambio no es conducta.
    const reads = [];
    if (kmCh != null && ptsCh != null) {
      reads.push(html`<li><b>Exposición:</b> los km ${words(kmCh, true)} y las infracciones ponderadas ${words(ptsCh, true)}. ${up && kmCh < -3 && ptsCh < -3 ? "Hubo menos infracciones en total, pero bajaron menos que los km: por eso el índice (infracciones cada 100 km) sube." : up && ptsCh > 3 ? "Hubo más infracciones en términos absolutos." : !up && ptsCh < -3 ? "Hubo menos infracciones en términos absolutos." : ""}</li>`);
    }
    if (rc.newRules.length || rc.goneRules.length) {
      reads.push(html`<li><b>Reglas que cambiaron:</b> ${rc.newRules.length ? html`${rc.newRules.map((r, i) => html`${i ? ", " : ""}<b>${r.name}</b>`)} no ${rc.newRules.length > 1 ? "tienen" : "tiene"} eventos ${mSel ? "antes" : "en la 1.ª mitad"} (regla nueva o activada después; ${n0(rc.newRules.reduce((s2, r) => s2 + r.n[1], 0))} eventos ${mSel ? "después" : "en la 2.ª"}). ` : null}${rc.goneRules.length ? html`${rc.goneRules.map((r, i) => html`${i ? ", " : ""}<b>${r.name}</b>`)} dejó de registrar eventos. ` : null}
        Con las mismas reglas de los dos lados el índice va de <b>${n2(rc.sameRules.a)}</b> a <b>${n2(rc.sameRules.b)}</b> (${GI.fmtNum(GI.pctChange(rc.sameRules.a, rc.sameRules.b) || 0, 0)}%).</li>`);
    }
    const F = rc.fleet;
    if (F.left.n || F.joined.n) {
      reads.push(html`<li><b>Cambio de flota:</b> ${F.left.n ? html`${n0(F.left.n)} vehículos dejaron de circular (hacían el ${GI.fmtPct(F.left.share[0] * 100, 0)} de los km, con un índice de ${n2(F.left.rate[0])})` : null}${F.left.n && F.joined.n ? "; " : ""}${F.joined.n ? html`${n0(F.joined.n)} empezaron a circular (${GI.fmtPct(F.joined.share[1] * 100, 0)} de los km, índice ${n2(F.joined.rate[1])})` : null}.
        Los ${n0(F.kept.n)} vehículos que siguieron pasaron de <b>${n2(F.kept.rate[0])}</b> a <b>${n2(F.kept.rate[1])}</b>${F.effect != null && Math.abs(F.effect) >= 0.01 ? html`: el cambio de flota explica <b>${sg2(F.effect)}</b> pts/100 km (${pctOf(F.effect)} del cambio)` : ""}.</li>`);
    }
    if (rc.profiles.length > 1 && Math.abs(rc.mix) >= 0.01) {
      const pm = rc.profiles.filter(p => Math.abs(p.share[1] - p.share[0]) >= 0.05).slice(0, 3);
      reads.push(html`<li><b>Mezcla de vehículos:</b> cambió qué tipo de vehículo hace los km${pm.length ? html` (${pm.map((p, i) => html`${i ? ", " : ""}${p.name}: ${GI.fmtPct(p.share[0] * 100, 0)} → ${GI.fmtPct(p.share[1] * 100, 0)} de los km`)})` : ""}. Eso explica <b>${sg2(rc.mix)}</b> pts/100 km; el cambio de conducta dentro de cada tipo, <b>${sg2(rc.within)}</b>.</li>`);
    }
    const pc = pushers(rc.cats), pd = pushers(rc.drivers.filter(x => x.key !== "_unknown")), pv = pushers(rc.vehicles);
    const list = arr => arr.map((x, i) => html`${i ? ", " : ""}<b>${x.name}</b> (${signed(x.contrib)})`);
    return html`<${Modal} title="¿Por qué cambió el riesgo?" onClose=${onClose} wide>
      ${picker}
      <div className="readouts compact">
        <${Kpi} label=${"Índice " + L[0].toLowerCase()} value=${n2(rc.a)} unit="pts/100 km" sub=${html`<span>${mSel ? fmtDay(rc.from[0]) + " a " + fmtDay(rc.to[0]) : rc.from[0] + " a " + rc.to[0]}</span>`} />
        <${Kpi} label=${"Índice " + L[1].toLowerCase()} value=${n2(rc.b)} unit="pts/100 km" sub=${html`<span>${mSel ? fmtDay(rc.from[1]) + " a " + fmtDay(rc.to[1]) : rc.from[1] + " a " + rc.to[1]}</span>`} />
        <${Kpi} label="Infracciones (ponderadas)" value=${n0(rc.pts[1])} sub=${html`<span>${words(ptsCh, true)} (antes ${n0(rc.pts[0])})</span>`} hint=${mSel ? "Los dos lados del hito pueden tener distinta duración; el índice (por km) es comparable, los totales no." : null} />
        <${Kpi} label="Kilómetros" value=${n0(rc.km[1])} sub=${html`<span>${words(kmCh, true)} (antes ${n0(rc.km[0])})</span>`} />
      </div>
      <div className="why-text">
        <p>El índice ${up ? "subió" : "bajó"} <b>${GI.fmtNum(Math.abs(d), 2)} pts/100 km</b> (${GI.fmtNum(Math.abs(GI.pctChange(rc.a, rc.b) || 0), 0)}%)${mSel ? html` entre antes y después de <b>${mSel.title}</b>` : ""}. Qué lo explica:</p>
        <ul className="why-list">${reads}</ul>
        ${pc.length || pd.length || pv.length ? html`<p>Lo que más ${up ? "empujó la suba" : "ayudó a la baja"}:
          ${pc.length ? html` categorías ${list(pc)};` : null}${pd.length ? html` conductores ${list(pd)};` : null}${pv.length ? html` vehículos ${list(pv)}.` : null}</p>` : null}
        <p className="muted small">"Aporte al cambio" reparte la diferencia del índice: en cada tabla los aportes suman el cambio total.${mSel ? "" : " Se comparan las mismas dos mitades que el aviso, sin períodos incompletos."}</p>
      </div>
      <${WhyTable} title="Por categoría" rows=${rc.cats} kind="cat" up=${up} L=${L} />
      <${WhyTable} title="Por regla" rows=${rc.rules} kind="rule" up=${up} L=${L} />
      <${WhyTable} title="Por conductor" rows=${rc.drivers} kind="drv" up=${up} L=${L} onPick=${onDriver ? r => onDriver(r.key, "safety") : null} hint=${onDriver ? "Click en un conductor para ver su ficha de seguridad." : null} />
      <${WhyTable} title="Por vehículo" rows=${rc.vehicles} kind="veh" up=${up} L=${L} />
    <//>`;
  }

  function summarySentence(view, onWhy) {
    const r = changeWords(H.risk(view).ch, true), i = changeWords(H.idlePct(view).ch, true), k = changeWords(H.km(view).ch, false);
    if (!r) return null;
    const parts = [];
    parts.push(html`El índice de riesgo <b>${r.word}</b>`);
    if (k) parts.push(html`, con km que ${k.tone === "flat" ? "se mantuvieron" : k.word.replace("bajó", "bajaron").replace("subió", "subieron")}`);
    if (i) parts.push(html`. El ralentí <b>${i.word}</b>`);
    parts.push(".");
    const tag = r.tone === "good" ? "Mejora" : r.tone === "bad" ? "Atención" : "Estable";
    return html`<${Verdict} tone=${r.tone} tag=${tag}>${parts} <span className="muted">(${VS} del período)</span>
      ${r.tone !== "flat" && onWhy ? html` <button className="btn link why-btn" onClick=${onWhy}>¿Por qué?</button>` : null}<//>`;
  }

  function SummaryTab({ view, onGo, onDriver }) {
    const [metric, setMetric] = useState("risk");
    const [why, setWhy] = useState(false);
    const k = view.total;
    const price = view.model.hasPrice;
    return html`<div>
      <div className="readouts">
        <${Kpi} label="Kilómetros" value=${n0(k.km)} sub=${html`<${Delta} value=${H.km(view).ch} /> <span>${VS}</span>`} />
        <${Kpi} label="Índice de riesgo" value=${n2(k.risk)} unit="pts/100 km" sub=${html`<${Delta} value=${H.risk(view).ch} goodWhenDown /> <span>${VS}</span>`}
          hint="Suma de las infracciones (cada una multiplicada por su peso) cada 100 km recorridos. El ralentí no cuenta. Los pesos se editan en Configuración." />
        <${Kpi} label="Ralentí" value=${GI.fmtPct(k.idlePct)} unit="del tiempo" sub=${html`<${Delta} value=${H.idlePct(view).ch} goodWhenDown /> <span>${n0(k.idleH)} h</span>`}
          hint="Horas con motor encendido y vehículo detenido, sobre el total de horas en marcha." />
        <${Kpi} label="Consumo" value=${k.l100 == null ? "–" : n1(k.l100)} unit="L/100 km" sub=${html`<${Delta} value=${H.l100(view).ch} goodWhenDown /> <span>${VS}</span>`}
          hint="Solo vehículos que reportan el contador de combustible." />
        <${Kpi} tone="accent" label="Ahorro posible" value=${price ? GI.fmtMoney(view.savings.cost) : n0(view.savings.totalL)} unit=${price ? null : "L"}
          sub=${price ? n0(view.savings.totalL) + " L sobre objetivo" : html`<span>Cargá el precio del diésel y la nafta en Configuración para verlo en $</span>`}
          hint="Litros por encima del ralentí máximo y del consumo de referencia (más la tolerancia) de cada perfil." />
      </div>
      ${summarySentence(view, () => setWhy(true))}
      ${why ? html`<${RiskWhy} view=${view} onClose=${() => setWhy(false)} onDriver=${onDriver} />` : null}
      ${GI.ParetoPanel && !view.driverMode ? html`<${GI.ParetoPanel} view=${view} onDriver=${onDriver} />` : null}
      <div className="grid-2-1">
        <${Panel} title="Evolución" hint=${"Agrupado por " + GRAN_WORD[view.gran] + ". Las líneas amarillas punteadas son hitos. El asterisco, el punto hueco y la línea punteada marcan " + GRAN_PLURAL[view.gran] + " incompletos (al inicio o al final del período): se muestran, pero con pocos días su valor es menos confiable."}
          actions=${html`<${Segmented} value=${metric} onChange=${setMetric} options=${[
            { value: "risk", label: "Riesgo" }, { value: "idlePct", label: "Ralentí" }, { value: "l100", label: "Consumo" }, { value: "km", label: "Km" }]} />`}>
          <${TrendChart} view=${view} metric=${metric} />
        <//>
        <${Panel} title="Qué mirar primero" actions=${GI.ReportButton ? html`<${GI.ReportButton} view=${view} />` : null}>
          <${Findings} items=${view.findings.filter(f => f.area !== "tendencia")} onGo=${onGo} />
        <//>
      </div>
      <${Panel} title="Por perfil de operación" hint="Cada perfil (tipo de vehículo × corta/larga distancia) se compara contra sus propios objetivos, que se definen en Configuración → Objetivos por perfil.">
        <${DataTable} rowKey=${r => r.profile} rows=${view.pRows} defaultSort=${{ key: "km", dir: "desc" }} columns=${[
          { key: "profile", label: "Perfil", fmt: r => GI.profileLabel(view.settings, r.profile), value: r => r.profile },
          { key: "vehicles", label: "Vehículos", align: "num" },
          { key: "km", label: "Km", align: "num", fmt: r => n0(r.km) },
          { key: "l100", label: "L/100 km", align: "num", fmt: r => html`${n1(r.l100)}${r.target.l100 ? html` <span className="muted">obj. ${n1(r.target.l100)}</span>` : ""}` },
          { key: "idlePct", label: "Ralentí", align: "num", fmt: r => html`<${TargetCell} value=${r.idlePct} max=${r.target.idle_pct_max} fmt=${v => GI.fmtPct(v)} />` },
          { key: "risk", label: "Riesgo", align: "num", fmt: r => html`<${TargetCell} value=${r.risk} max=${r.target.risk_max} fmt=${n2} />` },
          { key: "events", label: "Infracciones", align: "num", fmt: r => n0(r.events) },
        ]} />
      <//>
    </div>`;
  }

  // Valor contra un máximo: texto explícito, no solo color.
  function TargetCell({ value, max, fmt }) {
    if (value == null) return "–";
    const over = value > max;
    return html`<span className=${over ? "bad" : "good"}>${fmt(value)}</span> <span className="muted small">${over ? "sobre" : "dentro de"} ${fmt(max)}</span>`;
  }

  // ======================= COMBUSTIBLE =======================
  function FuelTab({ view, onVehicle }) {
    const k = view.total;
    const price = view.model.hasPrice;
    const tol = view.settings.fuel.tolerance_pct != null ? view.settings.fuel.tolerance_pct : 10;
    const [mode, setMode] = useState("desvio");
    const [idleMode, setIdleMode] = useState("pct");
    const rows = view.vRows.filter(r => r.km > 0 || r.idleH > 0);
    const sortKey = mode === "desvio" ? "excessL" : mode === "ralenti" ? "idleH" : "l100";
    // Color fijo por tipo de vehículo (orden de Configuración), no por posición en el gráfico.
    const vtOrder = [...view.settings.vehicle_types.map(v => v.key), "sin_tipo"];
    const vtypes = vtOrder.filter(vt => rows.some(r => r.vtype === vt));
    const typeSeries = vtypes.map(vt => {
      const ids = new Set(rows.filter(r => r.vtype === vt).map(r => r.id));
      return { vt, s: GI.series(view.model, ids, view.gran), color: GI.SERIES_COLORS[vtOrder.indexOf(vt) % GI.SERIES_COLORS.length] };
    });
    const marks = { items: GI.milestoneMarks(view.milestones, view.series, view.gran) };
    const flagged = rows.filter(r => r.flags.includes("consumo") || r.flags.includes("ralenti")).length;
    return html`<div>
      <div className="readouts">
        <${Kpi} label="Combustible medido" value=${n0(k.fuelL)} unit="L" sub=${view.model.fuelDevices.size + " vehículos con medición"} />
        <${Kpi} label="Consumo promedio" value=${k.l100 == null ? "–" : n1(k.l100)} unit="L/100 km" sub=${html`<${Delta} value=${H.l100(view).ch} goodWhenDown /> <span>${VS}</span>`} />
        <${Kpi} label="Ralentí" value=${n0(k.idleH)} unit="h" sub=${html`<${Delta} value=${H.idlePct(view).ch} goodWhenDown /> <span>${GI.fmtPct(k.idlePct)} del tiempo</span>`} />
        <${Kpi} label="Litros en ralentí" value=${n0(k.idleL)} unit="L" sub=${price ? GI.fmtMoney(k.idleCost) : "sin precio cargado"}
          hint="Medido con el contador de combustible en ralentí; si el vehículo no lo reporta, se estima con horas × L/h de su tipo." />
        <${Kpi} tone="accent" label="Exceso sobre objetivo" value=${n0(view.savings.totalL)} unit="L"
          sub=${(price ? GI.fmtMoney(view.savings.cost) + ": " : "") + n0(view.savings.idleL) + " L ralentí y " + n0(view.savings.fuelL) + " L consumo"}
          hint=${"Ralentí por encima del máximo del perfil, más consumo por encima de la referencia del perfil + " + tol + "% de tolerancia."} />
      </div>
      <div className="grid-2">
        <${Panel} title="Ralentí en el tiempo"
          actions=${html`<${Segmented} value=${idleMode} onChange=${setIdleMode} options=${[{ value: "pct", label: "% del tiempo" }, { value: "l", label: "Litros" }]} />`}>
          <${ChartView} config=${idleMode === "pct" ? {
            type: "line",
            data: { labels: view.series.map(s => s.label), datasets: [
              { label: "% del tiempo en marcha", data: view.series.map(s => s.idlePct == null ? null : rateOf(s, GI.round(s.idlePct, 1))), borderColor: "#0078d3", backgroundColor: "#0078d31f", fill: true, tension: 0.3, spanGaps: true, ...partialStyle(view.series, "#0078d3") }] },
            options: { plugins: { legend: { display: false }, milestones: marks }, scales: { y: { beginAtZero: true, title: { display: true, text: "%" } } } },
          } : {
            type: "bar",
            data: { labels: view.series.map(s => s.label), datasets: [{ label: "Litros en ralentí", data: view.series.map(s => GI.round(s.idleL, 0)), backgroundColor: "#0078d3" }] },
            options: { plugins: { legend: { display: false }, milestones: marks }, scales: { y: { beginAtZero: true, title: { display: true, text: "L" } } } },
          }} />
        <//>
        <${Panel} title="Consumo por tipo de vehículo" hint="L/100 km de cada tipo de vehículo. Un bitren consume más que un camión: por eso cada uno se compara contra su propio perfil, no contra el promedio de la flota.">
          <${ChartView} config=${{
            type: "line",
            data: { labels: view.series.map(s => s.label), datasets: typeSeries.map(t => ({
              label: GI.vtypeLabel(view.settings, t.vt), data: t.s.map(x => x.l100 == null ? null : rateOf(x, GI.round(x.l100, 1))),
              borderColor: t.color, backgroundColor: t.color, tension: 0.3, spanGaps: true, ...partialStyle(t.s, t.color) })) },
            options: { plugins: { milestones: marks }, scales: { y: { beginAtZero: true, title: { display: true, text: "L/100 km" } } } },
          }} />
        <//>
      </div>
      <${Panel} title="Vehículos" sub=${flagged ? flagged + " de " + rows.length + " vehículos están fuera de su objetivo de consumo o ralentí. Click en una fila para ver el detalle." : "Click en una fila para ver el detalle."}
        hint=${"Referencia de consumo: objetivo del perfil o, si no hay, la mediana del perfil. Exceso = litros por encima de la referencia + " + tol + "% de tolerancia, más el ralentí por encima del máximo del perfil."}
        actions=${html`<${Segmented} value=${mode} onChange=${setMode} options=${[
          { value: "desvio", label: "Mayor exceso" }, { value: "ralenti", label: "Más ralentí" }, { value: "consumo", label: "Mayor consumo" }]} />`}>
        <${DataTable} rowKey=${r => r.id} rows=${rows} limit=${12} onRowClick=${r => onVehicle(r.id)}
          defaultSort=${{ key: sortKey, dir: "desc" }} columns=${[
          { key: "name", label: "Vehículo" },
          { key: "profile", label: "Perfil", fmt: r => html`${GI.profileLabel(view.settings, r.profile)}${r.fuelType ? html`<span className="tag">${GI.fuelLabel(view.settings, r.fuelType)}</span>` : ""}` },
          { key: "km", label: "Km", align: "num", fmt: r => n0(r.km) },
          { key: "l100", label: "L/100 km", align: "num", fmt: r => r.fuelMeasured ? n1(r.l100) : html`<span className="muted" title="El vehículo no reporta el contador de combustible">sin dato</span>` },
          { key: "fuelDevPct", label: "vs referencia", align: "num", title: "Diferencia contra la referencia de su perfil",
            fmt: r => r.fuelDevPct == null ? "–" : html`<span className=${r.fuelExcessL > 0 ? "bad" : r.fuelDevPct <= -5 ? "good" : ""}>${(r.fuelDevPct > 0 ? "+" : "") + n0(r.fuelDevPct)}%</span> <span className="muted small">ref. ${n1(r.refL100)}</span>` },
          { key: "idlePct", label: "Ralentí", align: "num", fmt: r => html`<${TargetCell} value=${r.idlePct} max=${r.idleMax} fmt=${v => GI.fmtPct(v)} />` },
          { key: "excessL", label: "Exceso", align: "num", value: r => r.fuelExcessL + r.idleExcessL,
            fmt: r => html`${n0(r.fuelExcessL + r.idleExcessL)} L${price ? html` <span className="muted small">${GI.fmtMoney(r.excessCost)}</span>` : ""}` },
        ]} />
      <//>
    </div>`;
  }

  // ======================= SEGURIDAD =======================
  // Evolución de eventos: selector de categorías + 3 vistas.
  function EventsEvolution({ view, riskCats, onDriver, sel: selP, setSel: setSelP }) {
    const allKeys = riskCats.map(c => c.key);
    const [selL, setSelL] = useState(allKeys);
    // la selección la puede manejar la pestaña (para filtrar el resto de los cuadros)
    const sel = selP || selL, setSel = setSelP || setSelL;
    const [mode, setMode] = useState("count");
    // Exposición como línea de referencia (eje derecho): km, horas de manejo o ambas.
    const [expo, setExpo] = useState("km");
    const [why, setWhy] = useState(false);
    useEffect(() => { setSel(s => (s.length ? s.filter(k => allKeys.includes(k)) : allKeys)); }, [allKeys.join()]);
    const active = riskCats.filter(c => sel.includes(c.key));
    const toggle = k => setSel(s => (s.includes(k) ? s.filter(x => x !== k) : [...s, k]));
    const only = k => setSel([k]);
    const S = view.series;
    const evSel = s => GI.sum(active, c => s.evByCat[c.key] || 0);

    const ev = halves(view, evSel);
    const km = halves(view, s => s.km);
    const hrs = halves(view, s => s.drivingH || 0);
    const rate = halves(view, s => evSel(s) * 100, s => s.km);
    const rateH = halves(view, s => evSel(s) * 10, s => s.drivingH || 0);
    const rw = changeWords(rate.ch, true), ew = changeWords(ev.ch, true), kw = changeWords(km.ch, false);
    const unit = GRAN_WORD[view.gran];

    // Categorías en el gráfico: las 8 principales con color propio, el resto agrupado en "Otras".
    const slotCats = GI.CHART_SLOTS.map(k => active.find(c => c.key === k)).filter(Boolean);
    const otherCats = active.filter(c => !GI.CHART_SLOTS.includes(c.key));
    const stacks = [
      ...slotCats.map(c => ({ label: c.label, color: c.color, get: s => s.evByCat[c.key] || 0 })),
      ...(otherCats.length ? [{ label: otherCats.length === 1 ? otherCats[0].label : "Otras (" + otherCats.length + ")", color: GI.OTHER_COLOR, get: s => GI.sum(otherCats, c => s.evByCat[c.key] || 0) }] : []),
    ];
    const marks = { items: GI.milestoneMarks(view.milestones, S, view.gran) };
    const tipOne = { mode: "nearest", intersect: true };
    const per100 = (s, n) => (s.km > 0 ? GI.round((n / s.km) * 100, 3) : null);
    const per10h = (s, n) => (s.drivingH > 0 ? GI.round((n / s.drivingH) * 10, 3) : null);

    let config;
    if (mode === "rate" || mode === "rateH") {
      const f = mode === "rate" ? per100 : per10h;
      config = { type: "bar", data: { labels: S.map(s => s.label), datasets: stacks.map(st => ({
        label: st.label, data: S.map(s => rateOf(s, f(s, st.get(s)))), backgroundColor: st.color, borderColor: "#ffffff", borderWidth: { top: 2 }, borderRadius: 0, stack: "r" })) },
        options: { interaction: tipOne, plugins: { legend: { display: false }, tooltip: tipOne, milestones: marks },
          scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, title: { display: true, text: mode === "rate" ? "eventos cada 100 km" : "eventos cada 10 h de manejo" } } } } };
    } else if (mode === "index") {
      // Un solo eje: ambas series indexadas a 100 en el primer período completo.
      const base = S.find(s => !s.partial && s.km > 0);
      const bEv = base ? evSel(base) : 0, bKm = base ? base.km : 0;
      const idx = (v, b) => (b > 0 ? GI.round((v / b) * 100, 1) : null);
      config = { type: "line", data: { labels: S.map(s => s.label), datasets: [
        { label: "Kilómetros", data: S.map(s => (s.partial ? null : idx(s.km, bKm))), borderColor: "#0078d3", backgroundColor: "#0078d3", tension: 0.3, spanGaps: true },
        { label: "Horas de manejo", data: S.map(s => (s.partial ? null : idx(s.drivingH || 0, base ? base.drivingH || 0 : 0))), borderColor: "#00aa00", backgroundColor: "#00aa00", borderDash: [3, 3], tension: 0.3, spanGaps: true },
        { label: "Eventos", data: S.map(s => (s.partial ? null : idx(evSel(s), bEv))), borderColor: "#fe5a3f", backgroundColor: "#fe5a3f", tension: 0.3, spanGaps: true },
      ] }, options: { interaction: { mode: "index", intersect: false },
        plugins: { tooltip: { mode: "index", intersect: false, callbacks: { label: c => c.dataset.label + ": " + GI.fmtNum(c.parsed.y, 0) + " (base 100)" } }, milestones: marks },
        scales: { y: { title: { display: true, text: "índice (" + (base ? base.label : "inicio") + " = 100)" } } } } };
    } else {
      config = { type: "bar", data: { labels: S.map(s => s.label), datasets: stacks.map(st => ({
        label: st.label, data: S.map(st.get), backgroundColor: st.color, borderColor: "#ffffff", borderWidth: { top: 2 }, borderRadius: 0, stack: "n" })) },
        options: { interaction: tipOne, plugins: { legend: { display: false }, tooltip: tipOne, milestones: marks },
          scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, title: { display: true, text: "eventos" } } } } };
    }

    // Exposición como línea de referencia (eje derecho), a pedido: km, horas de manejo o ambas.
    if ((expo === "km" || expo === "both") && mode !== "index") {
      config.data.datasets.push({ type: "line", label: "Km recorridos", data: S.map(s => (s.partial ? null : GI.round(s.km, 0))), yAxisID: "yKm",
        borderColor: "#25477b", backgroundColor: "#25477b", borderDash: [5, 4], tension: 0.3, spanGaps: true, pointRadius: 2, order: -1 });
      config.options.scales.yKm = { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: "km" } };
    }
    if ((expo === "hours" || expo === "both") && mode !== "index") {
      config.data.datasets.push({ type: "line", label: "Horas de manejo", data: S.map(s => (s.partial ? null : GI.round(s.drivingH || 0, 0))), yAxisID: "yH",
        borderColor: "#00aa00", backgroundColor: "#00aa00", borderDash: [2, 3], borderWidth: 2.5, pointStyle: "rectRot", tension: 0.3, spanGaps: true, pointRadius: 3, order: -2 });
      config.options.scales.yH = { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: "horas de manejo" } };
    }
    if (expo !== "none" && mode !== "index") config.options.plugins.legend = { display: true, position: "bottom", labels: { filter: it => it.text === "Km recorridos" || it.text === "Horas de manejo" } };

    const tag = !rw ? null : rw.tone === "good" ? "Mejora" : rw.tone === "bad" ? "Empeora" : "Estable";
    return html`<${Panel} title="Evolución de las infracciones"
      hint="Eventos cada 100 km (o cada 10 h de manejo) normaliza por la exposición: si las infracciones se mantienen y los km o las horas suben, la tasa baja y es una mejora. Cada 10 h refleja mejor la exposición donde se maneja mucho tiempo a baja velocidad (yacimiento, ciudad). En 'Eventos vs exposición' las líneas arrancan en 100, así se compara cuánto creció cada una. Horas de manejo = vehículo en movimiento, sin ralentí."
      actions=${html`<${Segmented} value=${mode} onChange=${setMode} options=${[
        { value: "count", label: "Cantidad" }, { value: "rate", label: "Cada 100 km" }, { value: "rateH", label: "Cada 10 h" }, { value: "index", label: "Eventos vs exposición" }]} />
        ${mode !== "index" ? html`<span className="inline small">Exposición:</span> <${Segmented} value=${expo} onChange=${setExpo} options=${[
          { value: "none", label: "Ninguna" }, { value: "km", label: "Km" }, { value: "hours", label: "Horas" }, { value: "both", label: "Ambas" }]} />` : null}
        ${GI.SafetyReportButton ? html`<${GI.SafetyReportButton} view=${view} cats=${sel} />` : null}`}>
      <div className="catbar" role="group" aria-label="Categorías visibles">
        <button className="btn small" onClick=${() => setSel(allKeys)}>Todas</button>
        <button className="btn small" onClick=${() => setSel([])}>Ninguna</button>
        <span className="sep"></span>
        ${riskCats.map(c => html`<button key=${c.key} className=${"catchip" + (sel.includes(c.key) ? " on" : "")} aria-pressed=${sel.includes(c.key)}
          onClick=${e => (e.altKey || sel.length === allKeys.length ? only(c.key) : toggle(c.key))} onDoubleClick=${() => only(c.key)}
          title="Con todas visibles, un click deja solo esta. Después, cada click suma o quita una. Doble click: solo esta."><span className="dot" style=${{ background: GI.CHART_SLOTS.includes(c.key) ? c.color : GI.OTHER_COLOR }}></span>${c.label}</button>`)}
      </div>
      ${active.length ? html`
        <div className="readouts compact inset">
          <${Kpi} label=${"Infracciones por " + unit} value=${n0(ev.b)} sub=${html`<${Delta} value=${ev.ch} goodWhenDown /> <span>${VS}</span>`} />
          <${Kpi} label=${"Km por " + unit} value=${n0(km.b)} sub=${html`<${Delta} value=${km.ch} /> <span>${VS}</span>`} />
          <${Kpi} label=${"Horas de manejo por " + unit} value=${n0(hrs.b) + " h"} sub=${html`<${Delta} value=${hrs.ch} /> <span>${VS}</span>`} />
          ${mode === "rateH" ? html`<${Kpi} tone="accent" label="Infracciones cada 10 h de manejo" value=${n2(rateH.b)} sub=${html`<${Delta} value=${rateH.ch} goodWhenDown /> <span>${VS}</span>`} />`
            : html`<${Kpi} tone="accent" label="Infracciones cada 100 km" value=${n2(rate.b)} sub=${html`<${Delta} value=${rate.ch} goodWhenDown /> <span>${VS}</span>`} />`}
        </div>
        ${rw ? html`<${Verdict} tone=${rw.tone} tag=${tag}>
          Los km ${kw ? (kw.tone === "flat" ? "se mantuvieron" : kw.word.replace("bajó", "bajaron").replace("subió", "subieron")) : "–"} y las infracciones ${ew ? (ew.tone === "flat" ? "se mantuvieron" : ew.word.replace("bajó", "bajaron").replace("subió", "subieron")) : "–"}:
          cada 100 km hay <b>${rw.tone === "flat" ? "la misma cantidad" : GI.fmtNum(Math.abs(rate.ch), 0) + "% " + (rate.ch < 0 ? "menos" : "más")}</b> infracciones.
          <span className="muted"> Comparación de la 2.ª mitad del período contra la 1.ª, sin ${GRAN_PLURAL[view.gran]} incompletos.</span>
          ${rw.tone !== "flat" ? html` <button className="btn link why-btn" onClick=${() => setWhy(true)}>¿Por qué?</button>` : null}<//>` : null}
        ${why ? html`<${RiskWhy} view=${view} onClose=${() => setWhy(false)} onDriver=${onDriver} />` : null}
        <${ChartView} height=${320} config=${config} />`
      : html`<div className="empty">Elegí al menos una categoría para ver su evolución.</div>`}
    <//>`;
  }

  // ---------- Seguridad: utilidades ----------
  function riskRuleRows(view) {
    const map = view.settings.rule_mapping || {};
    const names = new Map(view.model.cat.rules.map(r => [r.id, r.name]));
    return GI.riskRuleIds(map).map(rid => ({ id: rid, name: names.get(rid) || rid, cat: map[rid] }));
  }

  // Conductores: tasa por período (pts/100 km) y tendencia lineal.
  function driverTrendMap(view, wOf) {
    const out = new Map();
    for (const [drv, cells] of view.model.drvCells) {
      if (drv === "_unknown" || (view.driverOk && !view.driverOk(drv))) continue;
      const ser = GI.rateSeries(view.model, view.ids, view.gran, wOf || (c => c.w), cells).filter(x => !x.partial);
      out.set(drv, { tr: GI.linearTrend(ser.map(x => (x.km >= 50 ? x.rate : null))), ser });
    }
    return out;
  }

  function TrendCell({ tr, unit }) {
    if (!tr || tr.slopePct == null) return html`<span className="muted small">pocos datos</span>`;
    const v = tr.slopePct;
    if (Math.abs(v) < 5) return html`<span className="delta flat">= estable</span>`;
    return html`<span className=${"delta " + (v > 0 ? "bad" : "good")}>${v > 0 ? "▲" : "▼"} ${GI.fmtNum(Math.abs(v), 0)}% por ${unit}</span>`;
  }

  // Abre la página de eventos de MyGeotab con los filtros del caso.
  function openEvents(view, opts) {
    GI.openEventsPage({
      ruleIds: opts.ruleIds, deviceIds: opts.deviceIds, driverIds: opts.driverIds,
      from: view.model.dayKeys[0], to: view.model.dayKeys[view.model.dayKeys.length - 1],
    });
  }

  // ---------- Detalle de una categoría: conductores con esos eventos ----------
  function CategoryDetail({ view, cat, onClose, onDriver }) {
    const ruleIds = riskRuleRows(view).filter(r => r.cat === cat).map(r => r.id);
    const rows = useMemo(() => {
      const out = [];
      for (const [drv, cells] of view.model.drvCells) {
        if (view.driverOk && !view.driverOk(drv)) continue;
        let n = 0, km = 0;
        const devs = new Set();
        for (const [ck, c] of cells) {
          const dev = ck.split("|")[0];
          if (!view.ids.has(dev)) continue;
          km += c.km; const k = c.ev[cat] || 0; n += k; if (k) devs.add(dev);
        }
        if (n > 0) out.push({ id: drv, name: drv === "_unknown" ? "Sin conductor identificado" : view.model.driverName.get(drv) || drv, unknown: drv === "_unknown", n, km, rate: km > 0 ? (n / km) * 100 : null, devs: [...devs] });
      }
      return out;
    }, [cat, view]);
    const total = GI.sum(rows, r => r.n);
    return html`<${Modal} title=${GI.catLabel(cat)} onClose=${onClose} wide>
      <p className="muted" style=${{ marginBottom: "12px" }}>${n0(total)} eventos de ${rows.filter(r => !r.unknown).length} conductores en el período.
        Reglas que suman a esta categoría: ${ruleIds.map(id => (view.model.cat.rules.find(r => r.id === id) || { name: id }).name).join(", ") || "ninguna"}.</p>
      <${DataTable} rowKey=${r => r.id} rows=${rows} limit=${25} defaultSort=${{ key: "n", dir: "desc" }}
        onRowClick=${r => (r.unknown ? null : onDriver(r.id))} columns=${[
        { key: "name", label: "Conductor" },
        { key: "n", label: "Eventos", align: "num", title: "Click en el número para verlos en MyGeotab",
          fmt: r => html`<button className="btn link" onClick=${e => { e.stopPropagation(); openEvents(view, r.unknown ? { ruleIds, deviceIds: r.devs } : { ruleIds, driverIds: [r.id] }); }}>${n0(r.n)}</button>` },
        { key: "share", label: "% del total", align: "num", value: r => r.n, fmt: r => GI.fmtPct(total ? (r.n / total) * 100 : null, 0) },
        { key: "km", label: "Km", align: "num", fmt: r => n0(r.km) },
        { key: "rate", label: "Cada 100 km", align: "num", fmt: r => n2(r.rate) },
      ]} />
    <//>`;
  }

  // ---------- Pronóstico y objetivos por regla ----------
  function ForecastPanel({ view, driverTrends, cats, wOf }) {
    const unit = GRAN_WORD[view.gran];
    const horizon = view.gran === "day" ? 14 : view.gran === "week" ? 4 : 2;
    const targets = view.settings.rule_targets || {};
    const rules = riskRuleRows(view).filter(r => !cats || cats.includes(r.cat));
    const rows = rules.map(r => {
      const ser = GI.rateSeries(view.model, view.ids, view.gran, c => c.er[r.id] || 0).filter(x => !x.partial);
      const tr = GI.linearTrend(ser.map(x => (x.km >= 100 ? x.rate : null)));
      const n = view.total.evByRule[r.id] || 0;
      const rate = view.total.km > 0 ? (n / view.total.km) * 100 : null;
      const target = targets[r.id] > 0 ? targets[r.id] : null;
      const proj = tr ? tr.at(horizon) : null;
      const cross = tr && target ? tr.periodsTo(target) : null;
      let status = "sin objetivo";
      if (target != null && tr) status = tr.current > target ? (tr.slope <= 0 ? "sobre, bajando" : "sobre y subiendo") : cross != null && cross <= horizon ? "va a superar" : "dentro";
      return { ...r, n, rate, target, tr, proj, cross, status, current: tr ? tr.current : rate };
    }).filter(r => r.n > 0 || r.target);
    const warn = rows.filter(r => r.status === "va a superar" || r.status === "sobre y subiendo");
    // Índice de riesgo total proyectado
    const riskSer = GI.rateSeries(view.model, view.ids, view.gran, wOf || (c => c.w)).filter(x => !x.partial);
    const riskTr = GI.linearTrend(riskSer.map(x => (x.km >= 100 ? x.rate : null)));
    const rising = [...driverTrends.values()].filter(d => d.tr && d.tr.slopePct > 15 && d.tr.current > 0).length;
    const statusCell = r => {
      const map = { "va a superar": "bad", "sobre y subiendo": "bad", "sobre, bajando": "flat", "dentro": "good", "sin objetivo": "flat" };
      let text = r.status;
      if (r.status === "va a superar") text = "supera el objetivo en ~" + r.cross + " " + (r.cross === 1 ? unit : GRAN_PLURAL[view.gran]);
      return html`<span className=${"delta " + map[r.status]}>${text}</span>`;
    };
    return html`<${Panel} title="Pronóstico"
      hint=${"Proyección lineal con los últimos " + GRAN_PLURAL[view.gran] + " completos (hasta 8). Indica hacia dónde va cada regla si nada cambia. Los objetivos por regla se definen en Configuración → Reglas (eventos cada 100 km)."}>
      <div className="readouts compact inset">
        <${Kpi} label=${(cats ? "Índice de lo elegido en " : "Índice de riesgo en ") + horizon + " " + GRAN_PLURAL[view.gran]} value=${riskTr ? n2(riskTr.at(horizon)) : "–"} unit="pts/100 km"
          sub=${riskTr ? html`hoy ${n2(riskTr.current)} <${TrendCell} tr=${riskTr} unit=${unit} />` : "pocos datos"} />
        <${Kpi} label="Reglas que van a superar su objetivo" value=${n0(warn.length)} sub=${rows.filter(r => r.target).length ? "de " + rows.filter(r => r.target).length + " con objetivo" : "Cargá objetivos en Configuración → Reglas"} />
        <${Kpi} label="Conductores con riesgo en aumento" value=${n0(rising)} sub="tendencia de más de 15% por período" />
      </div>
      <${DataTable} rowKey=${r => r.id} rows=${rows} limit=${12} defaultSort=${{ key: "prio", dir: "desc" }} columns=${[
        { key: "name", label: "Regla", fmt: r => html`${r.name}<span className="tag">${GI.catLabel(r.cat)}</span>` },
        { key: "n", label: "Eventos", align: "num", title: "Click para verlos en MyGeotab",
          fmt: r => html`<button className="btn link" onClick=${() => openEvents(view, { ruleIds: [r.id], deviceIds: [...view.ids] })}>${n0(r.n)}</button>` },
        { key: "current", label: "Hoy /100 km", align: "num", fmt: r => n2(r.current) },
        { key: "target", label: "Objetivo", align: "num", fmt: r => (r.target != null ? n2(r.target) : html`<span className="muted">–</span>`) },
        { key: "trend", label: "Tendencia", value: r => (r.tr ? r.tr.slopePct : null), fmt: r => html`<${TrendCell} tr=${r.tr} unit=${unit} />` },
        { key: "proj", label: "En " + horizon + " " + GRAN_PLURAL[view.gran], align: "num", fmt: r => n2(r.proj) },
        { key: "prio", label: "Estado", value: r => ({ "va a superar": 4, "sobre y subiendo": 5, "sobre, bajando": 3, "dentro": 1, "sin objetivo": 2 })[r.status] * 1e6 + r.n, fmt: statusCell },
      ]} empty="No hay reglas de riesgo mapeadas. Asignalas en Configuración → Reglas." />
    <//>`;
  }

  function SafetyTab({ view, onVehicle, onDriver }) {
    const [catDetail, setCatDetail] = useState(null);
    const slotIdx = k => (GI.CHART_SLOTS.includes(k) ? GI.CHART_SLOTS.indexOf(k) : 99);
    const riskCats = GI.CATEGORIES.filter(c => c.kind === "riesgo" && view.series.some(s => (s.evByCat[c.key] || 0) > 0))
      .sort((a, b) => slotIdx(a.key) - slotIdx(b.key));
    const allKeys = riskCats.map(c => c.key);
    // Categorías elegidas en "Evolución de las infracciones": filtran el resto de la pestaña.
    const [sel, setSel] = useState(allKeys);
    useEffect(() => { setSel(s => (s.length ? s.filter(k => allKeys.includes(k)) : allKeys)); }, [allKeys.join()]);
    const selKeys = sel.filter(k => allKeys.includes(k));
    const filtered = selKeys.length > 0 && selKeys.length < allKeys.length;
    const W = view.settings.category_weights || {};
    const wOf = filtered ? (c => GI.sum(selKeys, k => (c.ev[k] || 0) * (W[k] != null ? W[k] : 1))) : null;
    const nOf = c => (filtered ? GI.sum(selKeys, k => c.ev[k] || 0) : c.n);
    const total = view.total;
    const unit = GRAN_WORD[view.gran];
    const ruleRows = riskRuleRows(view);
    const catRows = riskCats.map(c => {
      const n = total.evByCat[c.key] || 0;
      const w = n * (view.settings.category_weights[c.key] || 0);
      const tr = halves(view, s => (s.evByCat[c.key] || 0) * 100, s => s.km);
      return { key: c.key, label: c.label, n, per100: total.km ? (n / total.km) * 100 : null,
        share: total.weighted ? (w / total.weighted) * 100 : 0, trend: tr.ch, on: !filtered || selKeys.includes(c.key) };
    });
    const driverTrends = useMemo(() => driverTrendMap(view, wOf), [view, filtered ? selKeys.join() : ""]);
    const minKm = view.settings.drivers.min_km_ranking;
    // conductores y vehículos con el riesgo de las categorías elegidas
    const drivers = useMemo(() => {
      const base = view.dRows.filter(r => !r.unknown && r.km >= minKm);
      if (!filtered) return base.map(r => ({ ...r, tr: (driverTrends.get(r.id) || {}).tr }));
      return base.map(r => {
        let n = 0, w = 0, km = 0;
        for (const [ck, c] of view.model.drvCells.get(r.id) || []) { if (!view.ids.has(ck.split("|")[0])) continue; km += c.km; n += nOf(c); w += wOf(c); }
        return { ...r, events: n, risk: km > 0 ? (w / km) * 100 : null, tr: (driverTrends.get(r.id) || {}).tr };
      });
    }, [view, driverTrends]);
    const vehicles = useMemo(() => {
      const base = view.vRows.filter(r => r.km >= 100);
      if (!filtered) return base;
      return base.map(r => {
        let n = 0, w = 0, km = 0;
        for (const c of (view.model.dd.get(r.id) || new Map()).values()) { km += c.km; n += nOf(c); w += wOf(c); }
        return { ...r, events: n, risk: km > 0 ? (w / km) * 100 : null, riskMax: null };
      });
    }, [view, filtered ? selKeys.join() : ""]);
    const risingDrivers = drivers.filter(d => d.tr && d.tr.slopePct > 15 && d.tr.current > 0);
    const lastValue = r => { const t = driverTrends.get(r.id); const x = t && [...t.ser].reverse().find(p => p.km >= 50); return x ? x.rate : null; };
    if (!GI.riskRuleIds(view.settings.rule_mapping).length) return html`<${Info} tone="warn">Todavía no hay reglas asignadas a categorías de riesgo, así que no hay infracciones para analizar. Un administrador las asigna en Configuración → Reglas y objetivos.<//>`;
    const what = filtered ? (selKeys.length <= 3 ? selKeys.map(k => GI.catLabel(k)).join(", ") : selKeys.length + " categorías") : null;
    const riskLabel = filtered ? "Riesgo (lo elegido)" : "Riesgo";
    const sub = t => (filtered ? t + " · solo " + what : t);
    return html`<div>
      <${EventsEvolution} view=${view} riskCats=${riskCats} onDriver=${onDriver} sel=${sel} setSel=${setSel} />
      ${filtered ? html`<div className="filterbar sf-filter" role="status"><span>Los cuadros de abajo muestran solo:</span>
        ${selKeys.map(k => html`<span key=${k} className="fchip"><span className="dot" style=${{ background: GI.CHART_SLOTS.includes(k) ? GI.catColor(k) : GI.OTHER_COLOR }}></span>${GI.catLabel(k)}<button aria-label=${"Quitar " + GI.catLabel(k)} onClick=${() => setSel(s => (s.length > 1 ? s.filter(x => x !== k) : allKeys))}>×</button></span>`)}
        <button className="btn link small" onClick=${() => setSel(allKeys)}>Ver todas</button></div>` : null}
      <${Panel} title=${sub("Conductores con más infracciones por km")} hint=${"Índice de riesgo de cada conductor con al menos " + minKm + " km" + (filtered ? ", contando solo las categorías elegidas en Evolución" : "") + ". La tendencia es la pendiente de su índice en los últimos " + GRAN_PLURAL[view.gran] + ". Click para ver el detalle."}>
        <${DataTable} rowKey=${r => r.id} rows=${drivers} limit=${10} onRowClick=${r => onDriver(r.id)} defaultSort=${{ key: "risk", dir: "desc" }} columns=${[
          { key: "name", label: "Conductor" },
          { key: "km", label: "Km", align: "num", fmt: r => n0(r.km) },
          { key: "events", label: filtered ? "Eventos" : "Infracciones", align: "num", fmt: r => n0(r.events) },
          { key: "risk", label: riskLabel, align: "num", fmt: r => n2(r.risk), title: "Puntos cada 100 km" },
          { key: "trend", label: "Tendencia", value: r => (r.tr ? r.tr.slopePct : null), fmt: r => html`<${TrendCell} tr=${r.tr} unit=${unit} />` },
        ]} empty="No hay conductores identificados con suficientes km." />
      <//>
      <${ForecastPanel} view=${view} driverTrends=${driverTrends} cats=${filtered ? selKeys : null} wOf=${wOf} />
      <div className="grid-2">
        <${Panel} title=${sub("Conductores con riesgo en aumento")} hint="Alerta temprana: conductores cuyo índice de riesgo viene subiendo más de 15% por período. Conviene intervenir antes de que lleguen al tope del ranking.">
          <${DataTable} rowKey=${r => r.id} rows=${risingDrivers} limit=${10} onRowClick=${r => onDriver(r.id)} defaultSort=${{ key: "proj", dir: "desc" }} columns=${[
            { key: "name", label: "Conductor" },
            { key: "avg", label: "Período", align: "num", value: r => r.risk, fmt: r => n2(r.risk),
              help: "Índice de riesgo promedio del conductor en todo el período cargado" + (filtered ? ", con las categorías elegidas." : " (el mismo que muestra su ficha).") },
            { key: "last", label: (unit === "semana" ? "Última " : "Último ") + unit, align: "num", value: r => lastValue(r), fmt: r => n2(lastValue(r)),
              help: "Índice de riesgo real del conductor en " + (unit === "semana" ? "la última semana completa" : "el último " + unit + " completo") + " con al menos 50 km (sin contar " + (unit === "semana" ? "la semana" : "el " + unit) + " en curso)." },
            { key: "proj", label: "Proyectado", align: "num", value: r => r.tr.at(view.gran === "day" ? 14 : view.gran === "week" ? 4 : 2), fmt: r => n2(r.tr.at(view.gran === "day" ? 14 : view.gran === "week" ? 4 : 2)),
              help: "Valor estimado en " + (view.gran === "day" ? "14 días" : view.gran === "week" ? "4 semanas" : "2 meses") + " si sigue la tendencia actual (recta ajustada a sus últimos períodos completos)." },
            { key: "trend", label: "Tendencia", value: r => r.tr.slopePct, fmt: r => html`<${TrendCell} tr=${r.tr} unit=${unit} />` },
          ]} empty="Ningún conductor muestra una tendencia de aumento clara." />
        <//>
        <${Panel} title=${sub("Vehículos con más infracciones por km")} hint="Índice de riesgo de cada vehículo con al menos 100 km en el período. Click para ver el detalle.">
          <${DataTable} rowKey=${r => r.id} rows=${vehicles} limit=${10} onRowClick=${r => onVehicle(r.id)}
            defaultSort=${{ key: "risk", dir: "desc" }} columns=${[
            { key: "name", label: "Vehículo" },
            { key: "profile", label: "Perfil", fmt: r => GI.profileLabel(view.settings, r.profile) },
            { key: "km", label: "Km", align: "num", fmt: r => n0(r.km) },
            { key: "events", label: filtered ? "Eventos" : "Infracciones", align: "num", fmt: r => n0(r.events) },
            { key: "risk", label: riskLabel, align: "num", fmt: r => (filtered ? n2(r.risk) : html`<${TargetCell} value=${r.risk} max=${r.riskMax} fmt=${n2} />`) },
          ]} />
        <//>
      </div>
      ${GI.ParetoPanel ? html`<${GI.ParetoPanel} view=${view} onDriver=${onDriver} onVehicle=${onVehicle} />` : null}
      ${GI.RecidivismPanel ? html`<${GI.RecidivismPanel} view=${view} onDriver=${onDriver} />` : null}
      <${Panel} title="Qué infracciones pesan más" hint="'% del riesgo' es cuánto aporta cada categoría al índice (cantidad × peso). Click en una categoría para ver qué conductores la generan; click en el número de eventos para verlos en MyGeotab.">
        <${DataTable} rowKey=${r => r.key} rows=${catRows} defaultSort=${{ key: "share", dir: "desc" }} onRowClick=${r => setCatDetail(r.key)} rowClass=${r => (r.on ? "" : "sf-off")} columns=${[
          { key: "label", label: "Categoría", fmt: r => html`<span className="dot" style=${{ background: GI.CHART_SLOTS.includes(r.key) ? GI.catColor(r.key) : GI.OTHER_COLOR }}></span>${r.label}` },
          { key: "n", label: "Eventos", align: "num",
            fmt: r => html`<button className="btn link" title="Ver estos eventos en MyGeotab" onClick=${e => { e.stopPropagation(); openEvents(view, { ruleIds: ruleRows.filter(x => x.cat === r.key).map(x => x.id), deviceIds: [...view.ids] }); }}>${n0(r.n)}</button>` },
          { key: "per100", label: "Cada 100 km", align: "num", fmt: r => n2(r.per100) },
          { key: "share", label: "% del riesgo", align: "num", fmt: r => n0(r.share) + "%" },
          { key: "trend", label: "Tendencia", align: "num", fmt: r => html`<${Delta} value=${r.trend} goodWhenDown />` },
        ]} />
      <//>
      ${catDetail ? html`<${CategoryDetail} view=${view} cat=${catDetail} onClose=${() => setCatDetail(null)} onDriver=${id => { setCatDetail(null); onDriver(id); }} />` : null}
    </div>`;
  }

  // ======================= CONDUCTORES =======================
  function topCat(evByCat, settings) {
    const e = Object.entries(evByCat).filter(([k]) => (settings.category_weights[k] || 0) > 0).sort((a, b) => b[1] - a[1])[0];
    return e ? GI.catLabel(e[0]) + " (" + e[1] + ")" : "–";
  }

  function DriversTab({ view, onDriver }) {
    const [minKm, setMinKm] = useState(view.settings.drivers.min_km_ranking);
    const [mode, setMode] = useState("risk");
    const [svc, setSvc] = useState("");
    const price = view.model.hasPrice;
    const unknown = view.dRows.find(r => r.unknown);
    const totalKm = GI.sum(view.dRows, r => r.km);
    const coverage = totalKm ? 100 - ((unknown ? unknown.km : 0) / totalKm) * 100 : null;
    const known = view.dRows.filter(r => !r.unknown);
    const rows = known.filter(r => r.km >= minKm && (!svc || r.stype === svc));
    return html`<div>
      <div className="readouts">
        <${Kpi} label="Km con conductor identificado" value=${GI.fmtPct(coverage, 0)} tone=${coverage != null && coverage < 80 ? "" : ""}
          sub=${coverage != null && coverage < 80 ? "Bajo: el ranking no refleja toda la operación" : "Buena cobertura"}
          hint="Viajes donde el conductor se identificó (llave, login o asignación). Los eventos sin conductor se asignan al conductor del viaje en curso cuando es posible." />
        <${Kpi} label="Conductores en el ranking" value=${n0(rows.length)} sub=${"de " + known.length + " con actividad (mín. " + minKm + " km)"} />
        <${Kpi} label="Sin identificar" value=${n0(unknown ? unknown.km : 0)} unit="km" sub=${(unknown ? n0(unknown.events) : 0) + " infracciones sin conductor"} />
      </div>
      ${GI.MatrixPanel ? html`<${GI.MatrixPanel} view=${view} onDriver=${onDriver} />` : null}
      <${Panel} title=${mode === "risk" ? "Conductores con más infracciones por km" : mode === "drivingH" ? "Conductores con más horas de manejo" : mode === "km" ? "Conductores con más km" : "Conductores con más ralentí"}
        hint=${"Solo conductores con al menos " + minKm + " km, para que pocos km no distorsionen el índice. Filtrá por servicio para comparar corta con corta y larga con larga."}
        actions=${html`
          <${Segmented} value=${mode} onChange=${setMode} options=${[{ value: "risk", label: "Más riesgosos" }, { value: "drivingH", label: "Más horas de manejo" }, { value: "km", label: "Más km" }, { value: "idleH", label: "Más ralentí" }]} />
          <select value=${svc} onChange=${e => setSvc(e.target.value)} aria-label="Servicio">
            <option value="">Todo servicio</option><option value="corta">Corta distancia</option><option value="larga">Larga distancia</option>
          </select>
          <label className="inline">Km mínimos <input type="number" className="num-in" value=${minKm} onChange=${e => setMinKm(+e.target.value || 0)} /></label>
          ${GI.DriversDownload ? html`<${GI.DriversDownload} view=${view} />` : null}`}>
        <${DataTable} rowKey=${r => r.id} rows=${rows} limit=${20} onRowClick=${r => onDriver(r.id)}
          defaultSort=${{ key: mode, dir: "desc" }} columns=${[
          { key: "name", label: "Conductor" },
          { key: "stype", label: "Servicio", fmt: r => GI.stypeLabel(r.stype) },
          { key: "km", label: "Km", align: "num", fmt: r => n0(r.km) },
          { key: "drivingH", label: "Horas de manejo", align: "num", fmt: r => n0(r.drivingH) + " h", title: "Tiempo con el vehículo en movimiento (sin ralentí)" },
          { key: "speed", label: "Vel. media", align: "num", value: r => (r.drivingH > 0 ? r.km / r.drivingH : null), fmt: r => (r.drivingH > 0 ? n0(r.km / r.drivingH) + " km/h" : "–") },
          { key: "risk", label: "Riesgo", align: "num", fmt: r => n2(r.risk), title: "Puntos cada 100 km" },
          { key: "events", label: "Infracciones", align: "num" },
          { key: "per10h", label: "Cada 10 h", align: "num", value: r => (r.drivingH > 0 ? (r.events / r.drivingH) * 10 : null), fmt: r => (r.drivingH > 0 ? n2((r.events / r.drivingH) * 10) : "–"), title: "Infracciones cada 10 horas de manejo" },
          { key: "top", label: "Más frecuente", value: r => topCat(r.evByCat, view.settings), fmt: r => topCat(r.evByCat, view.settings) },
          { key: "idleH", label: "Ralentí", align: "num", fmt: r => html`${n1(r.idleH)} h <span className="muted small">${GI.fmtPct(r.idlePct)}</span>` },
          { key: "idleL", label: "Litros ralentí", align: "num", fmt: r => html`${n0(r.idleL)}${price ? html` <span className="muted small">${GI.fmtMoney(r.idleCost)}</span>` : ""}` },
        ]} empty="Ningún conductor identificado llega a esos km mínimos. Bajá el mínimo o ampliá el período." />
      <//>
      ${GI.CoachingPanel ? html`<${GI.CoachingPanel} view=${view} onDriver=${onDriver} />` : null}
    </div>`;
  }

  // ======================= RECORRIDOS =======================
  // Mezcla de tipos de infracción: punto de color + nombre + cantidad.
  function CatMix({ cats, max }) {
    if (!cats || !cats.length) return html`<span className="muted">—</span>`;
    const shown = max ? cats.slice(0, max) : cats;
    const rest = cats.length - shown.length;
    const all = cats.map(c => GI.catLabel(c.cat) + ": " + n0(c.n)).join(" · ");
    return html`<span className="catmix" title=${all}>${shown.map(c => html`<span key=${c.cat} className="catmix-i">
        <span className="dot" style=${{ background: GI.catColor(c.cat) }}></span>${GI.catLabel(c.cat)} <b>${n0(c.n)}</b></span>`)}
      ${rest > 0 ? html`<span className="muted small">+${rest} más</span>` : null}</span>`;
  }

  function RoutesTab({ view, api, onMap }) {
    const s = view.settings.journeys;
    const [showNoZone, setShowNoZone] = useState(false);
    const [route, setRoute] = useState(null);
    const rows = view.rRows.filter(r => r.n >= s.min_journeys_route && r.km >= s.min_km_route && (showNoZone || !r.noZone));
    return html`<div>
      ${view.model.cat.zones == null ? html`<${Info}>Cargando las zonas del área recorrida para armar los recorridos…<//>` : null}
      ${view.model.cat.zones && !view.model.cat.zones.length ? html`<${Info} tone="warn">No hay zonas en el área recorrida, así que no se pueden armar recorridos de origen a destino. Cargá las zonas de depósitos, clientes y puertos en MyGeotab.<//>` : null}
      <${Panel} title="Recorridos con más infracciones por km"
        hint=${"Un recorrido va desde que el vehículo sale de una zona hasta que llega a otra (o hace una parada de más de " + s.break_hours + " h). Se muestran los que tienen al menos " + s.min_journeys_route + " recorridos y " + s.min_km_route + " km acumulados; se ajusta en Configuración → General."}
        actions=${html`<label className="inline"><input type="checkbox" checked=${showNoZone} onChange=${e => setShowNoZone(e.target.checked)} /> Incluir recorridos que empiezan o terminan fuera de una zona</label>`}>
        <${DataTable} rowKey=${r => r.key} rows=${rows} limit=${15} defaultSort=${{ key: "risk", dir: "desc" }}
          onRowClick=${r => setRoute(route && route.key === r.key ? null : r)} rowClass=${r => (route && route.key === r.key ? "selected" : "")} columns=${[
          { key: "from", label: "Origen" },
          { key: "to", label: "Destino" },
          { key: "n", label: "Recorridos", align: "num" },
          { key: "avgKm", label: "Km promedio", align: "num", fmt: r => n0(r.avgKm) },
          { key: "devices", label: "Vehículos", align: "num" },
          { key: "nEv", label: "Infracciones", align: "num" },
          { key: "cats", label: "Tipos de infracción", value: r => (r.cats[0] ? r.cats[0].n : null),
            title: "Qué infracciones hubo en este recorrido (cantidad), de la más frecuente a la menos",
            fmt: r => html`<${CatMix} cats=${r.cats} max=${3} />` },
          { key: "top", label: "Más infracciones", value: r => (topDriver(view, r) || {}).n,
            title: "Conductor con más infracciones en este recorrido. Click en la fila para ver todos.",
            fmt: r => { const d = topDriver(view, r); return d ? html`${d.name} <span className="muted small">(${n0(d.n)})</span>` : html`<span className="muted">—</span>`; } },
          { key: "risk", label: "Riesgo", align: "num", fmt: r => n2(r.risk), title: "Puntos cada 100 km" },
          { key: "idlePct", label: "Ralentí", align: "num", fmt: r => GI.fmtPct(r.idlePct) },
        ]} empty="Ningún recorrido llega a los mínimos. Ampliá el período o bajá los mínimos en Configuración → General." />
      <//>
      ${route ? html`<${RouteDrivers} view=${view} route=${rows.find(r => r.key === route.key) || route} onClose=${() => setRoute(null)} />`
        : rows.length ? html`<p className="muted small" style=${{ margin: "-6px 0 14px" }}>Click en un recorrido para ver quiénes lo manejaron y sus infracciones.</p>` : null}
      ${onMap ? html`<div className="hm-routecta"><button className="btn" onClick=${() => onMap(route ? { route, cat: "" } : { cat: "" })}>${route ? "Ver las infracciones de este recorrido en el Mapa de calor →" : "Ver dónde ocurren las infracciones en el Mapa de calor →"}</button></div>`
        : html`<${HeatmapPanel} view=${view} api=${api} route=${route} onClearRoute=${() => setRoute(null)} />`}
    </div>`;
  }

  // Conductores visibles de un recorrido (respeta el filtro de grupo de conductor).
  function routeDrivers(view, r) {
    return (r.drivers || []).filter(d => d.unknown || !view.driverOk || view.driverOk(d.id));
  }
  function topDriver(view, r) {
    const ds = routeDrivers(view, r).filter(d => !d.unknown && d.n > 0).sort((a, b) => b.n - a.n);
    return ds[0] || null;
  }

  // Quiénes manejaron un recorrido y qué infracciones cometieron.
  function RouteDrivers({ view, route, onClose }) {
    const rows = routeDrivers(view, route);
    const ruleIds = riskRuleRows(view).map(r => r.id);
    const devs = [...view.ids];
    return html`<${Panel} title=${"Conductores en " + route.from + " → " + route.to}
      hint="Km y recorridos de cada conductor en este origen-destino, con las infracciones que cometió durante esos recorridos. 'Riesgo' es en puntos cada 100 km recorridos en esta ruta. Click en el número de infracciones para verlas en MyGeotab (todas las del período para ese conductor)."
      actions=${html`<button className="btn" onClick=${onClose}>Cerrar</button>`}>
      <${DataTable} rowKey=${r => r.id} rows=${rows} limit=${15} defaultSort=${{ key: "n", dir: "desc" }} columns=${[
        { key: "name", label: "Conductor" },
        { key: "trips", label: "Recorridos", align: "num" },
        { key: "km", label: "Km", align: "num", fmt: r => n0(r.km) },
        { key: "n", label: "Infracciones", align: "num",
          fmt: r => (r.n ? html`<button className="btn link" title="Ver en MyGeotab" onClick=${e => { e.stopPropagation(); openEvents(view, r.unknown ? { ruleIds, deviceIds: devs } : { ruleIds, driverIds: [r.id] }); }}>${n0(r.n)} ↗</button>` : "0") },
        { key: "cats", label: "Tipos de infracción", value: r => (r.cats[0] ? r.cats[0].n : null), fmt: r => html`<${CatMix} cats=${r.cats} max=${3} />` },
        { key: "risk", label: "Riesgo", align: "num", fmt: r => n2(r.risk), title: "Puntos cada 100 km en este recorrido" },
      ]} empty="Sin datos de conductores en este recorrido." />
    <//>`;
  }

  // Mapa de calor: se ubica cada evento (LogRecord más cercano) solo al
  // pedirlo, con un tope configurable, y el mapa se va dibujando a medida que
  // llegan los lotes. Las ubicaciones quedan guardadas en el navegador.
  const HEAT_LIMITS = [250, 500, 1000, 2000, 5000];

  function HeatmapPanel({ view, api, route, onClearRoute }) {
    const [cat, setCat] = useState("");
    const [limit, setLimit] = useState(500);
    const [progress, setProgress] = useState(null);
    const [points, setPoints] = useState(null);
    const [err, setErr] = useState(null);
    const [locs, setLocs] = useState(null);
    const [focus, setFocus] = useState(null);
    // Trazado del recorrido elegido: GPS del viaje más reciente de ese tramo.
    const [trace, setTrace] = useState(null);
    const mapRef = React.useRef(null);
    const mapObj = React.useRef(null);
    const runRef = React.useRef(0);
    const inRoute = e => !route || (e.j && !e.j.internal && e.j.o + "→" + e.j.dest === route.key);
    const evs = view.events.filter(e => e.w > 0 && (!cat || e.cat === cat) && inRoute(e));
    const sample = [...evs].sort((a, b) => b.t - a.t).slice(0, limit);

    const toPoints = locs => sample.map(e => (locs.get(e.i) ? [...locs.get(e.i), e.w] : null)).filter(Boolean);
    async function load() {
      const id = ++runRef.current;
      setErr(null); setProgress(0); setPoints([]);
      try {
        let last = 0;
        const locs = await GI.loadEventLocations(api, sample, (p, partial) => {
          if (id !== runRef.current) return;
          setProgress(p);
          // Redibuja como máximo cada 10% para no trabar la página.
          if (p - last >= 0.1 || p === 1) { last = p; setPoints(toPoints(partial)); }
        });
        if (id === runRef.current) { setPoints(toPoints(locs)); setLocs(locs); }
      } catch (e) { setErr("No se pudieron ubicar los eventos: " + (e.message || e)); }
      if (id === runRef.current) setProgress(null);
    }
    useEffect(() => { runRef.current++; setPoints(null); setProgress(null); setLocs(null); setFocus(null); }, [cat, limit, view, route && route.key]);
    // Puntos calientes: lugares con muchas infracciones de varios conductores.
    const spots = useMemo(() => (locs && progress == null ? GI.hotspots(sample, locs) : null), [locs, progress]);
    useEffect(() => {
      const m = mapObj.current;
      if (!m) return;
      if (m._spots) { m.removeLayer(m._spots); m._spots = null; }
      if (!spots || !spots.length) return;
      m._spots = L.layerGroup(spots.slice(0, 15).map((h, i) => L.rectangle(h.bounds, { color: "#fe5a3f", weight: 2, fill: false })
        .bindTooltip(String(i + 1), { permanent: true, direction: "center", className: "spot-label" }))).addTo(m);
    }, [spots]);
    useEffect(() => {
      const m = mapObj.current;
      if (m && focus) m.fitBounds(focus.bounds, { padding: [60, 60], maxZoom: 15 });
    }, [focus]);
    const ensureMap = () => {
      if (!mapObj.current && mapRef.current) {
        mapObj.current = L.map(mapRef.current);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(mapObj.current);
        mapObj.current._fitted = false;
      }
      return mapObj.current;
    };
    useEffect(() => {
      setTrace(null);
      if (!route) return;
      const js = view.model.journeys.filter(j => view.ids.has(j.d) && !j.internal && j.o + "→" + j.dest === route.key).sort((a, b) => b.e - a.e);
      const j = js[0];
      if (!j) return;
      let alive = true;
      setTrace({ loading: true, j });
      GI.loadTrace(api, j.d, j.s, j.e).then(pts => { if (alive) setTrace({ pts, j }); }).catch(e => { if (alive) setTrace({ error: String(e.message || e), j }); });
      return () => { alive = false; };
    }, [route && route.key]);
    useEffect(() => {
      const m = mapObj.current || (trace && trace.pts ? ensureMap() : null);
      if (!m) return;
      if (m._trace) { m.removeLayer(m._trace); m._trace = null; }
      if (!trace || !trace.pts || !trace.pts.length) return;
      const zones = view.model.cat.zones || [];
      const zo = zones.find(z => z.id === trace.j.o), zd = zones.find(z => z.id === trace.j.dest);
      const layers = [L.polyline(trace.pts, { color: "#25477b", weight: 4, opacity: 0.85 })];
      for (const [z, color] of [[zo, "#00aa00"], [zd, "#fe5a3f"]]) if (z) layers.push(L.polygon(z.pts.map(([x, y]) => [y, x]), { color, weight: 2, fillOpacity: 0.12 }).bindTooltip(z.name));
      layers.push(L.circleMarker(trace.pts[0], { radius: 7, color: "#fff", weight: 2, fillColor: "#00aa00", fillOpacity: 1 }).bindTooltip("Salida: " + route.from));
      layers.push(L.circleMarker(trace.pts[trace.pts.length - 1], { radius: 7, color: "#fff", weight: 2, fillColor: "#fe5a3f", fillOpacity: 1 }).bindTooltip("Llegada: " + route.to));
      m._trace = L.layerGroup(layers).addTo(m);
      if (!points || !points.length) m.fitBounds(L.latLngBounds(trace.pts), { padding: [30, 30] });
      setTimeout(() => m.invalidateSize(), 0);
    }, [trace]);
    useEffect(() => {
      if (!points || !mapRef.current) return;
      ensureMap();
      const m = mapObj.current;
      if (m._heat) m.removeLayer(m._heat);
      m._heat = L.heatLayer(points, { radius: 14, blur: 18, maxZoom: 12, max: 2 }).addTo(m);
      if (points.length && (!m._fitted || progress == null)) { m.fitBounds(L.latLngBounds(points.map(p => [p[0], p[1]])), { padding: [20, 20] }); m._fitted = true; }
      else if (!points.length) m.setView([-34.6, -58.4], 5);
      setTimeout(() => m.invalidateSize(), 0);
    }, [points]);

    const cats = GI.CATEGORIES.filter(c => c.kind === "riesgo" && view.events.some(e => e.cat === c.key));
    return html`<${Panel} title="Dónde ocurren las infracciones"
      hint="Cada evento se ubica buscando la posición GPS más cercana a su hora. Es la parte más lenta: por eso se limita a los eventos más recientes y las ubicaciones ya buscadas quedan guardadas en este navegador (la segunda vez es instantáneo)."
      actions=${html`<select value=${cat} onChange=${e => setCat(e.target.value)} aria-label="Categoría">
          <option value="">Todas las categorías</option>${cats.map(c => html`<option key=${c.key} value=${c.key}>${c.label}</option>`)}
        </select>
        <select value=${limit} onChange=${e => setLimit(+e.target.value)} aria-label="Cantidad de eventos">
          ${HEAT_LIMITS.map(n => html`<option key=${n} value=${n}>Últimos ${n0(n)} eventos</option>`)}
        </select>
        <button className="btn primary" disabled=${progress != null || !sample.length} onClick=${load}>${points ? "Actualizar mapa" : "Mostrar mapa"}</button>`}>
      ${route ? html`<div className="filterbar inset" role="status"><span>Solo el recorrido:</span>
        <span className="fchip">${route.from} → ${route.to}<button aria-label="Quitar recorrido" onClick=${onClearRoute}>×</button></span>
        <span className="muted">${n0(evs.length)} infracciones en ${n0(route.n)} recorridos</span>
        ${route.cats && route.cats.length ? html`<${CatMix} cats=${route.cats} />` : null}</div>` : html`<p className="muted small" style=${{ margin: "0 0 10px" }}>Tip: hacé click en un recorrido de la tabla de arriba para ver solo sus infracciones en el mapa.</p>`}
      ${progress != null ? html`<${GI.Progress} value=${progress} label=${"Ubicando " + n0(sample.length) + " eventos"} />` : null}
      ${err ? html`<${Info} tone="error">${err}<//>` : null}
      ${route && trace ? html`<p className="muted small" style=${{ margin: "0 0 8px" }}>${trace.loading ? "Dibujando el trazado del recorrido…"
        : trace.error ? "No se pudo traer el trazado: " + trace.error
        : html`<span className="legend-line"></span> Trazado del viaje más reciente de este recorrido (${new Date(trace.j.s).toLocaleDateString("es-AR")}, ${n0(trace.j.km)} km). Verde: salida y zona de origen; rojo: llegada y zona de destino.`}</p>` : null}
      <div ref=${mapRef} className=${"map" + (points || (trace && trace.pts) ? "" : " hidden")}></div>
      ${spots ? html`<${HotspotList} spots=${spots} onFocus=${setFocus} title=${route ? route.from + " → " + route.to : ""} />` : null}
      ${!points && progress == null ? html`<div className="empty">${sample.length
        ? "Se van a ubicar los " + n0(sample.length) + " eventos más recientes" + (evs.length > sample.length ? " de " + n0(evs.length) : "") + ". Para ver un patrón alcanza con 500; más eventos tardan más la primera vez."
        : "No hay infracciones en este período."}</div>` : null}
    <//>`;
  }

  // Tabla de puntos calientes + descarga KML para crear zonas en MyGeotab.
  function HotspotList({ spots, onFocus, title }) {
    if (!spots.length) return html`<p className="muted small" style=${{ marginTop: "10px" }}>No hay puntos calientes: ningún lugar de ~500 m junta 5 o más infracciones de 2 o más conductores entre los eventos ubicados.</p>`;
    const top = spots.slice(0, 15);
    const kml = () => GI.downloadText("puntos-calientes" + (title ? "-" + title.replace(/[^\w]+/g, "_") : "") + ".kml", GI.hotspotsKml(top, "Puntos calientes" + (title ? " " + title : "")));
    return html`<div className="hotspots">
      <div className="hotspots-head"><h3>Puntos calientes</h3>
        <button className="btn" onClick=${kml} title="Descarga un KML con un polígono por punto caliente">Descargar KML para crear zonas</button></div>
      <p className="muted small">Lugares de ~500 m donde ${n0(GI.sum(top, h => h.n))} infracciones las cometieron varios conductores distintos: el riesgo es del lugar (curva, cruce, acceso), no de una persona. Importá el KML con el add-in <b>Import KML Zones</b> y creá una regla de velocidad o un aviso para esas zonas. Click en una fila para ubicarla en el mapa.</p>
      <${DataTable} rowKey=${r => r.key} rows=${top.map((h, i) => ({ ...h, nro: i + 1 }))} defaultSort=${{ key: "nro", dir: "asc" }} onRowClick=${onFocus} columns=${[
        { key: "nro", label: "#", align: "num" },
        { key: "n", label: "Infracciones", align: "num" },
        { key: "drivers", label: "Conductores", align: "num", value: r => Math.max(r.drivers, r.devices), fmt: r => n0(Math.max(r.drivers, r.devices)) },
        { key: "cats", label: "Tipos", value: r => (r.cats[0] ? r.cats[0].n : 0), fmt: r => html`<${CatMix} cats=${r.cats} max=${3} />` },
        { key: "pos", label: "Ubicación", value: r => r.lat, fmt: r => html`<a href=${"https://www.google.com/maps?q=" + r.lat.toFixed(5) + "," + r.lng.toFixed(5)} target="_blank" rel="noopener" onClick=${e => e.stopPropagation()}>${r.lat.toFixed(4)}, ${r.lng.toFixed(4)} ↗</a>` },
      ]} />
    </div>`;
  }


  // ======================= MAPA DE CALOR =======================
  // Pestaña propia: filtros (período, chofer, vehículo, categoría, gravedad del exceso, franja
  // horaria), tres capas (calor, puntos por gravedad, puntos calientes), ranking lateral y detalle
  // de un evento con la velocidad real a pedido.
  const SEV = { leve: { label: "Leve", color: "#f9ba00", stroke: "#f9ba00" }, medio: { label: "Medio", color: "#fe5a3f", stroke: "#c2381f" }, grave: { label: "Grave", color: "#c2381f", stroke: "#21325e" } };
  const SEV_KEYS = ["leve", "medio", "grave"];
  const BANDS = [["all", "Todo el día", null], ["night", "De noche (22–06 h)", [22, 6]], ["dawn", "Madrugada (02–05 h)", [2, 5]], ["day", "De día (06–22 h)", [6, 22]]];
  const inBand = (t, b) => { if (!b) return true; const h = new Date(t).getHours(); return b[0] < b[1] ? h >= b[0] && h < b[1] : h >= b[0] || h < b[1]; };
  const minsTxt = h => { const m = Math.round((h || 0) * 60 * 60); return m >= 60 ? Math.floor(m / 60) + " min " + (m % 60) + " s" : m + " s"; };

  function MapTab({ view, api, preset, onPresetUsed, onDriver, period, presets, onPeriod, isAdmin, onSaveSettings, onCorridors }) {
    const hasSpeed = view.events.some(e => e.cat === "velocidad");
    const [cat, setCat] = useState(hasSpeed ? "velocidad" : "");
    const [sev, setSev] = useState(new Set(SEV_KEYS));
    const [drv, setDrv] = useState(""), [dev, setDev] = useState(""), [band, setBand] = useState("all");
    const [route, setRoute] = useState(null);
    const [layer, setLayer] = useState("points");
    const [limit, setLimit] = useState(1000);
    const [locs, setLocs] = useState(null), [progress, setProgress] = useState(null), [err, setErr] = useState(null);
    const [sel, setSel] = useState(null), [focus, setFocus] = useState(null);
    const mapRef = React.useRef(null), mapObj = React.useRef(null), runRef = React.useRef(0);
    // Llega con un filtro puesto (desde un conductor, un vehículo o un recorrido)
    useEffect(() => {
      if (!preset) return;
      if (preset.driverId) setDrv(preset.driverId);
      if (preset.deviceId) setDev(preset.deviceId);
      if (preset.route) setRoute(preset.route);
      if (preset.cat != null) setCat(preset.cat);
      if (onPresetUsed) onPresetUsed();
    }, [preset]);
    const b = (BANDS.find(x => x[0] === band) || [])[2];
    const sevAll = sev.size === 3;
    const evs = useMemo(() => view.events.filter(e => e.w > 0 && (!cat || e.cat === cat) && (!drv || e.drv === drv) && (!dev || e.d === dev)
      && (sevAll || (e.sev && sev.has(e.sev))) && inBand(e.t, b) && (!route || (e.j && !e.j.internal && e.j.o + "→" + e.j.dest === route.key))), [view, cat, drv, dev, sev, band, route]);
    const sample = useMemo(() => {
      const r = [...evs].sort((x, y) => (SEV_KEYS.indexOf(y.sev) - SEV_KEYS.indexOf(x.sev)) || y.t - x.t);
      return r.slice(0, limit);
    }, [evs, limit]);
    // Ubicar los eventos (LogRecord más cercano; queda guardado en el navegador)
    useEffect(() => {
      const id = ++runRef.current;
      setErr(null); setSel(null);
      if (!sample.length) { setLocs(new Map()); setProgress(null); return; }
      setProgress(0);
      let last = 0;
      GI.loadEventLocations(api, sample, (p, partial) => {
        if (id !== runRef.current) return;
        setProgress(p);
        if (p - last >= 0.15 || p === 1) { last = p; setLocs(new Map(partial)); }
      }).then(l => { if (id === runRef.current) { setLocs(l); setProgress(null); } })
        .catch(e => { if (id === runRef.current) { setErr(String((e && e.message) || e)); setProgress(null); } });
    }, [sample]);
    const placed = useMemo(() => (locs ? sample.filter(e => locs.get(e.i)) : []), [locs, sample]);
    const spots = useMemo(() => (locs && progress == null ? GI.hotspots(sample, locs) : null), [locs, progress, sample]);
    const corrIds = useMemo(() => new Set((view.settings.corridors || []).map(c => c.id)), [view.settings]);
    const tramos = useMemo(() => (layer === "tramos" && locs && progress == null && GI.tramosFromEvents ? GI.tramosFromEvents(sample, locs, view.model.cat.zones, corrIds) : null), [layer, locs, progress, sample, view.model.cat.zones, corrIds]);
    const [conv, setConv] = useState({});
    async function toCorridor(t) {
      setConv(c => ({ ...c, [t.key]: "busy" }));
      try {
        const list = [...(view.settings.corridors || []), { id: t.zone.id, name: t.zone.name, limit: GI.limitFromName(t.zone.name), from: 0, to: 24, stops: [], stopMin: 5 }];
        await onSaveSettings({ ...view.settings, corridors: list });
        setConv(c => ({ ...c, [t.key]: "ok" }));
      } catch (e) { setConv(c => ({ ...c, [t.key]: "err" })); }
    }
    const ensureMap = () => {
      if (!mapObj.current && mapRef.current) {
        mapObj.current = L.map(mapRef.current, { preferCanvas: true });
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(mapObj.current);
        mapObj.current.setView([-38.95, -68.06], 7);
      }
      return mapObj.current;
    };
    const colorOf = e => (e.sev ? SEV[e.sev].color : GI.catColor(e.cat));
    useEffect(() => {
      const m = ensureMap();
      if (!m) return;
      for (const k of ["_heat", "_pts", "_spots", "_tramos"]) if (m[k]) { m.removeLayer(m[k]); m[k] = null; }
      const pts = placed.map(e => [...locs.get(e.i), e.w]);
      if (layer === "heat") m._heat = L.heatLayer(pts, { radius: 14, blur: 18, maxZoom: 12, max: 2 }).addTo(m);
      if (layer === "points") {
        const order = [...placed].sort((x, y) => SEV_KEYS.indexOf(x.sev) - SEV_KEYS.indexOf(y.sev)); // graves arriba
        m._pts = L.layerGroup(order.map(e => L.circleMarker(locs.get(e.i), { radius: e.sev === "grave" ? 7 : 5.5, color: "#fff", weight: 1.5, fillColor: colorOf(e), fillOpacity: 0.95 })
          .on("click", () => setSel(e)).bindTooltip(GI.catLabel(e.cat) + (e.sev ? " · " + SEV[e.sev].label : "") + " · " + new Date(e.t).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" })))).addTo(m);
      }
      if (layer === "spots" && spots) m._spots = L.layerGroup(spots.slice(0, 15).map((h, i) => L.rectangle(h.bounds, { color: "#fe5a3f", weight: 2, fill: false })
        .bindTooltip(String(i + 1), { permanent: true, direction: "center", className: "spot-label" }))).addTo(m);
      if (layer === "tramos" && tramos) m._tramos = L.layerGroup(tramos.slice(0, 15).map((t, i) => (t.zone ? L.polygon(t.zone.pts.map(([x, y]) => [y, x]), { color: "#fe5a3f", weight: 2, fillOpacity: 0.08 }) : L.rectangle(t.bounds, { color: "#fe5a3f", weight: 2, dashArray: "4 4", fill: false }))
        .bindTooltip(String(i + 1), { permanent: true, direction: "center", className: "spot-label" }))).addTo(m);
      const fitKey = sample.length + "|" + (sample[0] ? sample[0].i : "");
      if (pts.length && progress == null && m._fitKey !== fitKey) { m._fitKey = fitKey; m.fitBounds(L.latLngBounds(pts.map(p => [p[0], p[1]])), { padding: [24, 24], maxZoom: 13 }); }
      setTimeout(() => m.invalidateSize(), 0);
    }, [placed, layer, spots, tramos, progress == null]);
    useEffect(() => { const m = mapObj.current; if (m && focus) m.fitBounds(focus.bounds, { padding: [60, 60], maxZoom: 15 }); }, [focus]);
    // Trazado de un evento con su velocidad real
    const [speed, setSpeed] = useState(null);
    const [limits, setLimits] = useState(new Map());
    useEffect(() => {
      setSpeed(null);
      const m = mapObj.current;
      if (m && m._evTrace) { m.removeLayer(m._evTrace); m._evTrace = null; }
      if (sel && sel.cat === "velocidad" && !limits.has(sel.rule) && GI.loadRuleLimits) GI.loadRuleLimits(api, [sel.rule]).then(l => setLimits(x => new Map([...x, ...l]))).catch(() => {});
      if (sel && m && locs && locs.get(sel.i)) m.setView(locs.get(sel.i), Math.max(m.getZoom(), 13));
    }, [sel && sel.i]);
    async function calcSpeed() {
      setSpeed({ loading: true });
      try {
        const r = await GI.loadEventSpeed(api, sel);
        setSpeed(r);
        const m = mapObj.current;
        if (m && r.pts.length > 1) { if (m._evTrace) m.removeLayer(m._evTrace); m._evTrace = L.polyline(r.pts, { color: "#c2381f", weight: 5, opacity: 0.85 }).addTo(m); m.fitBounds(L.latLngBounds(r.pts), { padding: [60, 60], maxZoom: 16 }); }
      } catch (e) { setSpeed({ error: String((e && e.message) || e) }); }
    }
    // Opciones de los filtros: los conductores y vehículos con eventos en el período
    const drvOpts = useMemo(() => [...new Set(view.events.filter(e => e.w > 0 && e.drv).map(e => e.drv))].map(id => ({ id, name: view.model.driverName.get(id) || id })).sort((a, b) => a.name.localeCompare(b.name)), [view]);
    const devOpts = useMemo(() => [...new Set(view.events.filter(e => e.w > 0).map(e => e.d))].map(id => ({ id, name: (view.model.devById.get(id) || {}).name || id })).sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true })), [view]);
    const cats = GI.CATEGORIES.filter(c => c.kind === "riesgo" && view.events.some(e => e.cat === c.key));
    const toggleSev = k => setSev(s0 => { const n = new Set(s0); if (n.has(k) && n.size > 1) n.delete(k); else n.add(k); return n; });
    const chips = [];
    if (cat) chips.push({ k: "cat", label: GI.catLabel(cat), clear: () => setCat("") });
    if (!sevAll) chips.push({ k: "sev", label: "Gravedad: " + SEV_KEYS.filter(k => sev.has(k)).map(k => SEV[k].label).join(" y "), clear: () => setSev(new Set(SEV_KEYS)) });
    if (drv) chips.push({ k: "drv", label: "Chofer: " + (view.model.driverName.get(drv) || drv), clear: () => setDrv("") });
    if (dev) chips.push({ k: "dev", label: "Vehículo: " + ((view.model.devById.get(dev) || {}).name || dev), clear: () => setDev("") });
    if (band !== "all") chips.push({ k: "band", label: (BANDS.find(x => x[0] === band) || [])[1], clear: () => setBand("all") });
    if (route) chips.push({ k: "route", label: "Recorrido: " + route.from + " → " + route.to, clear: () => setRoute(null) });
    const nDrv = new Set(evs.map(e => e.drv).filter(Boolean)).size, nDev = new Set(evs.map(e => e.d)).size;
    const bySev = SEV_KEYS.map(k => ({ k, n: evs.filter(e => e.sev === k).length }));
    const maxSev = Math.max(1, ...bySev.map(x => x.n));
    const kml = () => spots && GI.downloadText("puntos-calientes.kml", GI.hotspotsKml(spots.slice(0, 15), "Puntos calientes"));
    const lim = sel && limits.get(sel.rule);
    const limVal = lim && lim.length ? (speed && speed.max != null ? (lim.filter(v => v <= speed.max).pop() || lim[0]) : lim[lim.length - 1]) : null;
    return html`<div className="hm">
      <div className="hm-filters">
        <label className="ctl">Período<select value=${period.preset || "range"} onChange=${e => onPeriod(e.target.value)}>
          ${presets.map(([k, l]) => html`<option key=${k} value=${k}>${l}</option>`)}
          ${!period.preset ? html`<option value="range">Del ${period.from} al ${period.to}</option>` : null}</select></label>
        <label className="ctl">Chofer<select value=${drv} onChange=${e => setDrv(e.target.value)}><option value="">Todos</option>${drvOpts.map(o => html`<option key=${o.id} value=${o.id}>${o.name}</option>`)}</select></label>
        <label className="ctl">Vehículo<select value=${dev} onChange=${e => setDev(e.target.value)}><option value="">Todos</option>${devOpts.map(o => html`<option key=${o.id} value=${o.id}>${o.name}</option>`)}</select></label>
        <label className="ctl">Categoría<select value=${cat} onChange=${e => setCat(e.target.value)}><option value="">Todas las de riesgo</option>${cats.map(c => html`<option key=${c.key} value=${c.key}>${c.label}</option>`)}</select></label>
        <div className="ctl" role="group" aria-label="Gravedad del exceso de velocidad">Gravedad
          <div className="hm-seg">${SEV_KEYS.map(k => html`<button key=${k} type="button" aria-pressed=${sev.has(k)} className=${sev.has(k) ? "on" : ""} onClick=${() => toggleSev(k)}><span className="hm-dot" style=${{ background: SEV[k].color }}></span>${SEV[k].label}</button>`)}</div></div>
        <label className="ctl">Franja horaria<select value=${band} onChange=${e => setBand(e.target.value)}>${BANDS.map(([k, l]) => html`<option key=${k} value=${k}>${l}</option>`)}</select></label>
        <label className="ctl">Eventos<select value=${limit} onChange=${e => setLimit(+e.target.value)}>${[500, 1000, 2000, 5000].map(n => html`<option key=${n} value=${n}>Hasta ${n0(n)}</option>`)}</select></label>
      </div>
      <div className="filterbar" role="status"><span>Mostrando:</span>
        ${chips.map(c => html`<span key=${c.k} className="fchip">${c.label}<button aria-label=${"Quitar " + c.label} onClick=${c.clear}>×</button></span>`)}
        <span className="muted">${n0(evs.length)} infracciones · ${n0(nDrv)} conductores · ${n0(nDev)} vehículos${evs.length > sample.length ? " · en el mapa, las " + n0(sample.length) + " más graves y recientes" : ""}</span>
        ${!sevAll && cat !== "velocidad" ? html`<span className="muted small">(la gravedad solo aplica a los excesos de velocidad)</span>` : null}
      </div>
      ${progress != null ? html`<${GI.Progress} value=${progress} label=${"Ubicando " + n0(sample.length) + " eventos (la segunda vez es instantáneo)"} />` : null}
      ${err ? html`<${Info} tone="error">No se pudieron ubicar los eventos: ${err}<//>` : null}
      <div className="hm-main">
        <div className="hm-mapbox">
          <div className="hm-maphead">
            <${Segmented} value=${layer} onChange=${setLayer} options=${[{ value: "heat", label: "Calor" }, { value: "points", label: "Puntos por gravedad" }, { value: "spots", label: "Puntos calientes" }, ...(GI.tramosFromEvents ? [{ value: "tramos", label: "Tramos" }] : [])]} />
            ${layer === "points" ? html`<span className="hm-legend">${cat === "velocidad" || !cat ? SEV_KEYS.map(k => html`<span key=${k}><span className="hm-dot" style=${{ background: SEV[k].color }}></span>${SEV[k].label}</span>`) : null}${cat !== "velocidad" ? html`<span className="muted small">otras categorías: su color</span>` : null}</span>` : null}
          </div>
          <div ref=${mapRef} className="hm-map"></div>
        </div>
        <aside className="hm-side">
          ${sel ? html`<div className="hm-detail">
            <button className="btn small" onClick=${() => setSel(null)}>← Puntos calientes</button>
            <h3>${GI.catLabel(sel.cat)} ${sel.sev ? html`<span className=${"hm-sev " + sel.sev}>${SEV[sel.sev].label}</span>` : null}</h3>
            <p>${sel.drv ? html`<a href="#" onClick=${e => { e.preventDefault(); onDriver(sel.drv); }}>${view.model.driverName.get(sel.drv) || sel.drv}</a>` : "Sin conductor identificado"} · ${(view.model.devById.get(sel.d) || {}).name || sel.d}<br/>
              <span className="muted">${new Date(sel.t).toLocaleString("es-AR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}${sel.h ? " · duró " + minsTxt(sel.h) : ""}</span></p>
            ${sel.sev ? html`<div className="hm-why"><b>Por qué es ${SEV[sel.sev].label}</b><br/>La regla <b>${(view.model.cat.rules.find(r => r.id === sel.rule) || { name: sel.rule }).name}</b> es ${SEV[sel.sevBase].label}${sel.sevUp ? html`; duró más de ${sel.sevBase === "leve" ? (view.settings.speed_sev || {}).up_leve_min : (view.settings.speed_sev || {}).up_medio_min} min, así que sube un nivel` : ""}.</div>` : null}
            ${sel.cat === "velocidad" ? html`<div className="hm-kv">
              <div><span>Límite de la regla</span><b>${lim ? (lim.length ? lim.join(" / ") + " km/h" : "–") : "…"}</b></div>
              <div><span>Duración</span><b>${sel.h ? minsTxt(sel.h) : "–"}</b></div>
              <div><span>Velocidad máxima</span><b className="bad">${speed && speed.max != null ? n0(speed.max) + " km/h" : "–"}</b></div>
              <div><span>Sobre el límite</span><b className="bad">${speed && speed.max != null && limVal ? "+" + n0(speed.max - limVal) + " km/h" : "–"}</b></div>
            </div>
            <div className="hm-calc"><button className="btn" disabled=${speed && speed.loading} onClick=${calcSpeed}>${speed && speed.loading ? "Calculando…" : "Calcular velocidad real"}</button>
              <span className="small muted">${speed && speed.error ? "No se pudo: " + speed.error : speed && !speed.loading && speed.max == null ? "El GPS no informó velocidad en ese tramo." : "Se pide el GPS solo de este evento y se dibuja su recorrido."}</span></div>` : null}
            <div className="hm-links">
              ${sel.drv ? html`<button className="btn small" onClick=${() => onDriver(sel.drv)}>Ficha del conductor</button>` : null}
              <button className="btn small" onClick=${() => GI.openEventsPage({ ruleIds: [sel.rule], deviceIds: [sel.d], driverIds: sel.drv ? [sel.drv] : null, from: sel.dk, to: sel.dk })}>Evento en MyGeotab ↗</button>
            </div>
          </div>` : layer === "tramos" ? html`<div className="hm-spots">
            <div className="hm-side-head"><h3>Tramos con más infracciones</h3></div>
            <p className="small muted">Infracciones agrupadas por geocerca (o por zona de ~2 km si no caen en ninguna), ordenadas por excesos graves.${onSaveSettings ? " Una geocerca con muchas infracciones puede pasar a ser un corredor con límite, horario y paradas." : ""}</p>
            ${!tramos ? html`<p className="small muted">${progress != null ? "Calculando…" : "Sin datos."}</p>` : !tramos.length ? html`<p className="small muted">Ningún tramo junta 3 o más infracciones con estos filtros.</p>`
              : html`<ol className="hm-spotlist">${tramos.slice(0, 15).map((t, i) => html`<li key=${t.key}><button type="button" onClick=${() => setFocus(t)}>
                  <b>${i + 1}</b><span><span className="hm-spot-n">${t.name || "Sin geocerca"}</span><br/>${n0(t.n)} infracciones${t.grave ? html` · <span className="bad-text">${n0(t.grave)} graves</span>` : ""} · ${n0(t.drivers)} conductores<br/><span className="small muted">${t.cats.slice(0, 2).map(c => GI.catLabel(c.cat) + " " + n0(c.n)).join(" · ")}</span></span></button>
                  <div className="hm-tramo-act">${t.isCorridor || conv[t.key] === "ok" ? html`<span className="small">Es corredor${onCorridors ? html` · <a href="#" onClick=${e => { e.preventDefault(); onCorridors(); }}>ver cumplimiento</a>` : ""}</span>`
                    : t.zone ? (isAdmin && onSaveSettings ? html`<button className="btn small" disabled=${conv[t.key] === "busy"} onClick=${() => toCorridor(t)}>${conv[t.key] === "busy" ? "Guardando…" : conv[t.key] === "err" ? "No se pudo, reintentar" : "Convertir en corredor"}</button>` : onSaveSettings ? html`<span className="small muted">Un administrador puede convertirlo en corredor.</span>` : null)
                    : html`<button className="btn small ghost" onClick=${() => GI.downloadText("tramo-" + (i + 1) + ".kml", GI.hotspotsKml([{ ...t, cats: t.cats }], "Tramo " + (i + 1)))} title="Importalo en MyGeotab con Import KML Zones para crear la geocerca">KML para crear la geocerca</button>`}</div></li>`)}</ol>`}
          </div>` : html`<div className="hm-spots">
            <div className="hm-side-head"><h3>Puntos calientes</h3><button className="btn small" disabled=${!spots || !spots.length} onClick=${kml} title="KML con un polígono por punto caliente, para crear zonas con Import KML Zones">Descargar KML</button></div>
            <p className="small muted">Lugares de ~500 m con 5 o más infracciones de 2 o más conductores. Click para centrar el mapa; click en un punto del mapa para ver el evento.</p>
            ${!spots ? html`<p className="small muted">${progress != null ? "Calculando…" : "Sin datos."}</p>` : !spots.length ? html`<p className="small muted">Ningún lugar junta 5 o más infracciones de varios conductores con estos filtros.</p>`
              : html`<ol className="hm-spotlist">${spots.slice(0, 15).map((h, i) => { return html`<li key=${h.key}><button type="button" onClick=${() => { setLayer(l => (l === "heat" ? "spots" : l)); setFocus(h); }}>
                  <b>${i + 1}</b><span><span className="hm-spot-n">${n0(h.n)} infracciones</span> · ${n0(Math.max(h.drivers, h.devices))} conductores<br/><span className="small muted">${h.cats.slice(0, 2).map(c => GI.catLabel(c.cat) + " " + n0(c.n)).join(" · ")}</span></span></button></li>`; })}</ol>`}
            ${cat === "velocidad" || !cat ? html`<div className="hm-sevbars"><b>Excesos de velocidad por gravedad</b>
              ${bySev.map(x => html`<div key=${x.k} className=${sev.has(x.k) ? "" : "off"}><span>${SEV[x.k].label}</span><span className="hm-bar" style=${{ width: (x.n / maxSev) * 150 + "px", background: SEV[x.k].color }}></span><span>${n0(x.n)}</span></div>`)}
              <span className="small muted">El nivel sale de la regla y la duración (Configuración → Fatiga y gravedad).</span></div>` : null}
          </div>`}
        </aside>
      </div>
    </div>`;
  }

  // ======================= DETALLES =======================
  function smallBars(s, key, label, unit) {
    return { type: "bar", data: { labels: s.map(x => x.label), datasets: [{ label, data: s.map(x => GI.round(x[key] || 0, 0)), backgroundColor: s.map(x => (x.partial ? "#99c9ed" : "#0078d3")), borderRadius: 3 }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, title: { display: true, text: unit } } } } };
  }
  function smallLine(s, key, label, unit, dec) {
    return { type: "line", data: { labels: s.map(x => x.label), datasets: [{ label, data: s.map(x => (x[key] == null ? null : GI.round(x[key], dec))),
      borderColor: "#0078d3", backgroundColor: "#0078d31f", fill: true, tension: 0.3, spanGaps: true }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, title: { display: true, text: unit } } } } };
  }

  // Tabla "Por categoría" de un vehículo o conductor: click en la fila o en
  // el número abre esos eventos en MyGeotab.
  function CatEventsTable({ view, rows, filter }) {
    const ruleRows = riskRuleRows(view);
    const open = k => openEvents(view, { ruleIds: ruleRows.filter(x => x.cat === k).map(x => x.id), ...filter });
    return html`<${DataTable} rows=${rows} rowKey=${x => x.k} defaultSort=${{ key: "n", dir: "desc" }} empty="Sin infracciones en el período."
      onRowClick=${x => open(x.k)} columns=${[
        { key: "k", label: "Categoría", value: x => GI.catLabel(x.k), fmt: x => html`<span className="dot" style=${{ background: GI.catColor(x.k) }}></span><span className="linkish">${GI.catLabel(x.k)}</span>` },
        { key: "n", label: "Eventos", align: "num", title: "Click para ver estos eventos en MyGeotab",
          fmt: x => html`<button className="btn link" title="Ver estos eventos en MyGeotab" onClick=${e => { e.stopPropagation(); open(x.k); }}>${n0(x.n)} ↗</button>` }]} />
      <p className="muted small" style=${{ marginTop: "6px" }}>Click en una categoría para ver sus eventos en MyGeotab.</p>`;
  }

  function VehicleDetail({ view, id, onClose, onMap }) {
    const r = view.vRows.find(x => x.id === id);
    const s = useMemo(() => GI.series(view.model, new Set([id]), view.gran), [id, view.gran]);
    const drivers = useMemo(() => {
      const out = [];
      for (const [drv, m] of view.model.drvCells) {
        let km = 0, n = 0;
        for (const [ck, c] of m) if (ck.startsWith(id + "|")) { km += c.km; n += c.n; }
        if (km > 0 || n > 0) out.push({ name: drv === "_unknown" ? "Sin identificar" : view.model.driverName.get(drv) || drv, km, n });
      }
      return out.sort((a, b) => b.km - a.km);
    }, [id]);
    if (!r) return null;
    // Último período completo con km suficientes (el valor real, no la tendencia).
    const lastFull = [...s].reverse().find(b => !b.partial && b.km >= 50);
    const evRows = Object.entries(r.evByCat).filter(([k]) => (GI.CATEGORY_BY_KEY[k] || {}).kind === "riesgo").map(([k, n]) => ({ k, n }));
    return html`<${Modal} title=${r.name} onClose=${onClose} wide>
      ${onMap ? html`<div className="hm-detail-cta"><button className="btn small" onClick=${() => onMap({ deviceId: id })}>Ver sus infracciones en el Mapa de calor →</button></div>` : null}
      <p className="muted" style=${{ marginBottom: "12px" }}>${GI.profileLabel(view.settings, r.profile)}. Servicio ${r.serviceSource === "grupo" ? "asignado por grupo" : r.serviceSource}. Referencia de consumo: ${r.refSource}.</p>
      <div className="readouts compact">
        <${Kpi} label="Km" value=${n0(r.km)} />
        <${Kpi} label="Consumo" value=${r.fuelMeasured ? n1(r.l100) : "sin dato"} unit=${r.fuelMeasured ? "L/100 km" : null} sub=${"referencia " + n1(r.refL100)} />
        <${Kpi} label="Ralentí" value=${GI.fmtPct(r.idlePct)} sub=${html`<${TargetCell} value=${r.idlePct} max=${r.idleMax} fmt=${v => GI.fmtPct(v)} />`} />
        <${Kpi} label="Litros en ralentí" value=${n0(r.idleL)} unit="L" sub=${r.idleMeasured ? "medido" : "estimado por horas"} />
        <${Kpi} label="Riesgo" value=${n2(r.risk)} unit="pts/100 km" sub=${html`<${TargetCell} value=${r.risk} max=${r.riskMax} fmt=${n2} />`} />
      </div>
      <div className="grid-2">
        <div><h3>Consumo</h3><${ChartView} height=${200} config=${smallLine(s, "l100", "Consumo", "L/100 km", 1)} /></div>
        <div><h3>Ralentí</h3><${ChartView} height=${200} config=${smallLine(s, "idlePct", "Ralentí", "% del tiempo", 1)} /></div>
        <div><h3>Infracciones cada 100 km</h3><${ChartView} height=${200} config=${smallLine(s, "risk", "Riesgo", "pts/100 km", 2)} /></div>
        <div><h3>Por categoría</h3><${CatEventsTable} view=${view} rows=${evRows} filter=${{ deviceIds: [id] }} /></div>
      </div>
      <h3>Quién lo manejó</h3>
      <${DataTable} rows=${drivers} rowKey=${x => x.name} defaultSort=${{ key: "km", dir: "desc" }} columns=${[
        { key: "name", label: "Conductor" }, { key: "km", label: "Km", align: "num", fmt: x => n0(x.km) }, { key: "n", label: "Infracciones", align: "num" }]} />
    <//>`;
  }

  // Resumen de fatiga del conductor para su ficha (con acceso a la pestaña Fatiga).
  function DriverFatigue({ view, id, onFatigue }) {
    const d = useMemo(() => {
      if (!GI.buildShifts || id === "_unknown") return null;
      try {
        const now = Date.now();
        const res = GI.buildShifts(view.model, view.ids, x => x === id, { now });
        const e = res.sims.get(id);
        if (!e || !e.list.length) return null;
        return { e, fz: res.limits, now, proj: GI.projectIndex ? GI.projectIndex(e, res.limits, now, 16) : null };
      } catch (err) { console.warn("[Geotab Insights] fatiga en ficha", err); return null; }
    }, [id, view]);
    if (!d) return null;
    const { e, fz, proj, now } = d, L = e.list;
    const rests = L.map(j => j.restBefore).filter(v => v != null && v < 48);
    const hi = L.filter(j => j.level === "alto").length, low = GI.sum(L, j => j.low);
    const peak = Math.max(...L.map(j => j.fiPeak || 0));
    const fiTxt = v => (v == null ? "–" : String(Math.round(v)));
    const lvl = v => (v == null ? "" : v >= fz.fi_high ? "bad" : v >= fz.fi_mod ? "warn" : "");
    return html`<div className="drv-fat">
      <div className="drv-fat-head"><h3>Fatiga</h3>${onFatigue ? html`<button className="btn small" onClick=${() => onFatigue(id)}>Ver en la pestaña Fatiga →</button>` : null}</div>
      ${proj ? html`<div className=${"verdict-line " + (proj.level === "rojo" ? "bad" : "")}><span className="vtag">${proj.open ? "En jornada" : "Próximo turno"}</span><span><b>${proj.action}.</b> Índice de fatiga ahora: <b className=${"delta " + lvl(proj.Fnow)}>${fiTxt(proj.Fnow)}</b>.</span></div>` : null}
      <div className="readouts compact inset">
        <${Kpi} label="Jornadas" value=${n0(L.length)} sub=${html`<span>${n0(L.filter(j => j.type === "noche").length)} de noche</span>`} />
        <${Kpi} label="Jornadas de nivel alto" value=${n0(hi)} tone=${hi ? "bad" : null} />
        <${Kpi} label="Índice máximo" value=${fiTxt(peak)} tone=${peak >= fz.fi_high ? "bad" : null} sub=${html`<span>alto desde ${fz.fi_high}</span>`} />
        <${Kpi} label="Descanso más corto" value=${rests.length ? GI.fmtNum(Math.min(...rests), 1) : "–"} unit="h" sub=${html`<span>${rests.filter(r => r < fz.min_rest).length} de menos de ${fz.min_rest} h</span>`} />
        <${Kpi} label="Manejo entre 02 y 05 h" value=${GI.fmtNum(low, 1)} unit="h" />
      </div>
      ${GI.FatigueSpark && e.sim ? html`<div className="drv-fat-spark"><span className="muted small">Índice de fatiga: últimas 72 h y próximas 16 h</span><${GI.FatigueSpark} entry=${e} proj=${proj} fz=${fz} now=${now} /></div>` : null}
    </div>`;
  }

  function DriverDetail({ view, id, onClose, mode, onFatigue, onMap }) {
    const safety = mode === "safety";
    const r = view.dRows.find(x => x.id === id);
    const s = useMemo(() => {
      const m = view.model.drvCells.get(id) || new Map();
      const buckets = new Map(view.series.map(x => [x.key, { label: x.label, partial: x.partial, km: 0, n: 0, w: 0, ih: 0, dh: 0 }]));
      for (const [ck, c] of m) {
        const [dev, dk] = ck.split("|");
        if (!view.ids.has(dev)) continue;
        const b = buckets.get(GI.bucketKey(dk, view.gran));
        if (b) { b.km += c.km; b.n += c.n; b.w += c.w; b.ih += c.ih; b.dh += c.dh; }
      }
      return [...buckets.values()].map(b => ({ ...b, risk: b.km > 0 ? (b.w / b.km) * 100 : null, idlePct: b.dh + b.ih > 0 ? (b.ih / (b.dh + b.ih)) * 100 : null }));
    }, [id, view]);
    const vehicles = useMemo(() => {
      const m = view.model.drvCells.get(id) || new Map();
      const out = new Map();
      for (const [ck, c] of m) {
        const dev = ck.split("|")[0];
        if (!view.ids.has(dev)) continue;
        const o = out.get(dev) || { name: (view.model.devById.get(dev) || {}).name || dev, km: 0, n: 0 };
        o.km += c.km; o.n += c.n; out.set(dev, o);
      }
      return [...out.values()];
    }, [id, view]);
    if (!r) return null;
    const lastFull = [...s].reverse().find(b => !b.partial && b.km >= 50);
    const driven = s.filter(b => !b.partial && b.km > 0);
    const kmAvg = driven.length ? driven.reduce((a, b) => a + b.km, 0) / driven.length : 0;
    // en la ficha de seguridad se marcan los hitos en los gráficos
    const withMarks = cfg => (safety ? { ...cfg, options: { ...cfg.options, plugins: { ...cfg.options.plugins, milestones: { items: GI.milestoneMarks(view.milestones, view.series, view.gran) } } } } : cfg);
    const evRows = Object.entries(r.evByCat).filter(([k]) => (GI.CATEGORY_BY_KEY[k] || {}).kind === "riesgo").map(([k, n]) => ({ k, n }));
    return html`<${Modal} title=${r.name} onClose=${onClose} wide>
      ${onMap ? html`<div className="hm-detail-cta"><button className="btn small" onClick=${() => onMap({ driverId: id })}>Ver sus infracciones en el Mapa de calor →</button></div>` : null}
      ${GI.DriverCoaching && !view.driverMode ? html`<${GI.DriverCoaching} view=${view} drv=${id} />` : null}
      <div className="readouts compact">
        <${Kpi} label="Km" value=${n0(r.km)} />
        <${Kpi} label="Horas de manejo" value=${n0(r.drivingH)} unit="h" sub=${r.drivingH > 0 ? n0(r.km / r.drivingH) + " km/h de velocidad media" : null} />
        <${Kpi} label="Riesgo del período" value=${n2(r.risk)} unit="pts/100 km"
          sub=${lastFull ? html`<span>${lastFull.label}: <b>${n2(lastFull.risk)}</b></span>` : null}
          hint="Índice de riesgo promedio de todo el período cargado (infracciones ponderadas ÷ km × 100). Abajo, el valor real del último período completo." />
        <${Kpi} label="Infracciones" value=${n0(r.events)} />
        ${safety
          ? html`<${Kpi} label=${"Km por " + GRAN_WORD[view.gran]} value=${n0(kmAvg)} sub=${html`<span>promedio ${{ day: "de los días", week: "de las semanas", month: "de los meses" }[view.gran]} con manejo</span>`} />
            <${Kpi} label=${{ day: "Último día completo", week: "Última semana completa", month: "Último mes completo" }[view.gran]} value=${lastFull ? n0(lastFull.km) : "–"} unit="km" sub=${lastFull ? html`<span>${lastFull.label}</span>` : null} />`
          : html`<${Kpi} label="Ralentí" value=${n1(r.idleH)} unit="h" sub=${GI.fmtPct(r.idlePct) + " del tiempo"} />
            <${Kpi} label="Litros en ralentí" value=${n0(r.idleL)} unit="L" />`}
      </div>
      <div className="grid-2">
        <div><h3>Infracciones cada 100 km</h3><${ChartView} height=${200} config=${withMarks(smallLine(s, "risk", "Riesgo", "pts/100 km", 2))} /></div>
        ${safety
          ? html`<div><h3>Km y horas de manejo</h3><${ChartView} height=${200} config=${withMarks((() => { const c = smallBars(s, "km", "Km", "km");
              c.data.datasets.push({ type: "line", label: "Horas de manejo", data: s.map(x => GI.round(x.dh || 0, 1)), yAxisID: "yH", borderColor: "#00aa00", backgroundColor: "#00aa00", borderDash: [3, 3], pointRadius: 2, tension: 0.3 });
              c.options = { ...c.options, scales: { ...(c.options.scales || {}), yH: { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: "h" } } } };
              return c; })())} /></div>`
          : html`<div><h3>Ralentí</h3><${ChartView} height=${200} config=${smallLine(s, "idlePct", "Ralentí", "% del tiempo", 1)} /></div>`}
        <div><h3>Por categoría</h3><${CatEventsTable} view=${view} rows=${evRows} filter=${id === "_unknown" ? { deviceIds: [...view.ids] } : { driverIds: [id] }} /></div>
        <div><h3>Vehículos que manejó</h3><${DataTable} rows=${vehicles} rowKey=${x => x.name} defaultSort=${{ key: "km", dir: "desc" }} columns=${[
          { key: "name", label: "Vehículo" }, { key: "km", label: "Km", align: "num", fmt: x => n0(x.km) }, { key: "n", label: "Infracciones", align: "num" }]} /></div>
      </div>
      ${safety ? html`<${DriverFatigue} view=${view} id=${id} onFatigue=${onFatigue} />` : null}
    <//>`;
  }

  Object.assign(GI, { MapTab, SummaryTab, FuelTab, SafetyTab, DriversTab, RoutesTab, VehicleDetail, DriverDetail, TrendChart, METRICS, TargetCell });
})(window.GI);
