// Informe de seguridad vial para presentar a la operadora o a la casa matriz: evolución de los últimos
// 3 meses y detalle del mes en foco (el del filtro). Español o inglés; los conductores pueden ir con
// código en lugar de nombre. Se abre en una ventana lista para "Guardar como PDF".
// Si el período cargado en el add-in no cubre los 3 meses, se descargan (solo lectura) y se arma un
// modelo aparte con la misma configuración y los mismos filtros de vehículos y conductores.
(function (GI) {
  "use strict";
  const React = GI.React;
  const { useState } = React;
  const html = GI.html;
  const DAY = 86400000;
  const ctx = () => GI._ctx || {};
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // ---------- textos ----------
  const T = {
    es: {
      title: "Informe de seguridad vial", preparedFor: "Preparado para", fleet: "Base", period: "Período", focus: "Mes en foco",
      exec: "Resumen ejecutivo", inNumbers: "en números", trend: "Evolución de los últimos 3 meses", byType: "Evolución por tipo de infracción",
      per100: "cada 100 km", per10h: "cada 10 h de manejo", km: "Km recorridos", hours: "Horas de manejo", drivers: "Conductores activos", vehicles: "vehículos",
      collisions: "Colisiones y casi colisiones detectadas", rate100: "Infracciones cada 100 km", rate10: "Infracciones cada 10 h", graves: "Excesos de velocidad graves",
      fatigue: "Jornadas con índice de fatiga alto", fatEv: "Fatiga detectada por cámara GO Focus", fatEv100: "Fatiga detectada por GO Focus cada 100 km",
      ctxLim: "Jornadas fuera de los límites de jornada y descanso (contexto)", seatbelt: "Cinturón (eventos)", phone: "Uso de celular (cada 100 km)", infr: "Infracciones",
      indicator: "Indicador", variation: "Variación", vsPrev: "vs mes anterior", concentration: "Dónde se concentra el riesgo",
      golden: "Reglas de Oro de manejo (IOGP 365)", rule: "Regla", trendW: "Tendencia", better: "Mejora", worse: "Empeora", same: "Estable", noData: "Sin datos",
      gSeat: "Uso del cinturón", gPhone: "Sin celular al manejar", gSpeed: "Respetar la velocidad", gFat: "Descansado y alerta",
      events: "Eventos", per100s: "Eventos cada 100 km", speedPer100: "Excesos cada 100 km", fatShare: "Jornadas con índice de fatiga alto",
      focusDetail: "detalle y acciones", actions: "Acciones del área de seguridad y su resultado", action: "Acción", date: "Fecha", result: "Resultado (30 días antes vs después)",
      measuring: "En medición", coaching: "Coaching individual", coachRes: (a, b, c, d) => a + " medidos: " + b + " mejoraron, " + c + " igual, " + d + " empeoraron",
      noActions: "No hay hitos ni coachings registrados en el add-in para estos meses.", follow: "Conductores a seguir", driver: "Conductor", main: "Principal", status: "Estado",
      st: { asignado: "Coaching asignado", hecho: "Coaching hecho", reinc: "Reincidente", none: "Sin acción" },
      recog: "Reconocimiento", recogTxt: (n, z) => "<b>" + n + " conductores</b> manejaron más km que la mitad de la flota con un índice de riesgo menor al promedio." + (z ? " " + z + " de ellos sin ninguna infracción en los 3 meses." : ""),
      method: "Metodología",
      methodTxt: "Infracciones según las reglas configuradas en MyGeotab, ponderadas por gravedad. Km y horas de manejo de los viajes registrados por el dispositivo GO (horas = vehículo en movimiento, sin ralentí). Tasas normalizadas por exposición (IOGP 365, sección 3.2: km como medida principal). Fatiga: solo se consideran indicadores de fatiga el índice de fatiga alto (estimación del add-in según horas de trabajo, de descanso y horario) y la fatiga detectada por las cámaras GO Focus (regla Driver Fatigue). Los bostezos (GO Focus o Surfsight) no implican fatiga y no se cuentan. Los excesos a los límites de jornada y descanso (descanso corto, jornada o manejo largo, manejo continuo sin pausa, días seguidos) se informan como contexto: no implican que el conductor haya estado fatigado. Las colisiones son las detectadas por los dispositivos (no reemplazan el registro de incidentes).",
      partial: "mes en curso, hasta", included: "Infracciones incluidas", allCats: "todas las categorías de riesgo", source: "Fuente: MyGeotab · Elaborado por Ingeniero Jorge Cesetti SRL con Insights by Cesetti", page: "Página", of: "de",
      concTxt: (n, p, s, n0) => "<b>" + n + " conductores (" + p + "% de la flota)</b> generan el <b>" + s + "%</b> del riesgo del mes en foco" + (n0 != null ? " (en el primer mes del período eran " + n0 + ")." : "."),
      coachedTop: (a, b) => a + " de los " + b + " tienen coaching asignado o hecho.",
      curve: "conductores, de menor a mayor riesgo →", cum: "% del riesgo acumulado",
      execUp: "La flota mejoró en los últimos 3 meses.", execDown: "La flota empeoró en los últimos 3 meses.", execFlat: "La flota se mantuvo estable en los últimos 3 meses.",
      execBody: (exp, r0, r1, ch) => "Con " + exp + " de exposición (km), las infracciones cada 100 km pasaron de " + r0 + " a " + r1 + " (" + ch + ").",
      expMore: p => "un " + p + "% más", expLess: p => "un " + p + "% menos", expSame: "la misma",
      bestCat: (c, p) => " La mayor mejora fue en " + c + " (" + p + ").", attention: (c, p) => " Punto de atención: " + c + " (" + p + ").",
      coachLine: (a, b) => " " + a + " de " + b + " conductores con coaching medido redujeron su índice de riesgo.",
      print: "Para guardarlo como PDF elegí \"Guardar como PDF\" en la ventana de impresión.", printBtn: "Imprimir / Guardar PDF",
      code: "Conductor", months: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
      short: ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"],
      cats: null,
    },
    en: {
      title: "Road safety report", preparedFor: "Prepared for", fleet: "Database", period: "Period", focus: "Month in focus",
      exec: "Executive summary", inNumbers: "at a glance", trend: "Last 3 months", byType: "Trend by violation type",
      per100: "per 100 km", per10h: "per 10 driving hours", km: "Distance driven (km)", hours: "Driving hours", drivers: "Active drivers", vehicles: "vehicles",
      collisions: "Detected collisions and near misses", rate100: "Violations per 100 km", rate10: "Violations per 10 h", graves: "Severe speeding events",
      fatigue: "Shifts with high fatigue index", fatEv: "Fatigue detected by GO Focus camera", fatEv100: "GO Focus fatigue detections per 100 km",
      ctxLim: "Shifts outside working and rest limits (context)", seatbelt: "Seatbelt (events)", phone: "Phone use (per 100 km)", infr: "Violations",
      indicator: "Indicator", variation: "Change", vsPrev: "vs previous month", concentration: "Where the risk is concentrated",
      golden: "Life-Saving Rules on driving (IOGP 365)", rule: "Rule", trendW: "Trend", better: "Improving", worse: "Worsening", same: "Stable", noData: "No data",
      gSeat: "I always wear a seatbelt", gPhone: "I do not use phones while driving", gSpeed: "I do not exceed the speed limit", gFat: "I am fit, rested and fully alert",
      events: "Events", per100s: "Events per 100 km", speedPer100: "Speeding per 100 km", fatShare: "Shifts with high fatigue index",
      focusDetail: "details and actions", actions: "Safety actions and their result", action: "Action", date: "Date", result: "Result (30 days before vs after)",
      measuring: "Being measured", coaching: "Individual coaching", coachRes: (a, b, c, d) => a + " measured: " + b + " improved, " + c + " unchanged, " + d + " worsened",
      noActions: "No milestones or coaching sessions recorded in the add-in for these months.", follow: "Drivers to follow up", driver: "Driver", main: "Main issue", status: "Status",
      st: { asignado: "Coaching assigned", hecho: "Coaching done", reinc: "Repeat offender", none: "No action yet" },
      recog: "Recognition", recogTxt: (n, z) => "<b>" + n + " drivers</b> drove more km than half of the fleet with a risk index below average." + (z ? " " + z + " of them had no violations in the 3 months." : ""),
      method: "Methodology",
      methodTxt: "Violations according to the rules configured in MyGeotab, weighted by severity. Distance and driving hours from the trips recorded by the GO device (hours = vehicle moving, idling excluded). Rates normalised by exposure (IOGP 365, section 3.2: km as the main normaliser). Fatigue: only the high fatigue index (the add-in's estimate based on working hours, rest and time of day) and fatigue detected by GO Focus cameras (Driver Fatigue rule) are treated as fatigue indicators. Yawning (GO Focus or Surfsight) does not imply fatigue and is not counted. Exceeding working and rest limits (short rest, long shift or driving, continuous driving without a break, consecutive days) is reported as context: it does not mean the driver was fatigued. Collisions are those detected by the devices (they do not replace the incident register).",
      partial: "month to date, up to", included: "Violations included", allCats: "all risk categories", source: "Source: MyGeotab · Prepared by Ingeniero Jorge Cesetti SRL with Insights by Cesetti", page: "Page", of: "of",
      concTxt: (n, p, s, n0) => "<b>" + n + " drivers (" + p + "% of the fleet)</b> account for <b>" + s + "%</b> of the risk in the month in focus" + (n0 != null ? " (" + n0 + " in the first month of the period)." : "."),
      coachedTop: (a, b) => a + " of the " + b + " have coaching assigned or done.",
      curve: "drivers, from lowest to highest risk →", cum: "% of cumulative risk",
      execUp: "The fleet improved over the last 3 months.", execDown: "The fleet worsened over the last 3 months.", execFlat: "The fleet remained stable over the last 3 months.",
      execBody: (exp, r0, r1, ch) => "With " + exp + " exposure (km), violations per 100 km went from " + r0 + " to " + r1 + " (" + ch + ").",
      expMore: p => p + "% more", expLess: p => p + "% less", expSame: "the same",
      bestCat: (c, p) => " The largest improvement was in " + c + " (" + p + ").", attention: (c, p) => " Point of attention: " + c + " (" + p + ").",
      coachLine: (a, b) => " " + a + " of " + b + " drivers with measured coaching reduced their risk index.",
      print: "To save it as PDF choose \"Save as PDF\" in the print dialog.", printBtn: "Print / Save PDF",
      code: "Driver", months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
      short: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
      cats: { velocidad: "Speeding", cinturon: "Seatbelt", telefono: "Phone use", distraccion: "Distraction", frenado_brusco: "Harsh braking", aceleracion_brusca: "Harsh acceleration",
        giro_brusco: "Harsh cornering", colision: "Collision / near miss", distancia: "Following distance", fatiga: "Fatigue / yawning", salida_carril: "Lane departure",
        fumar_comer: "Smoking / eating", reversa: "Reversing", camara: "Camera obstructed" },
    },
  };
  const catName = (L, k) => (T[L].cats && T[L].cats[k]) || ((GI.CATEGORY_BY_KEY || {})[k] || { label: k }).label;

  // ---------- meses ----------
  const mkOf = t => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); };
  const mkAdd = (mk, n) => { const [y, m] = mk.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return mkOf(d.getTime()); };
  const mkStart = mk => { const [y, m] = mk.split("-").map(Number); return new Date(y, m - 1, 1); };
  const mkEnd = mk => { const [y, m] = mk.split("-").map(Number); return new Date(y, m, 0); };
  const mkLabel = (L, mk, short) => { const [y, m] = mk.split("-").map(Number); return short ? T[L].short[m - 1] + " " + String(y).slice(2) : T[L].months[m - 1] + " " + y; };
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

  // ---------- datos ----------
  // cats: categorías elegidas en "Evolución de las infracciones" (null = todas). Infracciones, puntos y
  // tasas se calculan solo con esas categorías.
  function computeData(model, ids, driverOk, focus, milestones, coaches, cats) {
    const catOk = k => !cats || cats.has(k);
    const FR = GI.fatigueRules ? GI.fatigueRules(model.settings) : new Set(["RuleDriverFatigueId"]);
    const months = [mkAdd(focus, -2), mkAdd(focus, -1), focus];
    const lastKey = model.dayKeys[model.dayKeys.length - 1];
    const today = GI.dayKey(Date.now());
    const M = months.map(mk => ({ mk, km: 0, dh: 0, n: 0, w: 0, ev: {}, drivers: new Set(), vehicles: new Set(), graves: 0, gf: 0, shifts: 0, fatShifts: 0, ctxShifts: 0,
      partial: GI.dayKey(mkEnd(mk)) > lastKey || GI.dayKey(mkEnd(mk)) >= today, until: null }));
    const idx = new Map(months.map((mk, i) => [mk, i]));
    for (const dev of ids) {
      for (const [dk, c] of model.dd.get(dev) || []) {
        const i = idx.get(dk.slice(0, 7)); if (i == null) continue;
        const x = M[i];
        x.km += c.km || 0; x.dh += c.dh || 0;
        if (!cats) { x.n += c.n || 0; x.w += c.w || 0; }
        for (const k in c.ev || {}) { if (!catOk(k)) continue; x.ev[k] = (x.ev[k] || 0) + c.ev[k]; if (cats) x.n += c.ev[k]; }
        if (c.km > 0) x.vehicles.add(dev);
        if (!x.until || dk > x.until) x.until = dk;
      }
    }
    // por conductor y mes
    const drv = new Map();
    for (const [d, cells] of model.drvCells) {
      if (d !== "_unknown" && driverOk && !driverOk(d)) continue;
      for (const [ck, c] of cells) {
        const [dev, dk] = ck.split("|");
        if (!ids.has(dev)) continue;
        const i = idx.get(dk.slice(0, 7)); if (i == null) continue;
        if (!drv.has(d)) drv.set(d, months.map(() => ({ km: 0, dh: 0, n: 0, w: 0, ev: {} })));
        const x = drv.get(d)[i];
        x.km += c.km || 0; x.dh += c.dh || 0;
        if (!cats) { x.n += c.n || 0; x.w += c.w || 0; }
        for (const k in c.ev || {}) { if (!catOk(k)) continue; x.ev[k] = (x.ev[k] || 0) + c.ev[k]; if (cats) x.n += c.ev[k]; }
        if (d !== "_unknown" && c.km > 0) M[i].drivers.add(d);
      }
    }
    for (const e of model.events) {
      if (!ids.has(e.d)) continue;
      const i = idx.get(String(e.dk || "").slice(0, 7)); if (i == null) continue;
      if (e.cat === "velocidad" && e.sev === "grave" && catOk("velocidad")) M[i].graves++;
      if (e.cat === "fatiga" && FR.has(e.rule)) M[i].gf++;
      // puntos de riesgo solo de las categorías elegidas (con la gravedad de cada evento)
      if (cats && cats.has(e.cat) && e.w > 0) {
        M[i].w += e.w;
        const d = e.drv || "_unknown";
        if ((d === "_unknown" || !driverOk || driverOk(d)) && drv.has(d)) drv.get(d)[i].w += e.w;
      }
    }
    // jornadas con índice de fatiga alto (fatiga) y fuera de los límites de jornada y descanso (contexto)
    try {
      const sh = GI.buildShifts ? GI.buildShifts(model, ids, driverOk, {}).shifts : [];
      // Fatiga = índice de fatiga alto. Los límites de jornada y descanso son contexto (no implican fatiga).
      const LIM = new Set(["larga", "manejo", "continuo", "descanso", "seguidos", "manejo24", "semana", "corte"]);
      for (const j of sh) {
        const i = idx.get(String(j.dk || "").slice(0, 7)); if (i == null) continue;
        const sg = j.signals || [];
        M[i].shifts++;
        if (sg.some(x => x.key === "indice")) M[i].fatShifts++;
        if (sg.some(x => LIM.has(x.key))) M[i].ctxShifts++;
      }
    } catch (e) { console.warn("[Insights] informe: fatiga", e); }
    for (const x of M) {
      x.rate = x.km > 0 ? (x.n / x.km) * 100 : null; x.rateH = x.dh > 0 ? (x.n / x.dh) * 10 : null; x.risk = x.km > 0 ? (x.w / x.km) * 100 : null;
      x.fatPct = x.shifts ? (x.fatShifts / x.shifts) * 100 : null;
      x.ctxPct = x.shifts ? (x.ctxShifts / x.shifts) * 100 : null;
      x.nDrivers = x.drivers.size; x.nVehicles = x.vehicles.size;
    }
    // Pareto del mes en foco y del primero
    const paretoOf = i => {
      const rows = [...drv.entries()].filter(([d]) => d !== "_unknown").map(([d, a]) => ({ id: d, w: a[i].w, km: a[i].km }));
      return GI.pareto ? GI.pareto(rows, rows.filter(r => r.km > 0).length) : null;
    };
    const P2 = paretoOf(2), P0 = paretoOf(0);
    // conductores a seguir: mayor índice en el mes en foco (con km suficientes)
    const minKm = (model.settings.drivers || {}).min_km_ranking || 100;
    const endFocus = Math.min(mkEnd(focus).getTime() + DAY - 1, Date.now());
    let reinc = new Set();
    try { const R = GI.recidivism(model, ids, driverOk, endFocus, 30, 3); reinc = new Set((R.rows || []).map(r => r.drv)); } catch (e) { /* sin reincidencia */ }
    const lastCoach = d => (coaches || []).filter(c => c.drv === d && c.status !== "cancelado").sort((a, b) => (+new Date(b.at || b.created || 0)) - (+new Date(a.at || a.created || 0)))[0];
    const focusRows = [...drv.entries()].filter(([d, a]) => d !== "_unknown" && a[2].km >= minKm).map(([d, a]) => {
      const x = a[2]; const top = Object.entries(x.ev).sort((p, q) => q[1] - p[1])[0];
      const lc = lastCoach(d);
      return { id: d, km: x.km, dh: x.dh, n: x.n, risk: (x.w / x.km) * 100, top: top ? top[0] : null,
        status: lc ? (lc.status === "hecho" ? "hecho" : "asignado") : reinc.has(d) ? "reinc" : "none" };
    });
    const follow = focusRows.filter(r => r.n > 0).sort((a, b) => b.risk - a.risk).slice(0, 8);
    // reconocimiento: más km que la mediana y riesgo menor al promedio de la flota en el mes en foco
    const kms = focusRows.map(r => r.km).sort((a, b) => a - b), medKm = kms.length ? kms[Math.floor(kms.length / 2)] : 0;
    const avg = M[2].risk;
    const recog = focusRows.filter(r => r.km >= medKm && avg != null && r.risk < avg);
    const zero = recog.filter(r => drv.get(r.id).every(m => m.n === 0)).length;
    // acciones: hitos del período (resultado 30 días antes y después) + coaching medido
    const rateBetween = (a, b) => {
      let km = 0, n = 0; const ka = GI.dayKey(a), kb = GI.dayKey(b);
      for (const dev of ids) for (const [dk, c] of model.dd.get(dev) || []) if (dk >= ka && dk < kb) { km += c.km || 0; n += cats ? GI.sum([...cats], k => (c.ev || {})[k] || 0) : c.n || 0; }
      return km > 0 ? (n / km) * 100 : null;
    };
    const from = mkStart(months[0]).getTime();
    const acts = (milestones || []).filter(m => m.date && Date.parse(m.date) >= from - 30 * DAY && Date.parse(m.date) <= endFocus).sort((a, b) => String(a.date).localeCompare(String(b.date))).map(m => {
      const t = new Date(m.date + "T00:00:00").getTime();
      const done = t + 30 * DAY <= Math.min(Date.now(), new Date(lastKey + "T23:59:59").getTime());
      const r0 = rateBetween(t - 30 * DAY, t), r1 = done ? rateBetween(t, t + 30 * DAY) : null;
      return { date: m.date, title: m.title, ch: r0 && r1 != null ? ((r1 - r0) / r0) * 100 : null, measuring: !done };
    });
    let coach = null;
    try {
      const recs = (coaches || []).filter(c => c.status === "hecho" && c.at && Date.parse(c.at) >= from - 30 * DAY && Date.parse(c.at) <= endFocus);
      const res = recs.map(c => GI.coachResult(model, ids, c, new Date(model.dayKeys[0] + "T00:00:00").getTime(), new Date(lastKey + "T23:59:59").getTime())).filter(r => /^(mejoro|empeoro|igual)$/.test(r.verdict));
      coach = { total: (coaches || []).filter(c => c.status !== "cancelado" && Date.parse(c.at || c.created || 0) >= from).length, measured: res.length,
        better: res.filter(r => r.verdict === "mejoro").length, same: res.filter(r => r.verdict === "igual").length, worse: res.filter(r => r.verdict === "empeoro").length };
    } catch (e) { coach = null; }
    const coachedTop = P2 ? P2.top.filter(r => lastCoach(r.id)).length : 0;
    return { months, M, P2, P0, follow, recog: recog.length, zero, acts, coach, coachedTop, focus, cats: cats ? [...cats] : null };
  }

  // ---------- gráficos en SVG (el informe se abre en otra ventana, sin librerías) ----------
  function svgTrend(L, D) {
    const W = 640, H = 190, pl = 46, pr = 46, pt = 12, pb = 40, iw = W - pl - pr, ih = H - pt - pb;
    const r = D.M.map(x => x.rate || 0), maxR = Math.max(...r, 0.01) * 1.2;
    const base = D.M.find(x => x.km > 0) || D.M[0];
    const ix = (v, b) => (b > 0 ? (v / b) * 100 : null);
    const kmI = D.M.map(x => ix(x.km, base.km)), hI = D.M.map(x => ix(x.dh, base.dh));
    const vals = [...kmI, ...hI].filter(v => v != null);
    const lo = Math.min(90, ...vals) - 5, hi = Math.max(110, ...vals) + 5;
    const bw = iw / 3;
    const y = v => pt + ih - (v / maxR) * ih, y2 = v => pt + ih - ((v - lo) / (hi - lo)) * ih, cx = i => pl + bw * i + bw / 2;
    const line = (arr, col, dash) => { const p = arr.map((v, i) => (v == null ? null : cx(i) + "," + y2(v))).filter(Boolean); return `<polyline points="${p.join(" ")}" fill="none" stroke="${col}" stroke-width="2.2" stroke-dasharray="${dash}"/>` + arr.map((v, i) => (v == null ? "" : `<circle cx="${cx(i)}" cy="${y2(v)}" r="3" fill="${col}"/>`)).join(""); };
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Roboto,Arial" font-size="10" fill="#3c5164">`;
    for (let k = 0; k <= 4; k++) { const v = (maxR / 4) * k; s += `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" stroke="#e4e8ee"/><text x="${pl - 6}" y="${y(v) + 3}" text-anchor="end">${GI.fmtNum(v, 2)}</text>`; }
    D.M.forEach((x, i) => { s += `<rect x="${cx(i) - bw * 0.3}" y="${y(x.rate || 0)}" width="${bw * 0.6}" height="${pt + ih - y(x.rate || 0)}" fill="${x.partial ? "#99c9ed" : "#0078d3"}"/><text x="${cx(i)}" y="${H - pb + 14}" text-anchor="middle">${esc(mkLabel(L, x.mk, true))}${x.partial ? " *" : ""}</text>`; });
    for (const v of [lo, (lo + hi) / 2, hi]) s += `<text x="${W - pr + 6}" y="${y2(v) + 3}">${GI.fmtNum(v, 0)}</text>`;
    s += line(kmI, "#25477b", "6 4") + line(hI, "#00aa00", "2 3");
    s += `<g transform="translate(${pl},${H - 10})"><rect width="10" height="8" y="-7" fill="#0078d3"/><text x="14">${esc(T[L].rate100)}</text>
      <line x1="200" x2="222" y1="-3" y2="-3" stroke="#25477b" stroke-width="2.2" stroke-dasharray="6 4"/><text x="226">${esc(T[L].km)} (${esc(mkLabel(L, base.mk, true))} = 100)</text>
      <line x1="400" x2="422" y1="-3" y2="-3" stroke="#00aa00" stroke-width="2.2" stroke-dasharray="2 3"/><text x="426">${esc(T[L].hours)} (= 100)</text></g></svg>`;
    return s;
  }
  function svgCats(L, D, cats) {
    const W = 640, H = 200, pl = 46, pr = 150, pt = 10, pb = 26, iw = W - pl - pr, ih = H - pt - pb;
    const colors = ["#0078d3", "#fe5a3f", "#25477b", "#f9ba00", "#00aeff", "#00aa00", "#66788c", "#edbbb2"];
    const per = (x, k) => (x.km > 0 ? ((x.ev[k] || 0) / x.km) * 100 : 0);
    const max = Math.max(0.01, ...D.M.flatMap(x => cats.map(k => per(x, k)))) * 1.15;
    const gw = iw / 3, bw = (gw * 0.8) / cats.length;
    const y = v => pt + ih - (v / max) * ih;
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Roboto,Arial" font-size="10" fill="#3c5164">`;
    for (let k = 0; k <= 4; k++) { const v = (max / 4) * k; s += `<line x1="${pl}" x2="${pl + iw}" y1="${y(v)}" y2="${y(v)}" stroke="#e4e8ee"/><text x="${pl - 6}" y="${y(v) + 3}" text-anchor="end">${GI.fmtNum(v, 2)}</text>`; }
    D.M.forEach((x, i) => {
      cats.forEach((k, j) => { const v = per(x, k), X = pl + gw * i + gw * 0.1 + bw * j; s += `<rect x="${X}" y="${y(v)}" width="${bw - 2}" height="${pt + ih - y(v)}" fill="${colors[j % colors.length]}"/>`; });
      s += `<text x="${pl + gw * i + gw / 2}" y="${H - 8}" text-anchor="middle">${esc(mkLabel(L, x.mk, true))}${x.partial ? " *" : ""}</text>`;
    });
    cats.forEach((k, j) => { s += `<rect x="${W - pr + 14}" y="${pt + 6 + j * 16}" width="10" height="10" fill="${colors[j % colors.length]}"/><text x="${W - pr + 28}" y="${pt + 15 + j * 16}">${esc(catName(L, k))}</text>`; });
    return s + "</svg>";
  }
  function svgPareto(L, P) {
    const W = 300, H = 170, pl = 36, pr = 8, pt = 8, pb = 30, iw = W - pl - pr, ih = H - pt - pb;
    const zeros = Math.max(0, P.pop - P.curve.length), N = Math.max(1, P.pop);
    let acc = 0; const pts = [];
    for (let i = 0; i < zeros; i++) pts.push(0);
    for (const r of [...P.curve].reverse()) { acc += r.share; pts.push(Math.min(100, acc)); }
    const x = i => pl + (i / Math.max(1, N - 1)) * iw, y = v => pt + ih - (v / 100) * ih;
    const cut = N - P.n50;
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Roboto,Arial" font-size="9" fill="#3c5164">`;
    s += `<rect x="${x(cut)}" y="${pt}" width="${pl + iw - x(cut)}" height="${ih}" fill="#fe5a3f" opacity="0.10"/>`;
    for (const v of [0, 50, 100]) s += `<line x1="${pl}" x2="${pl + iw}" y1="${y(v)}" y2="${y(v)}" stroke="#e4e8ee"/><text x="${pl - 4}" y="${y(v) + 3}" text-anchor="end">${v}%</text>`;
    s += `<polyline points="${pts.map((v, i) => x(i) + "," + y(v)).join(" ")}" fill="none" stroke="#0078d3" stroke-width="2"/>`;
    s += `<line x1="${pl}" y1="${y(0)}" x2="${pl + iw}" y2="${y(100)}" stroke="#b3bcc7" stroke-dasharray="4 4"/>`;
    s += `<text x="${pl + iw / 2}" y="${H - 6}" text-anchor="middle">${esc(T[L].curve)}</text></svg>`;
    return s;
  }

  // ---------- HTML del informe ----------
  function reportHtml(D, o) {
    const L = o.lang, t = T[L], M = D.M, f = M[2], p = M[1];
    const nf = (v, d) => (v == null ? "–" : GI.fmtNum(v, d || 0));
    const chg = (a, b) => (a && b != null ? ((b - a) / a) * 100 : null);
    const pctTxt = v => (v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + GI.fmtNum(Math.abs(v), 0) + "%");
    const tone = (v, goodDown) => (v == null || goodDown == null || Math.abs(v) < 3 ? "" : (v < 0) === !!goodDown ? "good" : "bad");
    const fromM = M.find(x => !x.partial && x.km > 0) || M[0], toM = [...M].reverse().find(x => !x.partial && x.km > 0) || M[2];
    const rCh = chg(fromM.rate, toM.rate), kmCh = chg(fromM.km, toM.km);
    // resumen automático
    const catKeys = [...new Set(M.flatMap(x => Object.keys(x.ev)))].filter(k => (GI.CATEGORY_BY_KEY[k] || {}).kind === "riesgo");
    const catCh = catKeys.map(k => ({ k, a: fromM.km ? ((fromM.ev[k] || 0) / fromM.km) * 100 : null, b: toM.km ? ((toM.ev[k] || 0) / toM.km) * 100 : null }))
      .map(x => ({ ...x, ch: chg(x.a, x.b), vol: (fromM.ev[x.k] || 0) + (toM.ev[x.k] || 0) })).filter(x => x.ch != null && x.vol >= 10);
    const best = catCh.slice().sort((a, b) => a.ch - b.ch)[0], worst = catCh.slice().sort((a, b) => b.ch - a.ch)[0];
    const head = rCh == null ? t.execFlat : rCh <= -5 ? t.execUp : rCh >= 5 ? t.execDown : t.execFlat;
    const exp = kmCh == null || Math.abs(kmCh) < 2 ? t.expSame : kmCh > 0 ? t.expMore(GI.fmtNum(kmCh, 0)) : t.expLess(GI.fmtNum(-kmCh, 0));
    let body = fromM !== toM ? t.execBody(exp, nf(fromM.rate, 2), nf(toM.rate, 2), pctTxt(rCh)) : "";
    if (best && best.ch <= -10) body += t.bestCat(catName(L, best.k).toLowerCase(), pctTxt(best.ch));
    if (worst && worst.ch >= -2) body += t.attention(catName(L, worst.k).toLowerCase(), worst.ch > 2 ? pctTxt(worst.ch) : t.same.toLowerCase());
    if (D.coach && D.coach.measured) body += t.coachLine(D.coach.better, D.coach.measured);
    const vtone = rCh == null ? "" : rCh <= -5 ? "good" : rCh >= 5 ? "bad" : "";
    const name = (id, i) => (o.codes ? t.code + " " + String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : "") : esc(D.names(id)));
    const kpi = (label, value, sub, tn) => `<div class="k ${tn || ""}"><span>${esc(label)}</span><b>${value}</b><small>${sub || ""}</small></div>`;
    const subV = (a, b, goodDown) => (f.partial ? "" : sub(a, b, goodDown));
    const sub = (a, b, goodDown) => { const c = chg(a, b); return c == null ? "" : `<em class="${tone(c, goodDown)}">${c < 0 ? "▼" : c > 0 ? "▲" : "="} ${GI.fmtNum(Math.abs(c), 0)}%</em> ${esc(t.vsPrev)}`; };
    const mLab = x => esc(mkLabel(L, x.mk)) + (x.partial ? ` <small>(${esc(t.partial)} ${x.until ? new Date(x.until + "T00:00:00").toLocaleDateString(L === "en" ? "en-GB" : "es-AR") : ""})</small>` : "");
    const row = (label, fn, d, goodDown, unit, volume) => {
      const v = M.map(fn), c = volume && M[2].partial ? null : chg(v[0] || null, v[2]);
      return `<tr><td>${esc(label)}</td>${v.map(x => `<td class="n">${x == null ? "–" : GI.fmtNum(x, d) + (unit || "")}</td>`).join("")}<td class="n ${goodDown == null ? "" : tone(c, goodDown)}">${pctTxt(c)}</td></tr>`;
    };
    const cats = catKeys.map(k => ({ k, n: M.reduce((s, x) => s + (x.ev[k] || 0), 0) })).sort((a, b) => b.n - a.n).slice(0, 6).map(x => x.k);
    const golden = (label, ind, fn, d, unit) => {
      const v = M.map(fn), c = chg(v[0], v[2]);
      const tr = v[0] == null && v[2] == null ? t.noData : c == null || Math.abs(c) < 5 ? t.same : c < 0 ? t.better : t.worse;
      return `<tr><td>${esc(label)}</td><td>${esc(ind)}</td>${v.map(x => `<td class="n">${x == null ? "–" : GI.fmtNum(x, d) + (unit || "")}</td>`).join("")}<td class="${tr === t.better ? "good" : tr === t.worse ? "bad" : ""}">${esc(tr)}</td></tr>`;
    };
    const per100 = (x, k) => (x.km > 0 ? ((x.ev[k] || 0) / x.km) * 100 : null);
    const pages = 3;
    const pageHead = (title, subtitle) => `<div class="hd"><div><div class="t">${title}</div><div class="s">${subtitle}</div></div><div class="brand">Insights <span>by Cesetti</span></div></div>`;
    const foot = n => `<div class="ft"><span>${esc(t.source)}</span><span>${esc(t.page)} ${n} ${esc(t.of)} ${pages}</span></div>`;
    const P = D.P2;
    return `<!doctype html><html lang="${L}"><head><meta charset="utf-8"><title>${esc(t.title)} · ${esc(mkLabel(L, D.focus))}</title>
<style>
@page { size: A4; margin: 0; }
@font-face { font-family: Roboto; font-weight: 400; src: url("${o.fontBase}roboto-latin-400-normal.woff2") format("woff2"); }
@font-face { font-family: Roboto; font-weight: 500; src: url("${o.fontBase}roboto-latin-500-normal.woff2") format("woff2"); }
@font-face { font-family: Roboto; font-weight: 700; src: url("${o.fontBase}roboto-latin-700-normal.woff2") format("woff2"); }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; background: #8a96a3; font-family: Roboto, Arial, sans-serif; color: #3c5164; font-size: 11px; }
.page { width: 210mm; height: 297mm; padding: 15mm 15mm 14mm; background: #fff; margin: 8mm auto; position: relative; overflow: hidden; page-break-after: always; }
.page:last-of-type { page-break-after: auto; }
.hd { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #25477b; padding-bottom: 8px; margin-bottom: 10px; }
.hd .t { font-size: 19px; font-weight: 700; color: #25477b; } .hd .s { font-size: 11.5px; margin-top: 2px; }
.brand { font-weight: 700; color: #25477b; font-size: 13px; white-space: nowrap; } .brand span { color: #0078d3; font-weight: 400; }
h3 { font-size: 13px; color: #0078d3; font-weight: 500; margin: 14px 0 6px; }
.ks { display: grid; grid-template-columns: repeat(4, 1fr); gap: 7px; }
.k { border: 1px solid #d1d6dd; border-radius: 6px; padding: 7px 9px; display: flex; flex-direction: column; }
.k span { font-size: 9.5px; color: #5b6d80; } .k b { font-size: 18px; color: #25477b; } .k small { font-size: 9.5px; } .k em { font-style: normal; }
.good { color: #1d6b1d; } .bad { color: #a3301b; }
.verdict { border-left: 4px solid #66788c; background: #eff2f7; padding: 9px 12px; border-radius: 4px; font-size: 11.5px; line-height: 1.5; }
.verdict.good { border-color: #00aa00; background: #e3f4e3; color: #3c5164; } .verdict.bad { border-color: #fe5a3f; background: #ffe8e3; color: #3c5164; }
.box { background: #fff5d6; border-left: 4px solid #f9ba00; padding: 8px 12px; border-radius: 4px; font-size: 10.5px; line-height: 1.5; }
table { width: 100%; border-collapse: collapse; font-size: 10.5px; } th { text-align: left; font-weight: 500; color: #5b6d80; font-size: 9.5px; padding: 5px; border-bottom: 1px solid #b3bcc7; }
td { padding: 5px; border-bottom: 1px solid #e4e8ee; } .n { text-align: right; white-space: nowrap; }
.two { display: grid; grid-template-columns: 300px 1fr; gap: 14px; align-items: center; }
.ft { position: absolute; bottom: 8mm; left: 15mm; right: 15mm; font-size: 8.5px; color: #8a97a6; display: flex; justify-content: space-between; border-top: 1px solid #e4e8ee; padding-top: 4px; }
.np { text-align: center; padding: 10px; font-size: 12px; color: #fff; } .np button { font: inherit; padding: 6px 14px; margin-left: 8px; }
@media print { body { background: #fff; } .page { margin: 0; } .np { display: none; } }
</style></head><body>
<div class="np">${esc(t.print)} <button onclick="window.print()">${esc(t.printBtn)}</button></div>

<div class="page">
${pageHead(esc(t.title), (o.client ? esc(t.preparedFor) + " <b>" + esc(o.client) + "</b> · " : "") + esc(t.fleet) + " " + esc(o.database) + " · " + esc(t.period) + ": " + esc(mkLabel(L, M[0].mk)) + " – " + esc(mkLabel(L, M[2].mk)) + " · " + esc(t.focus) + ": <b>" + esc(mkLabel(L, D.focus)) + "</b>")}
<p style="margin:-4px 0 6px;font-size:10.5px;color:#5b6d80">${esc(t.included)}: ${D.cats ? D.cats.map(k => esc(catName(L, k))).join(", ") : esc(t.allCats)}.</p>
<h3>${esc(t.exec)}</h3>
<div class="verdict ${vtone}"><b>${esc(head)}</b> ${esc(body)}</div>
<h3>${cap(mLab(f))} · ${esc(t.inNumbers)}</h3>
<div class="ks">
${kpi(t.km, nf(f.km), subV(p.km, f.km))}
${kpi(t.hours, nf(f.dh) + " h", subV(p.dh, f.dh))}
${kpi(t.drivers, nf(f.nDrivers), nf(f.nVehicles) + " " + esc(t.vehicles))}
${kpi(t.collisions, nf(f.ev.colision || 0), subV(p.ev.colision || 0, f.ev.colision || 0, true))}
${kpi(t.rate100, nf(f.rate, 2), sub(p.rate, f.rate, true))}
${kpi(t.rate10, nf(f.rateH, 2), sub(p.rateH, f.rateH, true))}
${kpi(t.graves, nf(f.graves), subV(p.graves, f.graves, true))}
${kpi(t.fatigue, f.fatPct == null ? "–" : nf(f.fatPct, 1) + "%", f.fatPct != null && p.fatPct != null ? `<em class="${tone(f.fatPct - p.fatPct, true)}">${f.fatPct < p.fatPct ? "▼" : f.fatPct > p.fatPct ? "▲" : "="}</em> ${esc(L === "en" ? "from" : "de")} ${nf(p.fatPct, 1)}%` : "")}
</div>
<h3>${esc(t.trend)}</h3>
${svgTrend(L, D)}
<table style="margin-top:6px"><thead><tr><th>${esc(t.indicator)}</th>${M.map(x => `<th class="n">${esc(mkLabel(L, x.mk, true))}${x.partial ? " *" : ""}</th>`).join("")}<th class="n">${esc(t.variation)}</th></tr></thead><tbody>
${row(t.km, x => x.km, 0, null, "", true)}
${row(t.hours, x => x.dh, 0, null, " h", true)}
${row(t.rate100, x => x.rate, 2, true)}
${row(t.rate10, x => x.rateH, 2, true)}
${!D.cats || D.cats.includes("velocidad") ? row(t.graves, x => x.graves, 0, true, "", true) : ""}
${!D.cats || D.cats.includes("cinturon") ? row(t.seatbelt, x => x.ev.cinturon || 0, 0, true, "", true) : ""}
${!D.cats || D.cats.includes("telefono") ? row(t.phone, x => per100(x, "telefono"), 2, true) : ""}
${row(t.fatigue, x => x.fatPct, 1, true, "%")}
${!D.cats || D.cats.includes("fatiga") ? row(t.fatEv, x => x.gf || 0, 0, true, "", true) : ""}
${row(t.ctxLim, x => x.ctxPct, 1, null, "%")}
</tbody></table>
${M.some(x => x.partial) ? `<p style="font-size:9.5px;color:#5b6d80;margin:4px 0 0">* ${esc(t.partial)} ${M.filter(x => x.partial).map(x => x.until ? new Date(x.until + "T00:00:00").toLocaleDateString(L === "en" ? "en-GB" : "es-AR") : "").join(", ")}</p>` : ""}
${foot(1)}
</div>

<div class="page">
${pageHead(esc(t.byType), esc(mkLabel(L, M[0].mk)) + " – " + esc(mkLabel(L, M[2].mk)) + " · " + esc(t.per100))}
${cats.length ? svgCats(L, D, cats) : ""}
${P ? `<h3>${esc(t.concentration)}</h3><div class="two">${svgPareto(L, P)}<div><p style="font-size:12px;margin:0 0 6px">${t.concTxt(GI.fmtNum(P.n50, 0), GI.fmtNum(P.pct50, 0), GI.fmtNum(P.share50, 0), D.P0 ? GI.fmtNum(D.P0.n50, 0) : null)}</p>
<p style="margin:0">${esc(t.coachedTop(D.coachedTop, P.top.length))}</p></div></div>` : ""}
<h3>${esc(t.golden)}</h3>
<table><thead><tr><th>${esc(t.rule)}</th><th>${esc(t.indicator)}</th>${M.map(x => `<th class="n">${esc(mkLabel(L, x.mk, true))}</th>`).join("")}<th>${esc(t.trendW)}</th></tr></thead><tbody>
${!D.cats || D.cats.includes("cinturon") ? golden(t.gSeat, t.events, x => x.ev.cinturon || 0, 0) : ""}
${!D.cats || D.cats.includes("telefono") ? golden(t.gPhone, t.per100s, x => per100(x, "telefono"), 2) : ""}
${!D.cats || D.cats.includes("velocidad") ? golden(t.gSpeed, t.speedPer100, x => per100(x, "velocidad"), 2) : ""}
${golden(t.gFat, t.fatShare, x => x.fatPct, 1, "%")}
${!D.cats || D.cats.includes("fatiga") ? golden(t.gFat, t.fatEv100, x => (x.km > 0 ? (x.gf / x.km) * 100 : null), 2) : ""}
</tbody></table>
${foot(2)}
</div>

<div class="page">
${pageHead(esc(cap(mkLabel(L, D.focus))) + ": " + esc(t.focusDetail), esc(t.focus))}
<h3>${esc(t.actions)}</h3>
${D.acts.length || (D.coach && D.coach.total) ? `<table><thead><tr><th>${esc(t.action)}</th><th>${esc(t.date)}</th><th>${esc(t.result)}</th></tr></thead><tbody>
${D.acts.map(a => `<tr><td>${esc(a.title)}</td><td>${esc(new Date(a.date + "T00:00:00").toLocaleDateString(L === "en" ? "en-GB" : "es-AR"))}</td><td class="${a.ch == null ? "" : a.ch <= -5 ? "good" : a.ch >= 5 ? "bad" : ""}">${a.measuring ? esc(t.measuring) : a.ch == null ? "–" : esc(t.rate100) + " " + pctTxt(a.ch)}</td></tr>`).join("")}
${D.coach && D.coach.total ? `<tr><td>${esc(t.coaching)} (${D.coach.total})</td><td>${esc(mkLabel(L, M[0].mk, true))} – ${esc(mkLabel(L, M[2].mk, true))}</td><td>${D.coach.measured ? esc(t.coachRes(D.coach.measured, D.coach.better, D.coach.same, D.coach.worse)) : esc(t.measuring)}</td></tr>` : ""}
</tbody></table>` : `<p>${esc(t.noActions)}</p>`}
<h3>${esc(t.follow)}</h3>
<table><thead><tr><th>${esc(t.driver)}</th><th class="n">Km</th><th class="n">${esc(t.hours)}</th><th class="n">${esc(t.infr)}</th><th class="n">${esc(t.per100)}</th><th>${esc(t.main)}</th><th>${esc(t.status)}</th></tr></thead><tbody>
${D.follow.map((r, i) => `<tr><td>${name(r.id, i)}</td><td class="n">${nf(r.km)}</td><td class="n">${nf(r.dh)} h</td><td class="n">${nf(r.n)}</td><td class="n">${nf((r.n / r.km) * 100, 2)}</td><td>${r.top ? esc(catName(L, r.top)) : "–"}</td><td>${esc(t.st[r.status])}</td></tr>`).join("")}
</tbody></table>
<h3>${esc(t.recog)}</h3>
<p style="margin:0;font-size:11.5px">${t.recogTxt(GI.fmtNum(D.recog, 0), D.zero)}</p>
<h3>${esc(t.method)}</h3>
<div class="box">${esc(t.methodTxt)}</div>
${foot(3)}
</div>
</body></html>`;
  }

  // ---------- botón y opciones ----------
  function monthOptions(view) {
    const out = [];
    const now = mkOf(Date.now());
    for (let i = 0; i < 13; i++) out.push(mkAdd(now, -i));
    return out;
  }
  // Mes del final del período del filtro; si es el mes en curso (incompleto), el anterior.
  function defaultFocus(view) {
    const ks = view.model.dayKeys;
    const mk = ks.length ? ks[ks.length - 1].slice(0, 7) : mkOf(Date.now());
    return mk === mkOf(Date.now()) ? mkAdd(mk, -1) : mk;
  }

  function SafetyReportButton({ view, cats }) {
    const [open, setOpen] = useState(false);
    if (view.driverMode) return null;
    return html`<button className="btn" onClick=${() => setOpen(true)} title="Informe para presentar: evolución de los últimos 3 meses y detalle del mes elegido (PDF)">Informe de seguridad (PDF)</button>
      ${open ? html`<${ReportDialog} view=${view} cats=${cats} onClose=${() => setOpen(false)} />` : null}`;
  }

  function ReportDialog({ view, cats, onClose }) {
    const [focus, setFocus] = useState(defaultFocus(view));
    const [lang, setLang] = useState("es");
    const [codes, setCodes] = useState(false);
    const [client, setClient] = useState(() => { try { return localStorage.getItem("gi.report.client") || ""; } catch (e) { return ""; } });
    const [busy, setBusy] = useState(null), [err, setErr] = useState(null);
    const L = lang;
    async function go() {
      setErr(null);
      // La ventana se abre ya (si se abre después de esperar datos, el navegador la bloquea).
      const w = window.open("", "_blank");
      if (!w) { setErr("El navegador bloqueó la ventana del informe: permití las ventanas emergentes para este sitio."); return; }
      w.document.write("<p style='font:14px sans-serif;padding:20px'>" + (L === "en" ? "Preparing the report…" : "Preparando el informe…") + "</p>");
      try { localStorage.setItem("gi.report.client", client); } catch (e) { /* sin preferencia guardada */ }
      try {
        const months = [mkAdd(focus, -2), mkAdd(focus, -1), focus];
        const fromKey = GI.dayKey(mkStart(months[0])), toKey = [GI.dayKey(mkEnd(focus)), GI.dayKey(Date.now() - DAY)].sort()[0];
        let model = view.model;
        const ks = model.dayKeys;
        if (!(ks.length && ks[0] <= fromKey && ks[ks.length - 1] >= toKey)) {
          const c = ctx();
          if (!c.api) throw new Error("sin conexión con MyGeotab");
          const ruleIds = GI.loadRuleIds(view.settings.rule_mapping);
          setBusy(0);
          const raw = await GI.loadPeriod(c.api, c.database, fromKey, toKey, ruleIds, v => setBusy(v), view.settings.scope_group_ids, { withFuel: false });
          raw.ruleIds = new Set(ruleIds); raw.complete = true;
          model = GI.buildModel(raw, view.model.cat, view.settings);
        }
        setBusy(1);
        let coaches = [];
        try { coaches = GI.loadCoachList ? await GI.loadCoachList() : []; } catch (e) { coaches = []; }
        const riskKeys = (GI.CATEGORIES || []).filter(c => c.kind === "riesgo").map(c => c.key);
        const sel = cats && cats.length && riskKeys.some(k => !cats.includes(k) && view.series.some(s => (s.evByCat[k] || 0) > 0)) ? new Set(cats) : null;
        const D = computeData(model, view.ids, view.driverOk, focus, view.milestones || [], coaches, sel);
        D.names = id => model.driverName.get(id) || id;
        const base = (GI.STATIC_BASE || (location.origin + "/static/")) + "vendor/fonts/";
        const htmlTxt = reportHtml(D, { lang: L, codes, client: client.trim(), database: ctx().database || "", fontBase: base });
        w.document.open(); w.document.write(htmlTxt); w.document.close();
        setTimeout(() => { try { w.focus(); } catch (e) { /* nada */ } }, 300);
        setBusy(null); onClose();
      } catch (e) {
        setBusy(null);
        try { w.close(); } catch (x) { /* ya cerrada */ }
        setErr("No se pudo armar el informe: " + ((e && e.message) || e));
      }
    }
    return html`<${GI.Modal} title="Informe de seguridad" onClose=${onClose}>
      <p className="small muted">Evolución de los 3 meses que terminan en el mes elegido y detalle de ese mes. Se abre en otra ventana lista para "Guardar como PDF". Si el período cargado no alcanza, se descargan los meses que faltan (puede tardar un poco).</p>
      <div className="form two-col">
        <label>Mes en foco<select value=${focus} onChange=${e => setFocus(e.target.value)}>${monthOptions(view).map(mk => html`<option key=${mk} value=${mk}>${mkLabel("es", mk)}</option>`)}</select></label>
        <label>Idioma<select value=${lang} onChange=${e => setLang(e.target.value)}><option value="es">Español</option><option value="en">English</option></select></label>
        <label>Preparado para (opcional)<input value=${client} placeholder="Ej.: nombre de la operadora" onInput=${e => setClient(e.target.value)} /></label>
        <label className="inline" style=${{ alignSelf: "end" }}><input type="checkbox" checked=${codes} onChange=${e => setCodes(e.target.checked)} /> Conductores con código en lugar del nombre</label>
      </div>
      <p className="small muted">Períodos: ${mkLabel("es", mkAdd(focus, -2))} a ${mkLabel("es", focus)}. Infracciones: ${cats && cats.length ? cats.map(k => GI.catLabel(k)).join(", ") : "todas"} (las elegidas en "Evolución de las infracciones").</p>
      ${busy != null ? html`<${GI.Progress} value=${busy} label="Descargando los meses del informe" />` : null}
      ${err ? html`<${GI.Info} tone="error">${err}<//>` : null}
      <div className="modal-actions"><button className="btn" onClick=${onClose}>Cancelar</button><button className="btn primary" disabled=${busy != null} onClick=${go}>Generar informe</button></div>
    <//>`;
  }

  Object.assign(GI, { SafetyReportButton, _safetyReport: { computeData, reportHtml } });
})(window.GI);
