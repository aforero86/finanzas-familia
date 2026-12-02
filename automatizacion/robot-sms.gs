/**
 * ROBOT DE SMS Y CORREO → Finanzas Familia
 * - SMS: MacroDroid envía cada SMS de Davivienda a esta app web (doPost).
 * - Correo: cada 10 minutos revisa Gmail (correos de Davivienda reenviados desde Hotmail).
 *   Para activarlo, ejecuta UNA VEZ la función "instalar".
 * Recibe el texto de cada SMS de Davivienda (enviado por MacroDroid desde el celular),
 * lo lee y lo agrega a "Mis gastos" en Firebase. La app lo clasifica con tus reglas.
 *
 * Configuración (Proyecto → ⚙️ Configuración del proyecto → Propiedades de la secuencia de comandos):
 *   ROBOT_PASS  = contraseña del usuario robot creado en Firebase
 *   CLAVE       = una clave secreta inventada (la misma que pones en MacroDroid)
 * Nada secreto va en este archivo.
 */
const APP = {
  apiKey: "AIzaSyAK9_Uv7EX6xD2hfRt8oTh4adK0MxrzYWs",
  proyecto: "finanzas-familia-62096",
  robot: "robot@finanzas-familia.app",
  duenio: "aforero86@gmail.com",
  logica: "https://aforero86.github.io/finanzas-familia/logic.js",
  zona: "America/Bogota",
};

// MacroDroid hace POST a la URL de esta app web: ?k=CLAVE  con el texto del SMS en el cuerpo
function doPost(e) {
  const props = PropertiesService.getScriptProperties();
  if (!e || !e.parameter || e.parameter.k !== props.getProperty("CLAVE")) return salida({ ok: false, error: "clave" });
  const texto = (e.postData && e.postData.contents) || e.parameter.t || "";
  try { return salida(procesar(texto)); } catch (err) { return salida({ ok: false, error: String(err) }); }
}
// ===== CORREO =====
// Ejecuta esta función UNA vez: crea la revisión automática cada 10 minutos.
function instalar() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === "revisarCorreo").forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("revisarCorreo").timeBased().everyMinutes(10).create();
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty("DESDE")) p.setProperty("DESDE", Utilities.formatDate(new Date(), APP.zona, "yyyy-MM-dd"));
  revisarCorreo();
  Logger.log("Listo: revisando correos cada 10 minutos (movimientos desde " + p.getProperty("DESDE") + ")");
}
function revisarCorreo() {
  const L = logica(), desde = PropertiesService.getScriptProperties().getProperty("DESDE") || "2000-01-01";
  const etiqueta = GmailApp.getUserLabelByName("finanzas-ok") || GmailApp.createLabel("finanzas-ok");
  const hilos = GmailApp.search('newer_than:15d -label:finanzas-ok ("se ha registrado el siguiente movimiento" OR "pago automático programado")', 0, 50);
  const res = [];
  for (const h of hilos) {
    for (const msg of h.getMessages()) {
      const r = L.parseCorreo(msg.getPlainBody());
      if (!r || r.fecha < desde) continue;
      const g = { fecha: r.fecha, hora: r.hora || "", monto: r.monto, comercio: r.comercio, tarjeta: r.tarjeta || "", tipo: r.tipo, subtipo: r.subtipo || "", texto: r.texto, moneda: "COP", origen: "email-auto", porClasificar: true, categoria: "Otros", creadoEn: Date.now(), creadoPor: APP.robot };
      try { res.push(crear(g, L)); } catch (e) { res.push(String(e)); }
    }
    h.addLabel(etiqueta);
  }
  if (res.length) Logger.log(res);
}

// ===== SMS =====
// Para probar desde el editor: ejecuta "prueba"
function prueba() {
  Logger.log(procesar("DAVIVIENDA: Compra . Aprobado(a), $1,000, Tarjeta *8857, Hora 10:41,Lugar PRUEBA ROBOT ."));
}

function procesar(texto) {
  const L = logica();
  const hoy = Utilities.formatDate(new Date(), APP.zona, "yyyy-MM-dd");
  const msgs = L.splitSMS(texto);
  const res = [];
  for (const m of msgs) {
    const r = L.parseSMS(m, hoy, hoy);
    if (!r) { res.push({ ignorado: m.slice(0, 40) }); continue; }
    const g = { fecha: r.fecha, hora: r.hora || "", monto: r.monto, comercio: r.comercio, tarjeta: r.tarjeta || "", tipo: r.tipo, subtipo: r.subtipo || "", texto: r.texto, moneda: "COP", origen: "sms-auto", porClasificar: true, categoria: "Otros", creadoEn: Date.now(), creadoPor: APP.robot };
    res.push({ id: crear(g, L), monto: g.monto, comercio: g.comercio });
  }
  return { ok: true, res };
}

// Mismo identificador que usa la app (evita duplicados si el SMS se carga a mano también)
function idDe(g, L) {
  let h = 0;
  const s = `${g.fecha}|${Math.round(g.monto)}|${L.claveComercio(g.comercio)}|${g.tarjeta || ""}${g.hora ? "|" + g.hora : ""}`;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return "g" + g.fecha.replace(/-/g, "") + h.toString(36);
}

function crear(g, L) {
  const id = idDe(g, L);
  const url = `https://firestore.googleapis.com/v1/projects/${APP.proyecto}/databases/(default)/documents/users/${encodeURIComponent(APP.duenio)}/gastos/${id}?currentDocument.exists=false`;
  const r = UrlFetchApp.fetch(url, { method: "patch", contentType: "application/json", muteHttpExceptions: true,
    headers: { Authorization: "Bearer " + token() }, payload: JSON.stringify({ fields: aCampos(g) }) });
  const c = r.getResponseCode();
  if (c === 200) return id;
  if (c === 409 || /ALREADY_EXISTS|FAILED_PRECONDITION/.test(r.getContentText())) return id + " (ya estaba)";
  throw new Error("Firestore " + c + ": " + r.getContentText().slice(0, 200));
}

function token() {
  const cache = CacheService.getScriptCache(), t = cache.get("tok");
  if (t) return t;
  const r = UrlFetchApp.fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + APP.apiKey, {
    method: "post", contentType: "application/json", muteHttpExceptions: true,
    payload: JSON.stringify({ email: APP.robot, password: PropertiesService.getScriptProperties().getProperty("ROBOT_PASS"), returnSecureToken: true }) });
  const j = JSON.parse(r.getContentText());
  if (!j.idToken) throw new Error("No pudo iniciar sesión el robot: " + r.getContentText().slice(0, 200));
  cache.put("tok", j.idToken, 3000);
  return j.idToken;
}

function aCampos(o) {
  const f = {};
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === "boolean") f[k] = { booleanValue: v };
    else if (typeof v === "number") f[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    else f[k] = { stringValue: String(v) };
  }
  return f;
}

// Usa la misma lógica de lectura de SMS que la app (se actualiza sola cuando se mejora la app)
function logica() {
  const cache = CacheService.getScriptCache();
  const cargar = (fresco) => {
    let code = fresco ? null : cache.get("logic");
    if (!code) { code = UrlFetchApp.fetch(APP.logica + "?v=" + Date.now()).getContentText(); cache.put("logic", code, 3600); }
    const root = {};
    new Function("window", "module", code)(root, undefined);
    return root.Logic;
  };
  let L = cargar(false);
  if (!L.parseCorreo) L = cargar(true); // la copia guardada era vieja
  return L;
}

function salida(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
