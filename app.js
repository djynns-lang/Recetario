'use strict';

/* ---------- Configuración ---------- */
const API = 'https://generativelanguage.googleapis.com';
const DEFAULT_MODEL = 'gemini-2.5-flash';
const INLINE_LIMIT = 15 * 1024 * 1024; // vídeos más grandes van por la File API
const LS = { key: 'rc_key', model: 'rc_model', recipes: 'rc_recetas', iosHint: 'rc_ios_hint', shop: 'rc_compra' };

const $ = (s) => document.querySelector(s);
const settings = {
  get key() { return localStorage.getItem(LS.key) || ''; },
  set key(v) { localStorage.setItem(LS.key, v.trim()); },
  get model() { return localStorage.getItem(LS.model) || DEFAULT_MODEL; },
  set model(v) { localStorage.setItem(LS.model, v.trim() || DEFAULT_MODEL); },
};

const PROMPT = `Eres un asistente culinario experto. Analiza el contenido proporcionado (imagen del vídeo, lo que se dice en el audio, el texto que aparece en pantalla y cualquier descripción) y extrae la receta completa.

Responde ÚNICAMENTE con un objeto JSON válido, sin texto adicional ni bloques de código, con esta forma exacta:
{
  "es_receta": true,
  "motivo": "",
  "titulo": "Nombre del plato",
  "descripcion": "Una o dos frases sobre el plato",
  "porciones": "4 personas",
  "tiempo_total": "45 min",
  "dificultad": "Fácil | Media | Difícil",
  "ingredientes": [
    { "grupo": "", "items": [ { "cantidad": "200 g", "ingrediente": "harina de trigo", "nota": "tamizada" } ] }
  ],
  "pasos": ["Paso 1 detallado", "Paso 2 detallado"],
  "consejos": ["Consejo útil"]
}

Reglas:
- Escribe todo en español, aunque el vídeo esté en otro idioma. Usa unidades métricas; si el vídeo usa tazas u onzas, conviértelas e indica la original entre paréntesis.
- Si una cantidad no se dice pero se puede estimar por lo que se ve, ponla seguida de "(aprox.)". Si no se puede estimar, deja "cantidad" vacío o pon "al gusto".
- Usa "grupo" solo si la receta tiene partes distintas (por ejemplo "Masa", "Relleno"); si no, déjalo vacío y usa un solo grupo.
- Los pasos deben ser claros, en orden, e incluir temperaturas y tiempos cuando aparezcan.
- "porciones" debe empezar por un número ("4 personas", "12 galletas"). Si no se dice, estímalo por las cantidades.
- En "cantidad" pon primero el número y después la unidad ("200 g", "1/2 cucharadita", "2 dientes"), para poder ajustar las raciones.
- Deja vacíos los campos que no puedas determinar ("" o []).
- Si el contenido no contiene una receta o no puedes acceder a él, devuelve "es_receta": false y explica el motivo en "motivo".`;

/* ---------- Estado ---------- */
let current = null;        // receta mostrada
let currentSavedId = null; // id si viene de "Mis recetas"
let selectedFile = null;

/* ---------- Utilidades ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 2200);
}

function youtubeUrl(url) {
  const m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/i);
  return m ? `https://www.youtube.com/watch?v=${m[1]}` : null;
}

const isAndroid = /android/i.test(navigator.userAgent);

const SOCIAL = [
  {
    name: 'Instagram',
    test: /(^|\.)instagram\.com$/i,
    steps: [
      'En Instagram, abre el reel y pulsa el <strong>avión de papel</strong> (Compartir).',
      'Pulsa <strong>Descargar</strong>. Si no aparece, usa la <strong>grabación de pantalla</strong> del móvil mientras se reproduce.',
    ],
  },
  {
    name: 'TikTok',
    test: /(^|\.)tiktok\.com$/i,
    steps: [
      'En TikTok, abre el vídeo y pulsa <strong>Compartir</strong> (la flecha).',
      'Pulsa <strong>Guardar vídeo</strong>. Si no aparece, usa la <strong>grabación de pantalla</strong>.',
    ],
  },
  {
    name: 'Facebook',
    test: /(^|\.)(facebook\.com|fb\.watch)$/i,
    steps: [
      'En Facebook, abre el vídeo y pulsa los <strong>tres puntos</strong>.',
      'Pulsa <strong>Guardar en el dispositivo</strong> si aparece, o usa la <strong>grabación de pantalla</strong>.',
    ],
  },
];

function socialNetwork(url) {
  try { const h = new URL(url).hostname; return SOCIAL.find((s) => s.test.test(h)) || null; } catch { return null; }
}

function firstUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s]+/i);
  return m ? m[0] : '';
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(new Error('No se pudo leer el vídeo.'));
    r.readAsDataURL(file);
  });
}

function parseJson(text) {
  let t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  return JSON.parse(t);
}

/* ---------- Gemini ---------- */
async function apiError(res) {
  let msg = `Error ${res.status}`;
  try { const d = await res.json(); if (d.error?.message) msg = d.error.message; } catch { /* sin cuerpo */ }
  if (res.status === 400 && /API key/i.test(msg)) msg = 'La clave de API no es válida. Revísala en Ajustes.';
  if (res.status === 403) msg = 'La clave de API no tiene permiso. Revísala en Ajustes.';
  if (res.status === 429) msg = 'Has superado el límite de uso de Gemini. Espera un poco y vuelve a intentarlo.';
  return new Error(msg);
}

async function generate(parts, { tools } = {}) {
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.2 },
  };
  if (tools) body.tools = tools;
  else body.generationConfig.responseMimeType = 'application/json';

  const res = await fetch(`${API}/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.key },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await apiError(res);
  const data = await res.json();
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts || []).map((p) => p.text || '').join('');
  if (!text) {
    const why = data.promptFeedback?.blockReason || cand?.finishReason || 'sin respuesta';
    throw new Error(`Gemini no devolvió resultado (${why}).`);
  }
  return parseJson(text);
}

async function uploadVideo(file, onStatus) {
  const mime = file.type || 'video/mp4';
  onStatus('Subiendo el vídeo…');
  const start = await fetch(`${API}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': settings.key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(file.size),
      'X-Goog-Upload-Header-Content-Type': mime,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: file.name || 'video' } }),
  });
  if (!start.ok) throw await apiError(start);
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('No se pudo iniciar la subida del vídeo. Prueba con un vídeo de menos de 15 MB.');

  const up = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body: file,
  });
  if (!up.ok) throw await apiError(up);
  let info = (await up.json()).file;

  onStatus('Gemini está procesando el vídeo…');
  const deadline = Date.now() + 3 * 60 * 1000;
  while (info.state === 'PROCESSING') {
    if (Date.now() > deadline) throw new Error('El vídeo tarda demasiado en procesarse. Prueba con uno más corto.');
    await new Promise((r) => setTimeout(r, 3000));
    const r = await fetch(`${API}/v1beta/${info.name}`, { headers: { 'x-goog-api-key': settings.key } });
    if (!r.ok) throw await apiError(r);
    info = await r.json();
  }
  if (info.state !== 'ACTIVE') throw new Error('Gemini no pudo procesar el vídeo.');
  return { file_data: { file_uri: info.uri, mime_type: info.mimeType || mime } };
}

async function extractRecipe({ url, file, text }, onStatus) {
  const extra = text ? `\n\nTexto adicional proporcionado por el usuario (descripción o transcripción):\n${text}` : '';

  if (file) {
    let part;
    if (file.size <= INLINE_LIMIT) {
      onStatus('Preparando el vídeo…');
      part = { inline_data: { mime_type: file.type || 'video/mp4', data: await fileToBase64(file) } };
    } else {
      part = await uploadVideo(file, onStatus);
    }
    onStatus('Viendo el vídeo y escribiendo la receta…');
    return generate([part, { text: PROMPT + extra }]);
  }

  const yt = youtubeUrl(url);
  if (yt) {
    onStatus('Viendo el vídeo de YouTube y escribiendo la receta…');
    return generate([{ file_data: { file_uri: yt } }, { text: PROMPT + extra }]);
  }

  if (url) {
    // Otras webs: Gemini no puede descargar el vídeo, pero sí leer la página (descripción, texto).
    onStatus('Leyendo la página del vídeo…');
    return generate(
      [{ text: `${PROMPT}\n\nLee esta página y usa su contenido (título, descripción, comentarios del autor) para extraer la receta: ${url}${extra}` }],
      { tools: [{ url_context: {} }] },
    );
  }

  onStatus('Escribiendo la receta…');
  return generate([{ text: PROMPT + extra }]);
}

/* ---------- Raciones: escalar cantidades ---------- */
let servings = null; // raciones elegidas para la receta mostrada

const FRAC = { '¼': 1 / 4, '½': 1 / 2, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 1 / 8 };
const NUM = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?\s?[¼½¾⅓⅔⅛]?|[¼½¾⅓⅔⅛])`;
const QTY_RE = new RegExp(`^\\s*(${NUM})(?:\\s*[-–a]\\s*(${NUM}))?(?=\\s|$|[a-zA-Z(])`);

function baseServings(r) {
  const m = String(r?.porciones || '').match(/\d+(?:[.,]\d+)?/);
  const n = m ? parseFloat(m[0].replace(',', '.')) : NaN;
  return n > 0 ? n : null;
}
const factor = () => (servings && baseServings(current) ? servings / baseServings(current) : 1);

function toNum(t) {
  t = t.trim();
  let m;
  if ((m = t.match(/^(\d+)\s+(\d+)\/(\d+)$/))) return +m[1] + m[2] / m[3];
  if ((m = t.match(/^(\d+)\/(\d+)$/))) return m[1] / m[2];
  m = t.match(/^(\d+(?:[.,]\d+)?)?\s?([¼½¾⅓⅔⅛])?$/);
  return m ? (m[1] ? parseFloat(m[1].replace(',', '.')) : 0) + (m[2] ? FRAC[m[2]] : 0) : NaN;
}

function fmtQty(n, unit) {
  const dec = (x, d) => String(+x.toFixed(d)).replace('.', ',');
  if (/^(g|gr|gramos?|ml|mililitros?)\b/i.test(unit)) {
    return dec(n >= 100 ? Math.round(n / 5) * 5 : n >= 10 ? Math.round(n) : n, 1);
  }
  if (/^(kg|kilos?|l|litros?|cl|dl)\b/i.test(unit)) return dec(n, 2);
  if (n >= 10) return String(Math.round(n));
  // Piezas, cucharadas, tazas…: al cuarto más cercano, con fracciones
  const q = Math.round(n * 4) / 4 || 0.25;
  const whole = Math.floor(q);
  const frac = { 0.25: '¼', 0.5: '½', 0.75: '¾' }[q - whole] || '';
  return whole ? `${whole}${frac ? ` ${frac}` : ''}` : frac;
}

function scaleQty(cant, f = factor()) {
  if (!cant || f === 1) return cant || '';
  const m = cant.match(QTY_RE);
  if (!m) return cant; // "al gusto", "un chorrito"…
  let unit = cant.slice(m[0].length).trim();
  let a = toNum(m[1]) * f;
  let b = m[2] ? toNum(m[2]) * f : NaN;
  if (Number.isNaN(a)) return cant;
  // 1000 g → 1 kg, 1000 ml → 1 l
  const big = unit.match(/^(g|gr|gramos?|ml|mililitros?)\b/i);
  if (big && Math.max(a, b || 0) >= 1000) {
    const kilo = /^g/i.test(big[1]) ? 'kg' : 'l';
    a /= 1000; b /= 1000;
    unit = kilo + unit.slice(big[0].length);
  }
  const range = Number.isNaN(b) ? '' : `–${fmtQty(b, unit)}`;
  return `${fmtQty(a, unit)}${range}${unit ? ` ${unit}` : ''}`;
}

// Texto de un ingrediente con la cantidad ya ajustada ("sal (al gusto)" en vez de "al gusto sal").
function ingredientParts(i) {
  const cant = (i.cantidad || '').trim();
  if (/^al gusto$/i.test(cant)) return { qty: '', name: `${i.ingrediente} (al gusto)` };
  return { qty: scaleQty(cant), name: i.ingrediente || '' };
}

function servingsLabel(r) {
  const base = baseServings(r);
  if (!base || !servings || servings === base) return r.porciones || '';
  const word = String(r.porciones).replace(/^\D*\d+(?:[.,]\d+)?\s*/, '').trim() || 'raciones';
  return `${servings} ${word}`;
}

/* ---------- Render ---------- */
function recipeHtml(r) {
  const icon = (id) => `<svg class="ic"><use href="#i-${id}"/></svg>`;
  const base = baseServings(r);
  const people = base
    ? `<div class="servings">${icon('users')}<small>Raciones</small>
        <span class="stepper">
          <button type="button" data-step="-1" aria-label="Menos raciones" ${servings <= 1 ? 'disabled' : ''}>−</button>
          <strong id="srv-num">${servings}</strong>
          <button type="button" data-step="1" aria-label="Más raciones" ${servings >= 50 ? 'disabled' : ''}>+</button>
        </span></div>`
    : r.porciones && `<div>${icon('users')}<small>Raciones</small><strong>${esc(r.porciones)}</strong></div>`;
  const chips = [
    people,
    r.tiempo_total && `<div>${icon('clock')}<small>Tiempo</small><strong>${esc(r.tiempo_total)}</strong></div>`,
    r.dificultad && `<div>${icon('level')}<small>Dificultad</small><strong>${esc(r.dificultad)}</strong></div>`,
  ].filter(Boolean).join('');

  const scaled = base && servings !== base;
  const scaledNote = scaled
    ? `<p class="scaled-note">Cantidades para ${esc(servingsLabel(r))} (la receta original es para ${esc(r.porciones)}). <button type="button" class="link-btn" data-reset>Restablecer</button></p>`
    : '';

  const groups = (r.ingredientes || []).map((g) => {
    const items = (g.items || []).map((i) => {
      const { qty, name } = ingredientParts(i);
      return `
      <li><span>${qty ? `<span class="qty${scaled ? ' changed' : ''}">${esc(qty)}</span> ` : ''}${esc(name)}${i.nota ? ` <span class="note">(${esc(i.nota)})</span>` : ''}</span></li>`;
    }).join('');
    return `${g.grupo ? `<h4>${esc(g.grupo)}</h4>` : ''}<ul class="ingredients">${items}</ul>`;
  }).join('');

  const steps = (r.pasos || []).map((p) => `<li>${esc(p)}</li>`).join('');
  const tips = (r.consejos || []).filter(Boolean).map((p) => `<li>${esc(p)}</li>`).join('');
  const src = r.fuente && /^https?:/i.test(r.fuente)
    ? `<a class="source" href="${esc(r.fuente)}" target="_blank" rel="noopener">${icon('link')}Ver vídeo original</a>`
    : (r.fuente ? `<span class="source note">Fuente: ${esc(r.fuente)}</span>` : '');

  return `
    <h2>${esc(r.titulo || 'Receta')}</h2>
    ${r.descripcion ? `<p class="desc">${esc(r.descripcion)}</p>` : ''}
    ${chips ? `<div class="meta">${chips}</div>` : ''}
    ${src}
    ${groups ? `<h3>Ingredientes</h3>${scaledNote}${groups}` : ''}
    ${steps ? `<h3>Preparación</h3>${scaled ? '<p class="scaled-note">Las cantidades que aparecen dentro de los pasos son las de la receta original.</p>' : ''}<ol class="steps">${steps}</ol>` : ''}
    ${tips ? `<h3>Consejos</h3><ul class="tips">${tips}</ul>` : ''}`;
}

function recipeText(r) {
  const lines = [r.titulo || 'Receta'];
  if (r.descripcion) lines.push(r.descripcion);
  const meta = [servingsLabel(r), r.tiempo_total, r.dificultad].filter(Boolean).join(' · ');
  if (meta) lines.push(meta);
  lines.push('', 'INGREDIENTES');
  for (const g of r.ingredientes || []) {
    if (g.grupo) lines.push(`${g.grupo}:`);
    for (const i of g.items || []) {
      const { qty, name } = ingredientParts(i);
      lines.push(`• ${[qty, name].filter(Boolean).join(' ')}${i.nota ? ` (${i.nota})` : ''}`);
    }
  }
  lines.push('', 'PREPARACIÓN');
  (r.pasos || []).forEach((p, n) => lines.push(`${n + 1}. ${p}`));
  if (r.consejos?.length) { lines.push('', 'CONSEJOS'); r.consejos.forEach((c) => lines.push(`• ${c}`)); }
  if (r.fuente) lines.push('', `Vídeo: ${r.fuente}`);
  return lines.join('\n');
}

function renderRecipe() {
  // Conserva los ingredientes marcados al recalcular.
  const done = [...document.querySelectorAll('#recipe .ingredients li')].map((li) => li.classList.contains('done'));
  $('#recipe').innerHTML = recipeHtml(current);
  document.querySelectorAll('#recipe .ingredients li').forEach((li, n) => li.classList.toggle('done', !!done[n]));
}

function showRecipe(r, savedId = null) {
  current = r;
  currentSavedId = savedId;
  servings = baseServings(r);
  $('#recipe').innerHTML = recipeHtml(r);
  $('#btn-save').hidden = !!savedId;
  $('#btn-delete').hidden = !savedId;
  showView('view-recipe');
  window.scrollTo(0, 0);
}

/* ---------- Recetas guardadas ---------- */
const loadRecipes = () => { try { return JSON.parse(localStorage.getItem(LS.recipes)) || []; } catch { return []; } };
const storeRecipes = (list) => localStorage.setItem(LS.recipes, JSON.stringify(list));

function renderSaved() {
  const q = $('#in-search').value.trim().toLowerCase();
  const list = loadRecipes().filter((r) => !q || JSON.stringify([r.titulo, r.ingredientes]).toLowerCase().includes(q));
  $('#saved-list').innerHTML = list.map((r) => `
    <li data-id="${esc(r.id)}">
      <strong>${esc(r.titulo || 'Receta')}</strong>
      <small>${[r.tiempo_total, r.porciones].filter(Boolean).map(esc).join(' · ')}${r.tiempo_total || r.porciones ? ' · ' : ''}${new Date(r.guardada).toLocaleDateString('es')}</small>
    </li>`).join('');
  $('#saved-empty').hidden = list.length > 0 || !!q;
}

/* ---------- Navegación ---------- */
function showView(id) {
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== id; });
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.view === id || (id === 'view-recipe' && t.dataset.view === (currentSavedId ? 'view-saved' : 'view-new')));
  });
  if (id === 'view-saved') renderSaved();
  if (id === 'view-shop') renderShop();
}

function updateKeyHint() { $('#key-hint').hidden = !!settings.key; }

/* ---------- Tema: automático, claro u oscuro ---------- */
const THEME_KEY = 'rc_theme'; // el <head> lo lee también, para no parpadear al abrir
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
const themePref = () => localStorage.getItem(THEME_KEY) || 'auto';

function applyTheme(pref = themePref()) {
  const root = document.documentElement;
  if (pref === 'light' || pref === 'dark') root.dataset.theme = pref;
  else delete root.dataset.theme;
  const dark = pref === 'dark' || (pref !== 'light' && darkMQ.matches);
  $('meta[name="theme-color"]').content = dark ? '#0f0e0d' : '#faf9f7';
  return dark;
}
function setTheme(pref) {
  localStorage.setItem(THEME_KEY, pref);
  applyTheme(pref);
}
darkMQ.addEventListener('change', () => applyTheme());
$('#btn-theme').addEventListener('click', () => {
  const isDark = applyTheme();
  setTheme(isDark ? 'light' : 'dark');
});

function openSettings() {
  $('#in-key').value = settings.key;
  $('#in-model').value = settings.model;
  const pref = themePref();
  document.querySelectorAll('input[name="theme"]').forEach((r) => { r.checked = r.value === pref; });
  $('#dlg-settings').showModal();
}
// Vista previa del tema al elegirlo; si se cancela, se vuelve al guardado.
document.querySelectorAll('input[name="theme"]').forEach((r) => r.addEventListener('change', () => applyTheme(r.value)));

/* ---------- Eventos ---------- */
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));
$('#btn-settings').addEventListener('click', openSettings);
$('#btn-key-hint').addEventListener('click', openSettings);
$('#dlg-settings').addEventListener('close', () => {
  if ($('#dlg-settings').returnValue !== 'save') { applyTheme(); return; }
  setTheme(document.querySelector('input[name="theme"]:checked')?.value || 'auto');
  settings.key = $('#in-key').value;
  settings.model = $('#in-model').value;
  updateKeyHint();
  toast('Ajustes guardados');
});

/* ---------- Vídeo seleccionado y guía para redes sociales ---------- */
function setFile(file) {
  selectedFile = file || null;
  const label = $('#file-label');
  const drop = label.closest('.file-drop');
  if (selectedFile) {
    label.textContent = `${selectedFile.name} (${(selectedFile.size / 1048576).toFixed(1)} MB)`;
    drop.classList.add('has-file');
  } else {
    $('#in-file').value = '';
    label.textContent = 'Subir un vídeo';
    drop.classList.remove('has-file');
  }
  updateGuide();
}

function updateGuide() {
  const url = $('#in-url').value.trim();
  const net = socialNetwork(url);
  const guide = $('#guide');
  guide.hidden = !net;
  guide.classList.toggle('ok', !!(net && selectedFile));
  $('#divider-text').textContent = net && !selectedFile ? 'sube aquí el vídeo' : 'o';
  if (!net) return;

  if (selectedFile) {
    $('#guide-title').textContent = 'Listo: vídeo cargado';
    $('#guide-why').textContent = `Se usará el vídeo y se guardará el enlace de ${net.name} como fuente.`;
    $('#guide-steps').innerHTML = '';
    return;
  }
  $('#guide-title').textContent = `Los enlaces de ${net.name} necesitan el vídeo`;
  $('#guide-why').textContent = `${net.name} no deja ver sus vídeos sin iniciar sesión, así que hay que descargarlo primero.`;
  const finish = isAndroid
    ? 'En la galería, comparte el vídeo y elige <strong>Recetario</strong>. O pulsa «Subir un vídeo» aquí abajo.'
    : 'Vuelve aquí y pulsa <strong>«Subir un vídeo»</strong> aquí abajo.';
  $('#guide-steps').innerHTML = net.steps.map((s) => `<li>${s}</li>`).join('') + `<li>${finish}</li>`;
}

$('#in-file').addEventListener('change', (e) => setFile(e.target.files[0]));
$('#in-url').addEventListener('input', () => {
  // Un enlace nuevo de YouTube u otra web sustituye al vídeo subido; uno de red social lo acompaña.
  if (selectedFile && $('#in-url').value && !socialNetwork($('#in-url').value)) setFile(null);
  updateGuide();
});

$('#form-new').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!settings.key) { openSettings(); return; }
  const url = $('#in-url').value.trim();
  const text = $('#in-text').value.trim();
  if (!url && !selectedFile && !text) { toast('Pega un enlace o sube un vídeo'); return; }
  if (socialNetwork(url) && !selectedFile) {
    updateGuide();
    $('#guide').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Primero descarga el vídeo y súbelo');
    return;
  }

  const btn = $('#btn-generate');
  btn.disabled = true;
  $('#error').hidden = true;
  $('#loading').hidden = false;
  try {
    const r = await extractRecipe({ url, file: selectedFile, text }, (m) => { $('#loading-msg').textContent = m; });
    if (r.es_receta === false) {
      const tip = url && !youtubeUrl(url) && !selectedFile ?' Descarga el vídeo y súbelo con «Subir un vídeo».' : '';
      throw new Error(`No se encontró una receta. ${r.motivo || ''}${tip}`);
    }
    r.fuente = url || selectedFile?.name || '';
    showRecipe(r);
  } catch (err) {
    const msg = err instanceof TypeError ? 'Sin conexión o la petición fue bloqueada. Comprueba tu conexión a internet.' : err.message;
    $('#error').textContent = msg;
    $('#error').hidden = false;
  } finally {
    btn.disabled = false;
    $('#loading').hidden = true;
  }
});

$('#recipe').addEventListener('click', (e) => {
  const step = e.target.closest('[data-step]');
  if (step) {
    servings = Math.min(50, Math.max(1, servings + Number(step.dataset.step)));
    renderRecipe();
    return;
  }
  if (e.target.closest('[data-reset]')) {
    servings = baseServings(current);
    renderRecipe();
    return;
  }
  const li = e.target.closest('.ingredients li');
  if (li) li.classList.toggle('done');
});

$('#btn-save').addEventListener('click', () => {
  const list = loadRecipes();
  const saved = { ...current, id: crypto.randomUUID?.() || String(Date.now()), guardada: Date.now() };
  list.unshift(saved);
  storeRecipes(list);
  currentSavedId = saved.id;
  $('#btn-save').hidden = true;
  $('#btn-delete').hidden = false;
  toast('Receta guardada');
});

$('#btn-delete').addEventListener('click', () => {
  if (!confirm('¿Eliminar esta receta?')) return;
  storeRecipes(loadRecipes().filter((r) => r.id !== currentSavedId));
  currentSavedId = null;
  toast('Receta eliminada');
  showView('view-saved');
});

$('#btn-share').addEventListener('click', async () => {
  const text = recipeText(current);
  if (navigator.share) {
    try { await navigator.share({ title: current.titulo, text }); } catch { /* cancelado */ }
  } else {
    await navigator.clipboard.writeText(text);
    toast('Receta copiada');
  }
});

$('#saved-list').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const r = loadRecipes().find((x) => x.id === li.dataset.id);
  if (r) showRecipe(r, r.id);
});
$('#in-search').addEventListener('input', renderSaved);

/* ---------- Lista de la compra ---------- */
// Cada elemento: { id, texto, receta, hecho }. "receta" agrupa la lista ("" = añadidos a mano).
const loadShop = () => { try { return JSON.parse(localStorage.getItem(LS.shop)) || []; } catch { return []; } };
const storeShop = (list) => { localStorage.setItem(LS.shop, JSON.stringify(list)); updateShopBadge(); };
const newId = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function updateShopBadge() {
  const pending = loadShop().filter((i) => !i.hecho).length;
  const b = $('#shop-badge');
  b.textContent = pending;
  b.hidden = pending === 0;
}

function shopGroups(list) {
  const groups = new Map();
  for (const i of list) {
    const k = i.receta || '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  // Los añadidos a mano ("Otros") van al final.
  return [...groups].sort(([a], [b]) => (a === '') - (b === ''));
}

function renderShop() {
  const list = loadShop();
  $('#shop-empty').hidden = list.length > 0;
  $('#shop-actions').hidden = list.length === 0;
  $('#shop-list').innerHTML = shopGroups(list).map(([receta, items]) => `
    <section class="shop-group">
      <h3>${esc(receta || 'Otros')}</h3>
      <ul>${items.map((i) => `
        <li data-id="${esc(i.id)}" class="${i.hecho ? 'done' : ''}">
          <label><input type="checkbox" ${i.hecho ? 'checked' : ''}> <span>${esc(i.texto)}</span></label>
          <button class="del" aria-label="Quitar ${esc(i.texto)}">×</button>
        </li>`).join('')}
      </ul>
    </section>`).join('');
}

function shopText() {
  const lines = ['🛒 Lista de la compra'];
  for (const [receta, items] of shopGroups(loadShop().filter((i) => !i.hecho))) {
    lines.push('', `${receta || 'Otros'}:`);
    items.forEach((i) => lines.push(`☐ ${i.texto}`));
  }
  return lines.join('\n');
}

$('#btn-to-shop').addEventListener('click', () => {
  const titulo = current.titulo || 'Receta';
  const list = loadShop();
  if (list.some((i) => i.receta === titulo)) {
    if (!confirm(`«${titulo}» ya está en la lista de la compra. ¿Añadir sus ingredientes otra vez?`)) return;
  }
  let n = 0;
  for (const g of current.ingredientes || []) {
    for (const i of g.items || []) {
      if (!(i.ingrediente || '').trim()) continue;
      const { qty, name } = ingredientParts(i); // con las raciones elegidas
      list.push({ id: newId(), texto: [qty, name].filter(Boolean).join(' '), receta: titulo, hecho: false });
      n++;
    }
  }
  if (!n) { toast('Esta receta no tiene ingredientes'); return; }
  storeShop(list);
  toast(`${n} ingredientes añadidos a la compra`);
});

$('#form-shop').addEventListener('submit', (e) => {
  e.preventDefault();
  const texto = $('#in-shop').value.trim();
  if (!texto) return;
  storeShop([...loadShop(), { id: newId(), texto, receta: '', hecho: false }]);
  $('#in-shop').value = '';
  renderShop();
});

$('#shop-list').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const list = loadShop();
  const item = list.find((i) => i.id === li.dataset.id);
  if (!item) return;
  if (e.target.closest('.del')) {
    storeShop(list.filter((i) => i !== item));
    renderShop();
  } else if (e.target.matches('input[type=checkbox]')) {
    item.hecho = e.target.checked;
    li.classList.toggle('done', item.hecho);
    storeShop(list);
  }
});

$('#btn-shop-clear-done').addEventListener('click', () => {
  const list = loadShop();
  const left = list.filter((i) => !i.hecho);
  if (left.length === list.length) { toast('No hay nada marcado'); return; }
  storeShop(left);
  renderShop();
});

$('#btn-shop-clear').addEventListener('click', () => {
  if (!confirm('¿Vaciar toda la lista de la compra?')) return;
  storeShop([]);
  renderShop();
});

$('#btn-shop-share').addEventListener('click', async () => {
  const text = shopText();
  if (navigator.share) {
    try { await navigator.share({ title: 'Lista de la compra', text }); } catch { /* cancelado */ }
  } else {
    await navigator.clipboard.writeText(text);
    toast('Lista copiada');
  }
});

/* ---------- Exportar / importar ---------- */
async function exportRecipes() {
  const recetas = loadRecipes();
  if (!recetas.length) { toast('No hay recetas que exportar'); return; }
  const data = JSON.stringify({ app: 'recetario', version: 1, exportada: new Date().toISOString(), recetas }, null, 2);
  const name = `recetario-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([data], name, { type: 'application/json' });

  // En móvil, la hoja de compartir permite guardar en Archivos, Drive, enviarlo por WhatsApp…
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Mis recetas' }); return; }
    catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`${recetas.length} recetas exportadas`);
}

function isRecipe(r) {
  return r && typeof r === 'object' && typeof r.titulo === 'string' && (Array.isArray(r.ingredientes) || Array.isArray(r.pasos));
}

async function importRecipes(file) {
  let parsed;
  try { parsed = JSON.parse(await file.text()); } catch { throw new Error('El archivo no es un JSON válido.'); }
  const incoming = (Array.isArray(parsed) ? parsed : parsed?.recetas);
  if (!Array.isArray(incoming)) throw new Error('El archivo no contiene recetas del Recetario.');

  const list = loadRecipes();
  const sig = (r) => JSON.stringify([r.titulo, r.fuente || '', r.pasos || []]);
  const ids = new Set(list.map((r) => r.id));
  const sigs = new Set(list.map(sig));
  let added = 0, skipped = 0;
  for (const r of incoming) {
    if (!isRecipe(r)) { skipped++; continue; }
    if ((r.id && ids.has(r.id)) || sigs.has(sig(r))) { skipped++; continue; }
    const id = r.id || crypto.randomUUID?.() || `${Date.now()}-${added}`;
    ids.add(id);
    sigs.add(sig(r));
    list.push({ ...r, id, guardada: Number(r.guardada) || Date.now() });
    added++;
  }
  list.sort((a, b) => b.guardada - a.guardada);
  storeRecipes(list);
  return { added, skipped };
}

$('#btn-export').addEventListener('click', exportRecipes);
$('#in-import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const { added, skipped } = await importRecipes(file);
    renderSaved();
    toast(added
      ? `${added} recetas importadas${skipped ? `, ${skipped} ya existían o no eran válidas` : ''}`
      : 'No había recetas nuevas en el archivo');
  } catch (err) {
    toast(err.message);
  }
});

document.querySelectorAll('[data-dismiss]').forEach((b) => b.addEventListener('click', () => {
  $(`#${b.dataset.dismiss}`).hidden = true;
  if (b.dataset.dismiss === 'ios-hint') localStorage.setItem(LS.iosHint, '1');
}));

/* ---------- Inicio ---------- */
// Lo compartido desde otra app (Android: "Compartir → Recetario"): el service worker lo deja en caché.
async function loadShared() {
  const cache = await caches.open('recetario-share');
  const metaRes = await cache.match('./shared-meta');
  if (!metaRes) return;
  const meta = await metaRes.json();
  const link = meta.url || firstUrl(meta.text) || firstUrl(meta.title);
  if (link) $('#in-url').value = link;
  if (meta.video) {
    const res = await cache.match('./shared-video');
    if (res) {
      const blob = await res.blob();
      const name = decodeURIComponent(res.headers.get('X-File-Name') || 'video.mp4');
      setFile(new File([blob], name, { type: blob.type || 'video/mp4' }));
    }
  }
  await cache.delete('./shared-meta');
  await cache.delete('./shared-video');
  updateGuide();
  if (selectedFile) toast('Vídeo recibido. Pulsa «Generar receta».');
}

(function init() {
  const p = new URLSearchParams(location.search);
  // Compatibilidad con la versión anterior, que recibía el enlace en la URL.
  const shared = p.get('url') || firstUrl(p.get('text')) || firstUrl(p.get('title'));
  if (shared) $('#in-url').value = shared;
  if (p.get('shared') && 'caches' in window) loadShared().catch(() => toast('No se pudo cargar lo compartido'));
  if (location.search) history.replaceState(null, '', location.pathname);
  updateGuide();

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#ios-hint').hidden = !(isIOS && !standalone && !localStorage.getItem(LS.iosHint));

  updateKeyHint();
  updateShopBadge();
  applyTheme();
  showView('view-new');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* sin modo offline */ });
  }
})();
