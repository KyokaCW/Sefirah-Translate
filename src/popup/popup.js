// Sıra önemli: yardımcılar, uyarlayıcılar (özel olanlar önce), katman, orkestratör.
const FILES = [
  'geometry.js', 'mask.js', 'layout.js',
  'adapters/webtoons.js', 'adapters/generic.js',
  'render.js', 'panel.js', 'pagetext.js', 'main.js',
].map((f) => `src/content/${f}`);

const $ = (id) => document.getElementById(id);
const bg = async (type, data = {}) => {
  const r = await chrome.runtime.sendMessage({ type, ...data });
  if (!r?.ok) throw new Error(r?.message || 'Eklenti yanıt vermedi.');
  return r.data;
};

let tab = null;
const page = (cmd) => chrome.tabs.sendMessage(tab.id, { cmd }, { frameId: 0 }).catch(() => null);

function showStatus(s) {
  const p = s?.progress;
  const el = $('status');
  el.classList.toggle('bad', s?.phase === 'error');
  $('stop').disabled = s?.phase !== 'running';
  $('toggle').disabled = !s?.site;
  $('toggle').textContent = s?.original ? 'Çeviriyi Göster' : 'Orijinali Göster';
  $('bar').hidden = !(s?.busy && p?.total);
  if (p?.total) $('bar').value = p.done / p.total;
  $('detail').textContent = '';
  if (!s || s.phase === 'idle') { el.textContent = 'Hazır'; return; }
  el.textContent = {
    error: s.message,
    stopped: 'Durduruldu',
    running: s.original ? 'Orijinal gösteriliyor, çeviri bekliyor' : s.busy ? 'Çevriliyor…' : 'Görünen bölüm çevrildi',
  }[s.phase];
  if (!s.site) return;
  if (s.title) el.textContent = s.title;
  const c = s.counts;
  const bits = [`${c.blocks} yazı çevrildi`];
  if (c.low) bits.push(`${c.low} yazı okunamadı`);
  if (c.nofit) bits.push(`${c.nofit} yazı sığmadı`);
  if (c.failed) bits.push(`${c.failed} parça başarısız: ${s.message}`);
  $('detail').textContent = [s.detail,...bits].filter(Boolean).join(' · ');
}

const num = (n) => n.toLocaleString('tr-TR');
function showInfo(i) {
  const { settings: s, usage: u } = i;
  for (const k of ['hud','retryBubble','offscreen','smart']) $(k).checked = s[k];
  $('breakdown').textContent = Object.entries(u.models || {}).map(([m,n])=>m.replace('gemini-','')+' × '+n).join(' · ');
  $('left').textContent = Math.max(0,s.dailyLimit-u.requests)+' yerel hak kaldı';
  $('auto').checked = s.auto;
  $('pageText').checked = s.pageText;
  $('fontScale').value = Math.round(s.fontScale * 100);
  $('scaleOut').textContent = `%${Math.round(s.fontScale * 100)}`;
  if (document.activeElement !== $('dailyLimit')) $('dailyLimit').value = s.dailyLimit;
  if (!$('model').options.length) for (const m of i.models) $('model').add(new Option(m.label, m.id));
  $('model').value = s.model;
  if (!$('lang').options.length) for (const l of i.languages) $('lang').add(new Option(l.label, l.id));
  $('lang').value = s.lang;
  $('start').textContent = `${i.languages.find((l) => l.id === s.lang).to} Çevir`;
  $('req').textContent = `${num(u.requests)} / ${num(s.dailyLimit)}`;
  $('reqBar').value = Math.min(1, u.requests / s.dailyLimit);
  $('cost').textContent = `${num(u.inTokens + u.outTokens)} belirteç · ücretli katmanda yaklaşık $${u.cost.toFixed(3)}`;
  $('keyState').textContent = { none: '', session: '(oturum için kayıtlı)', saved: '(bu bilgisayarda kayıtlı)' }[i.key];
  $('notice').textContent = i.notice;
  $('cache').textContent = `${num(i.cache)} kayıt`;
  if (i.key === 'none') $('settings').open = true;
}

async function save(patch) {
  showInfo(await bg('saveSettings', { patch }));
  await page('settings');
}

async function start() {
  $('start').disabled = true;
  try {
    if (!(await page('state'))) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: FILES });
    }
    showStatus(await page('start'));
  } catch {
    showStatus({ phase: 'error', message: 'Bu sayfada eklenti çalıştırılamıyor.' });
  } finally { $('start').disabled = false; }
}

$('start').onclick = start;
$('stop').onclick = async () => showStatus(await page('stop'));
$('toggle').onclick = async () => showStatus(await page('toggle'));
// Dil değişince sayfa orijinale döner; yeni istekler ancak düğmeye basılınca gider.
$('lang').onchange = async (e) => { await save({ lang: e.target.value }); await refresh(); };
for (const k of ['hud','retryBubble','offscreen','smart']) $(k).onchange = e=>save({[k]:e.target.checked});
$('auto').onchange = (e) => save({ auto: e.target.checked });
$('pageText').onchange = (e) => save({ pageText: e.target.checked });
$('fontScale').oninput = (e) => { $('scaleOut').textContent = `%${e.target.value}`; };
$('fontScale').onchange = (e) => save({ fontScale: e.target.value / 100 });
$('model').onchange = (e) => save({ model: e.target.value });
$('dailyLimit').onchange = (e) => save({ dailyLimit: Number(e.target.value) });
$('clearCache').onclick = async () => showInfo(await bg('clearCache'));

const keyMsg = (t, bad) => { $('keyMsg').textContent = t; $('keyMsg').classList.toggle('bad', !!bad); };
$('keyForm').onsubmit = async (e) => {
  e.preventDefault();
  const key = $('key').value.trim();
  if (!key) return keyMsg('Önce anahtarı yapıştır.', true);
  showInfo(await bg('setKey', { key, remember: $('remember').checked }));
  $('key').value = '';
  keyMsg('Kaydedildi.');
};
$('clearKey').onclick = async () => { showInfo(await bg('clearKey')); keyMsg('Anahtar silindi.'); };
$('testKey').onclick = async (e) => {
  e.target.disabled = true;
  keyMsg('Deneniyor…');
  try { keyMsg(`Çalışıyor. “GOOD MORNING, MY FRIEND!” → “${await bg('testKey')}”`); }
  catch (err) { keyMsg(err.message, true); }
  e.target.disabled = false;
};

async function refresh() {
  const [i, s] = await Promise.all([bg('status'), page('state')]);
  showInfo(i);
  // Sayfa betiği henüz yokken başlatma hatasını silme.
  if (s) showStatus(s);
}

[tab] = await chrome.tabs.query({ active: true, currentWindow: true });
await refresh();
setInterval(() => refresh().catch(() => {}), 800);

import {checkRelease} from './releases.js';
let checking = false;
async function check(force) {
  if (checking) return;
  checking = true;
  $('checkRelease').disabled = true;
  $('releaseStatus').textContent = 'GitHub kontrol ediliyor…';
  try { $('releaseStatus').textContent = await checkRelease(force); }
  catch { $('releaseStatus').textContent = 'Sürüm doğrulanamadı.'; }
  finally { checking = false; $('checkRelease').disabled = false; }
}
$('checkRelease').onclick = () => check(true);
$('autoCheck').checked = (await chrome.storage.local.get('autoCheck')).autoCheck === true;
$('autoCheck').onchange = async e => {
  const on = e.target.checked;
  await chrome.storage.local.set({autoCheck:on});
  if (on) check(false);
  else $('releaseStatus').textContent = '';
};
if ($('autoCheck').checked) check(false);
