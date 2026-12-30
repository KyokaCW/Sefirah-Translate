// Gemini generateContent istemcisi: eşzamanlılık sınırı, günlük sınır, kontrollü yeniden deneme.
import { MODELS, addTokens, getKey, reserveRequest } from './store.js';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
const MAX_PARALLEL = 3;
const MAX_ATTEMPTS = 4;
const TIMEOUT = 75000;
const MAX_WAIT = 60000;
const SHORT_WAIT = 20000;            // kota bu kadar kısa sürede açılacaksa model değiştirilmez

// Google bir modeli vermezse istek sıradaki modelle sürer; asıl model bir süre yeniden yoklanmaz.
function untilReset() {
  const hour = new Intl.DateTimeFormat('en-US', {timeZone:'America/Los_Angeles',hourCycle:'h23',hour:'2-digit'});
  const now = Date.now();
  let next = Math.floor(now / 3600000) * 3600000;
  do { next += 3600000; } while (hour.format(next) !== '00');
  return next - now;
}
const BUSY_TIME = 10 * 60000;
const BUSY_TIME_LONG = 3 * 3600000; // günlük kota dolduysa veya model kaldırıldıysa
const shortName = (m) => MODELS[m].label.replace(/ \(.*/, '');
let waitNote = '';

async function busyMap() {
  const { busy = {} } = await chrome.storage.session.get('busy');
  return Object.fromEntries(Object.entries(busy).filter(([, b]) => b.until > Date.now()));
}
let marks = Promise.resolve(); // eşzamanlı hatalar birbirinin kaydını ezmesin
const markBusy = (model, why, ms) => (marks = marks.then(async () => {
  await chrome.storage.session.set({ busy: { ...(await busyMap()), [model]: { why, until: Date.now() + ms } } });
}).catch(() => {}));
export const clearBusy = () => chrome.storage.session.remove('busy');
export async function available(model, busy) {
  busy ??= await busyMap();
  while (busy[model] && MODELS[model].next) model = MODELS[model].next;
  return model;
}
// Popup'ta gösterilir: kullanıcı neden beklediğini veya neden başka model kullanıldığını bilsin.
export async function notice(model) {
  if (waitNote) return waitNote;
  const busy = await busyMap();
  const now = await available(model, busy);
  if (busy[now]) return 'Uygun model yok. Yeniden deneme zamanı bekleniyor.';
  if (busy[model]?.why.includes('(503)')) {
    const seconds = Math.ceil((busy[model].until - Date.now()) / 1000);
    return shortName(model) + ' geçici olarak kullanılamıyor (503). ' + shortName(now) +
      ' seçildi. Ana model ' + seconds + ' sn sonra yeniden denenebilir.';
  }
  return now === model ? '' : `${shortName(model)} ${busy[model].why}. Şimdilik ${shortName(now)} kullanılıyor.`;
}

export class ApiError extends Error {
  // fatal: kuyruk durmalı (anahtar, kota, günlük sınır). Değilse yalnızca bu parça başarısızdır.
  constructor(code, message, fatal = false) {
    super(message);
    this.code = code;
    this.fatal = fatal;
  }
}

let active = 0;
const waiting = [];
let beat = null;
async function acquire() {
  if (active >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  else active++;
  // Chrome, boşta kalan hizmet çalışanını 30 sn'de kapatır; istek sürerken uyanık tut.
  beat ??= setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
}
function release() {
  const next = waiting.shift();
  if (next) next();
  else if (--active === 0) { clearInterval(beat); beat = null; }
}

const sleep = (ms, signal) =>
  new Promise((res, rej) => {
    const stop = () => { clearTimeout(t); rej(new ApiError('cancelled', 'Durduruldu')); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); res(); }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

function retryAfter(res, body, attempt) {
  const info = body?.error?.details?.find((d) => String(d['@type']).endsWith('RetryInfo'));
  const fromBody = parseFloat(info?.retryDelay) * 1000;
  const fromHeader = parseFloat(res?.headers.get('retry-after')) * 1000;
  const asked = fromBody || fromHeader || 0;
  return Math.max(asked, 1500 * 2 ** attempt) + Math.random() * 500;
}

const isDailyQuota = (body) =>
  !!body?.error?.details?.some((d) => d.violations?.some((v) => /PerDay/i.test(`${v.quotaId} ${v.quotaMetric}`)));

// parts: generateContent içerik parçaları. JSON olarak çözülmüş yanıtı döndürür.
// onModel: yanıtı gerçekten veren modeli bildirir (yedek model kullanılmış olabilir).
export async function generate({ model: chosen, system, parts, schema, signal, onModel, test = false }) {
  const key = await getKey();
  if (!key) throw new ApiError('nokey', 'Önce Gemini API anahtarını gir.', true);
  await acquire();
  try {
    let model = await available(chosen);
    // Sıradaki modele geçer; true dönerse deneme sayısı baştan başlar.
    const switchModel = async (why, ms) => {
      if (test) return false;
      await markBusy(model, why, ms);
      if (!MODELS[model].next) return false;
      model = await available(MODELS[model].next);
      return true;
    };
    const pause = async (ms, why) => {
      waitNote = `${shortName(model)} ${why}. ${Math.round(ms / 1000)} sn sonra yeniden denenecek.`;
      try { await sleep(ms, signal); } finally { waitNote = ''; }
    };
    let budget = test ? 1 : 5;
    for (let attempt = 0; ; attempt++) {
      if (!budget--) throw new ApiError('limit', 'Deneme sınırına ulaşıldı.', true);
      // Bir başka istek beklerken ortak model durumu değişmiş olabilir.
      const busy = await busyMap();
      const next = await available(model, busy);
      if (next !== model) {
        model = next;
        attempt = 0; // Toplam istek bütçesi aynı kalır.
      }
      if (busy[model]) throw new ApiError('quota', 'Modeller beklemede. Daha sonra tekrar dene.', true);
      if (key !== await getKey()) throw new ApiError('key', 'Anahtar değişti.', true);
      if (signal?.aborted) throw new ApiError('cancelled', 'Durduruldu');
      if (!(await reserveRequest(model, signal))) {
        if (signal?.aborted) throw new ApiError('cancelled','Durduruldu');
        throw new ApiError('limit', 'Belirlediğin günlük istek sınırı doldu.', true);
      }
      const last = !budget || attempt >= MAX_ATTEMPTS - 1;
      let res, body;
      try {
        res = await fetch(`${ENDPOINT}${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          credentials: 'omit',
          signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])]),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseSchema: schema,
              maxOutputTokens: 16384,
              thinkingConfig: { thinkingLevel: MODELS[model].thinking },
            },
          }),
        });
        body = res.ok ? await res.json() : await res.json().catch(() => null); // yarıda kesilen yanıt yeniden denenir
      } catch (e) {
        if (signal?.aborted) throw new ApiError('cancelled', 'Durduruldu');
        if (e?.name === 'TimeoutError' && (await switchModel('yanıt vermiyor', BUSY_TIME))) { attempt = -1; continue; }
        if (last) throw new ApiError('network', 'Gemini\'ye ulaşılamadı. İnternet bağlantını denetle.', true);
        await pause(retryAfter(null, null, attempt), 'için bağlantı kurulamadı');
        continue;
      }

      if (res.ok) {
        onModel?.(model);
        await addTokens(model, body?.usageMetadata);
        return parse(body);
      }
      if (res.status === 400 && /API key/i.test(body?.error?.message || '')) {
        throw new ApiError('badkey', 'API anahtarı geçersiz.', true);
      }
      if (res.status === 401 || res.status === 403) {
        throw new ApiError('badkey', 'API anahtarı reddedildi. Anahtarı ve iznini denetle.', true);
      }
      if (res.status === 404 && (await switchModel('bulunamadı', BUSY_TIME_LONG))) { attempt = -1; continue; }
      if (res.status === 404) throw new ApiError('model', 'Seçili Gemini modeli bulunamadı. Ayarlardan diğerini seç.', true);
      if (res.status === 429) {
        const wait = retryAfter(res, body, attempt);
        const daily = isDailyQuota(body);
        if ((daily || wait > SHORT_WAIT || attempt > 0)
          && (await switchModel(daily ? 'için günlük kotan doldu' : 'için kotan doldu', daily ? untilReset() : Math.max(wait, 60000)))) { attempt = -1; continue; }
        if (daily) throw new ApiError('quota', 'Gemini günlük kotan doldu.', true);
        if (last || wait > MAX_WAIT) throw new ApiError('quota', 'Gemini istek kotası doldu. Biraz sonra yeniden başlat.', true);
        await pause(wait, 'için dakikalık kotan doldu');
        continue;
      }
      if (res.status >= 500) {
        if (last) throw new ApiError('server','Gemini yanıt vermedi.',true);
        const delay = retryAfter(res, body, attempt);
        const cooldown = res.status === 503 ? Math.max(60000, delay) : BUSY_TIME;
        // Tek bir geçici hata ana modeli devreden çıkarmasın.
        if (attempt > 0 && (await switchModel(`şu an yoğun (${res.status})`, cooldown))) { attempt = -1; continue; }
        if (delay > MAX_WAIT) throw new ApiError('server','Sunucu uzun bekleme istedi.',true);
        await pause(delay, `şu an yoğun (${res.status})`);
        continue;
      }
      throw new ApiError('request', `Gemini isteği kabul etmedi (HTTP ${res.status}).`, true);
    }
  } finally {
    release();
  }
}

function parse(body) {
  const cand = body?.candidates?.[0];
  if (body?.promptFeedback?.blockReason || !cand) throw new ApiError('blocked', 'Gemini bu görseli çevirmeyi reddetti.');
  const text = (cand.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (cand.finishReason && cand.finishReason !== 'STOP') {
    throw new ApiError(cand.finishReason === 'MAX_TOKENS' ? 'truncated' : 'blocked', 'Gemini yanıtı tamamlamadı.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError('badjson', 'Gemini yanıtı okunamadı.');
  }
}
