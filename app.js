{
// ---------- Almacenamiento ----------
const hasExt = typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;
// En la extensión se guarda en Chrome; en el celular, en la base de datos del navegador.
const idb = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open("guardarropa", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction("kv", mode); const rq = fn(t.objectStore("kv")); t.oncomplete = () => res(rq && rq.result); t.onerror = () => rej(t.error); }); };
  return {
    get: k => tx("readonly", s => s.get(k)),
    set: (k, v) => tx("readwrite", s => s.put(v, k)),
    async all() { const keys = await tx("readonly", s => s.getAllKeys()); const vals = await tx("readonly", s => s.getAll()); return Object.fromEntries(keys.map((k, i) => [k, vals[i]])); }
  };
})();
const store = {
  async get(k) { return hasExt ? (await chrome.storage.local.get(k))[k] : idb.get(k); },
  async set(k, v) { return hasExt ? chrome.storage.local.set({ [k]: v }) : idb.set(k, v); },
  async all() { return hasExt ? chrome.storage.local.get(null) : idb.all(); }
};
if (!hasExt && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
const aData = async url => { const b = await (await fetch(url)).blob(); return await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); };
const send = msg => {
  if (hasExt) return chrome.runtime.sendMessage(msg);
  if (msg.type === "fetchImage") return aData(msg.url).then(data => ({ ok: true, data })).catch(() => ({ ok: false }));
  if (msg.type === "tryon") return probarConGemini(msg.job);
  return Promise.resolve({ ok: false });
};

// ---------- Probador en el celular: llama directo a Gemini con tu clave ----------
function armarPedido(job, hasProductImage, mias, fondo) {
  const base = "Generá una imagen editando la primera foto que te mandé, que soy yo. Es una edición de ropa, no una foto nueva. " +
    "Mantené exactamente mi cara, mi pelo, mi barba si tengo, mi altura y mi contextura real, con mi panza tal como es: no me hagas más delgado ni más musculoso. " +
    "Mantené mi postura, el encuadre, la luz y la cámara exactamente iguales. " +
    (fondo === "liso"
      ? "Reemplazá todo el fondo por una pared lisa gris claro y un piso liso, como un estudio de fotos, sin muebles ni objetos. "
      : "El fondo tiene que quedar idéntico al original, píxel por píxel: la misma habitación, los mismos muebles, objetos, paredes, piso, puertas y colores, en el mismo lugar. No agregues, saques, muevas ni ordenes nada del fondo. ") +
    "Lo único que cambia es la ropa que tengo puesta. ";
  let ropa;
  if (mias.length) {
    let n = 2; const partes = [];
    if (hasProductImage) partes.push(`la foto ${n++} es la prenda nueva que quiero probar (${job.nombre})`);
    mias.forEach(m => partes.push(`la foto ${n++} es mi ${m.nombre}`));
    ropa = "Las otras fotos son prendas: " + partes.join("; ") + ". Vestime con exactamente esas prendas, con sus mismos colores, telas y formas. " +
      (!hasProductImage && !/^Con mi ropa/.test(job.nombre) ? `Además: ${job.nombre}. ` : "") +
      (job.combinar ? `Completá con: ${job.combinar}. ` : "Lo que falte del conjunto, completalo con algo simple que combine. ");
  } else if (hasProductImage) {
    ropa = `Poneme exactamente la prenda de la segunda foto (${job.nombre}), con su mismo color, tela y forma. ` +
      (job.combinar ? `Combinala con: ${job.combinar}. ` : "Completá con ropa que ya combine: jean azul oscuro o chino arena y mocasines bordó. ");
  } else {
    ropa = `Ropa: ${job.nombre}. ` + (job.combinar ? `Combinado con: ${job.combinar}. ` : "");
  }
  return base + ropa + "Que la ropa me calce bien, con calce regular, mostrando cómo me quedaría de verdad. Foto realista, de cuerpo entero, mostrando los zapatos. Repito: no toques nada que no sea la ropa.";
}


// Junta tu foto, la de la prenda nueva y las de tu ropa, y arma el pedido para Gemini.
async function juntarParaGemini(job) {
  const foto = await store.get("miFoto");
  let productImg = job.imagenData || null;
  if (!productImg && job.imagenUrl) { try { productImg = await aData(job.imagenUrl); } catch (e) {} }
  const ropa = (await store.get("ropa")) || [];
  const mias = (job.ropaIds || []).map(i => ropa.find(r => r.id === i)).filter(Boolean).slice(0, 4);
  const extras = []; for (const m of mias) { try { extras.push(m.imagen || (m.imagenUrl ? await aData(m.imagenUrl) : null)); } catch (e) { extras.push(null); } }
  const conFoto = mias.filter((m, i) => extras[i]);
  const sinFoto = mias.filter((m, i) => !extras[i]).map(m => "mi " + m.nombre);
  if (sinFoto.length) job.combinar = [job.combinar, sinFoto.join(", ")].filter(Boolean).join(", ");
  const pedido = armarPedido(job, !!productImg, conFoto, (await store.get("fondo")) || "cuarto");
  return { fotos: [foto, productImg, ...extras].filter(Boolean), pedido };
}
// Modo gratis: abre Compartir con las fotos y deja el pedido copiado, para mandarlo a la app Gemini.
async function porAppGemini(job) {
  const { fotos, pedido } = await juntarParaGemini(job);
  const files = await Promise.all(fotos.map(async (d, i) => { const b = await (await fetch(d)).blob(); return new File([b], (i === 0 ? "yo" : "prenda-" + i) + "." + (b.type.split("/")[1] || "jpg"), { type: b.type }); }));
  const instrucciones = `Mirá la ropa de las otras fotos y armá la imagen. ${pedido}`;
  sheet(`<h2>Verte con Gemini</h2>
    <div class="mini">${fotos.map(d => `<button tabindex="-1"><img src="${d}" alt=""></button>`).join("")}</div>
    <ol class="pasos"><li>Tocá <b>Abrir Gemini</b> y elegí la app <b>Gemini</b> en el menú.</li>
      <li>Si el pedido no aparece escrito, mantené apretado en el cuadro de texto, <b>Pegar</b>, y mandalo.</li>
      <li>Cuando Gemini te devuelva la foto, mantené apretada la imagen, <b>Guardar en Fotos</b>, y volvé acá para subirla.</li></ol>
    <div class="actions"><button class="pri big" id="gabrir">Abrir Gemini</button><button id="gcopiar">Copiar el pedido</button></div>
    <label class="drop small" style="margin-top:16px">${ICON.mas}<span><b>Ya la tengo: subir la foto que hizo Gemini</b></span><input type="file" accept="image/*" id="gsubir" hidden></label>`, bg => {
    const copiar = () => navigator.clipboard && navigator.clipboard.writeText(instrucciones).catch(() => {});
    bg.querySelector("#gcopiar").onclick = () => { copiar(); toast("Pedido copiado."); };
    bg.querySelector("#gabrir").onclick = () => {
      copiar();
      const datos = { files, text: instrucciones };
      if (navigator.canShare && navigator.canShare(datos)) navigator.share(datos).catch(() => {});
      else if (navigator.canShare && navigator.canShare({ files })) navigator.share({ files }).catch(() => {});
      else { toast("Tu teléfono no deja compartir fotos desde acá. Copié el pedido."); }
    };
    bg.querySelector("#gsubir").onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      const prob = (await store.get("probador")) || [];
      prob.unshift({ id: "p" + Date.now(), nombre: job.nombre, url: job.url || "", tienda: job.tienda || "", precio: job.precio || "", imagen: await achicar(f, 1400), fecha: Date.now(), veredicto: "" });
      await store.set("probador", prob); closeSheet(); toast("Guardada en Mis fotos."); go("fotos");
    };
  });
  return { ok: true, manual: true };
}
async function probarConGemini(job) {
  const foto = await store.get("miFoto"); if (!foto) return { ok: false, error: "Primero subí tu foto en Ajustes." };
  const clave = await store.get("geminiClave");
  if (!clave || ((await store.get("modoFotos")) || "app") === "app") return porAppGemini(job);
  let productImg = job.imagenData || null;
  if (!productImg && job.imagenUrl) { try { productImg = await aData(job.imagenUrl); } catch (e) {} }
  const ropa = (await store.get("ropa")) || [];
  const mias = (job.ropaIds || []).map(i => ropa.find(r => r.id === i)).filter(Boolean).slice(0, 4);
  const extras = []; for (const m of mias) { try { extras.push(m.imagen || (m.imagenUrl ? await aData(m.imagenUrl) : null)); } catch (e) { extras.push(null); } }
  const conFoto = mias.filter((m, i) => extras[i]);
  const sinFoto = mias.filter((m, i) => !extras[i]).map(m => "mi " + m.nombre);
  if (sinFoto.length) job.combinar = [job.combinar, sinFoto.join(", ")].filter(Boolean).join(", ");
  const pedido = armarPedido(job, !!productImg, conFoto, (await store.get("fondo")) || "cuarto");
  const id = "p" + Date.now();
  const pend = (await store.get("pendientes")) || {};
  pend[id] = { id, nombre: job.nombre, combinar: job.combinar || "", url: job.url || "", tienda: job.tienda || "", precio: job.precio || "", ropaIds: job.ropaIds || [], inicio: Date.now(), estado: "generando" };
  await store.set("pendientes", pend);
  const parte = d => { const [h, b] = d.split(","); return { inline_data: { mime_type: h.match(/:(.*?);/)[1], data: b } }; };
  const imgs = [foto, productImg, ...extras].filter(Boolean).map(parte);
  const modelo = (await store.get("geminiModelo")) || "gemini-2.5-flash-image";
  (async () => {
    let error = "Gemini no devolvió la imagen.";
    for (let intento = 0; intento < 2; intento++) {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": clave },
          body: JSON.stringify({ contents: [{ role: "user", parts: [...imgs, { text: (intento ? "Generá la imagen, por favor. " : "") + pedido }] }], generationConfig: { responseModalities: ["IMAGE", "TEXT"] } })
        });
        const j = await r.json();
        if (!r.ok) { error = r.status === 429 ? "Se terminó el cupo gratis de Gemini por ahora. Probá más tarde o activá la facturación en Google AI Studio." : r.status === 400 || r.status === 403 ? "La clave de Gemini no anda. Revisala en Ajustes." : (j.error && j.error.message) || "Error de Gemini."; if (r.status !== 500 && r.status !== 503) break; continue; }
        const partes = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
        const im = partes.find(p => p.inlineData || p.inline_data);
        if (im) {
          const d = im.inlineData || im.inline_data;
          const prob = (await store.get("probador")) || [];
          const p = (await store.get("pendientes")) || {}; const meta = p[id] || {};
          prob.unshift({ id, nombre: meta.nombre || job.nombre, combinar: meta.combinar, url: meta.url, tienda: meta.tienda, precio: meta.precio, imagen: `data:${d.mimeType || d.mime_type};base64,${d.data}`, fecha: Date.now(), veredicto: "" });
          await store.set("probador", prob); delete p[id]; await store.set("pendientes", p);
          toast("Tu foto está lista."); if (location.hash === "#fotos" || !location.hash) render(); else render();
          return;
        }
        const txt = partes.map(p => p.text).filter(Boolean).join(" ");
        if (txt) error = "Gemini contestó: " + txt.slice(0, 160);
      } catch (e) { error = "No hay conexión con Gemini."; }
    }
    const p = (await store.get("pendientes")) || {}; if (p[id]) { p[id].estado = "error"; p[id].error = error; await store.set("pendientes", p); } render();
  })();
  return { ok: true, id };
}

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = s => document.querySelector(s);
const toast = t => { const e = $("#toast"); e.textContent = t; e.classList.add("show"); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove("show"), 3200); };
const fileToData = f => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
const EUR_USD = 1.15; // aproximado: 1 dólar ≈ 0,87 euros
const CAT = { arriba: "Arriba", abajo: "Pantalones y bermudas", abrigo: "Abrigos", calzado: "Calzado", accesorio: "Accesorios" };
const EVITAR = ["salmon"];
const APP_VERSION = "2.0.0";
const ACLOSET = f => "https://acloset-global-cdn.acloset.net/clothes/original/8361375-" + f + ".webp?options=f%3Dwebp%26q%3D85%26w%3D600";
// Si la extensión cargada es más vieja que este archivo, se recarga sola para tomar los cambios.
if (hasExt && chrome.runtime.getManifest().version !== APP_VERSION) { chrome.storage.local.set({ reabrir: true }).then(() => chrome.runtime.reload()); }
async function migrar() {
  if (SEED.personal && !(await store.get("personal"))) await store.set("personal", SEED.personal);
  if ((await store.get("ropaV")) >= 3) return;
  const vieja = (await store.get("ropa")) || [];
  const fotosPropias = Object.fromEntries(vieja.filter(r => r.imagen).map(r => [r.id, r.imagen]));
  const mias = vieja.filter(r => r.origen === "yo");
  const ropa = SEED.placard.map(([f, c, n, m, col]) => ({ id: "k" + f.slice(-10), categoria: c, nombre: n, marca: m, color: col, imagenUrl: ACLOSET(f), origen: "acloset" }))
    .concat(SEED.placardSinFoto.map(([c, n, m, col], i) => ({ id: "s" + i, categoria: c, nombre: n, marca: m, color: col, origen: "acloset" })), mias);
  ropa.forEach(r => { if (fotosPropias[r.id] && r.origen !== "yo") r.imagen = fotosPropias[r.id]; });
  await store.set("ropa", ropa); await store.set("ropaV", 3);
}
const fotoDe = r => r.imagen || r.imagenUrl || "";

async function seed() {
  if (await store.get("seeded")) return;
  await store.set("ropa", SEED.ropa.map((r, i) => ({ id: "r" + i, categoria: r[0], nombre: r[1], marca: r[2], color: r[3] })));
  await store.set("compras", SEED.compras.map((c, i) => ({ id: "c" + i, nombre: c[0], categoria: c[1], temporada: c[2], prioridad: c[3], donde: c[4], precio: c[5], nota: c[6], estado: "pendiente" })));
  await store.set("probador", (await store.get("probador")) || []);
  await store.set("seeded", true);
}

const COLORES = ["azul", "marino", "negro", "gris", "carbon", "bordo", "arena", "crudo", "camel", "chocolate", "oliva", "petroleo", "terracota", "salmon"];
const colorHex = c => ({ gris: "#8a8a8a", marino: "#1f2a44", negro: "#111", bordo: "#6d1f2b", azul: "#3d5fa8", arena: "#d8c3a0", salmon: "#f4a58a", crudo: "#efe6d2", carbon: "#3d3d3d", chocolate: "#4a2e22", camel: "#c19a6b", oliva: "#6b6b3a", petroleo: "#1f6f78", terracota: "#b5562f" }[c] || "#ccc");
const achicar = async (f, max = 900) => {
  const img = new Image(); img.src = await fileToData(f); await img.decode();
  const k = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement("canvas");
  c.width = img.width * k; c.height = img.height * k; c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85);
};
const probarRopa = async (ids, extra = {}) => {
  const ropa = await store.get("ropa"); const prendas = ids.map(id => ropa.find(r => r.id === id)).filter(Boolean);
  if (prendas.length > 4) { toast("Elegí hasta cuatro prendas tuyas por foto."); return; }
  const r = await send({ type: "tryon", job: Object.assign({ nombre: extra.nombre || "Con mi ropa: " + prendas.map(p => p.nombre).join(", "), ropaIds: ids }, extra) });
  toast(r.ok ? "Generando en Gemini. En uno o dos minutos la ves en Probador." : r.error);
};
// ---------- Sugerencias ----------
const TIPO = n => {
  n = (n || "").toLowerCase();
  const t = [["remera", /remera/], ["chomba", /chomba/], ["camisaCorta", /camisa.*(manga corta|cubano)|cuello abierto/], ["camisa", /camisa|sobrecamisa/],
    ["sueter", /su[eé]ter|merino/], ["buzo", /buzo/], ["chalecoLana", /chaleco de lana/], ["bermuda", /bermuda/], ["malla", /malla/], ["jean", /jean/],
    ["vestir", /vestir|sastrero/], ["chino", /chino|pantal[oó]n/], ["blazer", /blazer|saco/], ["sobretodo", /sobretodo/], ["parka", /parka/],
    ["inflable", /inflable/], ["campera", /campera|chaqueta/], ["zapatillas", /zapatilla/], ["mocasines", /mocas[ií]n/], ["botas", /bota/],
    ["sandalias", /sandalia|ojota/], ["bufanda", /bufanda/], ["cuello", /cuello/], ["gorro", /gorro|boina/], ["guantes", /guante/], ["cinturon", /cintur[oó]n/]];
  for (const [k, re] of t) if (re.test(n)) return k;
  return "";
};
// Qué colores van bien juntos con tu paleta (otoño profundo).
const VA = {
  marino: "arena crudo gris camel chocolate bordo oliva terracota petroleo azul carbon",
  azul: "arena crudo gris chocolate marino camel carbon bordo",
  arena: "marino chocolate oliva petroleo bordo terracota azul crudo carbon gris camel",
  crudo: "marino azul arena chocolate oliva petroleo bordo terracota carbon gris camel negro",
  gris: "bordo camel crudo marino azul petroleo chocolate negro carbon",
  carbon: "bordo camel crudo arena azul petroleo gris",
  negro: "gris crudo camel carbon",
  chocolate: "arena crudo azul marino oliva camel petroleo",
  camel: "marino gris crudo chocolate bordo oliva carbon azul negro",
  oliva: "arena crudo chocolate marino camel",
  bordo: "gris carbon arena marino crudo camel",
  petroleo: "arena crudo gris chocolate marino carbon",
  terracota: "arena crudo marino oliva chocolate",
  salmon: "marino gris"
};
const combina = (a, b) => !a || !b ? 1 : a === b ? (["marino", "gris", "arena", "crudo"].includes(a) ? 0.4 : 0) : (VA[a] || "").split(" ").includes(b) ? 2 : 0.3;
const OCASIONES = {
  clase: { nombre: "Dar clase", arriba: ["camisa", "chomba", "camisaCorta", "sueter"], abajo: ["chino", "vestir", "jean"], calzado: ["mocasines", "botas", "zapatillas"], capa: ["blazer", "chalecoLana", "sueter", "campera"] },
  salir: { nombre: "Cursar y salir", arriba: ["remera", "chomba", "camisaCorta", "camisa", "sueter", "buzo"], abajo: ["jean", "chino", "bermuda"], calzado: ["zapatillas", "botas", "mocasines"], capa: ["campera", "buzo", "sueter", "blazer"] },
  finde: { nombre: "Fin de semana y pileta", arriba: ["remera", "chomba", "camisaCorta", "buzo"], abajo: ["bermuda", "jean", "chino", "malla"], calzado: ["zapatillas", "sandalias", "mocasines"], capa: ["buzo", "campera", "inflable"] },
  misa: { nombre: "Actos formales", arriba: ["camisa", "sueter", "chomba"], abajo: ["vestir", "chino"], calzado: ["mocasines", "botas"], capa: ["blazer", "sobretodo", "sueter", "chalecoLana"] }
};
const CIUDADES = { auto: "Automático", ba: ["Buenos Aires", -34.6, -58.44], madrid: ["Madrid", 40.42, -3.7], londres: ["Londres", 51.51, -0.13], paris: ["París", 48.86, 2.35], roma: ["Roma", 41.9, 12.5], nuevayork: ["Nueva York", 40.71, -74.0] };
let VIAJE = [], CASA = "ba";
const ciudadDe = (dia) => { const d = dia.toISOString().slice(0, 10); const t = VIAJE.find(v => d >= v.desde && d < v.hasta); return t ? t.ciudad : CASA; };
// Datos personales (ciudades, viaje, nombres de ocasiones, colores) que vienen guardados y no en el código.
async function cargarPersonal() {
  const per = (await store.get("personal")) || {};
  Object.assign(CIUDADES, per.ciudades || {}); VIAJE = per.viaje || []; CASA = per.casa || "ba";
  for (const [k, n] of Object.entries(per.ocasiones || {})) if (OCASIONES[k]) OCASIONES[k].nombre = n;
  if (per.paleta) SEED.paleta = per.paleta; if (per.estilo) SEED.estilo = per.estilo;
}
const CIELO = c => c === 0 ? "despejado" : c <= 3 ? "algo nublado" : c <= 48 ? "con niebla" : c <= 67 ? "con lluvia" : c <= 77 ? "con nieve" : c <= 82 ? "con chaparrones" : "con tormenta";
async function clima(clave, diaIdx) {
  const [nom, lat, lon] = CIUDADES[clave];
  const cache = (await store.get("climaCache")) || {};
  const k = clave + new Date().toISOString().slice(0, 13);
  let d = cache[k];
  if (!d) {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,precipitation_probability_max,weathercode,wind_speed_10m_max&timezone=auto&forecast_days=3`);
    if (!r.ok) throw new Error("sin clima");
    d = (await r.json()).daily; await store.set("climaCache", { [k]: d });
  }
  return { ciudad: nom, max: Math.round(d.temperature_2m_max[diaIdx]), min: Math.round(d.temperature_2m_min[diaIdx]), sens: Math.round(d.apparent_temperature_max[diaIdx]), lluvia: d.precipitation_probability_max[diaIdx] || 0, viento: Math.round(d.wind_speed_10m_max[diaIdx]), cielo: CIELO(d.weathercode[diaIdx]) };
}
function reglasClima(c) {
  const t = Math.max(c.max, c.sens), llueve = c.lluvia >= 50;
  const r = { manga: "larga", abrigo: null, capaLiviana: false, accesorios: false, llueve, consejos: [] };
  if (t >= 27) { r.manga = "corta"; r.consejos.push("Manga corta y telas livianas, colores claros abajo."); }
  else if (t >= 21) { r.manga = "cualquiera"; if (c.min < 16) { r.capaLiviana = true; r.consejos.push(`A la mañana y a la noche baja a ${c.min}°: llevá algo encima.`); } }
  else if (t >= 15) { r.capaLiviana = true; r.consejos.push("Una capa liviana encima: blazer, suéter o campera de gamuza."); }
  else if (t >= 8) { r.abrigo = "medio"; r.consejos.push("Suéter y campera o saco."); }
  else { r.abrigo = "fuerte"; r.accesorios = true; r.consejos.push("Suéter, abrigo fuerte, bufanda, gorro y guantes."); }
  if (llueve) r.consejos.push(`Probabilidad de lluvia ${c.lluvia}%: nada de gamuza, mejor parka y botas.`);
  return r;
}
function armarConjuntos(ropa, occ, rc, cant = 3, semilla = 0) {
  const O = OCASIONES[occ];
  const conTipo = ropa.map(r => Object.assign({ tipo: TIPO(r.nombre) }, r)).filter(r => r.color !== "salmon" && !((occ === "clase" || occ === "misa") && /gastad/i.test(r.nombre)));
  const de = (cat, tipos) => conTipo.filter(r => r.categoria === cat && tipos.includes(r.tipo));
  let arriba = de("arriba", O.arriba.filter(t => t !== "sueter" || rc.manga === "larga"));
  if (rc.manga === "corta") arriba = arriba.filter(r => ["remera", "chomba", "camisaCorta"].includes(r.tipo));
  if (rc.manga === "larga" && rc.abrigo) arriba = arriba.filter(r => !["camisaCorta"].includes(r.tipo));
  let abajo = de("abajo", O.abajo); if (rc.manga !== "corta" || occ === "misa") abajo = abajo.filter(r => !["bermuda", "malla"].includes(r.tipo));
  if (occ !== "finde") abajo = abajo.filter(r => r.tipo !== "malla");
  let calzado = de("calzado", O.calzado);
  if (rc.llueve) calzado = calzado.filter(r => !/gamuza/i.test(r.nombre)).sort((a, b) => (b.tipo === "botas") - (a.tipo === "botas"));
  if (rc.manga === "corta") calzado = calzado.filter(r => r.tipo !== "botas");
  if (rc.abrigo === "fuerte") calzado = calzado.filter(r => r.tipo !== "sandalias");
  let capas = [];
  if (rc.abrigo === "fuerte") capas = conTipo.filter(r => ["sobretodo", "parka", "inflable", "campera"].includes(r.tipo) && !/chaleco/i.test(r.nombre) && !(occ === "misa" && r.tipo === "inflable"));
  if (rc.abrigo === "fuerte" && (occ === "misa" || occ === "clase") && !rc.llueve) capas.sort((a, b) => (b.tipo === "sobretodo") - (a.tipo === "sobretodo"));
  else if (rc.abrigo === "medio") capas = conTipo.filter(r => ["campera", "blazer", "sobretodo", "parka", "inflable"].includes(r.tipo) || (r.categoria === "arriba" && ["sueter", "buzo", "chalecoLana"].includes(r.tipo)));
  else if (rc.capaLiviana) capas = conTipo.filter(r => O.capa.includes(r.tipo) && !["inflable", "sobretodo", "parka"].includes(r.tipo));
  if (rc.llueve && capas.length) capas = capas.filter(r => !/gamuza/i.test(r.nombre)).sort((a, b) => (b.tipo === "parka") - (a.tipo === "parka"));
  const abrigoFuerte = rc.abrigo ? conTipo.filter(r => r.categoria === "arriba" && r.tipo === "sueter") : [];
  const acc = rc.accesorios ? conTipo.filter(r => r.categoria === "accesorio" && ["bufanda", "gorro", "guantes", "cuello"].includes(r.tipo)) : [];
  const rnd = (i => () => { i = (i * 9301 + 49297) % 233280; return i / 233280; })(semilla * 7919 + 17);
  const candidatos = [];
  for (let k = 0; k < 400 && arriba.length && abajo.length && calzado.length; k++) {
    const a = arriba[Math.floor(rnd() * arriba.length)], b = abajo[Math.floor(rnd() * abajo.length)], z = calzado[Math.floor(rnd() * calzado.length)];
    const c = capas.length ? capas[Math.floor(rnd() * capas.length)] : null;
    const s = abrigoFuerte.length && rc.abrigo === "fuerte" && a.tipo !== "sueter" ? abrigoFuerte[Math.floor(rnd() * abrigoFuerte.length)] : null;
    if (c && c.id === a.id) continue;
    let p = combina(a.color, b.color) * 2 + combina(z.color, b.color) + (c ? combina(c.color, a.color) + combina(c.color, b.color) * 0.5 : 0) + (s ? combina(s.color, b.color) : 0) + rnd() * 1.2;
    if (a.color === "bordo" && z.color === "bordo") p -= 3;
    if (occ === "misa" && a.tipo === "chomba") p -= 1;
    candidatos.push({ prendas: [a, s, b, z, c].filter(Boolean), p, acc: acc.length ? [acc[Math.floor(rnd() * acc.length)]] : [] });
  }
  candidatos.sort((x, y) => y.p - x.p);
  const out = [], usados = new Set();
  for (const cnd of candidatos) { const k = cnd.prendas[0].id; if (usados.has(k)) continue; usados.add(k); out.push(cnd); if (out.length === cant) break; }
  return out;
}
const NOMCOLOR = { marino: "azul marino", bordo: "bordó", petroleo: "petróleo", carbon: "gris carbón", crudo: "crudo", chocolate: "marrón", salmon: "salmón" };
const nc = c => NOMCOLOR[c] || c;
const PORQUE = (pr) => {
  const a = pr.find(r => r.categoria === "arriba"), b = pr.find(r => r.categoria === "abajo"); const s = [];
  if (a && b && a.color !== b.color && combina(a.color, b.color) >= 2) s.push(`${nc(a.color)} con ${nc(b.color)} es una combinación de tu paleta`);
  if (a && b && a.color === b.color) s.push("mismo tono arriba y abajo, alarga la figura");
  return s.join("; ");
};

// Para una prenda de la lista de compras: con qué ropa tuya combina.
const colorDeTexto = t => {
  t = (t || "").toLowerCase();
  const m = [["marino", /marino/], ["petroleo", /petr[oó]leo/], ["terracota", /terracota/], ["oliva", /oliva|verde/], ["bordo", /bord[oó]/], ["camel", /camel/], ["chocolate", /chocolate|marr[oó]n/], ["carbon", /carb[oó]n|topo/], ["crudo", /crud|crema|blanc/], ["arena", /arena|beige/], ["gris", /gris/], ["azul", /azul|chambray|jean|celeste/], ["negro", /negr/]];
  for (const [k, re] of m) if (re.test(t)) return k; return "";
};
function conQueCombina(item, ropa) {
  const color = item.color || colorDeTexto(item.nombre), tipo = TIPO(item.nombre);
  const cat = item.categoria || (["remera", "chomba", "camisa", "camisaCorta", "sueter", "buzo"].includes(tipo) ? "arriba" : ["jean", "chino", "vestir", "bermuda", "malla"].includes(tipo) ? "abajo" : ["zapatillas", "mocasines", "botas", "sandalias"].includes(tipo) ? "calzado" : "abrigo");
  const quiere = { arriba: ["abajo", "calzado", "abrigo"], abajo: ["arriba", "calzado", "abrigo"], calzado: ["abajo", "arriba"], abrigo: ["arriba", "abajo"], accesorio: ["arriba", "abrigo"] }[cat] || ["arriba", "abajo"];
  const verano = /verano/.test(item.temporada || "") || /lino|bermuda|manga corta|cubano/i.test(item.nombre);
  const res = {};
  for (const q of quiere) {
    let l = ropa.filter(r => r.categoria === q && r.color !== "salmon").map(r => Object.assign({ tipo: TIPO(r.nombre), s: combina(color, r.color) }, r));
    if (verano) l = l.filter(r => !["sueter", "buzo", "chalecoLana", "inflable", "parka", "sobretodo", "botas"].includes(r.tipo));
    if (color === "bordo") l = l.filter(r => r.color !== "bordo");
    const vistos = new Set();
    res[q] = l.filter(r => r.s >= 2).sort((a, b) => b.s - a.s || (fotoDe(b) ? 1 : 0) - (fotoDe(a) ? 1 : 0)).filter(r => { const k = r.nombre; if (vistos.has(k)) return false; vistos.add(k); return true; }).slice(0, 4);
  }
  return { color, res };
}

// ---------- Piezas comunes ----------
const views = {};
const CATN = { arriba: "Arriba", abajo: "Abajo", calzado: "Calzado", abrigo: "Abrigo", accesorio: "Accesorios" };
const SLOTS = ["arriba", "abajo", "calzado", "abrigo"];
const ICON = {
  hoy: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>',
  armar: '<svg viewBox="0 0 24 24"><path d="M12 6a2 2 0 1 1 2-2M12 6v2l9 7.5a1.5 1.5 0 0 1-1 2.5H4a1.5 1.5 0 0 1-1-2.5L12 8"/></svg>',
  ropa: '<svg viewBox="0 0 24 24"><path d="M8 3 3 6l2 5 3-1v11h8V10l3 1 2-5-5-3a4 4 0 0 1-8 0Z"/></svg>',
  comprar: '<svg viewBox="0 0 24 24"><path d="M5 8h14l-1 13H6L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>',
  fotos: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
  ajustes: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
  mas: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  buscar: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>'
};
const foto = (r, cls = "") => fotoDe(r) ? `<img class="${cls}" src="${esc(fotoDe(r))}" alt="" loading="lazy">` : `<span class="nofoto ${cls}" style="background:${esc(colorHex(r.color))}"><span>${esc(r.nombre)}</span></span>`;
const getRopa = async () => (await store.get("ropa")) || [];
const getArmado = async () => (await store.get("armado")) || {};
const setArmado = a => store.set("armado", a);
const go = h => { if (location.hash === "#" + h) render(); else location.hash = h; };

// Hoja que sube desde abajo (en la compu, ventana centrada).
function sheet(html, bind) {
  closeSheet();
  const bg = document.createElement("div"); bg.className = "sheet-bg"; bg.id = "sheet";
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><button class="sheet-x" aria-label="Cerrar">${ICON.x}</button>${html}</div>`;
  document.body.appendChild(bg); document.body.style.overflow = "hidden";
  bg.onclick = e => { if (e.target === bg) closeSheet(); };
  bg.querySelector(".sheet-x").onclick = closeSheet;
  bind && bind(bg);
}
function closeSheet() { const s = $("#sheet"); if (s) { s.remove(); document.body.style.overflow = ""; } }
document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });

// Juicio de un conjunto: si combina y por qué.
function juicio(prendas) {
  const p = prendas.filter(Boolean); if (p.length < 2) return null;
  const a = p.find(r => r.categoria === "arriba"), b = p.find(r => r.categoria === "abajo"), z = p.find(r => r.categoria === "calzado");
  const malos = [], buenos = [];
  if (p.some(r => r.color === "salmon")) malos.push("el salmón no te favorece cerca de la cara");
  if (a && z && a.color === "bordo" && z.color === "bordo") malos.push("bordó arriba y en los zapatos es demasiado");
  if (a && b) { const c = combina(a.color, b.color); if (c >= 2) buenos.push(`${nc(a.color)} con ${nc(b.color)} es de tu paleta`); else if (c === 0) malos.push(`${nc(a.color)} con ${nc(b.color)} no queda bien`); else if (a.color === b.color) buenos.push("mismo tono arriba y abajo, te alarga"); }
  if (b && z && combina(b.color, z.color) < 1 && b.color !== z.color) malos.push(`el calzado ${nc(z.color)} no va con el pantalón ${nc(b.color)}`);
  return malos.length ? { ok: false, txt: "Ojo: " + malos.join("; ") + "." } : { ok: true, txt: "Combina bien" + (buenos.length ? ": " + buenos.join("; ") : "") + "." };
}

// Elige lo que falta para completar un conjunto.
function completar(armado, ropa, occ = "clase") {
  const elegido = SLOTS.map(s => armado[s] && ropa.find(r => r.id === armado[s])).filter(Boolean);
  const nuevo = { ...armado };
  for (const s of ["abajo", "arriba", "calzado"]) {
    if (nuevo[s] || (armado.compra && armado.compra.categoria === s)) continue;
    const base = elegido.concat(armado.compra ? [{ color: armado.compra.color, categoria: armado.compra.categoria }] : []);
    const cand = ropa.filter(r => r.categoria === s && r.color !== "salmon" && !/gastad/i.test(r.nombre) && TIPO(r.nombre) !== "malla");
    cand.forEach(r => r._p = base.reduce((t, x) => t + combina(x.color, r.color), 0) + Math.random() * 0.8 + (fotoDe(r) ? 0.3 : 0));
    cand.sort((x, y) => y._p - x._p);
    if (cand[0]) { nuevo[s] = cand[0].id; elegido.push(cand[0]); }
  }
  return nuevo;
}

// Manda un conjunto armado al probador.
async function verme(armado, nombre) {
  const ropa = await getRopa();
  const ids = SLOTS.map(s => armado[s]).filter(Boolean).slice(0, 4);
  const c = armado.compra;
  if (!ids.length && !c) { toast("Elegí al menos una prenda."); return; }
  if (!(await store.get("miFoto"))) { toast("Primero subí tu foto en Ajustes."); go("ajustes"); return; }
  const nombres = ids.map(i => ropa.find(r => r.id === i)?.nombre).filter(Boolean);
  const job = c ? { nombre: c.nombre, url: c.url, imagenUrl: c.imagenUrl, tienda: c.donde, precio: c.precio, compraId: c.id, ropaIds: ids, combinar: "" }
    : { nombre: nombre || "Conjunto: " + nombres.join(", "), ropaIds: ids };
  const r = await send({ type: "tryon", job });
  if (r.ok && r.manual) return;
  if (r.ok) { toast("Listo, se está generando. Tarda uno o dos minutos."); go("fotos"); } else toast(r.error);
}

async function importar(f) {
  const data = JSON.parse(await f.text());
  for (const [k, v] of Object.entries(data)) await store.set(k, v);
  await cargarPersonal(); toast("Listo, tu guardarropa está cargado."); render();
  guardarFotos();
}
// Baja las fotos de la ropa adentro de la app, para verlas sin conexión.
async function guardarFotos() {
  const ropa = (await store.get("ropa")) || []; let n = 0;
  for (const r of ropa) if (!r.imagen && r.imagenUrl) { try { r.imagen = await aData(r.imagenUrl); n++; } catch (e) {} }
  if (n) await store.set("ropa", ropa);
}

// ---------- Hoy ----------
let sugDia = 0, sugOcc = "clase", sugSemilla = 1;
views.hoy = async () => {
  const ropa = await getRopa();
  const miFoto = await store.get("miFoto");
  const pref = (await store.get("ciudad")) || "auto";
  const dia = new Date(Date.now() + sugDia * 864e5);
  const clave = pref === "auto" ? ciudadDe(dia) : pref;
  let c, err = false;
  try { c = await clima(clave, sugDia); } catch (e) { err = true; c = { ciudad: CIUDADES[clave][0], max: 22, min: 15, sens: 22, lluvia: 0, cielo: "" }; }
  const rc = reglasClima(c);
  const conj = armarConjuntos(ropa, sugOcc, rc, 3, sugSemilla);
  window.__conj = conj;
  const dias = ["Hoy", "Mañana", "Pasado"];
  const principal = conj[0];
  const j = principal && juicio(principal.prendas);
  return `
  ${!hasExt && !ropa.length ? `<div class="hero-onb"><div><b>Cargá tu guardarropa</b><p>Abrí el archivo "Mi Guardarropa para el celular" que te mandaste.</p></div><label class="btn pri">Abrir archivo<input type="file" accept=".json,application/json" id="onbdatos" hidden></label></div>` : ""}
  ${miFoto ? "" : `<div class="hero-onb"><div><b>Primer paso: subí una foto tuya</b><p>De cuerpo entero y de frente. Con ella vas a ver cómo te queda cada prenda.</p></div><label class="btn pri">Subir foto<input type="file" accept="image/*" id="onbfoto" hidden></label></div>`}
  <section class="clima-card">
    <div class="seg">${dias.map((d, i) => `<button data-dia="${i}" class="${sugDia === i ? "on" : ""}">${d}</button>`).join("")}</div>
    <div class="clima-main"><span class="temp">${c.max}°</span><div><b>${esc(c.ciudad)}</b><span>${err ? "Sin conexión al pronóstico" : esc([c.cielo, `mínima ${c.min}°`, c.lluvia >= 20 ? `lluvia ${c.lluvia}%` : ""].filter(Boolean).join(" · "))}</span></div></div>
    <p class="clima-tip">${esc(rc.consejos[0] || "Clima templado: cualquier cosa liviana va bien.")}${rc.consejos[1] ? " " + esc(rc.consejos[1]) : ""}</p>
  </section>
  <h2 class="sec">¿Para qué te vestís?</h2>
  <div class="chips">${Object.entries(OCASIONES).map(([k, o]) => `<button data-occ="${k}" class="${sugOcc === k ? "on" : ""}">${o.nombre}</button>`).join("")}</div>
  ${principal ? `
  <section class="look">
    <div class="look-grid n${Math.min(principal.prendas.length + principal.acc.length, 6)}">${principal.prendas.concat(principal.acc).map(r => `<figure>${foto(r)}<figcaption>${esc(r.nombre)}</figcaption></figure>`).join("")}</div>
    ${j ? `<p class="verdict ${j.ok ? "ok" : "warn"}">${esc(j.txt)}</p>` : ""}
    <div class="actions"><button class="pri big" data-ver="0">Verme así</button><button data-otra>Otra idea</button><button data-editar="0">Cambiar prendas</button></div>
  </section>
  ${conj.length > 1 ? `<h2 class="sec">Otras ideas</h2><div class="ideas">${conj.slice(1).map((cj, i) => `<button class="idea" data-idea="${i + 1}">${cj.prendas.slice(0, 4).map(r => foto(r)).join("")}<span>${esc(cj.prendas.map(r => r.nombre).slice(0, 3).join(", "))}</span></button>`).join("")}</div>` : ""}`
  : `<div class="empty">No encontré con qué armar algo así con este clima. Mirá en <a href="#comprar">Comprar</a> qué te falta.</div>`}
  <div class="row center"><select id="sciu" aria-label="Ciudad">${Object.entries(CIUDADES).map(([k, v]) => `<option value="${k}" ${k === pref ? "selected" : ""}>${Array.isArray(v) ? v[0] : "Ciudad: según el viaje"}</option>`).join("")}</select>
  <a class="btn ghost" href="#estilo">Mis colores y qué me favorece</a></div>`;
};
views.hoy.bind = () => {
  document.querySelectorAll("[data-dia]").forEach(b => b.onclick = () => { sugDia = +b.dataset.dia; render(); });
  document.querySelectorAll("[data-occ]").forEach(b => b.onclick = () => { sugOcc = b.dataset.occ; sugSemilla = 1; render(); });
  $("#sciu").onchange = async e => { await store.set("ciudad", e.target.value); render(); };
  $("[data-otra]")?.addEventListener("click", () => { sugSemilla++; render(); });
  const comoArmado = cj => { const a = {}; cj.prendas.forEach(r => { if (SLOTS.includes(r.categoria) && !a[r.categoria]) a[r.categoria] = r.id; else if (r.categoria === "arriba" && !a.abrigo) a.abrigo = r.id; }); return a; };
  document.querySelectorAll("[data-ver]").forEach(b => b.onclick = () => { const cj = window.__conj[+b.dataset.ver]; verme(comoArmado(cj), OCASIONES[sugOcc].nombre + ": " + cj.prendas.map(r => r.nombre).join(", ")); });
  document.querySelectorAll("[data-editar]").forEach(b => b.onclick = async () => { await setArmado(comoArmado(window.__conj[+b.dataset.editar])); go("armar"); });
  document.querySelectorAll("[data-idea]").forEach(b => b.onclick = () => { const i = +b.dataset.idea; const c = window.__conj; [c[0], c[i]] = [c[i], c[0]]; window.scrollTo({ top: 0, behavior: "smooth" }); renderConj(); });
  $("#onbdatos")?.addEventListener("change", e => e.target.files[0] && importar(e.target.files[0]));
  $("#onbfoto")?.addEventListener("change", async e => { const f = e.target.files[0]; if (!f) return; await store.set("miFoto", await achicar(f, 1400)); toast("Foto guardada."); render(); });
};
// Cambia el conjunto principal sin volver a pedir el clima.
async function renderConj() { const c = window.__conj; const keep = c.slice(); const old = armarConjuntos; armarConjuntos = () => keep; await render(); armarConjuntos = old; }

// ---------- Armar ----------
views.armar = async () => {
  const ropa = await getRopa(); const a = await getArmado();
  const elegidas = SLOTS.map(s => a[s] && ropa.find(r => r.id === a[s]));
  const j = juicio(elegidas.concat(a.compra ? [{ color: a.compra.color, categoria: a.compra.categoria }] : []));
  const slot = (s, i) => {
    const r = elegidas[i]; const c = a.compra && a.compra.categoria === s ? a.compra : null;
    return `<button class="slot ${r || c ? "full" : ""}" data-slot="${s}">
      ${r ? foto(r) : c ? `<span class="nofoto nueva" style="background:${esc(colorHex(c.color))}"><span>Para comprar</span></span>` : `<span class="add">${ICON.mas}</span>`}
      <span class="slot-l"><small>${CATN[s]}</small><b>${esc(r ? r.nombre : c ? c.nombre : "Elegir")}</b></span>
      ${r || c ? `<span class="slot-x" data-quitar="${s}" role="button" aria-label="Quitar">${ICON.x}</span>` : ""}</button>`;
  };
  return `
  <h1 class="title">Armá un conjunto</h1>
  <p class="sub">Tocá cada lugar y elegí de tu ropa o de lo que querés comprar. Te digo si combina.</p>
  ${j ? `<p class="verdict ${j.ok ? "ok" : "warn"}" style="margin:0 0 14px">${esc(j.txt)}</p>` : ""}
  <div class="slots">${SLOTS.map(slot).join("")}</div>
  <div class="actions sticky">
    <button class="pri big" id="verme">Verme con esto</button>
    <button id="completar">Completame lo que falta</button>
    <button class="ghost" id="vaciar">Empezar de nuevo</button>
  </div>`;
};
views.armar.bind = () => {
  document.querySelectorAll("[data-quitar]").forEach(x => x.onclick = async e => {
    e.stopPropagation(); const a = await getArmado(); const s = x.dataset.quitar;
    if (a.compra && a.compra.categoria === s) delete a.compra; delete a[s]; await setArmado(a); render();
  });
  document.querySelectorAll("[data-slot]").forEach(b => b.onclick = () => elegirPrenda(b.dataset.slot));
  $("#verme").onclick = async () => verme(await getArmado());
  $("#completar").onclick = async () => { await setArmado(completar(await getArmado(), await getRopa())); render(); };
  $("#vaciar").onclick = async () => { await setArmado({}); render(); };
};
async function elegirPrenda(s) {
  const ropa = await getRopa(); const a = await getArmado();
  const otras = SLOTS.filter(x => x !== s).map(x => a[x] && ropa.find(r => r.id === a[x])).filter(Boolean);
  if (a.compra && a.compra.categoria !== s) otras.push(a.compra);
  const cats = s === "abrigo" ? ["abrigo", "arriba"] : [s];
  let lista = ropa.filter(r => cats.includes(r.categoria) && (s !== "abrigo" || r.categoria === "abrigo" || ["sueter", "buzo", "chalecoLana"].includes(TIPO(r.nombre))));
  lista.forEach(r => r._p = otras.length ? otras.reduce((t, x) => t + combina(x.color, r.color), 0) / otras.length : 0);
  lista.sort((x, y) => y._p - x._p);
  const compras = ((await store.get("compras")) || []).filter(c => c.estado !== "comprado" && (c.categoria === s || (!c.categoria && s === "arriba")));
  let tab = "mia";
  const body = () => `<h2>${CATN[s]}</h2>
    <div class="seg"><button data-tab="mia" class="${tab === "mia" ? "on" : ""}">Mi ropa</button><button data-tab="nueva" class="${tab === "nueva" ? "on" : ""}">Para comprar</button></div>
    ${tab === "mia" ? `<div class="pick-grid">${lista.map(r => `<button class="pk ${a[s] === r.id ? "on" : ""}" data-pk="${esc(r.id)}">${foto(r)}${otras.length && r._p >= 1.8 ? `<em>Combina</em>` : ""}<span>${esc(r.nombre)}</span></button>`).join("") || `<p class="empty">No tenés prendas acá.</p>`}</div>`
    : `<div class="list">${compras.map(c => `<button class="li" data-cp="${esc(c.id)}"><span class="dot" style="background:${esc(colorHex(c.color || colorDeTexto(c.nombre)))}"></span><span><b>${esc(c.nombre)}</b><small>${esc([c.donde, c.precio && c.precio + " €"].filter(Boolean).join(" · "))}</small></span></button>`).join("") || `<p class="empty">No hay nada de esto en tu lista de compras.</p>`}</div>`}`;
  sheet(`<div id="pkb">${body()}</div>`, bg => {
    const wire = () => {
      bg.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { tab = b.dataset.tab; bg.querySelector("#pkb").innerHTML = body(); wire(); });
      bg.querySelectorAll("[data-pk]").forEach(b => b.onclick = async () => { const a2 = await getArmado(); a2[s] = b.dataset.pk; if (a2.compra && a2.compra.categoria === s) delete a2.compra; await setArmado(a2); closeSheet(); render(); });
      bg.querySelectorAll("[data-cp]").forEach(b => b.onclick = async () => {
        const c = compras.find(x => x.id === b.dataset.cp); const a2 = await getArmado();
        if (a2.compra) delete a2[a2.compra.categoria]; delete a2[s];
        a2.compra = { ...c, categoria: s, color: c.color || colorDeTexto(c.nombre) }; await setArmado(a2); closeSheet(); render();
      });
    };
    wire();
  });
}

// ---------- Mi ropa ----------
let filtroRopa = "todas", busca = "";
views.ropa = async () => {
  const ropa = await getRopa();
  const q = busca.toLowerCase();
  const vis = ropa.filter(r => (filtroRopa === "todas" || r.categoria === filtroRopa) && (!q || (r.nombre + " " + r.marca + " " + nc(r.color)).toLowerCase().includes(q)));
  return `
  <h1 class="title">Mi ropa <span class="count">${ropa.length}</span></h1>
  <div class="search">${ICON.buscar}<input id="busca" type="search" placeholder="Buscar: chino, bordó, Lacoste…" value="${esc(busca)}"></div>
  <div class="chips">${["todas", ...Object.keys(CATN)].map(c => `<button data-rf="${c}" class="${filtroRopa === c ? "on" : ""}">${c === "todas" ? "Todo" : CATN[c]}</button>`).join("")}</div>
  <div class="ropa-grid">${vis.map(r => `<button class="prenda" data-prenda="${esc(r.id)}">${foto(r)}<span>${esc(r.nombre)}</span></button>`).join("") || `<p class="empty">No encontré nada con eso.</p>`}</div>
  <button class="fab" id="sumar">${ICON.mas}<span>Sumar prenda</span></button>`;
};
views.ropa.bind = () => {
  document.querySelectorAll("[data-rf]").forEach(b => b.onclick = () => { filtroRopa = b.dataset.rf; render(); });
  const bi = $("#busca"); bi.oninput = () => { busca = bi.value; clearTimeout(bi._t); bi._t = setTimeout(async () => { const pos = bi.selectionStart; await render(); const n = $("#busca"); n.focus(); n.setSelectionRange(pos, pos); }, 250); };
  document.querySelectorAll("[data-prenda]").forEach(b => b.onclick = () => detallePrenda(b.dataset.prenda));
  $("#sumar").onclick = () => sumarPrenda();
};
async function detallePrenda(id) {
  const ropa = await getRopa(); const r = ropa.find(x => x.id === id); if (!r) return;
  const ideas = ropa.filter(x => x.id !== r.id && x.categoria !== r.categoria && ["arriba", "abajo", "calzado"].includes(x.categoria) && combina(r.color, x.color) >= 2 && x.color !== "salmon").sort(() => Math.random() - 0.5).slice(0, 6);
  sheet(`<div class="det">${foto(r, "det-img")}
    <div class="det-b">
      <label>Nombre<input id="dn" value="${esc(r.nombre)}"></label>
      <div class="two"><label>Color<select id="dc">${COLORES.map(c => `<option value="${c}" ${c === r.color ? "selected" : ""}>${nc(c)}</option>`).join("")}</select></label>
      <label>Tipo<select id="dk">${Object.entries(CATN).map(([k, v]) => `<option value="${k}" ${k === r.categoria ? "selected" : ""}>${v}</option>`).join("")}</select></label></div>
      ${r.color === "salmon" ? `<p class="verdict warn">Este color no te favorece cerca de la cara.</p>` : ""}
      <div class="actions"><button class="pri big" id="darmar">Armar un conjunto con esta</button><button id="dver">Verme con esta</button></div>
      ${ideas.length ? `<h3>Va bien con</h3><div class="mini">${ideas.map(x => `<button data-con="${esc(x.id)}" title="${esc(x.nombre)}">${foto(x)}<span>${esc(x.nombre)}</span></button>`).join("")}</div>` : ""}
      <div class="row"><label class="btn ghost">Cambiar foto<input type="file" accept="image/*" id="dfoto" hidden></label><button class="ghost danger" id="dborrar">Borrar prenda</button></div>
    </div></div>`, bg => {
    const guardar = async () => { const l = await getRopa(); const x = l.find(y => y.id === id); x.nombre = bg.querySelector("#dn").value.trim() || x.nombre; x.color = bg.querySelector("#dc").value; x.categoria = bg.querySelector("#dk").value; await store.set("ropa", l); return x; };
    ["#dn", "#dc", "#dk"].forEach(s => bg.querySelector(s).onchange = async () => { await guardar(); render(); });
    bg.querySelector("#darmar").onclick = async () => { const x = await guardar(); const slot = SLOTS.includes(x.categoria) ? x.categoria : "abrigo"; await setArmado({ [slot]: x.id }); closeSheet(); go("armar"); };
    bg.querySelector("#dver").onclick = async () => { const x = await guardar(); closeSheet(); verme({ [SLOTS.includes(x.categoria) ? x.categoria : "abrigo"]: x.id }, x.nombre); };
    bg.querySelectorAll("[data-con]").forEach(b => b.onclick = async () => { const l = await getRopa(); const o = l.find(y => y.id === b.dataset.con); await setArmado({ [SLOTS.includes(r.categoria) ? r.categoria : "abrigo"]: r.id, [o.categoria]: o.id }); closeSheet(); go("armar"); });
    bg.querySelector("#dfoto").onchange = async e => { const f = e.target.files[0]; if (!f) return; const l = await getRopa(); l.find(y => y.id === id).imagen = await achicar(f); await store.set("ropa", l); toast("Foto cambiada."); closeSheet(); render(); };
    bg.querySelector("#dborrar").onclick = async () => {
      const b = bg.querySelector("#dborrar");
      if (!b.dataset.seguro) { b.dataset.seguro = 1; b.textContent = "Tocá de nuevo para borrarla"; return; }
      await store.set("ropa", (await getRopa()).filter(y => y.id !== id)); closeSheet(); toast("Prenda borrada."); render();
    };
  });
}
function sumarPrenda(pre = {}) {
  sheet(`<h2>Sumar una prenda</h2>
    <label class="drop" id="drop">${pre.imagen ? `<img src="${esc(pre.imagen)}" alt="">` : `<span>${ICON.mas}<b>Sacale una foto o elegila de tu galería</b><small>Colgada o apoyada sobre algo liso, de frente</small></span>`}<input type="file" accept="image/*" id="sf" hidden></label>
    <label>Qué es<input id="sn" placeholder="Camisa de lino arena" value="${esc(pre.nombre || "")}"></label>
    <div class="two"><label>Tipo<select id="sk">${Object.entries(CATN).map(([k, v]) => `<option value="${k}" ${k === pre.categoria ? "selected" : ""}>${v}</option>`).join("")}</select></label>
    <label>Color<select id="sc">${COLORES.map(c => `<option value="${c}" ${c === pre.color ? "selected" : ""}>${nc(c)}</option>`).join("")}</select></label></div>
    <button class="pri big" id="sok">Sumar a mi ropa</button>`, bg => {
    let img = pre.imagen || "";
    bg.querySelector("#sf").onchange = async e => { const f = e.target.files[0]; if (!f) return; img = await achicar(f); bg.querySelector("#drop").innerHTML = `<img src="${img}" alt="">`; };
    bg.querySelector("#sn").oninput = e => { const t = TIPO(e.target.value), col = colorDeTexto(e.target.value);
      const cat = ["remera", "chomba", "camisa", "camisaCorta", "sueter", "buzo", "chalecoLana"].includes(t) ? "arriba" : ["jean", "chino", "vestir", "bermuda", "malla"].includes(t) ? "abajo" : ["zapatillas", "mocasines", "botas", "sandalias"].includes(t) ? "calzado" : ["blazer", "sobretodo", "parka", "inflable", "campera"].includes(t) ? "abrigo" : ["bufanda", "cuello", "gorro", "guantes", "cinturon"].includes(t) ? "accesorio" : "";
      if (cat) bg.querySelector("#sk").value = cat; if (col) bg.querySelector("#sc").value = col; };
    bg.querySelector("#sok").onclick = async () => {
      const n = bg.querySelector("#sn").value.trim(); if (!n && !img) { toast("Poné una foto o escribí qué es."); return; }
      const l = await getRopa(); l.unshift({ id: "y" + Date.now(), categoria: bg.querySelector("#sk").value, nombre: n || "Prenda nueva", marca: "", color: bg.querySelector("#sc").value, imagen: img, origen: "yo" });
      await store.set("ropa", l); if (pre.compraId) { const cs = await store.get("compras"); const c = cs.find(x => x.id === pre.compraId); if (c) { c.enRopa = true; await store.set("compras", cs); } }
      closeSheet(); toast("Sumada a tu ropa."); render();
    };
  });
}

// ---------- Comprar ----------
let filtroCompra = "todas";
views.comprar = async () => {
  const list = (await store.get("compras")) || [];
  const temporadas = ["todas", "verano", "todo el año", "invierno", "entretiempo"];
  const vis = list.filter(c => filtroCompra === "todas" || c.temporada === filtroCompra);
  const pendiente = list.filter(c => c.estado !== "comprado").reduce((s, c) => s + (+c.precio || 0), 0);
  const comprado = list.filter(c => c.estado === "comprado").reduce((s, c) => s + (+c.precio || 0), 0);
  const pres = Math.round(900 / EUR_USD);
  const order = { alta: 0, media: 1, baja: 2 };
  vis.sort((a, b) => (a.estado === "comprado") - (b.estado === "comprado") || (order[a.prioridad] ?? 1) - (order[b.prioridad] ?? 1));
  return `
  <h1 class="title">Para comprar</h1>
  <section class="budget"><div class="bar"><i style="width:${Math.min(100, comprado / pres * 100)}%"></i></div>
    <div class="row between"><span><b>${Math.round(comprado)} €</b> gastado</span><span><b>${Math.round(pendiente)} €</b> falta</span><span>presupuesto <b>${pres} €</b></span></div></section>
  <div class="chips">${temporadas.map(t => `<button data-f="${t}" class="${filtroCompra === t ? "on" : ""}">${t === "todas" ? "Todo" : t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>
  <div class="buy-list">${vis.map(c => `
    <div class="buy ${c.estado === "comprado" ? "done" : ""}">
      <button class="check" data-chk="${esc(c.id)}" aria-pressed="${c.estado === "comprado"}" aria-label="Ya lo compré"></button>
      <div class="buy-b"><b>${esc(c.nombre)}</b>
        <small>${esc([c.donde, c.precio && c.precio + " €"].filter(Boolean).join(" · "))}</small>
        ${c.nota ? `<small class="nota">${esc(c.nota)}</small>` : ""}
        <div class="row">${c.estado === "comprado" ? (c.enRopa ? `<span class="tag">Ya está en tu ropa</span>` : `<button class="sm pri" data-aropa="${esc(c.id)}">Sumarla a mi ropa</button>`)
          : `<button class="sm pri" data-combina="${esc(c.id)}">Con qué lo combino</button>${c.url ? `<a class="btn sm ghost" href="${esc(c.url)}" target="_blank" rel="noopener">Ver en la tienda</a>` : ""}`}
          <button class="sm ghost" data-rm="${esc(c.id)}" aria-label="Quitar de la lista">${ICON.x}</button></div></div>
    </div>`).join("") || `<p class="empty">No hay nada en este filtro.</p>`}</div>
  <button class="fab" id="agregar">${ICON.mas}<span>Agregar a la lista</span></button>`;
};
views.comprar.bind = () => {
  document.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { filtroCompra = b.dataset.f; render(); });
  document.querySelectorAll("[data-chk]").forEach(b => b.onclick = async () => {
    const l = await store.get("compras"); const c = l.find(x => x.id === b.dataset.chk); c.estado = c.estado === "comprado" ? "pendiente" : "comprado"; await store.set("compras", l);
    if (c.estado === "comprado") toast("Bien. Tocá Sumarla a mi ropa para usarla en tus conjuntos."); render();
  });
  document.querySelectorAll("[data-rm]").forEach(b => b.onclick = async () => { await store.set("compras", (await store.get("compras")).filter(x => x.id !== b.dataset.rm)); render(); });
  document.querySelectorAll("[data-combina]").forEach(b => b.onclick = async () => {
    const c = (await store.get("compras")).find(x => x.id === b.dataset.combina);
    const color = c.color || colorDeTexto(c.nombre); const t = TIPO(c.nombre);
    const cat = c.categoria && SLOTS.includes(c.categoria) ? c.categoria : ["jean", "chino", "vestir", "bermuda", "malla"].includes(t) ? "abajo" : ["zapatillas", "mocasines", "botas", "sandalias"].includes(t) ? "calzado" : ["blazer", "sobretodo", "parka", "inflable", "campera"].includes(t) ? "abrigo" : "arriba";
    await setArmado(completar({ compra: { ...c, categoria: cat, color } }, await getRopa()));
    go("armar");
  });
  document.querySelectorAll("[data-aropa]").forEach(b => b.onclick = async () => {
    const c = (await store.get("compras")).find(x => x.id === b.dataset.aropa);
    let img = ""; if (c.imagenUrl) { try { const r = await send({ type: "fetchImage", url: c.imagenUrl }); img = r && r.ok ? r.data : ""; } catch (e) {} }
    sumarPrenda({ nombre: c.nombre, categoria: c.categoria, color: c.color || colorDeTexto(c.nombre), imagen: img, compraId: c.id });
  });
  $("#agregar").onclick = () => sheet(`<h2>Agregar a la lista</h2>
    <label>Qué querés comprar<input id="an" placeholder="Pantalón de lino arena"></label>
    <div class="two"><label>Dónde<input id="ad" placeholder="Zara"></label><label>Precio (€)<input id="ap" type="number" inputmode="decimal"></label></div>
    <label>Temporada<select id="at"><option>verano</option><option>todo el año</option><option>invierno</option><option>entretiempo</option></select></label>
    <p class="muted">Desde la página de Zara, H&M y otras tiendas también podés tocar Probármelo y después A mi lista.</p>
    <button class="pri big" id="aok">Agregar</button>`, bg => {
    bg.querySelector("#aok").onclick = async () => {
      const nombre = bg.querySelector("#an").value.trim(); if (!nombre) return;
      const l = await store.get("compras");
      l.unshift({ id: "c" + Date.now(), nombre, donde: bg.querySelector("#ad").value.trim(), precio: parseFloat(bg.querySelector("#ap").value) || "", temporada: bg.querySelector("#at").value, prioridad: "media", estado: "pendiente", nota: "", color: colorDeTexto(nombre) });
      await store.set("compras", l); closeSheet(); render();
    };
  });
};

// ---------- Mis fotos ----------
views.fotos = async () => {
  const prob = (await store.get("probador")) || [];
  const pend = Object.values((await store.get("pendientes")) || {}).map(p => (p.estado === "generando" && Date.now() - p.inicio > 300000) ? Object.assign(p, { estado: "error", error: "Tardó demasiado." }) : p);
  return `
  <h1 class="title">Mis fotos</h1>
  ${pend.map(p => p.estado === "error"
    ? `<div class="pend err"><div><b>No salió</b><small>${esc(p.nombre)}. ${esc(p.error)}</small></div><button class="sm" data-retry="${esc(p.id)}">Reintentar</button><button class="sm ghost" data-drop="${esc(p.id)}">Quitar</button></div>`
    : `<div class="pend"><div class="spin"></div><div><b>Generando tu foto…</b><small>${esc(p.nombre)}</small></div><button class="sm ghost" data-drop="${esc(p.id)}">Cancelar</button></div>`).join("")}
  ${prob.length ? `<div class="fotos-grid">${prob.map(p => `
    <div class="ph"><button class="ph-img" data-zoom="${esc(p.id)}"><img src="${esc(p.imagen)}" alt="${esc(p.nombre)}"></button>
      <div class="ph-b"><span>${esc(p.nombre)}</span>
        <div class="row"><button class="sm ${p.veredicto === "si" ? "pri" : "ghost"}" data-ver2="${esc(p.id)}" data-v="si">Me gusta</button>
        <button class="sm ${p.veredicto === "no" ? "pri" : "ghost"}" data-ver2="${esc(p.id)}" data-v="no">No me convence</button></div></div></div>`).join("")}</div>
    <div class="row center"><button class="ghost" id="dlall">Bajar todas las fotos</button></div>`
  : `<div class="empty">Todavía no hay fotos. Andá a <a href="#hoy">Hoy</a> y tocá <b>Verme así</b>, o armá algo en <a href="#armar">Armar</a>.</div>`}
  ${hasExt ? "" : `<div class="row center"><label class="btn ghost">Subir una foto que hizo Gemini<input type="file" accept="image/*" id="subirg" hidden></label></div>`}
  <button class="fab" id="describir">${ICON.mas}<span>Probar algo describiéndolo</span></button>`;
};
const fotoFile = async id => {
  const p = (await store.get("probador")).find(x => x.id === id);
  const blob = await (await fetch(p.imagen)).blob();
  const name = (p.nombre || "foto").replace(/[^\w áéíóúñÁÉÍÓÚÑ.-]/g, "").slice(0, 60).trim() + ".jpg";
  return { p, blob, name, file: new File([blob], name, { type: "image/jpeg" }) };
};
const bajar = ({ blob, name }) => { const u = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); };
const mandar = async id => {
  const f = await fotoFile(id);
  if (navigator.canShare && navigator.canShare({ files: [f.file] })) { try { await navigator.share({ files: [f.file], title: f.p.nombre }); return; } catch (e) { if (e.name === "AbortError") return; } }
  bajar(f); toast("La bajé a Descargas. Desde ahí mandala por WhatsApp o AirDrop.");
};
views.fotos.bind = () => {
  document.querySelectorAll("[data-ver2]").forEach(b => b.onclick = async () => { const prob = await store.get("probador"); const p = prob.find(x => x.id === b.dataset.ver2); p.veredicto = p.veredicto === b.dataset.v ? "" : b.dataset.v; await store.set("probador", prob); render(); });
  document.querySelectorAll("[data-drop]").forEach(b => b.onclick = async () => { const pend = (await store.get("pendientes")) || {}; delete pend[b.dataset.drop]; await store.set("pendientes", pend); render(); });
  document.querySelectorAll("[data-retry]").forEach(b => b.onclick = async () => {
    const pend = (await store.get("pendientes")) || {}; const p = pend[b.dataset.retry]; delete pend[b.dataset.retry]; await store.set("pendientes", pend);
    const r = await send({ type: "tryon", job: { nombre: p.nombre, combinar: p.combinar, url: p.url, tienda: p.tienda, precio: p.precio, ropaIds: p.ropaIds || [] } }); toast(r.ok ? "Lo pido de nuevo." : r.error); render();
  });
  $("#dlall")?.addEventListener("click", async () => { const prob = await store.get("probador"); for (const p of prob) { bajar(await fotoFile(p.id)); await new Promise(r => setTimeout(r, 600)); } toast("Listo. Si Chrome pregunta, tocá Permitir."); });
  document.querySelectorAll("[data-zoom]").forEach(b => b.onclick = async () => {
    const p = (await store.get("probador")).find(x => x.id === b.dataset.zoom);
    sheet(`<div class="zoom"><img src="${esc(p.imagen)}" alt=""><p>${esc(p.nombre)}</p>
      <div class="actions"><button class="pri big" id="zs">Mandar al celular</button><button id="zd">Bajar</button>${p.url ? `<a class="btn" href="${esc(p.url)}" target="_blank" rel="noopener">Ver en la tienda</a>` : ""}<button class="ghost danger" id="zb">Borrar</button></div></div>`, bg => {
      bg.querySelector("#zs").onclick = () => mandar(p.id);
      bg.querySelector("#zd").onclick = async () => { bajar(await fotoFile(p.id)); toast("Guardada en Descargas."); };
      bg.querySelector("#zb").onclick = async () => { await store.set("probador", (await store.get("probador")).filter(x => x.id !== p.id)); closeSheet(); render(); };
    });
  });
  $("#subirg")?.addEventListener("change", async e => { const f = e.target.files[0]; if (!f) return; const prob = (await store.get("probador")) || []; prob.unshift({ id: "p" + Date.now(), nombre: "Foto de Gemini", imagen: await achicar(f, 1400), fecha: Date.now(), veredicto: "" }); await store.set("probador", prob); toast("Guardada."); render(); });
  $("#describir").onclick = () => sheet(`<h2>Probar algo describiéndolo</h2>
    <label>Qué prenda o conjunto<textarea id="pn" placeholder="Camisa de lino de cuello abierto terracota, por fuera"></textarea></label>
    <label>Con qué la combino (opcional)<input id="pc" placeholder="Bermuda arena y zapatillas bordó"></label>
    <label class="drop small">${ICON.mas}<span>Foto de la prenda (opcional): una captura de la tienda copia el modelo exacto</span><input id="pf" type="file" accept="image/*" hidden></label>
    <button class="pri big" id="pgo">Generar mi foto</button>`, bg => {
    bg.querySelector("#pgo").onclick = async () => {
      const nombre = bg.querySelector("#pn").value.trim(); if (!nombre) { toast("Escribí qué querés probar."); return; }
      const f = bg.querySelector("#pf").files[0];
      const r = await send({ type: "tryon", job: { nombre, combinar: bg.querySelector("#pc").value.trim(), imagenData: f ? await fileToData(f) : null } });
      if (r.manual) return;
      closeSheet(); toast(r.ok ? "Generando. Tarda uno o dos minutos." : r.error); render();
    };
  });
};

// ---------- Mis colores ----------
views.estilo = async () => {
  const P = SEED.paleta, E = SEED.estilo;
  const sw = a => a.map(([n, c]) => `<span class="sw"><i style="background:${c}"></i>${esc(n)}</span>`).join("");
  return `
  <h1 class="title">Mis colores y qué me favorece</h1>
  <section class="card"><h2>Te quedan bien</h2><div>${sw(P.favorecen)}</div>
    <h3>Con cuidado, mejor lejos de la cara</h3><div>${sw(P.cuidado)}</div>
    <h3>Evitá cerca de la cara</h3><div>${sw(P.evitar)}</div></section>
  <section class="card"><h2>Lo que mejor le sienta a tu cuerpo</h2><ul>${E.cuerpo.map(t => `<li>${esc(t)}</li>`).join("")}</ul></section>
  ${E.ocasiones.map(o => `<section class="card"><h2>${esc(o.nombre)}</h2><ul>${o.arma.map(t => `<li>${esc(t)}</li>`).join("")}</ul><p class="muted">Evitá: ${esc(o.evita.join("; "))}</p></section>`).join("")}`;
};

// ---------- Ajustes ----------
views.ajustes = async () => {
  const miFoto = await store.get("miFoto"); const fondo = (await store.get("fondo")) || "cuarto";
  return `
  <h1 class="title">Ajustes</h1>
  <section class="card"><h2>Mi foto</h2>
    <p class="muted">De cuerpo entero, de frente, con buena luz. Es la que usa Gemini para vestirte.</p>
    ${miFoto ? `<img class="mifoto" src="${esc(miFoto)}" alt="Mi foto">` : ""}
    <label class="btn pri">${miFoto ? "Cambiar foto" : "Subir foto"}<input id="mf" type="file" accept="image/*" hidden></label></section>
  <section class="card"><h2>Fondo de las fotos</h2>
    <p class="muted">Gemini a veces cambia cosas del fondo. El fondo liso sale más parejo y deja comparar mejor la ropa.</p>
    <div class="seg"><button data-fondo="cuarto" class="${fondo !== "liso" ? "on" : ""}">Mi cuarto tal cual</button><button data-fondo="liso" class="${fondo === "liso" ? "on" : ""}">Fondo liso</button></div></section>
  ${hasExt ? "" : `<section class="card"><h2>Cómo se hacen tus fotos</h2>
    <div class="seg"><button data-modo="app" class="${((await store.get("modoFotos")) || "app") === "app" ? "on" : ""}">Con la app Gemini (gratis)</button><button data-modo="api" class="${(await store.get("modoFotos")) === "api" ? "on" : ""}">Automático (se paga)</button></div>
    <p class="muted">El modo automático usa tu clave de Gemini y necesita la facturación activada en Google: unos 4 centavos de dólar por foto. La clave queda guardada solo en este celular.</p>
    <label>Tu clave<input id="gk" type="password" autocomplete="off" placeholder="Pegala acá" value="${esc((await store.get("geminiClave")) || "")}"></label>
    <label>Calidad<select id="gm"><option value="gemini-2.5-flash-image">Normal (rápida y barata)</option><option value="gemini-3-pro-image-preview" ${(await store.get("geminiModelo")) === "gemini-3-pro-image-preview" ? "selected" : ""}>Alta (más lenta, se paga)</option></select></label></section>`}
  <section class="card"><h2>Copia de seguridad</h2>
    <div class="row"><button id="exp">Guardar copia</button><label class="btn">Recuperar copia<input id="imp" type="file" accept=".json" hidden></label></div>
    ${hasExt ? `<p class="muted">Las fotos se generan en tu Gemini, en este mismo Chrome, con tu sesión de Google iniciada.</p><button id="celu">Preparar archivo para el celular</button>` : ""}</section>`;
};
views.ajustes.bind = () => {
  document.querySelectorAll("[data-fondo]").forEach(b => b.onclick = async () => { await store.set("fondo", b.dataset.fondo); render(); });
  document.querySelectorAll("[data-modo]").forEach(b => b.onclick = async () => { await store.set("modoFotos", b.dataset.modo); render(); });
  $("#gk")?.addEventListener("change", async e => { await store.set("geminiClave", e.target.value.trim()); toast("Clave guardada."); });
  $("#gm")?.addEventListener("change", async e => { await store.set("geminiModelo", e.target.value); });
  $("#mf").onchange = async e => { const f = e.target.files[0]; if (!f) return; await store.set("miFoto", await achicar(f, 1400)); toast("Foto guardada."); render(); };
  $("#celu")?.addEventListener("click", () => exportarCelu());
  $("#exp").onclick = async () => { const all = await store.all(); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(all)], { type: "application/json" })); a.download = "Mi Guardarropa copia.json"; a.click(); };
  $("#imp").onchange = e => e.target.files[0] && importar(e.target.files[0]);
};

async function exportarCelu() {
  toast("Preparando el archivo, puede tardar un minuto…");
  const all = await store.all(); const ropa = (all.ropa || []).map(r => ({ ...r }));
  for (const r of ropa) if (!r.imagen && r.imagenUrl) { const x = await send({ type: "fetchImage", url: r.imagenUrl.replace("w%3D600", "w%3D480") }); if (x && x.ok) { r.imagen = x.data; delete r.imagenUrl; } }
  const datos = { ropa, ropaV: 3, seeded: true, compras: all.compras || [], personal: Object.assign({}, all.personal || {}, { paleta: SEED.paleta, estilo: SEED.estilo }), miFoto: all.miFoto || null, fondo: all.fondo || "cuarto", probador: (all.probador || []).slice(0, 12) };
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(datos)], { type: "application/json" })); a.download = "Mi Guardarropa para el celular.json"; a.click();
  toast("Listo. Está en Descargas: mandátelo al celular por AirDrop.");
}

// ---------- Navegación ----------
const NAV = [["hoy", "Hoy"], ["armar", "Armar"], ["ropa", "Mi ropa"], ["comprar", "Comprar"], ["fotos", "Mis fotos"]];
$("#tabs").innerHTML = NAV.map(([k, n]) => `<a href="#${k}" data-nav="${k}">${ICON[k]}<span>${n}</span></a>`).join("");
$("#gear").innerHTML = ICON.ajustes;
async function render() {
  let name = location.hash.slice(1) || "hoy";
  if (!views[name]) name = "hoy";
  document.querySelectorAll("[data-nav]").forEach(a => a.classList.toggle("on", a.dataset.nav === name));
  const pend = Object.keys((await store.get("pendientes")) || {}).length;
  const nf = $('[data-nav="fotos"]'); nf.querySelector("i")?.remove(); if (pend) nf.insertAdjacentHTML("beforeend", `<i class="badge">${pend}</i>`);
  const v = views[name];
  $("#view").innerHTML = await v();
  v.bind && v.bind();
}
window.addEventListener("hashchange", () => { closeSheet(); window.scrollTo(0, 0); render(); });
const typing = () => document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
if (hasExt) chrome.storage.onChanged.addListener(ch => {
  if (!(ch.probador || ch.pendientes)) return;
  const g = () => (typing() || $("#sheet")) ? setTimeout(g, 1500) : render(); g();
});
seed().then(migrar).then(cargarPersonal).then(render).then(() => { if (!hasExt) guardarFotos(); });
}
