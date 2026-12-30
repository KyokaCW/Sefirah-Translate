// Orkestratör: hangi parçanın ne zaman çevrileceğine karar verir. Sayfayı kaydırmaz, yenilemez.
(() => {
  const W = (globalThis.WTC ??= {});
  if (W.alive?.()) return;
  W.alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };

  let speed = 0, lastY = scrollY, lastTime = performance.now();
  addEventListener('scroll', () => {
    const now = performance.now();
    speed = Math.abs(scrollY-lastY)*1000 / (innerHeight*Math.max(16,now-lastTime));
    lastTime = now; lastY = scrollY;
  }, {passive:true});
  function distance() {
    if (!S.cfg.auto || document.hidden) return 0;
    if (!S.cfg.smart) return 4;
    const rate = performance.now()-lastTime > 1400 ? 0 : speed;
    if (rate > 5 || S.ratio >= .9) return 0;
    if (S.ratio >= .8) return 1;
    if (S.ratio >= .6 || rate < .4) return 2;
    return rate > 2 ? 6 : 4;
  }
  let controller = new AbortController();
  const current = c => c.it.el.isConnected && S.chunks.get(c.it.el) === c.entry &&
    (S.adapter.id === 'webtoons' && c.it.el.dataset.url || c.it.el.currentSrc || c.it.el.src) === c.it.url;
  const MAX_JOBS = 3;
  const PER_REQUEST = 3;     // bir istekte en çok kaç parça
  const LOW = 0.2;            // bunun altındaki güvende orijinal korunur; 0.75 altı turuncu nokta alır
  const SEND_WIDTH = 1200;

  const S = {
    phase: 'idle',           // idle | running | stopped | error
    original: false, message: '', cfg: null,
    adapter: null, layer: null, text: null, chapter: '',
    lang: '',                // sayfanın çevrildiği dil; ayar değişse de istekler bununla gider
    chunks: new Map(),       // img -> {w, h, list:[chunk]}
    picked: null,            // otomatik kapalıyken başlatma anında görünen parçalar
    lines: new Map(), glossary: new Map(),
    hits: 0, ratio: 0, jobs: 0, run: 0, textBusy: false,
    counts: { blocks: 0, low: 0, nofit: 0, failed: 0 },
  };

  async function call(type, data = {}) {
    const r = await chrome.runtime.sendMessage({ type, ...data });
    if (!r) throw Object.assign(new Error('Eklenti yanıt vermedi. Sayfayı yenileyip yeniden dene.'), { fatal: true });
    if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code, fatal: r.fatal });
    return r.data;
  }

  // ---- Görseller -----------------------------------------------------------
  const bitmaps = new Map(); // url -> Promise<ImageBitmap>; son kullanılan birkaçı tutulur
  function bitmap(url) {
    let p = bitmaps.get(url);
    if (!p) {
      p = fetch(url, { credentials: 'omit', signal: AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]) })
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); })
        .then(createImageBitmap);
      p.catch(() => { if (bitmaps.get(url) === p) bitmaps.delete(url); });
    } else bitmaps.delete(url);
    bitmaps.set(url, p);
    if (bitmaps.size > 8) {
      const [k, old] = bitmaps.entries().next().value;
      bitmaps.delete(k);
      old.then((b) => setTimeout(() => b.close(), 5000)).catch(() => {});
    }
    return p;
  }

  function sizeOf(it) {
    const el = it.el;
    if (el.complete && el.naturalWidth > 50 && (el.currentSrc || el.src) === it.url) return [el.naturalWidth, el.naturalHeight];
    const [w, h] = [parseFloat(el.getAttribute('width')), parseFloat(el.getAttribute('height'))];
    return w > 50 && h > 50 ? [Math.round(w), Math.round(h)] : null;
  }

  const touching = (a, b) => {
    if (!a || !b) return false;
    const [r, q] = [a.el.getBoundingClientRect(), b.el.getBoundingClientRect()];
    return Math.abs(q.top - r.bottom) <= 2 && Math.abs(q.left - r.left) <= 2 && Math.abs(q.width - r.width) <= 2;
  };

  function chunksOf(items, i) {
    const it = items[i];
    let e = S.chunks.get(it.el);
    if (e && e.url === it.url) return e;
    const size = sizeOf(it);
    if (!size) return null;
    if (e) S.layer.drop(it.el); // okuyucu aynı öğeye başka görsel koymuş: eski yazılar kalmasın
    const [prev, next] = [items[i - 1], items[i + 1]];
    const hasPrev = touching(prev, it) && !!sizeOf(prev), hasNext = touching(it, next) && !!sizeOf(next);
    e = { url: it.url, w: size[0], h: size[1] };
    e.list = W.planChunks(e.w, e.h, { hasPrev, hasNext }).map((c, k) => ({
      ...c, it, prev: hasPrev && k === 0 ? prev : null, next: hasNext && c.y1 > e.h ? next : null,
      entry: e, order: i + k / 100, state: 'new',
    }));
    S.chunks.set(it.el, e);
    return e;
  }

  // Parçayı komşu görsellerin kenarlarıyla birlikte tek tuvalde birleştirir.
  async function compose(c) {
    const { w, h } = c.entry;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = c.y1 - c.y0;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, canvas.height);
    const main = await bitmap(c.it.url);
    const put = (b, top, height) => g.drawImage(b, 0, top - c.y0, w, height);
    put(main, 0, h);
    for (const n of [c.prev, c.next]) {
      if (!n) continue;
      const b = await bitmap(n.url).catch(() => null);
      if (!b) continue;
      const bh = (b.height * w) / b.width;
      put(b, n === c.prev ? -bh : h, bh);
    }
    const pixels = g.getImageData(0, 0, w, canvas.height);
    const d = await crypto.subtle.digest('SHA-256', pixels.data);
    const hash = `${w}x${canvas.height}:` + Array.from(new Uint8Array(d), (v) => v.toString(16).padStart(2, '0')).join('');
    return { pixels, hash, canvas };
  }

  async function encode(c) {
    let cv = c.canvas;
    if (cv.width > SEND_WIDTH) {
      const s = document.createElement('canvas');
      s.width = SEND_WIDTH; s.height = Math.round((cv.height * SEND_WIDTH) / cv.width);
      const g = s.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(cv, 0, 0, s.width, s.height);
      cv = s;
    }
    let blob;
    if (S.cfg.offscreen && globalThis.OffscreenCanvas) {
      try {
        const surface = new OffscreenCanvas(cv.width,cv.height);
        surface.getContext('2d').drawImage(cv,0,0);
        blob = await surface.convertToBlob({type:'image/jpeg',quality:.9});
        S.encoder = 'OffscreenCanvas';
      } catch { S.encoder = 'Canvas (yedek)'; }
    }
    if (!blob) blob = await new Promise(r => cv.toBlob(r,'image/jpeg',.9));
    if (!blob) throw new Error('JPEG');
    const url = await new Promise((res, rej) => {
      const f = new FileReader();
      f.onload = () => res(f.result); f.onerror = () => rej(f.error);
      f.readAsDataURL(blob);
    });
    return { hash: c.hash, mime: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) };
  }

  // ---- Sonucu yerleştirme --------------------------------------------------
  const usable = (b) => b.translation && b.confidence >= LOW && !W.isEcho(b.original, b.translation);
  // Yazı parçanın kesik kenarına dayanıyorsa bütünü komşu parçadadır.
  const cutOff = (c, box) => (c.y0 !== 0 && box.y0 < 4) || (c.y1 !== c.entry.h && box.y1 > c.pixels.height - 4);

  /* Yanıttaki yazıları yerleştirir. c.placed: yeri bulunan yazılar, c.low: çevrilemeden kalanlar
     (ikisi de parça koordinatında). second: ikinci bakışın yanıtı; yerleşmiş yazı yinelenmez. */
  function apply(c, res, second = false) {
    const { w, h } = c.entry;
    const all = res.blocks.map((b) => ({ ...b, box: W.toPixels(b.box, w, c.pixels.height), lines: b.original.split('\n').length }));
    for (const b of all) {
      if (cutOff(c, b.box)) continue;
      const twin = c.placed.find((o) => W.sameText(o, b) || (second && W.sameBlock(o, b)));
      if (twin && !(second && twin.partial)) continue;
      const leave = () => { if (!c.low.some((o) => W.sameText(o, b))) c.low.push({ box: b.box, original: b.original, sure: b.confidence >= LOW }); };
      if (!usable(b)) { leave(); continue; }
      const a = W.analyze(c.pixels, b, c.placed.filter((o) => o !== twin).map((o) => o.box), all.filter((o) => o !== b));
      if (!a) { leave(); continue; } // yazının yeri bulunamadı: yanlış yeri bozma
      if (cutOff(c, a.box)) continue;
      c.low = c.low.filter((o) => !W.sameText(o, b) && W.overlap(o.box, a.box) < 0.3);
      const seat = { box: a.box, original: b.original, partial: a.partial };
      if (a.partial) {
        if (!twin) c.placed.push(seat);
        continue; // Doğrulanmamış maskeyi komşu parçaya da aktarma.
      }
      const up = (v) => ({ ...v, y0: v.y0 + c.y0, y1: v.y1 + c.y0 });
      const block = {
        ...b, ...a, box: up(a.box),
        patch: a.patch && { ...a.patch, y: a.patch.y + c.y0 },
        area: { ...up(a.area), cy: a.area.cy + c.y0, top: a.area.top + c.y0 },
      };
      // Sınırdaki yazıyı, ortası hangi parçadaysa o yerleştirir; o parça yazıyı görmemişse bu parça.
      const mid = (block.box.y0 + block.box.y1) / 2;
      const side = mid < c.core0 ? -1 : mid >= c.core1 ? 1 : 0;
      if (!side) {
        seat.item = put(c, block, twin?.item);
        if (twin && !seat.item) continue; // tamamı sığmadı: ilk bakıştaki çeviri kalsın
      }
      if (twin) { // ilk bakışta balonun yalnızca bir bölümü okunmuştu
        c.placed = c.placed.filter((o) => o !== twin);
        c.spare = c.spare.filter((o) => o.seat !== twin);
      }
      c.placed.push(seat);
      if (side) c.spare.push({ side, block, seat });
    }
    for (const g of res.glossary || []) if (!S.glossary.has(g.source.toLowerCase())) S.glossary.set(g.source.toLowerCase(), g);
  }
  // Yazıyı çizer; aynı yazı zaten çizilmişse onu döndürür. old: sığarsa yerine geçilecek eski çizim.
  function put(c, block, old) {
    const { w, h } = c.entry;
    if (!current(c)) return null;
    const same = S.layer.find(c.it.el, w, h, block, old);
    if (same) return same;
    const item = S.layer.add(c.it.el, w, h, block, S.cfg.fontScale);
    if (item && old) S.layer.remove(old); else if (item) S.counts.blocks++; else S.counts.nofit++;
    if (!S.lines.has(c.order)) S.lines.set(c.order, []);
    S.lines.get(c.order).push({ en: block.original.replace(/\s+/g, ' '), tr: block.translation });
    return item;
  }
  function neighbour(c, side) {
    const beside = c.entry.list[c.entry.list.indexOf(c) + side];
    if (beside) return beside;
    const e = S.chunks.get((side < 0 ? c.prev : c.next)?.el);
    return e ? e.list.at(side < 0 ? -1 : 0) : null;
  }
  // Komşu parça bittiği hâlde sınırdaki yazı yerleşmemişse elde bekleyen yerleştirilir.
  function useSpares() {
    for (const e of S.chunks.values()) for (const c of e.list) {
      if (!c.spare?.length) continue;
      c.spare = c.spare.filter(({ side, block }) => {
        const n = neighbour(c, side);
        const over = n ? n.state === 'done' || n.state === 'failed' || (S.picked && !S.picked.has(n)) : !!S.picked;
        if (over) put(c, block);
        return !over;
      });
    }
  }
  function finish(c) {
    S.counts.low += (c.low?.length || 0) + (c.placed?.filter(b=>b.partial).length || 0);
    c.state = 'done';
    c.pixels = c.canvas = c.placed = c.low = null;
  }

  const context = (order) => ({
    series: S.adapter.series(),
    context: [...S.lines].filter(([o]) => o < order).sort((a, b) => a[0] - b[0]).flatMap(([, l]) => l).slice(-10),
    glossary: [...S.glossary.values()].slice(-60),
  });

  // ---- Kuyruk --------------------------------------------------------------
  function wanted() {
    const items = S.adapter.images();
    const vh = innerHeight;
    const ahead = distance();
    const end = vh * (1 + ahead);
    const out = [];
    items.forEach((it, i) => {
      const r = it.el.getBoundingClientRect();
      if (!r.width || r.bottom < (S.cfg.auto ? -vh : 0) || r.top > end) return;
      const e = chunksOf(items, i);
      if (!e) return;
      const k = r.height / e.h;
      for (const c of e.list) {
        const [t, b] = [r.top + c.core0 * k, r.top + c.core1 * k];
        if (b < (S.cfg.auto ? -vh : 0) || t > end || (S.picked && !S.picked.has(c))) continue;
        c.visible = t < vh && b > 0;
        if (!ahead && !c.visible) continue;
        c.near = t < end;
        out.push(c);
      }
    });
    return out;
  }

  const live = (run) => S.phase === 'running' && S.run === run;

  async function pump() {
    if (document.hidden || S.phase !== 'running' || S.original) return;
    if (S.jobs) badge();
    if (!W.alive()) { S.phase = 'stopped'; return; }
    if (S.adapter.chapter() !== S.chapter) { stop(); return; }
    const run = S.run;

    if (S.checking) return;
    if (!S.jobs && !S.cfg.pageText && !S.refresh && !wanted().some(c=>c.state==='new' && c.near)) return;
    S.checking = true;
    try {
      const info = await call('budget');
      if (!live(run)) return;
      S.ratio = info.ratio; S.info = info; S.refresh = false;
    } catch (e) { if (live(run)) halt(e); return; }
    finally { S.checking = false; }
    if (document.hidden || S.original) return;
    while (S.jobs < (S.cfg.smart && S.ratio >= .8 ? 1 : MAX_JOBS) && live(run) && !S.original) {
      const todo = wanted().filter((c) => c.state === 'new').sort((a,b) => Number(b.visible)-Number(a.visible) || a.order-b.order);
      if (!todo.some((c) => c.near)) break;
      // Görünen parçalar az parçalı, dolayısıyla hızlı istekle; ileridekiler toplu gider.
      const seen = todo.filter((c) => c.visible);
      const batch = seen.length ? seen.slice(0, 1) : todo.slice(0, PER_REQUEST);
      batch.forEach((c) => (c.state = 'busy'));
      if (!S.jobs) S.stage = 'Görseller hazırlanıyor';
      S.jobs++;
      work(batch, run).finally(() => { if (!live(run)) return; S.jobs--; S.refresh = true; if (S.layer) useSpares(); badge(); schedule(); });
    }
    if (S.cfg.pageText && !S.textBusy && !S.jobs && !wanted().some(c => c.state === 'new' && c.near)) pumpText(run);
    badge();
  }

  async function work(batch, run) {
    try {
      const ready = [];
      await Promise.all(batch.map(async (c) => {
        let r;
        try { r = await compose(c); } catch { if (S.run === run) fail(c, 'Bu sitenin görselleri okunamadı.', 2000); return; }
        if (S.run !== run) return; // bu arada durduruldu veya yeniden başlatıldı
        Object.assign(c, r, { placed: [], low: [], spare: [] });
        if (W.isBlank(c.pixels)) finish(c); else ready.push(c);
      }));
      if (S.run !== run) return;
      if (!ready.length) return;
      ready.sort((a, b) => a.order - b.order);
      const hit = await call('cacheGet', { hashes: ready.map((c) => c.hash), lang: S.lang });
      const miss = [];
      const repairs = [];
      if (S.run !== run) return;
      ready.forEach((c, i) => { if (!current(c)) { release([c]); return; } if (hit[i]) { S.hits++; accept(c, hit[i], repairs); } else miss.push(c); });
      if (!miss.length) { await repair(repairs, run); return; }
      if (!live(run) || document.hidden || S.original) { release(ready); return; }
      const items = await Promise.all(miss.map(encode));
      if (!live(run) || document.hidden || S.original) { if (S.run === run) release(ready); return; }
      S.stage = "Gemini çeviriyor"; badge();
      const res = await call('translateImages', { items, lang: S.lang, context: context(miss[0].order) });
      if (S.run !== run) return;
      miss.forEach((c, i) => (res[i]?.error || !res[i] ? fail(c, res[i]?.error || 'Gemini bu parça için yanıt vermedi.', 500, res[i]?.terminal) : accept(c, res[i], repairs)));
      await repair(repairs, run);
    } catch (e) {
      if (S.run !== run) return;
      release(batch);
      if (e.code === 'cancelled') return;
      halt(e);
    }
  }
  // Tek bir kaçak bölge için yalnızca çevresindeki pikselleri yeniden gönder.
  // Belirsiz veya birleşik alanlarda sayfanın bağlamını koru.
  function focusRegion(c, known) {
    if (c.low.length || c.placed.some(o => o.partial)) return null;
    const {width, height} = c.pixels;
    const missing = W.localCandidates(c.pixels).filter(b => {
      const mid = (b.y0 + b.y1) / 2 + c.y0;
      return mid >= c.core0 && mid < c.core1 && !known.some(o => W.overlap(o, b) > .5);
    });
    if (missing.length !== 1) return null;
    const b = missing[0];
    const pad = Math.max(32, Math.min(96, b.y1 - b.y0));
    const x = Math.max(0, b.x0 - pad), y = Math.max(0, b.y0 - pad);
    const w = Math.min(width, b.x1 + pad) - x, h = Math.min(height, b.y1 + pad) - y;
    if (w*h > width*height*.7) return null;
    return {x,y,w,h,target:b};
  }

  function cropSource(c, {x,y,w,h}) {
    const canvas = document.createElement('canvas');
    const scale = Math.min(3, Math.max(1, 480/Math.max(w,h)));
    canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
    canvas.getContext('2d').drawImage(c.canvas,x,y,w,h,0,0,canvas.width,canvas.height);
    return {canvas};
  }

  // Önbellekte koordinatlar kırpılmış görsele göre kalır. Çizim için bir kopyayı dönüştür.
  function restoreRegion(c, result, {x,y,w,h,target}) {
    const {width,height} = c.pixels;
    const blocks = result.blocks.map(b => {
      const [t,l,d,r] = b.box;
      return {...b,box:[(1000*y+t*h)/height,(1000*x+l*w)/width,
        (1000*y+d*h)/height,(1000*x+r*w)/width]};
    }).filter(b => W.overlap(W.toPixels(b.box,width,height),target) > .35);
    return {...result,blocks};
  }

  function accept(c, res, repairs) {
    if (!current(c)) return release([c]);
    apply(c, res);
    // İkinci istek yalnızca çevrilmeden kalan yazı olduğuna dair kanıt varsa gider.
    const known = [...c.placed, ...c.low.filter((o) => !o.sure)].map((o) => o.box);
    const missed = c.low.length > 0 || c.placed.some((o) => o.partial)
      || W.missingText(c.pixels, known, c.core0 - c.y0, c.core1 - c.y0);
    if (missed) repairs.push({ c, res, region: focusRegion(c,known) }); else finish(c);
  }
  async function repair(entries, run) {
    if (!entries.length) return;
    try {
      S.stage = 'Eksik yazılar kontrol ediliyor'; badge();
      const hashes = entries.map((e) => e.c.hash + ':repair071:' + JSON.stringify(e.region) + ':' + e.res.blocks.map(b=>b.box.join(',')).join(';'));
      const cached = await call('cacheGet', { hashes, lang: S.lang });
      for (let i = 0; i < entries.length; i++) {
        const { c, res, region } = entries[i];
        let result = cached[i];
        if (!live(run)) break;
        if (!result) {
          if (document.hidden || S.original) { release([c]); continue; }
          if (!current(c)) { release([c]); continue; }
          S.stage = region ? 'Eksik alan büyütülüp okunuyor' : 'Eksik yazılar yeniden okunuyor';
          badge();
          const item = { ...(await encode(region ? cropSource(c,region) : c)), hash: hashes[i] };
          if (!live(run)) break;
          if (document.hidden || S.original) { release([c]); continue; }
          const done = (b) => c.placed.some((o) => !o.partial && o.original === b.original);
          [result] = await call('translateImages', { items: [item], lang: S.lang, context: { ...context(c.order),
            repair: region ? [] : res.blocks.map((b) => ({ box: b.box, original: b.original, translated: done(b) })) } });
        }
        if (!live(run)) break;
        if (current(c) && result && !result.error) {
          apply(c, region ? restoreRegion(c,result,region) : result, true);
        }
        if (region && !c.placed.some(o => W.overlap(o.box,region.target) > .35) && !c.low.length) {
          c.low.push({box:region.target});
        }
        finish(c);
      }
    } catch (e) {
      if (S.run === run && e.fatal && e.code !== 'cancelled') halt(e);
    } finally {
      // İlk bakışın çevirileri yerinde durur; ikinci bakış tamamlanmadıysa parça bitmiş sayılır.
      if (S.run === run) for (const { c } of entries) if (c.state === 'busy') finish(c);
    }
  }
  const release = (list) => list.forEach((c) => { if (c.state === 'busy') { c.state = 'new'; c.pixels = c.canvas = null; } });
  // Geçici hatada parça bir kez kendiliğinden yeniden denenir.
  function fail(c, msg, wait = 500, terminal = false) {
    c.pixels = c.canvas = null;
    if (!terminal && !c.tried) {
      c.tried = true; c.state = 'wait';
      setTimeout(() => { if (c.state === 'wait') { c.state = 'new'; schedule(); } }, wait);
      return;
    }
    c.state = 'failed'; S.counts.failed++; S.message = msg;
  }

  function halt(e) {
    abandon(); // anahtar veya kota hatasında sıradaki istekler de gitmesin
    S.phase = 'error';
    S.message = W.alive() ? e.message : 'Eklenti güncellendi. Sayfayı yenileyip yeniden başlat.';
    badge();
  }

  async function pumpText(run) {
    if (!S.cfg.pageText || S.textBusy || (!S.cfg.auto && S.manualText)) return;
    S.manualText = true;
    S.textBusy = true;
    try {
      await S.text.run((texts) => { badge(); return call('translateTexts', { texts, lang: S.lang }); }, S.cfg.auto ? null : S.manualNodes,
        () => live(run) && S.cfg.pageText && S.adapter.chapter() === S.chapter);
    } catch (e) {
      if (S.run === run && e.fatal && e.code !== 'cancelled') halt(e);
    } finally { if (live(run)) { S.textBusy = false; badge(); } }
  }

  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; pump(); }, 65);
  }
  addEventListener('scroll', schedule, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
  addEventListener('resize', schedule, { passive: true });
  // Kaydırma olmadan sonradan beliren başlık, yorum ve görseller için seyrek denetim.
  setInterval(() => { if (S.phase === 'running' && !S.original && !document.hidden) schedule(); }, 700);

  // ---- Komutlar ------------------------------------------------------------
  function progress() {
    if (!S.adapter) return { done: 0, total: 0 };
    let done = 0, total = 0;
    for (const e of S.chunks.values()) for (const c of e.list) {
      if (c.state === 'new' && (S.phase !== 'running' || !c.near || (S.picked && !S.picked.has(c)))) continue;
      total++;
      if (c.state === 'done' || c.state === 'failed') done++;
    }
    return { done, total };
  }
  W.retryEnabled = () => S.cfg?.retryBubble && S.phase === 'running' && !S.original;
  W.retryBubble = async (frame,block) => {
    if (!W.retryEnabled() || S.bubble) return;
    const run = S.run;
    S.bubble = true; S.feedback = ''; badge();
    try {
      const value = await call('translateBubble',{original:block.original, lang:S.lang});
      if (!live(run) || !frame.blocks.includes(block) || !block.node.isConnected) return;
      const before = block.translation;
      block.translation = W.matchCase(block.original,value,S.lang);
      if (!value || !S.layer.draw(frame,block,S.cfg.fontScale)) {
        block.translation = before;
        S.feedback = 'Önceki çeviri korundu';
      } else S.feedback = 'Balon güncellendi';
    } catch (e) { if (live(run)) S.feedback = e.message; }
    finally { if (live(run)) { S.bubble = false; S.refresh = true; badge(); schedule(); } }
  };
  function snapshot() {
    const p = progress();
    const pending = [...S.chunks.values()].some(e => e.list.some(c => c.state === 'wait'));
    const busy = !!(S.jobs || S.textBusy || S.bubble || pending);
    const title = S.phase === 'error' ? S.message : S.phase === 'stopped' ? 'Durduruldu'
      : S.original ? 'Özgün görünüm' : S.bubble ? 'Balon çevriliyor'
      : S.textBusy ? 'Sayfa metni çevriliyor' : S.jobs ? S.stage : pending ? 'Tekrar bekleniyor'
      : S.counts.failed || S.counts.low || S.counts.nofit ? 'Eksik alanlar var' : 'Görünen sıra tamamlandı';
    const i = S.info;
    const detail = [
      p.done + '/' + p.total + ' işlendi', S.hits + ' önbellek',
      i && i.model.replace('gemini-','') + ' · ' + i.requests + '/' + i.dailyLimit + ' yerel',
      S.cfg?.auto && distance() + ' ekran ileri', S.encoder, i?.note, S.feedback,
      S.counts.low && S.counts.low + ' özgün bırakıldı', S.counts.failed && S.message
    ].filter(Boolean).join(' · ');
    return {phase:S.phase,original:S.original,message:S.message,busy,title,detail,
      progress:p,counts:S.counts,site:S.adapter?.id || null};
  }
  let previousBadge;
  function badge() {
    if (!W.alive()) return;
    const s = snapshot();
    W.panel(S.cfg?.hud && S.phase !== 'idle',s,stop);
    const text = S.phase === 'error' ? '!' : S.phase !== 'running' || S.original ? ''
      : s.busy ? '…' : S.counts.failed || S.counts.low || S.counts.nofit ? '?' : '✓';
    if (text === previousBadge) return;
    previousBadge = text;
    chrome.runtime.sendMessage({type:'badge',text,error:S.phase === 'error'}).catch(()=>{});
  }

  async function start() {
    S.cfg = await call('config');
    if (!S.cfg.hasKey) { S.phase = 'error'; S.message = 'Önce Gemini API anahtarını gir.'; return; }
    const adapter = W.adapters.find((a) => a.matches());
    if (!adapter) { S.phase = 'error'; S.message = 'Bu sayfada webtoon görseli bulunamadı.'; return; }
    if (!S.layer || S.chapter !== adapter.chapter() || !S.layer.host.isConnected || S.lang !== S.cfg.lang) {
      if (S.layer) reset();
      S.adapter = adapter;
      S.chapter = adapter.chapter();
      S.lang = S.cfg.lang;
      S.hits = 0;
      S.layer = new W.Layer(adapter.container(), S.lang);
      S.text = new W.PageText(adapter);
    }
    // Başarısız parçalar yalnızca kullanıcı yeniden başlatınca bir daha denenir.
    const again = S.phase === 'running'; // sürerken basılırsa giden istekler korunur
    for (const e of S.chunks.values()) for (const c of e.list) if (c.state === 'failed' || (!again && c.state === 'busy')) { c.state = 'new'; c.tried = false; }
    S.counts.failed = 0;
    if (!again) S.run++;
    S.refresh = true; S.phase = 'running'; S.message = ''; S.feedback = '';
    pick();
    toggle(false);
  }
  // Süren işi bırakır ve sayfayı orijinal hâline döndürür.
  function reset() {
    abandon();
    S.layer.destroy();
    S.text.show(false);
    S.layer = S.text = S.adapter = null;
    S.phase = 'idle'; S.original = false; S.message = '';
    S.chunks.clear(); S.lines.clear(); S.glossary.clear();
    S.counts = { blocks: 0, low: 0, nofit: 0, failed: 0 };
    badge();
  }
  function pick() {
    S.manualText = false;
    S.picked = null;
    if (!S.cfg.auto) { S.picked = new Set(wanted()); S.manualNodes = S.cfg.pageText ? S.text.collect().map(n=>[n,n.nodeValue]) : []; }
  }
  function abandon() {
    controller.abort(); controller = new AbortController(); bitmaps.clear();
    S.jobs = 0; S.textBusy = false; S.bubble = false;
    S.run++;
    for (const e of S.chunks.values()) release(e.list);
    if (W.alive()) chrome.runtime.sendMessage({ type: 'cancel' }).catch(() => {});
  }
  function stop() {
    abandon();
    if (S.phase === 'running') S.phase = 'stopped';
    badge();
  }
  function toggle(original) {
    S.original = original;
    S.layer?.show(!original);
    S.text?.show(!original && S.cfg.pageText);
    if (original && W.alive()) badge(); else schedule();
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    const run = {
      start, stop,
      toggle: () => toggle(!S.original),
      state: () => {},
      settings: async () => {
        const old = S.cfg;
        S.cfg = await call('config');
        if (!S.layer) return;
        S.refresh = true;
        if (S.lang !== S.cfg.lang) return reset();
        if (old.fontScale !== S.cfg.fontScale) S.layer.rescale(S.cfg.fontScale);
        if (old.pageText !== S.cfg.pageText) S.text.show(S.cfg.pageText && !S.original);
        if (old.auto !== S.cfg.auto && live(S.run)) pick();
        badge();
        schedule();
      },
    }[msg?.cmd];
    if (!run) return;
    Promise.resolve(run()).catch(halt).then(() => reply(snapshot()));
    return true;
  });
})();
