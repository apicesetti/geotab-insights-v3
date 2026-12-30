// Fatiga: jornadas por conductor con sus señales de riesgo (casos) y
// jornadas en curso con su avance contra los límites (ahora).
//
// Jornada = viajes del conductor separados por pausas de menos de
// rest_split horas (un turno noche es una sola jornada, del día en que
// empezó). Señales de una jornada:
//   larga       jornada (primer arranque → último corte) > max_span
//   manejo      horas de manejo > max_drive_day
//   continuo    manejo sin pausa de 15 min > max_continuous
//   madrugada   ≥ 30 min de manejo entre las 02 y las 05 h (punto más bajo del ritmo circadiano)
//   cambio      cambia de turno día ↔ noche con un solo descanso entremedio
//   descanso    descanso previo < min_rest, o mayormente de día antes de un turno noche
//   seguidos    más de max_days_row días seguidos de trabajo
//   Controles IOGP 365 (se activan en Configuración → "Parametrizar a IOGP 365"; con 0 están apagados):
//   manejo24    manejo en cualquier ventana de 24 h > max_drive_24h (suma jornadas separadas por pausas)
//   semana      horas de jornada en 7 días > max_work_7d, o en 14 días > max_work_14d
//   corte       más de max_days_row días sin un descanso continuo de break_after_row h
//   tarde       ≥ 30 min de manejo entre las 15 y las 17 h (bajo circadiano de la tarde; señal leve, vale ½)
//   Fatiga = índice de fatiga alto y fatiga detectada por cámara (por defecto la
//   regla Driver Fatigue de GO Focus; se elige en Configuración → Fatiga). Los
//   bostezos (GO Focus o Surfsight) y el resto de las señales son factores de
//   contexto: no prueban cansancio.
// Nivel: alto con fatiga detectada por cámara, medio con índice de fatiga alto.
(function (GI) {
  "use strict";
  const H = 3600000, MIN = 60000;
  const CAM_CATS = new Set(["fatiga", "distraccion", "salida_carril"]);
  const SIGNALS = [
    { key: "larga", label: "Jornada larga" },
    { key: "manejo", label: "Mucho manejo" },
    { key: "continuo", label: "Manejo continuo" },
    { key: "madrugada", label: "Madrugada" },
    { key: "cambio", label: "Cambio de turno" },
    { key: "descanso", label: "Descanso corto o de día" },
    { key: "seguidos", label: "Días seguidos" },
    { key: "manejo24", label: "Manejo en 24 h" },
    { key: "semana", label: "Horas en la semana" },
    { key: "corte", label: "Sin corte de 24 h" },
    { key: "tarde", label: "Manejo 15–17 h" },
    { key: "franco", label: "Franco corto" },
    { key: "francos", label: "Noche después de francos" },
    { key: "motor", label: "Descanso con motor en marcha" },
    { key: "lejos", label: "Descansos fuera de base" },
    { key: "evento", label: "Fatiga detectada por cámara" },
    { key: "bostezo", label: "Bostezos (cámara)" },
    { key: "indice", label: "Índice de fatiga alto" },
    { key: "ident", label: "Revisar identificación" },
  ];

  // ---------- Índice de fatiga estimado ----------
  // Modelo propio y simple (no es FAID): el índice sube mientras el conductor
  // está en jornada (más rápido manejando y de madrugada, por el ritmo
  // circadiano) y baja mientras descansa, más rápido si descansa de noche.
  // Calibrado para que una jornada diurna normal termine cerca de 50–70 y un
  // turno noche largo o con descanso corto pase de 100.
  // Coeficientes de fábrica. Se pueden calibrar por base (Fatiga → Validación)
  // y quedan en settings.fatigue.fi_params. FI es el juego en uso: lo fija
  // cada cálculo según la configuración (todo es sincrónico).
  const FI_DEFAULT = { drive: 5, work: 2, amp: 0.3, recNight: 0.16, recNap: 0.1, recDay: 0.07, start: 20, step: 15 * MIN };
  let FI = FI_DEFAULT;
  const useParams = P => { FI = P || FI_DEFAULT; };
  const hourOf = t => { const d = new Date(t); return d.getHours() + d.getMinutes() / 60; };
  // 1,0 a las 16 h, 1,6 a las 04 h
  const circ = t => 1 + FI.amp * (1 + Math.cos(((hourOf(t) - 4) / 24) * 2 * Math.PI));
  const sleepQ = t => { const h = hourOf(t); return h >= 22 || h < 7 ? FI.recNight : h >= 13 && h < 16 ? FI.recNap : FI.recDay; };
  // Avanza el índice un paso: trabajando (df = fracción manejando) o descansando.
  function fiStep(F, t, working, df, stepH) {
    if (working) return F + (FI.drive * df + FI.work * (1 - df)) * circ(t) * stepH;
    return F * Math.pow(1 - sleepQ(t), stepH);
  }
  // Recuperación entre a y b (descanso).
  function fiRest(F, a, b) {
    for (let t = a; t < b; t += FI.step) F = fiStep(F, t, false, 0, Math.min(FI.step, b - t) / H);
    return F;
  }
  // Jornada simulada desde t0 durante spanH horas manejando la fracción df.
  function fiWork(F, t0, spanH, df) {
    let peak = F, peakAt = t0;
    const end = t0 + spanH * H;
    for (let t = t0; t < end; t += FI.step) {
      F = fiStep(F, t, true, df, Math.min(FI.step, end - t) / H);
      if (F > peak) { peak = F; peakAt = Math.min(end, t + FI.step); }
    }
    return { F, peak, peakAt };
  }
  // Simula un conductor sobre sus jornadas (ordenadas). Anota en cada jornada
  // el índice al empezar, el máximo y al terminar; devuelve la serie cada 15 min.
  function simulateDriver(list, until) {
    if (!list.length) return null;
    const t0 = Math.floor(list[0].s / FI.step) * FI.step;
    const end = Math.max(until || 0, list[list.length - 1].e);
    const n = Math.ceil((end - t0) / FI.step) + 1;
    const vals = new Float32Array(n);
    let F = FI.start, ji = 0, ti = 0;
    // descansos con el motor en marcha (ralentí): se recupera la mitad
    const poor = [];
    for (const j of list) for (const iv of j.restIdle || []) poor.push(iv);
    poor.sort((x, y) => x[0] - y[0]);
    let pi = 0;
    const poorAt = t => { while (pi < poor.length && poor[pi][1] <= t) pi++; return pi < poor.length && poor[pi][0] <= t; };
    for (let i = 0; i < n; i++) {
      const a = t0 + i * FI.step, b = a + FI.step;
      while (ji < list.length && list[ji].e <= a) ji++;
      const j = list[ji];
      const working = j && j.s < b && j.e > a;
      if (working) {
        // el paso de 15 min puede tomar parte de descanso antes del inicio o después del fin de la
        // jornada: se trabaja solo el tramo dentro de la jornada y el resto se descansa, así el pico
        // queda en la hora real de fin (no al cierre del paso de 15 min)
        const ws = Math.max(a, j.s), we = Math.min(b, j.e), inH = (we - ws) / H;
        if (j._fiStart == null) { if (ws > a) F = fiStep(F, a, false, 0, (ws - a) / H); j._fiStart = F; j.fiPeak = F; j.fiPeakAt = j.s; }
        else if (ws > a) F = fiStep(F, a, false, 0, (ws - a) / H);
        let ov = 0;
        for (let k = 0; k < j.trips.length; k++) { const t = j.trips[k]; if (t.e <= a) continue; if (t.s >= b) break; const len = t.e - t.s, fr = len > 0 ? Math.min(1, (t.dh * H) / len) : 1; ov += (Math.min(b, t.e) - Math.max(a, t.s)) * fr; }
        const df = we > ws ? Math.min(1, ov / (we - ws)) : 0;
        F = fiStep(F, ws, true, df, inH);
        if (F > j.fiPeak) { j.fiPeak = F; j.fiPeakAt = we; }
        j.fiEnd = F;
        if (we < b) F = (poorAt(we) ? F * Math.pow(1 - sleepQ(we) * 0.5, (b - we) / H) : fiStep(F, we, false, 0, (b - we) / H));
      } else if (poorAt(a)) F = F * Math.pow(1 - sleepQ(a) * 0.5, FI.step / H);
      else F = fiStep(F, a, false, 0, FI.step / H);
      vals[i] = F;
    }
    for (const j of list) { j.fiStart = j._fiStart != null ? j._fiStart : FI.start; delete j._fiStart; }
    // vals[i] es el valor al final del paso i (t0 + (i + 1) · paso): at(t) interpola entre pasos
    return { t0, step: FI.step, vals, at: t => {
      const k = (t - t0) / FI.step - 1;
      if (k < -1) return FI.start;
      if (k >= vals.length - 1) return vals[vals.length - 1];
      const lo = Math.floor(k), v0 = lo < 0 ? FI.start : vals[lo], v1 = vals[lo + 1];
      return v0 + (v1 - v0) * (k - lo);
    } };
  }
  function fiLevel(v, fz) { return v == null ? null : v >= fz.fi_high + 20 ? "muy alto" : v >= fz.fi_high ? "alto" : v >= fz.fi_mod ? "moderado" : "bajo"; }

  // Horario habitual del conductor (últimas jornadas del mismo tipo que la última).
  function habitual(list) {
    const done = list.filter(j => !j.open).slice(-12);
    if (!done.length) return null;
    const type = done[done.length - 1].type;
    const same = done.filter(j => j.type === type);
    // minutos desde las 12 h (para que un turno noche 21–23 h no se parta en la medianoche)
    const mins = same.map(j => { const m = Math.round(hourOf(j.s) * 60); return (m - 720 + 1440) % 1440; });
    const med = GI.median(mins);
    return { type, startMin: (med + 720) % 1440, span: GI.median(same.map(j => j.span)), dh: GI.median(same.map(j => j.dh)), n: same.length };
  }
  function nextAt(minOfDay, after) {
    const d = new Date(after); d.setHours(0, minOfDay, 0, 0);
    let t = d.getTime();
    while (t < after) t += 86400000;
    return t;
  }
  // Riesgo del próximo turno: arranque en su horario habitual con el descanso
  // que lleva, y descanso necesario para no terminar por encima del umbral alto.
  function nextShiftRisk(list, sim, fz, now, rs) {
    useParams(fz.P);
    const hb = habitual(list);
    const last = list[list.length - 1];
    if (!hb || !sim || !last || last.open) return null;
    const df = hb.span > 0 ? Math.min(1, hb.dh / hb.span) : 0.7;
    const Fnow = fiRest(last.fiEnd != null ? last.fiEnd : FI.start, last.e, now);
    const start = nextAt(hb.startMin, Math.max(now, last.e + H, (rs && rs.inFranco && rs.backAt) || 0));
    const Fstart = fiRest(Fnow, now, start);
    const w = fiWork(Fstart, start, hb.span, df);
    let needRest = null;
    for (let r = Math.max(4, fz.min_rest || 8); r <= 48; r += 0.5) {
      const s0 = last.e + r * H;
      if (fiWork(fiRest(last.fiEnd || FI.start, last.e, s0), s0, hb.span, df).peak < fz.fi_high) { needRest = r; break; }
    }
    return { hb, Fnow, start, restAtStart: (start - last.e) / H, Fstart, peak: w.peak, peakAt: w.peakAt, level: fiLevel(w.peak, fz), needRest, lastE: last.e };
  }
  // Jornada en curso: índice ahora, y si completa su jornada habitual.
  function openShiftIndex(j, list, sim, fz, now) {
    useParams(fz.P);
    const Fnow = sim ? sim.at(now - 1) : null;
    const hb = habitual(list);
    const spanH = hb ? hb.span : fz.max_span;
    const rem = Math.max(0, spanH - (now - j.s) / H);
    const spanNow = (now - j.s) / H;
    const df = spanNow > 0.5 ? Math.min(1, j.dh / spanNow) : 0.7;
    const w = Fnow != null ? fiWork(Fnow, now, rem, df) : null;
    // cuándo cruza el umbral alto si sigue así (hasta 14 h)
    let crossAt = null;
    if (Fnow != null && Fnow < fz.fi_high) {
      let F = Fnow;
      for (let t = now; t < now + 14 * H; t += FI.step) { F = fiStep(F, t, true, df, FI.step / H); if (F >= fz.fi_high) { crossAt = t + FI.step; break; } }
    }
    return { Fnow, spanH, peak: w ? w.peak : null, crossAt, level: fiLevel(Fnow, fz) };
  }

  // Horas de [a, b] que caen entre las horas locales h0 y h1 (h0 < h1, mismo día).
  function overlapHours(a, b, h0, h1) {
    if (!(b > a)) return 0;
    let tot = 0;
    const d = new Date(a); d.setHours(0, 0, 0, 0);
    for (let day = d.getTime() - 86400000; day < b; day += 86400000) {
      const x0 = new Date(day); x0.setHours(h0, 0, 0, 0);
      const x1 = new Date(day); x1.setHours(h1, 0, 0, 0);
      tot += Math.max(0, Math.min(b, x1.getTime()) - Math.max(a, x0.getTime()));
    }
    return tot / H;
  }
  // Fracción de [a, b] que es "de noche" para turnos (20 a 06 h).
  function nightFrac(a, b) {
    if (!(b > a)) return 0;
    return (overlapHours(a, b, 20, 24) + overlapHours(a, b, 0, 6)) / ((b - a) / H);
  }

  // Valores de fábrica (comportamiento histórico) y piso IOGP 365 (Land transportation safety practice,
  // marzo 2025, tabla 15; IOGP 626 para el bajo circadiano). 0 = control apagado.
  const FATIGUE_DEFAULT = { max_drive_day: 9, max_span: 12, min_rest: 8, max_continuous: 4, pause_min: 15, max_days_row: 6, rest_split: 4, fi_mod: 80, fi_high: 100, micro_km: 0.5, micro_min: 10,
    max_drive_24h: 0, max_work_7d: 0, max_work_14d: 0, break_after_row: 0, low_from: 2, low_to: 5, pm_low: false };
  // dir: "max" = el valor IOGP es un máximo (menor es más exigente); "min" = es un mínimo (mayor es más exigente)
  const IOGP365 = [
    { key: "min_rest", label: "Descanso mínimo entre jornadas", unit: "h", iogp: 10, dir: "min", why: "Tabla 15: no más de 14 h de trabajo en 24 h móviles (deja al menos 10 h de descanso). El IOGP 626 recomienda 11 h." },
    { key: "pause_min", label: "Pausa que reinicia el manejo continuo", unit: "min", iogp: 30, dir: "min", why: "Tabla 15: 4,5 h de manejo y después al menos 30 min de pausa." },
    { key: "max_continuous", label: "Manejo continuo máximo", unit: "h", iogp: 4.5, dir: "max", why: "Tabla 15: máximo 4,5 h de manejo seguido." },
    { key: "max_drive_day", label: "Manejo máximo en una jornada", unit: "h", iogp: 10, dir: "max", why: "Tabla 15: máximo 10 h de manejo en 24 h." },
    { key: "max_drive_24h", label: "Manejo máximo en 24 h móviles", unit: "h", iogp: 10, dir: "max", isNew: true, why: "Tabla 15: máximo 10 h de manejo en cualquier ventana de 24 h. Hoy dos jornadas separadas por una pausa no se suman." },
    { key: "max_span", label: "Jornada máxima", unit: "h", iogp: 14, dir: "max", why: "Tabla 15: máximo 14 h de trabajo en 24 h (12 h + 2 por imprevistos)." },
    { key: "max_work_7d", label: "Horas de trabajo en 7 días", unit: "h", iogp: 72, dir: "max", isNew: true, why: "Tabla 15: máximo 72 h en 7 días móviles. Se suman las jornadas (lo que ve el GPS: es un mínimo)." },
    { key: "max_work_14d", label: "Horas de trabajo en 14 días", unit: "h", iogp: 120, dir: "max", isNew: true, why: "Tabla 15: máximo 120 h en 14 días (promedio de 60 h por semana)." },
    { key: "max_days_row", label: "Días seguidos de trabajo", unit: "días", iogp: 6, dir: "max", why: "Tabla 15: la semana de trabajo no puede pasar de 6 días seguidos." },
    { key: "break_after_row", label: "Corte después de los días seguidos", unit: "h", iogp: 24, dir: "min", isNew: true, why: "Tabla 15: después de 6 días, al menos 24 h continuas de descanso (se aconsejan 36 h). Un día del calendario sin viajes ya no alcanza si el corte fue más corto." },
    { key: "low_to", label: "Franja de madrugada: hasta las", unit: "h", iogp: 6, dir: "min", why: "Bajo circadiano: 02 a 06 h (IOGP 626; el 365 marca 03 a 05 h)." },
    { key: "pm_low", label: "Franja de la tarde 15–17 h (señal leve)", unit: "", iogp: true, dir: "bool", isNew: true, why: "Tabla 15: bajo circadiano de la tarde, de 15 a 17 h." },
  ];
  // Estado de un parámetro contra el IOGP: "laxo" | "exigente" | "cumple" | "off" (control apagado).
  function iogpStatus(row, v) {
    if (row.dir === "bool") return v ? "cumple" : "off";
    if (v == null || v === "" || (row.isNew && !(+v > 0))) return "off";
    v = +v;
    if (v === row.iogp) return "cumple";
    if (row.dir === "max") return v < row.iogp ? "exigente" : "laxo";
    return v > row.iogp ? "exigente" : "laxo";
  }
  // Cambios que hace "Parametrizar a IOGP 365": solo lo que está apagado o es más laxo.
  function iogpChanges(fatigue) {
    const f = Object.assign({}, FATIGUE_DEFAULT, fatigue || {});
    return IOGP365.map(r => ({ ...r, now: f[r.key], status: iogpStatus(r, f[r.key]) })).filter(r => r.status === "laxo" || r.status === "off");
  }
  function applyIogp(fatigue, by) {
    const f = Object.assign({}, FATIGUE_DEFAULT, fatigue || {});
    const prev = {}; for (const k of Object.keys(FATIGUE_DEFAULT)) prev[k] = f[k];
    const ch = iogpChanges(f);
    for (const r of ch) f[r.key] = r.iogp;
    if (f.low_from == null || f.low_from > 2) f.low_from = 2;
    f.iogp_applied = { at: new Date().toISOString(), by: by || null, changes: ch.map(r => ({ key: r.key, from: r.now, to: r.iogp })), prev };
    return f;
  }

  function fatigueLimits(settings) {
    const fz = Object.assign({}, FATIGUE_DEFAULT, (settings && settings.fatigue) || {});
    fz.SPLIT = Math.max(1, Math.min(fz.rest_split || 4, fz.min_rest || 8)) * H;
    fz.P = Object.assign({}, FI_DEFAULT, fz.fi_params || {}, { start: FI_DEFAULT.start, step: FI_DEFAULT.step });
    return fz;
  }

  // Viajes por conductor (sin superposiciones) con su vehículo.
  // Un viaje con un ralentí largo adentro (el conductor paró con el motor en
  // marcha, por ejemplo para dormir) se parte en dos: el ralentí no es manejo y
  // puede ser el descanso que cierra la jornada.
  function splitIdle(t, idleByDev) {
    if (!idleByDev || !(t.ih >= 1)) return [t];
    const iv = (idleByDev.get(t.d) || []).filter(([a, b]) => b - a >= H && a > t.s && b < t.e);
    if (!iv.length) return [t];
    const segs = [];
    let cur = t.s;
    for (const [a, b] of iv) { if (a > cur) segs.push([cur, a]); cur = Math.max(cur, b); }
    if (t.e > cur) segs.push([cur, t.e]);
    const tot = GI.sum(segs, ([a, b]) => b - a) || 1, idleH = GI.sum(iv, ([a, b]) => (b - a) / H);
    return segs.map(([a, b], i) => { const f = (b - a) / tot; return { ...t, s: a, e: b, dh: t.dh * f, km: t.km * f, ih: Math.max(0, t.ih - idleH) * f, x: i < segs.length - 1 ? null : t.x, y: i < segs.length - 1 ? null : t.y }; });
  }

  // Movimientos mínimos: menos de micro_km y menos de micro_min minutos de
  // manejo (encender el camión durante el descanso por frío o calor, la
  // dispersión del GPS, acomodar el vehículo). No son trabajo: no cortan ni
  // alargan un descanso. Se guardan aparte para mostrarlos y, si duran, para
  // contar ese tiempo como motor en marcha durante el descanso.
  function isMicro(t, fz) {
    return !t.live && (t.km || 0) < (fz.micro_km != null ? fz.micro_km : 0.5) && (t.dh || 0) * 60 < (fz.micro_min != null ? fz.micro_min : 10);
  }
  function tripsByDriver(tripsByDevice, ids, driverOk, now, idleByDev, fz, micro, fixes) {
    const by = new Map();
    for (const [dev, trips] of tripsByDevice) {
      if (!ids.has(dev)) continue;
      for (let t of trips) {
        // relevos confirmados: el tramo se le asigna al conductor que manejó de verdad
        if (fixes && fixes.length && t.r) { const fx = fixes.find(f => f.drv === t.r && f.d === t.d && t.s >= f.from && t.s < f.to); if (fx) t = { ...t, r: fx.other || null }; }
        if (!t.r || t.r === "_unknown" || (driverOk && !driverOk(t.r)) || (now && t.s > now)) continue;
        if (fz && micro && isMicro(t, fz)) { if (!micro.has(t.r)) micro.set(t.r, []); micro.get(t.r).push(t); continue; }
        if (!by.has(t.r)) by.set(t.r, []);
        for (const p of splitIdle(t, idleByDev)) by.get(t.r).push(p);
      }
    }
    for (const [id, raw] of by) {
      raw.sort((a, b) => a.s - b.s);
      const out = [];
      let reach = -Infinity;
      for (const t of raw) {
        if (t.e <= reach) continue;
        const s0 = Math.max(t.s, reach), f = t.e > t.s ? (t.e - s0) / (t.e - t.s) : 1;
        out.push({ s: s0, e: now ? Math.min(t.e, now) : t.e, dh: (t.dh || 0) * f, km: (t.km || 0) * f, ih: (t.ih || 0) * f, d: t.d, x: t.x, y: t.y, live: !!t.live });
        reach = t.e;
      }
      by.set(id, out);
    }
    return by;
  }

  // Reglas de cámara que detectan fatiga (no bostezos): por defecto Driver Fatigue de GO Focus.
  const FATIGUE_RULES_DEFAULT = ["RuleDriverFatigueId"];
  function fatigueRules(settings) {
    const r = settings && settings.fatigue && settings.fatigue.fatigue_rules;
    return new Set(Array.isArray(r) ? r : FATIGUE_RULES_DEFAULT);
  }
  function buildShifts(model, ids, driverOk, opts) {
    const fz = fatigueLimits(model.settings);
    const FR = fatigueRules(model.settings);
    useParams(fz.P);
    const o = Object.assign({ now: Date.now() }, opts || {});
    // ralentí por vehículo (reglas de ralentí con duración): para ver si descansó con el motor en marcha
    const idleByDev = new Map();
    for (const e of model.idle || []) {
      if (!ids.has(e.d)) continue;
      if (!idleByDev.has(e.d)) idleByDev.set(e.d, []);
      idleByDev.get(e.d).push([e.t, e.t + e.h * H, e.r || null]);
    }
    for (const l of idleByDev.values()) l.sort((a, b) => a[0] - b[0]);
    // ralentí del vehículo entre a y b; si se pasa drv, no cuenta el ralentí registrado a nombre de otro conductor
    const idleIn = (dev, a, b, drv) => {
      const out = [];
      for (const [x, y, r] of idleByDev.get(dev) || []) { if (x >= b) break; if (y > a && !(drv && r && r !== drv)) out.push([Math.max(a, x), Math.min(b, y)]); }
      return out;
    };
    // Vehículos que trabajan las 24 h con relevo: mientras un conductor descansa, el
    // camión puede seguir andando con otro. Primer uso del vehículo por otro
    // conductor (o sin conductor identificado, moviéndose) dentro de [a, b].
    const devTrips = new Map();
    for (const [dev, trips] of (o.tripsByDevice || model.tripsByDevice)) if (ids.has(dev)) devTrips.set(dev, trips);
    const otherUse = (dev, a, b, drv) => {
      for (const t of devTrips.get(dev) || []) {
        if (t.s >= b) break;
        if (t.s > a && t.r !== drv && (t.r ? !isMicro(t, fz) : (t.km || 0) >= (fz.micro_km != null ? fz.micro_km : 0.5))) return t;
      }
      return null;
    };
    const microByDrv = new Map();
    const byDrv = tripsByDriver(o.tripsByDevice || model.tripsByDevice, ids, driverOk, o.now, idleByDev, fz, microByDrv, o.identFixes);
    for (const l of microByDrv.values()) l.sort((a, b) => a.s - b.s);
    const camByDrv = new Map(), evByDrv = new Map();
    for (const e of model.events) {
      if (!ids.has(e.d) || !e.drv || e.drv === "_unknown") continue;
      if (CAM_CATS.has(e.cat)) { if (!camByDrv.has(e.drv)) camByDrv.set(e.drv, []); camByDrv.get(e.drv).push(e); }
      if (e.w > 0) { if (!evByDrv.has(e.drv)) evByDrv.set(e.drv, []); evByDrv.get(e.drv).push(e); }
    }
    for (const l of camByDrv.values()) l.sort((a, b) => a.t - b.t);
    const placeAt = (x, y) => {
      const z = model.zoneAtPlace ? model.zoneAtPlace(x, y) : null;
      if (!z) return x == null ? null : { kind: "ruta", name: "Fuera de geocercas" };
      const ty = z.types || [];
      return { kind: ty.includes("ZoneTypeOfficeId") || ty.includes("ZoneTypeHomeId") ? "base" : ty.includes("ZoneTypeCustomerId") ? "cliente" : "zona", name: z.name, id: z.id };
    };
    const shifts = [], sims = new Map();
    for (const [drv, trips] of byDrv) {
      const list = [];
      let cur = null;
      for (const t of trips) {
        if (!cur || t.s - cur.e >= fz.SPLIT) { cur = { drv, s: t.s, e: t.e, trips: [] }; list.push(cur); }
        cur.trips.push(t); cur.e = Math.max(cur.e, t.e);
      }
      const rs = rosterOf(list, o.now, o.rosters && o.rosters.get(drv));
      let prev = null, row = 0, away = 0, sinceBreak = null;
      for (const j of list) {
        j.dk = GI.dayKey(new Date(j.s));
        j.key = drv + "|" + j.s;
        j.span = (j.e - j.s) / H;
        j.dh = GI.sum(j.trips, t => t.dh); j.km = GI.sum(j.trips, t => t.km);
        j.devices = [...new Set(j.trips.map(t => t.d))];
        // tiradas de manejo continuo (pausas < 15 min no cortan)
        let st = 0, stS = null, lastE = null, maxStint = 0, maxStintS = null, maxStintE = null;
        const pauses = [];
        for (const t of j.trips) {
          if (lastE != null && t.s - lastE >= (fz.pause_min || 15) * MIN) { pauses.push([lastE, t.s]); st = 0; stS = null; }
          if (stS == null) stS = t.s;
          st += t.dh;
          if (st > maxStint) { maxStint = st; maxStintS = stS; maxStintE = t.e; }
          lastE = t.e;
        }
        j.maxStint = maxStint; j.maxStintRange = [maxStintS, maxStintE]; j.pauses = pauses;
        // manejo de madrugada: horas de los viajes (proporcional al manejo) en 00–06 y 02–05
        j.night = 0; j.low = 0; j.pm = 0;
        for (const t of j.trips) {
          const len = (t.e - t.s) / H || 1, f = t.dh / len;
          j.night += overlapHours(t.s, t.e, 0, 6) * f;
          j.low += overlapHours(t.s, t.e, fz.low_from, fz.low_to) * f;
          if (fz.pm_low) j.pm += overlapHours(t.s, t.e, 15, 17) * f;
        }
        // manejo en 24 h móviles: la ventana de 24 h que termina en cada viaje de la jornada (incluye jornadas anteriores)
        if (fz.max_drive_24h > 0) {
          j.win24 = 0; j.win24At = null;
          const base = trips.indexOf(j.trips[0]);
          for (let m = 0; m < j.trips.length; m++) {
            const t = j.trips[m], w0 = t.e - 24 * H;
            let sum = 0;
            for (let k = base + m; k >= 0; k--) {
              const u = trips[k];
              if (u.e <= w0) break;
              const len = u.e - u.s;
              sum += len > 0 ? u.dh * (Math.min(u.e, t.e) - Math.max(u.s, w0)) / len : u.dh;
            }
            if (sum > j.win24) { j.win24 = sum; j.win24At = t.e; }
          }
        }
        // horas de jornada en 7 y 14 días (jornadas que empiezan en la ventana que termina con esta)
        if (fz.max_work_7d > 0 || fz.max_work_14d > 0) {
          j.work7 = 0; j.work14 = 0;
          for (const k of list) {
            if (k.s > j.s) break;
            const sp = (k.e - k.s) / H;
            if (k.s > j.s - 14 * 24 * H) j.work14 += sp;
            if (k.s > j.s - 7 * 24 * H) j.work7 += sp;
          }
        }
        j.type = nightFrac(j.s, j.e) >= 0.5 ? "noche" : "día";
        if (prev) {
          j.prevS = prev.s; j.prevE = prev.e;
          j.restBefore = (j.s - prev.e) / H;
          j.restDayFrac = j.restBefore > 0 ? overlapHours(prev.e, j.s, 8, 19) / j.restBefore : 0;
          j.prevType = prev.type;
          const gap = Math.round((GI.parseDayKey(j.dk) - GI.parseDayKey(prev.dk)) / 86400000);
          row = gap === 1 ? row + 1 : gap === 0 ? row : 1;
          // dónde descansó y si fue con el motor en marcha
          const lt = prev.trips[prev.trips.length - 1];
          j.restPlace = placeAt(lt.x, lt.y);
          j.restMicro = (microByDrv.get(drv) || []).filter(t => t.s >= prev.e && t.e <= j.s);
          // el motor en marcha cuenta solo mientras el vehículo siguió con él (si lo tomó otro conductor, no es su descanso en la cabina)
          const ou = j.restBefore < 48 ? otherUse(lt.d, prev.e, j.s, drv) : null;
          j.restHandover = ou ? { drv: ou.r || null, at: ou.s, d: lt.d } : null;
          j.restIdle = j.restBefore < 48 ? idleIn(lt.d, prev.e, ou ? ou.s : j.s, drv) : [];
          // un movimiento mínimo de más de 5 min también es motor en marcha durante el descanso
          for (const t of j.restMicro) if (t.e - t.s >= 5 * MIN && !j.restIdle.some(([a, b]) => a < t.e && b > t.s)) j.restIdle.push([t.s, t.e]);
          j.restIdle.sort((a, b) => a[0] - b[0]);
          j.restIdleH = GI.sum(j.restIdle, ([a, b]) => (b - a) / H);
          j.restEngine = j.restIdleH >= 1 && j.restIdleH >= 0.25 * j.restBefore;
          away = j.restPlace && j.restPlace.kind !== "base" && j.restBefore < 48 ? away + 1 : 0;
          j.awayRow = away;
          j.rotation = prev.type !== j.type && j.restBefore < 24 ? (j.type === "día" ? "atras" : "adelante") : null;
          j.afterOff = j.restBefore >= 36;
        } else row = 1;
        j.daysRow = row;
        // días desde el último descanso continuo de break_after_row h (sin conocer el anterior, desde el primero)
        if (fz.break_after_row > 0) {
          if (!prev || j.restBefore >= fz.break_after_row) sinceBreak = j.dk;
          j.daysSinceBreak = Math.round((GI.parseDayKey(j.dk) - GI.parseDayKey(sinceBreak)) / 86400000) + 1;
        }
        if (rs) { const di = dayIdx(GI.dayKey(j.s)), b = rs.blockOf(di); if (b) { j.cycleDay = di - b.start + 1; j.offBefore = di === b.start ? b.offBefore : null; } }
        // esperas: cortes de 1 h o más dentro de la jornada, con el lugar
        j.waits = [];
        for (let k = 1; k < j.trips.length; k++) {
          const a = j.trips[k - 1], b = j.trips[k];
          if (b.s - a.e >= H) j.waits.push({ a: a.e, b: b.s, h: (b.s - a.e) / H, place: placeAt(a.x, a.y), idleH: GI.sum(idleIn(a.d, a.e, b.s), ([x, y]) => (y - x) / H) });
        }
        // eventos de cámara/ADAS de fatiga en la jornada (hasta 30 min después del último corte)
        const cam = (camByDrv.get(drv) || []).filter(e => e.t >= j.s - 5 * MIN && e.t <= j.e + 30 * MIN);
        let cluster = 0, clusterAt = null;
        for (let a = 0, b = 0; b < cam.length; b++) {
          while (cam[b].t - cam[a].t > 60 * MIN) a++;
          if (b - a + 1 > cluster) { cluster = b - a + 1; clusterAt = [cam[a].t, cam[b].t]; }
        }
        j.cam = cam; j.camCluster = cluster; j.camClusterAt = clusterAt;
        j.events = (evByDrv.get(drv) || []).filter(e => e.t >= j.s - 5 * MIN && e.t <= j.e + 30 * MIN);
        // señales
        const sg = [];
        const add = (key, w, text) => sg.push({ key, w, text, label: SIGNALS.find(x => x.key === key).label });
        if (j.span > (fz.ident_span || 20)) add("ident", 0, "jornada de " + GI.fmtNum(j.span, 1) + " h sin un corte de " + (fz.SPLIT / H) + " h: puede ser un relevo sin identificar (el turno del otro chofer quedó a su nombre) o un doble turno real");
        if (j.span > fz.max_span) add("larga", 1, GI.fmtNum(j.span, 1) + " h de jornada (límite " + fz.max_span + " h)");
        if (j.dh > fz.max_drive_day) add("manejo", 1, GI.fmtNum(j.dh, 1) + " h de manejo (límite " + fz.max_drive_day + " h)");
        if (fz.max_drive_24h > 0 && j.win24 > fz.max_drive_24h && !(j.dh > fz.max_drive_day)) add("manejo24", 1, GI.fmtNum(j.win24, 1) + " h de manejo en 24 h sumando la jornada anterior (límite " + fz.max_drive_24h + " h en cualquier ventana de 24 h)");
        if (j.maxStint > fz.max_continuous) add("continuo", 1, GI.fmtNum(j.maxStint, 1) + " h de manejo sin una pausa de " + (fz.pause_min || 15) + " min (límite " + fz.max_continuous + " h)");
        if (j.low >= 0.5) add("madrugada", 1, GI.fmtNum(j.low, 1) + " h de manejo entre las " + String(fz.low_from).padStart(2, "0") + " y las " + String(fz.low_to).padStart(2, "0") + " h");
        if (fz.pm_low && j.pm >= 0.5) add("tarde", 0.5, GI.fmtNum(j.pm, 1) + " h de manejo entre las 15 y las 17 h (bajo circadiano de la tarde; señal leve)");
        { const w7 = fz.max_work_7d > 0 && j.work7 > fz.max_work_7d, w14 = fz.max_work_14d > 0 && j.work14 > fz.max_work_14d;
          if (w7 || w14) add("semana", 1, [w7 ? GI.fmtNum(j.work7, 0) + " h de jornada en 7 días (máximo " + fz.max_work_7d + " h)" : null, w14 ? GI.fmtNum(j.work14, 0) + " h en 14 días (máximo " + fz.max_work_14d + " h)" : null].filter(Boolean).join(" y ")); }
        if (prev && j.prevType !== j.type && j.restBefore < 24) add("cambio", 1, "pasó de turno " + j.prevType + " a turno " + j.type + " con un solo descanso de " + GI.fmtNum(j.restBefore, 1) + " h" + (j.rotation === "atras" ? " (rotación hacia atrás, de noche a día: la que más cuesta)" : ""));
        if (prev && j.type === "noche" && j.afterOff) add("francos", 1, "primer turno noche después de " + GI.fmtNum(j.restBefore / 24, 1) + " días de franco (el cuerpo viene acostumbrado a dormir de noche)");
        if (prev && j.restBefore < 48 && (j.restBefore < fz.min_rest || (j.type === "noche" && j.restDayFrac >= 0.7)))
          add("descanso", 1, j.restBefore < fz.min_rest ? "descanso previo de " + GI.fmtNum(j.restBefore, 1) + " h (mínimo " + fz.min_rest + " h)" : "descanso previo de " + GI.fmtNum(j.restBefore, 1) + " h, casi todo de día, antes de un turno noche");
        if (prev && j.restEngine) add("motor", 1, GI.fmtNum(j.restIdleH, 1) + " h del descanso previo con el motor en marcha (probablemente durmió en la cabina)" + (j.restPlace ? ", en " + j.restPlace.name : ""));
        if (j.awayRow >= 3) add("lejos", 1, j.awayRow + " descansos seguidos fuera de la base" + (j.restPlace ? " (el último en " + j.restPlace.name + ")" : ""));
        if (rs && rs.work) {
          if (j.cycleDay > rs.work + 1) add("seguidos", 1, "día " + j.cycleDay + " de la vuelta: su diagrama es " + rs.label + (rs.source === "auto" ? " (detectado)" : ""));
          if (j.offBefore != null && rs.off && j.offBefore < rs.off - 1) add("franco", 1, "volvió después de " + j.offBefore + " días de franco; su diagrama es " + rs.label);
        } else if (j.daysRow > fz.max_days_row) add("seguidos", 1, j.daysRow + " días seguidos de trabajo (máximo " + fz.max_days_row + ")");
        else if (fz.break_after_row > 0 && j.daysSinceBreak > fz.max_days_row) add("corte", 1, "día " + j.daysSinceBreak + " sin un descanso continuo de " + fz.break_after_row + " h (después de " + fz.max_days_row + " días hace falta ese corte)");
        j.signals = sg;
        // jornada en curso: el último viaje terminó hace menos de la pausa que cierra la jornada
        j.open = o.now - j.e < fz.SPLIT && o.now >= j.e - 60000;
        j.live = j.trips.some(t => t.live);
        shifts.push(j);
        prev = j;
      }
      // índice de fatiga estimado: serie del conductor y máximo de cada jornada
      const sim = simulateDriver(list, o.now);
      // "fuera de base" solo si sabemos cuál es su base (descansó ahí alguna vez en el período)
      const knowsBase = list.some(j => j.restPlace && j.restPlace.kind === "base");
      for (const j of list) {
        // sin base conocida, o con diagrama por vueltas (vive en la operación), "fuera de base" no aplica
        if (!knowsBase || (rs && rs.work)) j.signals = j.signals.filter(x => x.key !== "lejos");
        j.sim = sim;
        j.fiLevel = fiLevel(j.fiPeak, fz);
        if (j.fiPeak >= fz.fi_high) j.signals.push({ key: "indice", w: 1, fat: true, label: "Índice de fatiga alto", text: "el índice de fatiga estimado llegó a " + Math.round(j.fiPeak) + " a las " + new Date(j.fiPeakAt).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false }) + " (alto desde " + fz.fi_high + ")" });
        // Fatiga = índice de fatiga alto y fatiga detectada por cámara (GO Focus). Los bostezos y el resto
        // (límites de jornada y descanso, madrugada, cambios de turno…) son factores de contexto.
        const hm = t => new Date(t).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
        const fe = (j.cam || []).filter(e => e.cat === "fatiga" && FR.has(e.rule));
        const yw = (j.cam || []).filter(e => e.cat === "fatiga" && !FR.has(e.rule));
        j.fatEvents = fe.length; j.fatAt = fe.map(e => e.t);
        if (fe.length) j.signals.push({ key: "evento", w: 1, fat: true, label: "Fatiga detectada por cámara", text: fe.length + (fe.length === 1 ? " detección" : " detecciones") + " de fatiga de la cámara en la jornada (" + fe.slice(0, 4).map(e => hm(e.t)).join(", ") + (fe.length > 4 ? "…" : "") + ")" });
        if (yw.length) j.signals.push({ key: "bostezo", w: 1, label: "Bostezos (cámara)", text: yw.length + (yw.length === 1 ? " bostezo o frotarse los ojos" : " bostezos o frotarse los ojos") + " (" + yw.slice(0, 4).map(e => hm(e.t)).join(", ") + (yw.length > 4 ? "…" : "") + "): no implican fatiga" });
        for (const x of j.signals) if (!x.fat && x.key !== "ident") x.ctx = true;
        j.fatigue = j.signals.filter(x => x.fat);
        j.factors = j.signals.filter(x => x.ctx);
        const hiIdx = j.fiPeak >= fz.fi_high;
        j.score = (hiIdx ? 1 : 0) + Math.min(fe.length, 2);
        j.ctxScore = GI.sum(j.factors, x => x.w);
        // nivel: alto con fatiga detectada por cámara; medio con índice alto
        j.level = fe.length ? "alto" : hiIdx ? "medio" : "bajo";
      }
      sims.set(drv, { sim, list, rs, next: nextShiftRisk(list, sim, fz, o.now, rs), rot: rotationSummary(list) });
    }
    shifts.sort((a, b) => b.s - a.s);
    return { shifts, limits: fz, sims };
  }


  // ---------- Diagramas de trabajo (14x7, 7x7, 21x7…) ----------
  // Se detectan de los viajes: bloques de días trabajados separados por 3 o más
  // días sin trabajar (un día suelto sin viajes no corta la vuelta). El diagrama
  // es la mediana de las vueltas completas y de los francos. También se puede
  // fijar a mano por conductor (manual = { work, off }).
  const dayIdx = dk => Math.round(GI.parseDayKey(dk).getTime() / 86400000);
  function rosterOf(list, now, manual) {
    const days = [...new Set(list.map(j => dayIdx(GI.dayKey(j.s))))].sort((a, b) => a - b);
    if (!days.length) return null;
    const blocks = [];
    for (const d of days) {
      const b = blocks[blocks.length - 1];
      if (b && d - b.end - 1 < 3) { b.end = d; b.n++; } else blocks.push({ start: d, end: d, n: 1, offBefore: b ? d - b.end - 1 : null });
    }
    const today = dayIdx(GI.dayKey(now));
    const last = blocks[blocks.length - 1];
    const lastDone = today - last.end >= 3;
    // vueltas completas: sin la primera (puede empezar antes del período) ni la última si sigue
    const done = blocks.slice(1, lastDone ? blocks.length : blocks.length - 1);
    const offs = blocks.slice(1).map(b => b.offBefore);
    let work = null, off = null, source = null;
    if (manual && manual.none) { /* fijado a mano: sin diagrama */ }
    else if (manual && manual.work > 0) { work = manual.work; off = manual.off || 0; source = "manual"; }
    else if (done.length >= 2 && offs.length >= 2) {
      // solo si las vueltas y los francos son parejos (si no, es trabajo irregular, no un diagrama)
      const lens = done.map(b => b.end - b.start + 1), W = GI.median(lens), O = GI.median(offs);
      const near = (arr, m) => arr.filter(v => Math.abs(v - m) <= Math.max(2, 0.2 * m)).length / arr.length;
      if (W >= 4 && O >= 3 && near(lens, W) >= 0.7 && near(offs, O) >= 0.7) { work = Math.round(W); off = Math.round(O); source = "auto"; }
    }
    const curDay = today - last.start + 1;
    const lenLast = last.end - last.start + 1;
    // de franco: terminó una vuelta (o lleva 2 días sin trabajar al final de ella)
    let inFranco = !!work && today > last.end && (lastDone || (lenLast >= work - 1 && today - last.end >= 1));
    if (inFranco && today >= last.end + off + 1) inFranco = false; // ya pasó su franco y no volvió: no es franco
    const backDay = inFranco ? last.end + off + 1 : null;
    return { work, off, source, blocks, cycles: done.length, curDay, inFranco, backAt: backDay != null ? backDay * 86400000 + new Date(backDay * 86400000).getTimezoneOffset() * 60000 : null,
      label: work ? work + "x" + off : null, blockOf: d => blocks.find(b => d >= b.start && d <= b.end) };
  }

  // Rotación de turnos del conductor: cambios día ↔ noche, hacia atrás (noche →
  // día con un solo descanso), primeras noches tras francos y cuánto varía la
  // hora de inicio entre jornadas seguidas (desvío circular, en horas).
  function rotationSummary(list) {
    const done = list.filter(j => !j.open);
    let changes = 0, back = 0, fwd = 0, afterOff = 0;
    for (const j of done) { if (j.rotation) { changes++; if (j.rotation === "atras") back++; else fwd++; } if (j.type === "noche" && j.afterOff) afterOff++; }
    let sx = 0, sy = 0;
    for (const j of done) { const a = (hourOf(j.s) / 24) * 2 * Math.PI; sx += Math.cos(a); sy += Math.sin(a); }
    const R = done.length ? Math.sqrt(sx * sx + sy * sy) / done.length : 1;
    const startSd = done.length >= 3 ? (Math.sqrt(-2 * Math.log(Math.max(1e-9, R))) * 24) / (2 * Math.PI) : null;
    const nights = done.filter(j => j.type === "noche").length;
    return { n: done.length, changes, back, fwd, afterOff, startSd, nightPct: done.length ? nights / done.length : 0 };
  }

  // Viajes para "Ahora": los del período hasta hace `hours`, los recientes
  // traídos en vivo y, si el vehículo está manejando, un viaje en curso.
  const LIVE_STALE_MS = 20 * 60000;
  function liveTrips(model, recent, status, hours, now) {
    const cut = now - hours * H;
    const by = new Map();
    const push = t => { if (!by.has(t.d)) by.set(t.d, []); by.get(t.d).push(t); };
    for (const [, trips] of model.tripsByDevice) for (const t of trips) if (t.s < cut) push(t);
    for (const t of recent || []) if (t.s >= cut) push(t);
    for (const arr of by.values()) arr.sort((a, b) => a.s - b.s);
    for (const st of status || []) {
      // Equipo sin comunicación: su último estado puede ser viejo (no inventar un viaje)
      if (st.comm === false || !st.driving || !(st.since < now)) continue;
      // Estado viejo: DeviceStatusInfo puede quedar en "manejando" con la fecha del último dato
      // (equipo dormido con el motor apagado). Manejando de verdad manda datos cada pocos minutos.
      if (st.at == null || now - st.at > LIVE_STALE_MS) continue;
      const arr = by.get(st.d) || [];
      const last = arr[arr.length - 1];
      if (last && last.e > st.since) continue; // el viaje ya está registrado
      const r = st.r || (last && st.since - last.e < H ? last.r : null);
      if (!r) continue;
      push({ d: st.d, r, s: st.since, e: now, dh: (now - st.since) / H, km: 0, live: true });
    }
    return by;
  }


  // Vehículo sin comunicación: si el último vehículo del conductor dejó de
  // comunicar con MyGeotab después (o cerca) del fin de su último viaje, no
  // se sabe si descansa o sigue manejando: los viajes llegan cuando vuelva a
  // comunicar. Devuelve { d, at } (vehículo y última comunicación) o null.
  function commGap(entry, status, now) {
    const last = entry && entry.list && entry.list[entry.list.length - 1];
    if (!last || !last.trips || !last.trips.length || !status) return null;
    const lt = last.trips[last.trips.length - 1];
    const st = status.find(x => x.d === lt.d);
    if (!st || st.comm !== false) return null;
    // si el vehículo ya lo usa otro conductor, no es su descanso el que falta
    if (st.r && st.r !== lt.r) return null;
    const at = st.at != null ? Math.max(st.at, lt.e) : lt.e;
    if (at >= now) return null;
    return { d: lt.d, at, h: (now - at) / H };
  }


  // ---------- Alertas con intervención obligatoria ----------
  const ALERT_DEFAULT = { on: false, fi_on: true, gf_on: true, desk: true, warn: 90, crit: 100, re_rise: 10, re_hours: 1, noanswer_min: 15, users: "", beep_sec: 20 };
  function alertConfig(settings) { return Object.assign({}, ALERT_DEFAULT, (settings && settings.fatigue_alerts) || {}); }
  const ALERT_RANK = { alerta: 1, critica: 2 };
  // items: conductores en jornada [{ drv, key, F, ... }]; acks: intervenciones registradas
  // [{ drv, key, level, F, at, action }]. Devuelve los que requieren intervención, críticos primero.
  // Después de una intervención se vuelve a avisar si sube de nivel, si el índice sube re_rise puntos,
  // si pasan re_hours horas o, si no contestó, a los noanswer_min minutos.
  // Disparan una alerta: índice de fatiga desde warn (crítica desde crit) y fatiga detectada por la
  // cámara GO Focus en la jornada (siempre crítica). it.fev: horas de esas detecciones.
  function alertsDue(items, acks, cfg, now) {
    const out = [];
    for (const it of items) {
      const fev = cfg.gf_on !== false ? it.fev || [] : [];
      const fi = cfg.fi_on !== false ? (it.F >= cfg.crit ? "critica" : it.F >= cfg.warn ? "alerta" : null) : null;
      const level = fev.length ? "critica" : fi;
      if (!level) continue;
      const last = acks.filter(a => a.drv === it.drv && a.key === it.key).sort((a, b) => b.at - a.at)[0];
      if (last) {
        const again = fev.some(t => t > last.at) || (last.action === "nocontesta" ? now - last.at >= cfg.noanswer_min * MIN
          : ALERT_RANK[level] > (ALERT_RANK[last.level] || 0) || (fi && it.F >= last.F + cfg.re_rise) || now - last.at >= cfg.re_hours * H);
        if (!again) continue;
      }
      out.push({ ...it, level, fev, byIndex: !!fi, last: last || null });
    }
    return out.sort((a, b) => ALERT_RANK[b.level] - ALERT_RANK[a.level] || b.F - a.F);
  }

  // Avance de una jornada abierta contra los límites, con proyección.
  function shiftProgress(j, fz, now) {
    const spanNow = (now - j.s) / H;
    const ratio = spanNow > 0.5 ? j.dh / spanNow : 0.6; // fracción del tiempo que maneja
    const lastE = j.trips[j.trips.length - 1].e;
    const driving = j.trips[j.trips.length - 1].live;
    const sinceLast = driving ? 0 : (now - lastE) / MIN;
    // tirada continua actual (si el último viaje terminó hace menos de 15 min)
    let stint = 0;
    const pm = fz.pause_min || 15;
    if (driving || sinceLast < pm) {
      for (let i = j.trips.length - 1; i >= 0; i--) {
        stint += j.trips[i].dh;
        if (i > 0 && j.trips[i].s - j.trips[i - 1].e >= pm * MIN) break;
      }
    }
    const eta = (remaining, rate) => (remaining <= 0 ? now : rate > 0 ? now + (remaining / rate) * H : null);
    const items = [
      { key: "span", label: "Jornada", v: spanNow, max: fz.max_span, at: j.s + fz.max_span * H },
      { key: "drive", label: "Manejo", v: j.dh, max: fz.max_drive_day, at: eta(fz.max_drive_day - j.dh, ratio) },
      { key: "stint", label: "Manejo continuo", v: stint, max: fz.max_continuous, at: stint > 0 ? eta(fz.max_continuous - stint, 1) : null },
    ].map(x => Object.assign(x, { at: x.at && x.key !== "span" && (x.at > j.s + fz.max_span * H || (!driving && sinceLast > 60)) ? null : x.at })).map(x => Object.assign(x, { pct: x.max > 0 ? x.v / x.max : 0, level: x.v >= x.max ? "rojo" : x.v >= 0.8 * x.max ? "amarillo" : "ok" }));
    // ¿va a manejar en la franja 02–05 h? (turno noche que todavía no llegó a las 02)
    const hNow = new Date(now).getHours();
    const nightAhead = j.type === "noche" && (hNow >= 18 || hNow < 2);
    const worst = items.some(x => x.level === "rojo") ? "rojo" : items.some(x => x.level === "amarillo") ? "amarillo" : "ok";
    return { spanNow, sinceLast, stint, items, nightAhead, worst, driving };
  }



  // ---------- Proyección del índice (Seguimiento) ----------
  // Curva de las próximas horas: si está en jornada, sigue trabajando al ritmo
  // que lleva hasta completar su jornada habitual y después descansa; si está
  // descansando, descansa hasta su próximo arranque habitual y hace su jornada
  // habitual. Devuelve la curva, cuándo cruzaría el umbral alto y la acción.
  function projectIndex(entry, fz, now, horizonH) {
    useParams(fz.P);
    const { list, sim, rs } = entry;
    if (!sim || !list.length) return null;
    const hz = (horizonH || 16) * H;
    const last = list[list.length - 1];
    const open = last.open ? last : null;
    const hb = habitual(list) || { span: fz.max_span, dh: fz.max_drive_day * 0.8, startMin: Math.round(hourOf(last.s) * 60), type: last.type };
    let F = sim.at(now - 1);
    const pts = [[now, F]];
    let crossAt = F >= fz.fi_high ? now : null, peak = F, peakAt = now;
    const step = (t, working, df) => {
      F = fiStep(F, t, working, df, FI.step / H);
      pts.push([t + FI.step, F]);
      if (F > peak) { peak = F; peakAt = t + FI.step; }
      if (crossAt == null && F >= fz.fi_high) crossAt = t + FI.step;
    };
    let workEnd, nextStart = null;
    if (open) {
      const spanNow = (now - open.s) / H;
      const df = spanNow > 0.5 ? Math.min(1, open.dh / spanNow) : 0.7;
      workEnd = Math.max(now, open.s + hb.span * H);
      for (let t = now; t < Math.min(workEnd, now + hz); t += FI.step) step(t, true, df);
      for (let t = workEnd; t < now + hz; t += FI.step) step(t, false, 0);
    } else {
      nextStart = nextAt(hb.startMin, Math.max(now, last.e + H, (rs && rs.inFranco && rs.backAt) || 0));
      const df = hb.span > 0 ? Math.min(1, hb.dh / hb.span) : 0.7;
      const nEnd = nextStart + hb.span * H;
      for (let t = now; t < now + hz; t += FI.step) step(t, t >= nextStart && t < nEnd, df);
    }
    const Fnow = pts[0][1];
    const next = open ? null : nextShiftRisk(list, sim, fz, now, rs);
    // acción sugerida
    let level = "ok", action;
    const hhmm = t => new Date(t).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
    const dayWord = t => (GI.dayKey(t) === GI.dayKey(now) ? "" : GI.dayKey(t) === GI.dayKey(now + 86400000) ? "mañana " : new Date(t).toLocaleDateString("es-AR", { weekday: "short" }) + " ");
    if (open) {
      if (Fnow >= fz.fi_high) { level = "rojo"; action = "Cortar la jornada: el índice ya está en " + Math.round(Fnow); }
      else if (crossAt && crossAt <= workEnd) { level = "amarillo"; action = "Llega a " + fz.fi_high + " a las " + hhmm(crossAt) + ": programar relevo o pausa larga antes"; }
      else if (Fnow >= fz.fi_mod) { level = "amarillo"; action = "Índice moderado: evitar extender la jornada"; }
      else action = "Puede completar su jornada habitual";
    } else if (next) {
      if (next.peak >= fz.fi_high) {
        level = next.restAtStart < (next.needRest || Infinity) ? "rojo" : "amarillo";
        action = next.needRest == null ? "Acortar su próxima jornada: con la habitual pasa de " + fz.fi_high
          : next.restAtStart < next.needRest ? "No asignar antes de " + dayWord(next.lastE + next.needRest * H) + "las " + hhmm(next.lastE + next.needRest * H) + " (necesita " + GI.fmtNum(next.needRest, 1) + " h de descanso)"
          : "Próximo turno alto (" + Math.round(next.peak) + "): evitar madrugada y jornadas largas";
      } else if (next.peak >= fz.fi_mod) { level = "amarillo"; action = "Próximo turno moderado (" + Math.round(next.peak) + ")"; }
      else action = "Sin riesgo para su próximo turno";
    } else action = "Sin datos suficientes";
    if (!open && rs && rs.inFranco && level !== "rojo") { level = "ok"; action = "De franco hasta " + (rs.backAt ? new Date(rs.backAt).toLocaleDateString("es-AR", { weekday: "short", day: "numeric", month: "short" }) : "–") + " (" + rs.label + ")"; }
    return { pts, Fnow, crossAt, peak, peakAt, open, next, nextStart, workEnd, hb, level, action, rs, franco: !open && !!(rs && rs.inFranco), risk: Math.max(peak, next ? next.peak : 0) };
  }

  // ---------- Validación del índice contra eventos de cámara ----------
  const FI_BANDS = ["bajo", "moderado", "alto", "muy alto"];
  // Horas de manejo, km y eventos según la franja del índice en ese momento.
  // Eventos "de fatiga" = categorías de cámara (bostezo, distracción, carril);
  // "otros" = el resto de las infracciones de riesgo (control).
  function fiExposure(res, fz) {
    const bands = FI_BANDS.map(key => ({ key, hours: 0, km: 0, cam: 0, other: 0, byCat: {} }));
    const bins = []; // por 10 puntos: { h, n } para el ajuste
    const bin = F => { const i = Math.min(25, Math.max(0, Math.floor(F / 10))); return bins[i] || (bins[i] = { F: i * 10 + 5, h: 0, n: 0, c: {} }); };
    const bOf = F => FI_BANDS.indexOf(fiLevel(F, fz));
    for (const { list, sim } of res.sims.values()) {
      if (!sim) continue;
      for (const j of list) {
        for (const t of j.trips) {
          const len = t.e - t.s;
          if (!(len > 0)) continue;
          for (let a = t.s; a < t.e; a += 15 * MIN) {
            const b = Math.min(t.e, a + 15 * MIN), f = (b - a) / len, F = sim.at((a + b) / 2);
            const x = bands[bOf(F)];
            x.hours += t.dh * f; x.km += t.km * f; bin(F).h += t.dh * f;
          }
        }
        for (const e of j.cam || []) { const F = sim.at(e.t), x = bands[bOf(F)]; x.cam++; x.byCat[e.cat] = (x.byCat[e.cat] || 0) + 1; const bb = bin(F); bb.n++; bb.c[e.cat] = (bb.c[e.cat] || 0) + 1; }
        for (const e of j.events || []) if (!CAM_CATS.has(e.cat)) bands[bOf(sim.at(e.t))].other++;
      }
    }
    const B = bins.filter(Boolean);
    // los mismos tramos, con los eventos de un solo tipo (para ver qué tipo acompaña al índice)
    const binsOf = cat => B.map(x => ({ F: x.F, h: x.h, n: x.c[cat] || 0 }));
    return { bands, bins: B, binsOf, cam: GI.sum(bands, x => x.cam), hours: GI.sum(bands, x => x.hours) };
  }
  // Ajuste de Poisson: eventos por hora = exp(a + b·F/100). Devuelve b y la
  // log-verosimilitud (para comparar juegos de coeficientes con los mismos datos).
  function poissonFit(bins) {
    const B = bins.filter(x => x.h > 0);
    const N = GI.sum(B, x => x.n), Ht = GI.sum(B, x => x.h);
    if (!(N > 0) || !(Ht > 0)) return null;
    let a = Math.log(N / Ht), b = 0;
    for (let it = 0; it < 40; it++) {
      let ga = 0, gb = 0, haa = 0, hab = 0, hbb = 0;
      for (const x of B) { const z = x.F / 100, mu = x.h * Math.exp(a + b * z); ga += x.n - mu; gb += (x.n - mu) * z; haa += mu; hab += mu * z; hbb += mu * z * z; }
      const det = haa * hbb - hab * hab;
      if (!(det > 1e-12)) break;
      const da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det;
      a += da; b += db;
      if (Math.abs(da) + Math.abs(db) < 1e-9) break;
    }
    let ll = 0, se = null;
    let hbb = 0, haa = 0, hab = 0;
    for (const x of B) { const z = x.F / 100, mu = x.h * Math.exp(a + b * z); ll += x.n * Math.log(mu) - mu; haa += mu; hab += mu * z; hbb += mu * z * z; }
    const det = haa * hbb - hab * hab;
    if (det > 0) se = Math.sqrt(haa / det);
    return { a, b, se, ll, n: N, hours: Ht };
  }
  // Índice al final de una jornada diurna típica (06–16 h, 5 días): para que
  // los umbrales 80/100 sigan significando lo mismo con otros coeficientes.
  function refPeak(P) {
    const prev = FI; useParams(P);
    const base = new Date(2026, 0, 5).getTime(), list = [];
    for (let d = 0; d < 5; d++) {
      let t = base + d * 86400000 + 6 * H; const trips = [];
      for (const [du, pa] of [[3, 0.5], [3, 0.75], [2.5, 0]]) { trips.push({ s: t, e: t + du * H, dh: du, km: du * 70 }); t += (du + pa) * H; }
      list.push({ s: trips[0].s, e: trips[2].e, trips });
    }
    simulateDriver(list);
    FI = prev;
    return list[4].fiPeak;
  }
  const REF_DAY = 67;
  function scaled(P) { const k = REF_DAY / refPeak(P); return Object.assign({}, P, { drive: GI.round(P.drive * k, 3), work: GI.round(P.work * k, 3) }); }
  // Busca los coeficientes que mejor separan los eventos de cámara (asincrónico, con avance).
  async function calibrateIndex(model, ids, driverOk, onProgress) {
    const grid = [];
    for (const amp of [0, 0.15, 0.3, 0.45]) for (const recNight of [0.1, 0.16, 0.24]) for (const dayR of [0.25, 0.45, 0.7]) for (const wr of [0.4, 0.1])
      grid.push(scaled({ drive: 5, work: 5 * wr, amp, recNight, recDay: GI.round(recNight * dayR, 4), recNap: GI.round(recNight * Math.min(1, dayR * 1.4), 4) }));
    const fz0 = fatigueLimits(model.settings);
    const fit = P => {
      const settings = Object.assign({}, model.settings, { fatigue: Object.assign({}, model.settings.fatigue, { fi_params: P }) });
      const res = buildShifts(Object.assign({}, model, { settings }), ids, driverOk);
      const ex = fiExposure(res, res.limits);
      return { P, ex, fit: poissonFit(ex.bins) };
    };
    const current = fit(fz0.P);
    let best = current;
    for (let i = 0; i < grid.length; i++) {
      const r = fit(grid[i]);
      if (r.fit && (!best.fit || r.fit.ll > best.fit.ll)) best = r;
      if (onProgress) onProgress((i + 1) / grid.length);
      await new Promise(ok => setTimeout(ok, 0));
    }
    useParams(fz0.P);
    return { current, best, tried: grid.length };
  }


  // ---------- ¿Quién manejó? Relevos sin llave, con pruebas ----------
  // Una jornada muy larga (j) en un vehículo D suele ser el turno de otro chofer que no pasó su llave.
  // Se buscan pruebas en los viajes de toda la flota (fin de viaje = stopPoint) y en las llaves:
  //  · llegada: otro conductor llega en otro vehículo y se detiene junto a D (D parado); D arranca
  //    después y el vehículo en que llegó se va con otro conductor o queda ahí → ese conductor se quedó.
  //  · el chofer de la jornada pasa su llave en otro vehículo mientras D anda, o lejos de D.
  //  · vuelve: se pasa otra vez su llave en D, o llega a D en otro vehículo → fin del tramo.
  //  · salida: otro conductor pasa su llave en un vehículo junto a D al terminar el tramo.
  //  · la velocidad media cambia mucho (solo confirma).
  const NEAR_KM = 0.3, FAR_KM = 2;
  function distKm(a, b) {
    if (!a || !b || a.x == null || b.x == null || a.y == null || b.y == null) return null;
    const r = Math.PI / 180, dLat = (b.y - a.y) * r, dLon = (b.x - a.x) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.y * r) * Math.cos(b.y * r) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  // primer índice con t.s > x (viajes ordenados por inicio)
  function upper(trips, x) { let lo = 0, hi = trips.length; while (lo < hi) { const m = (lo + hi) >> 1; if (trips[m].s <= x) lo = m + 1; else hi = m; } return lo; }
  // dónde estaba un vehículo en t: detenido al final de su último viaje, o andando (desde / hacia)
  function posAt(trips, t) {
    const i = upper(trips, t) - 1;
    if (i < 0) return null;
    const tr = trips[i];
    if (tr.e > t) return { moving: true, from: i > 0 ? trips[i - 1] : null, to: tr };
    return { moving: false, p: tr, since: tr.e };
  }
  const minDist = (pt, pos) => {
    if (!pos) return null;
    if (!pos.moving) return distKm(pt, pos.p);
    const a = distKm(pt, pos.from), b = distKm(pt, pos.to);
    return a == null ? b : b == null ? a : Math.min(a, b);
  };
  // Viajes con llave de un conductor en otros vehículos (no D) que se superponen con [a, b]:
  // si manejaba otro vehículo, no pudo manejar D en ese rato. Se ignoran los movimientos mínimos.
  function busyElsewhere(tripsByDevice, D, drv, a, b, fz) {
    const out = [];
    if (!drv || !(b > a)) return out;
    for (const [O, trips] of tripsByDevice) {
      if (O === D) continue;
      for (let i = Math.max(0, upper(trips, a - 12 * H) - 1); i < trips.length && trips[i].s < b; i++) {
        const t = trips[i];
        // superposición de más de 5 min (los bordes de un relevo se tocan)
        if (t.r !== drv || Math.min(t.e, b) - Math.max(t.s, a) < 5 * MIN || isMicro(t, fz)) continue;
        const L = out[out.length - 1];
        if (L && L.dev === O && t.s - L.e < H) { L.e = Math.max(L.e, t.e); continue; }
        out.push({ dev: O, s: t.s, e: t.e });
      }
    }
    return out.sort((x, y) => x.s - y.s);
  }
  // Paradas de D dentro de la jornada: posibles puntos de relevo (cortas incluidas).
  function stopsOf(dTrips, s, e) {
    const out = [];
    for (let i = 1; i < dTrips.length; i++) {
      const p = dTrips[i - 1], t = dTrips[i];
      if (t.s < s || p.e > e) continue;
      if (t.s - p.e >= MIN) out.push({ a: p.e, b: t.s, h: (t.s - p.e) / H, x: p.x, y: p.y, before: p.r || null, after: t.r || null });
    }
    return out;
  }
  // Pruebas a favor y en contra de que `drv` haya manejado D de `from` a `to`.
  function identCheck(j, tripsByDevice, keys, D, drv, from, to, o) {
    o = o || {};
    const fz = o.fz || {};
    const pro = [], con = [];
    if (!drv || from == null || to == null) return { pro, con };
    const dTrips = tripsByDevice.get(D) || [];
    for (const c of busyElsewhere(tripsByDevice, D, drv, from, to, fz))
      con.push({ kind: "ocupado", strong: true, drv, dev: c.dev, t: Math.max(c.s, from), s: c.s, e: c.e });
    // estuvo junto a D (llegó o pasó su llave cerca) en las horas antes del tramo, con D parado
    let near = null;
    for (const [O, trips] of tripsByDevice) {
      if (O === D) continue;
      for (let i = Math.max(0, upper(trips, from - 8 * H) - 1); i < trips.length && trips[i].s < from + 15 * MIN; i++) {
        const t = trips[i];
        if (t.r !== drv || t.x == null || t.e < from - 8 * H || t.e > from + 15 * MIN) continue;
        const p = posAt(dTrips, t.e);
        if (!p || p.moving) continue;
        const km = distKm(t, p.p);
        if (km != null && km <= NEAR_KM && (!near || t.e > near.t)) near = { kind: "cerca", strong: true, drv, dev: O, t: t.e, km, dep: (dTrips[upper(dTrips, t.e)] || {}).s || null };
      }
    }
    if (near) pro.push(near);
    // ya manejó este mismo vehículo con su llave (ese día o los anteriores)
    const own = dTrips.filter(t => t.r === drv && t.s >= j.s - 72 * H && t.s < to && !isMicro(t, fz));
    if (own.length) {
      const days = new Set(own.map(t => GI.dayKey(t.s)));
      pro.push({ kind: "mismo", strong: false, drv, t: own[own.length - 1].s, n: own.length, days: days.size, last: own[own.length - 1] });
    }
    // horario habitual en D
    const hb = (o.habits || []).find(h => h.drv === drv);
    if (hb) {
      const d = new Date(from), m = d.getHours() * 60 + d.getMinutes();
      const diff = Math.min(Math.abs(m - hb.startMin) % 1440, 1440 - Math.abs(m - hb.startMin) % 1440);
      if (diff <= 120) pro.push({ kind: "habito", strong: false, drv, startMin: hb.startMin, n: hb.n });
    }
    // se fue del vehículo al terminar el tramo
    for (const k of keys || []) {
      if (k.r !== drv || k.d === D || k.t < to - H || k.t > to + 6 * H) continue;
      const po = posAt(tripsByDevice.get(k.d) || [], k.t), pd = posAt(dTrips, k.t);
      if (!po || po.moving || !pd) continue;
      const km = minDist(po.p, pd);
      if (km != null && km <= NEAR_KM) { pro.push({ kind: "salida", strong: false, drv, dev: k.d, t: k.t }); break; }
    }
    return { pro, con };
  }
  function identInfer(j, tripsByDevice, keys, o) {
    o = o || {};
    const fz = o.fz || {};
    const by = new Map();
    for (const t of j.trips || []) by.set(t.d, (by.get(t.d) || 0) + (t.dh || 0) + 1e-6);
    const D = [...by.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0])[0] || (j.devices || [])[0];
    const dTrips = (tripsByDevice && tripsByDevice.get(D)) || [];
    if (!D || !dTrips.length) return null;
    const proofs = [];
    const drvKeys = (keys || []).filter(k => k.r === j.drv).sort((a, b) => a.t - b.t);
    const stops = stopsOf(dTrips, j.s, j.e);
    // fin del tramo: vuelve a pasar su llave en D, o llega a D en otro vehículo
    const backFrom = from => {
      let back = null;
      const re = drvKeys.find(k => k.d === D && k.t > from + 30 * MIN && k.t <= j.e + 30 * MIN);
      if (re) back = { t: re.t, how: "llave" };
      for (const [O, trips] of tripsByDevice) {
        if (O === D) continue;
        for (let i = Math.max(0, upper(trips, from) - 1); i < trips.length && trips[i].s < j.e + 6 * H; i++) {
          const t = trips[i];
          if (t.r !== j.drv || t.e <= from + 30 * MIN || t.e > j.e + 6 * H || (back && t.e >= back.t)) continue;
          const p = posAt(dTrips, t.e);
          if (p && !p.moving && (distKm(t, p.p) ?? 99) <= NEAR_KM) { back = { t: t.e, how: "llega", dev: O }; break; }
        }
      }
      return back;
    };
    // el fin del tramo es el final del último viaje de D antes del regreso (no el arranque siguiente)
    const lastEnd = (from, lim) => { let e = null; for (const t of dTrips) { if (t.s >= from - MIN && t.s < lim && t.r === j.drv) e = Math.max(e || 0, t.e); } return e; };
    // 1) llegadas de otro conductor junto a D parado (en otro vehículo, o pasando su llave cerca)
    const arrivals = [], excluded = new Map();
    for (const [O, trips] of tripsByDevice) {
      if (O === D || !trips.length) continue;
      for (let i = Math.max(0, upper(trips, j.s - 6 * H) - 1); i < trips.length && trips[i].s < j.e; i++) {
        const t = trips[i];
        if (!t.r || t.r === j.drv || t.x == null || t.e < j.s + H || t.e > j.e - H) continue;
        const p = posAt(dTrips, t.e);
        if (!p || p.moving) continue;
        const dk = distKm(t, p.p);
        if (dk == null || dk > NEAR_KM) continue;
        const dep = dTrips[upper(dTrips, t.e)];
        if (!dep || dep.s - t.e > 3 * H || dep.s > j.e - H) continue;
        // un viaje sin conductor identificado no es "otro conductor": no dice si se quedó
        const next = trips[i + 1];
        const leftWith = next && next.r && next.r !== t.r && next.s < dep.s + 30 * MIN ? next.r : null;
        arrivals.push({ t: t.e, dev: O, drv: t.r, km: dk, dep: dep.s, leftWith });
      }
    }
    // por conductor, la última llegada antes de que D arranque
    const byDrv = new Map();
    for (const a of arrivals) { const b = byDrv.get(a.drv + "|" + a.dep); if (!b || a.t > b.t) byDrv.set(a.drv + "|" + a.dep, a); }
    // primero quien ya manejó D con su llave en los días previos o suele trabajar en este horario
    const recentOwn = new Map(); // otros conductores que manejaron D con su llave en los días previos
    for (const t of dTrips) if (t.r && t.r !== j.drv && t.s >= j.s - 72 * H && t.s < j.e && !isMicro(t, fz)) recentOwn.set(t.r, (recentOwn.get(t.r) || 0) + 1);
    const known = d => (recentOwn.has(d) ? 2 : 0) + ((o.others || []).some(h => h.drv === d) ? 1 : 0);
    const cand = [...byDrv.values()].sort((a, b) => (!!a.leftWith - !!b.leftWith) || (known(b.drv) - known(a.drv)) || (a.t - b.t));
    // 2) descartar a quien manejaba otro vehículo con su llave durante el tramo
    let arrival = null, back = null;
    for (const a of cand) {
      const bk = backFrom(a.dep);
      const to = Math.min(bk ? bk.t : j.e, j.e);
      const busy = busyElsewhere(tripsByDevice, D, a.drv, a.dep, to, fz);
      if (busy.length) { if (!excluded.has(a.drv)) excluded.set(a.drv, { drv: a.drv, busy, arrival: a }); continue; }
      if (!arrival) { a.stays = true; arrival = a; back = bk; }
    }
    // 3) el chofer de la jornada en otro vehículo (mientras D anda, o lejos de D)
    let away = null;
    const awayFrom = arrival ? arrival.dep : j.s + 2 * H;
    for (const k of drvKeys) {
      if (k.d === D || k.t < awayFrom || k.t > j.e + 30 * MIN) continue;
      const pd = posAt(dTrips, k.t), po = posAt((tripsByDevice && tripsByDevice.get(k.d)) || [], k.t);
      const here = po && !po.moving ? po.p : null;
      const km = here ? minDist(here, pd) : null;
      if ((pd && pd.moving) || (km != null && km > FAR_KM)) { away = { t: k.t, dev: k.d, km, moving: !!(pd && pd.moving) }; break; }
    }
    let from = arrival ? arrival.dep : null;
    if (from == null && away) {
      const pd = posAt(dTrips, away.t);
      from = pd && pd.moving ? pd.to.s : (dTrips[upper(dTrips, away.t)] || {}).s || null;
    }
    const habitOk = o.habit && o.habit.from != null && !(o.habit.drv && busyElsewhere(tripsByDevice, D, o.habit.drv, o.habit.from, o.habit.to || j.e, fz).length);
    if (from == null && habitOk) from = o.habit.from;
    if (from == null) return { D, conf: "baja", proofs, from: null, to: null, other: habitOk ? o.habit.drv || null : null, stops, excluded: [...excluded.values()], candidates: cands([], o, recentOwn, excluded) };
    if (!arrival) back = backFrom(from);
    let to = back ? back.t : habitOk && o.habit.to != null && o.habit.to > from ? o.habit.to : j.e;
    to = Math.min(to, j.e);
    const le = lastEnd(from, to + MIN);
    if (le != null && le > from) to = le;
    // 4) salida: otro conductor pasa su llave junto a D al final del tramo
    let departure = null;
    for (const k of keys || []) {
      if (!k.r || k.r === j.drv || k.d === D || k.t < to - H || k.t > to + 6 * H || excluded.has(k.r)) continue;
      const po = posAt((tripsByDevice && tripsByDevice.get(k.d)) || [], k.t), pd = posAt(dTrips, k.t);
      if (!po || po.moving || !pd) continue;
      const km = minDist(po.p, pd);
      if (km != null && km <= NEAR_KM && !busyElsewhere(tripsByDevice, D, k.r, from, to, fz).length) { departure = { t: k.t, dev: k.d, drv: k.r }; break; }
    }
    const other = (arrival && arrival.drv) || (departure && departure.drv) || (habitOk && o.habit.drv) || null;
    // 5) forma de manejar: velocidad media en D antes del tramo y dentro
    const spd = list => { const km = list.reduce((a, t) => a + (t.km || 0), 0), dh = list.reduce((a, t) => a + (t.dh || 0), 0); return dh > 0.5 ? km / dh : null; };
    const inJ = dTrips.filter(t => t.s >= j.s - MIN && t.s <= j.e && (t.km || 0) > 1);
    const vIn = spd(inJ.filter(t => t.s >= from && t.s < to)), vOut = spd(inJ.filter(t => t.s < from || t.s >= to));
    const style = vIn && vOut && (vIn / vOut >= 1.25 || vIn / vOut <= 0.8) ? { vIn, vOut } : null;
    // confianza
    let score = 0;
    if (arrival) { score += 2; proofs.push({ kind: "llegada", strong: true, t: arrival.t, ...arrival }); }
    if (away) { score += 2; proofs.push({ kind: "lejos", strong: true, ...away }); }
    if (departure) { if (!other || departure.drv === other) score += 1; proofs.push({ kind: "salida", strong: false, ...departure }); }
    if (back) { score += 1; proofs.push({ kind: "vuelve", strong: false, ...back }); }
    if (other && recentOwn.has(other)) score += 1;
    if (style) proofs.push({ kind: "estilo", strong: false, ...style });
    const conf = score >= 4 ? "alta" : score >= 2 ? "media" : "baja";
    if (!proofs.length && habitOk) proofs.push({ kind: "habito", strong: false, drv: o.habit.drv });
    const tramo = dTrips.filter(t => t.r === j.drv && t.s >= from - MIN && t.s < to);
    const candList = (arrival ? [{ drv: arrival.drv, why: "llego", t: arrival.t, dev: arrival.dev }] : [])
      .concat(cand.filter(a => a !== arrival && !excluded.has(a.drv)).map(a => ({ drv: a.drv, why: "paso", t: a.t, dev: a.dev })))
      .concat(departure ? [{ drv: departure.drv, why: "salio", t: departure.t, dev: departure.dev }] : []);
    return { D, from, to, other, conf, score, proofs, arrival, away, back, departure, style, stops, excluded: [...excluded.values()],
      n: tramo.length, km: tramo.reduce((a, t) => a + (t.km || 0), 0), dh: tramo.reduce((a, t) => a + (t.dh || 0), 0),
      snaps: dTrips.filter(t => t.s >= j.s - MIN && t.s <= j.e).map(t => t.s).concat([j.e]),
      candidates: cands(candList, o, recentOwn, excluded) };
  }
  function cands(list, o, recentOwn, excluded) {
    const out = new Map();
    for (const c of list) if (c.drv && !out.has(c.drv)) out.set(c.drv, c);
    for (const [drv, n] of recentOwn || []) if (!out.has(drv)) out.set(drv, { drv, why: "mismo", n });
    for (const h of (o && o.others) || []) if (h.drv && !out.has(h.drv)) out.set(h.drv, { drv: h.drv, why: "habito", h });
    for (const x of (excluded && excluded.values()) || []) if (!out.has(x.drv)) out.set(x.drv, { drv: x.drv, why: "ocupado", busy: x.busy });
    return [...out.values()];
  }
  Object.assign(GI, { fatigueRules, FATIGUE_RULES_DEFAULT, identInfer, identCheck, identStops: stopsOf, busyElsewhere, distKm, commGap, alertsDue, alertConfig, ALERT_DEFAULT, rosterOf, projectIndex, FI_DEFAULT, FI_BANDS, fiExposure, poissonFit, calibrateIndex, FATIGUE_SIGNALS: SIGNALS, FATIGUE_DEFAULT, IOGP365, iogpStatus, iogpChanges, applyIogp, FATIGUE_CAM_CATS: CAM_CATS, buildShifts, isMicro, shiftProgress, liveTrips, fatigueLimits, fiLevel, openShiftIndex, nextShiftRisk, _fat: { overlapHours, nightFrac, circ, fiWork, fiRest, simulateDriver, habitual } });
})(window.GI);
