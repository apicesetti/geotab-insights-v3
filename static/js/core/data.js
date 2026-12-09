// Capa de datos: lectura de MyGeotab con caché por día en IndexedDB.
//
// Idea central para que cargue rápido: los datos de un día que ya terminó
// (viajes, excepciones, lecturas de combustible) prácticamente no cambian.
// Se guardan YA COMPACTADOS por día; al volver a abrir el add-in solo se
// piden a la API los días que faltan y los últimos 2 días (que todavía
// pueden recibir datos atrasados). Cambiar la granularidad, los filtros o
// los perfiles no vuelve a consultar la API: se recalcula en memoria.
//
// Paginación: se piden rangos de fechas acotados; si una respuesta llega al
// resultsLimit se parte el rango a la mitad y se vuelve a pedir (no depende
// de sortBy, que no es uniforme entre tipos de entidad).
(function (GI) {
  "use strict";

  const DB_NAME = "gi3_cache";
  const DB_VERSION = 1;
  const LIMIT = 50000;
  const RECENT_TTL_MS = 15 * 60 * 1000;
  const SETTLE_MS = 48 * 3600 * 1000;      // un día se considera "cerrado" 48 h después de terminar
  const CATALOG_TTL_MS = 6 * 3600 * 1000;
  const MAX_RUN_DAYS = 7;
  const CONCURRENCY = 3;
  const PER_DEVICE_MAX = 150; // cada vehículo es 1 llamada (cuota Geotab: 5.000/min)
  const CAP_STEP = () => window.GI_CAP_STEP || 1000;

  // Vehículos de los grupos del alcance (Device sí respeta groups e incluye
  // subgrupos). fromDate: también los que estuvieron activos en el período.
  async function scopeDeviceIds(api, groupIds, from) {
    const res = await api.call("Get", {
      typeName: "Device",
      search: { ...(groupIds.length ? { groups: groupIds.map(id => ({ id })) } : {}), fromDate: from.toISOString() },
      propertySelector: { fields: ["id"], isIncluded: true },
    });
    return [...new Set((res || []).map(d => d.id).filter(Boolean))];
  }

  const FUEL_DIAG = "DiagnosticDeviceTotalFuelId";
  const IDLE_FUEL_DIAG = "DiagnosticDeviceTotalIdleFuelId";

  let dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of ["days", "locs", "meta"]) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: "k" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null); // sin IndexedDB (modo privado): seguimos sin caché
    });
    return dbPromise;
  }

  async function idbGetMany(store, keys) {
    const db = await openDb();
    if (!db || !keys.length) return new Map();
    return new Promise(resolve => {
      const out = new Map();
      const tx = db.transaction(store, "readonly");
      const os = tx.objectStore(store);
      for (const k of keys) {
        const r = os.get(k);
        r.onsuccess = () => { if (r.result) out.set(k, r.result); };
      }
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => resolve(out);
    });
  }

  async function idbPutMany(store, items) {
    const db = await openDb();
    if (!db || !items.length) return;
    return new Promise(resolve => {
      const tx = db.transaction(store, "readwrite");
      const os = tx.objectStore(store);
      for (const it of items) os.put(it);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async function clearCache() {
    const db = await openDb();
    if (!db) return;
    await new Promise(resolve => {
      const tx = db.transaction(["days", "meta"], "readwrite");
      tx.objectStore("days").clear();
      tx.objectStore("meta").clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  // ---------- Catálogos (Device, Group, Rule, User) ----------
  // Se piden solo los campos necesarios (propertySelector) y se guarda en
  // caché la versión compacta: en bases grandes (miles de usuarios) el objeto
  // completo pesa decenas de MB.
  async function cachedCatalog(api, database, typeName, params, fields, compact, force) {
    const k = database + "|cat4|" + typeName;
    if (!force) {
      const hit = (await idbGetMany("meta", [k])).get(k);
      if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.v;
    }
    const base = { typeName, ...(params || {}) };
    let raw;
    try {
      raw = await getAllById(api, typeName, base.search, fields, 10000);
    } catch (e) {
      // Si la base no acepta orden por id o propertySelector, un Get simple.
      raw = await api.call("Get", base);
    }
    const v = (raw || []).map(compact);
    await idbPutMany("meta", [{ k, v, at: Date.now() }]);
    return v;
  }

  // Reglas: solo Custom y Stock. Geotab crea una regla "ZoneStop" por cada
  // zona (en tsbsa son ~24.000); no sirven acá y traerlas trababa la carga.
  async function cachedRules(api, database, force) {
    const k = database + "|cat3|Rule";
    if (!force) {
      const hit = (await idbGetMany("meta", [k])).get(k);
      if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.v;
    }
    const sel = { propertySelector: { fields: ["id", "name", "baseType"], isIncluded: true } };
    let rules;
    try {
      const res = await api.multiCall(["Custom", "Stock"].map(bt => ["Get", { typeName: "Rule", search: { baseType: bt }, ...sel }]));
      rules = [].concat(...res.map(r => r || []));
    } catch (e) {
      rules = ((await api.call("Get", { typeName: "Rule", ...sel })) || []).filter(r => r.baseType !== "ZoneStop");
    }
    const v = rules.filter(r => r.baseType !== "ZoneStop").map(r => ({ id: r.id, name: r.name || r.id, baseType: r.baseType }));
    await idbPutMany("meta", [{ k, v, at: Date.now() }]);
    return v;
  }

  // Trae todos los registros de un tipo sin fecha, paginando por id (páginas
  // chicas y con solo los campos necesarios). Corta cuando una página vuelve
  // vacía (resultsLimit no garantiza que una página corta sea la última).
  async function getAllById(api, typeName, search, fields, pageSize) {
    const out = [];
    let offset = null;
    const sel = fields ? { propertySelector: { fields, isIncluded: true } } : {};
    for (let guard = 0; guard < 200; guard++) {
      const page = await api.call("Get", {
        typeName, resultsLimit: pageSize || 10000, ...(search ? { search } : {}), ...sel,
        sort: { sortBy: "id", sortDirection: "asc", offset },
      });
      if (!page || !page.length) break;
      const lastId = page[page.length - 1].id;
      if (lastId === offset) break; // sin avance: la base ignora el orden
      out.push(...page);
      offset = lastId;
    }
    return out;
  }

  async function loadCatalogs(api, database, force) {
    const [groups, devices, rules, drivers] = await Promise.all([
      cachedCatalog(api, database, "Group", null, ["id", "name", "children"],
        g => ({ id: g.id, name: g.name || g.id, children: (g.children || []).map(GI.idOf) }), force),
      cachedCatalog(api, database, "Device", null, ["id", "name", "serialNumber", "groups"],
        d => ({ id: d.id, name: d.name || d.id, serial: d.serialNumber || "", groups: (d.groups || []).map(GI.idOf) }), force),
      cachedRules(api, database, force),
      cachedCatalog(api, database, "User", { search: { isDriver: true } }, ["id", "name", "firstName", "lastName", "driverGroups"],
        u => ({ id: u.id, name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.name || u.id, login: u.name || "",
          groups: (u.driverGroups || []).map(GI.idOf).filter(Boolean) }), force).catch(() => []),
    ]);
    return { groups, devices, rules, drivers, zones: null };
  }

  // ---------- Zonas (para recorridos) ----------
  // Hay bases con decenas de miles de zonas: se piden solo las del área donde
  // anduvieron los vehículos (searchArea) y después de mostrar el tablero.
  function zoneBbox(points) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of points) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    return [x0, y0, x1, y1];
  }

  // Tipos de zona (para elegir cuáles cuentan en los recorridos).
  const BUILTIN_ZONE_TYPES = [
    { id: "ZoneTypeCustomerId", name: "Cliente" }, { id: "ZoneTypeOfficeId", name: "Oficina" }, { id: "ZoneTypeHomeId", name: "Casa" },
  ];
  async function loadZoneTypes(api) {
    let list = [];
    try { list = (await api.call("Get", { typeName: "ZoneType" })) || []; } catch (e) { list = []; }
    const out = list.map(t => ({ id: t.id, name: t.name || t.id }));
    for (const b of BUILTIN_ZONE_TYPES) if (!out.some(t => t.id === b.id)) out.unshift(b);
    return out;
  }

  async function loadZones(api, database, area) {
    const r = v => Math.round(v * 2) / 2;
    const box = area ? { left: r(area[0]) - 0.5, bottom: r(area[1]) - 0.5, right: r(area[2]) + 0.5, top: r(area[3]) + 0.5 } : null;
    const k = database + "|zones3|" + (box ? [box.left, box.bottom, box.right, box.top].join(",") : "all");
    const hit = (await idbGetMany("meta", [k])).get(k);
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.v;
    const sel = { propertySelector: { fields: ["id", "name", "points", "zoneTypes"], isIncluded: true } };
    const LIM = 10000;
    let raw = [];
    if (box) {
      // Si un área llega al límite, se parte en 4 y se piden las 4 juntas (un multiCall).
      const seen = new Map();
      let pending = [box];
      for (let guard = 0; pending.length && guard < 12; guard++) {
        const batch = pending.splice(0, 40);
        const res = await api.multiCall(batch.map(b => ["Get", { typeName: "Zone", resultsLimit: LIM, search: { searchArea: b }, ...sel }]));
        batch.forEach((b, i) => {
          const page = res[i] || [];
          for (const z of page) seen.set(z.id, z);
          if (page.length >= LIM && b.right - b.left > 0.01) {
            const mx = (b.left + b.right) / 2, my = (b.bottom + b.top) / 2;
            pending.push({ left: b.left, bottom: b.bottom, right: mx, top: my }, { left: mx, bottom: b.bottom, right: b.right, top: my },
              { left: b.left, bottom: my, right: mx, top: b.top }, { left: mx, bottom: my, right: b.right, top: b.top });
          }
        });
      }
      raw = [...seen.values()];
    } else {
      raw = await getAllById(api, "Zone", null, ["id", "name", "points", "zoneTypes"], LIM);
    }
    const v = raw.filter(z => (z.points || []).length >= 3).map(z => {
      const pts = z.points.map(p => [p.x, p.y]);
      return { id: z.id, name: z.name || z.id, pts, bbox: zoneBbox(pts), types: (z.zoneTypes || []).map(GI.idOf).filter(Boolean) };
    });
    await idbPutMany("meta", [{ k, v, at: Date.now() }]);
    return v;
  }


  // ---------- Fetch por rango con partición automática ----------
  // calls: [{key, typeName, search}] -- se resuelven en un multiCall; los que
  // llegan al límite se parten a la mitad y se repiten.
  async function getRangeMulti(api, calls, from, to, onProgress) {
    const out = new Map(calls.map(c => [c.key, []]));
    let pending = calls.map(c => ({ ...c, from, to }));
    while (pending.length) {
      const batch = pending.splice(0, 50);
      const build = withSel => batch.map(c => ["Get", {
        typeName: c.typeName,
        resultsLimit: LIMIT,
        search: { ...c.search, fromDate: c.from.toISOString(), toDate: c.to.toISOString() },
        ...(withSel && c.fields ? { propertySelector: { fields: c.fields, isIncluded: true } } : {}),
      }]);
      let res;
      try {
        res = await api.multiCall(build(true));
      } catch (e) {
        // Si la base no acepta propertySelector para algún tipo, se repite sin él.
        if (!batch.some(c => c.fields)) throw e;
        res = await api.multiCall(build(false));
      }
      batch.forEach((c, i) => {
        const page = res[i] || [];
        const arr = out.get(c.key);
        for (const r of page) arr.push(r);
        // El servidor puede cortar antes del resultsLimit pedido (Trip: 25.000),
        // así que una página "redonda" se toma como cortada. Se parte el rango
        // en tramos de tiempo y se vuelven a pedir (los duplicados se
        // descartan por id). No se sigue "desde el último registro": sin
        // filtro de vehículo la API ordena por vehículo y no por fecha, y
        // seguir desde esa fecha perdía los datos de los demás vehículos.
        const cut = page.length >= LIMIT || (page.length >= CAP_STEP() && page.length % CAP_STEP() === 0);
        if (!cut || c.to - c.from <= 60000) return;
        const parts = c.to - c.from > 6 * 3600000 ? 4 : 2;
        const step = Math.floor((c.to - c.from) / parts);
        for (let q = 0; q < parts; q++) {
          const f = new Date(c.from.getTime() + q * step);
          const t = q === parts - 1 ? c.to : new Date(c.from.getTime() + (q + 1) * step);
          pending.push({ ...c, from: f, to: t });
        }
      });
      if (onProgress) onProgress();
    }
    return out;
  }

  function dayIsSettled(dk, at) {
    const end = GI.addDays(GI.parseDayKey(dk), 1).getTime();
    return at - end > SETTLE_MS;
  }

  function cacheValid(entry, dk) {
    if (!entry) return false;
    return dayIsSettled(dk, entry.at) || Date.now() - entry.at < RECENT_TTL_MS;
  }

  // Agrupa días faltantes en tramos contiguos de hasta MAX_RUN_DAYS.
  function missingRuns(dayKeys, validSet) {
    const runs = [];
    let cur = null;
    for (const dk of dayKeys) {
      if (validSet.has(dk)) { cur = null; continue; }
      if (cur && cur.length < MAX_RUN_DAYS) cur.push(dk);
      else { cur = [dk]; runs.push(cur); }
    }
    return runs;
  }

  // Genérico: datasets = [{scope, typeName, search, dateOf(rec)->Date, compact(recs)->value}]
  // Devuelve { [scope]: Map(dayKey -> compact value) }.
  async function fetchDaily(api, database, datasets, dayKeys, progress) {
    const keyOf = (scope, dk) => database + "|v4|" + scope + "|" + dk;
    const allKeys = [];
    for (const ds of datasets) for (const dk of dayKeys) allKeys.push(keyOf(ds.scope, dk));
    const cached = await idbGetMany("days", allKeys);

    const result = {};
    // runKey -> {days, datasets[]}: agrupa por tramo para pedir varias reglas en un mismo multiCall
    const runsByKey = new Map();
    for (const ds of datasets) {
      const m = new Map();
      const valid = new Set();
      for (const dk of dayKeys) {
        const entry = cached.get(keyOf(ds.scope, dk));
        if (cacheValid(entry, dk)) { m.set(dk, entry.v); valid.add(dk); }
      }
      result[ds.scope] = m;
      for (const run of missingRuns(dayKeys, valid)) {
        const rk = run[0] + "|" + run[run.length - 1];
        if (!runsByKey.has(rk)) runsByKey.set(rk, { days: run, datasets: [] });
        runsByKey.get(rk).datasets.push(ds);
      }
    }

    const runs = [...runsByKey.values()];
    const totalSteps = runs.reduce((s, r) => s + r.datasets.length, 0);
    let done = 0;
    if (progress) progress(0, totalSteps);

    await GI.pool(runs, CONCURRENCY, async run => {
      const from = GI.parseDayKey(run.days[0]);
      const to = GI.addDays(GI.parseDayKey(run.days[run.days.length - 1]), 1);
      // perDevice: la API no filtra ese tipo por grupo (Trip), así que se
      // pide un Get por vehículo del alcance, todos en el mismo multiCall.
      const calls = [];
      for (const ds of run.datasets) {
        if (ds.perDevice) for (const id of ds.perDevice) calls.push({ key: ds.scope, typeName: ds.typeName, search: { ...ds.search, deviceSearch: { id } }, fields: ds.fields, dateOf: ds.dateOf });
        else calls.push({ key: ds.scope, typeName: ds.typeName, search: ds.search, fields: ds.fields, dateOf: ds.dateOf });
      }
      const fetched = await getRangeMulti(api, calls, from, to);
      const toStore = [];
      const at = Date.now();
      for (const ds of run.datasets) {
        const byDay = new Map(run.days.map(dk => [dk, []]));
        const seen = new Set();
        for (const rec of fetched.get(ds.scope) || []) {
          if (rec.id && seen.has(rec.id)) continue;
          if (rec.id) seen.add(rec.id);
          if (ds.keep && !ds.keep(rec)) continue;
          const d = ds.dateOf(rec);
          if (!d) continue;
          const bucket = byDay.get(GI.dayKey(d));
          if (bucket) bucket.push(rec);
        }
        for (const [dk, recs] of byDay) {
          const v = ds.compact(recs);
          result[ds.scope].set(dk, v);
          toStore.push({ k: keyOf(ds.scope, dk), v, at });
        }
        done++;
        if (progress) progress(done, totalSteps);
      }
      await idbPutMany("days", toStore);
    });
    return result;
  }

  // ---------- Compactadores ----------
  function compactTrips(recs) {
    return recs.map(t => {
      const drv = GI.idOf(t.driver);
      return {
        i: t.id,
        d: GI.idOf(t.device),
        r: drv && drv !== "UnknownDriverId" && drv !== "NoDriverId" ? drv : null,
        s: new Date(t.start).getTime(),
        e: new Date(t.stop).getTime(),
        km: GI.round(t.distance || 0, 3),
        dh: GI.round(GI.durationToHours(t.drivingDuration), 4),
        ih: GI.round(GI.durationToHours(t.idlingDuration), 4),
        x: t.stopPoint ? GI.round(t.stopPoint.x, 5) : null,
        y: t.stopPoint ? GI.round(t.stopPoint.y, 5) : null,
      };
    });
  }

  function compactExceptions(recs) {
    const out = [];
    for (const ev of recs) {
      if (/Invalid/i.test(ev.state || "")) continue;
      const drv = GI.idOf(ev.driver);
      out.push({
        i: ev.id,
        d: GI.idOf(ev.device),
        r: drv && drv !== "UnknownDriverId" && drv !== "NoDriverId" ? drv : null,
        t: new Date(ev.activeFrom).getTime(),
        h: GI.round(GI.durationToHours(ev.duration), 4),
      });
    }
    return out;
  }

  // Lecturas de un contador acumulado -> por vehículo: primera y última del día.
  function compactCounter(recs) {
    const byDev = {};
    for (const r of recs) {
      const d = GI.idOf(r.device);
      const v = Number(r.data);
      if (!d || Number.isNaN(v)) continue;
      const t = new Date(r.dateTime).getTime();
      const cur = byDev[d];
      if (!cur) byDev[d] = { ft: t, fv: v, lt: t, lv: v };
      else {
        if (t < cur.ft) { cur.ft = t; cur.fv = v; }
        if (t > cur.lt) { cur.lt = t; cur.lv = v; }
      }
    }
    return byDev;
  }

  // ---------- Carga principal ----------
  // ruleIds: reglas mapeadas. Devuelve datos crudos compactados por día.
  // scopeGroupIds: si viene, la API filtra por esos grupos (deviceSearch) y
  // la caché se guarda aparte para ese alcance. Clave en flotas grandes.
  // opts.withFuel = false: no espera el combustible (se carga aparte con
  // loadFuel), así el tablero aparece con viajes e infracciones primero.
  async function loadPeriod(api, database, fromKey, toKey, ruleIds, onProgress, scopeGroupIds, opts) {
    const withFuel = !opts || opts.withFuel !== false;
    const dayKeys = GI.dayRange(fromKey, toKey);
    const scopeIds = (scopeGroupIds || []).filter(Boolean).slice().sort();
    const scopeKey = scopeIds.length ? "|g:" + scopeIds.join(",") : "";
    const devSearch = scopeIds.length ? { deviceSearch: { groups: scopeIds.map(id => ({ id })) } } : {};
    // Combustible: 3 días extra hacia atrás para tener el valor del contador
    // al arrancar el período.
    const fuelDays = GI.dayRange(GI.dayKey(GI.addDays(GI.parseDayKey(fromKey), -3)), toKey);

    // Trip ignora deviceSearch.groups (devuelve toda la flota). Con alcance por
    // grupo se resuelven los vehículos del grupo y se pide por vehículo; si son
    // muchos, se trae la flota y se filtra acá.
    let tripExtra = {};
    if (scopeIds.length) {
      const devIds = await scopeDeviceIds(api, scopeIds, GI.parseDayKey(fromKey));
      const set = new Set(devIds);
      tripExtra = devIds.length <= PER_DEVICE_MAX
        ? { perDevice: devIds }
        : { keep: r => set.has(GI.idOf(r.device)) };
    }
    // Trip con propertySelector: solo los campos que se usan (~5 veces menos datos).
    const tripsDs = [{ scope: "trip2" + scopeKey, typeName: "Trip", search: {}, ...tripExtra,
      fields: ["id", "device", "driver", "start", "stop", "distance", "drivingDuration", "idlingDuration", "stopPoint"],
      dateOf: r => new Date(r.start), compact: compactTrips }];
    const excDs = ruleIds.map(rid => ({
      scope: "exc:" + rid + scopeKey, typeName: "ExceptionEvent", search: { ruleSearch: { id: rid }, ...devSearch },
      dateOf: r => new Date(r.activeFrom), compact: compactExceptions,
    }));
    const fuelDs = [FUEL_DIAG, IDLE_FUEL_DIAG].map(diag => ({
      scope: "sd:" + diag + scopeKey, typeName: "StatusData", search: { diagnosticSearch: { id: diag }, ...devSearch },
      dateOf: r => new Date(r.dateTime), compact: compactCounter,
    }));

    const steps = { trip: [0, 1], exc: [0, excDs.length ? 1 : 0], fuel: [0, withFuel ? 1 : 0] };
    const report = () => {
      if (!onProgress) return;
      const done = steps.trip[0] + steps.exc[0] + steps.fuel[0];
      const total = steps.trip[1] + steps.exc[1] + steps.fuel[1];
      onProgress(total ? done / total : 1, steps);
    };
    const prog = name => (d, t) => { steps[name] = [d, t || 0]; report(); };

    const [trips, exc, fuel] = await Promise.all([
      fetchDaily(api, database, tripsDs, dayKeys, prog("trip")),
      excDs.length ? fetchDaily(api, database, excDs, dayKeys, prog("exc")) : Promise.resolve({}),
      withFuel ? fetchDaily(api, database, fuelDs, fuelDays, prog("fuel")).catch(() => ({})) : Promise.resolve({}),
    ]);

    const exceptions = [];
    for (const rid of ruleIds) {
      const m = exc["exc:" + rid + scopeKey];
      if (!m) continue;
      for (const arr of m.values()) for (const ev of arr) exceptions.push({ ...ev, rule: rid });
    }
    const tripList = [];
    for (const arr of trips["trip2" + scopeKey].values()) for (const t of arr) tripList.push(t);

    return {
      fromKey, toKey, dayKeys,
      trips: tripList,
      exceptions,
      fuelDaily: fuel["sd:" + FUEL_DIAG + scopeKey] || new Map(),
      idleFuelDaily: fuel["sd:" + IDLE_FUEL_DIAG + scopeKey] || new Map(),
      scopeGroupIds: scopeIds,
      fuelDays,
      fuelPending: !withFuel,
    };
  }

  // ---------- Combustible por cortes diarios (flotas grandes) ----------
  // En vez de bajar todas las lecturas del contador, se pide su valor a las
  // 00:00 de cada día (Get con fromDate = toDate devuelve el valor
  // interpolado en ese instante). Día N = valor(N+1 00:00) - valor(N 00:00).
  // Desactivado por defecto: cada corte es una llamada y Geotab admite 5.000
  // por minuto por usuario (en tsbsa, toda la flota = ~95.000 llamadas y
  // OverLimitException). Se deja solo para pruebas con window.GI_FUEL_BOUNDARY_MIN.
  const BOUNDARY_FLEET_MIN = Infinity;
  const BOUNDARY_BATCH = 250;
  const BOUNDARY_CONCURRENCY = 4;

  async function loadFuelBoundaries(api, database, fuelDays, devIds, scopeKey, onProgress) {
    const diags = [FUEL_DIAG, IDLE_FUEL_DIAG];
    // Cortes: 00:00 de cada día y 00:00 del día siguiente al último (si ya pasó).
    const now = Date.now();
    const nextKey = GI.dayKey(GI.addDays(GI.parseDayKey(fuelDays[fuelDays.length - 1]), 1));
    const bounds = [...fuelDays, nextKey].filter(dk => GI.parseDayKey(dk).getTime() <= now);
    // El día en curso cierra con el valor "ahora" (no se guarda en caché).
    const NOW_KEY = "@now";
    if (GI.parseDayKey(nextKey).getTime() > now) bounds.push(NOW_KEY);
    const timeOf = dk => (dk === NOW_KEY ? new Date(now) : GI.parseDayKey(dk));
    const keyOf = (diag, dk) => database + "|sdb:" + diag + scopeKey + "|" + dk;
    const allKeys = [];
    for (const diag of diags) for (const dk of bounds) allKeys.push(keyOf(diag, dk));
    const cached = await idbGetMany("days", allKeys);
    const values = new Map(diags.map(d => [d, new Map()])); // diag -> dk -> {dev: value}
    const missing = new Map(diags.map(d => [d, []]));
    for (const diag of diags) for (const dk of bounds) {
      const e = dk === NOW_KEY ? null : cached.get(keyOf(diag, dk));
      if (cacheValid(e, dk)) values.get(diag).set(dk, e.v);
      else missing.get(diag).push(dk);
    }

    let total = 0, done = 0;
    const tick = n => { done += n; if (onProgress) onProgress(total ? Math.min(1, done / total) : 1); };
    const fetchBounds = async (diag, dks, devs) => {
      const calls = [];
      for (const dk of dks) {
        const t = timeOf(dk).toISOString();
        for (const id of devs) calls.push({ dk, id, t });
      }
      const got = new Map(dks.map(dk => [dk, {}]));
      const batches = [];
      for (let i = 0; i < calls.length; i += BOUNDARY_BATCH) batches.push(calls.slice(i, i + BOUNDARY_BATCH));
      await GI.pool(batches, BOUNDARY_CONCURRENCY, async batch => {
        const res = await api.multiCall(batch.map(c => ["Get", {
          typeName: "StatusData", resultsLimit: 1,
          search: { deviceSearch: { id: c.id }, diagnosticSearch: { id: diag }, fromDate: c.t, toDate: c.t },
        }]));
        batch.forEach((c, i) => {
          const r = (res[i] || [])[0];
          const v = r ? Number(r.data) : NaN;
          if (!Number.isNaN(v)) got.get(c.dk)[c.id] = v;
        });
        tick(batch.length);
      });
      const at = Date.now();
      const store = [];
      for (const [dk, v] of got) { values.get(diag).set(dk, v); if (dk !== NOW_KEY) store.push({ k: keyOf(diag, dk), v, at }); }
      await idbPutMany("days", store);
      return got;
    };

    // Sondeo: el corte más reciente para todos los vehículos; los que no
    // tienen el contador no se consultan en el resto de los días.
    const probeDk = bounds.filter(dk => dk !== NOW_KEY).pop();
    let withData = new Set();
    for (const diag of diags) {
      const v = values.get(diag).get(probeDk);
      if (v) Object.keys(v).forEach(id => withData.add(id));
    }
    const needProbe = diags.filter(d => missing.get(d).includes(probeDk));
    const rest = new Map(diags.map(d => [d, missing.get(d).filter(dk => dk !== probeDk)]));
    total = needProbe.length * devIds.length;
    if (needProbe.length) {
      for (const diag of needProbe) {
        const got = await fetchBounds(diag, [probeDk], devIds);
        Object.keys(got.get(probeDk)).forEach(id => withData.add(id));
      }
    } else if (!withData.size) {
      // Sin corte reciente en caché ni datos: se usan todos.
      withData = new Set(devIds);
    }
    const devs = devIds.filter(id => withData.has(id));
    for (const diag of diags) total += rest.get(diag).length * devs.length;
    if (onProgress) onProgress(total ? done / total : 1);
    for (const diag of diags) if (rest.get(diag).length && devs.length) await fetchBounds(diag, rest.get(diag), devs);

    // A formato diario {dev: {ft, fv, lt, lv}} (mismo que compactCounter).
    const toDaily = diag => {
      const m = new Map();
      const vals = values.get(diag);
      for (let i = 0; i < bounds.length - 1; i++) {
        const a = vals.get(bounds[i]) || {}, b = vals.get(bounds[i + 1]) || {};
        const ft = timeOf(bounds[i]).getTime(), lt = timeOf(bounds[i + 1]).getTime();
        const day = {};
        for (const id in b) if (a[id] != null) day[id] = { ft, fv: a[id], lt, lv: b[id] };
        m.set(bounds[i], day);
      }
      return m;
    };
    return { fuelDaily: toDaily(FUEL_DIAG), idleFuelDaily: toDaily(IDLE_FUEL_DIAG) };
  }

  async function loadFuel(api, database, fromKey, toKey, scopeGroupIds, onProgress) {
    const scopeIds = (scopeGroupIds || []).filter(Boolean).slice().sort();
    const scopeKey = scopeIds.length ? "|g:" + scopeIds.join(",") : "";
    const fuelDays0 = GI.dayRange(GI.dayKey(GI.addDays(GI.parseDayKey(fromKey), -3)), toKey);
    // Más de 300 vehículos en el alcance: valor del contador en cada corte diario.
    const devIds = await scopeDeviceIds(api, scopeIds, GI.parseDayKey(fuelDays0[0]));
    if (devIds.length > (window.GI_FUEL_BOUNDARY_MIN || BOUNDARY_FLEET_MIN)) {
      const r = await loadFuelBoundaries(api, database, fuelDays0, devIds, scopeKey, onProgress);
      return { ...r, fuelDays: fuelDays0, fuelMode: "cortes" };
    }
    const devSearch = scopeIds.length ? { deviceSearch: { groups: scopeIds.map(id => ({ id })) } } : {};
    const fuelDays = GI.dayRange(GI.dayKey(GI.addDays(GI.parseDayKey(fromKey), -3)), toKey);
    const fuelDs = [FUEL_DIAG, IDLE_FUEL_DIAG].map(diag => ({
      scope: "sd:" + diag + scopeKey, typeName: "StatusData", search: { diagnosticSearch: { id: diag }, ...devSearch },
      dateOf: r => new Date(r.dateTime), compact: compactCounter,
    }));
    const fuel = await fetchDaily(api, database, fuelDs, fuelDays, (d, t) => onProgress && onProgress(t ? d / t : 1)).catch(() => ({}));
    return {
      fuelDaily: fuel["sd:" + FUEL_DIAG + scopeKey] || new Map(),
      idleFuelDaily: fuel["sd:" + IDLE_FUEL_DIAG + scopeKey] || new Map(),
      fuelDays,
    };
  }

  // Ubicación de eventos (para el mapa de calor): el LogRecord más cercano a
  // activeFrom. Se pide solo al abrir el mapa y se cachea por id de evento.
  // Trazado GPS de un recorrido (un vehículo entre dos instantes), reducido a
  // ~1500 puntos. Se guarda en este navegador para no volver a pedirlo.
  async function loadTrace(api, deviceId, from, to) {
    const k = "trace|" + deviceId + "|" + from + "|" + to;
    const hit = (await idbGetMany("locs", [k])).get(k);
    if (hit && hit.pts) return hit.pts;
    const recs = (await api.call("Get", {
      typeName: "LogRecord", resultsLimit: 50000,
      search: { deviceSearch: { id: deviceId }, fromDate: new Date(from).toISOString(), toDate: new Date(to).toISOString() },
    })) || [];
    const all = recs.filter(r => r.latitude || r.longitude).sort((a, b) => (a.dateTime < b.dateTime ? -1 : 1)).map(r => [GI.round(r.latitude, 5), GI.round(r.longitude, 5)]);
    const step = Math.max(1, Math.ceil(all.length / 1500));
    const pts = all.filter((_, i) => i % step === 0 || i === all.length - 1);
    await idbPutMany("locs", [{ k, pts }]);
    return pts;
  }

  async function loadEventLocations(api, events, onProgress) {
    const keys = events.map(e => "loc|" + e.i);
    const cached = await idbGetMany("locs", keys);
    const out = new Map();
    const missing = [];
    for (const ev of events) {
      const hit = cached.get("loc|" + ev.i);
      if (hit) { if (hit.x != null) out.set(ev.i, [hit.y, hit.x]); }
      else missing.push(ev);
    }
    const batches = [];
    // Lotes de 100 consultas por multiCall, 4 en paralelo, ventana de ±45 s.
    for (let i = 0; i < missing.length; i += 100) batches.push(missing.slice(i, i + 100));
    let done = 0;
    if (onProgress) onProgress(missing.length ? 0 : 1, out);
    await GI.pool(batches, 4, async batch => {
      const res = await api.multiCall(batch.map(ev => ["Get", {
        typeName: "LogRecord", resultsLimit: 4,
        search: { deviceSearch: { id: ev.d }, fromDate: new Date(ev.t - 45000).toISOString(), toDate: new Date(ev.t + 45000).toISOString() },
      }]));
      const store = [];
      batch.forEach((ev, i) => {
        const recs = (res[i] || []).filter(r => r.latitude || r.longitude);
        let best = null;
        for (const r of recs) {
          const dt = Math.abs(new Date(r.dateTime).getTime() - ev.t);
          if (!best || dt < best.dt) best = { dt, x: r.longitude, y: r.latitude };
        }
        if (best) out.set(ev.i, [best.y, best.x]);
        store.push({ k: "loc|" + ev.i, x: best ? best.x : null, y: best ? best.y : null });
      });
      await idbPutMany("locs", store);
      done += batch.length;
      // Se informa el avance con lo ya ubicado, así el mapa se va dibujando.
      if (onProgress) onProgress(done / missing.length, out);
    });
    return out;
  }

  // Límites de velocidad de las reglas (valores "más de X" de su condición), por regla.
  async function loadRuleLimits(api, ruleIds) {
    const ids = [...new Set(ruleIds)].filter(Boolean);
    const out = new Map();
    if (!ids.length) return out;
    const res = await api.multiCall(ids.map(id => ["Get", { typeName: "Rule", search: { id } }]));
    ids.forEach((id, i) => {
      const r = (res[i] || [])[0];
      const vals = [];
      const walk = c => { if (!c || typeof c !== "object") return; if (/IsValueMoreThan/.test(c.conditionType || "") && c.value > 0) vals.push(+c.value); (c.children || []).forEach(walk); };
      walk(r && r.condition);
      out.set(id, [...new Set(vals)].sort((a, b) => a - b));
    });
    return out;
  }
  // Velocidad real de un evento: GPS del vehículo mientras duró (máxima y trazado).
  async function loadEventSpeed(api, ev) {
    const from = ev.t - 5000, to = ev.t + Math.max(30, (ev.h || 0) * 3600) * 1000 + 5000;
    const recs = (await api.call("Get", { typeName: "LogRecord", resultsLimit: 5000,
      search: { deviceSearch: { id: ev.d }, fromDate: new Date(from).toISOString(), toDate: new Date(to).toISOString() } })) || [];
    let max = null, at = null;
    const pts = [];
    for (const r of recs) {
      if (r.latitude || r.longitude) pts.push([r.latitude, r.longitude]);
      if (r.speed != null && (max == null || r.speed > max)) { max = r.speed; at = new Date(r.dateTime).getTime(); }
    }
    return { max, at, pts, n: recs.length };
  }

  // Fatiga "Ahora": viajes de las últimas horas (sin caché, toda la flota
  // visible) y estado en vivo de cada vehículo (¿está manejando? ¿desde cuándo?).
  async function loadRecentTrips(api, hours) {
    const to = new Date(), from = new Date(to.getTime() - hours * 3600000);
    const res = await getRangeMulti(api, [{ key: "t", typeName: "Trip", search: {},
      fields: ["id", "device", "driver", "start", "stop", "distance", "drivingDuration", "idlingDuration", "stopPoint"],
      dateOf: r => new Date(r.start) }], from, to);
    const seen = new Set();
    return compactTrips(res.get("t").filter(r => !seen.has(r.id) && seen.add(r.id)));
  }

  // Identificaciones de conductor (llave, NFC, app) de unos vehículos en un rango.
  async function loadDriverChanges(api, devIds, from, to) {
    const calls = devIds.map(d => ["Get", { typeName: "DriverChange", resultsLimit: 5000, search: { deviceSearch: { id: d }, fromDate: new Date(from).toISOString(), toDate: new Date(to).toISOString() } }]);
    const res = calls.length ? await api.multiCall(calls) : [];
    const out = [];
    res.forEach(list => { for (const c of list || []) { const r = GI.idOf(c.driver); out.push({ t: new Date(c.dateTime).getTime(), d: GI.idOf(c.device), r: r && r !== "UnknownDriverId" && r !== "NoDriverId" ? r : null, type: c.type }); } });
    return out.sort((a, b) => a.t - b.t);
  }

  // Identificaciones de toda la flota en varios rangos (una llamada múltiple): para ver quién llegó o se
  // fue de un vehículo durante una jornada dudosa. Caché en memoria por rango redondeado a la hora.
  const _dcCache = new Map();
  async function loadDriverChangesWindows(api, wins) {
    const keyOf = w => Math.floor(w[0] / 3600000) + "|" + Math.ceil(w[1] / 3600000);
    const need = [...new Set(wins.map(keyOf))].filter(k => !_dcCache.has(k));
    if (need.length) {
      const calls = need.map(k => { const [a, b] = k.split("|").map(Number); return ["Get", { typeName: "DriverChange", resultsLimit: 50000,
        search: { fromDate: new Date(a * 3600000).toISOString(), toDate: new Date(b * 3600000).toISOString() } }]; });
      const res = [];
      for (let i = 0; i < calls.length; i += 20) res.push(...((await api.multiCall(calls.slice(i, i + 20))) || []));
      need.forEach((k, i) => {
        const out = [];
        for (const c of res[i] || []) { const r = GI.idOf(c.driver); out.push({ t: new Date(c.dateTime).getTime(), d: GI.idOf(c.device), r: r && r !== "UnknownDriverId" && r !== "NoDriverId" ? r : null, type: c.type }); }
        _dcCache.set(k, out.sort((a, b) => a.t - b.t));
      });
    }
    return wins.map(w => _dcCache.get(keyOf(w)) || []);
  }

  // Eventos recientes de unas reglas (fatiga detectada por cámara) para las alertas en vivo.
  async function loadRecentRuleEvents(api, ruleIds, hours) {
    if (!ruleIds || !ruleIds.length) return [];
    const from = new Date(Date.now() - hours * 3600000).toISOString();
    const res = await api.multiCall(ruleIds.map(id => ["Get", { typeName: "ExceptionEvent", resultsLimit: 5000, search: { ruleSearch: { id }, fromDate: from } }]));
    const out = [];
    (res || []).forEach((list, i) => { for (const x of list || []) { const r = GI.idOf(x.driver); out.push({ t: new Date(x.activeFrom).getTime(), d: GI.idOf(x.device), drv: r && r !== "UnknownDriverId" && r !== "NoDriverId" ? r : null, rule: ruleIds[i] }); } });
    return out.sort((a, b) => a.t - b.t);
  }

  async function loadDriveStatus(api) {
    const recs = (await api.call("Get", { typeName: "DeviceStatusInfo",
      propertySelector: { fields: ["device", "driver", "isDriving", "isDeviceCommunicating", "currentStateDuration", "dateTime"], isIncluded: true } })) || [];
    return recs.map(r => {
      const drv = GI.idOf(r.driver);
      return { d: GI.idOf(r.device), r: drv && drv !== "UnknownDriverId" && drv !== "NoDriverId" ? drv : null,
        driving: !!r.isDriving, since: Date.now() - GI.durationToHours(r.currentStateDuration) * 3600000, at: r.dateTime ? new Date(r.dateTime).getTime() : null,
        comm: r.isDeviceCommunicating !== false };
    });
  }


  // Cámaras asociadas a un vehículo (Geotab Video: GO Focus y cámaras de partners como Surfsight).
  // Camera (Geotab Video): trae cameraSerialNumber, vendor, model, deviceSerialNumber (serie del GO
  // del vehículo), activeFrom/activeTo. El vehículo se encuentra por la serie del GO.
  const camOf = c => ({ serial: c.cameraSerialNumber, name: c.model || c.cameraSerialNumber, model: c.model || "", status: String(c.status || ""), vendor: c.vendor || c.cameraVendor || "",
    dev: GI.idOf(c.device) || c.deviceId || null, goSerial: c.deviceSerialNumber || null, devName: c.deviceName || null,
    active: !c.activeTo || Date.parse(c.activeTo) > Date.now() });
  let camCache = null; // { at, devKey, map }
  // Todas las cámaras activas de la base, por vehículo.
  async function loadAllCameras(api, devices) {
    const devKey = (devices || []).length;
    if (camCache && camCache.devKey === devKey && Date.now() - camCache.at < 10 * 60000) return camCache.map;
    const raw = (await api.call("Get", { typeName: "Camera", search: {} })) || [];
    const r = raw.map(camOf).filter(c => c.serial && c.active);
    const bySerial = new Map((devices || []).filter(d => d.serial).map(d => [String(d.serial).toUpperCase(), d.id]));
    const byName = new Map((devices || []).map(d => [d.name, d.id]));
    const out = new Map();
    out.diag = { total: raw.length, withSerial: r.length, keys: raw[0] ? Object.keys(raw[0]).join(", ") : "" };
    for (const c of r) {
      const id = c.dev || (c.goSerial && bySerial.get(String(c.goSerial).toUpperCase())) || byName.get(c.devName);
      if (!id) continue;
      if (!out.has(id)) out.set(id, []);
      out.get(id).push(c);
    }
    // Estado de conexión: el servicio de cámaras de Geotab (el mismo que usa el add-in de configuración
    // de cámaras) informa por cámara el estado y la última conexión real. Si no responde, queda sin estado.
    try {
      const st = await cameraStatusByGo();
      for (const list of out.values()) for (const c of list) {
        const m = st.get(String(c.goSerial || "").toUpperCase() + "|" + (/surf|lytx/i.test(c.vendor) ? "surfsight" : "smarterai"));
        if (m) { c.status = m.status || c.status; c.lastConn = m.lastConn || null; c.imei = m.imei || null; }
      }
      out.diag.status = st.size;
    } catch (e) { out.diag.statusErr = String((e && e.message) || e); }
    camCache = { at: Date.now(), devKey, map: out };
    return out;
  }
  // Servicio de cámaras de Geotab (interno, el que usa MyGeotab): se autentica con la sesión de MyGeotab.
  const MEDIA = "https://media-services.geotab.com/api";
  function mediaHeaders() {
    const ss = GI._mgSession;
    if (!ss || !ss.sessionId) throw new Error("sin sesión de MyGeotab");
    return { "X-MyGeotab-Database": encodeURIComponent(ss.database), "X-MyGeotab-Username": ss.userName,
      "X-MyGeotab-SessionId": ss.sessionId, "X-MyGeotab-Path": ss.server || "my.geotab.com" };
  }
  // Algunas llamadas del servicio son GET y otras POST (OrganizationToken responde 405 a GET):
  // se prueba GET y, si el método no está permitido, POST sin cuerpo.
  async function mediaGet(path) {
    let res = await fetch(MEDIA + path, { headers: mediaHeaders() });
    if (res.status === 405) res = await fetch(MEDIA + path, { method: "POST", headers: { ...mediaHeaders(), "Content-Type": "application/json" }, body: "{}" });
    if (!res.ok) throw new Error("HTTP " + res.status + " en " + path);
    return res.json();
  }
  // Video en vivo Surfsight: token de la organización (MyGeotab lo pide igual) y lentes activas.
  async function surfsightToken() {
    const r = await mediaGet("/OrganizationToken");
    const d = (r && r.data) || r || {};
    if (!d.token || !d.organizationId) throw new Error("el servicio de cámaras no devolvió el token");
    return { token: d.token, orgId: d.organizationId };
  }
  async function surfsightLenses(imei) {
    const r = await mediaGet("/Surfsight/ActiveCameras/" + encodeURIComponent(imei));
    return ((r && r.data) || r || []).map(x => x.cameraId).filter(x => x != null);
  }
  // Consumo de datos del video en vivo (como MyGeotab: cada ~30 s por lente, para el límite del plan).
  async function surfsightConsumption(imei, token) {
    const res = await fetch("https://api-prod.surfsight.net/mediacore_api/api/device-data-consumption/" + encodeURIComponent(imei) + "/live-video", {
      method: "PATCH", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ videoSessionInSeconds: 30, validation: true }) });
    return res.status;
  }
  async function cameraStatusByGo() {
    const res = await fetch(MEDIA + "/DeviceMappings", { headers: mediaHeaders() });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const out = new Map();
    for (const m of (await res.json()) || []) {
      if (!m.associatedDeviceSerialNumber) continue;
      const lastConn = (m.partnerMetaData && m.partnerMetaData.LastConnectedAt) || null;
      out.set(String(m.associatedDeviceSerialNumber).toUpperCase() + "|" + String(m.partnerId || "").toLowerCase(), { status: String(m.deviceStatus || ""), lastConn, imei: m.partnerDeviceId || null });
    }
    return out;
  }
  // Cámaras de un vehículo (de la lista completa, que queda en memoria 10 min).
  async function loadCameras(api, devId, devices) {
    const m = await loadAllCameras(api, devices);
    return m.get(devId) || [];
  }

  Object.assign(GI, {
    loadRecentRuleEvents,
    loadRuleLimits, loadEventSpeed, loadCameras, loadAllCameras, surfsightToken, surfsightLenses, surfsightConsumption, loadRecentTrips, loadDriveStatus, loadDriverChanges, loadDriverChangesWindows,
    loadCatalogs, loadZones, loadZoneTypes, loadPeriod, loadFuel, loadEventLocations, loadTrace, clearCache,
    _idbGetMany: idbGetMany, _idbPutMany: idbPutMany,
    _compactTrips: compactTrips, _compactExceptions: compactExceptions, _compactCounter: compactCounter, _loadFuelBoundaries: loadFuelBoundaries, _missingRuns: missingRuns, _getRangeMulti: getRangeMulti,
  });
})(window.GI);
