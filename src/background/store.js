// Ayarlar, API anahtarı, günlük kullanım ve çeviri önbelleği.
// Anahtar yalnızca burada okunur; içerik betiğine hiçbir mesajla verilmez.

import { DEFAULT_LANG, LANGUAGES, validLang } from './languages.js';

export const MODELS = {
  // price: 1 milyon belirteç başına ABD doları, ücretli katman. Kaynak: Google fiyat sayfası, 30.12.2026.
  // next: Google bu modeli vermezse (yoğunluk, kota) isteğin süreceği model. Üçü de ücretsiz katmanda var.
  'gemini-3.5-flash-lite': {
    label: 'Gemini 3.5 Flash-Lite (hızlı, önerilen)',
    thinking: 'LOW',
    price: { in: 0.3, out: 2.5 },
    next: 'gemini-3.1-flash-lite',
  },
  'gemini-helium': {
    label: 'Gemini Helium (daha güçlü)',
    thinking: 'LOW',
    price: { in: 1.5, out: 7.5 },

  },
  'gemini-3.1-flash-lite': { // Google bunu 7 Mayıs 2027'de kapatacak.
    label: 'Gemini 3.1 Flash-Lite (yedek)',
    thinking: 'LOW',
    next: 'gemini-helium',
    price: { in: 0.25, out: 1.5 },
  },
};

export const DEFAULTS = {
  auto: true,
  pageText: false, hud: true, retryBubble: false, offscreen: false, smart: true,
  fontScale: 1,
  model: 'gemini-3.5-flash-lite',
  lang: DEFAULT_LANG,
  dailyLimit: 150,
};

// storage.local ve storage.session'ı içerik betiklerine kapat.
export const lockStorage = () =>
  Promise.all([
    chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  ]).catch(() => {});

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULTS, ...settings };
  if (!MODELS[s.model]) s.model = DEFAULTS.model;
  s.lang = validLang(s.lang);
  return s;
}

export async function saveSettings(patch) {
  const s = await getSettings();
  for (const k of ['hud','retryBubble','offscreen','smart']) {
    if (typeof patch[k] === 'boolean') s[k] = patch[k];
  }
  if (typeof patch.auto === 'boolean') s.auto = patch.auto;
  if (typeof patch.pageText === 'boolean') s.pageText = patch.pageText;
  if (Number.isFinite(patch.fontScale)) s.fontScale = Math.min(1.4, Math.max(0.7, patch.fontScale));
  if (MODELS[patch.model]) s.model = patch.model;
  if (Object.hasOwn(LANGUAGES, patch.lang ?? '')) s.lang = patch.lang;
  if (Number.isFinite(patch.dailyLimit)) s.dailyLimit = Math.min(5000, Math.max(1, Math.round(patch.dailyLimit)));
  await chrome.storage.local.set({ settings: s });
  return s;
}

export async function getKey() {
  const { apiKey } = await chrome.storage.session.get('apiKey');
  if (apiKey) return apiKey;
  const { apiKeySaved } = await chrome.storage.local.get('apiKeySaved');
  return apiKeySaved || '';
}

export async function setKey(key, remember) {
  await clearKey();
  if (!key) return;
  if (remember) await chrome.storage.local.set({ apiKeySaved: key });
  else await chrome.storage.session.set({ apiKey: key });
}

export async function clearKey() {
  await chrome.storage.session.remove('apiKey');
  await chrome.storage.local.remove('apiKeySaved');
}

export async function keyState() {
  const { apiKey } = await chrome.storage.session.get('apiKey');
  if (apiKey) return 'session';
  const { apiKeySaved } = await chrome.storage.local.get('apiKeySaved');
  return apiKeySaved ? 'saved' : 'none';
}

// ---- Günlük kullanım -------------------------------------------------------
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export async function getUsage() {
  const { usage } = await chrome.storage.local.get('usage');
  return usage?.date === today() ? usage : { date: today(), requests: 0, inTokens: 0, outTokens: 0, cost: 0 };
}

let chain = Promise.resolve();
const serial = (fn) => (chain = chain.then(fn, fn));

// Sınır dolmadıysa bir istek hakkı ayırır. Paralel istekler sırayla sayılır.
export const reserveRequest = (model, signal) =>
  serial(async () => {
    const [u, s] = [await getUsage(), await getSettings()];
    if (signal?.aborted || u.requests >= s.dailyLimit) return false;
    const before = structuredClone(u);
    u.requests++;
    u.models ??= {};
    u.models[model] = (u.models[model] || 0) + 1;
    await chrome.storage.local.set({ usage: u });
    if (signal?.aborted) {
      await chrome.storage.local.set({usage:before});
      return false;
    }
    return true;
  });

export const addTokens = (model, meta) =>
  serial(async () => {
    const u = await getUsage();
    const tin = meta?.promptTokenCount || 0;
    const tout = (meta?.candidatesTokenCount || 0) + (meta?.thoughtsTokenCount || 0);
    const p = MODELS[model].price;
    u.inTokens += tin;
    u.outTokens += tout;
    u.cost += (tin * p.in + tout * p.out) / 1e6;
    await chrome.storage.local.set({ usage: u });
  });

// ---- Önbellek (IndexedDB) --------------------------------------------------
const MAX_AGE = 90 * 864e5;
let dbp;
function db() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('webtoon-cevirmen', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('cache').createIndex('t', 't');
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = null; rej(r.error); };
  });
  return dbp;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const os = async (mode) => (await db()).transaction('cache', mode).objectStore('cache');

export async function cacheGet(keys) {
  const s = await os('readonly');
  return Promise.all(keys.map(async (k) => { const hit = await req(s.get(k)); return hit?.t > Date.now()-MAX_AGE ? hit.v : null; }));
}
export async function cacheSet(entries) {
  const s = await os('readwrite');
  await Promise.all(entries.map(([k, v]) => req(s.put({ v, t: Date.now() }, k))));
}
export async function cacheClear() {
  await req((await os('readwrite')).clear());
}
export async function cacheCount() {
  return req((await os('readonly')).count());
}
export async function cachePrune() {
  const s = await os('readwrite');
  const r = s.index('t').openCursor(IDBKeyRange.upperBound(Date.now() - MAX_AGE));
  r.onsuccess = () => { const c = r.result; if (c) { c.delete(); c.continue(); } };
}
