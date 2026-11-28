/* VISEGUR S.A. – MONITOREO · Hospital de Niños
   App offline: teléfonos internos, inventario de cámaras, claves de monitores. */
{
'use strict';
const APP_VERSION = '1.3.0';
const APP_NOMBRE = 'VISEGUR MOBILE';
const ZIP_APP = 'VISEGUR-MOBILE';
const DB_NAME = 'visegur-monitoreo';
const DB_VERSION = 1;
const STORES = ['telefonos', 'camaras', 'monitores', 'config', 'papelera', 'log', 'backups'];
const INACTIVIDAD_MS = 2 * 60 * 1000;
const MAX_INTENTOS = 5;
const BLOQUEO_MS = 5 * 60 * 1000;
const PBKDF2_IT = 210000;
const HOSPITALES = ['Pediatría', 'Maternidad', 'Otro'];
const PLANTAS = ['Planta Baja', '1° Piso', '2° Piso', '3° Piso', '4° Piso', 'Consultorios Externos', 'Exterior'];
const ESTADOS = ['Funciona', 'Sin señal', 'Fuera de servicio', 'Sin verificar'];

/* ---------- utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const digits = s => String(s ?? '').replace(/\D/g, '');
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const ahora = () => new Date().toISOString();
const fFecha = iso => { try { return new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }); } catch { return iso; } };
const hoyArchivo = () => { const d = new Date(); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
const b64 = buf => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/* ---------- IndexedDB ---------- */
let idb;
function abrirDB() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open(DB_NAME, DB_VERSION);
    rq.onupgradeneeded = ev => {
      const db = rq.result, tx = rq.transaction;
      const snapshot = {};
      // Copia de seguridad antes de cambiar la estructura (versiones futuras).
      if (ev.oldVersion > 0) {
        for (const s of db.objectStoreNames) if (s !== 'backups') snapshot[s] = tx.objectStore(s).getAll();
      }
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      if (ev.oldVersion > 0) {
        tx.oncomplete = null;
        const datos = {};
        let pend = Object.keys(snapshot).length;
        for (const [k, r] of Object.entries(snapshot)) r.onsuccess = () => {
          datos[k] = r.result;
          if (--pend === 0) tx.objectStore('backups').put({ id: uid('b'), fecha: ahora(), motivo: 'Antes de actualizar la base de datos (v' + ev.oldVersion + ')', datos });
        };
      }
    };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
const tx = (store, mode = 'readonly') => idb.transaction(store, mode).objectStore(store);
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const dbAll = s => req(tx(s).getAll());
const dbGet = (s, id) => req(tx(s).get(id));
const dbPut = (s, v) => req(tx(s, 'readwrite').put(v));
const dbDel = (s, id) => req(tx(s, 'readwrite').delete(id));
function dbPutMany(s, arr) {
  return new Promise((res, rej) => {
    const t = idb.transaction(s, 'readwrite'), st = t.objectStore(s);
    arr.forEach(v => st.put(v));
    t.oncomplete = () => res(); t.onerror = () => rej(t.error);
  });
}
const cfgGet = async (k, def = null) => (await dbGet('config', k))?.valor ?? def;
const cfgSet = (k, valor) => dbPut('config', { id: k, valor });

/* ---------- estado ---------- */
const E = { tel: [], cam: [], mon: [], logo: null, clave: null, claveAdmin: false, timer: null, importacion: null, verClaves: {}, sinDatos: false };

async function cargar() {
  [E.tel, E.cam, E.mon] = await Promise.all([dbAll('telefonos'), dbAll('camaras'), dbAll('monitores')]);
  E.mon.sort((a, b) => (a.orden || 99) - (b.orden || 99));
  E.logo = await cfgGet('logo');
}

async function registrar(accion, detalle = '', tipo = 'cambio') {
  try {
    await dbPut('log', { id: uid('l'), fecha: ahora(), tipo, accion, detalle });
    const todos = await dbAll('log');
    if (todos.length > 600) {
      todos.sort((a, b) => a.fecha.localeCompare(b.fecha));
      const t = idb.transaction('log', 'readwrite');
      todos.slice(0, todos.length - 500).forEach(x => t.objectStore('log').delete(x.id));
    }
  } catch (e) { console.warn(e); }
}

/* ---------- colores de sala (Verde, Amarilla, Naranja…) ---------- */
const COLORES = ['Verde', 'Amarilla', 'Naranja', 'Azul', 'Celeste', 'Roja', 'Rosa', 'Violeta', 'Blanca'];
const colorEn = txt => { const t = norm(txt); return COLORES.find(c => new RegExp('\\b' + norm(c) + '\\b').test(t)) || ''; };
const esGenerico = txt => /^(enfer|sala\b|sala de (paciente|medic|proced|juego))/i.test(norm(txt));
// Asigna el color de sala a cada interno: los que lo nombran y los de enfermería/salas contiguos del mismo bloque.
function inferirColores(lista) {
  const grupos = new Map();
  for (const t of lista) { const k = t.hospital + '|' + t.planta; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(t); }
  for (const g of grupos.values()) {
    g.sort((a, b) => (+digits(a.numero) || 0) - (+digits(b.numero) || 0));
    const col = g.map(t => colorEn(t.sector));
    for (const c of new Set(col.filter(Boolean))) {
      const idx = col.map((x, i) => x === c ? i : -1).filter(i => i >= 0);
      let a = Math.min(...idx), b = Math.max(...idx);
      while (a > 0 && !col[a - 1] && esGenerico(g[a - 1].sector)) a--;
      while (b < g.length - 1 && !col[b + 1] && esGenerico(g[b + 1].sector)) b++;
      for (let i = a; i <= b; i++) if (!col[i]) col[i] = c;
    }
    g.forEach((t, i) => { t.colorInf = col[i]; });
  }
  return lista;
}
async function migrarColores() {
  if (await cfgGet('migColores')) return;
  const tels = await dbAll('telefonos');
  inferirColores(tels.filter(t => t.tipo !== 'externo'));
  const cambiados = tels.filter(t => t.color === undefined).map(t => { const { colorInf, ...r } = t; return { ...r, color: colorInf || '' }; });
  if (cambiados.length) await dbPutMany('telefonos', cambiados);
  await cfgSet('migColores', ahora());
  await registrar('Colores de sala asignados', `${cambiados.filter(t => t.color).length} internos con color de sala`);
}
const chipColor = c => c ? `<span class="chip sala sala-${norm(c)}">Sala ${esc(c)}</span>` : '';

async function primerUso() {
  const iniciado = await cfgGet('iniciado');
  if (iniciado) return;
  const tels = (window.SEED?.telefonos || []).map(t => ({ ...t, id: uid('t'), creado: ahora(), modificado: ahora() }));
  await dbPutMany('telefonos', tels);
  const mons = [
    { marca: 'Noblex', equipo: 'NVR Dahua', identificacion: 'Noblex – monitor de arriba', usuario: 'monitoreo', orden: 1 },
    { marca: 'Philips', equipo: 'DVR clon de Dahua', identificacion: 'Philips – monitor de la izquierda', usuario: 'monitoreo', orden: 2 },
    { marca: 'Samsung', equipo: 'DVR Hikvision', identificacion: 'Samsung – monitor de la derecha', usuario: 'monitoreo', orden: 3 }
  ].map(m => ({ ...m, id: uid('m'), pass: null }));
  await dbPutMany('monitores', mons);
  await cfgSet('notas', window.SEED?.notas || []);
  await cfgSet('iniciado', ahora());
  await registrar('Primer inicio', `Se cargaron ${tels.length} teléfonos del listado del hospital y 3 monitores.`);
}

async function aplicarClavesSeed() {
  const c = window.SEED?.claves;
  if (!c || await cfgGet('seguridad')) return;
  const mons = await dbAll('monitores');
  for (const m of mons) if (!m.pass && c.monitores[m.marca]) m.pass = c.monitores[m.marca];
  await dbPutMany('monitores', mons);
  await cfgSet('seguridad', { salt: c.salt, check: c.check, adminSalt: null, adminHash: null, intentos: 0, bloqueoHasta: 0 });
  await registrar('Claves de monitores precargadas', 'Noblex, Philips y Samsung', 'acceso');
}

async function backupAutomatico(motivo = 'Copia automática diaria') {
  try {
    const ult = await cfgGet('ultimoBackupAuto', '');
    if (motivo === 'Copia automática diaria' && ult && Date.now() - new Date(ult).getTime() < 20 * 3600 * 1000) return;
    const datos = await armarBackup();
    await dbPut('backups', { id: uid('b'), fecha: ahora(), motivo, datos });
    await cfgSet('ultimoBackupAuto', ahora());
    const bs = (await dbAll('backups')).sort((a, b) => b.fecha.localeCompare(a.fecha));
    for (const b of bs.slice(5)) await dbDel('backups', b.id);
  } catch (e) { console.warn('backup', e); }
}

/* ---------- criptografía (claves de monitores) ---------- */
const enc = new TextEncoder(), dec = new TextDecoder();
async function derivar(pass, saltB64) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey', 'deriveBits']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: unb64(saltB64), iterations: PBKDF2_IT, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function hashClave(pass, saltB64) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: unb64(saltB64), iterations: PBKDF2_IT, hash: 'SHA-256' }, base, 256));
}
async function cifrar(key, texto) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(texto));
  return { iv: b64(iv), ct: b64(ct) };
}
async function descifrar(key, o) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) }, key, unb64(o.ct));
  return dec.decode(pt);
}
const sal = () => b64(crypto.getRandomValues(new Uint8Array(16)));

function tocarSesion() {
  if (!E.clave) return;
  clearTimeout(E.timer);
  E.timer = setTimeout(() => cerrarSesion('Sesión de claves cerrada por inactividad.'), INACTIVIDAD_MS);
}
function cerrarSesion(msg) {
  const habia = !!E.clave;
  E.clave = null; E.claveAdmin = false; E.verClaves = {}; clearTimeout(E.timer);
  if (habia && msg) toast(msg);
  if (habia && location.hash.startsWith('#claves')) render();
}
['pointerdown', 'keydown'].forEach(ev => addEventListener(ev, tocarSesion, { passive: true }));

/* ---------- activación por dispositivo ---------- */
const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const toB32 = bytes => [...bytes].map(b => B32[b % 32]).join('');
const normCod = c => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sha256hex = async data => [...new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data))].map(b => b.toString(16).padStart(2, '0')).join('');
async function codigoDispositivo() {
  let c = await cfgGet('dispositivo');
  if (!c) { const r = toB32(crypto.getRandomValues(new Uint8Array(8))); c = r.slice(0, 4) + '-' + r.slice(4); await cfgSet('dispositivo', c); }
  return c;
}
async function verificarActivacion() {
  const a = await cfgGet('activacion'); if (!a) return null;
  return a.codigo === await codigoDispositivo() ? a : null;
}
// La clave de activación es la misma contraseña maestra que abre las claves de los monitores.
async function claveValida(clave) {
  const sg = await cfgGet('seguridad'); if (!sg) return false;
  try { return await descifrar(await derivar(clave, sg.salt), sg.check) === 'VISEGUR-OK'; } catch { return false; }
}
async function vActivacion() {
  let bloq = 0; try { bloq = +localStorage.getItem('actBloqueo') || 0; } catch { }
  return `<header class="top"><span style="flex:1"></span>${botonModo()}</header><main class="wrap" style="max-width:520px">
  <section class="brand"><div class="logo">${logoHTML()}</div><h2 class="marca"><span class="vis">VIS</span><span class="egur">EGUR</span> <span class="sa">MOBILE</span></h2><div class="sub">ACTIVACIÓN DEL DISPOSITIVO</div></section>
  <form id="factivar" class="card">
    ${bloq > Date.now() ? `<div class="aviso">Demasiados intentos incorrectos. Probá de nuevo a las ${esc(new Date(bloq).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }))}.</div>` : ''}
    <label for="actclave">Clave de activación</label><input id="actclave" type="password" inputmode="numeric" autocomplete="off" required>
    <label for="actnombre">Nombre de este dispositivo</label><input id="actnombre" required placeholder="Ej.: Celular de Juan">
    <p class="nota">Es la misma clave que se usa para ver las contraseñas de los monitores.</p>
    <div class="fila" style="margin-top:14px"><button class="btn" ${bloq > Date.now() ? 'disabled' : ''}>Activar</button></div>
    <p class="nota">La activación no borra ni modifica los datos guardados en el dispositivo.</p>
  </form>${pie()}</main>`;
}
function montarActivacion() {
  const f = $('#factivar'); if (!f) return;
  f.onsubmit = async e => {
    e.preventDefault();
    const clave = $('#actclave').value.trim(), nombre = $('#actnombre').value.trim(), cod = await codigoDispositivo();
    const btn = $('button', f); btn.disabled = true; btn.textContent = 'Verificando…';
    const valida = await claveValida(clave);
    btn.disabled = false; btn.textContent = 'Activar';
    if (!valida) {
      let n = 0; try { n = (+localStorage.getItem('actIntentos') || 0) + 1; localStorage.setItem('actIntentos', n); if (n >= MAX_INTENTOS) { localStorage.setItem('actBloqueo', Date.now() + BLOQUEO_MS); localStorage.setItem('actIntentos', 0); } } catch { }
      await registrar('Activación rechazada', 'Clave incorrecta', 'acceso');
      await avisar('Clave incorrecta', 'La clave de activación no es correcta.');
      return render();
    }
    try { localStorage.removeItem('actIntentos'); localStorage.removeItem('actBloqueo'); } catch { }
    const act = { codigo: cod, nombre: nombre || 'Dispositivo', fecha: ahora() };
    await cfgSet('activacion', act);
    await registrar('Dispositivo activado', `${act.nombre} · ${cod}`, 'acceso');
    E.act = act; toast('Aplicación activada'); location.hash = ''; render();
  };
}
async function vDispositivos() {
  const a = E.act;
  return marco('Estado de activación', `
  <section class="card"><ul class="det"><li><b>Estado:</b> <span class="chip ok">Activado</span></li><li><b>Dispositivo:</b> ${esc(a.nombre)}</li><li><b>Código interno:</b> ${esc(a.codigo)}</li><li><b>Activado el:</b> ${esc(fFecha(a.fecha))}</li></ul>
  <p class="nota">La aplicación se activa con la misma clave que se usa para ver las contraseñas de los monitores. Si se cambia esa clave, los equipos ya activados siguen funcionando y los nuevos se activan con la clave nueva.</p></section>`);
}

/* ---------- interfaz: modales y avisos ---------- */
function toast(msg, ms = 2600) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t);
  setTimeout(() => t.remove(), ms);
}
function modal(html, onMount) {
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}</div>`;
    document.body.append(m);
    const cerrar = v => { m.remove(); res(v); };
    m.addEventListener('click', e => { if (e.target === m) cerrar(null); });
    onMount?.(m, cerrar);
  });
}
function confirmar(titulo, texto, ok = 'Aceptar', peligro = false) {
  return modal(`<h3>${esc(titulo)}</h3><p>${esc(texto)}</p><div class="fila" style="justify-content:flex-end"><button class="btn sec" data-r="0">Cancelar</button><button class="btn ${peligro ? 'peligro' : ''}" data-r="1">${esc(ok)}</button></div>`,
    (m, c) => $$('[data-r]', m).forEach(b => b.onclick = () => c(b.dataset.r === '1'))).then(v => !!v);
}
function avisar(titulo, texto) {
  return modal(`<h3>${esc(titulo)}</h3><p style="white-space:pre-wrap">${esc(texto)}</p><div class="fila" style="justify-content:flex-end"><button class="btn" data-r>Entendido</button></div>`, (m, c) => $('[data-r]', m).onclick = () => c(true));
}
function pedirClave(titulo, texto) {
  return modal(`<h3>${esc(titulo)}</h3><p class="nota">${esc(texto)}</p><form><input type="password" inputmode="numeric" autocomplete="off" id="mclave" aria-label="Clave"><div class="fila" style="justify-content:flex-end;margin-top:12px"><button type="button" class="btn sec" data-c>Cancelar</button><button class="btn">Ingresar</button></div></form>`,
    (m, c) => { $('#mclave', m).focus(); $('[data-c]', m).onclick = () => c(null); $('form', m).onsubmit = e => { e.preventDefault(); c($('#mclave', m).value); }; });
}
/* fotos de cámaras: `fotos` guarda todas; `foto` es siempre la portada (compatible con versiones anteriores) */
const MAX_FOTOS = 12;
const esFoto = f => typeof f === 'string' && f.startsWith('data:image');
const fotosDe = c => { const l = Array.isArray(c?.fotos) ? c.fotos.filter(esFoto) : []; return l.length ? l : esFoto(c?.foto) ? [c.foto] : []; };
function verFotos(lista, i = 0) {
  if (!lista.length) return;
  const varias = lista.length > 1;
  const z = document.createElement('div'); z.className = 'zoom';
  z.innerHTML = `<img alt="Foto ampliada"><button type="button" class="z-b z-x" aria-label="Cerrar">✕</button>${varias ? '<button type="button" class="z-b z-nav z-prev" aria-label="Foto anterior">‹</button><button type="button" class="z-b z-nav z-next" aria-label="Foto siguiente">›</button><div class="z-cont"></div>' : ''}`;
  const img = $('img', z), ct = $('.z-cont', z);
  const ver = k => { i = (k + lista.length) % lista.length; img.src = lista[i]; if (ct) ct.textContent = `${i + 1} / ${lista.length}`; };
  let x0 = null, deslizo = false;
  z.onclick = e => {
    if (deslizo) { deslizo = false; return; }
    if (e.target.closest('.z-prev')) ver(i - 1); else if (e.target.closest('.z-next')) ver(i + 1); else z.remove();
  };
  z.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  z.addEventListener('touchend', e => {
    if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (varias && Math.abs(dx) > 50) { deslizo = true; ver(i + (dx < 0 ? 1 : -1)); setTimeout(() => deslizo = false, 400); }
  });
  ver(i); document.body.append(z);
}
const zoomFoto = src => verFotos([src]);
async function copiar(texto) {
  try { await navigator.clipboard.writeText(texto); toast('Copiado'); }
  catch {
    const t = document.createElement('textarea'); t.value = texto; document.body.append(t); t.select();
    try { document.execCommand('copy'); toast('Copiado'); } catch { toast('No se pudo copiar'); }
    t.remove();
  }
}

/* ---------- íconos ---------- */
const I = {
  tel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7h12l3-3v12l-3-3H3z"/><path d="M7 13v6M4 19h6"/></svg>',
  llave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3M14 9l2 2"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  casa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>',
  inicio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11 12 4l9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/></svg>',
  mas: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  modo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  sol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
};
const logoHTML = () => `<img src="${esc(E.logo || 'logo.png')}" alt="Logo VISEGUR">`;

/* ---------- tema ---------- */
function aplicarModo() {
  let m = 'oscuro'; try { m = localStorage.getItem('modo') || 'oscuro'; } catch { }
  document.documentElement.dataset.modo = m;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', m === 'claro' ? '#f2f4f7' : '#05070a');
  try { const sb = window.Capacitor?.Plugins?.StatusBar; if (sb && window.Capacitor.isNativePlatform()) { sb.setBackgroundColor({ color: m === 'claro' ? '#f2f4f7' : '#05070a' }); sb.setStyle({ style: m === 'claro' ? 'LIGHT' : 'DARK' }); } } catch { }
}
function cambiarModo() {
  const m = document.documentElement.dataset.modo === 'claro' ? 'oscuro' : 'claro';
  try { localStorage.setItem('modo', m); } catch { }
  cfgSet('modo', m).catch(() => { });
  aplicarModo(); render();
}
const botonModo = () => `<button class="ib" data-accion="modo" aria-label="Cambiar modo claro/oscuro">${document.documentElement.dataset.modo === 'claro' ? I.modo : I.sol}</button>`;

/* ---------- barra de estado (botón atrás debajo de la hora) ---------- */
function ajustarBarraEstado() {
  const cap = window.Capacitor;
  if (!cap?.isNativePlatform?.()) return;
  try { cap.Plugins.StatusBar?.setOverlaysWebView({ overlay: false }); } catch { }
  const medir = () => {
    const probe = document.createElement('div'); probe.style.cssText = 'position:fixed;top:0;height:env(safe-area-inset-top);visibility:hidden';
    document.body.append(probe); const env = probe.getBoundingClientRect().height; probe.remove();
    const cubre = Math.abs(window.innerHeight - screen.height) < 8 || window.innerHeight > screen.height - 8;
    document.documentElement.style.setProperty('--sat', env > 0 ? env + 'px' : cubre ? '30px' : '0px');
  };
  medir(); addEventListener('resize', medir);
}

/* ---------- navegación ---------- */
const ir = h => { if (location.hash === '#' + h) render(); else location.hash = h; };
const pie = () => `<footer class="pie">VISEGUR S.A.<br>Supervisor: Flores Saúl</footer>`;
function barra() {
  const h = location.hash.slice(1);
  const act = !h ? 'inicio' : /^(telefonos|tel-)/.test(h) ? 'telefonos' : /^(camaras|camara-|cam-)/.test(h) ? 'camaras' : h.startsWith('claves') ? 'claves' : 'admin';
  const it = [['inicio', '', I.inicio, 'Inicio'], ['telefonos', 'telefonos', I.tel, 'Teléfonos'], ['camaras', 'camaras', I.cam, 'Cámaras'], ['claves', 'claves', I.llave, 'Claves'], ['admin', 'admin', I.mas, 'Más']];
  return `<nav class="barra" aria-label="Navegación principal">${it.map(([k, r, ic, t]) => `<button data-ir="${r}" class="${k === act ? 'on' : ''}" ${k === act ? 'aria-current="page"' : ''}>${ic}<span>${t}</span></button>`).join('')}</nav>`;
}
function marco(titulo, cuerpo) {
  return `<header class="top"><button class="ib" data-ir="" aria-label="Volver al menú principal">${I.casa}</button><h1>${esc(titulo)}</h1>${botonModo()}</header><main class="wrap">${cuerpo}${pie()}</main>${barra()}`;
}

async function render() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (!h.startsWith('claves') && E.clave) cerrarSesion();
  const app = $('#app');
  if (!E.act) { app.innerHTML = await vActivacion(); montarActivacion(); return; }
  let html = '';
  try {
    if (!h) html = vInicio();
    else if (h === 'dispositivos') html = await vDispositivos();
    else if (h === 'actualizacion') html = vActualizacion();
    else if (h === 'telefonos' || h === 'telefonos-pendientes') html = vTelefonos(h.endsWith('pendientes'));
    else if (h === 'camaras') html = vCamaras();
    else if (h.startsWith('camara-')) html = vFicha(h.slice(7));
    else if (h.startsWith('tel-editar-')) html = vTelEditar(h.slice(11));
    else if (h.startsWith('cam-editar-')) html = vCamEditar(h.slice(11));
    else if (h === 'claves') html = await vClaves();
    else if (h === 'claves-admin') html = await vClavesAdmin();
    else if (h === 'admin') html = vAdmin();
    else if (h === 'importar') html = vImportar();
    else if (h === 'descargas') html = vDescargas();
    else if (h === 'backup') html = await vBackup();
    else if (h === 'papelera') html = await vPapelera();
    else if (h === 'historial') html = await vHistorial();
    else html = vInicio();
  } catch (e) { console.error(e); html = marco('Error', `<div class="aviso">Ocurrió un error: ${esc(e.message)}</div>`); }
  app.innerHTML = html;
  montar(h);
}
addEventListener('hashchange', () => { render(); scrollTo(0, 0); });

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-ir],[data-accion]');
  if (!b) return;
  if (b.dataset.ir !== undefined) { ir(b.dataset.ir); return; }
  const a = b.dataset.accion, id = b.dataset.id;
  if (a === 'modo') cambiarModo();
  else if (a === 'copiar') copiar(b.dataset.valor);
  else if (a === 'zoom') { const cam = b.dataset.cam && E.cam.find(x => x.id === b.dataset.cam); cam ? verFotos(fotosDe(cam), +b.dataset.i || 0) : zoomFoto(b.dataset.src || $('img', b)?.src || ''); }
  else if (a === 'irFoto') { const car = $('.carrusel'); if (car) car.scrollTo({ left: car.clientWidth * (+b.dataset.i || 0), behavior: 'smooth' }); }
  else if (ACC[a]) ACC[a](id, b);
});

/* ---------- pantalla principal ---------- */
function vInicio() {
  return `<section class="hero" style="position:relative">
      <div><div class="fila" style="justify-content:space-between;flex-wrap:nowrap"><h1>Monitoreo</h1></div>
      <h2 class="marca"><span class="vis">VIS</span><span class="egur">EGUR</span> <span class="sa">MOBILE</span></h2>
      <div class="lema">Nuestra prevención anticipa el riesgo</div></div>
      <div style="display:grid;gap:12px;justify-items:end">${botonModo()}<div class="escudo">${logoHTML()}</div></div>
    </section>
  <main class="wrap">
    <p class="meta" style="margin:4px 0 0">Hospital de Niños · ${esc(E.act?.nombre || '')}</p>
    <nav class="menu">
      <button class="big" data-ir="telefonos"><i>${I.tel}</i><span>BUSCAR TELÉFONO<small>${E.tel.length} números cargados</small></span></button>
      <button class="big" data-ir="camaras"><i>${I.cam}</i><span>BUSCAR CÁMARA<small>${E.cam.length} cámaras registradas</small></span></button>
      <button class="big" data-ir="claves"><i>${I.llave}</i><span>CLAVES DE MONITORES<small>Protegido con contraseña maestra</small></span></button>
      <button class="big gris" data-ir="admin"><i>${I.admin}</i><span>ADMINISTRACIÓN<small>Cargar, importar, descargar, copias</small></span></button>
    </nav>
    ${pie()}<p class="meta" style="text-align:center">${APP_NOMBRE} v${APP_VERSION} · Funciona sin internet</p>
  </main>${barra()}`;
}

/* ---------- teléfonos ---------- */
const telHay = t => norm([t.sector, t.hospital, t.planta, t.numero, t.descripcion, t.observaciones, t.tipo, t.color ? 'sala ' + t.color + ' color ' + t.color : ''].join(' '));
function buscarTel(q, soloPend) {
  const toks = norm(q).split(' ').filter(Boolean);
  return E.tel.filter(t => {
    if (soloPend && !t.pendiente) return false;
    const hay = telHay(t), d = digits(t.numero);
    return toks.every(k => /^\d+$/.test(k) ? d.includes(k) || hay.includes(k) : hay.includes(k));
  });
}
function filaTel(t) {
  const det = [['Sector', t.sector], ['Sala', t.color ? chipColor(t.color) : ''], ['Hospital', t.hospital], ['Planta', t.planta], ['Descripción', t.descripcion], ['Observaciones', t.observaciones]].filter(([, v]) => v);
  return `<article class="res">
    <div class="cap">${t.tipo === 'externo' ? 'NÚMERO EXTERNO' : 'INTERNO'}</div>
    <div class="n${t.tipo === 'externo' ? ' ext' : ''}">${esc(t.numero)}</div>
    <ul class="det">${det.map(([k, v]) => `<li><b>${k}:</b> ${k === 'Sala' ? v : esc(v)}</li>`).join('')}
    ${t.pendiente ? `<li><span class="chip warn">Pendiente de revisión</span> ${esc(t.motivo || '')}</li>` : ''}</ul>
    <div class="acc">${t.tipo === 'externo' ? `<a class="btn chico" href="tel:+${esc(digits(t.numero))}">Llamar</a>` : ''}<button class="btn sec chico" data-accion="copiar" data-valor="${esc(t.numero)}">Copiar</button><button class="btn sec chico" data-ir="tel-editar-${esc(t.id)}">Editar</button></div>
  </article>`;
}
function listaTel(q, soloPend) {
  const res = buscarTel(q, soloPend);
  if (!res.length) return `<div class="vacio">No se encontraron teléfonos para “${esc(q)}”.<br>Revisá la escritura o cargalo desde Administración.</div>`;
  const orden = (a, b) => (a.tipo === 'externo' ? -1 : 0) - (b.tipo === 'externo' ? -1 : 0) || a.hospital.localeCompare(b.hospital) || PLANTAS.indexOf(a.planta) - PLANTAS.indexOf(b.planta) || (+digits(a.numero) - +digits(b.numero));
  let html = `<p class="nota" style="text-align:center">${res.length} resultado${res.length === 1 ? '' : 's'}</p>`, grupo = '';
  for (const t of [...res].sort(orden)) {
    const g = t.hospital + ' · ' + (t.planta || 'Sin planta');
    if (!q && g !== grupo) { html += `<h3 class="grupo-t">${esc(g)}</h3>`; grupo = g; }
    html += filaTel(t);
  }
  return `<div class="lista">${html}</div>`;
}
function vTelefonos(soloPend) {
  const pend = E.tel.filter(t => t.pendiente).length;
  return marco(soloPend ? 'Teléfonos pendientes de revisión' : 'Buscar teléfono', `
  <div class="search"><input id="qtel" type="search" placeholder="Sector o número (ej.: farmacia, 42)" autocomplete="off" value="${esc(E.qtel || '')}"></div>
  <div class="fila">${soloPend ? '<button class="btn sec chico" data-ir="telefonos">Ver todos</button>' : pend ? `<button class="btn sec chico" data-ir="telefonos-pendientes">Pendientes de revisión (${pend})</button>` : ''}<button class="btn chico" data-ir="tel-editar-nuevo">+ Agregar teléfono</button></div>
  <div id="restel">${listaTel(E.qtel || '', soloPend)}</div>
  ${!soloPend ? `<div id="notas"></div>` : ''}`);
}

function vTelEditar(id) {
  const t = id === 'nuevo' ? { tipo: 'interno', hospital: 'Pediatría', planta: 'Planta Baja', numero: '', sector: '', descripcion: '', observaciones: '', pendiente: false, motivo: '' } : E.tel.find(x => x.id === id);
  if (!t) return marco('Teléfono', '<div class="vacio">El registro no existe.</div>');
  const opt = (arr, v) => arr.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('');
  return marco(id === 'nuevo' ? 'Agregar teléfono' : 'Editar teléfono', `
  <form id="ftel" class="card" data-id="${esc(id)}">
    <label for="f-tipo">Tipo</label><select id="f-tipo" name="tipo"><option value="interno" ${t.tipo === 'interno' ? 'selected' : ''}>Interno del hospital</option><option value="externo" ${t.tipo === 'externo' ? 'selected' : ''}>Número externo (con característica)</option></select>
    <label for="f-numero">Número</label><input id="f-numero" name="numero" required value="${esc(t.numero)}" inputmode="tel">
    <label for="f-sector">Nombre del sector</label><input id="f-sector" name="sector" required value="${esc(t.sector)}">
    <label for="f-hospital">Hospital</label><select id="f-hospital" name="hospital">${opt(HOSPITALES, t.hospital)}</select>
    <label for="f-planta">Planta</label><input id="f-planta" name="planta" list="plantas" value="${esc(t.planta)}"><datalist id="plantas">${PLANTAS.map(p => `<option value="${esc(p)}">`).join('')}</datalist>
    <label for="f-desc">Descripción</label><input id="f-desc" name="descripcion" value="${esc(t.descripcion)}">
    <label for="f-color">Color de sala</label><select id="f-color" name="color"><option value="">Sin color</option>${COLORES.map(c => `<option ${c === t.color ? 'selected' : ''}>${c}</option>`).join('')}</select>
    <label for="f-obs">Observaciones</label><textarea id="f-obs" name="observaciones">${esc(t.observaciones)}</textarea>
    <label style="display:flex;gap:8px;align-items:center;color:var(--ink)"><input type="checkbox" name="pendiente" style="width:auto" ${t.pendiente ? 'checked' : ''}> Pendiente de revisión</label>
    ${t.motivo ? `<p class="nota">Motivo: ${esc(t.motivo)}</p>` : ''}
    <div class="fila" style="margin-top:16px"><button class="btn">Guardar</button><button type="button" class="btn sec" data-accion="atras">Cancelar</button>${id !== 'nuevo' ? `<span style="flex:1"></span><button type="button" class="btn peligro" data-accion="borrarTel" data-id="${esc(id)}">Eliminar</button>` : ''}</div>
  </form>`);
}

/* ---------- cámaras ---------- */
const monDe = c => E.mon.find(m => m.id === c.monitorId);
const idCam = n => String(n ?? '').toUpperCase().replace(/\s+/g, '');
const ordenId = (a, b) => String(a.numero).localeCompare(String(b.numero), 'es', { numeric: true, sensitivity: 'base' });
const nomCam = c => `${monDe(c)?.marca || 'Sin monitor'} – Cámara ${c.numero}`;
const camHay = c => { const m = monDe(c) || {}; return norm([m.marca, m.identificacion, m.equipo, c.modelo, c.sector, c.ubicacion, c.conecta, c.referencias, c.descripcion, c.observaciones].join(' ')); };
function buscarCam(q) {
  const toks = norm(q).split(' ').filter(k => k && !/^(camara|cam|cam\.|nro|n°|no|numero)$/.test(k));
  return E.cam.filter(c => toks.every(k => /^[a-z]{0,3}-?\d+[a-z]?$/i.test(k) ? idCam(c.numero) === idCam(k).replace('-', '') || idCam(c.numero).replace('-', '') === idCam(k).replace('-', '') || camHay(c).split(/[^a-z0-9]+/).includes(k) : camHay(c).includes(k) || norm(c.numero).includes(k)))
    .sort((a, b) => (monDe(a)?.orden || 9) - (monDe(b)?.orden || 9) || ordenId(a, b));
}
const chipEstado = e => e ? `<span class="chip ${e === 'Funciona' ? 'ok' : e === 'Sin verificar' ? '' : 'err'}">${esc(e)}</span>` : '';
function tarjetaCam(c) {
  const m = monDe(c) || {};
  const corto = t => t && t.length > 180 ? t.slice(0, 177) + '…' : t, fs = fotosDe(c);
  const det = [['Monitor', m.identificacion ? `${m.identificacion} (${m.equipo || ''})` : ''], ['Dirección / ubicación', c.ubicacion], ['Sector', c.sector], ['Descripción', corto(c.descripcion)], ['Conecta con', c.conecta], ['Observaciones', corto(c.observaciones)]].filter(([, v]) => v);
  return `<article class="res">
    <div class="cap">CÁMARA · ${esc(m.marca || 'Sin monitor')}</div>
    <div class="n">N.º ${esc(c.numero)}</div>
    <ul class="det">${det.map(([k, v]) => `<li><b>${k}:</b> ${esc(v)}</li>`).join('')}<li><b>Estado:</b> ${chipEstado(c.estado) || '—'}</li></ul>
    ${fs.length ? `<div class="mini" data-ir="camara-${esc(c.id)}" role="button" aria-label="Ver todas las fotos"><img src="${esc(fs[0])}" alt="Foto del lugar de la cámara" loading="lazy">${fs.length > 1 ? `<span class="cuenta">📷 ${fs.length} fotos</span>` : ''}</div>` : '<p class="meta">Sin foto cargada</p>'}
    <div class="acc"><button class="btn chico" data-ir="camara-${esc(c.id)}">Ver todos los detalles</button><button class="btn sec chico" data-ir="cam-editar-${esc(c.id)}">Editar</button></div>
  </article>`;
}
function listaCam(q) {
  const res = buscarCam(q);
  if (!E.cam.length) return `<div class="vacio">Todavía no hay cámaras registradas.<br><button class="btn" data-ir="cam-editar-nuevo" style="margin-top:12px">+ Registrar la primera cámara</button></div>`;
  if (!res.length) return `<div class="vacio">No se encontraron cámaras para “${esc(q)}”.</div>`;
  return `<p class="nota" style="text-align:center">${res.length} cámara${res.length === 1 ? '' : 's'}</p><div class="lista">${res.map(tarjetaCam).join('')}</div>`;
}
function vCamaras() {
  return marco('Buscar cámara', `
  <div class="search"><input id="qcam" type="search" placeholder="N.º (8, D7), dirección, sector…" autocomplete="off" value="${esc(E.qcam || '')}"></div>
  <div class="fila" style="margin-bottom:8px">${E.mon.map(m => `<button class="btn sec chico" data-accion="filtroMon" data-id="${esc(m.marca)}">${esc(m.marca)}</button>`).join('')}<button class="btn chico" data-ir="cam-editar-nuevo">+ Agregar cámara</button></div>
  <div id="rescam">${listaCam(E.qcam || '')}</div>
  <p class="nota">Inventario de referencia: las fotos muestran el lugar físico. No hay conexión con las cámaras ni transmisión de video.</p>`);
}
function vFicha(id) {
  const c = E.cam.find(x => x.id === id);
  if (!c) return marco('Cámara', '<div class="vacio">La cámara no existe.</div>');
  const m = monDe(c) || {};
  const filas = [['Número de cámara', c.numero], ['Monitor', m.identificacion || '—'], ['Marca del monitor', m.marca ? `${m.marca} (${m.equipo || ''})` : '—'], ['Sector', c.sector], ['Ubicación exacta', c.ubicacion], ['Descripción detallada', c.descripcion], ['Sectores que conecta', c.conecta], ['Referencias de ubicación', c.referencias], ['Observaciones', c.observaciones], ['Modelo de cámara', c.modelo], ['Estado', c.estado]];
  const fs = fotosDe(c), cid = esc(c.id);
  const galeria = !fs.length ? '<div class="foto">Todavía no se cargó ninguna imagen para esta cámara.</div>' : `
    <div class="galeria">
      <div class="carrusel">${fs.map((f, i) => `<div data-accion="zoom" data-cam="${cid}" data-i="${i}"><img src="${esc(f)}" alt="Foto ${i + 1} del sector de la cámara" ${i ? 'loading="lazy"' : ''}></div>`).join('')}</div>
      ${fs.length > 1 ? `<span class="cuenta" id="carcont">1 / ${fs.length}</span>` : ''}
    </div>
    ${fs.length > 1 ? `<div class="tiras">${fs.map((f, i) => `<button type="button" class="tira ${i ? '' : 'act'}" data-accion="irFoto" data-i="${i}" aria-label="Foto ${i + 1}"><img src="${esc(f)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}`;
  return marco(nomCam(c), `<article class="ficha card">
    <h3 class="tit-fotos">Fotos del sector <span class="meta">${fs.length ? `(${fs.length})` : ''}</span></h3>
    ${galeria}
    ${fs.length ? `<p class="nota">${fs.length > 1 ? 'Deslizá para ver todas las fotos. ' : ''}Tocá una foto para verla en pantalla completa. Es una referencia del lugar, no una imagen en vivo.</p>` : ''}
    <dl>${filas.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v ? esc(v) : '<span class="meta">—</span>'}</dd>`).join('')}</dl>
    <p class="meta">Última modificación: ${esc(fFecha(c.modificado))}</p>
    <div class="fila"><button class="btn" data-ir="cam-editar-${esc(c.id)}">Editar</button><button class="btn sec" data-accion="pdfCam" data-id="${esc(c.id)}">Descargar ficha PDF</button><button class="btn sec" data-ir="camaras">Volver a cámaras</button></div>
  </article>`);
}
function vCamEditar(id) {
  const c = id === 'nuevo' ? { monitorId: E.mon[0]?.id, numero: '', sector: '', ubicacion: '', modelo: '', descripcion: '', conecta: '', referencias: '', observaciones: '', estado: 'Funciona', foto: null, fotos: [] } : E.cam.find(x => x.id === id);
  if (!c) return marco('Cámara', '<div class="vacio">La cámara no existe.</div>');
  E.fotosTemp = [...fotosDe(c)];
  const campo = (n, l, v, ta) => `<label for="c-${n}">${l}</label>${ta ? `<textarea id="c-${n}" name="${n}">${esc(v)}</textarea>` : `<input id="c-${n}" name="${n}" value="${esc(v)}">`}`;
  return marco(id === 'nuevo' ? 'Registrar cámara' : 'Editar ' + nomCam(c), `
  <form id="fcam" class="card" data-id="${esc(id)}">
    <h3 class="tit-fotos">Fotos de la cámara <span class="meta" id="cantfotos"></span></h3>
    <div class="gridfotos" id="prevfotos"></div>
    <div class="fila" style="margin-top:10px">
      <label class="btn sec chico" style="margin:0;color:var(--ink)">📷 Tomar foto<input type="file" accept="image/*" capture="environment" hidden data-foto></label>
      <label class="btn sec chico" style="margin:0;color:var(--ink)">🖼️ Agregar de la galería<input type="file" accept="image/*" multiple hidden data-foto></label>
    </div>
    <p class="nota">Podés cargar hasta ${MAX_FOTOS} fotos. La marcada como <b>★ Portada</b> es la única que se ve en la lista de cámaras; al entrar a la cámara se ven todas. Tocá ☆ en otra foto para hacerla portada.</p>
    <label for="c-monitor">Monitor</label><select id="c-monitor" name="monitorId">${E.mon.map(m => `<option value="${esc(m.id)}" ${m.id === c.monitorId ? 'selected' : ''}>${esc(m.identificacion)} (${esc(m.equipo)})</option>`).join('')}</select>
    <label for="c-numero">Número o identificación de la cámara</label><input id="c-numero" name="numero" required maxlength="12" autocapitalize="characters" placeholder="Ej.: 8 o D7" value="${esc(c.numero)}">
    ${campo('sector', 'Sector donde está ubicada', c.sector)}
    ${campo('ubicacion', 'Ubicación física exacta', c.ubicacion)}
    ${campo('modelo', 'Modelo de cámara (si se conoce)', c.modelo)}
    <label for="c-estado">Estado</label><select id="c-estado" name="estado">${ESTADOS.map(s => `<option ${s === c.estado ? 'selected' : ''}>${s}</option>`).join('')}</select>
    ${campo('descripcion', 'Descripción detallada', c.descripcion, true)}
    ${campo('conecta', 'Sectores o cámaras con los que se conecta (separados por coma)', c.conecta)}
    ${campo('referencias', 'Referencias de ubicación', c.referencias)}
    ${campo('observaciones', 'Observaciones adicionales', c.observaciones, true)}
    <div class="fila" style="margin-top:16px"><button class="btn">Guardar</button><button type="button" class="btn sec" data-accion="atras">Cancelar</button>${id !== 'nuevo' ? `<span style="flex:1"></span><button type="button" class="btn peligro" data-accion="borrarCam" data-id="${esc(id)}">Eliminar cámara</button>` : ''}</div>
  </form>`);
}
function pintarFotos() {
  const p = $('#prevfotos'); if (!p) return;
  const fs = E.fotosTemp;
  $('#cantfotos').textContent = `(${fs.length} de ${MAX_FOTOS})`;
  p.innerHTML = fs.length ? fs.map((f, i) => `<div class="pf ${i ? '' : 'portada'}"><img alt="Foto ${i + 1}" data-i="${i}">${i ? `<button type="button" class="pf-b pf-star" data-portada="${i}" aria-label="Usar como portada">☆</button>` : '<span class="etq">★ Portada</span>'}<button type="button" class="pf-b pf-x" data-quitar="${i}" aria-label="Quitar foto">✕</button></div>`).join('')
    : '<div class="foto" style="grid-column:1/-1;aspect-ratio:auto;padding:28px">Todavía no se cargó ninguna imagen</div>';
  $$('img[data-i]', p).forEach(im => { im.src = fs[+im.dataset.i]; im.onclick = () => verFotos(fs, +im.dataset.i); });
  $$('[data-portada]', p).forEach(b => b.onclick = () => { fs.unshift(...fs.splice(+b.dataset.portada, 1)); pintarFotos(); toast('Portada cambiada'); });
  $$('[data-quitar]', p).forEach(b => b.onclick = async () => { if (await confirmar('Quitar foto', 'Se quita esta foto. La cámara y las demás fotos siguen registradas.', 'Quitar')) { fs.splice(+b.dataset.quitar, 1); pintarFotos(); } });
  $$('[data-foto]').forEach(inp => inp.disabled = fs.length >= MAX_FOTOS);
}
function comprimirFoto(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const max = 1600, k = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('No se pudo leer la imagen')); };
    img.src = url;
  });
}

/* ---------- claves de monitores ---------- */
async function seguridad() { return await cfgGet('seguridad'); }
async function vClaves() {
  const s = await seguridad();
  if (!s) return marco('Claves de monitores', `
    <div class="card"><h3>Configuración inicial</h3>
    <p class="nota">Definí la contraseña maestra (la que usará el personal para ver las claves) y una clave de administrador (solo para modificar claves y monitores). Las claves se guardan cifradas en este dispositivo.</p>
    <form id="fsetup">
      <label for="s1">Contraseña maestra</label><input id="s1" type="password" inputmode="numeric" required minlength="4" autocomplete="new-password">
      <label for="s2">Repetir contraseña maestra</label><input id="s2" type="password" inputmode="numeric" required autocomplete="new-password">
      <label for="s3">Clave de administrador</label><input id="s3" type="password" required minlength="4" autocomplete="new-password">
      <label for="s4">Repetir clave de administrador</label><input id="s4" type="password" required autocomplete="new-password">
      <div class="fila" style="margin-top:14px"><button class="btn">Guardar configuración</button></div>
    </form></div>`);
  if (!E.clave) {
    const bloq = (s.bloqueoHasta || 0) > Date.now();
    return marco('Claves de monitores', `<div class="card" style="max-width:440px;margin:30px auto">
      <h3>${I.llave.replace('<svg', '<svg style="width:22px;vertical-align:-4px"')} Acceso protegido</h3>
      ${bloq ? `<div class="aviso">Acceso bloqueado por intentos incorrectos. Probá de nuevo a las ${esc(new Date(s.bloqueoHasta).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }))}.</div>` : `
      <form id="fmaestra"><label for="pm">Contraseña maestra</label><input id="pm" type="password" inputmode="numeric" autocomplete="off" required autofocus>
      ${s.intentos ? `<p class="nota">Intentos fallidos: ${s.intentos} de ${MAX_INTENTOS}</p>` : ''}
      <div class="fila" style="margin-top:12px"><button class="btn">Ingresar</button></div></form>`}
      <p class="nota">Esta contraseña solo habilita las claves de los monitores. Los teléfonos y las cámaras se consultan sin clave.</p></div>`);
  }
  const filas = [];
  for (const m of [...E.mon].sort((a, b) => (a.orden || 9) - (b.orden || 9))) {
    let pass = null;
    if (E.verClaves[m.id] && m.pass) { try { pass = await descifrar(E.clave, m.pass); } catch { pass = '(no se pudo descifrar)'; } }
    filas.push(`<div class="card"><h3>${esc(m.marca)} <span class="meta">· ${esc(m.equipo)}</span></h3>
      <div class="meta">${esc(m.identificacion)}</div>
      <dl style="display:grid;grid-template-columns:7em 1fr;gap:6px 10px;margin:10px 0">
        <dt class="meta">Usuario</dt><dd style="margin:0" class="clave">${esc(m.usuario)}</dd>
        <dt class="meta">Contraseña</dt><dd style="margin:0" class="clave">${!m.pass ? '<span class="meta" style="font-family:inherit;letter-spacing:0">Sin cargar (la carga el administrador)</span>' : pass !== null ? esc(pass) : '••••••••'}</dd>
      </dl>
      ${m.pass ? `<div class="fila"><button class="btn chico" data-accion="verClave" data-id="${esc(m.id)}">${pass !== null ? 'OCULTAR' : 'VER'}</button><button class="btn sec chico" data-accion="copiarClave" data-id="${esc(m.id)}">COPIAR</button></div>` : ''}
    </div>`);
  }
  return marco('Claves de monitores', `<div class="fila"><span class="nota" style="flex:1">La sesión se cierra sola tras 2 minutos sin uso.</span><button class="btn sec chico" data-accion="ocultarTodas">Ocultar todas</button><button class="btn sec chico" data-accion="salirClaves">Cerrar sesión</button></div>
    <div class="grid2">${filas.join('')}</div>
    <div class="fila" style="margin-top:14px"><button class="btn sec" data-accion="entrarAdmin">Administrar claves y monitores</button></div>`);
}
async function vClavesAdmin() {
  if (!E.clave || !E.claveAdmin) { setTimeout(() => ir('claves'), 0); return ''; }
  const log = (await dbAll('log')).filter(l => l.tipo === 'acceso').sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, 40);
  const mons = [];
  for (const m of [...E.mon].sort((a, b) => (a.orden || 9) - (b.orden || 9))) {
    mons.push(`<form class="card" data-mon="${esc(m.id)}"><h3>${esc(m.marca)}</h3>
      <div class="grid2" style="gap:0 14px">
      <div><label>Marca del monitor</label><input name="marca" value="${esc(m.marca)}" required></div>
      <div><label>Equipo</label><input name="equipo" value="${esc(m.equipo)}"></div>
      <div><label>Identificación</label><input name="identificacion" value="${esc(m.identificacion)}"></div>
      <div><label>Usuario</label><input name="usuario" value="${esc(m.usuario)}"></div>
      <div><label>Nueva contraseña ${m.pass ? '(dejar vacío para no cambiarla)' : ''}</label><input name="pass" type="password" autocomplete="new-password"></div>
      </div>
      <div class="fila" style="margin-top:12px"><button class="btn chico">Guardar</button><button type="button" class="btn peligro chico" data-accion="borrarMon" data-id="${esc(m.id)}">Eliminar monitor</button></div></form>`);
  }
  return marco('Administrar claves', `
    <p class="nota">Solo el administrador autorizado. Las contraseñas se cifran con la contraseña maestra y nunca se incluyen en Excel ni PDF.</p>
    ${mons.join('')}
    <div class="fila"><button class="btn" data-accion="nuevoMon">+ Agregar monitor</button></div>
    <form class="card" id="fcambiomaestra"><h3>Cambiar contraseña maestra</h3>
      <label>Nueva contraseña maestra</label><input name="a" type="password" required minlength="4" autocomplete="new-password">
      <label>Repetir</label><input name="b" type="password" required autocomplete="new-password">
      <div class="fila" style="margin-top:12px"><button class="btn chico">Cambiar</button></div></form>
    <form class="card" id="fcambioadmin"><h3>Cambiar clave de administrador</h3>
      <label>Nueva clave de administrador</label><input name="a" type="password" required minlength="4" autocomplete="new-password">
      <label>Repetir</label><input name="b" type="password" required autocomplete="new-password">
      <div class="fila" style="margin-top:12px"><button class="btn chico">Cambiar</button></div></form>
    <section class="card"><h3>Registro de accesos al apartado protegido</h3>
      ${log.length ? `<div class="scroll"><table><tr><th>Fecha</th><th>Evento</th></tr>${log.map(l => `<tr><td style="white-space:nowrap">${esc(fFecha(l.fecha))}</td><td>${esc(l.accion)}${l.detalle ? ' · ' + esc(l.detalle) : ''}</td></tr>`).join('')}</table></div>` : '<p class="nota">Sin registros.</p>'}
    </section>
    <div class="fila"><button class="btn sec" data-ir="claves">Volver a claves</button></div>`);
}

/* ---------- administración ---------- */
function vAdmin() {
  const pend = E.tel.filter(t => t.pendiente).length;
  const b = (ir, t, s) => `<button class="big gris" data-ir="${ir}" style="min-height:70px"><span>${t}<small>${s}</small></span></button>`;
  return marco('Administración', `<div class="menu" style="margin-top:10px">
    ${b('tel-editar-nuevo', 'Agregar teléfono', 'Interno o número externo')}
    ${b('cam-editar-nuevo', 'Agregar cámara', 'Con fotos, ubicación y conexiones')}
    ${b('importar', 'Importar PDF de teléfonos', 'Lee sectores y números automáticamente')}
    ${b('telefonos-pendientes', 'Revisar pendientes', pend + ' teléfono' + (pend === 1 ? '' : 's') + ' por revisar')}
    ${b('claves', 'Administrar monitores', 'Claves, usuarios y equipos (protegido)')}
    ${b('camaras', 'Administrar fotografías', 'Editá cada cámara para agregar, quitar o elegir la portada')}
    ${b('descargas', 'Descargar información', 'Excel y PDF')}
    ${b('backup', 'Copia de seguridad y actualizaciones', 'Generar o importar ZIP para compartir')}
    ${b('dispositivos', 'Estado de activación', 'Ver datos de este dispositivo')}
    ${b('papelera', 'Papelera', 'Recuperar registros eliminados')}
    ${b('historial', 'Historial de cambios', 'Qué se modificó y cuándo')}
  </div>
  <section class="card" style="margin-top:18px"><h3>Logo de la empresa</h3><p class="nota">La app ya trae el logo oficial de VISEGUR. Si cambia, podés cargar otro (PNG o JPG).</p>
    <div class="fila"><label class="btn sec chico" style="margin:0;color:var(--ink)">Elegir logo<input type="file" accept="image/*" hidden id="logoinput"></label>${E.logo ? '<button class="btn sec chico" data-accion="quitarLogo">Volver al logo original</button>' : ''}</div></section>`);
}

/* ---------- importar PDF ---------- */
function vImportar() {
  const imp = E.importacion;
  let tabla = '';
  if (imp) {
    const n = imp.filas.filter(f => f.incluir).length;
    tabla = `<section class="card"><h3>Vista previa (${imp.filas.length} filas de ${esc(imp.archivos.join(', '))})</h3>
      <p class="nota">Corregí lo que haga falta. Las filas marcadas “Ya registrado” no se importan para no reemplazar datos existentes. Nada se guarda hasta que toques “Importar”.</p>
      <div class="scroll"><table id="tablaimp"><tr><th>Incluir</th><th>Estado</th><th>Hospital</th><th>Planta</th><th>Número</th><th>Sector</th></tr>
      ${imp.filas.map((f, i) => `<tr data-i="${i}"><td><input type="checkbox" data-k="incluir" ${f.incluir ? 'checked' : ''} style="width:22px;height:22px" aria-label="Incluir fila"></td>
        <td><span class="chip ${f.estado === 'Nuevo' ? 'ok' : f.estado === 'Revisar' ? 'warn' : ''}">${esc(f.estado)}</span>${f.nota ? `<div class="meta">${esc(f.nota)}</div>` : ''}</td>
        <td><input data-k="hospital" value="${esc(f.hospital)}" list="hosps"></td><td><input data-k="planta" value="${esc(f.planta)}" list="plantas"></td>
        <td><input data-k="numero" value="${esc(f.numero)}" style="min-width:70px"></td><td><input data-k="sector" value="${esc(f.sector)}" style="min-width:200px"></td></tr>`).join('')}
      </table></div><datalist id="hosps">${HOSPITALES.map(h => `<option value="${h}">`).join('')}</datalist><datalist id="plantas">${PLANTAS.map(p => `<option value="${p}">`).join('')}</datalist>
      <div class="fila" style="margin-top:12px"><button class="btn" data-accion="guardarImport">Importar ${n} registro${n === 1 ? '' : 's'}</button><button class="btn sec" data-accion="cancelarImport">Descartar</button></div></section>`;
  }
  return marco('Importar teléfonos desde PDF', `
    <section class="card"><p>Elegí uno o varios PDF con el listado de internos. La app lee los sectores, los números y la planta, y te muestra una vista previa para corregir antes de guardar. Los registros nuevos se agregan sin borrar los anteriores.</p>
    <div class="fila"><label class="btn" style="margin:0;color:#fff">Seleccionar PDF<input type="file" accept="application/pdf,.pdf" multiple hidden id="pdfinput"></label></div>
    <p class="nota" id="estadoimp">Funciona sin internet con PDF de texto (como el exportado desde Google Sheets). Los PDF escaneados (fotos de papel) necesitan reconocimiento de texto (OCR), que esta versión no incluye: en ese caso la app te avisa y podés cargar los números a mano.</p></section>
    ${tabla}`);
}
let pdfjsLib = null;
async function cargarPdfjs() {
  if (pdfjsLib) return pdfjsLib;
  const base = new URL('lib/', location.href);
  pdfjsLib = await import(new URL('pdf.min.js', base).href);
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.js', base).href;
  return pdfjsLib;
}
const RX_NUM = /^\+?\d[\d\s\-()]{0,18}$/;
const esPlantaLbl = s => /^(planta|baja|alta|subsuelo|consultorios|externos|\d+\s*[°º]?\s*piso|piso\s*\d+|\d+\s*[°º])$/i.test(s.trim()) || /^\d+\s*[°º]\s*piso$/i.test(s.trim());
function nombrePlanta(s) {
  const t = norm(s);
  if (/baja/.test(t)) return 'Planta Baja';
  if (/consultorio|extern/.test(t)) return 'Consultorios Externos';
  const m = t.match(/(\d+)/); if (m) return m[1] + '° Piso';
  return s;
}
async function leerPDF(file) {
  const pdfjs = await cargarPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const filas = []; let hospital = '', cols = null, textoTotal = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items.filter(it => it.str && it.str.trim()).map(it => ({ s: it.str.trim(), x: it.transform[4], y: it.transform[5], w: it.width }));
    textoTotal += items.reduce((a, it) => a + it.s.length, 0);
    // agrupar por renglón
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lineas = [];
    for (const it of items) {
      const l = lineas.find(l => Math.abs(l.y - it.y) < 3);
      if (l) l.items.push(it); else lineas.push({ y: it.y, items: [it] });
    }
    lineas.forEach(l => l.items.sort((a, b) => a.x - b.x));
    for (const l of lineas) {
      const txt = norm(l.items.map(i => i.s).join(' '));
      if (/telefonos\s+pediatr/.test(txt) || /\bpediatria\b/.test(txt) && /telefono/.test(txt)) hospital = 'Pediatría';
      if (/telefonos\s+maternidad/.test(txt)) hospital = 'Maternidad';
      if (/interno/.test(txt) && /designaci|sector/.test(txt)) { cols = l.items.filter(i => /^planta$/i.test(i.s)).map(i => i.x); l.encabezado = true; }
    }
    const colDe = x => { if (!cols || !cols.length) return 0; let c = 0; cols.forEach((cx, i) => { if (x >= cx - 5) c = i; }); return c; };
    // etiquetas de planta (pueden ocupar dos renglones: "PLANTA" / "BAJA")
    const etiquetas = [];
    for (const l of lineas) if (!l.encabezado) for (const it of l.items) if (esPlantaLbl(it.s)) etiquetas.push({ ...it, col: colDe(it.x) });
    const etq = [];
    etiquetas.sort((a, b) => b.y - a.y);
    for (const e of etiquetas) {
      const prev = etq.find(q => q.col === e.col && Math.abs(q.yMin - e.y) < 22 && Math.abs(q.x - e.x) < 60 && !/\d/.test(e.s + q.s) );
      if (prev && /^(planta|consultorios)$/i.test(prev.s.split(' ')[0])) { prev.s += ' ' + e.s; prev.y = (prev.y + e.y) / 2; prev.yMin = e.y; }
      else etq.push({ ...e, yMin: e.y });
    }
    const pares = [];
    for (const l of lineas) {
      if (l.encabezado) continue;
      const its = l.items; let usado = false;
      for (let i = 0; i < its.length; i++) {
        const it = its[i];
        if (!RX_NUM.test(it.s) || esPlantaLbl(it.s)) continue;
        const d = digits(it.s);
        if (!(d.length <= 4 || d.length >= 7)) continue;
        const col = colDe(it.x); let sector = '', prev = null;
        for (let j = i + 1; j < its.length; j++) {
          const nx = its[j];
          if (colDe(nx.x) !== col || esPlantaLbl(nx.s) || (RX_NUM.test(nx.s) && j > i + 1)) break;
          // une fragmentos pegados (ligaduras como "fi") sin agregar espacio
          sector += (prev && nx.x - (prev.x + prev.w) < 1.5 ? '' : (sector ? ' ' : '')) + nx.s; prev = nx;
        }
        if (!sector) continue;
        pares.push({ hospital, planta: '', numero: it.s.replace(/\s+/g, ' '), sector: sector.replace(/\s+/g, ' ').trim(), pagina: p, col, x: it.x, y: l.y });
        usado = true;
      }
      const txt = its.filter(i => !esPlantaLbl(i.s)).map(i => i.s).join(' ');
      if (!usado && /\d/.test(txt) && !/hospital/i.test(txt)) pares.push({ hospital, planta: '', numero: '', sector: txt, pagina: p, revisar: 'No se pudo interpretar esta línea', col: -1 });
    }
    // Asignar plantas: cada etiqueta queda centrada sobre su bloque de filas (celdas combinadas).
    const colsUsadas = [...new Set(pares.filter(x => x.col >= 0).map(x => x.col))];
    for (const col of colsUsadas) {
      const filasCol = pares.filter(x => x.col === col).sort((a, b) => b.y - a.y);
      const lbls = etq.filter(e => e.col === col && e.x < Math.min(...filasCol.map(f => f.x))).sort((a, b) => b.y - a.y);
      if (!lbls.length) continue;
      const n = filasCol.length, k = Math.min(lbls.length, n);
      let mejor = null;
      const probar = (ini, li, cortes, costo) => {
        if (mejor && costo >= mejor.costo) return;
        if (li === k - 1) { const c = costo + Math.abs((filasCol[ini].y + filasCol[n - 1].y) / 2 - lbls[li].y); if (!mejor || c < mejor.costo) mejor = { costo: c, cortes: [...cortes, n] }; return; }
        for (let fin = ini + 1; fin <= n - (k - 1 - li); fin++) probar(fin, li + 1, [...cortes, fin], costo + Math.abs((filasCol[ini].y + filasCol[fin - 1].y) / 2 - lbls[li].y));
      };
      probar(0, 0, [], 0);
      let ini = 0;
      mejor.cortes.forEach((fin, li) => { for (let r = ini; r < fin; r++) filasCol[r].planta = nombrePlanta(lbls[li].s); ini = fin; });
    }
    filas.push(...pares.map(({ col, x, y, ...r }) => r));
  }
  return { filas, escaneado: textoTotal < 30 * doc.numPages };
}
function clasificar(filas) {
  const existentes = new Map(E.tel.map(t => [digits(t.numero), t]));
  const vistos = new Map();
  return filas.map(f => {
    const d = digits(f.numero);
    let estado = 'Nuevo', nota = '', incluir = true;
    if (f.revisar || !d || !f.sector) { estado = 'Revisar'; nota = f.revisar || 'Falta número o sector'; incluir = false; }
    else if (existentes.has(d)) { estado = 'Ya registrado'; nota = existentes.get(d).sector; incluir = false; }
    else if (vistos.has(d)) { estado = 'Revisar'; nota = 'Número repetido en el archivo: ' + vistos.get(d); }
    if (d) vistos.set(d, f.sector);
    if (!f.planta && estado === 'Nuevo') { estado = 'Revisar'; nota = 'No se detectó la planta'; }
    return { ...f, estado, nota, incluir };
  });
}

/* ---------- descargas ---------- */
function vDescargas() {
  const sectores = [...new Set(E.cam.map(c => c.sector).filter(Boolean))].sort();
  return marco('Descargar información', `
  <section class="card"><h3>Teléfonos</h3><div class="fila"><button class="btn" data-accion="xlsTel">Excel</button><button class="btn" data-accion="pdfTel">PDF</button></div></section>
  <section class="card"><h3>Cámaras</h3><div class="fila"><button class="btn" data-accion="xlsCam">Excel (todas)</button><button class="btn" data-accion="pdfCams">PDF con fotos (todas)</button></div>
    <label for="dmon">Por monitor</label><div class="fila"><select id="dmon" style="flex:1">${E.mon.map(m => `<option value="${esc(m.id)}">${esc(m.identificacion)}</option>`).join('')}</select><button class="btn sec" data-accion="pdfPorMon">PDF</button><button class="btn sec" data-accion="xlsPorMon">Excel</button></div>
    <label for="dsec">Por sector</label><div class="fila"><select id="dsec" style="flex:1">${sectores.length ? sectores.map(s => `<option>${esc(s)}</option>`).join('') : '<option value="">(sin cámaras)</option>'}</select><button class="btn sec" data-accion="pdfPorSec">PDF</button><button class="btn sec" data-accion="xlsPorSec">Excel</button></div>
    <p class="nota">Para la ficha de una sola cámara, abrila y tocá “Descargar ficha PDF”.</p></section>
  <section class="card"><h3>Copia de seguridad completa (ZIP)</h3><p class="nota">Teléfonos, cámaras con sus fotos, monitores y observaciones. Es el mismo archivo que se usa para compartir actualizaciones.</p><button class="btn" data-accion="descargarBackup">Generar ZIP</button></section>
  <p class="nota">Las claves de los monitores nunca se incluyen en Excel ni en PDF.</p>`);
}
async function guardarArchivo(nombre, datos, tipo) {
  const blob = datos instanceof Blob ? datos : new Blob([datos], { type: tipo });
  const cap = window.Capacitor;
  if (cap?.isNativePlatform?.()) {
    const { Filesystem, Share } = cap.Plugins;
    const base64 = b64(await blob.arrayBuffer());
    let uri = null;
    try { uri = (await Filesystem.writeFile({ path: 'VISEGUR/' + nombre, data: base64, directory: 'DOCUMENTS', recursive: true })).uri; toast('Guardado en Documentos/VISEGUR'); } catch (e) { console.warn(e); }
    try {
      const c = await Filesystem.writeFile({ path: nombre, data: base64, directory: 'CACHE' });
      await Share.share({ title: nombre, dialogTitle: 'Guardar o compartir ' + nombre, files: [c.uri] });
    } catch (e) { if (!uri) avisar('No se pudo guardar', String(e.message || e)); }
    return;
  }
  try {
    const dl = await window.claude?.use?.('downloads');
    if (dl) { await dl.save({ filename: nombre, data: blob }); return; }
  } catch (e) { if (e?.code === 'declined') return; console.warn(e); }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

/* XLSX mínimo (sin librerías): una hoja con encabezado, filtros y anchos */
const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files, mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  const partes = [], central = []; let off = 0;
  const ah = new Date(), dosT = (ah.getHours() << 11) | (ah.getMinutes() << 5) | (ah.getSeconds() >> 1), dosD = ((ah.getFullYear() - 1980) << 9) | ((ah.getMonth() + 1) << 5) | ah.getDate();
  for (const [nombre, texto] of files) {
    const n = enc.encode(nombre), d = typeof texto === 'string' ? enc.encode(texto) : texto, c = crc32(d);
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(10, dosT, true); h.setUint16(12, dosD, true); h.setUint32(14, c, true); h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, n.length, true);
    partes.push(new Uint8Array(h.buffer), n, d);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(12, dosT, true); ch.setUint16(14, dosD, true); ch.setUint32(16, c, true); ch.setUint32(20, d.length, true); ch.setUint32(24, d.length, true); ch.setUint16(28, n.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), n);
    off += 30 + n.length + d.length;
  }
  const tam = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, tam, true); e.setUint32(16, off, true);
  return new Blob([...partes, ...central, new Uint8Array(e.buffer)], { type: mime });
}
function xlsx(hoja, enc1, filas) {
  const x = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  const col = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const todas = [enc1, ...filas];
  const anchos = enc1.map((_, i) => Math.min(60, Math.max(10, ...todas.map(f => String(f[i] ?? '').length + 2))));
  const celda = (v, r, c, s) => (typeof v === 'number') ? `<c r="${col(c)}${r}"${s ? ' s="1"' : ''}><v>${v}</v></c>` : `<c r="${col(c)}${r}" t="inlineStr"${s ? ' s="1"' : ''}><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${anchos.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${todas.map((f, r) => `<row r="${r + 1}">${f.map((v, c) => celda(v, r + 1, c, r === 0)).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:${col(enc1.length - 1)}${todas.length}"/></worksheet>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${x(hoja.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${x(hoja.slice(0, 31))}'!$A$1:$${col(enc1.length - 1)}$${todas.length}</definedName></definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF3B5F8A"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', sheet]
  ]);
}
const telOrden = () => [...E.tel].sort((a, b) => a.hospital.localeCompare(b.hospital) || PLANTAS.indexOf(a.planta) - PLANTAS.indexOf(b.planta) || +digits(a.numero) - +digits(b.numero));
const camOrden = arr => [...arr].sort((a, b) => (monDe(a)?.orden || 9) - (monDe(b)?.orden || 9) || ordenId(a, b));
const filaCamXls = c => { const m = monDe(c) || {}; return [m.marca || '', m.identificacion || '', m.equipo || '', /^\d+$/.test(String(c.numero)) ? +c.numero : String(c.numero), c.sector, c.ubicacion, c.modelo, c.estado, c.descripcion, c.conecta, c.referencias, c.observaciones, fotosDe(c).length]; };
const ENC_CAM = ['Marca monitor', 'Monitor', 'Equipo', 'N° cámara', 'Sector', 'Ubicación exacta', 'Modelo', 'Estado', 'Descripción', 'Sectores que conecta', 'Referencias', 'Observaciones', 'Fotos'];

/* PDF con pdf-lib */
const winAnsi = s => String(s ?? '').replace(/[–—]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, '...').replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
async function nuevoPDF(titulo) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const pdf = await PDFDocument.create();
  const f = await pdf.embedFont(StandardFonts.Helvetica), fb = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo = null;
  const lg = E.logo || E.logoDef;
  if (lg) { try { logo = lg.startsWith('data:image/png') ? await pdf.embedPng(lg) : await pdf.embedJpg(lg); } catch { } }
  const W = 595, H = 842, M = 40, azul = rgb(0.12, 0.23, 0.37), gris = rgb(0.35, 0.38, 0.42);
  const ctx = { pdf, f, fb, W, H, M, azul, gris, rgb, page: null, y: 0 };
  ctx.nueva = () => {
    const p = pdf.addPage([W, H]); ctx.page = p;
    p.drawRectangle({ x: 0, y: H - 64, width: W, height: 64, color: azul });
    let tx = M;
    if (logo) { const k = 44 / logo.height; p.drawImage(logo, { x: M, y: H - 54, width: logo.width * k, height: 44 }); tx = M + logo.width * k + 12; }
    p.drawText('VISEGUR MOBILE', { x: tx, y: H - 30, size: 15, font: fb, color: rgb(1, 1, 1) });
    p.drawText(winAnsi('VISEGUR S.A. · Hospital de Niños · Supervisor: Flores Saúl'), { x: tx, y: H - 48, size: 10, font: f, color: rgb(1, 1, 1) });
    p.drawText(winAnsi(titulo), { x: M, y: H - 92, size: 14, font: fb, color: rgb(0, 0, 0) });
    p.drawText(winAnsi('Generado: ' + new Date().toLocaleString('es-AR')), { x: M, y: H - 108, size: 9, font: f, color: gris });
    p.drawText(String(pdf.getPageCount()), { x: W - M, y: 20, size: 9, font: f, color: gris });
    ctx.y = H - 128;
  };
  ctx.wrap = (txt, size, ancho, font = f) => {
    const out = [];
    for (const par of winAnsi(txt).split('\n')) {
      let l = '';
      for (const w of par.split(/\s+/)) {
        const t = l ? l + ' ' + w : w;
        if (font.widthOfTextAtSize(t, size) > ancho && l) { out.push(l); l = w; } else l = t;
      }
      out.push(l);
    }
    return out;
  };
  ctx.lugar = h => { if (ctx.y - h < 40) ctx.nueva(); };
  ctx.nueva();
  return ctx;
}
async function pdfTabla(titulo, cols, filas) {
  const c = await nuevoPDF(titulo);
  const size = 9, total = c.W - 2 * c.M;
  const xs = []; let acc = c.M; cols.forEach(k => { xs.push(acc); acc += k.w * total; });
  const cab = () => { c.page.drawRectangle({ x: c.M, y: c.y - 4, width: total, height: 16, color: c.rgb(0.9, 0.92, 0.95) }); cols.forEach((k, i) => c.page.drawText(winAnsi(k.t), { x: xs[i] + 2, y: c.y, size, font: c.fb })); c.y -= 18; };
  cab();
  for (const f of filas) {
    const lines = f.map((v, i) => c.wrap(v, size, cols[i].w * total - 6));
    const h = Math.max(...lines.map(l => l.length)) * 11 + 4;
    if (c.y - h < 40) { c.nueva(); cab(); }
    lines.forEach((ls, i) => ls.forEach((l, j) => c.page.drawText(l, { x: xs[i] + 2, y: c.y - j * 11, size, font: c.f })));
    c.y -= h; c.page.drawLine({ start: { x: c.M, y: c.y + 8 }, end: { x: c.M + total, y: c.y + 8 }, thickness: 0.4, color: c.rgb(0.8, 0.82, 0.86) });
  }
  return c.pdf.save();
}
async function pdfCamaras(titulo, cams) {
  const c = await nuevoPDF(titulo);
  if (!cams.length) c.page.drawText('Sin cámaras registradas.', { x: c.M, y: c.y, size: 11, font: c.f });
  let primera = true;
  for (const cam of cams) {
    if (!primera) c.nueva(); primera = false;
    const m = monDe(cam) || {};
    c.page.drawText(winAnsi(`${m.marca || ''} - Cámara ${cam.numero}`), { x: c.M, y: c.y, size: 16, font: c.fb, color: c.azul }); c.y -= 14;
    const fsCam = fotosDe(cam);
    if (fsCam.length) {
      try {
        const img = await c.pdf.embedJpg(fsCam[0]);
        const maxW = c.W - 2 * c.M, maxH = 330, k = Math.min(maxW / img.width, maxH / img.height);
        c.page.drawImage(img, { x: c.M, y: c.y - img.height * k, width: img.width * k, height: img.height * k }); c.y -= img.height * k + 14;
      } catch { c.page.drawText('(no se pudo incluir la foto)', { x: c.M, y: c.y - 12, size: 9, font: c.f }); c.y -= 24; }
    } else { c.page.drawRectangle({ x: c.M, y: c.y - 60, width: c.W - 2 * c.M, height: 60, borderColor: c.rgb(0.7, 0.7, 0.75), borderWidth: 1 }); c.page.drawText('Todavía no se cargó ninguna imagen', { x: c.M + 12, y: c.y - 34, size: 10, font: c.f, color: c.gris }); c.y -= 74; }
    const campos = [['Número de cámara', String(cam.numero)], ['Monitor', m.identificacion], ['Marca del monitor', `${m.marca || ''} (${m.equipo || ''})`], ['Sector', cam.sector], ['Ubicación exacta', cam.ubicacion], ['Descripción detallada', cam.descripcion], ['Sectores que conecta', cam.conecta], ['Referencias', cam.referencias], ['Observaciones', cam.observaciones], ['Modelo', cam.modelo], ['Estado', cam.estado]];
    for (const [k, v] of campos) {
      const ls = c.wrap(v || '-', 10, c.W - 2 * c.M - 130);
      c.lugar(ls.length * 13 + 4);
      c.page.drawText(winAnsi(k), { x: c.M, y: c.y, size: 10, font: c.fb, color: c.gris });
      ls.forEach((l, j) => c.page.drawText(l, { x: c.M + 130, y: c.y - j * 13, size: 10, font: c.f }));
      c.y -= ls.length * 13 + 5;
    }
    const extra = fsCam.slice(1);
    if (extra.length) {
      c.lugar(40); c.y -= 10;
      c.page.drawText(winAnsi(`Otras fotos del sector (${extra.length})`), { x: c.M, y: c.y, size: 11, font: c.fb, color: c.azul }); c.y -= 14;
      const gap = 10, w = (c.W - 2 * c.M - gap) / 2, hMax = 170;
      for (let i = 0; i < extra.length; i += 2) {
        const par = [];
        for (const f of extra.slice(i, i + 2)) { try { par.push(await c.pdf.embedJpg(f)); } catch { /* foto ilegible: se omite */ } }
        if (!par.length) continue;
        c.lugar(hMax + gap);
        let alto = 0;
        par.forEach((img, j) => { const k = Math.min(w / img.width, hMax / img.height), ww = img.width * k, hh = img.height * k; c.page.drawImage(img, { x: c.M + j * (w + gap) + (w - ww) / 2, y: c.y - hh, width: ww, height: hh }); alto = Math.max(alto, hh); });
        c.y -= alto + gap;
      }
    }
  }
  return c.pdf.save();
}

/* ---------- ZIP: copia de seguridad y actualizaciones compartidas ---------- */
const dataUrlABytes = d => unb64(d.slice(d.indexOf(',') + 1));
const bytesADataUrl = (b, tipo = 'image/jpeg') => `data:${tipo};base64,${b64(b)}`;
async function generarZip() {
  const camaras = await dbAll('camaras'), telefonos = await dbAll('telefonos'), monitores = await dbAll('monitores');
  const archivos = [], fotos = {};
  const cams = camaras.map(c => {
    const { foto, fotos: _f, ...resto } = c;
    const rutas = fotosDe(c).map((f, i) => { const ruta = `fotos/camara_${c.id}${i ? '_' + (i + 1) : ''}.jpg`; fotos[ruta] = dataUrlABytes(f); return ruta; });
    return { ...resto, foto: rutas[0] || null, fotos: rutas };
  });
  const datos = {
    telefonos, camaras: cams,
    monitores: monitores.map(({ pass, ...m }) => m),
    notas: await cfgGet('notas', [])
  };
  const datosTxt = JSON.stringify(datos, null, 1);
  const manifest = { app: ZIP_APP, formato: 1, version: APP_VERSION, fecha: ahora(), origen: { nombre: E.act?.nombre || '', codigo: E.act?.codigo || '' }, sha256: await sha256hex(datosTxt), conteo: { camaras: cams.length, fotos: Object.keys(fotos).length, telefonos: telefonos.length, monitores: monitores.length }, fotos: Object.keys(fotos) };
  archivos.push(['manifest.json', JSON.stringify(manifest, null, 1)], ['datos.json', datosTxt]);
  for (const [r, b] of Object.entries(fotos)) archivos.push([r, b]);
  archivos.push(['LEEME.txt', `Actualización de VISEGUR MOBILE generada el ${new Date().toLocaleString('es-AR')} por ${manifest.origen.nombre}.\r\nPara usarla: abrir VISEGUR MOBILE > Administración > Copia de seguridad > Importar actualización.\r\nNo modificar este archivo.`]);
  return zip(archivos, 'application/zip');
}
async function leerZipActualizacion(file) {
  const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('El archivo no es un ZIP válido o está dañado.');
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
  const entradas = {};
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('El ZIP está dañado (directorio inválido).');
    const metodo = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), tam = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const nombre = dec.decode(buf.subarray(p + 46, p + 46 + nl));
    entradas[nombre.replace(/^.*?(?=manifest\.json$|datos\.json$|fotos\/)/, '')] = { metodo, crc, tam, off };
    p += 46 + nl + el + cl;
  }
  const leer = async nombre => {
    const e = entradas[nombre]; if (!e) throw new Error(`Falta “${nombre}” dentro del ZIP: el archivo está incompleto.`);
    const ini = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true), datos = buf.subarray(ini, ini + e.tam);
    let out;
    if (e.metodo === 0) out = datos;
    else if (e.metodo === 8 && 'DecompressionStream' in window) out = new Uint8Array(await new Response(new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw new Error('El ZIP usa una compresión no compatible.');
    if (crc32(out) !== e.crc) throw new Error(`“${nombre}” está dañado (control de integridad incorrecto).`);
    return out;
  };
  let manifest, datosTxt, datos;
  try { manifest = JSON.parse(dec.decode(await leer('manifest.json'))); } catch (e) { throw new Error(e.message.startsWith('Falta') || e.message.includes('dañado') ? e.message : 'El ZIP no corresponde a VISEGUR MOBILE.'); }
  if (manifest.app !== ZIP_APP) throw new Error('El ZIP no corresponde a VISEGUR MOBILE.');
  datosTxt = dec.decode(await leer('datos.json'));
  if (await sha256hex(datosTxt) !== manifest.sha256) throw new Error('Los datos del ZIP fueron modificados o están incompletos.');
  try { datos = JSON.parse(datosTxt); } catch { throw new Error('Los datos del ZIP están dañados.'); }
  if (!Array.isArray(datos.camaras) || !Array.isArray(datos.telefonos) || !Array.isArray(datos.monitores)) throw new Error('El ZIP está incompleto.');
  for (const c of datos.camaras) {
    const rutas = Array.isArray(c.fotos) && c.fotos.length ? c.fotos : c.foto ? [c.foto] : [];
    c.fotos = []; for (const r of rutas) c.fotos.push(bytesADataUrl(await leer(r)));
    c.foto = c.fotos[0] || null;
  }
  return { manifest, datos };
}
const CAMPOS_CAM = ['numero', 'sector', 'ubicacion', 'modelo', 'estado', 'descripcion', 'conecta', 'referencias', 'observaciones', 'fotos'];
const CAMPOS_TEL = ['tipo', 'numero', 'sector', 'hospital', 'planta', 'color', 'descripcion', 'observaciones', 'pendiente', 'motivo'];
const valCampo = (o, k) => k === 'fotos' ? fotosDe(o).join('|') : String(o[k] ?? '');
const difiere = (a, b, campos) => campos.filter(k => (k === 'fotos' || b[k] !== undefined) && valCampo(a, k) !== valCampo(b, k));
function analizarActualizacion({ manifest, datos }, archivo) {
  const monLocal = m => E.mon.find(x => x.id === m.id) || E.mon.find(x => norm(x.marca) === norm(m.marca));
  const mons = datos.monitores.map(m => ({ entrante: m, local: monLocal(m) }));
  const monMap = new Map(mons.map(x => [x.entrante.id, x.local?.id || 'nuevo:' + x.entrante.id]));
  const cams = datos.camaras.map(c => {
    const monId = monMap.get(c.monitorId) || c.monitorId;
    const local = E.cam.find(x => x.id === c.id) || E.cam.find(x => x.monitorId === monId && idCam(x.numero) === idCam(c.numero));
    const cambios = local ? difiere(local, c, CAMPOS_CAM) : [];
    const estado = !local ? 'nueva' : cambios.length ? 'modificada' : 'igual';
    const masNueva = !local || (c.modificado || '') >= (local.modificado || '');
    return { entrante: c, monId, local, cambios, estado, aplicar: estado === 'nueva' || (estado === 'modificada' && masNueva), masNueva };
  });
  const usadosT = new Set();
  const tels = datos.telefonos.map(t => {
    let local = E.tel.find(x => x.id === t.id);
    if (!local && digits(t.numero)) {
      // mismo número: elegir el registro más parecido (un número puede figurar en dos sectores)
      const cands = E.tel.filter(x => digits(x.numero) === digits(t.numero) && !usadosT.has(x.id));
      const pts = x => (norm(x.sector) === norm(t.sector) ? 2 : 0) + (x.planta === t.planta ? 1 : 0) + (x.hospital === t.hospital ? 1 : 0);
      local = cands.sort((a, b) => pts(b) - pts(a))[0];
    }
    if (local) usadosT.add(local.id);
    const cambios = local ? difiere(local, t, CAMPOS_TEL) : [];
    const estado = !local ? 'nueva' : cambios.length ? 'modificada' : 'igual';
    const masNueva = !local || (t.modificado || '') >= (local.modificado || '');
    return { entrante: t, local, cambios, estado, aplicar: estado === 'nueva' || (estado === 'modificada' && masNueva), masNueva };
  });
  return { archivo, manifest, mons, cams, tels, notas: datos.notas || [] };
}
const NOMBRE_CAMPO = { numero: 'número', sector: 'sector', ubicacion: 'ubicación', modelo: 'modelo', estado: 'estado', descripcion: 'descripción', conecta: 'conexiones', referencias: 'referencias', observaciones: 'observaciones', fotos: 'fotos', tipo: 'tipo', hospital: 'hospital', planta: 'planta', pendiente: 'revisión', motivo: 'motivo' };
function vActualizacion() {
  const u = E.actualizacion;
  if (!u) { setTimeout(() => ir('backup'), 0); return ''; }
  const cuenta = (arr, e) => arr.filter(x => x.estado === e).length;
  const monNuevos = u.mons.filter(m => !m.local).length;
  const nomMon = x => (E.mon.find(m => m.id === x.monId) || u.mons.find(m => 'nuevo:' + m.entrante.id === x.monId)?.entrante || {}).marca || '';
  const filaMod = (x, i, tipo) => `<li><label style="display:flex;gap:10px;align-items:flex-start;color:var(--ink);margin:0"><input type="checkbox" data-t="${tipo}" data-i="${i}" ${x.aplicar ? 'checked' : ''} style="width:22px;height:22px;flex:none">
    <span>${tipo === 'cam' ? `${esc(nomMon(x))} – Cámara ${esc(x.entrante.numero)}` : `${esc(x.entrante.numero)} – ${esc(x.entrante.sector)}`}<br><span class="meta">Cambia: ${x.cambios.map(k => NOMBRE_CAMPO[k] || k).join(', ')}${x.masNueva ? '' : ' · la versión de este dispositivo es más reciente'}</span></span></label></li>`;
  const modC = u.cams.map((x, i) => [x, i]).filter(([x]) => x.estado === 'modificada'), modT = u.tels.map((x, i) => [x, i]).filter(([x]) => x.estado === 'modificada');
  const nuevasC = u.cams.filter(x => x.estado === 'nueva');
  return marco('Importar actualización', `
  <section class="card"><h3>Archivo verificado ✔</h3><ul class="det">
    <li><b>Archivo:</b> ${esc(u.archivo)}</li><li><b>Generado por:</b> ${esc(u.manifest.origen?.nombre || '—')} (${esc(u.manifest.origen?.codigo || '')})</li><li><b>Fecha:</b> ${esc(fFecha(u.manifest.fecha))}</li></ul></section>
  <section class="card"><h3>Resumen</h3><ul class="det">
    <li><b>Cámaras nuevas:</b> ${nuevasC.length} (con ${nuevasC.reduce((n, x) => n + fotosDe(x.entrante).length, 0)} fotos)</li>
    <li><b>Cámaras modificadas:</b> ${modC.length}</li><li><b>Cámaras sin cambios:</b> ${cuenta(u.cams, 'igual')}</li>
    <li><b>Teléfonos nuevos:</b> ${cuenta(u.tels, 'nueva')}</li><li><b>Teléfonos modificados:</b> ${modT.length}</li><li><b>Teléfonos sin cambios:</b> ${cuenta(u.tels, 'igual')}</li>
    ${monNuevos ? `<li><b>Monitores nuevos:</b> ${monNuevos} (sin contraseña)</li>` : ''}</ul>
    ${nuevasC.length ? `<p class="nota">Nuevas: ${nuevasC.map(x => esc(nomMon(x) + ' ' + x.entrante.numero)).join(', ')}</p>` : ''}
    <p class="nota">Lo nuevo se agrega. Los registros que no vienen en el archivo se conservan sin cambios. Nada se borra.</p></section>
  ${modC.length || modT.length ? `<section class="card"><h3>Modificaciones a aplicar</h3><p class="nota">Marcá qué registros querés actualizar con los datos del archivo.</p>
    <ul class="det" style="list-style:none;padding:0">${modC.map(([x, i]) => filaMod(x, i, 'cam')).join('')}${modT.map(([x, i]) => filaMod(x, i, 'tel')).join('')}</ul></section>` : ''}
  <div class="fila"><button class="btn" data-accion="aplicarActualizacion">Confirmar actualización</button><button class="btn sec" data-accion="cancelarActualizacion">Cancelar</button></div>`);
}
async function aplicarActualizacion() {
  const u = E.actualizacion; if (!u) return;
  $$('input[data-t]').forEach(ch => { (ch.dataset.t === 'cam' ? u.cams : u.tels)[+ch.dataset.i].aplicar = ch.checked; });
  await backupAutomatico('Antes de importar una actualización');
  let orden = Math.max(0, ...E.mon.map(m => m.orden || 0));
  const nuevosMon = u.mons.filter(m => !m.local).map(m => ({ ...m.entrante, id: E.mon.some(x => x.id === m.entrante.id) ? uid('m') : m.entrante.id, pass: null, orden: ++orden }));
  const mapNuevo = new Map(u.mons.filter(m => !m.local).map((m, i) => ['nuevo:' + m.entrante.id, nuevosMon[i].id]));
  if (nuevosMon.length) await dbPutMany('monitores', nuevosMon);
  const ids = new Set(E.cam.map(c => c.id));
  const camsPut = [], telsPut = [];
  let nC = 0, mC = 0, nT = 0, mT = 0;
  for (const x of u.cams) {
    if (!x.aplicar) continue;
    const monitorId = mapNuevo.get(x.monId) || x.monId;
    if (x.estado === 'nueva') { camsPut.push({ ...x.entrante, id: ids.has(x.entrante.id) ? uid('c') : x.entrante.id, monitorId }); nC++; }
    else { const upd = { ...x.local }; CAMPOS_CAM.forEach(k => upd[k] = x.entrante[k] ?? null); upd.fotos = fotosDe(x.entrante); upd.foto = upd.fotos[0] || null; upd.modificado = x.entrante.modificado || ahora(); camsPut.push(upd); mC++; }
  }
  const idsT = new Set(E.tel.map(t => t.id));
  for (const x of u.tels) {
    if (!x.aplicar) continue;
    if (x.estado === 'nueva') { telsPut.push({ ...x.entrante, id: idsT.has(x.entrante.id) ? uid('t') : x.entrante.id }); nT++; }
    else { const upd = { ...x.local }; CAMPOS_TEL.forEach(k => { if (x.entrante[k] !== undefined) upd[k] = x.entrante[k]; }); upd.modificado = x.entrante.modificado || ahora(); telsPut.push(upd); mT++; }
  }
  await dbPutMany('camaras', camsPut); await dbPutMany('telefonos', telsPut);
  const notas = await cfgGet('notas', []); const nn = [...new Set([...notas, ...u.notas])]; if (nn.length !== notas.length) await cfgSet('notas', nn);
  await registrar('Actualización importada', `${u.archivo}: ${nC} cámaras nuevas, ${mC} modificadas, ${nT} teléfonos nuevos, ${mT} modificados`);
  E.actualizacion = null; await cargar();
  await avisar('Actualización aplicada', `Cámaras nuevas: ${nC}\nCámaras actualizadas: ${mC}\nTeléfonos nuevos: ${nT}\nTeléfonos actualizados: ${mT}\n\nSe guardó una copia de los datos anteriores en Copias automáticas.`);
  ir('camaras');
}

/* ---------- copias de seguridad ---------- */
async function armarBackup() {
  return { app: 'VISEGUR-MONITOREO', version: APP_VERSION, fecha: ahora(), telefonos: await dbAll('telefonos'), camaras: await dbAll('camaras'), monitores: await dbAll('monitores'), config: (await dbAll('config')).filter(c => ['seguridad', 'logo', 'notas', 'iniciado'].includes(c.id)), papelera: await dbAll('papelera') };
}
async function vBackup() {
  const bs = (await dbAll('backups')).sort((a, b) => b.fecha.localeCompare(a.fecha));
  let persist = null; try { persist = await navigator.storage?.persisted?.(); } catch { }
  return marco('Copia de seguridad', `
  <section class="card"><h3>Generar actualización (ZIP)</h3><p class="nota">Prepara un ZIP con todas las cámaras y sus fotos, teléfonos, ubicaciones, descripciones y observaciones. Sirve como copia de seguridad y para compartir con los demás usuarios por WhatsApp, Bluetooth o correo. No incluye las contraseñas de los monitores.</p>
    <button class="btn" data-accion="descargarBackup">Generar actualización</button></section>
  <section class="card"><h3>Importar actualización (ZIP)</h3><p class="nota">Elegí el ZIP recibido. La app lo verifica, te muestra un resumen y no cambia nada hasta que confirmes. Nunca borra registros existentes y antes guarda una copia de tus datos actuales.</p>
    <div class="fila"><label class="btn" style="margin:0;color:#fff">Importar actualización<input type="file" accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream" hidden id="zipinput"></label></div></section>
  <section class="card"><h3>Restaurar copia anterior (.json)</h3><p class="nota">Para copias descargadas con la versión anterior. Por defecto agrega lo que falta sin reemplazar nada.</p>
    <div class="fila"><label class="btn sec" style="margin:0;color:var(--ink)">Elegir archivo .json<input type="file" accept="application/json,.json" hidden id="restinput"></label></div></section>
  <section class="card"><h3>Copias automáticas en este dispositivo</h3><p class="nota">Se guarda una por día y antes de restaurar o actualizar. Se conservan las últimas 5.</p>
    ${bs.length ? bs.map(b => `<div class="tel"><div class="info"><div>${esc(fFecha(b.fecha))}</div><div class="meta">${esc(b.motivo)} · ${b.datos?.telefonos?.length ?? 0} teléfonos · ${b.datos?.camaras?.length ?? 0} cámaras</div></div><button class="btn sec chico" data-accion="restaurarInterna" data-id="${esc(b.id)}">Restaurar</button></div>`).join('') : '<p class="nota">Todavía no hay copias automáticas.</p>'}
    <button class="btn sec chico" data-accion="backupAhora" style="margin-top:8px">Crear copia automática ahora</button></section>
  <p class="nota">Almacenamiento persistente del navegador: ${persist ? 'activado' : 'no confirmado'}.</p>`);
}
async function restaurar(datos, modo) {
  if (datos?.app !== 'VISEGUR-MONITOREO') throw new Error('El archivo no es una copia de VISEGUR MOBILE.');
  await backupAutomatico('Antes de restaurar una copia');
  let n = { tel: 0, cam: 0, mon: 0 };
  const merge = async (store, arr, k) => {
    const ex = new Set((await dbAll(store)).map(x => x.id));
    const nuevos = (arr || []).filter(x => modo === 'reemplazar' || !ex.has(x.id));
    if (modo === 'reemplazar') { await req(tx(store, 'readwrite').clear()); }
    await dbPutMany(store, modo === 'reemplazar' ? (arr || []) : nuevos); n[k] = modo === 'reemplazar' ? (arr || []).length : nuevos.length;
  };
  await merge('telefonos', datos.telefonos, 'tel');
  await merge('camaras', datos.camaras, 'cam');
  // Monitores y seguridad van juntos: las claves están cifradas con la maestra de la copia.
  const segActual = await cfgGet('seguridad');
  const segCopia = datos.config?.find(c => c.id === 'seguridad')?.valor;
  if (modo === 'reemplazar' || !segActual) {
    await req(tx('monitores', 'readwrite').clear()); await dbPutMany('monitores', datos.monitores || []); n.mon = (datos.monitores || []).length;
    if (segCopia) await cfgSet('seguridad', segCopia);
  } else {
    const ex = new Set(E.mon.map(m => m.id));
    const nuevos = (datos.monitores || []).filter(m => !ex.has(m.id)).map(m => ({ ...m, pass: segCopia?.salt === segActual.salt ? m.pass : null }));
    await dbPutMany('monitores', nuevos); n.mon = nuevos.length;
  }
  for (const k of ['logo', 'notas']) { const v = datos.config?.find(c => c.id === k)?.valor; if (v && (modo === 'reemplazar' || !(await cfgGet(k)))) await cfgSet(k, v); }
  await cfgSet('iniciado', (await cfgGet('iniciado')) || ahora());
  await registrar('Restauración de copia', `Modo ${modo}: ${n.tel} teléfonos, ${n.cam} cámaras, ${n.mon} monitores.`);
  await cargar();
  return n;
}

/* ---------- papelera e historial ---------- */
async function aPapelera(tipo, obj) { await dbPut('papelera', { id: uid('p'), tipo, fecha: ahora(), datos: obj }); }
async function vPapelera() {
  const p = (await dbAll('papelera')).sort((a, b) => b.fecha.localeCompare(a.fecha));
  const desc = x => x.tipo === 'telefono' ? `Teléfono ${x.datos.numero} · ${x.datos.sector}` : x.tipo === 'camara' ? `Cámara ${x.datos.numero} · ${x.datos.sector}` : `Monitor ${x.datos.marca}`;
  return marco('Papelera', p.length ? `<p class="nota">Los registros eliminados quedan acá hasta que los borres definitivamente.</p>${p.map(x => `<div class="card tel"><div class="info"><div>${esc(desc(x))}</div><div class="meta">Eliminado: ${esc(fFecha(x.fecha))}</div></div><div class="fila"><button class="btn chico" data-accion="recuperar" data-id="${esc(x.id)}">Recuperar</button><button class="btn peligro chico" data-accion="borrarDef" data-id="${esc(x.id)}">Borrar definitivo</button></div></div>`).join('')}` : '<div class="vacio">La papelera está vacía.</div>');
}
async function vHistorial() {
  const l = (await dbAll('log')).sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, 200);
  return marco('Historial de cambios', l.length ? `<div class="scroll card"><table><tr><th>Fecha</th><th>Acción</th><th>Detalle</th></tr>${l.map(x => `<tr><td style="white-space:nowrap">${esc(fFecha(x.fecha))}</td><td>${esc(x.accion)}</td><td>${esc(x.detalle)}</td></tr>`).join('')}</table></div>` : '<div class="vacio">Sin cambios registrados.</div>');
}

/* ---------- acciones ---------- */
const ACC = {
  async borrarTel(id) {
    const t = E.tel.find(x => x.id === id); if (!t) return;
    if (!await confirmar('Eliminar teléfono', `¿Eliminar ${t.numero} – ${t.sector}? Podrás recuperarlo desde la Papelera.`, 'Eliminar', true)) return;
    await aPapelera('telefono', t); await dbDel('telefonos', id); await registrar('Teléfono eliminado', `${t.numero} – ${t.sector}`);
    await cargar(); toast('Enviado a la papelera'); ir('telefonos');
  },
  async borrarCam(id) {
    const c = E.cam.find(x => x.id === id); if (!c) return;
    if (!await confirmar('Eliminar cámara', `¿Eliminar ${nomCam(c)} con sus fotos y descripción? Podrás recuperarla desde la Papelera.`, 'Eliminar', true)) return;
    await aPapelera('camara', c); await dbDel('camaras', id); await registrar('Cámara eliminada', nomCam(c));
    await cargar(); toast('Enviada a la papelera'); ir('camaras');
  },
  filtroMon(marca) { E.qcam = marca; render(); },
  atras() { history.length > 1 ? history.back() : ir(''); },
  async pdfCam(id) { const c = E.cam.find(x => x.id === id); toast('Generando PDF…'); await guardarArchivo(`Camara_${monDe(c)?.marca || ''}_${c.numero}.pdf`, new Blob([await pdfCamaras('Ficha de cámara', [c])], { type: 'application/pdf' })); },
  async xlsTel() { await guardarArchivo(`Telefonos_Hospital_${hoyArchivo()}.xlsx`, xlsx('Teléfonos', ['Hospital', 'Planta', 'Número', 'Tipo', 'Sector', 'Sala (color)', 'Descripción', 'Observaciones', 'Pendiente', 'Motivo'], telOrden().map(t => [t.hospital, t.planta, /^\d+$/.test(t.numero) ? +t.numero : t.numero, t.tipo, t.sector, t.color || '', t.descripcion, t.observaciones, t.pendiente ? 'Sí' : 'No', t.motivo]))); },
  async pdfTel() { toast('Generando PDF…'); await guardarArchivo(`Telefonos_Hospital_${hoyArchivo()}.pdf`, new Blob([await pdfTabla('Teléfonos del Hospital', [{ t: 'Hospital', w: .14 }, { t: 'Planta', w: .16 }, { t: 'Número', w: .14 }, { t: 'Sector', w: .36 }, { t: 'Observaciones', w: .2 }], telOrden().map(t => [t.hospital, t.planta, t.numero, t.sector + (t.color ? ' [Sala ' + t.color + ']' : '') + (t.descripcion ? ' - ' + t.descripcion : ''), (t.pendiente ? '[Revisar] ' : '') + (t.observaciones || '')]))], { type: 'application/pdf' })); },
  async xlsCam() { await guardarArchivo(`Camaras_${hoyArchivo()}.xlsx`, xlsx('Cámaras', ENC_CAM, camOrden(E.cam).map(filaCamXls))); },
  async pdfCams() { toast('Generando PDF…'); await guardarArchivo(`Camaras_${hoyArchivo()}.pdf`, new Blob([await pdfCamaras('Inventario de cámaras', camOrden(E.cam))], { type: 'application/pdf' })); },
  async pdfPorMon() { const m = E.mon.find(x => x.id === $('#dmon').value); if (!m) return; toast('Generando PDF…'); await guardarArchivo(`Camaras_${m.marca}.pdf`, new Blob([await pdfCamaras('Cámaras del monitor ' + m.identificacion, camOrden(E.cam.filter(c => c.monitorId === m.id)))], { type: 'application/pdf' })); },
  async xlsPorMon() { const m = E.mon.find(x => x.id === $('#dmon').value); if (!m) return; await guardarArchivo(`Camaras_${m.marca}.xlsx`, xlsx('Cámaras ' + m.marca, ENC_CAM, camOrden(E.cam.filter(c => c.monitorId === m.id)).map(filaCamXls))); },
  async pdfPorSec() { const s = $('#dsec').value; if (!s) return; toast('Generando PDF…'); await guardarArchivo(`Camaras_${s.replace(/\W+/g, '_')}.pdf`, new Blob([await pdfCamaras('Cámaras del sector ' + s, camOrden(E.cam.filter(c => c.sector === s)))], { type: 'application/pdf' })); },
  async xlsPorSec() { const s = $('#dsec').value; if (!s) return; await guardarArchivo(`Camaras_${s.replace(/\W+/g, '_')}.xlsx`, xlsx('Cámaras', ENC_CAM, camOrden(E.cam.filter(c => c.sector === s)).map(filaCamXls))); },
  async descargarBackup() { toast('Preparando ZIP…'); const z = await generarZip(); await guardarArchivo(`VISEGUR_MOBILE_actualizacion_${hoyArchivo()}.zip`, z); await registrar('Actualización ZIP generada', `${E.cam.length} cámaras, ${E.tel.length} teléfonos`); },
  async cancelarActualizacion() { E.actualizacion = null; ir('backup'); },
  async aplicarActualizacion() { await aplicarActualizacion(); },
  async backupAhora() { await backupAutomatico('Copia manual'); toast('Copia creada'); render(); },
  async restaurarInterna(id) {
    const b = await dbGet('backups', id); if (!b) return;
    const modo = await modal(`<h3>Restaurar copia del ${esc(fFecha(b.fecha))}</h3><p>¿Cómo querés restaurar?</p><div class="fila" style="flex-direction:column;align-items:stretch"><button class="btn" data-m="agregar">Agregar lo que falta (no reemplaza nada)</button><button class="btn peligro" data-m="reemplazar">Reemplazar todo por la copia</button><button class="btn sec" data-m="">Cancelar</button></div>`, (m, c) => $$('[data-m]', m).forEach(x => x.onclick = () => c(x.dataset.m)));
    if (!modo) return;
    const n = await restaurar({ app: 'VISEGUR-MONITOREO', ...b.datos, config: b.datos.config || [] }, modo);
    avisar('Copia restaurada', `Teléfonos: ${n.tel}\nCámaras: ${n.cam}\nMonitores: ${n.mon}`); render();
  },
  async recuperar(id) {
    const p = await dbGet('papelera', id); if (!p) return;
    const store = p.tipo === 'telefono' ? 'telefonos' : p.tipo === 'camara' ? 'camaras' : 'monitores';
    if (p.tipo === 'camara' && E.cam.some(c => c.monitorId === p.datos.monitorId && idCam(c.numero) === idCam(p.datos.numero))) return avisar('No se puede recuperar', 'Ya existe otra cámara con ese número en el mismo monitor. Cambiá el número de la existente primero.');
    await dbPut(store, p.datos); await dbDel('papelera', id); await registrar('Recuperado de la papelera', p.tipo); await cargar(); toast('Recuperado'); render();
  },
  async borrarDef(id) { if (!await confirmar('Borrar definitivamente', 'Este registro no se podrá recuperar.', 'Borrar', true)) return; await dbDel('papelera', id); render(); },
  async quitarLogo() { await dbDel('config', 'logo'); E.logo = null; render(); },
  async cancelarImport() { E.importacion = null; render(); },
  async guardarImport() {
    const filas = E.importacion.filas.filter(f => f.incluir && digits(f.numero) && f.sector.trim());
    const ex = new Set(E.tel.map(t => digits(t.numero)));
    inferirColores(E.importacion.filas.filter(f => digits(f.numero)));
    const nuevos = filas.filter(f => !ex.has(digits(f.numero))).map(f => ({ id: uid('t'), tipo: digits(f.numero).length >= 7 ? 'externo' : 'interno', hospital: f.hospital || 'Otro', planta: f.planta, numero: f.numero.trim(), sector: f.sector.trim(), color: f.colorInf || '', descripcion: '', observaciones: '', pendiente: f.estado === 'Revisar', motivo: f.estado === 'Revisar' ? f.nota : '', origen: 'PDF ' + E.importacion.archivos.join(', '), creado: ahora(), modificado: ahora() }));
    await dbPutMany('telefonos', nuevos);
    await registrar('Importación de PDF', `${nuevos.length} teléfonos agregados desde ${E.importacion.archivos.join(', ')}`);
    E.importacion = null; await cargar();
    await avisar('Importación terminada', `Se agregaron ${nuevos.length} teléfonos. ${filas.length - nuevos.length ? (filas.length - nuevos.length) + ' ya existían y no se tocaron.' : ''}`);
    ir('telefonos');
  },
  // claves
  async verClave(id) { tocarSesion(); E.verClaves[id] = !E.verClaves[id]; if (E.verClaves[id]) { const m = E.mon.find(x => x.id === id); registrar('Clave visualizada', m?.marca || '', 'acceso'); } render(); },
  async copiarClave(id) {
    const m = E.mon.find(x => x.id === id); if (!m?.pass) return;
    try { await copiar(await descifrar(E.clave, m.pass)); registrar('Clave copiada', m.marca, 'acceso'); } catch { toast('No se pudo descifrar'); }
  },
  ocultarTodas() { E.verClaves = {}; render(); },
  salirClaves() { cerrarSesion(); registrar('Sesión cerrada', '', 'acceso'); ir(''); },
  async entrarAdmin() {
    const s = await seguridad();
    if (!s.adminHash) {
      const nueva = await modal(`<h3>Crear clave de administrador</h3><p class="nota">Es la clave para modificar contraseñas y monitores. Debe ser distinta de la contraseña maestra.</p><form><label>Clave nueva</label><input type="password" id="na" required minlength="4" autocomplete="new-password"><label>Repetir</label><input type="password" id="nb" required autocomplete="new-password"><div class="fila" style="justify-content:flex-end;margin-top:12px"><button type="button" class="btn sec" data-c>Cancelar</button><button class="btn">Crear</button></div></form>`,
        (m, c) => { $('[data-c]', m).onclick = () => c(null); $('form', m).onsubmit = e => { e.preventDefault(); c([$('#na', m).value, $('#nb', m).value]); }; });
      if (!nueva) return;
      if (nueva[0] !== nueva[1]) return avisar('Revisar', 'Las claves no coinciden.');
      try { const k = await derivar(nueva[0], s.salt); if (await descifrar(k, s.check) === 'VISEGUR-OK') return avisar('Revisar', 'La clave de administrador debe ser distinta de la contraseña maestra.'); } catch { }
      const adminSalt = sal();
      await cfgSet('seguridad', { ...s, adminSalt, adminHash: await hashClave(nueva[0], adminSalt) });
      E.claveAdmin = true; registrar('Clave de administrador creada', '', 'acceso'); ir('claves-admin'); return;
    }
    const v = await pedirClave('Clave de administrador', 'Solo el administrador autorizado puede modificar claves y monitores.'); if (v == null) return;
    if (await hashClave(v, s.adminSalt) !== s.adminHash) { registrar('Clave de administrador incorrecta', '', 'acceso'); return avisar('Clave incorrecta', 'La clave de administrador no es correcta.'); }
    E.claveAdmin = true; registrar('Ingreso de administrador', '', 'acceso'); ir('claves-admin');
  },
  async nuevoMon() {
    const m = { id: uid('m'), marca: 'Nuevo monitor', equipo: '', identificacion: '', usuario: 'monitoreo', pass: null, orden: Math.max(0, ...E.mon.map(x => x.orden || 0)) + 1 };
    await dbPut('monitores', m); await registrar('Monitor agregado', ''); await cargar(); render();
  },
  async borrarMon(id) {
    const m = E.mon.find(x => x.id === id); const n = E.cam.filter(c => c.monitorId === id).length;
    if (n) return avisar('No se puede eliminar', `El monitor ${m.marca} tiene ${n} cámara(s) registradas. Pasalas a otro monitor o eliminalas primero.`);
    if (!await confirmar('Eliminar monitor', `¿Eliminar el monitor ${m.marca} y su clave?`, 'Eliminar', true)) return;
    await aPapelera('monitor', m); await dbDel('monitores', id); await registrar('Monitor eliminado', m.marca, 'acceso'); await cargar(); render();
  }
};

/* ---------- montaje de cada vista ---------- */
function montar(h) {
  const qt = $('#qtel');
  if (qt) {
    qt.oninput = () => { E.qtel = qt.value; $('#restel').innerHTML = listaTel(qt.value, h.endsWith('pendientes')); };
    cfgGet('notas', []).then(n => { const d = $('#notas'); if (d && n.length) d.innerHTML = `<div class="aviso">${n.map(esc).join('<br>')}</div>`; });
  }
  const qc = $('#qcam');
  if (qc) qc.oninput = () => { E.qcam = qc.value; $('#rescam').innerHTML = listaCam(qc.value); };

  const ft = $('#ftel');
  if (ft) ft.onsubmit = async e => {
    e.preventDefault();
    const id = ft.dataset.id, fd = Object.fromEntries(new FormData(ft));
    const previo = E.tel.find(t => t.id === id);
    const t = { ...(previo || { id: uid('t'), creado: ahora(), origen: 'Carga manual' }), tipo: fd.tipo, numero: fd.numero.trim(), sector: fd.sector.trim(), hospital: fd.hospital, planta: fd.planta.trim(), descripcion: fd.descripcion.trim(), observaciones: fd.observaciones.trim(), pendiente: !!fd.pendiente, color: fd.color || '', modificado: ahora() };
    if (!t.pendiente) t.motivo = '';
    const dup = E.tel.find(x => x.id !== t.id && digits(x.numero) === digits(t.numero));
    if (dup && !await confirmar('Número duplicado', `El número ${t.numero} ya está registrado para “${dup.sector}”. ¿Guardar igual?`, 'Guardar igual')) return;
    await dbPut('telefonos', t); await registrar(previo ? 'Teléfono modificado' : 'Teléfono agregado', `${t.numero} – ${t.sector}`);
    await cargar(); toast('Guardado'); history.back();
  };

  const car = $('.carrusel');
  if (car) {
    const ct = $('#carcont'), tiras = $$('.tira');
    car.onscroll = () => {
      const i = Math.round(car.scrollLeft / Math.max(1, car.clientWidth));
      if (ct) ct.textContent = `${i + 1} / ${tiras.length}`;
      tiras.forEach((t, k) => { t.classList.toggle('act', k === i); if (k === i) t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
    };
  }

  const fc = $('#fcam');
  if (fc) {
    pintarFotos();
    $$('[data-foto]', fc).forEach(inp => inp.onchange = async () => {
      const files = [...inp.files]; inp.value = ''; if (!files.length) return;
      const libres = MAX_FOTOS - E.fotosTemp.length;
      if (libres <= 0) return avisar('Fotos', `Cada cámara admite hasta ${MAX_FOTOS} fotos. Quitá alguna para agregar otra.`);
      let errores = 0;
      for (const f of files.slice(0, libres)) { try { E.fotosTemp.push(await comprimirFoto(f)); } catch { errores++; } pintarFotos(); }
      const sobran = Math.max(0, files.length - libres);
      if (sobran || errores) avisar('Fotos', [sobran ? `Se agregaron ${libres} fotos: el máximo por cámara es ${MAX_FOTOS}.` : '', errores ? `${errores} imagen(es) no se pudieron leer.` : ''].filter(Boolean).join('\n'));
      else toast(files.length > 1 ? `${files.length} fotos agregadas` : 'Foto agregada');
    });
    fc.onsubmit = async e => {
      e.preventDefault();
      const id = fc.dataset.id, fd = Object.fromEntries(new FormData(fc));
      const previo = E.cam.find(c => c.id === id);
      const c = { ...(previo || { id: uid('c'), creado: ahora() }), monitorId: fd.monitorId, numero: idCam(fd.numero), sector: fd.sector.trim(), ubicacion: fd.ubicacion.trim(), modelo: fd.modelo.trim(), estado: fd.estado, descripcion: fd.descripcion.trim(), conecta: fd.conecta.trim(), referencias: fd.referencias.trim(), observaciones: fd.observaciones.trim(), fotos: [...E.fotosTemp], foto: E.fotosTemp[0] || null, modificado: ahora() };
      const dup = E.cam.find(x => x.id !== c.id && x.monitorId === c.monitorId && idCam(x.numero) === idCam(c.numero));
      if (dup) return avisar('Cámara repetida', `Ya existe la cámara ${c.numero} en el monitor ${monDe(c)?.marca}. Cada monitor tiene su propia numeración: revisá el número o el monitor.`);
      try { await dbPut('camaras', c); } catch (err) { return avisar('No se pudo guardar', 'Puede faltar espacio en el dispositivo. ' + err.message); }
      await registrar(previo ? 'Cámara modificada' : 'Cámara registrada', nomCam(c) + (previo && fotosDe(previo).join('|') !== c.fotos.join('|') ? ' (fotos actualizadas)' : ''));
      await cargar(); toast('Guardado'); location.replace('#camara-' + c.id);
    };
  }

  const fs = $('#fsetup');
  if (fs) fs.onsubmit = async e => {
    e.preventDefault();
    const [a, b, c, d] = ['#s1', '#s2', '#s3', '#s4'].map(s => $(s).value);
    if (a !== b) return avisar('Revisar', 'Las contraseñas maestras no coinciden.');
    if (c !== d) return avisar('Revisar', 'Las claves de administrador no coinciden.');
    if (a === c) return avisar('Revisar', 'La clave de administrador debe ser distinta de la contraseña maestra.');
    const salt = sal(), adminSalt = sal();
    const key = await derivar(a, salt);
    await cfgSet('seguridad', { salt, check: await cifrar(key, 'VISEGUR-OK'), adminSalt, adminHash: await hashClave(c, adminSalt), intentos: 0, bloqueoHasta: 0 });
    await registrar('Configuración de claves creada', '', 'acceso');
    E.clave = key; E.claveAdmin = true; tocarSesion(); toast('Configuración guardada. Ahora cargá las contraseñas de los monitores.'); ir('claves-admin');
  };
  const fm = $('#fmaestra');
  if (fm) fm.onsubmit = async e => {
    e.preventDefault();
    const s = await seguridad(), v = $('#pm').value, btn = $('button', fm); btn.disabled = true; btn.textContent = 'Verificando…';
    let key = null;
    try { key = await derivar(v, s.salt); if (await descifrar(key, s.check) !== 'VISEGUR-OK') key = null; } catch { key = null; }
    if (!key) {
      s.intentos = (s.intentos || 0) + 1;
      if (s.intentos >= MAX_INTENTOS) { s.bloqueoHasta = Date.now() + BLOQUEO_MS; s.intentos = 0; await registrar('Acceso bloqueado', `${MAX_INTENTOS} intentos incorrectos`, 'acceso'); }
      else await registrar('Contraseña maestra incorrecta', '', 'acceso');
      await cfgSet('seguridad', s); toast('Contraseña incorrecta'); render(); return;
    }
    s.intentos = 0; s.bloqueoHasta = 0; await cfgSet('seguridad', s);
    E.clave = key; tocarSesion(); await registrar('Ingreso a claves de monitores', '', 'acceso'); render();
  };
  $$('form[data-mon]').forEach(f => f.onsubmit = async e => {
    e.preventDefault();
    const m = { ...E.mon.find(x => x.id === f.dataset.mon) }, fd = Object.fromEntries(new FormData(f));
    Object.assign(m, { marca: fd.marca.trim(), equipo: fd.equipo.trim(), identificacion: fd.identificacion.trim() || fd.marca.trim(), usuario: fd.usuario.trim() });
    if (fd.pass) m.pass = await cifrar(E.clave, fd.pass);
    await dbPut('monitores', m); await registrar('Monitor modificado', m.marca + (fd.pass ? ' (contraseña cambiada)' : ''), 'acceso'); await cargar(); toast('Monitor guardado'); render();
  });
  const fcm = $('#fcambiomaestra');
  if (fcm) fcm.onsubmit = async e => {
    e.preventDefault(); const a = fcm.a.value, b = fcm.b.value;
    if (a !== b) return avisar('Revisar', 'Las contraseñas no coinciden.');
    const s = await seguridad();
    if (s.adminHash && await hashClave(a, s.adminSalt) === s.adminHash) return avisar('Revisar', 'La contraseña maestra debe ser distinta de la clave de administrador.');
    await backupAutomatico('Antes de cambiar la contraseña maestra');
    const salt = sal(), key = await derivar(a, salt);
    const mons = [];
    for (const m of E.mon) mons.push({ ...m, pass: m.pass ? await cifrar(key, await descifrar(E.clave, m.pass)) : null });
    await dbPutMany('monitores', mons);
    await cfgSet('seguridad', { ...s, salt, check: await cifrar(key, 'VISEGUR-OK') });
    E.clave = key; await registrar('Contraseña maestra cambiada', '', 'acceso'); await cargar(); avisar('Listo', 'La contraseña maestra fue cambiada. Las claves de los monitores se volvieron a cifrar.'); render();
  };
  const fca = $('#fcambioadmin');
  if (fca) fca.onsubmit = async e => {
    e.preventDefault(); const a = fca.a.value, b = fca.b.value;
    if (a !== b) return avisar('Revisar', 'Las claves no coinciden.');
    const s = await seguridad(), adminSalt = sal();
    await cfgSet('seguridad', { ...s, adminSalt, adminHash: await hashClave(a, adminSalt) });
    await registrar('Clave de administrador cambiada', '', 'acceso'); avisar('Listo', 'La clave de administrador fue cambiada.'); fca.reset();
  };

  const li = $('#logoinput');
  if (li) li.onchange = async () => {
    const f = li.files[0]; if (!f) return;
    const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
    let logo = data;
    if (!/^data:image\/(png|jpe?g)/.test(data)) logo = await comprimirFoto(f);
    await cfgSet('logo', logo); E.logo = logo; await registrar('Logo actualizado'); toast('Logo guardado'); render();
  };

  const pi = $('#pdfinput');
  if (pi) pi.onchange = async () => {
    const files = [...pi.files]; pi.value = ''; if (!files.length) return;
    const est = $('#estadoimp'); est.textContent = 'Leyendo PDF…';
    try {
      let filas = [], escaneados = [];
      for (const f of files) { const r = await leerPDF(f); filas = filas.concat(r.filas); if (r.escaneado) escaneados.push(f.name); }
      if (escaneados.length && !filas.length) return avisar('PDF escaneado', `“${escaneados.join(', ')}” no tiene texto digital (parece una foto o escaneo). Esta versión no incluye reconocimiento de texto (OCR) sin internet. Podés cargar los números a mano desde “Agregar teléfono”. No se inventó ni guardó ningún dato.`).then(render);
      E.importacion = { archivos: files.map(f => f.name), filas: clasificar(filas) };
      render();
      if (escaneados.length) avisar('Atención', `Algunas páginas de ${escaneados.join(', ')} parecen escaneadas y no se pudieron leer.`);
    } catch (e) { console.error(e); est.textContent = ''; avisar('No se pudo leer el PDF', e.message); }
  };
  const ti = $('#tablaimp');
  if (ti) ti.oninput = e => {
    const tr = e.target.closest('tr[data-i]'); if (!tr) return;
    const f = E.importacion.filas[+tr.dataset.i], k = e.target.dataset.k;
    f[k] = k === 'incluir' ? e.target.checked : e.target.value;
    if (k === 'incluir') { const n = E.importacion.filas.filter(x => x.incluir).length; $('[data-accion=guardarImport]').textContent = `Importar ${n} registro${n === 1 ? '' : 's'}`; }
  };

  const zi = $('#zipinput');
  if (zi) zi.onchange = async () => {
    const f = zi.files[0]; zi.value = ''; if (!f) return;
    toast('Verificando archivo…');
    try { E.actualizacion = analizarActualizacion(await leerZipActualizacion(f), f.name); ir('actualizacion'); }
    catch (e) { console.warn(e); avisar('Archivo rechazado', (e.message || 'El archivo no es válido.') + '\n\nNo se modificó ningún dato.'); }
  };
  const ri = $('#restinput');
  if (ri) ri.onchange = async () => {
    const f = ri.files[0]; ri.value = ''; if (!f) return;
    let datos; try { datos = JSON.parse(await f.text()); } catch { return avisar('Archivo inválido', 'No es un archivo de copia válido.'); }
    const modo = await modal(`<h3>Restaurar “${esc(f.name)}”</h3><p class="nota">${datos.telefonos?.length ?? 0} teléfonos · ${datos.camaras?.length ?? 0} cámaras · ${datos.monitores?.length ?? 0} monitores · ${esc(fFecha(datos.fecha))}</p><div class="fila" style="flex-direction:column;align-items:stretch"><button class="btn" data-m="agregar">Agregar lo que falta (no reemplaza nada)</button><button class="btn peligro" data-m="reemplazar">Reemplazar todo por la copia</button><button class="btn sec" data-m="">Cancelar</button></div>`, (m, c) => $$('[data-m]', m).forEach(x => x.onclick = () => c(x.dataset.m)));
    if (!modo) return;
    if (modo === 'reemplazar' && !await confirmar('Confirmar reemplazo', 'Se reemplazarán todos los datos actuales por los de la copia. Antes se guarda una copia automática.', 'Reemplazar', true)) return;
    try { const n = await restaurar(datos, modo); await avisar('Copia restaurada', `Teléfonos: ${n.tel}\nCámaras: ${n.cam}\nMonitores: ${n.mon}`); render(); } catch (e) { avisar('No se pudo restaurar', e.message); }
  };
}

/* ---------- arranque ---------- */
(async () => {
  aplicarModo();
  try {
    idb = await abrirDB();
    try { await navigator.storage?.persist?.(); } catch { }
    await primerUso();
    await aplicarClavesSeed();
    await migrarColores();
    await cargar();
    try { const r = await fetch('logo.png'); if (r.ok) E.logoDef = await new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); r.blob().then(b => fr.readAsDataURL(b)); }); } catch { }
    const m = await cfgGet('modo'); if (m) { try { if (!localStorage.getItem('modo')) { localStorage.setItem('modo', m); aplicarModo(); } } catch { } }
    E.act = await verificarActivacion();
    backupAutomatico();
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<main class="wrap"><div class="aviso">No se pudo abrir el almacenamiento del dispositivo: ${esc(e.message)}</div></main>`;
    return;
  }
  ajustarBarraEstado();
  render();
  window.__vm = { E, leerPDF, clasificar, xlsx, pdfTabla, pdfCamaras, armarBackup, restaurar, generarZip };
})();
}
