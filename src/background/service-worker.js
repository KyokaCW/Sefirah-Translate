import { IMAGE_SCHEMA, PROMPT_VERSION, TEXT_SCHEMA, BLOCK_TYPES, FONT_STYLES, imagePreamble, imageSystem, textSystem } from './prompt.js';
import { LANGUAGES, validLang } from './languages.js';
import * as store from './store.js';
import { ApiError, available, clearBusy, generate, notice } from './gemini.js';

store.lockStorage();
chrome.runtime.onInstalled.addListener(() => store.cachePrune().catch(() => {}));

let cacheNotice = '';
async function remember(entries) {
  try { await store.cacheSet(entries); cacheNotice = ''; }
  catch { cacheNotice = 'Önbelleğe yazılamadı. Çeviri bu sayfada korunuyor.'; }
}
const jobs = new Map(); // sekme numarası -> süren isteklerin durdurucuları

const sha = async (text) => {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
};
const imageKey = (hash, model, lang) => `img:${lang}:${PROMPT_VERSION}:${model}:${hash}`;

// Modelden gelen her alan denetlenir; sayfaya yalnızca bu temiz biçim gider.
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export function cleanBlocks(list) {
  if (!Array.isArray(list)) return [];
  return list
    .slice(0, 60)
    .map((b, i) => ({
      order: Number.isFinite(b?.order) ? b.order : i + 1,
      original: str(b?.original, 1500),
      translation: str(b?.translation, 1500).replace(/\s*\n\s*/g, ' '),
      box: Array.isArray(b?.box_2d) && b.box_2d.length === 4 ? b.box_2d.map(Number) : null,
      type: BLOCK_TYPES.includes(b?.type) ? b.type : 'caption',
      font: FONT_STYLES.includes(b?.font) ? b.font : null,
      color: /^#[0-9a-f]{6}$/i.test(b?.text_color) ? b.text_color.toLowerCase() : null,
      confidence: Math.min(1, Math.max(0, Number(b?.confidence) || 0)),
    }))
    .filter((b) => b.original && b.box?.every((n) => Number.isFinite(n) && n >= -20 && n <= 1020))
    .sort((a, b) => a.order - b.order);
}
const cleanGlossary = (list) =>
  (Array.isArray(list) ? list : [])
    .slice(0, 30)
    .map((g) => ({ source: str(g?.source, 80), target: str(g?.target, 80) }))
    .filter((g) => g.source && g.target);

async function askImages(items, ctx, model, lang, signal) {
  const parts = [{ text: imagePreamble(ctx) }];
  items.forEach((it, i) => {
    parts.push({ text: `Image index ${i}:` });
    parts.push({ inlineData: { mimeType: it.mime, data: it.data } });
  });
  let by = model; // önbelleğe, yanıtı veren modelin adıyla girer
  const out = await generate({ model, system: imageSystem(lang), schema: IMAGE_SCHEMA, parts, signal, onModel: (m) => { by = m; } });
  const glossary = cleanGlossary(out?.glossary);
  const results = items.map((_, i) => {
    const hit = out?.images?.find((x) => x?.index === i);
    return hit ? { blocks: cleanBlocks(hit.blocks), glossary } : { error: 'Gemini bu parça için yanıt vermedi.' };
  });
  await remember(items.flatMap((it, i) => (results[i].error ? [] : [[imageKey(it.hash, by, lang), results[i]]])));
  return results;
}

async function translateImages(msg, signal) {
  const { model } = await store.getSettings();
  const lang = validLang(msg.lang);
  try {
    return await askImages(msg.items, msg.context, model, lang, signal);
  } catch (e) {
    if (e.fatal || e.code === 'cancelled' || !(e instanceof ApiError)) throw e;
    if (!['badjson','truncated'].includes(e.code)) return msg.items.map(() => ({error:e.message, terminal:true}));
    if (msg.items.length === 1) return [{ error: e.message }];
    // Toplu istek içerik yüzünden düştüyse parçaları bir kez tek tek dene.
    const out = [];
    for (const it of msg.items) {
      try {
        out.push(...(await askImages([it], msg.context, model, lang, signal)));
      } catch (e2) {
        if (e2.fatal || e2.code === 'cancelled') throw e2;
        out.push({ error: e2.message, terminal:true });
      }
    }
    return out;
  }
}

// Seçili model yoğunken yedeğin verdiği yanıtlar da önbellekten okunur; seçili modelinki önceliklidir.
async function cached(model, keys) {
  const now = await available(model);
  const [own, other] = await Promise.all([store.cacheGet(keys(model)), now === model ? null : store.cacheGet(keys(now))]);
  return own.map((v, i) => v ?? other?.[i] ?? null);
}

async function translateTexts(list, lang, signal) {
  const { model } = await store.getSettings();
  if (!(await store.getSettings()).pageText) return list.map(() => null);
  const hashes = await Promise.all(list.map(sha));
  const keys = (m) => hashes.map((h) => `txt:${lang}:${PROMPT_VERSION}:${m}:${h}`);
  const out = await cached(model, keys);
  let by = model;
  const miss = list.map((t, i) => ({ i, t })).filter(({ i }) => out[i] === null);
  if (miss.length) {
    const res = await generate({
      model, system: textSystem(lang), schema: TEXT_SCHEMA, signal, onModel: (m) => { by = m; },
      parts: [{ text: JSON.stringify(miss) }],
    });
    const save = [];
    for (const r of Array.isArray(res) ? res : []) {
      const t = str(r?.t, 3000);
      if (!t || !miss.some((m) => m.i === r.i)) continue;
      out[r.i] = t;
      save.push([keys(by)[r.i], t]);
    }
    await remember(save);
  }
  return out;
}

async function testKey(_, signal) {
  // Gerçek bir görselle dener: anahtar, model, görsel okuma ve JSON şeması birlikte sınanır.
  const c = new OffscreenCanvas(420, 160);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 420, 160);
  g.fillStyle = '#000'; g.font = 'bold 30px sans-serif'; g.textAlign = 'center';
  g.fillText('GOOD MORNING,', 210, 70); g.fillText('MY FRIEND!', 210, 110);
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  const { model, lang } = await store.getSettings();
  const out = await generate({
    test:true, signal, model, system: imageSystem(lang), schema: IMAGE_SCHEMA,
    parts: [
      { text: imagePreamble({}) }, { text: 'Image index 0:' },
      { inlineData: { mimeType: 'image/png', data: btoa(String.fromCharCode(...bytes)) } },
    ],
  });
  const b = cleanBlocks(out?.images?.[0]?.blocks)[0];
  if (!b) throw new ApiError('badjson', 'Anahtar çalıştı ama model test yazısını bulamadı.');
  return b.translation;
}

const status = async () => ({
  settings: await store.getSettings(),
  notice: cacheNotice || await notice((await store.getSettings()).model),
  usage: await store.getUsage(),
  key: await store.keyState(),
  cache: await store.cacheCount().catch(() => 0),
  models: Object.entries(store.MODELS).map(([id, m]) => ({ id, label: m.label })),
  languages: Object.entries(LANGUAGES).map(([id, l]) => ({ id, label: l.label, to: l.to })),
});

// Yalnızca eklentinin kendi sayfaları (popup) çağırabilir.
function cancelAll() {
  for (const group of jobs.values()) for (const ctl of group) ctl.abort();
}
const PRIVATE = {
  status,
  // Model yeniden seçilince yoğunluk kaydı silinir: kullanıcı modeli baştan denemek istiyordur.
  saveSettings: async (m) => { await store.saveSettings(m.patch); if (m.patch?.model) await clearBusy(); return status(); },
  setKey: async (m) => { cancelAll(); await store.setKey(String(m.key || '').trim(), !!m.remember); await clearBusy(); return status(); },
  clearKey: async () => { cancelAll(); await store.clearKey(); return status(); },
  clearCache: async () => { await store.cacheClear(); return status(); },
  testKey,
};

// İçerik betiği de çağırabilir; hiçbiri anahtarı döndürmez. Dili sayfa bildirir: ayar başka
// sekmede değişse de süren sayfa başladığı dilde kalır.
const PUBLIC = {
  budget: async () => {
    const {requests} = await store.getUsage();
    const {dailyLimit,model} = await store.getSettings();
    return {ratio: requests / dailyLimit, requests, dailyLimit, note: cacheNotice || await notice(model), model: await available(model)};
  },
  translateBubble: async (m,signal) => {
    const {model,retryBubble} = await store.getSettings();
    if (!retryBubble) throw new ApiError('disabled','Balon betası kapalı.');
    const res = await generate({model,signal,system:textSystem(validLang(m.lang))+' Give a fresh natural alternative translation of this comic balloon.',schema:TEXT_SCHEMA,
      parts:[{text:JSON.stringify([{i:0,t:str(m.original,1500)}])}]});
    return str(res?.[0]?.t,3000);
  },
  config: async () => ({ ...(await store.getSettings()), hasKey: (await store.keyState()) !== 'none' }),
  cacheGet: async (m) => {
    const { model } = await store.getSettings();
    return cached(model, (by) => m.hashes.map((h) => imageKey(h, by, validLang(m.lang))));
  },
  translateImages: (m, signal) => translateImages(m, signal),
  translateTexts: (m, signal) => translateTexts(m.texts, validLang(m.lang), signal),
  cancel: async (_m, _s, tab) => { jobs.get(tab)?.forEach((c) => c.abort()); jobs.delete(tab); },
  badge: async (m, _s, tab) => {
    if (tab === undefined) return;
    await chrome.action.setBadgeText({ tabId: tab, text: String(m.text || '').slice(0, 4) });
    await chrome.action.setBadgeBackgroundColor({ tabId: tab, color: m.error ? '#c2413b' : '#2f7d5b' });
  },
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  const own = sender.url?.startsWith(chrome.runtime.getURL(''));
  const fn = PUBLIC[msg?.type] || (own && PRIVATE[msg?.type]);
  if (!fn) return;
  const tab = sender.tab?.id;
  const ctl = new AbortController();
  const tracked = msg.type.startsWith('translate') || msg.type === 'testKey';
  if (tracked) {
    if (!jobs.has(tab)) jobs.set(tab, new Set());
    jobs.get(tab).add(ctl);
  }
  Promise.resolve(fn(msg, ctl.signal, tab))
    .then((data) => reply({ ok: true, data }))
    .catch((e) => reply({
      ok: false,
      code: e?.code || 'internal',
      fatal: e instanceof ApiError ? e.fatal : true,
      message: e instanceof ApiError ? e.message : 'Eklentide beklenmeyen bir hata oldu.',
    }))
    .finally(() => jobs.get(tab)?.delete(ctl));
  return true;
});

chrome.tabs.onRemoved.addListener((id) => { jobs.get(id)?.forEach((c) => c.abort()); jobs.delete(id); });
