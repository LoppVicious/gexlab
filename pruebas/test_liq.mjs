// Pruebas sin red del modelo del mapa de liquidaciones (web/liq-modelo.js). Uso: node --test pruebas/test_liq.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const M = require("../web/liq-modelo.js");

const vela = (t, p, extra = {}) => ({ t, o: p, h: p * 1.001, l: p * 0.999, c: p, v: 100, bv: 50, ...extra });

test("un largo a 10x se liquida cuando el precio cae un 10 % y cuenta como liquidacion prevista", () => {
  const velas = [vela(0, 100), vela(1, 100, { v: 100, bv: 100 })];   // en la vela 1 todo el volumen es comprador
  for (let i = 2; i < 30; i++) velas.push(vela(i, 100));
  velas.push({ t: 30, o: 100, h: 100, l: 85, c: 86, v: 100, bv: 50 });   // caida al 85
  const oi = velas.map((_, i) => (i >= 1 ? 1000 : 0));
  oi[0] = 0;
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], levsPred: [{ L: 10, w: 1 }], anchoPred: 0, vida: 1e9, mm: 0 });
  assert.ok(r.predL[30] > 999 && r.predL[30] < 1001, `prevista ${r.predL[30]}`);   // 1.000 USD de largos a 90
  assert.equal(r.predS.reduce((a, b) => a + b, 0), 0);   // sin cortos: bv = v en la vela 1
  const vivoAntes = r.gL.filter((_, k) => k % r.n === 29).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(vivoAntes - 1000) < 1e-6);
  assert.ok(r.finL.reduce((a, b) => a + b, 0) < 1e-6);   // ya no queda nada vivo
});

test("cuando baja el OI los niveles se reducen en proporcion y la vida media los apaga", () => {
  const velas = Array.from({ length: 10 }, (_, i) => vela(i, 100));
  const oi = [0, 1000, 1000, 500, 500, 500, 500, 500, 500, 500];
  const r = M.calcular(velas, oi, { levs: [{ L: 2, w: 1 }], vida: 1e9 });
  const vivo = (t) => { let s = 0; for (let b = 0; b < r.B; b++) s += r.gL[b * r.n + t] + r.gS[b * r.n + t]; return s; };
  assert.ok(Math.abs(vivo(2) - 1000) < 1e-6 && Math.abs(vivo(3) - 500) < 1e-6);
  const r2 = M.calcular(velas, [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000], { levs: [{ L: 2, w: 1 }], vida: 2 });
  let s = 0; for (let b = 0; b < r2.B; b++) s += r2.gL[b * r2.n + 3] + r2.gS[b * r2.n + 3];
  assert.ok(Math.abs(s - 500) < 1e-6);   // dos velas despues, la mitad
});

test("sin OI se usa el volumen calibrado con el tramo que si lo tiene", () => {
  const velas = Array.from({ length: 20 }, (_, i) => vela(i, 100));
  const oi = velas.map((_, i) => (i < 10 ? null : 1000 + (i - 10) * 100));
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }] });
  assert.equal(r.desdeOI, 10);
  assert.ok(r.calibrado && Math.abs(r.k - 100 / (100 * 100)) < 1e-9);   // 100 USD de OI nuevo por 10.000 negociados
});

test("presion, grupos y ajuste", () => {
  const velas = Array.from({ length: 40 }, (_, i) => vela(i, 100));
  const oi = velas.map((_, i) => i * 10);
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9 });
  const pr = M.presion(r, 100, 0.15);
  assert.ok(pr.arriba > 0 && pr.abajo > 0 && Math.abs(pr.ratio - 1) < 0.01);   // bv = v / 2: simetrico
  const g = M.grupos(r, 100);
  assert.ok(g.arriba[0].p > 108 && g.arriba[0].p < 112 && g.abajo[0].p > 88 && g.abajo[0].p < 92);
  const pred = Array.from({ length: 50 }, (_, i) => i), real = pred.map((x) => x * 2);
  assert.ok(M.ajuste(pred, real).r > 0.99);
  assert.equal(M.ajuste([1, 2], [1, 2]), null);   // pocas velas
});

test("con el OI de cada vela, la reduccion es la fraccion cerrada y lo vivo suma ese OI", () => {
  const velas = Array.from({ length: 10 }, (_, i) => vela(i, 100));
  const oi = [0, 1000, 1000, 500, 500, 500, 500, 500, 500, 500];
  const nivel = [5000, 6000, 6000, 5500, 5500, 5500, 5500, 5500, 5500, 5500];   // OI total: el cambio es neto
  const r = M.calcular(velas, oi, { levs: [{ L: 2, w: 1 }], vida: 1e9, nivel });
  const vivo = (t) => { let s = 0; for (let b = 0; b < r.B; b++) s += r.gL[b * r.n + t] + r.gS[b * r.n + t]; return s; };
  assert.ok(Math.abs(vivo(2) - 6000) < 1e-6 && Math.abs(vivo(3) - 5500) < 1e-6);   // escalado al OI de cada vela
  const fin = r.finL.reduce((a, b) => a + b, 0) + r.finS.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(fin - 5500) < 1e-6 && r.escalado);
});

test("con ancho, cada nivel se reparte en la franja de entradas posibles de su vela", () => {
  const velas = [vela(0, 100), { t: 1, o: 95, h: 105, l: 95, c: 100, v: 100, bv: 100 }];
  for (let i = 2; i < 6; i++) velas.push(vela(i, 100));
  const r = M.calcular(velas, [0, 1000, 1000, 1000, 1000, 1000], { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0, bins: 400, ancho: 0.5 });
  const llenos = []; for (let b = 0; b < r.B; b++) if (r.finL[b] > 0) llenos.push(b);
  assert.ok(llenos.length >= 3, `tramos ${llenos.length}`);   // de 97,5 a 102,5 por 0,9: varios tramos
  const lo = r.bordes[llenos[0]], hi = r.bordes[llenos[llenos.length - 1] + 1];
  assert.ok(lo < 90 && hi > 90 && lo > 86 && hi < 94, `${lo} - ${hi}`);
  assert.ok(Math.abs(r.finL.reduce((a, b) => a + b, 0) - 1000) < 1e-3);   // la cantidad no cambia
});

test("sumar une simbolos por tiempo", () => {
  const m = M.sumar([{ history: [{ t: 1, c: 2 }, { t: 2, c: 3 }] }, { history: [{ t: 1, c: 5 }] }], "c");
  assert.equal(m.get(1), 7); assert.equal(m.get(2), 3);
});

test("lista de niveles: termina al tocarlo el precio o cuando la memoria lo da por cerrado", () => {
  const velas = [vela(0, 100), vela(1, 100)];
  for (let i = 2; i < 30; i++) velas.push(vela(i, 100));
  velas[20] = { t: 20, o: 100, h: 100, l: 89, c: 95, v: 100, bv: 50 };   // toca el largo a 10x (90)
  const oi = velas.map((_, i) => (i >= 1 ? 1000 : 0));
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0 });
  const nv = r.niveles, k = [...Array(nv.N).keys()].find((j) => nv.lado[j] === 0);
  assert.equal(nv.i[k], 1); assert.equal(nv.fin[k], 20); assert.ok(Math.abs(nv.p[k] - 90) < 0.5);
  assert.ok(Math.abs(nv.a[k] - 500) < 1e-6);   // la mitad del OI nuevo (bv = v / 2)
  const r2 = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 2, mm: 0 });   // vida media de 2 velas
  const k2 = [...Array(r2.niveles.N).keys()].find((j) => r2.niveles.lado[j] === 1);   // el corto (110), sin tocar
  assert.equal(r2.niveles.fin[k2], 6);   // a las 4 velas le queda 1/4: se da por cerrado
});

test("rejilla de dibujo: tamano constante mientras el nivel vive", () => {
  const velas = [vela(0, 100), vela(1, 100)];
  for (let i = 2; i < 30; i++) velas.push(vela(i, 100));
  velas[20] = { t: 20, o: 100, h: 100, l: 89, c: 95, v: 100, bv: 50 };
  const oi = velas.map((_, i) => (i >= 1 ? 1000 : 0));
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 10, mm: 0 });
  const col = (t) => { let s = 0; for (let b = 0; b < r.B; b++) s += r.gV[b * r.n + t]; return s; };
  assert.ok(Math.abs(col(2) - 1000) < 1e-3 && Math.abs(col(15) - 1000) < 1e-3);   // sin decaer: largo + corto
  assert.ok(Math.abs(col(21) - 500) < 1e-3);   // el largo, tocado en la vela 20; el corto sigue
});

test("ocultar apalancamientos solo quita sus franjas: tamanos y escala de color no cambian", () => {
  const velas = [];
  for (let i = 0; i < 80; i++) velas.push(vela(i, 100 + 5 * Math.sin(i / 6), { bv: 30 + (i % 7) * 5 }));
  const oi = velas.map((_, i) => 1000 + i * 40 - (i % 9 === 0 ? 150 : 0));
  const nivel = oi.map((x) => x * 3);
  const todo = M.calcular(velas, oi, { vida: 30, nivel });
  const poco = M.calcular(velas, oi, { vida: 30, nivel, ver: [5, 10] });
  assert.equal(poco.topeV, todo.topeV);   // misma escala de color
  for (let k = 0; k < poco.niveles.N; k++) {   // cada nivel visible, con el mismo tamano que con todos
    const j = [...Array(todo.niveles.N).keys()].find((q) => todo.niveles.i[q] === poco.niveles.i[k]
      && todo.niveles.p[q] === poco.niveles.p[k] && todo.niveles.lado[q] === poco.niveles.lado[k]);
    assert.ok(j != null && Math.abs(todo.niveles.a[j] - poco.niveles.a[k]) < 1e-6);
  }
  assert.ok(poco.niveles.N < todo.niveles.N && poco.niveles.N > 0);
  const suma = (r) => r.finL.reduce((a, b) => a + b, 0) + r.finS.reduce((a, b) => a + b, 0);
  assert.ok(suma(poco) < suma(todo));   // lo vivo visible es una parte, no todo el OI
  assert.deepEqual(Array.from(poco.predL), Array.from(todo.predL));   // previstas: todos los apalancamientos
  assert.equal(M.calcular(velas, oi, { ver: [] }), null);
});

test("en el mapa un nivel no vale mas que el OI que sigue abierto desde que nacio", () => {
  const velas = Array.from({ length: 30 }, (_, i) => vela(i, 100));
  const oi = velas.map((_, i) => (i >= 1 ? 1000 : 0));
  const nivel = velas.map((_, i) => (i < 10 ? 4000 : i < 20 ? 1000 : 4000));   // el OI total cae a la cuarta parte y vuelve
  nivel[5] = 100;   // una vela suelta (hueco de datos): no cuenta
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0, nivel });
  const col = (t) => { let s = 0; for (let b = 0; b < r.B; b++) s += r.gV[b * r.n + t]; return s; };
  assert.ok(Math.abs(col(8) / col(3) - 1) < 1e-6);      // el hueco de la vela 5 no lo recorta
  assert.ok(Math.abs(col(12) / col(8) - 0.25) < 1e-6);   // un cuarto del OI: un cuarto del tamano
});

test("una caida del precio con las mismas monedas de OI no cierra posiciones (OI total en USD)", () => {
  // el precio baja de 100 a 90 lejos de los niveles a 10x (liquidacion de largos a 90 y de cortos a 110 tras la vela 1,
  // pero la caida es despues de que nazcan a 100 y va a 95); el OI en monedas no cambia: el total en USD baja un 5 %
  const velas = Array.from({ length: 30 }, (_, i) => vela(i, i < 15 ? 100 : 95));
  const oi = velas.map((_, i) => (i >= 1 ? 1000 : 0));
  const nivel = velas.map((v) => 40 * v.c);
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0, nivel });
  const col = (t) => { let s = 0; for (let b = 0; b < r.B; b++) s += r.gV[b * r.n + t]; return s; };
  assert.ok(Math.abs(col(20) / col(10) - 1) < 1e-6);   // el tope del OI abierto no recorta por el precio
});

test("con giro, una vela con volumen abre posiciones aunque el OI neto no suba, y cierra lo mismo", () => {
  const velas = Array.from({ length: 30 }, (_, i) => vela(i, 100));
  const oi = velas.map((_, i) => (i >= 1 ? 1000 : 0));   // sube en la vela 1 y luego queda plano
  const sin = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0 });
  const con = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0, giro: 1 });
  const nacen = (r, i) => [...Array(r.niveles.N).keys()].filter((k) => r.niveles.i[k] === i).length;
  assert.equal(nacen(sin, 10), 0);
  assert.equal(nacen(con, 10), 2);   // un largo y un corto en una vela con el OI plano
});

test("enMapa da por nivel lo mismo que la rejilla del mapa (para el tooltip)", () => {
  const velas = [];
  for (let i = 0; i < 60; i++) velas.push(vela(i, 100 + 4 * Math.sin(i / 5), { bv: 40 + (i % 5) * 5 }));
  const oi = velas.map((_, i) => 1000 + i * 30);
  const nivel = velas.map((_, i) => (i < 30 ? 5000 + i * 50 : 3000));
  const r = M.calcular(velas, oi, { vida: 20, nivel });
  const t = 50, porBin = new Map();
  const lP = Math.log(r.bordes[0]), paso = Math.log(r.bordes[1]) - lP;
  for (let k = 0; k < r.niveles.N; k++) {
    const b = Math.floor((Math.log(r.niveles.p[k]) - lP) / paso);
    porBin.set(b, (porBin.get(b) || 0) + M.enMapa(r, k, t));
  }
  for (const [b, s] of porBin) assert.ok(Math.abs(s - r.gV[b * r.n + t]) < 1e-3 * Math.max(1, s), `tramo ${b}`);
  assert.ok([...r.niveles.L].every((L) => M.APAL.some((x) => x.L === L)));
});

test("la escala de color sale de la ventana pedida, no de toda la historia", () => {
  const velas = Array.from({ length: 60 }, (_, i) => vela(i, i < 30 ? 100 : 50));
  const oi = velas.map((_, i) => (i < 30 ? i * 1000 : 30000 + (i - 30) * 10));
  const todo = M.calcular(velas, oi, { vida: 30 });
  const fin = M.calcular(velas, oi, { vida: 30, escalaDesde: 40 });
  assert.ok(fin.topeV > 0 && fin.topeV <= todo.topeV);
});

test("en el mapa un nivel solo desaparece cuando el precio lo toca, no por la memoria", () => {
  const velas = Array.from({ length: 60 }, (_, i) => vela(i, 100));
  const oi = velas.map((_, i) => (i >= 1 ? 1000 : 0));
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 2, mm: 0 });   // memoria muy corta
  let s = 0; for (let b = 0; b < r.B; b++) s += r.gV[b * r.n + 59];
  assert.ok(Math.abs(s - 1000) < 1e-3);   // largo y corto siguen en el mapa: el precio no los ha tocado
  assert.ok(r.niveles.fin[0] < 59);       // pero la memoria los da por cerrados para la lectura
  assert.ok(r.topeV > 0);
});

test("grupos y presion salen de lo que pinta el mapa: siempre sobre una franja que pasa el umbral", () => {
  const velas = Array.from({ length: 60 }, (_, i) => vela(i, 100 + Math.sin(i / 4) * 3));
  const oi = velas.map((_, i) => i * 10 + (i % 7 === 0 ? 200 : 0));
  const r = M.calcular(velas, oi, { vida: 1e9 });
  const t = r.n - 1, precio = velas[t].c, umbral = r.topeV * 0.05;
  const binDe = (p) => { for (let b = 0; b < r.B; b++) if (p >= r.bordes[b] && p < r.bordes[b + 1]) return b; return -1; };
  const g = M.grupos(r, precio, 3, Infinity, umbral);
  for (const x of [...g.arriba, ...g.abajo]) assert.ok(r.gZ[binDe(x.p) * r.n + t] > umbral, `grupo en ${x.p}`);
  // sin nada que pase el umbral no hay grupos ni presion
  const nada = M.presion(r, precio, 1, Infinity);
  assert.equal(nada.arriba + nada.abajo, 0);
  assert.equal(M.grupos(r, precio, 3, Infinity, Infinity).arriba.length, 0);
});

test("zonas: cada tramo de gZ suma los de gV a menos de la zona", () => {
  const velas = Array.from({ length: 60 }, (_, i) => vela(i, 100 + Math.sin(i / 4) * 3));
  const oi = velas.map((_, i) => i * 10 + (i % 7 === 0 ? 200 : 0));
  const r = M.calcular(velas, oi, { vida: 1e9, bins: 600, zona: 0.01 });
  assert.ok(r.rZ > 0);
  for (const t of [20, 59]) for (let b = 0; b < r.B; b += 37) {
    let s = 0;
    for (let c = Math.max(0, b - r.rZ); c <= Math.min(r.B - 1, b + r.rZ); c++) s += r.gV[c * r.n + t];
    assert.ok(Math.abs(s - r.gZ[b * r.n + t]) < 1e-3 * Math.max(1, s), `tramo ${b}, vela ${t}`);
  }
  const sinZona = M.calcular(velas, oi, { vida: 1e9, bins: 600 });
  assert.equal(sinZona.rZ, 0);
  assert.ok(r.topeV >= sinZona.topeV);   // la escala sale de las sumas
});

test("un nivel que el precio toca enseguida se pinta hasta que lo toca (el mapa de cada vela es el de entonces)", () => {
  const velas = Array.from({ length: 12 }, (_, i) => vela(i, 100, i === 2 ? { l: 85 } : {}));
  const oi = [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000];
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9 });
  const k = [...r.niveles.lado].findIndex((x) => x === 0);   // el largo de la vela 1, que toca la vela 2
  assert.equal(r.niveles.toque[k], 2);
  assert.ok(M.enMapa(r, k, 1) > 0);   // en la vela 1 se ve
  assert.equal(M.enMapa(r, k, 2), 0);   // tocado: ya no
});

test("con OI, un nivel crece y se mantiene mientras vive, y lo vivo en la ultima vela suma el OI", () => {
  const velas = Array.from({ length: 60 }, (_, i) => vela(i, 100));
  const oi = velas.map((_, i) => (i >= 1 && i < 20 ? 1000 + i * 50 : i >= 20 ? 1950 : 0));
  const nivel = oi.map((x) => x * 3);
  for (const vida of [3, 1e9]) {   // la memoria no cambia lo que se pinta
    const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida, mm: 0, nivel });
    const col = (t) => { let s = 0; for (let b = 0; b < r.B; b++) s += r.gV[b * r.n + t]; return s; };
    assert.ok(col(10) > col(5) && col(19) > col(10));      // crece mientras se abren posiciones
    assert.ok(Math.abs(col(40) / col(25) - 1) < 1e-6);    // y se mantiene: no se apaga con la edad
    assert.ok(Math.abs(col(59) / nivel[59] - 1) < 1e-6);  // en la ultima vela, el OI de ese momento
  }
});

test("anchoMapa reparte cada nivel entre varios tramos sin cambiar lo que suma", () => {
  const velas = Array.from({ length: 40 }, (_, i) => ({ t: i, o: 100, h: 103, l: 97, c: 100, v: 100, bv: 50 }));
  const oi = velas.map((_, i) => i * 10);
  const nivel = oi.map((x) => x * 2 + 1);
  const fino = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, nivel, bins: 600 });
  const ancho = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, nivel, bins: 600, anchoMapa: 0.6 });
  const llenos = (r) => { let c = 0; for (let b = 0; b < r.B; b++) if (r.gV[b * r.n + 39] > 0) c++; return c; };
  const suma = (r) => { let s = 0; for (let b = 0; b < r.B; b++) s += r.gV[b * r.n + 39]; return s; };
  assert.ok(llenos(ancho) > 4 * llenos(fino));
  assert.ok(Math.abs(suma(ancho) / suma(fino) - 1) < 1e-6);
});

test("lado vela: una vela que sube abre largos y una que baja, cortos", () => {
  const velas = [vela(0, 100), { t: 1, o: 98, h: 102, l: 98, c: 102, v: 100, bv: 50 }, { t: 2, o: 102, h: 102, l: 98, c: 98, v: 100, bv: 50 }];
  for (let i = 3; i < 10; i++) velas.push(vela(i, 100));
  const oi = velas.map((_, i) => (i === 0 ? 0 : i === 1 ? 1000 : 2000));
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, lado: "vela" });
  const nv = r.niveles, de = (i, lado) => { let s = 0; for (let k = 0; k < nv.N; k++) if (nv.i[k] === i && nv.lado[k] === lado) s += nv.a0[k]; return s; };
  assert.ok(Math.abs(de(1, 0) - 1000) < 1e-6 && de(1, 1) === 0);   // la que sube: todo largos
  assert.ok(Math.abs(de(2, 1) - 1000) < 1e-6 && de(2, 0) === 0);   // la que baja: todo cortos
  // a medias con el volumen comprador (bv / v = 0,5): 3/4 y 1/4
  const m = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, lado: 0.5 }).niveles;
  const de2 = (i, lado) => { let s = 0; for (let k = 0; k < m.N; k++) if (m.i[k] === i && m.lado[k] === lado) s += m.a0[k]; return s; };
  assert.ok(Math.abs(de2(1, 0) - 750) < 1e-6 && Math.abs(de2(1, 1) - 250) < 1e-6);
});

test("con desde, las velas anteriores no abren posiciones", () => {
  const velas = [];
  for (let i = 0; i < 40; i++) velas.push(vela(i, 100));
  const oi = velas.map((_, i) => 1000 + i * 10);   // el OI sube en todas las velas
  const todo = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0 });
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }], vida: 1e9, mm: 0, desde: 30 });
  assert.ok(todo.niveles.N > r.niveles.N);
  for (let k = 0; k < r.niveles.N; k++) assert.ok(r.niveles.i[k] >= 30, `nivel de la vela ${r.niveles.i[k]}`);
});

test("proyectar: los niveles de la base de 1 h se dibujan igual en 4 h, 5 min y diario", () => {
  const H = 3600, n = 48;
  const velas = Array.from({ length: n }, (_, i) => vela(i * H, 100 + (i % 5)));
  const oi = velas.map((_, i) => 1000 + i * 50);
  const r = M.calcular(velas, oi, { levs: [{ L: 10, w: 1 }, { L: 25, w: 1 }], nivel: oi });
  const tB = velas.map((v) => v.t), col = (rr, b, t) => rr.gZ[b * rr.n + t];
  // 1 h: la misma rejilla
  const p1 = M.proyectar(r, tB, tB, H, H);
  assert.equal(p1.gZ, r.gZ); assert.equal(p1.fino, false); assert.equal(p1.base, r);
  // 4 h: cada vela toma la ultima hora que empieza dentro; las previstas se suman
  const t4 = Array.from({ length: n / 4 }, (_, j) => j * 4 * H), p4 = M.proyectar(r, tB, t4, 4 * H, H);
  assert.equal(p4.n, n / 4); assert.deepEqual([...p4.col], t4.map((_, j) => j * 4 + 3));
  for (let b = 0; b < r.B; b++) assert.equal(col(p4, b, p4.n - 1), col(r, b, n - 1));   // lo pendiente ahora, igual
  const suma = (a) => a.reduce((x, y) => x + y, 0);
  assert.ok(Math.abs(suma(p4.predL) - suma(r.predL)) < 1e-6 && Math.abs(suma(p4.predS) - suma(r.predS)) < 1e-6);
  // 5 min: cada vela toma la hora que la contiene
  const t5 = Array.from({ length: 24 }, (_, j) => 46 * H + j * 300), p5 = M.proyectar(r, tB, t5, 300, H);
  assert.equal(p5.fino, true); assert.deepEqual([...p5.col], t5.map((_, j) => (j < 12 ? 46 : 47)));
  for (let b = 0; b < r.B; b++) assert.equal(col(p5, b, 23), col(r, b, n - 1));
  // diario con historia anterior a la base: columnas vacias y desdeOI en la primera con base
  const D = 86400, tD = [-2 * D, -D, 0, D], pD = M.proyectar(r, tB, tD, D, H);
  assert.deepEqual([...pD.col], [-1, -1, 23, 47]); assert.equal(pD.ini, 2); assert.equal(pD.desdeOI, 2);
  for (let b = 0; b < r.B; b++) { assert.equal(col(pD, b, 0), 0); assert.equal(col(pD, b, 3), col(r, b, n - 1)); }
});

test("liquidaciones previstas: la banda de entradas se liquida poco a poco y desde la misma vela", () => {
  // vela 1: entradas de 90 a 110 (minimo y maximo), todo largos a 10x sin margen: liquidacion de 81 a 99
  const velas = [vela(0, 100), { t: 1, o: 100, h: 110, l: 90, c: 100, v: 100, bv: 100 }];
  for (let i = 2; i < 10; i++) velas.push(vela(i, 100));
  velas.push({ t: 10, o: 100, h: 100, l: 95, c: 96, v: 100, bv: 50 });
  const oi = velas.map((_, i) => (i >= 1 ? 1800 : 0));
  const op = { levs: [{ L: 10, w: 1 }], levsPred: [{ L: 10, w: 1 }], anchoPred: 1, vida: 1e9, mm: 0 };
  const r = M.calcular(velas, oi, op);
  // la propia vela 1 baja a 90: liquida su banda de 99 a 90 (9/18 de 1.800 = 900); el 95 de la vela 10 ya estaba barrido
  assert.ok(Math.abs(r.predL[1] - 900) < 1e-6, `misma vela ${r.predL[1]}`);
  assert.ok(Math.abs(r.predL[10]) < 1e-6);
  const v2 = [...velas];
  v2[1] = { ...v2[1], l: 99.5 };   // sin mecha: entradas de 99,5 a 110, liquidacion de 89,55 a 99
  const r2 = M.calcular(v2, oi, op), esperado = (1800 * (99 - 95)) / (99 - 89.55);
  assert.ok(Math.abs(r2.predL[10] - esperado) < 1e-3, `parcial ${r2.predL[10]}`);   // barre de 99 a 95
});

test("las liquidaciones previstas no dependen de desde ni de los apalancamientos dibujados", () => {
  const velas = Array.from({ length: 60 }, (_, i) => vela(i, 100 + 8 * Math.sin(i / 5)));
  const oi = velas.map((_, i) => 1000 + i * 10);
  const nivel = oi.map((x) => x * 3);   // OI total: los cierres no dependen de lo que se dibuja
  const a = M.calcular(velas, oi, { vida: 1e9, giro: 1, nivel });
  const b = M.calcular(velas, oi, { vida: 1e9, giro: 1, nivel, desde: 40, levs: [{ L: 25, w: 1 }] });
  assert.ok(a.predL.some((x) => x > 0));
  assert.deepEqual(Array.from(b.predL), Array.from(a.predL));
  assert.deepEqual(Array.from(b.predS), Array.from(a.predS));
});

test("ajuste compara en la misma escala: multiplicar las previstas no cambia el acierto", () => {
  const real = Array.from({ length: 60 }, (_, i) => (i % 4 ? i * 10 : 0));
  const pred = real.map((x, i) => x + 5 + (i % 3));
  assert.ok(Math.abs(M.ajuste(pred, real).r - M.ajuste(pred.map((x) => x * 300), real).r) < 1e-9);
});