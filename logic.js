// Lógica pura de saldos (sin interfaz). Se puede probar aparte.
(function (root) {
  const EPS = 0.005;
  const round = (n) => Math.round(n * 100) / 100;

  // ---------- Deudas entre dos adultos ----------
  // mov: {id,tipo:'deuda'|'pago'|'condonacion', deudor, acreedor, monto, moneda, fecha, aplica:[{deudaId,monto}], anulado}
  function debtStatus(movs) {
    const activos = movs.filter((m) => !m.anulado);
    const deudas = activos.filter((m) => m.tipo === "deuda");
    const aplicado = {};
    for (const m of activos) {
      if (m.tipo === "deuda") continue;
      for (const a of m.aplica || []) aplicado[a.deudaId] = (aplicado[a.deudaId] || 0) + a.monto;
    }
    return deudas.map((d) => {
      const abonado = round(aplicado[d.id] || 0);
      return { ...d, abonado, saldo: round(Math.max(0, d.monto - abonado)) };
    });
  }

  // Saldo neto desde el punto de vista de `yo`: >0 me deben, <0 debo. Por moneda.
  function netBalance(movs, yo) {
    const out = {};
    for (const d of debtStatus(movs)) {
      if (d.saldo < EPS) continue;
      const s = d.acreedor === yo ? d.saldo : -d.saldo;
      out[d.moneda] = round((out[d.moneda] || 0) + s);
    }
    return out;
  }

  const byDate = (a, b) => (a.fecha || "").localeCompare(b.fecha || "") || (a.creadoEn || 0) - (b.creadoEn || 0);

  function fifo(debts, amount) {
    const res = [];
    let left = amount;
    for (const d of [...debts].sort(byDate)) {
      if (left < EPS) break;
      const x = round(Math.min(d.saldo, left));
      if (x > 0) res.push({ deudaId: d.id, monto: x });
      left = round(left - x);
    }
    return { aplica: res, sobrante: round(left) };
  }

  // Liquidar varias deudas (en ambos sentidos) con un solo pago.
  // selected: deudas (con saldo) de una misma moneda. pago: monto que realmente se paga (null = el neto).
  function planSettlement(selected, yo, otro, pago) {
    const debo = selected.filter((d) => d.deudor === yo);
    const meDeben = selected.filter((d) => d.deudor === otro);
    const sDebo = round(debo.reduce((s, d) => s + d.saldo, 0));
    const sMeDeben = round(meDeben.reduce((s, d) => s + d.saldo, 0));
    const cruce = round(Math.min(sDebo, sMeDeben));
    const neto = round(Math.abs(sDebo - sMeDeben));
    const pagador = sDebo > sMeDeben ? yo : sMeDeben > sDebo ? otro : null;
    const p = pago == null ? neto : round(Math.max(0, pago));
    const ladoMayor = pagador === yo ? debo : meDeben;
    const ladoMenor = pagador === yo ? meDeben : debo;
    let aplica = [];
    // lado menor queda totalmente cubierto por el cruce
    if (pagador) {
      aplica = ladoMenor.map((d) => ({ deudaId: d.id, monto: d.saldo }));
      const r = fifo(ladoMayor, round(cruce + p));
      aplica = aplica.concat(r.aplica);
      return { pagador, receptor: pagador === yo ? otro : yo, neto, cruce, pago: p, aplica, excedente: r.sobrante };
    }
    // empatados: todo se cruza; si además se paga algo es excedente
    aplica = selected.map((d) => ({ deudaId: d.id, monto: d.saldo }));
    return { pagador: null, receptor: null, neto: 0, cruce, pago: p, aplica, excedente: p };
  }

  // ---------- Cuentas de los niños ----------
  // mov: {tipo:'deposito'|'retiro'|'rendimiento'|'ajuste', moneda, monto(+/- en ajuste), custodio, anulado}
  const signo = (m) => (m.tipo === "retiro" ? -1 : 1);
  function kidBalances(movs) {
    const total = {}, porCustodio = {};
    for (const m of movs) {
      if (m.anulado) continue;
      const v = signo(m) * m.monto;
      total[m.moneda] = round((total[m.moneda] || 0) + v);
      const c = m.custodio || "—";
      porCustodio[c] = porCustodio[c] || {};
      porCustodio[c][m.moneda] = round((porCustodio[c][m.moneda] || 0) + v);
    }
    return { total, porCustodio };
  }

  // ---------- Mercado: análisis de compras ----------
  // compra: {id, fecha, tienda, total, moneda, items:[{descripcion, producto, categoria, cantidad, unidad, total}]}
  const ym = (s) => (s || "").slice(0, 7);
  function prevMonths(mes, n) { const [y, m] = mes.split("-").map(Number); const out = []; for (let i = 1; i <= n; i++) { const d = new Date(y, m - 1 - i, 1); out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); } return out; }
  // corte: día del mes hasta el que se compara (para el mes en curso: comparar "a la misma fecha")
  function marketStats(compras, mes, corte = 31) {
    const delFull = (m) => compras.filter((c) => ym(c.fecha) === m);
    const del = (m) => delFull(m).filter((c) => +c.fecha.slice(8, 10) <= corte);
    const sum = (cs) => round(cs.reduce((s, c) => s + (c.total || 0), 0));
    const catOf = (cs) => { const o = {}; for (const c of cs) for (const it of c.items || []) o[it.categoria || "Otros"] = round((o[it.categoria || "Otros"] || 0) + (it.total || 0)); return o; };
    const actual = del(mes), prev = prevMonths(mes, 3);
    const totalMes = sum(actual), totalAnt = sum(del(prev[0]));
    const cats = catOf(actual);
    const prevCats = prev.map((m) => catOf(del(m)));
    const mesesConDatos = prev.filter((m) => del(m).length).length || 1;
    const categorias = Object.keys({ ...cats, ...Object.assign({}, ...prevCats) }).map((k) => {
      const prom = round(prevCats.reduce((s, o) => s + (o[k] || 0), 0) / mesesConDatos);
      return { categoria: k, total: cats[k] || 0, promedio: prom, variacion: prom ? round(((cats[k] || 0) - prom) / prom * 100) : null };
    }).filter((c) => c.total > 0 || c.promedio > 0).sort((a, b) => b.total - a.total);
    // productos en los últimos 90 días hasta fin del mes
    const fin = mes + "-31", ini = new Date(new Date(mes + "-01T00:00") - 60 * 864e5).toISOString().slice(0, 10);
    const ventana = compras.filter((c) => c.fecha >= ini && c.fecha <= fin).sort((a, b) => a.fecha.localeCompare(b.fecha));
    const prods = {};
    for (const c of ventana) for (const it of c.items || []) {
      const k = (it.producto || it.descripcion || "").toLowerCase().trim(); if (!k) continue;
      const p = (prods[k] = prods[k] || { producto: k, categoria: it.categoria, veces: 0, gasto: 0, fechas: [], precios: [] });
      p.gasto = round(p.gasto + (it.total || 0));
      if (p.fechas[p.fechas.length - 1] !== c.fecha) { p.veces++; p.fechas.push(c.fecha); }
      const q = it.cantidad > 0 ? it.cantidad : 1;
      if (it.total > 0) p.precios.push({ fecha: c.fecha, unit: round(it.total / q), unidad: it.unidad || "un" });
    }
    const lista = Object.values(prods).map((p) => {
      let cada = null;
      if (p.fechas.length > 1) { const d = (new Date(p.fechas[p.fechas.length - 1]) - new Date(p.fechas[0])) / 864e5; cada = Math.round(d / (p.fechas.length - 1)); }
      let cambio = null;
      if (p.precios.length > 1) { const a = p.precios[p.precios.length - 2], b = p.precios[p.precios.length - 1]; if (a.unidad === b.unidad && a.unit > 0) cambio = { antes: a.unit, ahora: b.unit, pct: round((b.unit - a.unit) / a.unit * 100), fecha: b.fecha }; }
      return { ...p, cada, cambio };
    });
    const frecuentes = [...lista].sort((a, b) => b.veces - a.veces || b.gasto - a.gasto).slice(0, 8);
    const topGasto = [...lista].sort((a, b) => b.gasto - a.gasto).slice(0, 8);
    const precios = lista.filter((p) => p.cambio && Math.abs(p.cambio.pct) >= 5).sort((a, b) => Math.abs(b.cambio.pct) - Math.abs(a.cambio.pct)).slice(0, 8);
    const serie = [...prevMonths(mes, 5).reverse(), mes].map((m) => ({ mes: m, total: sum(delFull(m)) }));
    return { mes, corte, totalMes, totalAnt, varMes: totalAnt ? round((totalMes - totalAnt) / totalAnt * 100) : null, compras: actual.length,
      ticket: actual.length ? round(totalMes / actual.length) : 0, categorias, frecuentes, topGasto, precios, serie };
  }


  // ---------- Valores que cambian en el tiempo (arriendo, etc.) ----------
  // cambios: [{desde:"AAAA-MM", monto}] → valor vigente para la fecha dada
  function valorEn(base, cambios, fecha) {
    const m = (fecha || "").slice(0, 7);
    let v = base;
    for (const c of [...(cambios || [])].sort((a, b) => a.desde.localeCompare(b.desde))) if (c.desde.slice(0, 7) <= m) v = c.monto;
    return v;
  }
  const mesesEntre = (a, b) => { const [y1, m1] = a.slice(0, 7).split("-").map(Number), [y2, m2] = b.slice(0, 7).split("-").map(Number); return (y2 - y1) * 12 + (m2 - m1); };

  // ---------- Metas de ahorro ----------
  // meta: {objetivo, fecha, inicio:"AAAA-MM-DD", base (ahorrado al crear), aportes:[{monto}]}
  function metaPlan(meta, hoy) {
    const ahorrado = round((meta.aportes || []).reduce((s, a) => s + a.monto, 0));
    const falta = round(Math.max(0, meta.objetivo - ahorrado));
    const meses = Math.max(1, mesesEntre(hoy, meta.fecha) + (meta.fecha.slice(0, 7) === hoy.slice(0, 7) ? 1 : 0));
    const mensual = round(falta / meses);
    const total = Math.max(1, mesesEntre(meta.inicio, meta.fecha));
    const k = Math.min(total, Math.max(0, mesesEntre(meta.inicio, hoy)));
    const base = meta.base || 0;
    const esperado = round(base + (meta.objetivo - base) * k / total);
    const dif = round(ahorrado - esperado);
    const vencida = hoy > meta.fecha;
    const estado = ahorrado >= meta.objetivo ? "lograda" : vencida ? "vencida" : dif >= -Math.max(1, meta.objetivo * 0.01) ? (dif > meta.objetivo * 0.02 ? "adelantada" : "aldia") : "atrasada";
    return { ahorrado, falta, meses, mensual, esperado, dif, estado, pct: Math.min(100, Math.round(ahorrado / meta.objetivo * 100)) };
  }
  // ¿En qué mes llego ahorrando X al mes?
  function metaConCuota(objetivo, ahorrado, cuota, hoy) {
    if (cuota <= 0) return null;
    const n = Math.ceil(Math.max(0, objetivo - ahorrado) / cuota);
    const d = new Date(hoy.slice(0, 4), +hoy.slice(5, 7) - 1 + n, 1);
    return { meses: n, mes: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` };
  }

  // ---------- Lectura de montos y SMS bancarios ----------
  function parseMonto(s) {
    s = String(s || "").replace(/[^\d.,-]/g, "");
    if (!s) return 0;
    const lc = s.lastIndexOf(","), lp = s.lastIndexOf(".");
    if (lc > -1 && lp > -1) { const dec = lc > lp ? "," : "."; s = s.replace(dec === "," ? /\./g : /,/g, "").replace(dec, "."); }
    else if (lc > -1) s = /,\d{2}$/.test(s) && !/,\d{3}/.test(s.slice(0, -3)) && (s.match(/,/g) || []).length === 1 ? s.replace(",", ".") : s.replace(/,/g, "");
    else if (lp > -1) s = /\.\d{2}$/.test(s) && (s.match(/\./g) || []).length === 1 && s.length - lp - 1 === 2 && s.slice(0, lp).length <= 3 ? s : s.replace(/\./g, "");
    const n = parseFloat(s);
    return isFinite(n) ? Math.abs(n) : 0;
  }
  const MESES = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, oct: 10, nov: 11, dic: 12 };
  function parseFecha(txt, hoy) {
    let m = txt.match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    m = txt.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})/);
    if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
    m = txt.toLowerCase().match(/(\d{1,2})\s*(?:de\s*)?(ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)[a-z]*\.?\s*(?:de\s*)?(\d{4})?/);
    if (m) return `${m[3] || hoy.slice(0, 4)}-${String(MESES[m[2]]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return hoy;
  }
  // Ocultar números largos (tarjetas/cuentas): deja solo los últimos 4
  const enmascarar = (s) => String(s || "").replace(/\b(?:\d[ -]?){11,18}\d\b|\d{6,}/g, (x) => "****" + x.replace(/\D/g, "").slice(-4));
  // Formato real de Davivienda (2026): "DAVIVIENDA: Compra . Aprobado(a), $47,900, Tarjeta *8857, Hora 09:17,Lugar DLO*GOOGLE YouTubePrem."
  //                                     "DAVIVIENDA   Descuento   en Internet, $220,000,Cta de Ahorros *1352,Hora 17:52,Lugar C07518(DESC)."
  const DAVI_NOMBRES = [[/^en internet/i, "Pago por internet (PSE)"], [/^compra\s+en establecimiento/i, "Compra con tarjeta débito"], [/debito a solicitud de terceros/i, "Débito automático (terceros)"],
    [/transferencia de fondos a daviplata/i, "Transferencia a Daviplata"], [/transferencia a una llave/i, "Transferencia a llave (Bre-B)"], [/compra con llave/i, "Compra con llave (Bre-B)"], [/pago otros servicios/i, "Pago de servicios"], [/^pago servicio/i, "Pago de servicio"], [/pago tarjeta de credito/i, "Pago tarjeta de crédito"]];
  function parseDavivienda(t, hoy, fecha) {
    if (!/davivienda/i.test(t) || !/\$\s?[\d]/.test(t)) return null;
    const monto = parseMonto((t.match(/\$\s?([\d][\d.,]*\d)/) || [])[1]); if (!monto) return null;
    const tarjeta = (t.match(/(?:Tarjeta|Cta\.? de Ahorros|Cta\.? Corriente|Cuenta)[^*\d]{0,6}\*(\d{4})/i) || [])[1] || "";
    const hora = (t.match(/Hora\s*(\d{1,2}:\d{2})/i) || [])[1] || "";
    let lugar = ((t.match(/Lugar\s+(.+?)\s*\.?\s*$/i) || [])[1] || "").replace(/\s+/g, " ").trim();
    if (/^C\d+\s*\(DESC\)$/i.test(lugar)) lugar = "";
    let concepto = t.replace(/^\s*davivienda\s*[:.]?\s*/i, "").split(/,?\s*\$/)[0].replace(/\bDescuento\b|Aprobado\(a\)|[.,:]/gi, " ").replace(/\s+/g, " ").trim();
    for (const [re, n] of DAVI_NOMBRES) if (re.test(concepto)) { concepto = n; break; }
    const low = concepto.toLowerCase();
    const ingreso = /abono|recib|consignaci|ingreso|deposito|devoluci|reintegro/.test(low);
    const subtipo = /pago tarjeta de cr/.test(low) ? "interno" : /retiro/.test(low) ? "retiro" : /transfer/.test(low) ? "transferencia" : ingreso ? "ingreso" : /pago/.test(low) ? "pago" : "compra";
    const comercio = lugar && lugar.toLowerCase() !== "didi" ? lugar : lugar ? "DiDi Rides" : concepto || "Movimiento";
    return { fecha: fecha || hoy, hora, monto: round(monto), comercio: enmascarar(comercio), tarjeta, tipo: ingreso ? "ingreso" : "gasto", subtipo, texto: enmascarar(t).slice(0, 300) };
  }
  // Correos de Davivienda (movimientos y pagos automáticos). Devuelve el mismo formato que parseSMS.
  const MESL = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
  function parseCorreo(txt) {
    const t = String(txt || "").replace(/\r/g, "");
    let m = t.match(/movimiento de su (Cta\.? de Ahorros|Cuenta Corriente|Cta\.? Corriente|Tarjeta Cr[eé]dito|Tarjeta D[eé]bito)[^*\d]*\**(\d{4})/i);
    if (m) {
      const fecha = (t.match(/Fecha:\s*(\d{4})\/(\d{2})\/(\d{2})/) || []).slice(1).join("-");
      const hora = ((t.match(/Hora:\s*(\d{1,2}:\d{2})/) || [])[1] || "").padStart(5, "0");
      const monto = parseMonto((t.match(/Valor Transacci[oó]n:\s*\$?\s*([\d.,]+)/i) || [])[1]);
      const clase = ((t.match(/Clase de Movimiento:\s*(.+)/i) || [])[1] || "").replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
      let lugar = ((t.match(/Lugar de Transacci[oó]n:\s*(.+)/i) || [])[1] || "").replace(/\s+/g, " ").trim();
      if (!fecha || !monto) return null;
      if (/^C\d+\s*\(DESC\)$/i.test(lugar)) lugar = "";
      let concepto = clase;
      for (const [re, n] of DAVI_NOMBRES) if (re.test(clase)) { concepto = n; break; }
      const low = clase.toLowerCase(), ingreso = /abono|recib|consignaci|ingreso|deposito|devoluci|reintegro/.test(low);
      const subtipo = /pago tarjeta de cr/.test(low) ? "interno" : /retiro/.test(low) ? "retiro" : /transfer/.test(low) ? "transferencia" : ingreso ? "ingreso" : /pago/.test(low) ? "pago" : "compra";
      return { fecha, hora, monto: round(monto), comercio: enmascarar(lugar && lugar.toLowerCase() !== "didi" ? lugar : lugar ? "DiDi Rides" : concepto || "Movimiento"), tarjeta: m[2], tipo: ingreso ? "ingreso" : "gasto", subtipo, texto: enmascarar(`${clase} ${lugar}`).slice(0, 200) };
    }
    m = t.match(/pago autom[aá]tico programado con el alias (.+?), cuya referencia[\s\S]*?servicio de (.+?), se realiz[oó] exitosamente el (\d{1,2}) de (\w+) de (\d{4})[\s\S]*?terminado en X*(\d{4}) por valor de \$\s*([\d.,]+)/i);
    if (m) {
      const [, alias, servicio, d, mes, y, tar, val] = m;
      return { fecha: `${y}-${String(MESL[mes.toLowerCase()] || 1).padStart(2, "0")}-${d.padStart(2, "0")}`, hora: "", monto: round(parseMonto(val)), comercio: enmascarar(servicio.trim()), tarjeta: tar, tipo: "gasto", subtipo: "pago", texto: enmascarar(`Pago automático ${alias.trim()} – ${servicio.trim()}`) };
    }
    return null;
  }

  function parseSMS(txt, hoy, fecha) {
    const t = String(txt || "").replace(/\s+/g, " ").trim();
    if (!t) return null;
    const dv = parseDavivienda(t, hoy, fecha); if (dv) return dv;
    const mm = t.match(/(?:\$|COP|USD|valor(?: de)?|por)\s*\$?\s*([\d][\d.,]*)/i);
    if (!mm) return null;
    const monto = parseMonto(mm[1]); if (!monto) return null;
    const low = t.toLowerCase();
    const ingreso = /(abono|recib|consignaci|transferencia recibida|ingreso|reintegro|devoluci)/.test(low) && !/(pago|compra|retiro)/.test(low.slice(0, 40));
    const tipo = /retiro/.test(low) ? "retiro" : /(pago|debito automatico|débito automático|domiciliado)/.test(low) ? "pago" : /transfer/.test(low) ? "transferencia" : ingreso ? "ingreso" : "compra";
    let comercio = "";
    const cm = t.match(/\b(?:en|a|en el comercio|establecimiento|comercio)\s+([A-Za-zÁÉÍÓÚÑáéíóúñ0-9&*.' -]{3,40}?)(?=\s+(?:el|con|por|desde|tarjeta|tarj|t\.|cuenta|cta|fecha|hora|a las|\d{1,2}[\/:-])|[.,;]|$)/i);
    if (cm) comercio = cm[1].trim();
    if (ingreso || /cuenta|cta/i.test(comercio)) { const am = low.match(/abono (?:de |por )?([a-záéíóúñ ]{3,25}?)(?= por| en| de \$|$)/); comercio = am ? am[1].trim().replace(/^./, (c) => c.toUpperCase()) : "Ingreso"; }
    const tar = t.match(/(?:\*+|terminada en|termina en|final|tarj(?:eta)?\.?\s*(?:no\.?)?\s*\**)\s*(\d{4})\b/i);
    return { fecha: parseFecha(t, hoy), monto: round(monto), comercio: enmascarar(comercio || (tipo === "retiro" ? "Retiro cajero" : "Movimiento")), tarjeta: tar ? tar[1] : "", tipo: ingreso ? "ingreso" : "gasto", subtipo: tipo, texto: enmascarar(t).slice(0, 300) };
  }
  // separa varios SMS pegados juntos
  function splitSMS(txt) {
    const out = String(txt || "").split(/\r?\n|,?\s*(?=DAVIVIENDA[\s:.])/i).map((s) => s.trim().replace(/^,\s*/, "")).filter((s) => s.length > 10 && /\$\s?\d/.test(s));
    return [...new Set(out)]; // el mismo SMS pegado dos veces cuenta una vez
  }
  // Clave de comercio para reglas ("TERPEL CALLE 80 BOG 1234" → "terpel calle")
  const claveComercio = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\*+\d*|\d+/g, " ").replace(/[^a-z& ]/g, " ").replace(/\s+/g, " ").trim().split(" ").filter((w) => w.length > 1).slice(0, 2).join(" ");

  // Estadísticas por categoría (gastos personales), comparando con promedio de 3 meses previos
  function gastoStats(gastos, mes, corte = 31) {
    const g = gastos.filter((x) => x.tipo !== "ingreso" && x.tipo !== "ahorro");
    const del = (m, full) => g.filter((x) => (x.fecha || "").slice(0, 7) === m && (full || +x.fecha.slice(8, 10) <= corte));
    const sum = (a) => round(a.reduce((s, x) => s + x.monto, 0));
    const cat = (a) => { const o = {}; for (const x of a) o[x.categoria || "Otros"] = round((o[x.categoria || "Otros"] || 0) + x.monto); return o; };
    const prev = prevMonths(mes, 3), act = del(mes), cats = cat(act), pc = prev.map((m) => cat(del(m)));
    const con = prev.filter((m) => del(m).length).length || 1;
    const categorias = Object.keys(Object.assign({}, cats, ...pc)).map((k) => { const p = round(pc.reduce((s, o) => s + (o[k] || 0), 0) / con); return { categoria: k, total: cats[k] || 0, promedio: p, variacion: p ? round(((cats[k] || 0) - p) / p * 100) : null }; }).filter((c) => c.total || c.promedio).sort((a, b) => b.total - a.total);
    const com = {};
    for (const x of act) { const k = x.comercio || "—"; (com[k] = com[k] || { comercio: k, categoria: x.categoria, veces: 0, total: 0 }); com[k].veces++; com[k].total = round(com[k].total + x.monto); }
    const ant = sum(del(prev[0]));
    const ingresos = round(gastos.filter((x) => x.tipo === "ingreso" && (x.fecha || "").slice(0, 7) === mes).reduce((s, x) => s + x.monto, 0));
    const ahorro = round(gastos.filter((x) => x.tipo === "ahorro" && x.sentido !== "entra" && (x.fecha || "").slice(0, 7) === mes).reduce((s, x) => s + x.monto, 0));
    return { ahorro, total: sum(act), anterior: ant, variacion: ant ? round((sum(act) - ant) / ant * 100) : null, n: act.length, categorias, comercios: Object.values(com).sort((a, b) => b.total - a.total).slice(0, 8), ingresos,
      serie: [...prevMonths(mes, 5).reverse(), mes].map((m) => ({ mes: m, total: sum(del(m, true)) })) };
  }

  const api = { parseCorreo, valorEn, mesesEntre, metaPlan, metaConCuota, parseMonto, parseFecha, parseSMS, splitSMS, enmascarar, claveComercio, gastoStats, marketStats, prevMonths, debtStatus, netBalance, planSettlement, fifo, kidBalances, round, signo, EPS };
  if (typeof module !== "undefined") module.exports = api;
  else root.Logic = api;
})(typeof window !== "undefined" ? window : globalThis);
