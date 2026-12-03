"use strict";
/* ============================================================ Modelo del mapa de liquidaciones (Crypto)
   Estima donde estan los precios de liquidacion de las posiciones apalancadas abiertas, como Coinglass o Hyblock:
   1. Posiciones nuevas de cada vela: la subida del open interest (suma de los exchanges elegidos, medida en monedas y
      valorada al cierre de la vela: web/liq.js; en USD, una caida del precio parecia cierre de posiciones). Antes del
      primer dato de OI, el volumen de la vela por un factor calibrado con el tramo que si tiene OI. Con la opcion
      `giro`, a la subida del OI se suma lo que se abre y se cierra dentro de la vela: giro x ese factor x volumen.
   2. Largos y cortos: la parte del volumen agresor comprador (bv / v) son largos; el resto, cortos.
   3. Apalancamiento: cada posicion se reparte entre APAL (pesos supuestos). Liquidacion de un largo:
      precio * (1 - 1/L + MM); de un corto, precio * (1 + 1/L - MM). Precio de entrada: (max + min + cierre) / 3, y
      con la opcion `ancho`, la cantidad se reparte entre las entradas posibles (parte central del rango de la vela).
   4. Un nivel vive hasta que el precio lo toca (min de una vela por debajo de un largo, max por encima de un corto):
      entonces desaparece. Las liquidaciones previstas por vela se cuentan aparte, con mas apalancamientos y la banda
      de entradas de cada vela (DENSO, o.levsPred, o.anchoPred: ver calcular).
   5. Cuando el OI baja, todos los niveles vivos se reducen en la fraccion del OI total que desaparece (posiciones
      cerradas; opcion `nivel`, el OI de cada vela), y todos pierden
      fuerza con el tiempo (vida media en velas): una posicion de hace meses casi seguro que ya no existe.
   El calor de cada casilla (precio x vela) es lo vivo en ese tramo de precio en esa vela. Rejilla de precios
   logaritmica, para que sirva igual en 5 min que en diario desde 2019.
   Opcion `ver` (lista de apalancamientos): el reparto, la escala al OI y la escala de color se calculan siempre con
   todos los de `levs`; los que no estan en `ver` solo se quitan de lo que se dibuja y de la lectura (rejillas, perfil,
   niveles), asi ocultar uno no cambia el tamano ni el color de los demas. Las liquidaciones previstas cuentan todos.
   Opcion `zona`: rejilla de zonas `gZ` (suma de los tramos a +-zona; lo que se pinta y se lee).
   Opcion `desde`: no se abren posiciones antes de esa vela.
   La web calcula siempre sobre velas de 1 h y `proyectar` lleva el resultado a las velas del marco que se ve: los
   niveles no dependen de la temporalidad.
   Lo dibuja web/liq.js; lo prueba pruebas/test_liq.mjs con node (module.exports). */

const LQ_MODELO = (() => {
  const APAL = [{ L: 5, w: 0.1 }, { L: 10, w: 0.3 }, { L: 25, w: 0.3 }, { L: 50, w: 0.2 }, { L: 100, w: 0.1 }];
  const MM = 0.005;   // margen de mantenimiento aproximado
  const VIVO_MIN = 0.25;   // un nivel se da por cerrado cuando le queda menos de esta fraccion (memoria y OI cerrado)
  const K_DEFECTO = 0.05;   // posiciones nuevas por USD negociado si no hay tramo con OI para calibrar
  // apalancamientos de las liquidaciones previstas: 5x a 125x en 24 pasos (log), cada uno con el peso de APAL mas
  // cercano repartido a partes iguales. Con los cinco de APAL las liquidaciones salian a saltos (cero en muchas velas)
  const DENSO = (() => {
    const Ls = [];
    for (let k = 0; k < 24; k++) { const L = Math.round(5 * Math.pow(25, k / 23)); if (!Ls.includes(L)) Ls.push(L); }
    const grupo = (L) => APAL.reduce((a, x) => (Math.abs(Math.log(x.L / L)) < Math.abs(Math.log(a.L / L)) ? x : a)).L;
    const cuantos = new Map();
    for (const L of Ls) cuantos.set(grupo(L), (cuantos.get(grupo(L)) || 0) + 1);
    return Ls.map((L) => ({ L, w: APAL.find((x) => x.L === grupo(L)).w / cuantos.get(grupo(L)) }));
  })();

  // suma por tiempo la historia de varios simbolos de una respuesta de Coinalyze: campo de cada punto
  function sumar(resp, campo) {
    const m = new Map();
    for (const s of resp || []) for (const p of s.history || []) {
      const v = p[campo];
      if (v == null || !isFinite(v)) continue;
      m.set(p.t, (m.get(p.t) || 0) + v);
    }
    return m;
  }

  function calcular(velas, oi, o = {}) {
    const n = velas.length;
    const B = o.bins || 240, levs = (o.levs || APAL).filter((x) => x.w > 0), mm = o.mm ?? MM;
    const vida = Math.max(1, o.vida || 90), dec = Math.pow(0.5, 1 / vida);
    // o.ancho: fraccion del rango de la vela (a cada lado del precio medio) en que se reparte cada nivel; 0 (por
    // defecto) lo deja en un solo tramo: niveles nitidos
    const ancho = o.ancho || 0;
    const ver = o.ver ? new Set(o.ver.map(Number)) : null, visible = (L) => !ver || ver.has(L);
    if (!n || !levs.length || !levs.some((x) => visible(x.L))) return null;
    const pw = levs.reduce((a, x) => a + x.w, 0);
    const tip = velas.map((v) => (v.h + v.l + v.c) / 3);

    // calibracion del metodo por volumen con el tramo que tiene OI
    let sOI = 0, sVol = 0, desdeOI = -1;
    for (let i = 1; i < n; i++) {
      if (oi[i] == null || oi[i - 1] == null) continue;
      if (desdeOI < 0) desdeOI = i - 1;
      sOI += Math.max(0, oi[i] - oi[i - 1]); sVol += velas[i].v * tip[i];
    }
    const k = sOI > 0 && sVol > 0 ? sOI / sVol : K_DEFECTO;

    // rejilla de precios logaritmica que cubre los niveles posibles
    const minL = Math.min(...levs.map((x) => x.L));
    let lo = Infinity, hi = -Infinity;
    for (const v of velas) { if (v.l > 0 && v.l < lo) lo = v.l; if (v.h > hi) hi = v.h; }
    lo *= 1 - 1 / minL; hi *= 1 + 1 / minL;
    const lLo = Math.log(lo), lHi = Math.log(hi), paso = (lHi - lLo) / B;
    const bordes = Float64Array.from({ length: B + 1 }, (_, b) => Math.exp(lLo + b * paso));
    const binDe = (p) => { const b = Math.floor((Math.log(p) - lLo) / paso); return b >= 0 && b < B ? b : -1; };

    // posiciones nuevas y su lado
    const nuevo0 = new Float64Array(n), nuevo = new Float64Array(n), dOI = new Float64Array(n), conOI = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (i > 0 && oi[i] != null && oi[i - 1] != null) {
        dOI[i] = oi[i] - oi[i - 1];
        // el cambio de OI es neto: lo que se abre y se cierra dentro de la vela se anula. o.giro suma esa parte con el
        // volumen (giro x k x volumen, k: lo que abre de media cada dolar negociado). Con giro 1, en BTC, ETH, SOL y DOGE
        // de 1 h (80 dias al 3 dic.) la correlacion con las liquidaciones reales sube de 0,56-0,65 a 0,70-0,72 y la forma
        // del mapa frente a las 49 fotos de BTC de NexoTrade de 0,774 a 0,813; en la caida de BTC del 3 dic. aparecen
        // los cortos abiertos en las velas con el OI a la baja (09:00: -$200M netos con la vela de 55.900 a 53.000)
        nuevo[i] = Math.max(0, dOI[i]) + (o.giro || 0) * k * velas[i].v * tip[i];
        conOI[i] = 1;
      } else if (desdeOI < 0 || i < desdeOI) {
        nuevo[i] = velas[i].v * tip[i] * k;   // sin OI: volumen calibrado
      }
      // o.desde (indice de vela): antes no se abren posiciones (el diseno Heatmap mira solo las ultimas velas, como
      // chartbeyond); el OI de esas velas sigue contando para cerrar y escalar lo que hay. nuevo0: lo abierto sin ese
      // corte (cierres y liquidaciones previstas, que no dependen de lo que se dibuja)
      nuevo0[i] = nuevo[i];
      if (i < (o.desde || 0)) nuevo[i] = 0;
    }

    // niveles: altas por vela y bajas (vela en que el precio los toca)
    const altas = Array.from({ length: n }, () => []), bajas = Array.from({ length: n }, () => []), lista_ = [];
    for (let i = 0; i < n; i++) {
      if (!(nuevo[i] > 0)) continue;
      // parte de largos: por defecto, el volumen agresor comprador (bv / v); con o.lado = "vela", la direccion de la vela
      // (cuerpo frente al rango: una vela que sube con el OI subiendo abre sobre todo largos). El volumen comprador casi
      // siempre esta entre 0,48 y 0,52, asi que repartia cada posicion a medias y llenaba de cortos lo que habia por
      // encima en cada subida (en ETH diario, mas liquidez arriba que abajo; mapaliquidaciones.com, al reves)
      const v = velas[i], cuerpo = v.h > v.l ? (v.c - v.o) / (v.h - v.l) : 0;
      // o.lado numerico (0 a 1): peso de la direccion de la vela frente al volumen comprador. La web usa solo el
      // volumen: cada contrato nuevo tiene un largo y un corto, y la vela (con 0.5, la web hasta el 3 dic.) ponia en
      // cortos casi todo lo abierto en una caida (BTC 3 dic.: 29 % de largos con un 44 % de volumen comprador), lejos
      // del mapa de NexoTrade (forma r 0,774 solo volumen, 0,754 a medias, 0,726 solo vela; 49 fotos de BTC)
      const wv = o.lado === "vela" ? 1 : typeof o.lado === "number" ? Math.min(1, Math.max(0, o.lado)) : 0;
      const fV = Math.min(1, Math.max(0, 0.5 + 0.5 * cuerpo)), fB = v.v > 0 ? Math.min(1, Math.max(0, v.bv / v.v)) : 0.5;
      const fc = wv * fV + (1 - wv) * fB;
      const largos = [], cortos = [];
      for (const x of levs) {
        const w = x.w / pw;
        const fL = 1 - 1 / x.L + mm, fS = 1 + 1 / x.L - mm;
        largos.push({ p: tip[i] * fL, a: nuevo[i] * fc * w, f: fL, vis: visible(x.L), L: x.L });
        cortos.push({ p: tip[i] * fS, a: nuevo[i] * (1 - fc) * w, f: fS, vis: visible(x.L), L: x.L });
      }
      // largos: el mas alto cae antes; se recorre hacia delante una vez con el minimo acumulado
      largos.sort((p, q) => q.p - p.p);
      let j = i + 1, mn = Infinity, kL = 0;
      while (kL < largos.length && j < n) {
        mn = Math.min(mn, velas[j].l);
        while (kL < largos.length && largos[kL].p >= mn) { largos[kL].fin = j; kL++; }
        j++;
      }
      cortos.sort((p, q) => p.p - q.p);
      let mx = -Infinity, kS = 0; j = i + 1;
      while (kS < cortos.length && j < n) {
        mx = Math.max(mx, velas[j].h);
        while (kS < cortos.length && cortos[kS].p <= mx) { cortos[kS].fin = j; kS++; }
        j++;
      }
      // con o.ancho, cada nivel se reparte en la franja de precios de entrada posibles (no todos entraron al precio
      // medio): bandas suaves; sin el, un solo tramo
      const eLo = tip[i] - (tip[i] - v.l) * ancho, eHi = tip[i] + (v.h - tip[i]) * ancho;
      for (const [lado, lista] of [[0, largos], [1, cortos]]) for (const x of lista) {
        if (!(x.a > 0)) continue;
        let b0 = binDe(eLo * x.f), b1 = binDe(eHi * x.f);
        const bc = binDe(x.p);
        if (bc < 0 && b0 < 0 && b1 < 0) continue;
        if (b0 < 0) b0 = bc >= 0 ? bc : 0;
        if (b1 < 0) b1 = bc >= 0 ? bc : B - 1;
        altas[i].push([lado, b0, b1, x.a, x.vis]);
        if (x.fin != null) bajas[x.fin].push([lado, b0, b1, x.a, i, x.vis]);
        lista_.push([i, x.fin ?? n, x.p, lado, x.a, x.vis, x.L]);
      }
    }

    // recurrencia por tramo de precio: decae, se reduce si baja el OI, suma altas y resta las tocadas
    const gL = new Float32Array(B * n), gS = new Float32Array(B * n);
    const SL = new Float64Array(B), SS = new Float64Array(B), M = new Float64Array(n);
    const predL = new Float64Array(n), predS = new Float64Array(n), escala = new Float64Array(n);
    let m = 1, total = 0;
    for (let t = 0; t < n; t++) {
      // posiciones cerradas: la fraccion del OI total que desaparece (o.nivel: OI de la vela anterior; sin el, lo
      // vivo del modelo). Suelo de 0,05: con 0 el factor acumulado seria 0 y los niveles posteriores no se podrian restar
      // el OI total de la vela anterior va valorado a su cierre: se lleva al de esta, como el cambio (dOI)
      const base = o.nivel && o.nivel[t - 1] > 0 ? (o.nivel[t - 1] * velas[t].c) / velas[t - 1].c : total;
      // lo cerrado: la bajada del OI o, con o.giro, lo abierto menos el cambio neto (abierto - cerrado = dOI)
      const cierra = o.giro && conOI[t] ? nuevo0[t] - dOI[t] : -dOI[t];
      const r = cierra > 0 && base > 0 ? Math.max(0.05, 1 - cierra / base) : 1;
      const f = dec * r;
      m *= f; M[t] = m;
      // total: lo vivo de todos los apalancamientos (para la escala); SL y SS: solo los visibles
      for (let b = 0; b < B; b++) { SL[b] *= f; SS[b] *= f; }
      total *= f;
      for (const [lado, b0, b1, a, vis] of altas[t]) {
        total += a;
        if (!vis) continue;
        const S = lado ? SS : SL, q = a / (b1 - b0 + 1);
        for (let b = b0; b <= b1; b++) S[b] += q;
      }
      for (const [lado, b0, b1, a, i, vis] of bajas[t]) {
        const vivo = M[i] > 0 ? (a * m) / M[i] : 0;
        total = Math.max(0, total - vivo);
        if (!vis) continue;
        const S = lado ? SS : SL, q = vivo / (b1 - b0 + 1);
        for (let b = b0; b <= b1; b++) S[b] = Math.max(0, S[b] - q);
      }
      for (let b = 0; b < B; b++) { gL[b * n + t] = SL[b]; gS[b * n + t] = SS[b]; }
      // escala: el cambio de OI de una vela es neto (lo que se abre y se cierra dentro se anula), asi que el modelo
      // acierta la forma pero no el tamano. Cada posicion abierta tiene su precio de liquidacion: con el OI de la vela
      // (o.nivel), lo vivo se escala para sumar ese OI
      escala[t] = o.nivel && o.nivel[t] > 0 && total > 0 ? o.nivel[t] / total : NaN;
    }
    // sin OI (antes de su primer dato): la escala mediana del tramo con OI, para que el calor no salte
    const conE = Array.from(escala).filter((x) => isFinite(x)).sort((a, b) => a - b);
    const med = conE.length ? conE[Math.floor(conE.length / 2)] : 1;
    for (let t = 0; t < n; t++) {
      const e = isFinite(escala[t]) ? escala[t] : med;
      escala[t] = e;
      if (e === 1) continue;
      for (let b = 0; b < B; b++) { gL[b * n + t] *= e; gS[b * n + t] *= e; }
    }
    // liquidaciones previstas por vela, aparte de los niveles del mapa: lo abierto en cada vela (sin o.desde, asi
    // Classic y Heatmap preven lo mismo) con los apalancamientos de o.levsPred (DENSO) y cada uno repartido entre las
    // entradas posibles (o.anchoPred del rango de la vela a cada lado del precio medio; 1, de minimo a maximo). Una
    // banda se liquida poco a poco a medida que el precio entra en ella, desde la misma vela en que se abre (los de
    // 100x se liquidan en la mecha de su propia vela), con la memoria y los cierres (M) desde que nacio. Antes, un nivel
    // por apalancamiento y entera al tocar su precio: frente a las liquidaciones reales por vela (80 dias de 1 h, 3 dic.)
    // r 0,49-0,72 en 9 activos; asi, 0,65-0,82. Lo vivo de esta cuenta se escala al OI de cada vela, como el mapa
    const LP = (o.levsPred || DENSO).filter((x) => x.w > 0), pwP = LP.reduce((a, x) => a + x.w, 0), aP = o.anchoPred ?? 1;
    const liqT = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (!(nuevo0[i] > 0)) continue;
      const v = velas[i], fB = v.v > 0 ? Math.min(1, Math.max(0, v.bv / v.v)) : 0.5;
      const eLo = tip[i] - (tip[i] - v.l) * aP, eHi = tip[i] + (v.h - tip[i]) * aP;
      for (const [lado, parte] of [[0, fB], [1, 1 - fB]]) {
        if (!(parte > 0)) continue;
        const bandas = LP.map((x) => {
          const f = lado ? 1 + 1 / x.L - mm : 1 - 1 / x.L + mm;
          return { lo: eLo * f, hi: eHi * f, a: (nuevo0[i] * parte * x.w) / pwP, F: 0 };
        });
        let ext = lado ? -Infinity : Infinity, quedan = bandas.length;
        for (let j = i; j < n && quedan; j++) {
          const mj = M[j] / M[i];
          if (mj < 0.01) break;   // casi todo cerrado o caducado
          ext = lado ? Math.max(ext, velas[j].h) : Math.min(ext, velas[j].l);
          for (const bd of bandas) {
            if (bd.F >= 1) continue;
            const dentro = lado ? ext - bd.lo : bd.hi - ext;   // cuanto de la banda ha barrido el precio
            const F = bd.hi > bd.lo ? Math.min(1, Math.max(0, dentro / (bd.hi - bd.lo))) : dentro >= 0 ? 1 : 0;
            if (F <= bd.F) continue;
            const x = bd.a * (F - bd.F) * mj;
            if (lado) predS[j] += x; else predL[j] += x;
            liqT[j] += x; bd.F = F;
            if (F >= 1) quedan--;
          }
        }
      }
    }
    {
      const tP = new Float64Array(n);
      for (let t = 0, tot = 0; t < n; t++) { tot = Math.max(0, tot * (t ? M[t] / M[t - 1] : 1) + nuevo0[t] - liqT[t]); tP[t] = tot; }
      const eP = Array.from(tP, (x, t) => (o.nivel && o.nivel[t] > 0 && x > 0 ? o.nivel[t] / x : NaN));
      const ok = eP.filter((x) => isFinite(x)).sort((a, b) => a - b), md = ok.length ? ok[ok.length >> 1] : 1;
      for (let t = 0; t < n; t++) { const e = isFinite(eP[t]) ? eP[t] : md; predL[t] *= e; predS[t] *= e; }
    }
    const eF = escala[n - 1] || 1;
    // niveles sueltos para dibujarlos como franjas de color fijo: inicio, fin (vela en que el precio lo toca o en que
    // la memoria lo da por cerrado: le queda menos de VIVO_MIN de lo que nacio), precio, lado y tamano al nacer (USD,
    // con la escala del OI). M solo baja: el fin por memoria sale de una busqueda binaria
    const vis_ = lista_.filter((x) => x[5]);
    const N = vis_.length, nivI = new Int32Array(N), nivFin = new Int32Array(N), nivP = new Float64Array(N),
      nivLado = new Uint8Array(N), nivA = new Float64Array(N), nivA0 = new Float64Array(N), nivToque = new Int32Array(N), nivL = new Uint8Array(N);
    vis_.forEach(([i, fin, pr, lado, a, , L], k) => {
      nivToque[k] = fin; nivL[k] = L;
      const corte = M[i] * VIVO_MIN;
      let lo = i + 1, hi = n;   // primera vela con M < corte
      while (lo < hi) { const mid = (lo + hi) >> 1; if (M[mid] < corte) hi = mid; else lo = mid + 1; }
      nivI[k] = i; nivFin[k] = Math.min(fin, lo); nivP[k] = pr; nivLado[k] = lado; nivA[k] = a * (escala[i] || 1); nivA0[k] = a;
    });
    // rejilla de dibujo: en cada tramo y vela, la suma de los niveles vivos. En el mapa un nivel solo desaparece
    // cuando el precio lo toca (la memoria cuenta para el perfil y la lectura, no aqui), con su tamano al nacer
    // limitado por el OI: si el OI total ha llegado a bajar a una fraccion del que habia al nacer, como mucho esa
    // fraccion de sus posiciones sigue abierta (minimo desde que nacio; una vela suelta a la baja no cuenta, suele ser
    // un hueco de datos). Sin ese tope, los niveles de una epoca de OI alto (que nunca se tocaron) dominaban la escala
    // en monedas (OI en USD / cierre): en USD, una caida del precio recortaba todos los niveles como si se cerraran
    const oiM = o.nivel ? o.nivel.map((x, t) => (x > 0 && velas[t] && velas[t].c > 0 ? x / velas[t].c : 0)) : null;
    const oiEf = oiM ? Float64Array.from({ length: n }, (_, t) => Math.max(oiM[t] || 0, oiM[t + 1] || 0)) : null;
    const desdeE = Math.min(Math.max(0, o.escalaDesde || 0), n - 1);
    const cada = Math.max(1, Math.floor((B * (n - desdeE)) / 60000));
    // cada nivel se pinta desde que nace hasta que el precio lo toca, aunque sea enseguida: el mapa de cada vela es el
    // que se veia entonces. Hasta el 3 dic. no se pintaban los que el precio tocaba antes de 6 velas (vidaMin), que
    // miraba el futuro: en el historico faltaban justo los niveles cerca del precio que se liquidaban despues, y frente
    // a las liquidaciones reales lo barrido en cortos casaba peor que la sola distancia recorrida (0,615 frente a 0,643;
    // sin vidaMin, 0,738)
    // con el OI total (o.nivel), cada nivel se pinta con su OI nuevo (sin la escala de la memoria, que en los marcos
    // cortos se vacia en un dia y lo inflaba: en ETH de 15 min, $69B pintados con $7,7B de OI) y todo por un factor G
    // que hace que lo vivo en la ultima vela sume el OI de ese momento. Como en mapaliquidaciones.com, un nivel crece
    // mientras se abren posiciones a ese precio y se mantiene hasta que el precio lo barre: no se apaga con la edad
    const porOI = !!(o.nivel && o.nivel.some((x) => x > 0));
    // o.anchoMapa: cada nivel se reparte entre los precios de liquidacion de las entradas posibles de su vela (esa
    // fraccion del rango a cada lado del precio medio): muchas velas parecidas forman bandas en vez de rayas sueltas
    const am = Math.max(0, o.anchoMapa || 0);
    const binLibre = (p) => Math.floor((Math.log(p) - lLo) / paso);
    const rejilla = (niveles) => {
      const g = new Float32Array(B * n);
      for (const [i, toque, pr, , a] of niveles) {
        const x = pr / tip[i], v = velas[i];
        let b0 = binLibre(am ? x * (tip[i] - (tip[i] - v.l) * am) : pr), b1 = binLibre(am ? x * (tip[i] + (v.h - tip[i]) * am) : pr);
        if (b1 < 0 || b0 >= B) continue;
        b0 = Math.max(0, b0); b1 = Math.min(B - 1, Math.max(b0, b1));
        const q = (porOI ? a : a * (escala[i] || 1)) / (b1 - b0 + 1), base = oiEf && oiEf[i] > 0 ? oiEf[i] : 0;
        let f = 1;
        for (let t = i; t < toque; t++) {
          if (base && oiEf[t] > 0 && oiEf[t] < base * f) f = oiEf[t] / base;
          for (let b = b0; b <= b1; b++) g[b * n + t] += q * f;
        }
      }
      return g;
    };
    // zonas (o.zona, fraccion del precio): cada tramo suma los de alrededor a menos de esa distancia en log, asi los
    // niveles cercanos forman una zona continua (como el «±0.45% zone» de Coinfuty). Sumas por prefijos por vela
    const rZ = Math.max(0, Math.round(Math.log(1 + (o.zona || 0)) / paso));
    const zonas = (g) => {
      if (!rZ) return g;
      const z = new Float32Array(B * n), ac = new Float64Array(B + 1);
      for (let t = 0; t < n; t++) {
        for (let b = 0; b < B; b++) ac[b + 1] = ac[b] + g[b * n + t];
        const eps = ac[B] * 1e-9;   // restos de redondeo de las restas
        for (let b = 0; b < B; b++) {
          const s = ac[Math.min(B, b + rZ + 1)] - ac[Math.max(0, b - rZ)];
          z[b * n + t] = s > eps ? s : 0;
        }
      }
      return z;
    };
    // escala fija (percentil 99,9 de las casillas con algo de las zonas, con todos los apalancamientos, desde
    // o.escalaDesde): no depende del zoom ni de los apalancamientos que se ven
    const todos = vis_.length === lista_.length;
    const gTodo = rejilla(lista_), gV = todos ? gTodo : rejilla(vis_);
    let G = null;
    if (porOI) {
      let s = 0, ult = n - 1;
      while (ult > 0 && !(o.nivel[ult] > 0)) ult--;
      for (let b = 0; b < B; b++) s += gTodo[b * n + ult];
      G = s > 0 && o.nivel[ult] > 0 ? o.nivel[ult] / s : 1;
      for (const g of todos ? [gTodo] : [gTodo, gV]) for (let x = 0; x < g.length; x++) g[x] *= G;
    }
    const zTodo = zonas(gTodo), gZ = todos ? zTodo : zonas(gV);
    const muestra = [];
    for (let b = 0; b < B; b++) for (let t = desdeE; t < n; t++) {
      const v = zTodo[b * n + t];
      if (v > 0 && (b * n + t) % cada === 0) muestra.push(v);
    }
    muestra.sort((x, y) => x - y);
    const topeV = muestra.length ? muestra[Math.min(muestra.length - 1, Math.floor(muestra.length * 0.999))] : 1;
    return { n, B, bordes, gL, gS, gV, gZ, rZ, G, topeV, predL, predS, finL: Float64Array.from(SL, (x) => x * eF), finS: Float64Array.from(SS, (x) => x * eF),
      niveles: { N, i: nivI, fin: nivFin, p: nivP, lado: nivLado, a: nivA, a0: nivA0, toque: nivToque, L: nivL }, oiEf,
      desdeOI, k, calibrado: sOI > 0, escalado: conE.length > 0 };
  }

  // tamano en el mapa del nivel k en la vela t (el de la rejilla gV, sumando sus tramos): su OI nuevo por G o, sin OI
  // total, al nacer con la escala; en los dos casos, por el tope del OI que sigue abierto
  function enMapa(res, k, t) {
    const nv = res.niveles, i = nv.i[k];
    if (t < i || t >= nv.toque[k]) return 0;
    const o = res.oiEf, base = o && o[i] > 0 ? o[i] : 0;
    let f = 1;
    if (base) for (let s = i; s <= t; s++) if (o[s] > 0 && o[s] < base * f) f = o[s] / base;
    return (res.G ? nv.a0[k] * res.G : nv.a[k]) * f;
  }

  // lo que el mapa pinta ahora: la ultima columna de gZ (zonas) por tramo (niveles vivos de los apalancamientos que se ven),
  // sin lo que no pasa `umbral` (USD; la intensidad minima). Lectura, lineas y perfil salen de aqui, asi que nunca
  // senalan un precio sin franja. Por encima del precio solo quedan cortos y por debajo largos: un nivel que el precio
  // cruza ya esta tocado
  function ahora(res, umbral = 0) {
    const v = new Float64Array(res.B), t = res.n - 1;
    for (let b = 0; b < res.B; b++) { const x = res.gZ[b * res.n + t]; if (x > umbral) v[b] = x; }
    return v;
  }

  // liquidez pendiente cerca del precio: cortos por encima y largos por debajo dentro de +-pct
  function presion(res, precio, pct, umbral = 0) {
    const v = ahora(res, umbral);
    let arriba = 0, abajo = 0;
    for (let b = 0; b < res.B; b++) {
      const p = Math.sqrt(res.bordes[b] * res.bordes[b + 1]);
      if (p > precio && p <= precio * (1 + pct)) arriba += v[b];
      else if (p < precio && p >= precio * (1 - pct)) abajo += v[b];
    }
    return { arriba, abajo, ratio: abajo > 0 ? arriba / abajo : null };
  }

  // grupos mas cargados por encima y por debajo del precio (maximos locales del perfil suavizado, en el precio del tramo
  // mas cargado del pico, que siempre tiene franja). `lejos`: solo a menos de esa fraccion del precio; los picos de
  // menos del 2 % del mayor no cuentan
  function grupos(res, precio, cuantos = 3, lejos = Infinity, umbral = 0) {
    const v = ahora(res, umbral);
    const s = v.map((_, b) => (v[b - 1] || 0) * 0.25 + v[b] * 0.5 + (v[b + 1] || 0) * 0.25);
    let picos = [];
    for (let b = 1; b < res.B - 1; b++) {
      if (!(s[b] > 0 && s[b] >= s[b - 1] && s[b] >= s[b + 1])) continue;
      const c = v[b] >= v[b - 1] && v[b] >= v[b + 1] ? b : v[b - 1] >= v[b + 1] ? b - 1 : b + 1;
      const p = Math.sqrt(res.bordes[c] * res.bordes[c + 1]);
      if (Math.abs(p / precio - 1) > lejos || picos.some((x) => x.c === c)) continue;
      picos.push({ p, c, a: v[b - 1] + v[b] + v[b + 1] });
    }
    const mx = Math.max(0, ...picos.map((x) => x.a));
    picos = picos.filter((x) => x.a >= mx * 0.02);
    const arriba = picos.filter((x) => x.p > precio).sort((p, q) => q.a - p.a).slice(0, cuantos).sort((p, q) => p.p - q.p);
    const abajo = picos.filter((x) => x.p < precio).sort((p, q) => q.a - p.a).slice(0, cuantos).sort((p, q) => q.p - p.p);
    return { arriba, abajo };
  }

  // acierto: correlacion (log) entre liquidaciones previstas y reales por vela, solo velas con dato real. Las previstas
  // son de todo el OI y las reales solo de lo que publican los exchanges (en BTC, unas 20 veces menos; en ONDO, 300):
  // antes del log se llevan a la escala de las reales (misma suma), porque log1p no da igual con un cero real en
  // escalas distintas (en las altcoins, un 15-20 % de horas sin ninguna liquidacion real)
  function ajuste(pred, real) {
    let sp = 0, sr = 0;
    for (let i = 0; i < pred.length; i++) if (real[i] != null) { sp += pred[i]; sr += real[i]; }
    const k = sp > 0 && sr > 0 ? sr / sp : 1;
    const xs = [], ys = [];
    for (let i = 0; i < pred.length; i++) {
      if (real[i] == null) continue;
      xs.push(Math.log1p(pred[i] * k)); ys.push(Math.log1p(real[i]));
    }
    const n = xs.length;
    if (n < 20) return null;
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { const a = xs[i] - mx, b = ys[i] - my; sxy += a * b; sxx += a * a; syy += b * b; }
    return sxx > 0 && syy > 0 ? { r: sxy / Math.sqrt(sxx * syy), n } : null;
  }

  // del calculo sobre velas base (1 h) a las velas que se ven: los niveles son los mismos en todos los marcos y solo
  // cambia la columna en que se dibujan. Cada vela vista toma el estado de la ultima vela base que empieza dentro de
  // ella (4 h, diario: lo que queda al cerrar) o de la que la contiene (5 y 15 min); sin vela base, columna vacia.
  // Liquidaciones previstas: en marcos mayores, la suma de sus velas base; en menores (fino), la de su hora.
  // Devuelve lo que leen el dibujo y la lectura (n, B, bordes, gZ, predL, predS, desdeOI) mas base, col y tBase para
  // el tooltip, que mira los niveles en la vela base
  function proyectar(res, tBase, tVista, sVista, sBase) {
    const n = res.n, m = tVista.length, B = res.B, col = new Int32Array(m).fill(-1);
    for (let j = 0, i = -1; j < m; j++) {
      while (i + 1 < n && tBase[i + 1] < tVista[j] + sVista) i++;
      if (i >= 0 && tBase[i] + sBase > tVista[j]) col[j] = i;
    }
    const ini = col.findIndex((c) => c >= 0), fino = sVista < sBase;
    let desdeOI = -1;
    if (res.desdeOI >= 0) desdeOI = col.findIndex((c) => c >= res.desdeOI);
    const extra = { base: res, col, tBase, fino, ini, desdeOI };
    if (m === n && col.every((c, j) => c === j)) return { ...res, ...extra };
    const gZ = new Float32Array(B * m), predL = new Float64Array(m), predS = new Float64Array(m);
    for (let j = 0; j < m; j++) {
      const c = col[j];
      if (c < 0) continue;
      for (let b = 0; b < B; b++) gZ[b * m + j] = res.gZ[b * n + c];
      if (fino) { predL[j] = res.predL[c]; predS[j] = res.predS[c]; }
    }
    if (!fino) for (let i = 0, j = 0; i < n; i++) {
      while (j + 1 < m && tVista[j + 1] <= tBase[i]) j++;
      if (tBase[i] >= tVista[j] && tBase[i] < tVista[j] + sVista) { predL[j] += res.predL[i]; predS[j] += res.predS[i]; }
    }
    return { n: m, B, bordes: res.bordes, gZ, predL, predS, ...extra };
  }

  return { APAL, MM, sumar, calcular, enMapa, ahora, presion, grupos, ajuste, proyectar };
})();

if (typeof module !== "undefined") module.exports = LQ_MODELO;
