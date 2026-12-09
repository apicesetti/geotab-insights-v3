// Descargas en CSV (se abren en Excel): lista completa de conductores con su exposición (km y horas de
// manejo) e infracciones del período, y el detalle por conductor y mes.
(function (GI) {
  "use strict";
  const html = GI.html;

  // CSV para Excel en español: separador ";", coma decimal y BOM para que respete los acentos.
  const num = (v, d) => (v == null || !isFinite(v) ? "" : (+v).toFixed(d || 0).replace(".", ","));
  const cell = v => { const s = v == null ? "" : String(v); return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const toCsv = rows => "﻿" + rows.map(r => r.map(cell).join(";")).join("\r\n");
  const stamp = () => new Date().toISOString().slice(0, 10);

  function groupNames(view, ids) {
    const byId = new Map((view.model.cat.groups || []).map(g => [g.id, g.name]));
    return (ids || []).map(id => byId.get(id) || "").filter(Boolean).join(", ");
  }

  // Todos los conductores de la base (aunque no hayan manejado en el período) + "Sin conductor identificado".
  function driversCsv(view, coach) {
    const rows = new Map(view.dRows.map(r => [r.id, r]));
    const cats = (GI.CATEGORIES || []).filter(c => c.kind === "riesgo" && view.dRows.some(r => (r.evByCat || {})[c.key]));
    const tOf = c => +new Date(c.at || c.created || c.updated_at || 0) || 0;
    const lastCoach = id => (coach || []).filter(c => c.drv === id).sort((a, b) => tOf(b) - tOf(a))[0];
    const head = ["Conductor", "Usuario", "Grupos", "Vehículos", "Km", "Horas de manejo", "Velocidad media (km/h)", "Horas de ralentí",
      "Infracciones", "Infracciones cada 100 km", "Infracciones cada 10 h", "Índice de riesgo (pts/100 km)", ...cats.map(c => c.label), "Coaching (último)", "Estado del coaching"];
    const out = [head];
    const all = [...(view.model.cat.drivers || [])].sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));
    const line = (d, r) => {
      const km = r ? r.km : 0, h = r ? r.drivingH || 0 : 0, n = r ? r.events : 0, lc = d && lastCoach(d.id);
      return [d ? d.name : "Sin conductor identificado", d ? d.login : "", d ? groupNames(view, d.groups) : "", r ? r.vehicles : 0,
        num(km, 0), num(h, 1), h > 0 ? num(km / h, 0) : "", num(r ? r.idleH : 0, 1), n, km > 0 ? num((n / km) * 100, 2) : "", h > 0 ? num((n / h) * 10, 2) : "",
        r && r.risk != null ? num(r.risk, 2) : "", ...cats.map(c => (r && r.evByCat[c.key]) || 0),
        lc && tOf(lc) ? new Date(tOf(lc)).toLocaleDateString("es-AR") : "", lc ? lc.status || "" : ""];
    };
    for (const d of all) if (!view.driverOk || view.driverOk(d.id)) out.push(line(d, rows.get(d.id)));
    const unk = rows.get("_unknown"); if (unk) out.push(line(null, unk));
    return toCsv(out);
  }

  // Detalle por conductor y mes: km, horas de manejo e infracciones (registro para auditorías).
  function monthlyCsv(view) {
    const m = view.model, out = [["Conductor", "Mes", "Km", "Horas de manejo", "Infracciones", "Infracciones cada 100 km", "Infracciones cada 10 h"]];
    for (const [drv, cells] of m.drvCells) {
      if (view.driverOk && !view.driverOk(drv) && drv !== "_unknown") continue;
      const by = new Map();
      for (const [ck, c] of cells) {
        const [dev, dk] = ck.split("|");
        if (!view.ids.has(dev)) continue;
        const mk = dk.slice(0, 7);
        if (!by.has(mk)) by.set(mk, { km: 0, h: 0, n: 0 });
        const x = by.get(mk); x.km += c.km || 0; x.h += c.dh || 0; x.n += c.n || 0;
      }
      const name = drv === "_unknown" ? "Sin conductor identificado" : m.driverName.get(drv) || drv;
      for (const [mk, x] of [...by.entries()].sort()) {
        if (x.km <= 0 && x.n === 0) continue;
        out.push([name, mk, num(x.km, 0), num(x.h, 1), x.n, x.km > 0 ? num((x.n / x.km) * 100, 2) : "", x.h > 0 ? num((x.n / x.h) * 10, 2) : ""]);
      }
    }
    out.splice(1, out.length - 1, ...out.slice(1).sort((a, b) => String(a[0]).localeCompare(String(b[0]), "es", { numeric: true }) || String(a[1]).localeCompare(String(b[1]))));
    return toCsv(out);
  }

  function DriversDownload({ view }) {
    const dl = (name, text) => GI.downloadText(name, text, "text/csv;charset=utf-8");
    return html`<span className="dl-group">
      <button className="btn" onClick=${async () => { let co = []; try { co = GI.loadCoachList ? await GI.loadCoachList() : []; } catch (e) { co = []; } dl("conductores-" + stamp() + ".csv", driversCsv(view, co)); }} title="Todos los conductores de la base con km, horas de manejo e infracciones del período elegido (se abre en Excel)">⬇ Lista de conductores</button>
      <button className="btn" onClick=${() => dl("conductores-por-mes-" + stamp() + ".csv", monthlyCsv(view))} title="Km, horas de manejo e infracciones por conductor y por mes (se abre en Excel)">⬇ Detalle por mes</button>
    </span>`;
  }

  Object.assign(GI, { DriversDownload, _driversCsv: driversCsv, _monthlyCsv: monthlyCsv });
})(window.GI);
