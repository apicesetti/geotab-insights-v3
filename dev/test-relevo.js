// Caso real anonimizado (29/12/2026; IDs ficticios y coordenadas desplazadas): la jornada del chofer A
// en el vehículo vD quedó abierta 24 h. Según el cliente, A manejó hasta las 16:19 y siguió el chofer B,
// sin pasar su llave. El chofer C paró junto a vD a las 11:14 pero manejaba el v3 con su llave: no puede ser él.
const vm = require("vm"), fs = require("fs"), path = require("path"), assert = require("assert");
const root = path.join(__dirname, "..");
const ctx = { console, Date, Math, JSON }; ctx.window = ctx; ctx.GI = {}; vm.createContext(ctx);
for (const f of ["util", "catalog", "model", "fatigue"]) vm.runInContext(fs.readFileSync(path.join(root, "static/js/core", f + ".js"), "utf8"), ctx);
const GI = ctx.GI;
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/relevo-caso1.json"), "utf8"));
const trips = new Map(Object.entries(raw));
// llaves: el primer viaje de cada tramo con conductor identificado
const keys = [];
for (const [d, L] of trips) { let last = null; for (const t of L) { if (t.r && t.r !== last) keys.push({ t: t.s - 5000, d, r: t.r, type: "DriverKey" }); if (t.r) last = t.r; } }
keys.sort((a, b) => a.t - b.t);
const own = trips.get("vD").filter(t => t.r === "dA");
const j = { key: "j1", drv: "dA", s: own[0].s, e: own[own.length - 1].e, trips: own, devices: ["vD"] };
const inf = GI.identInfer(j, trips, keys, { fz: {} });
const loc = t => new Date(t - 3 * 3600000).toISOString().slice(11, 16);
console.log("propuesto", inf.other, loc(inf.from), "→", loc(inf.to), "conf", inf.conf, "descartados", inf.excluded.map(x => x.drv).join(","));
assert.strictEqual(inf.other, "dB", "debe proponer al chofer B");
assert.ok(inf.excluded.some(x => x.drv === "dC"), "C queda descartado: manejaba el v3");
assert.ok(inf.conf !== "baja", "confianza media o alta");
assert.strictEqual(loc(inf.to), "01:42", "el tramo termina en el último viaje (01:42), no en un arranque posterior");
// el corte que dio el cliente (16:19 → 16:21) aparece entre las paradas
assert.ok(inf.stops.some(s => loc(s.a) === "16:19" && loc(s.b) === "16:21"), "la parada de 2 min de las 16:19 es un corte posible");
// pruebas para la elección del cliente: 16:21 → 01:42 con B
const from = trips.get("vD").find(t => loc(t.s) === "16:21").s;
const chk = GI.identCheck(j, trips, keys, "vD", "dB", from, inf.to, { fz: {} });
console.log("a favor", chk.pro.map(p => p.kind).join(","), "· en contra", chk.con.map(p => p.kind).join(",") || "-");
assert.ok(chk.pro.some(p => p.kind === "mismo"), "ya manejó vD con su llave");
assert.ok(!chk.con.length, "nada en contra para B");
// la propuesta vieja (C desde las 12:29) queda en contra: manejaba el v3 con su llave
const f1229 = trips.get("vD").find(t => loc(t.s) === "12:29").s;
const chkD = GI.identCheck(j, trips, keys, "vD", "dC", f1229, inf.to, { fz: {} });
assert.ok(chkD.con.some(p => p.kind === "ocupado" && p.dev === "v3"), "C: en contra, manejaba el v3");
console.log("ok relevo caso 1");
