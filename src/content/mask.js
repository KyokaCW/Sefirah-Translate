/* Piksel çözümlemesi. Yazıyı "kutuyu beyaza boyayarak" değil, harf piksellerini
   tek tek bulup yalnızca onları zemin rengiyle doldurarak kaldırır. Balon
   çizgisine veya çizime değen hiçbir piksel maskeye girmez. */
(() => {
  const W = (globalThis.WTC ??= {});
  const TOL = 40;          // zeminden bu kadar sapan piksel "mürekkep" sayılır
  const TOL_OBST = 60;     // yerleşimde engel sayılması için gereken sapma

  const clampBox = (b, w, h) => ({
    x0: Math.max(0, Math.floor(b.x0)), y0: Math.max(0, Math.floor(b.y0)),
    x1: Math.min(w, Math.ceil(b.x1)), y1: Math.min(h, Math.ceil(b.y1)),
  });
  const grow = (b, dx, dy = dx) => ({ x0: b.x0 - dx, y0: b.y0 - dy, x1: b.x1 + dx, y1: b.y1 + dy });

  function dominant(img, b, hole) {
    const { data, width } = img;
    const out = (x, y) => !hole || x < hole.x0 || x >= hole.x1 || y < hole.y0 || y >= hole.y1;
    const bins = new Uint32Array(4096);
    for (let y = b.y0; y < b.y1; y++) {
      for (let x = b.x0, i = (y * width + x) * 4; x < b.x1; x++, i += 4) {
        if (out(x, y)) bins[((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4)]++;
      }
    }
    let best = 0;
    for (let i = 1; i < 4096; i++) if (bins[i] > bins[best]) best = i;
    const seed = [((best >> 8) & 15) * 16 + 8, ((best >> 4) & 15) * 16 + 8, (best & 15) * 16 + 8];
    // Kovanın çevresindeki piksellerin ortalaması gerçek zemin rengini verir.
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = b.y0; y < b.y1; y++) {
      for (let x = b.x0, i = (y * width + x) * 4; x < b.x1; x++, i += 4) {
        if (out(x, y) && Math.abs(data[i] - seed[0]) < 20 && Math.abs(data[i + 1] - seed[1]) < 20 && Math.abs(data[i + 2] - seed[2]) < 20) {
          sum[0] += data[i]; sum[1] += data[i + 1]; sum[2] += data[i + 2]; n++;
        }
      }
    }
    return sum.map((s) => Math.round(s / Math.max(1, n)));
  }

  const lum = ([r, g, b]) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contrast = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const unhex = (s) => (s ? [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)) : null);
  const readable = (bg) => (lum(bg) > 0.35 ? [17, 17, 17] : [255, 255, 255]);
  const quantile = (arr, q) => arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * q))];

  function components(ink, w, h) {
    const label = new Int32Array(w * h);
    const list = [];
    const stack = [];
    for (let s = 0; s < ink.length; s++) {
      if (!ink[s] || label[s]) continue;
      const id = list.length + 1;
      const c = { id, n: 0, x0: w, y0: h, x1: 0, y1: 0, edge: false };
      label[s] = id;
      stack.push(s);
      while (stack.length) {
        const p = stack.pop();
        const x = p % w, y = (p / w) | 0;
        c.n++;
        if (x < c.x0) c.x0 = x; if (x + 1 > c.x1) c.x1 = x + 1;
        if (y < c.y0) c.y0 = y; if (y + 1 > c.y1) c.y1 = y + 1;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) c.edge = true;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (ink[q] && !label[q]) { label[q] = id; stack.push(q); }
        }
      }
      list.push(c);
    }
    return { label, list };
  }

  const letters = (t) => (t.match(/[\p{L}\p{N}]/gu) || []).length;
  const gap1 = (a0, a1, b0, b1) => Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));
  const share01 = (a0, a1, b0, b1) => (Math.min(a1, b1) - Math.max(a0, b0)) / Math.max(1, Math.min(a1 - a0, b1 - b0));
  const union = (list) => ({
    x0: Math.min(...list.map((c) => c.x0)), y0: Math.min(...list.map((c) => c.y0)),
    x1: Math.max(...list.map((c) => c.x1)), y1: Math.max(...list.map((c) => c.y1)),
  });
  function groups(n, link) {
    const p = Array.from({ length: n }, (_, i) => i);
    const root = (i) => { while (p[i] !== i) i = p[i] = p[p[i]]; return i; };
    link((i, j) => { p[root(i)] = root(j); });
    const m = new Map();
    for (let i = 0; i < n; i++) { const r = root(i); if (!m.has(r)) m.set(r, []); m.get(r).push(i); }
    return [...m.values()];
  }

  /* Modelin kutusu birkaç satır kayık ya da dar gelebilir; yalnızca ipucudur.
     Çevredeki harfler satırlara, satırlar paragraflara toplanır; özgün metnin harf
     sayısına ve kutunun yerine en çok uyan paragraf BÜTÜN olarak seçilir. */
  function locate(img, box, bg, block, claimed, near) {
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    let win = clampBox(grow(box, Math.max(110, bw * 0.7), Math.max(110, bh * 1.4)), img.width, img.height);
    // Bulunan yazı pencere kenarına dayanıyorsa satırın devamı dışarıda kalmış olabilir: genişlet.
    for (let k = 0; ; k++) {
      const hit = search(img, box, bg, block, claimed, near, win);
      if (!hit || k === 4) return hit;
      const b = union(hit.lines), m = quantile(hit.lines.map((l) => l.h), 0.5) * 2.5;
      const next = clampBox({
        x0: win.x0 - (b.x0 < m ? 200 : 0), y0: win.y0 - (b.y0 < m ? 120 : 0),
        x1: win.x1 + (b.x1 > hit.ww - m ? 200 : 0), y1: win.y1 + (b.y1 > hit.wh - m ? 120 : 0),
      }, img.width, img.height);
      if (next.x0 === win.x0 && next.y0 === win.y0 && next.x1 === win.x1 && next.y1 === win.y1) return hit;
      win = next;
    }
  }

  function search(img, box, bg, block, claimed, near, win, anchor) {
    const { data, width, height } = img;
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    const ww = win.x1 - win.x0, wh = win.y1 - win.y0;
    const dev = (i) => Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));
    const ink = new Uint8Array(ww * wh);
    for (let y = 0; y < wh; y++) for (let x = 0; x < ww; x++) if (dev(((y + win.y0) * width + x + win.x0) * 4) > TOL) ink[y * ww + x] = 1;
    const { label, list } = components(ink, ww, wh);
    const local = { x0: box.x0 - win.x0, y0: box.y0 - win.y0, x1: box.x1 - win.x0, y1: box.y1 - win.y0 };
    const taken = claimed.map((o) => ({ x0: o.x0 - win.x0 - 3, y0: o.y0 - win.y0 - 3, x1: o.x1 - win.x0 + 3, y1: o.y1 - win.y0 + 3 }));
    const cut = (c) => (c.x0 === 0 && win.x0 > 0) || (c.y0 === 0 && win.y0 > 0) || (c.x1 === ww && win.x1 < width) || (c.y1 === wh && win.y1 < height);
    const free = list.filter((c) => {
      const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
      // Birleşik balonlarda aynı satırdaki komşu metni ve balon çizgisini dışarıda tut.
      if (anchor) {
        const h = anchor.glyph;
        const pad = (c.y1 - c.y0 < h * 0.6 ? 1.8 : 0.65) * h;
        if (cx < local.x0 - pad || cx > local.x1 + pad || cy < local.y0 - h * 0.35 ||
            cy > local.y1 + h * 0.35 || c.y1 - c.y0 > h * 1.8) return false;
      }
      return !cut(c) && !taken.some((t) => cx > t.x0 && cx < t.x1 && cy > t.y0 && cy < t.y1);
    });
    const maxH = Math.max(140, bh * 0.8);
    const glyphs = free.filter((c) => {
      const w = c.x1 - c.x0, h = c.y1 - c.y0;
      return h >= (anchor ? Math.min(8, anchor.glyph * 0.7) : 8) && h <= maxH && w <= h * 9 && c.n >= 12 && c.n / (w * h) > 0.1;
    }).sort((p, q) => p.x0 - q.x0);
    // Bu kadar çok öbek yazı değil, taramalı çizimdir; tek tek karşılaştırmak sayfayı dondurur.
    if (glyphs.length > 1200) return null;
    const isGlyph = new Uint8Array(list.length + 1);
    for (const c of free) if (c.y1 - c.y0 <= maxH && c.x1 - c.x0 <= maxH * 3) isGlyph[c.id] = 1;
    // İki öbek arasında balon çizgisi veya çizim var mı?
    const wall = (xa, ya, xb, yb) => {
      const n = Math.max(Math.abs(xb - xa), Math.abs(yb - ya));
      for (let k = 0; k <= n; k++) {
        const id = label[Math.round(ya + ((yb - ya) * k) / Math.max(1, n)) * ww + Math.round(xa + ((xb - xa) * k) / Math.max(1, n))];
        if (id && !isGlyph[id]) return true;
      }
      return false;
    };

    // Tire, üç nokta gibi alçak işaretler iki öbeği aynı satırda bağlar ("EP 50 - UNDER").
    const small = free.filter((c) => c.n >= 4 && c.x1 - c.x0 <= maxH && !glyphs.includes(c));
    const bridge = (p, q, h) => small.length < 1500 && q.x0 > p.x1 && q.x0 - p.x1 <= h * 3 && small.some((c) =>
      c.x0 >= p.x1 - 2 && c.x1 <= q.x0 + 2 && c.x0 - p.x1 <= h * 1.3 && q.x0 - c.x1 <= h * 1.3 && c.y0 >= Math.min(p.y0, q.y0) - 2 && c.y1 <= Math.max(p.y1, q.y1) + h * 0.3);
    const lines = groups(glyphs.length, (join) => {
      for (let i = 0; i < glyphs.length; i++) for (let j = i + 1; j < glyphs.length; j++) {
        const [p, q] = [glyphs[i], glyphs[j]];
        const hp = p.y1 - p.y0, hq = q.y1 - q.y0, h = Math.max(hp, hq);
        if (q.x0 - p.x0 > maxH * 11) break;
        if (Math.min(hp, hq) / h < 0.45 || share01(p.y0, p.y1, q.y0, q.y1) < 0.5) continue;
        if (gap1(p.x0, p.x1, q.x0, q.x1) > h * 1.15 && !bridge(p, q, h)) continue;
        const y = Math.round((Math.max(p.y0, q.y0) + Math.min(p.y1, q.y1)) / 2);
        if (q.x0 > p.x1 && wall(p.x1, y, q.x0 - 1, y)) continue;
        join(i, j);
      }
    }).map((g) => {
      const comps = g.map((i) => glyphs[i]);
      const h = quantile(comps.map((c) => c.y1 - c.y0), 0.6);
      return { ...union(comps), comps, h, n: comps.filter((c) => c.y1 - c.y0 > h * 0.55).length };
    });
    if (!lines.length) return null;

    const paras = groups(lines.length, (join) => {
      for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
        const [p, q] = lines[i].y0 <= lines[j].y0 ? [lines[i], lines[j]] : [lines[j], lines[i]];
        const h = Math.max(p.h, q.h);
        if (Math.min(p.h, q.h) / h < 0.6 || q.y0 - p.y1 > h * 1.15 || share01(p.x0, p.x1, q.x0, q.x1) < 0.3) continue;
        const x = Math.round((Math.max(p.x0, q.x0) + Math.min(p.x1, q.x1)) / 2);
        if (q.y0 > p.y1 && wall(x, p.y1, x, q.y0 - 1)) continue;
        join(i, j);
      }
    }).map((g) => g.map((i) => lines[i]).sort((p, q) => p.y0 - q.y0));

    const rivals = near.map((o) => ({ want: letters(o.original || ''), x0: o.box.x0 - win.x0, y0: o.box.y0 - win.y0, x1: o.box.x1 - win.x0, y1: o.box.y1 - win.y0 }));
    const want = letters(block.original || '');
    const count = (ls) => ls.reduce((a, l) => a + l.n, 0);
    const rate = (ls) => {
      const b = union(ls), n = count(ls), h = quantile(ls.map((l) => l.h), 0.5);
      const d = Math.hypot(gap1(b.x0, b.x1, local.x0, local.x1), gap1(b.y0, b.y1, local.y0, local.y1));
      const ov = W.overlap(b, local);
      const cover = (ov * Math.min((b.x1 - b.x0) * (b.y1 - b.y0), bw * bh)) / (bw * bh); // kutunun ne kadarı bu yazı
      const r = want ? Math.min(n, want) / Math.max(n, want) : 0.5;
      const rel = h / (bh / Math.max(1, block.lines || 1));
      if (d > h * 3.5 || rel < 0.25 || rel > 4 || (r < 0.4 && cover < 0.5) || (!want && cover < 0.3)) return -1;
      // Kutu bu yazıya değmiyor ama başka bir bloğun kutusu ve harf sayısı uyuyorsa yazı onundur.
      if (ov < 0.05 && rivals.some((o) => W.overlap(b, o) > 0.3 && Math.min(n, o.want) / Math.max(n, o.want) >= r)) return -1;
      return r * 0.5 + ov * 0.3 + (1 - d / (h * 3.5)) * 0.1 + (block.lines > 1 && ls.length === block.lines ? 0.1 : 0);
    };
    // Zemin gerçekten düz mü? Yazının hemen çevresi zemin renginde olmalı.
    const flat = (ls) => {
      const b = union(ls), o = clampBox(grow(b, 4), ww, wh);
      let n = 0, all = 0, inside = 0, foreign = 0;
      for (let y = o.y0; y < o.y1; y++) for (let x = o.x0; x < o.x1; x++) {
        const id = label[y * ww + x];
        if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) { if (!id) inside++; else if (!isGlyph[id]) foreign++; continue; }
        all++; if (!id) n++;
      }
      const size = (b.x1 - b.x0) * (b.y1 - b.y0);
      return (!all || n / all >= 0.7) && (anchor?.n === 1 || inside / size >= 0.2) && foreign / size < 0.05;
    };
    let best = null;
    for (const p of paras) {
      const tries = [p];
      // Paragraf fazlaysa (altındaki başka satır bitişikse) uyan satır aralığını ara.
      if (want && count(p) > want * 1.15) for (let i = 0; i < p.length; i++) for (let j = i; j < p.length; j++) if (j - i + 1 < p.length) tries.push(p.slice(i, j + 1));
      for (const t of tries) { const s = rate(t); if (s > 0 && (!best || s > best.score) && flat(t)) best = { score: s, lines: t }; }
    }
    if (!best) return null;
    // Metin eksikse aynı satırda, biraz uzakta duran öbekleri de al (geniş sözcük araları).
    for (const l of lines) {
      if (!want || best.lines.includes(l) || count(best.lines) + l.n > want * 1.15) continue;
      const m = best.lines.find((b) => share01(b.y0, b.y1, l.y0, l.y1) > 0.6 && Math.min(b.h, l.h) / Math.max(b.h, l.h) > 0.6 && gap1(b.x0, b.x1, l.x0, l.x1) <= b.h * 2.6);
      if (!m) continue;
      const y = Math.round((Math.max(m.y0, l.y0) + Math.min(m.y1, l.y1)) / 2);
      const [a, b] = l.x0 > m.x1 ? [m.x1, l.x0 - 1] : [l.x1, m.x0 - 1];
      if (b <= a || !wall(a, y, b, y)) best.lines = [...best.lines, l];
    }
    // Balon iki ayrı öbekse ve metin eksik kalıyorsa duvarla ayrılmamış yakın paragrafı da al.
    for (let more = true; more && want && count(best.lines) < want * 0.75;) {
      more = false;
      const b = union(best.lines), h = quantile(best.lines.map((l) => l.h), 0.5), n = count(best.lines);
      for (const p of paras) {
        if (best.lines.includes(p[0]) || p.some((l) => best.lines.includes(l))) continue;
        const q = union(p);
        if (gap1(b.y0, b.y1, q.y0, q.y1) > h * 3 || share01(b.x0, b.x1, q.x0, q.x1) < 0.3 || n + count(p) > want * 1.25 || !flat(p)) continue;
        const x = Math.round((Math.max(b.x0, q.x0) + Math.min(b.x1, q.x1)) / 2);
        const [y0, y1] = q.y0 >= b.y1 ? [b.y1, q.y0 - 1] : [q.y1, b.y0 - 1];
        if (y1 > y0 && wall(x, y0, x, y1)) continue;
        best.lines = [...best.lines, ...p]; more = true; break;
      }
    }
    // Nokta, ünlem, kesme, i noktası gibi küçük parçaları satırlarına ekle.
    const text = new Set(best.lines.flatMap((l) => l.comps));
    for (let pass = 0; pass < 4; pass++) for (const c of free) {
      if (text.has(c)) continue;
      const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
      for (const l of best.lines) {
        if (c.y1 - c.y0 > l.h * 1.5 || c.x1 - c.x0 > l.h * 1.5) continue;
        if (cy < l.y0 - l.h * 0.45 || cy > l.y1 + l.h * 0.35 || cx < l.x0 - l.h * 0.9 || cx > l.x1 + l.h * 0.9) continue;
        text.add(c); l.x0 = Math.min(l.x0, c.x0); l.x1 = Math.max(l.x1, c.x1);
        break;
      }
    }
    return { score: best.score, lines: best.lines, text, win, ww, wh, label, list, dev, bg };
  }

  // Yedek yol: yalnızca modelin kutusunun içindeki harfleri toplar.
  function inBox(img, block, box, others) {
    const { data, width, height } = img;
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    const lineH = bh / Math.max(1, block.lines || 1);
    let bg;
    const dev = (i) => Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2]));
    const share = (b, hole) => {
      let n = 0, all = 0;
      for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) {
        if (hole && x >= hole.x0 && x < hole.x1 && y >= hole.y0 && y < hole.y1) continue;
        all++;
        if (dev((y * width + x) * 4) <= TOL) n++;
      }
      return all ? n / all : 0;
    };
    // Zemin rengi önce kutunun hemen çevresinden: kalın harfli dar kutuda
    // harf rengi, kutunun içindeki en yaygın renk olabilir.
    const ring = clampBox(grow(box, 4), width, height);
    bg = dominant(img, ring, box);
    if (!(share(ring, box) >= 0.6 && share(box) >= 0.3)) {
      bg = dominant(img, box);
      // Kutunun içindeki baskın renk çevresinde yoksa o zemin değil, dolgun harflerin rengidir.
      if (share(box) < 0.45 || share(ring, box) < 0.3) return null;
    }

    // --- Harfleri bul ---
    const balloon = ['speech','thought','narration','system'].includes(block.type);
    const m = Math.max(16, Math.min(100, lineH * 1.5));
    const win = clampBox(grow(box, balloon ? Math.max(m, bw * 1.25, lineH * 4) : m,
      balloon ? Math.max(m, bh * 1.0) : m), width, height);
    const ww = win.x1 - win.x0, wh = win.y1 - win.y0;
    const ink = new Uint8Array(ww * wh);
    for (let y = 0; y < wh; y++) for (let x = 0; x < ww; x++) {
      if (dev(((y + win.y0) * width + x + win.x0) * 4) > TOL) ink[y * ww + x] = 1;
    }
    const { label, list } = components(ink, ww, wh);
    const own = new Uint32Array(list.length + 1);
    const inOther = new Uint32Array(list.length + 1);
    const hits = others.map((o) => clampBox(o, width, height));
    for (let y = 0; y < wh; y++) for (let x = 0; x < ww; x++) {
      const id = label[y * ww + x];
      if (!id) continue;
      const X = x + win.x0, Y = y + win.y0;
      if (X >= box.x0 && X < box.x1 && Y >= box.y0 && Y < box.y1) own[id]++;
      else if (hits.some((o) => X >= o.x0 && X < o.x1 && Y >= o.y0 && Y < o.y1)) inOther[id]++;
    }
    const canvasEdge = (c) =>
      (c.x0 === 0 && win.x0 > 0) || (c.y0 === 0 && win.y0 > 0) || (c.x1 === ww && win.x1 < width) || (c.y1 === wh && win.y1 < height);
    const isFrame = (c) => {
      const [cw, ch] = [c.x1 - c.x0, c.y1 - c.y0];
      return cw > bw * 0.6 && ch > Math.max(bh * 0.6, lineH * 1.1) && c.n / (cw * ch) < 0.2;
    };
    const text = new Set();
    for (const c of list) {
      if (canvasEdge(c) || isFrame(c) || c.y1 - c.y0 > lineH * 2.2) continue;
      if (own[c.id] / c.n >= 0.5) text.add(c);
    }
    if (!text.size || text.size > 1200) return null; // çok fazla öbek: yazı değil, taramalı çizim
    // Kutu dar geldiyse aynı satırda, aynı boyda devam eden harfleri de al.
    const heights = [...text].map((c) => c.y1 - c.y0).filter((v) => v > lineH * 0.25);
    const glyph = heights.length ? quantile(heights, 0.6) : lineH * 0.6;
    for (let changed = true; changed;) {
      changed = false;
      for (const c of list) {
        if (text.has(c) || canvasEdge(c) || isFrame(c) || inOther[c.id] / c.n > 0.3) continue;
        const ch = c.y1 - c.y0;
        if (ch < glyph * 0.6 || ch > glyph * 1.4 || c.x1 - c.x0 > glyph * 2) continue;
        for (const t of text) {
          const gap = Math.max(t.x0 - c.x1, c.x0 - t.x1);
          const vo = Math.min(t.y1, c.y1) - Math.max(t.y0, c.y0);
          if (gap <= glyph * 0.7 && vo > Math.min(ch, t.y1 - t.y0) * 0.6) { text.add(c); changed = true; break; }
        }
      }
    }
    let ownInk = 0, foreign = 0;
    for (const c of list) if (text.has(c)) ownInk += c.n; else foreign += own[c.id];
    if (ownInk < bw * bh * 0.01 || foreign > ownInk * 0.6) return null;
    return { text, win, ww, wh, label, list, dev, bg, heights: heights.length ? heights : [glyph] };
  }

  // Bulunan harflerden silme maskesini, yazı rengini ve yerleşim alanını çıkarır.
  function build(img, block, hit, claimed) {
    const { data, width, height } = img;
    const { text, win, ww, wh, label, list, dev, bg, heights } = hit;
    const glyph = quantile(heights, 0.5);
    const hits = claimed.map((o) => clampBox(o, width, height));
    const tb = { x0: ww, y0: wh, x1: 0, y1: 0 };
    const isText = new Uint8Array(list.length + 1);
    for (const c of text) {
      isText[c.id] = 1;
      tb.x0 = Math.min(tb.x0, c.x0); tb.y0 = Math.min(tb.y0, c.y0);
      tb.x1 = Math.max(tb.x1, c.x1); tb.y1 = Math.max(tb.y1, c.y1);
    }

    // --- Maske: harfler + kenar yumuşatma payı ---
    const r = Math.max(2, Math.round(glyph * 0.1));
    const p = clampBox({ x0: tb.x0 - r, y0: tb.y0 - r, x1: tb.x1 + r, y1: tb.y1 + r }, ww, wh);
    const pw = p.x1 - p.x0, ph = p.y1 - p.y0;
    const mask = new Uint8Array(pw * ph);
    for (let y = p.y0; y < p.y1; y++) for (let x = p.x0; x < p.x1; x++) {
      if (!isText[label[y * ww + x]]) continue;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r + 1) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < p.x0 || ny < p.y0 || nx >= p.x1 || ny >= p.y1) continue;
        const id = label[ny * ww + nx];
        if (!id || isText[id]) mask[(ny - p.y0) * pw + nx - p.x0] = 1;
      }
    }
    const rgba = fill(img, mask, pw, ph, p.x0 + win.x0, p.y0 + win.y0, bg, dev);

    // --- Yazı rengi: ölçülen pikseller; modelin rengi piksellerde varsa o tercih edilir ---
    const want = unhex(block.color);
    const near = [], strong = [];
    for (const c of text) for (let y = c.y0; y < c.y1; y++) for (let x = c.x0; x < c.x1; x++) {
      if (label[y * ww + x] !== c.id) continue;
      const i = ((y + win.y0) * width + x + win.x0) * 4;
      strong.push([dev(i), i]);
      if (want && Math.max(Math.abs(data[i] - want[0]), Math.abs(data[i + 1] - want[1]), Math.abs(data[i + 2] - want[2])) < 60) {
        near.push([dev(i), i]);
      }
    }
    // Yumuşatılmış kenar pikselleri rengi soldurur; zemine en uzak pikseller harfin gerçek rengidir.
    const core = (list) => {
      const cut = quantile(list.map((s) => s[0]), 0.7);
      const top = list.filter((s) => s[0] >= cut);
      return [0, 1, 2].map((c) => top.reduce((a, [, i]) => a + data[i + c], 0) / top.length);
    };
    let color = core(near.length > strong.length * 0.2 ? near : strong);
    if (contrast(color, bg) < 2) color = readable(bg);

    const abs = { x0: tb.x0 + win.x0, y0: tb.y0 + win.y0, x1: tb.x1 + win.x0, y1: tb.y1 + win.y0 };
    const full = quantile(strong.map((s) => s[0]), 0.7);
    const cover = new Float32Array(pw * ph);
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const id = label[(y + p.y0) * ww + x + p.x0];
      if (!id || isText[id]) cover[y * pw + x] = Math.min(1, dev(((y + p.y0 + win.y0) * width + x + p.x0 + win.x0) * 4) / full);
    }
    return {
      mode: 'flat',
      stroke: strokeOf(cover, pw, ph) / quantile(heights, 0.8),
      slant: slantOf(hit.lines, label, ww),
      box: abs,
      patch: { x: p.x0 + win.x0, y: p.y0 + win.y0, w: pw, h: ph, rgba },
      bg: hex(bg),
      color: hex(color),
      glyph: quantile(heights, 0.8),
      partial: !!hit.partial,
      area: freeArea(img, block, abs, hits, dev, (X, Y) => {
        const x = X - win.x0, y = Y - win.y0;
        return x >= 0 && y >= 0 && x < ww && y < wh && isText[label[y * ww + x]] === 1;
      }, glyph),
    };
  }

  /* Kapalı balonda, tanınan yazıya ait olmayan harfler kalmış mı? Kalanlar silinecek kümeye
     katılır; sayıları çoksa çeviri eksik demektir ve ikinci bakış istenir (partial). */
  function sweep(img, block, hit, near) {
    if (!['speech', 'thought', 'narration', 'system'].includes(block.type)) return;
    const { text, win, ww, wh, label, list, heights } = hit;
    const ink = new Uint8Array(ww * wh);
    for (let i = 0; i < ink.length; i++) if (label[i]) ink[i] = 1;
    const b = union([...text]);
    const box = { x0: b.x0 + win.x0, y0: b.y0 + win.y0, x1: b.x1 + win.x0, y1: b.y1 + win.y0 };
    const region = enclosedInterior(ink, ww, wh, box, win);
    if (!region) return;
    const inside = (c) => {
      for (let y = c.y0; y < c.y1; y++) if (c.x0 <= region.left[y] + 2 || c.x1 >= region.right[y] - 1) return false;
      return true;
    };
    // Aynı alanda başka bir yazı daha varsa kalan harfler onundur.
    if (near.some(({ box: o }) => {
      const x = Math.round((o.x0 + o.x1) / 2 - win.x0), y = Math.round((o.y0 + o.y1) / 2 - win.y0);
      return y >= 0 && y < wh && x > region.left[y] && x < region.right[y];
    })) return;
    const glyph = quantile(heights, 0.5);
    let extra = 0;
    for (const c of list) {
      const h = c.y1 - c.y0, w = c.x1 - c.x0;
      if (text.has(c) || h > glyph * 2 || w > glyph * 5 || c.n < 2 || !inside(c)) continue;
      text.add(c);
      if (h > glyph * 0.6) extra++;
    }
    hit.partial = extra >= 2;
  }

  const isBalloon = (block) => block.type === 'speech' || block.type === 'thought';

  const globalBox = (b, win) => ({
    x0: b.x0 + win.x0, x1: b.x1 + win.x0, y0: b.y0 + win.y0, y1: b.y1 + win.y0,
  });

  // Düşük kontrastta genel aramayı koru. Kutu yüksekliğinden uydurulmuş bir
  // puntoyu veya komşu çizimi harf ölçümü olarak kullanma.
  function plausible(img, hit, box, block) {
    const bounds = globalBox(union([...hit.text]), hit.win);
    const h = quantile(hit.heights, 0.5);
    const want = letters(block.original || '');
    if (h > Math.max(64, img.width * 0.12)) return false;
    const chars = [...hit.text].filter((c) => c.y1 - c.y0 >= h * 0.55 && c.y1 - c.y0 <= h * 1.65);
    if (!chars.length || (want && chars.length > want * 2.5 + 2)) return false;
    // Çevredeki desen tek bir bileşen hâlinde balonun kendisini seçmiş olabilir.
    if (chars.length === 1 && h > Math.max(48, (box.y1 - box.y0) * 0.78) && bounds.x1 - bounds.x0 >= h) return false;
    if (bounds.x1 - bounds.x0 > (box.x1 - box.x0) * 1.6 + h * 2) return false;
    return W.overlap(bounds, box) > 0.1;
  }

  // Model tüm balonu işaretlemiş veya satır sonlarını atlamış olabilir.
  // Konumla birlikte harf sayısını da karşılaştır; komşunun metnini sahiplenme.
  function matchCandidate(img, box, block, claimed, near) {
    const want = letters(block.original || '');
    let best = null, score = 0;
    for (const c of candidates(img)) {
      const b = c.box, h = c.glyph;
      if (c.n === 1 && want !== 1) continue;
      if (claimed.some((o) => W.overlap(o, b) > 0.3)) continue;
      const d = Math.hypot(gap1(box.x0, box.x1, b.x0, b.x1), gap1(box.y0, box.y1, b.y0, b.y1));
      const ratio = Math.min(want, c.n) / Math.max(want, c.n);
      const ov = W.overlap(box, b);
      if (!ov || d > h * 2.5 || ratio < (ov > 0.6 ? 0.36 : 0.6)) continue;
      if (near.some((o) => W.overlap(o.box, b) > ov + 0.25 && Math.abs(letters(o.original || '') - c.n) <= Math.abs(want - c.n))) continue;
      const center = Math.hypot((box.x0 + box.x1 - b.x0 - b.x1) / 2, (box.y0 + box.y1 - b.y0 - b.y1) / 2);
      if (center > h * 5 + Math.hypot(b.x1 - b.x0, b.y1 - b.y0)) continue;
      const s = 0.45 * ratio + 0.3 * ov + 0.25 / (1 + center / (h * 2)) - 0.08 * d / h;
      if (s > score) { best = c; score = s; }
    }
    return best;
  }

  /* img: {data,width,height} parça görüntüsü; block: {box(px), type, original, lines}
     claimed: aynı parçada yerleştirilmiş yazıların gerçek kutuları; near: modelin verdiği diğer bloklar ({box, original}).
     Dönüş: null (yazı bulunamadı) ya da {mode, box, patch, color, bg, glyph, area, partial}
     area: yerleşim için satır satır kullanılabilir yarı genişlik. */
  function analyze(img, block, claimed = [], near = []) {
    const { data, width, height } = img;
    const box = clampBox(block.box, width, height);
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    const balloon = isBalloon(block);
    if (bh < 6 || bw < 1 || (bw < 6 && !balloon)) return null;
    if (balloon && !letters(block.original || '')) return null;
    // En az bir harf adayının model kutusuna değmesi gerekir.
    const touches = hit => [...hit.text].some(c => W.overlap(globalBox(c, hit.win), box) > 0);
    const anchor = balloon && matchCandidate(img, box, block, claimed, near);
    if (anchor) {
      const b = anchor.box;
      const bg = dominant(img, clampBox(grow(b, 4), width, height), b);
      const win = clampBox(grow(b, anchor.glyph * 3), width, height);
      const hit = search(img, b, bg, { ...block, lines: anchor.lines.length }, claimed, near, win, anchor);
      if (hit && touches(hit)) {
        hit.heights = hit.lines.map((l) => Math.min(l.h, anchor.glyph * 1.2));
        const want = letters(block.original || '');
        // Okuma ya da maske bir satırı atladıysa kalan metni silmeden ikinci bakış iste.
        const matched = hit.lines.map((l) => globalBox(l, hit.win));
        const extraLine = anchor.lines.length > (block.lines || 1);
        // Model iki ayrı öbeği tek metin döndürdüyse çeviriyi birine sıkıştırma.
        const combined = anchor.n < want * 0.72 && candidates(img).some((c) =>
          c !== anchor && W.overlap(c.box, box) > 0.6 && Math.abs(anchor.n + c.n - want) < want * 0.2);
        hit.partial = combined || anchor.n >= Math.max(want + 2, want * (extraLine ? 1.4 : 1.75)) ||
          anchor.lines.some((row) => !matched.some((line) => W.overlap(row, line) > 0.5));
        return build(img, block, hit, claimed);
      }
    }
    const ring = clampBox(grow(box, 6), width, height);
    const wide = clampBox(grow(box, bw * 0.3, Math.max(40, bh * 0.8)), width, height);
    const bgs = [];
    for (const c of [dominant(img, ring, box), dominant(img, box), dominant(img, wide)]) {
      if (!bgs.some((b) => Math.max(...b.map((v, i) => Math.abs(v - c[i]))) < 30)) bgs.push(c);
    }
    let hit = null;
    for (const c of bgs) { const l = locate(img, box, c, block, claimed, near); if (l && (!hit || l.score > hit.score)) hit = l; }
    if (hit) {
      hit.heights = hit.lines.map((l) => l.h);
      if (balloon && (!touches(hit) || !plausible(img, hit, box, block))) return null;
      sweep(img, block, hit, near);
      return build(img, block, hit, claimed);
    }
    // Paragraf bulunamadı: çok küçük ya da seyrek harfler için kutunun içine bak.
    const inner = inBox(img, block, box, claimed);
    if (inner?.text && (!balloon || (touches(inner) && plausible(img, inner, box, block)))) return build(img, block, inner, claimed);
    // Balonda güvenilir bir harf maskesi yoksa ikinci okumaya bırak.
    if (balloon) return null;
    // Düz zeminde yazı yoksa kutu yanlış yerdedir: dokunma. Karmaşık zeminde katman göster.
    const same = (c, i) => Math.max(Math.abs(data[i] - c[0]), Math.abs(data[i + 1] - c[1]), Math.abs(data[i + 2] - c[2])) <= TOL;
    let n = 0;
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) if (same(bgs[0], (y * width + x) * 4)) n++;
    if (n / (bw * bh) > 0.85 || claimed.some((o) => W.overlap(o, box) > 0.3)) return null;
    return overlay(img, block, box, dominant(img, box), bh / Math.max(1, block.lines || 1));
  }

  // Flood only background connected to the recognized lettering.
  // Reject open regions to protect artwork outside a balloon.
  function enclosedInterior(ink, w, h, box, win) {
    const x0=Math.round((box.x0+box.x1)/2-win.x0), y0=Math.round((box.y0+box.y1)/2-win.y0);
    let seed=-1;
    for (let r=0; r<Math.min(32, Math.max(w,h)) && seed<0; r++) {
      for (let y=Math.max(0,y0-r); y<=Math.min(h-1,y0+r) && seed<0; y++)
        for(let x=Math.max(0,x0-r); x<=Math.min(w-1,x0+r); x++)
          if (!ink[y*w+x]) {seed=y*w+x; break;}
    }
    if(seed<0 || w*h>3000000) return null;
    const seen=new Uint8Array(w*h), q=new Int32Array(w*h);
    const left=new Int32Array(h).fill(w), right=new Int32Array(h).fill(-1);
    let count=1, i=0; q[0]=seed; seen[seed]=1;
    while(i<count) {
      const p=q[i++], x=p%w, y=(p/w)|0;
      if(x===0 || y===0 || x===w-1 || y===h-1) return null;
      left[y]=Math.min(left[y],x); right[y]=Math.max(right[y],x);
      for(const n of [p-1,p+1,p-w,p+w]) if(!ink[n]&&!seen[n]) {seen[n]=1;q[count++]=n;}
    }
    if(count < (box.x1-box.x0)*(box.y1-box.y0)*0.45) return null;
    return {left,right};
  }

  /* Ortalama çizgi kalınlığı (piksel): alan ile çevrenin oranı. cover: 0-1 mürekkep payı.
     Kenar yumuşatması sonucu değiştirmez; yazı tipleri de aynı ölçüyle tartılır (render.js). */
  function strokeOf(cover, w, h) {
    let area = 0, edge = 0;
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
      const v = cover[y * w + x];
      area += v;
      edge += Math.hypot(cover[y * w + x + 1] - v, cover[(y + 1) * w + x] - v);
    }
    return edge ? (2 * area) / edge : 0;
  }

  // Harflerin sağa eğikliği (derece): dik çizgilerin sütunlarda en iyi toplandığı açı.
  function slantOf(lines, label, ww) {
    if (!lines || lines.reduce((a, l) => a + l.n, 0) < 6) return 0;
    const score = (deg) => {
      const k = Math.tan((deg * Math.PI) / 180);
      let sum = 0;
      for (const l of lines) {
        const pad = Math.ceil(l.y1 - l.y0), bins = new Float32Array(l.x1 - l.x0 + pad * 2);
        const own = new Set(l.comps.map((c) => c.id));
        for (let y = l.y0; y < l.y1; y++) for (let x = l.x0; x < l.x1; x++) {
          if (own.has(label[y * ww + x])) bins[Math.round(x - l.x0 + pad - (l.y1 - y) * k)]++;
        }
        for (const v of bins) sum += v * v;
      }
      return sum;
    };
    const base = score(0);
    let best = 0, top = base;
    for (let d = 3; d <= 27; d += 3) { const s = score(d); if (s > top) { top = s; best = d; } }
    return best >= 6 && top > base * 1.06 ? best : 0;
  }

  // Maskeyi doldurur: düz zeminde tek renk, geçişli zeminde kenardan içe doğru ortalama.
  function fill(img, mask, w, h, ox, oy, bg, dev) {
    const { data, width } = img;
    const out = new Uint8ClampedArray(w * h * 4);
    let n = 0, s2 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) continue;
      const d = dev(((y + oy) * width + x + ox) * 4);
      if (d <= TOL) { n++; s2 += d * d; }
    }
    const solid = n < 20 || Math.sqrt(s2 / n) < 6;
    const col = new Float32Array(w * h * 3);
    const known = new Uint8Array(w * h);
    if (!solid) {
      for (let k = 0; k < w * h; k++) {
        if (mask[k]) continue;
        const i = ((((k / w) | 0) + oy) * width + (k % w) + ox) * 4;
        if (dev(i) > TOL) continue;
        known[k] = 1;
        col[k * 3] = data[i]; col[k * 3 + 1] = data[i + 1]; col[k * 3 + 2] = data[i + 2];
      }
      let todo = [];
      for (let k = 0; k < w * h; k++) if (mask[k]) todo.push(k);
      while (todo.length) {
        const done = [], rest = [];
        for (const k of todo) {
          const x = k % w, y = (k / w) | 0;
          let c = 0, a = 0, b = 0, d = 0;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const q = ny * w + nx;
            if (known[q]) { c++; a += col[q * 3]; b += col[q * 3 + 1]; d += col[q * 3 + 2]; }
          }
          if (c) done.push([k, a / c, b / c, d / c]); else rest.push(k);
        }
        if (!done.length) { for (const k of rest) { col.set(bg, k * 3); } break; }
        for (const [k, a, b, d] of done) { known[k] = 1; col[k * 3] = a; col[k * 3 + 1] = b; col[k * 3 + 2] = d; }
        todo = rest;
      }
    }
    for (let k = 0; k < w * h; k++) {
      if (!mask[k]) continue;
      for (let c = 0; c < 3; c++) out[k * 4 + c] = solid ? bg[c] : col[k * 3 + c];
      out[k * 4 + 3] = 255;
    }
    return out;
  }

  /* Yazının merkezinden sağa ve sola tarayarak her satırda balon çizgisine,
     çizime veya komşu yazıya kadar olan boşluğu ölçer. */
  function freeArea(img, block, tb, others, dev, isOwn, glyph) {
    const { width, height } = img;
    const balloon = isBalloon(block);
    const tw = tb.x1 - tb.x0, th = tb.y1 - tb.y0;
    const lim = clampBox(
      grow(tb, balloon ? Math.max(tw * 0.6, glyph * 2) : Math.max(tw * 0.2, glyph), balloon ? Math.max(th * 0.7, glyph * 1.5) : Math.max(th * 0.5, glyph)),
      width, height,
    );
    const cx = (tb.x0 + tb.x1) / 2, cy = (tb.y0 + tb.y1) / 2;
    const X = Math.round(cx), Y = Math.round(cy);
    const pad = Math.max(3, glyph * (balloon ? 0.45 : 0.25));
    const blocked = (x, y) =>
      others.some((o) => x >= o.x0 - 4 && x < o.x1 + 4 && y >= o.y0 - 4 && y < o.y1 + 4) ||
      (dev((y * width + x) * 4) > TOL_OBST && !isOwn(x, y));
    const half = new Float32Array(lim.y1 - lim.y0);
    const scan = (y) => {
      if (blocked(X, y)) return 0;
      let l = X, r = X;
      while (l - 1 >= lim.x0 && !blocked(l - 1, y)) l--;
      while (r + 1 < lim.x1 && !blocked(r + 1, y)) r++;
      return Math.max(0, Math.min(cx - l, r + 1 - cx) - pad);
    };
    let y0 = Y, y1 = Y;
    for (let y = Y; y >= lim.y0; y--) { const v = scan(y); if (v <= 0) break; half[y - lim.y0] = v; y0 = y; }
    for (let y = Y + 1; y < lim.y1; y++) { const v = scan(y); if (v <= 0) break; half[y - lim.y0] = v; y1 = y; }
    return { cx, cy, y0: y0 + pad * 0.6, y1: y1 + 1 - pad * 0.6, top: lim.y0, half };
  }

  // Karmaşık zemin: çizimi silmeden yazının üstüne okunur bir katman.
  function overlay(img, block, box, bg, lineH) {
    const sfx = block.type === 'sfx';
    const want = unhex(block.color);
    const w = box.x1 - box.x0, h = box.y1 - box.y0;
    const color = sfx ? want || [255, 255, 255] : want && contrast(want, bg) >= 4 ? want : readable(bg);
    const top = sfx ? Math.max(box.y0, box.y1 - Math.max(h * 0.4, 24)) : box.y0;
    const half = new Float32Array(Math.ceil(box.y1 - top) + 1).fill(w / 2 - (sfx ? 0 : 4));
    return {
      mode: sfx ? 'outline' : 'panel',
      box, patch: null,
      bg: hex(bg), color: hex(color),
      outline: hex(readable(color)),
      glyph: Math.min(sfx ? 34 : lineH * 0.62, lineH),
      area: { cx: (box.x0 + box.x1) / 2, cy: (top + box.y1) / 2, y0: top, y1: box.y1, top, half },
    };
  }

  // Parça tümüyle tek renkse API'ye göndermeye gerek yok.
  function isBlank(img) {
    const { data, width, height } = img;
    const lo = [255, 255, 255], hi = [0, 0, 0];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) { if (data[i + c] < lo[c]) lo[c] = data[i + c]; if (data[i + c] > hi[c]) hi[c] = data[i + c]; }
      if (hi[0] - lo[0] > 24 || hi[1] - lo[1] > 24 || hi[2] - lo[2] > 24) return false;
    }
    return true;
  }

  // Parça pikselleri değişmez. İkinci okumada da yalnızca küçük satır kutularını sakla.
  const detected = new WeakMap();
  function candidates(img) {
    if (detected.has(img)) return detected.get(img);
    const { data, width, height } = img;
    const step = Math.max(1, Math.ceil(Math.sqrt(width * height / 3000000)));
    const w = Math.floor(width / step), h = Math.floor(height / step);
    const gray = new Uint8Array(w * h);
    for (let k = 0; k < w * h; k++) {
      const i = (((k / w) | 0) * step * width + (k % w) * step) * 4;
      gray[k] = (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
    }
    const result = [];
    // Açık ve koyu zeminler. Önce ortak taban çizgisini, sonra ortalanmış satırları bul.
    for (const light of [true, false]) {
      const ink = new Uint8Array(w * h);
      for (let k = 0; k < ink.length; k++) ink[k] = light ? gray[k] < 145 : gray[k] > 160;
      const clean = (b, pad) => {
        let n = 0, total = 0;
        for (let y = Math.max(0, b.y0 - pad); y < Math.min(h, b.y1 + pad); y++) {
          for (let x = Math.max(0, b.x0 - pad); x < Math.min(w, b.x1 + pad); x++) {
            if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) continue;
            total++;
            if (light ? gray[y * w + x] > 207 : gray[y * w + x] < 90) n++;
          }
        }
        return total && n / total;
      };
      const chars = components(ink, w, h).list.filter((c) => {
        const cw = c.x1 - c.x0, ch = c.y1 - c.y0;
        return !c.edge && ch >= Math.max(5, 7 / step) && ch <= 96 && cw <= ch * 2.5 &&
          c.n >= 7 && c.n >= cw * ch * 0.13 && clean(c, 2) >= 0.57;
      }).sort((a, b) => a.x0 - b.x0);
      if (chars.length > 4000) continue;
      const rows = groups(chars.length, (join) => {
        for (let i = 0; i < chars.length; i++) {
          const a = chars[i], ah = a.y1 - a.y0;
          for (let j = i + 1; j < chars.length; j++) {
            const b = chars[j], bh = b.y1 - b.y0;
            if (b.x0 - a.x1 > ah * 1.6) break;
            if (b.x0 - a.x1 > Math.max(ah, bh) * 0.87 || Math.min(ah, bh) < Math.max(ah, bh) * 0.55) continue;
            if (share01(a.y0, a.y1, b.y0, b.y1) >= 0.7 && Math.abs(a.y1 - b.y1) < Math.max(ah, bh) * 0.36) join(i, j);
          }
        }
      }).map((ids) => {
        const cs = ids.map((i) => chars[i]);
        const b = union(cs), size = quantile(cs.map((c) => c.y1 - c.y0), 0.6);
        const n = cs.reduce((sum, c) => sum + Math.max(1, Math.round((c.x1 - c.x0) / size)), 0);
        return { ...b, size, n };
      }).filter((r) => r.y1 - r.y0 <= r.size * 1.6 && (r.n === 1 || clean(r, 2) >= 0.75)).sort((a, b) => a.y0 - b.y0);
      const paragraphs = groups(rows.length, (join) => {
        for (let i = 0; i < rows.length; i++) {
          const a = rows[i];
          for (let j = i + 1; j < rows.length; j++) {
            const b = rows[j], size = Math.max(a.size, b.size);
            if (b.y0 - a.y1 > a.size * 1.5) break;
            if (b.y0 - a.y1 > size * 0.9 || b.y0 < a.y1 - size * 0.25 || Math.min(a.size, b.size) < size * 0.6) continue;
            if (share01(a.x0, a.x1, b.x0, b.x1) < 0.52) continue;
            const x = Math.floor((Math.max(a.x0, b.x0) + Math.min(a.x1, b.x1)) / 2);
            let wall = false;
            for (let y = a.y1; y < b.y0; y++) if (ink[y * w + x]) wall = true;
            if (!wall) join(i, j);
          }
        }
      });
      for (const ids of paragraphs) {
        const lines = ids.map((i) => rows[i]);
        const n = lines.reduce((s, l) => s + l.n, 0), b = union(lines);
        if (n < 4 && clean(grow(b, 1), 4) < 0.9) continue;
        // Tek harfte yalnızca geniş ve düz bir boşluğun ortasındaki izi kabul et.
        if (n === 1) {
          if (clean(grow(b, 1), Math.max(6, lines[0].size)) < 0.985) continue;
        } else if (n < 4 && lines.length === 1 && b.x1 - b.x0 < (b.y1 - b.y0) * 0.65) continue;
        const scale = (r) => ({ x0: r.x0 * step, y0: r.y0 * step, x1: r.x1 * step, y1: r.y1 * step });
        result.push({ box: scale(b), glyph: step * quantile(lines.map((l) => l.size), 0.5), n, lines: lines.map(scale) });
      }
    }
    detected.set(img, result);
    return result;
  }

  function localCandidates(img) {
    return candidates(img).map(({ box }) => ({ ...box }));
  }

  function missingText(img, blocks, y0 = 0, y1 = img.height) {
    return candidates(img).some(({ lines }) => lines.some((l) => {
      const y = (l.y0 + l.y1) / 2;
      return y >= y0 && y < y1 && !blocks.some((b) => W.overlap(l, grow(b, 5)) > 0.5);
    }));
  }
  Object.assign(W, { analyze, strokeOf, isBlank, contrast, unhex, missingText, localCandidates });
})();
