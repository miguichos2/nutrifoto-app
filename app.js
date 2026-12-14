/* NutriFoto v2 – PWA sin conexión.
   Datos: IndexedDB (base "nutrifoto"): almacén "meals" (comidas) y "kv" (perfil).
   Fotos: se reducen a 1024 px y JPEG antes de guardarlas (≈100–200 KB cada una). */
(() => {
'use strict';
const $ = id => document.getElementById(id);

/* ---------- Fechas en hora LOCAL (antes se usaba UTC y después de las 19:00 en Ecuador caía en el día siguiente) ---------- */
const pad = n => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => localDay();
const fmt = n => Math.round(Number(n) || 0).toLocaleString('es-EC');
const dateLabel = d => new Date(d + 'T12:00:00').toLocaleDateString('es-EC', { day: 'numeric', month: 'short', year: 'numeric' });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isPhoto = s => typeof s === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s);

function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ---------- IndexedDB ---------- */
const DB_NAME = 'nutrifoto', DB_VER = 1;
let dbp;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('meals')) d.createObjectStore('meals', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out; const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Transacción cancelada'));
  });
}
const store = {
  allMeals: () => tx('meals', 'readonly', s => s.getAll()),
  putMeal: m => tx('meals', 'readwrite', s => s.put(m)),
  putMeals: list => tx('meals', 'readwrite', s => { list.forEach(m => s.put(m)); }),
  delMeal: id => tx('meals', 'readwrite', s => s.delete(id)),
  get: k => tx('kv', 'readonly', s => s.get(k)),
  set: (k, v) => tx('kv', 'readwrite', s => s.put(v, k)),
};

/* ---------- Estado ---------- */
const DEFAULT_PROFILE = { age: '', weight: '', height: '', sex: 'male', activity: '1.55', goal: 'maintain', cal: '', pro: '' };
let profile = { ...DEFAULT_PROFILE };
let meals = [];
let photo = '';

/* ---------- Fotos: redimensionar y comprimir ---------- */
function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('No se pudo leer la imagen')); };
    img.src = url;
  });
}
async function compress(source, max = 1024, quality = 0.72) {
  const img = source instanceof Blob ? await loadImage(source) : source;
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}
const kb = dataUrl => Math.round(dataUrl.length * 3 / 4 / 1024);

/* ---------- Migración desde la versión 1 (localStorage) ---------- */
async function migrateV1() {
  if (await store.get('migratedV1')) return;
  let oldProfile = null, oldMeals = [];
  try { oldProfile = JSON.parse(localStorage.getItem('nutrifoto_profile')); } catch (e) {}
  try { oldMeals = JSON.parse(localStorage.getItem('nutrifoto_meals')) || []; } catch (e) {}
  if (oldProfile && !(await store.get('profile'))) await store.set('profile', oldProfile);
  if (Array.isArray(oldMeals) && oldMeals.length) {
    for (const m of oldMeals) {
      if (isPhoto(m.photo) && kb(m.photo) > 300) {
        try { m.photo = await compress(await (await fetch(m.photo)).blob()); } catch (e) {}
      }
    }
    await store.putMeals(oldMeals.filter(m => m && m.id));
  }
  await store.set('migratedV1', true);
  try { localStorage.removeItem('nutrifoto_meals'); localStorage.removeItem('nutrifoto_profile'); } catch (e) {}
}

/* ---------- Navegación ---------- */
function show(page) {
  document.querySelectorAll('.page').forEach(x => x.classList.toggle('active', x.id === page));
  document.querySelectorAll('[data-nav]').forEach(x => x.classList.toggle('active', x.dataset.nav === page));
  if (page === 'home' || page === 'history') render();
  if (page === 'profile') updateStorageInfo();
  window.scrollTo(0, 0);
}
document.querySelectorAll('[data-nav]').forEach(b => b.onclick = () => show(b.dataset.nav));
document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => show(b.dataset.go));
$('homeCamera').onclick = () => show('camera');

/* ---------- Render ---------- */
function totals(list) {
  return list.reduce((a, e) => { ['cal', 'pro', 'fat', 'carb'].forEach(k => a[k] += Number(e[k]) || 0); return a; }, { cal: 0, pro: 0, fat: 0, carb: 0 });
}
function mealHTML(e, del = false) {
  const img = isPhoto(e.photo) ? `<img src="${e.photo}" alt="Fotografía de comida" loading="lazy">` : '<div style="font-size:25px">🍽️</div>';
  return `<div class="meal">${img}<div class="details"><b>${esc(e.type)}</b><p>${esc(dateLabel(e.date))} · ${esc(e.time)}</p><p>${fmt(e.cal)} kcal · P ${fmt(e.pro)} g · G ${fmt(e.fat)} g · C ${fmt(e.carb)} g</p></div>${del ? `<button class="smallbtn" data-delete="${esc(e.id)}" aria-label="Eliminar">✕</button>` : ''}</div>`;
}
function render() {
  $('todayDate').textContent = new Date().toLocaleDateString('es-EC', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const list = meals.filter(e => e.date === today()).sort((a, b) => a.ts - b.ts), s = totals(list);
  $('homeAge').textContent = profile.age || '—'; $('homeWeight').textContent = profile.weight || '—'; $('homeHeight').textContent = profile.height || '—';
  $('activityText').textContent = profile.age ? 'Actividad física: ' + ({ '1.2': 'Sedentaria', '1.375': 'Ligera', '1.55': 'Moderada', '1.725': 'Alta' }[profile.activity] || 'No indicada') : 'Completa tu perfil para comenzar.';
  $('goalCal').textContent = profile.cal ? fmt(profile.cal) : '—'; $('goalPro').textContent = profile.pro ? fmt(profile.pro) + ' g' : '—';
  $('goalInfo').textContent = profile.cal ? 'Objetivos guardados en tu perfil.' : 'Configura tus metas en Mi perfil.';
  $('calTotal').textContent = fmt(s.cal); $('proTotal').textContent = fmt(s.pro) + ' g'; $('fatTotal').textContent = fmt(s.fat) + ' g'; $('carbTotal').textContent = fmt(s.carb) + ' g';
  [['cal', s.cal, profile.cal], ['pro', s.pro, profile.pro]].forEach(([k, v, g]) => {
    const pct = g ? Math.round(v / g * 100) : 0;
    $(k + 'Pct').textContent = pct + '% de la meta';
    $(k + 'Bar').style.width = Math.min(100, pct) + '%';
    $(k + 'Bar').classList.toggle('over', k === 'cal' && pct > 100);
  });
  $('mealCount').textContent = list.length + (list.length === 1 ? ' comida' : ' comidas');
  $('todayMeals').innerHTML = list.length ? list.slice().reverse().map(e => mealHTML(e)).join('') : 'Todavía no hay comidas registradas.';
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i); return localDay(d); });
  $('week').innerHTML = days.map(d => {
    const v = totals(meals.filter(e => e.date === d)).cal;
    return `<div style="margin-bottom:10px"><div class="row"><span class="muted">${esc(dateLabel(d))}</span><b style="font-size:12px">${fmt(v)} kcal</b></div><div class="progress"><i style="width:${Math.min(100, v / (profile.cal || 2000) * 100)}%"></i></div></div>`;
  }).join('');
  $('allMeals').innerHTML = meals.length ? meals.slice().sort((a, b) => b.ts - a.ts).map(e => mealHTML(e, true)).join('') : 'No hay registros todavía.';
}

/* ---------- Foto y registro de comida ---------- */
function suggest() { const h = new Date().getHours(); $('mealType').value = h < 11 ? 'Desayuno' : h < 16 ? 'Almuerzo' : h < 19 ? 'Merienda' : 'Cena'; }
$('takePhoto').onclick = () => $('cameraFile').click();
$('choosePhoto').onclick = () => $('galleryFile').click();
async function picked(f) {
  if (!f) return;
  if (!f.type.startsWith('image/')) return alert('Selecciona una imagen válida.');
  $('photoStatus').classList.remove('hidden');
  try {
    photo = await compress(f);
    $('preview').src = photo;
    $('photoInfo').textContent = `Fotografía lista (${kb(photo)} KB).`;
    $('previewArea').classList.remove('hidden'); $('nutrients').classList.remove('hidden');
    suggest();
  } catch (e) {
    alert('No se pudo procesar la foto. Prueba con otra imagen (formato JPG o PNG).');
  } finally { $('photoStatus').classList.add('hidden'); }
}
$('cameraFile').onchange = e => picked(e.target.files[0]);
$('galleryFile').onchange = e => picked(e.target.files[0]);
function resetPhoto() {
  photo = ''; $('cameraFile').value = ''; $('galleryFile').value = '';
  ['entryCal', 'entryPro', 'entryFat', 'entryCarb'].forEach(k => $(k).value = '');
  $('previewArea').classList.add('hidden'); $('nutrients').classList.add('hidden');
}
$('cancelPhoto').onclick = resetPhoto;
$('saveMeal').onclick = async () => {
  if (!photo) return alert('Primero toma o selecciona una fotografía.');
  const v = {};
  for (const k of ['Cal', 'Pro', 'Fat', 'Carb']) {
    const x = $('entry' + k).value, n = Number(x);
    if (x === '' || !Number.isFinite(n) || n < 0) return alert('Completa los cuatro valores nutricionales.');
    v[k.toLowerCase()] = n;
  }
  const d = new Date();
  const meal = { id: String(d.getTime()) + '-' + Math.random().toString(36).slice(2, 8), date: localDay(d), time: d.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' }), ts: d.getTime(), type: $('mealType').value, photo, ...v };
  $('saveMeal').disabled = true;
  try {
    await store.putMeal(meal); meals.push(meal);
    requestPersistence();
    resetPhoto(); show('home'); toast('Comida guardada ✔');
  } catch (e) {
    alert('No se pudo guardar la comida: el almacenamiento del dispositivo podría estar lleno.');
  } finally { $('saveMeal').disabled = false; }
};
$('allMeals').onclick = async e => {
  const b = e.target.closest('[data-delete]');
  if (b && confirm('¿Eliminar esta comida?')) {
    await store.delMeal(b.dataset.delete);
    meals = meals.filter(x => x.id !== b.dataset.delete); render(); toast('Comida eliminada');
  }
};

/* ---------- Perfil ---------- */
function loadProfileForm() {
  ['age', 'weight', 'height'].forEach(k => $(k).value = profile[k] ?? '');
  $('sex').value = profile.sex || 'male'; $('activity').value = profile.activity || '1.55'; $('goal').value = profile.goal || 'maintain';
  $('targetCal').value = profile.cal ?? ''; $('targetPro').value = profile.pro ?? '';
}
$('calculateGoals').onclick = () => {
  const age = +$('age').value, w = +$('weight').value, h = +$('height').value;
  if (age < 18 || age > 110 || w <= 0 || h <= 0) return alert('La estimación automática es para adultos. Comprueba edad, peso y estatura.');
  const bmr = 10 * w + 6.25 * h - 5 * age + ($('sex').value === 'male' ? 5 : -161), maint = bmr * +$('activity').value, g = $('goal').value;
  const kcal = maint + (g === 'lose' ? -250 : g === 'gain' ? 150 : 0), protein = w * (g === 'gain' ? 1.6 : g === 'lose' ? 1.5 : 1.2);
  $('targetCal').value = Math.round(kcal); $('targetPro').value = Math.round(protein);
};
$('saveProfile').onclick = async () => {
  const age = +$('age').value, w = +$('weight').value, h = +$('height').value, cal = $('targetCal').value, pro = $('targetPro').value;
  if (!age || age < 18 || age > 110 || w <= 0 || h <= 0) return alert('Completa correctamente edad, peso y estatura. Esta versión de metas automáticas es para adultos.');
  if (!cal || +cal <= 0 || pro === '' || +pro < 0) return alert('Calcula o introduce tus metas de calorías y proteínas.');
  profile = { age, weight: w, height: h, sex: $('sex').value, activity: $('activity').value, goal: $('goal').value, cal: +cal, pro: +pro };
  try {
    await store.set('profile', profile); requestPersistence(); render();
    $('profileMessage').textContent = 'Perfil y objetivos guardados correctamente.'; toast('Perfil guardado ✔');
  } catch (e) { alert('No se pudo guardar el perfil.'); }
};

/* ---------- Respaldo: exportar / importar ---------- */
$('exportBtn').onclick = () => {
  const data = { app: 'NutriFoto', version: 2, exported: new Date().toISOString(), profile, meals };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `nutrifoto-respaldo-${today()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Copia exportada (${meals.length} comidas)`);
};
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch (err) { return alert('El archivo no es una copia válida de NutriFoto.'); }
  if (!data || data.app !== 'NutriFoto' || !Array.isArray(data.meals)) return alert('El archivo no es una copia válida de NutriFoto.');
  const num = x => (Number.isFinite(+x) && +x >= 0 ? +x : 0);
  const clean = data.meals.filter(m => m && m.id && /^\d{4}-\d{2}-\d{2}$/.test(m.date)).map(m => ({
    id: String(m.id).slice(0, 80), date: m.date, time: String(m.time || '').slice(0, 10), ts: num(m.ts) || Date.parse(m.date + 'T12:00:00'),
    type: ['Desayuno', 'Almuerzo', 'Merienda', 'Cena'].includes(m.type) ? m.type : 'Comida',
    photo: isPhoto(m.photo) ? m.photo : '', cal: num(m.cal), pro: num(m.pro), fat: num(m.fat), carb: num(m.carb),
  }));
  const known = new Set(meals.map(m => m.id)), nuevos = clean.filter(m => !known.has(m.id));
  let msg = `La copia tiene ${clean.length} comidas; ${nuevos.length} son nuevas y se añadirán a las que ya tienes.`;
  const p = data.profile && typeof data.profile === 'object' && data.profile.age ? data.profile : null;
  if (p) msg += '\n\nTambién se reemplazará tu perfil por el de la copia.';
  if (!confirm(msg + '\n\n¿Continuar?')) return;
  try {
    await store.putMeals(nuevos); meals = meals.concat(nuevos);
    if (p) {
      profile = { ...DEFAULT_PROFILE, age: num(p.age), weight: num(p.weight), height: num(p.height), sex: p.sex === 'female' ? 'female' : 'male',
        activity: ['1.2', '1.375', '1.55', '1.725'].includes(String(p.activity)) ? String(p.activity) : '1.55',
        goal: ['maintain', 'lose', 'gain'].includes(p.goal) ? p.goal : 'maintain', cal: num(p.cal), pro: num(p.pro) };
      await store.set('profile', profile); loadProfileForm();
    }
    render(); updateStorageInfo(); toast(`Importadas ${nuevos.length} comidas ✔`);
  } catch (err) { alert('No se pudo importar la copia: ' + err.message); }
};

/* ---------- Almacenamiento persistente ---------- */
async function requestPersistence() {
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) {}
}
async function updateStorageInfo() {
  let txt = `${meals.length} comidas guardadas en este dispositivo.`;
  try {
    if (navigator.storage?.estimate) {
      const { usage, quota } = await navigator.storage.estimate();
      txt += ` Espacio usado: ${(usage / 1048576).toFixed(1)} MB de ${(quota / 1073741824).toFixed(1)} GB disponibles.`;
    }
    if (navigator.storage?.persisted && await navigator.storage.persisted()) txt += ' Almacenamiento protegido ✔';
  } catch (e) {}
  $('storageInfo').textContent = txt;
}

/* ---------- Instalación (PWA) ---------- */
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let deferredPrompt = null;
if (standalone) {
  $('installCard').classList.add('hidden');
} else if (isIOS) {
  $('installText').innerHTML = 'En iPhone/iPad: abre esta página en <b>Safari</b>, toca el botón <b>Compartir</b> (cuadro con flecha ↑) y elige <b>“Agregar a pantalla de inicio”</b>.';
} else {
  $('installText').textContent = 'En Chrome o Edge: usa el botón de abajo, o el menú ⋮ → “Instalar aplicación” / “Agregar a pantalla principal”.';
}
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); deferredPrompt = e; $('installBtn').classList.remove('hidden');
});
$('installBtn').onclick = async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice; deferredPrompt = null; $('installBtn').classList.add('hidden');
};
window.addEventListener('appinstalled', () => { $('installCard').classList.add('hidden'); toast('NutriFoto instalada ✔'); });

/* ---------- Indicador de conexión ---------- */
function net() { const on = navigator.onLine; $('netTag').textContent = on ? 'EN LÍNEA' : 'SIN CONEXIÓN'; $('netTag').classList.toggle('offline', !on); }
addEventListener('online', net); addEventListener('offline', net); net();

/* ---------- Service worker (funcionamiento sin internet) ---------- */
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW no registrado:', err)));
}

/* ---------- Al volver a la app (p. ej. al día siguiente) refrescar "hoy" ---------- */
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

/* ---------- Inicio ---------- */
(async () => {
  try {
    await migrateV1();
    profile = { ...DEFAULT_PROFILE, ...((await store.get('profile')) || {}) };
    meals = (await store.allMeals()) || [];
  } catch (e) {
    alert('No se pudo abrir la base de datos local. Si usas modo incógnito/privado, abre NutriFoto en una ventana normal.');
  }
  loadProfileForm(); suggest(); render();
})();
})();
