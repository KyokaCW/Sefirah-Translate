/* Çeviri katmanı. Okuyucu kapsayıcısının içinde, akışa katılmayan tek bir öğe.
   Sayfayla birlikte kaydığı için kaydırmada hesap gerekmez; ölçü değişince
   yalnızca görsel çerçeveleri yeniden konumlanır, içerik SVG ile ölçeklenir. */
(() => {
  const W = (globalThis.WTC ??= {});
  const NS = 'http://www.w3.org/2000/svg';
  // Windows ve macOS'ta hazır bulunan yazı tipleri; internetten bir şey yüklenmez.
  const FONT = {
    comic: '"Comic Sans MS", "Comic Neue", "Segoe UI", sans-serif',
    sans: '"Segoe UI", "Helvetica Neue", "Noto Sans", Arial, sans-serif',
    serif: 'Cambria, Georgia, "Noto Serif", "Times New Roman", serif',
    hand: '"Segoe Print", "Bradley Hand", "Marker Felt", "Comic Sans MS", cursive',
    heavy: 'Impact, "Arial Black", "Segoe UI Black", sans-serif',
  };
  // Tarzı bilinmeyen yazıda (model vermemişse) türüne göre seçilir.
  const styleOf = (b) => b.font || (['speech', 'thought', 'sfx'].includes(b.type) ? 'comic' : 'sans');
  const fontOf = (b, rules) => (rules.font ? (styleOf(b) === 'serif' && rules.serif) || rules.font : FONT[styleOf(b)]);

  const ctx = document.createElement('canvas').getContext('2d');
  const metrics = {};
  function metricsFor(font, weight = 700, slant = '') {
    const key = `${slant} ${weight} ${font}`;
    if (metrics[key]) return metrics[key];
    const cache = new Map();
    const width = (t) => {
      if (!cache.has(t)) { ctx.font = `${slant} ${weight} 100px ${font}`; cache.set(t, ctx.measureText(t).width / 100); }
      return cache.get(t);
    };
    ctx.font = `${slant} ${weight} 100px ${font}`;
    return (metrics[key] = { width, space: width(' '), hyphen: width('-'), cap: ctx.measureText('H').actualBoundingBoxAscent / 100 });
  }

  // Yazı tipinin çizgi kalınlığının büyük harf boyuna oranı; özgün yazıyla aynı yolla ölçülür.
  const strokes = {};
  function strokeRatio(font, weight) {
    const key = `${weight} ${font}`;
    if (strokes[key]) return strokes[key];
    const c = document.createElement('canvas');
    c.width = 1000; c.height = 140;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.font = `${weight} 100px ${font}`;
    g.fillText('HAMBURGEFONS', 10, 110);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const cover = Float32Array.from({ length: c.width * c.height }, (_, i) => d[i * 4 + 3] / 255);
    return (strokes[key] = W.strokeOf(cover, c.width, c.height) / (metricsFor(font, weight).cap * 100));
  }
  /* Ölçülen kalınlığa en yakın ağırlık; aradaki fark harf çevresine ince bir çizgiyle tamamlanır.
     extra: bu çizginin büyük harf boyuna oranı. */
  function weigh(font, stroke) {
    if (!stroke) return { weight: 700, extra: 0 };
    const bold = strokeRatio(font, 700);
    const weight = stroke > bold * 0.95 ? 700 : 400;
    const extra = stroke - strokeRatio(font, weight);
    return { weight, extra: extra > 0.012 ? Math.min(extra, 0.09) : 0 };
  }

  const css = (el, o) => { for (const k in o) el.style.setProperty(k, o[k], 'important'); return el; };
  const svg = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };

  class Layer {
    constructor(container, lang) {
      this.lang = lang;
      this.rules = W.langRules(lang);
      document.querySelectorAll('[data-webtoon-cevirmen]').forEach((e) => e.remove());
      this.container = container;
      this.oldPosition = null;
      if (getComputedStyle(container).position === 'static') {
        this.oldPosition = container.style.position;
        container.style.position = 'relative';
      }
      this.host = document.createElement('div');
      this.host.setAttribute('data-webtoon-cevirmen', '');
      this.host.setAttribute('translate', 'no');
      this.host.className = 'notranslate';
      css(this.host, { all: 'initial', position: 'absolute', left: '0', top: '0', width: '0', height: '0', 'z-index': '5', 'pointer-events': 'none' });
      this.root = this.host.attachShadow({ mode: 'open' });
      container.append(this.host);
      this.frames = new Map(); // img -> {el, w, h, blocks}
      this.ro = new ResizeObserver(() => this.reposition());
      this.ro.observe(container);
    }

    frame(img, w, h) {
      let f = this.frames.get(img);
      if (!f) {
        f = { el: css(document.createElement('div'), { position: 'absolute' }), w, h, blocks: [] };
        this.root.append(f.el);
        this.frames.set(img, f);
        this.ro.observe(img);
        this.place(img, f);
      }
      return f;
    }

    place(img, f) {
      const o = this.host.getBoundingClientRect(), r = img.getBoundingClientRect();
      css(f.el, { left: `${r.left - o.left}px`, top: `${r.top - o.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    }

    reposition() {
      for (const [img, f] of this.frames) {
        if (img.isConnected) this.place(img, f);
        else { f.el.remove(); this.frames.delete(img); this.ro.unobserve(img); }
      }
    }

    // Komşu görselin parçasından aynı yazı zaten çizildiyse o çizim. skip: sayılmayacak çizim.
    find(img, w, h, block, skip) {
      const r = img.getBoundingClientRect(), s = r.width / w;
      const abs = (b, rect, k) => ({ x0: rect.left + b.x0 * k, y0: rect.top + b.y0 * k, x1: rect.left + b.x1 * k, y1: rect.top + b.y1 * k });
      const me = { box: abs(block.box, r, s), original: block.original };
      for (const [im, f] of this.frames) {
        const q = im.getBoundingClientRect();
        if (q.bottom < r.top - 5 || q.top > r.bottom + 5) continue;
        const hit = f.blocks.find((b) => b !== skip && W.sameBlock(me, { box: abs(b.box, q, q.width / f.w), original: b.original }));
        if (hit) return hit;
      }
      return null;
    }

    // block koordinatları görselin doğal piksellerindedir. Sığmazsa null döner, orijinal kalır.
    add(img, w, h, block, scale) {
      const f = this.frame(img, w, h);
      const node = css(document.createElement('div'), { position: 'absolute', inset: '0' });
      const item = { ...block, node, translation: W.matchCase(block.original, block.translation, this.lang) };
      if (!this.draw(f, item, scale)) return null;
      f.el.append(node);
      f.blocks.push(item);
      return item;
    }
    remove(item) {
      item.node.remove();
      for (const f of this.frames.values()) f.blocks = f.blocks.filter((b) => b !== item);
    }
    drop(img) {
      const f = this.frames.get(img);
      if (!f) return;
      f.el.remove(); this.frames.delete(img); this.ro.unobserve(img);
    }

    // Balonda küçük punto ve zorunlu bölme de ölçülmüş iç alana uymalı.
    // Diğer yazılarda özgün dikdörtgen alternatif yerleşim alanıdır.
    fit(b, m, base, scale) {
      const balloon = b.type === 'speech' || b.type === 'thought';
      const max = base * (balloon ? 1 : 1.05) * scale, t = b.translation;
      const size = { max, soft: Math.min(max, base * 0.72), min: Math.min(max, Math.max(9, base * 0.4)) };
      const first = W.fitText(t, b.area, size, m, this.rules);
      if (first && (balloon || first.size > max * 0.6)) return first;
      const areas = [b.area];
      if (!balloon) {
        const [bw, bh] = [b.box.x1 - b.box.x0, b.box.y1 - b.box.y0];
        const y0 = Math.floor(b.box.y0 - 3), y1 = b.box.y1 + 3;
        const own = { cx: (b.box.x0 + b.box.x1) / 2, cy: (b.box.y0 + b.box.y1) / 2, y0, y1, top: y0, half: new Float32Array(Math.ceil(bh) + 8).fill(bw / 2 + 3) };
        const second = W.fitText(t, own, size, m, this.rules);
        if (first || second) return second && second.size > (first?.size || 0) * 1.25 ? second : first || second;
        areas.push(own);
      }
      const tiny = { max: Math.min(max, 12), soft: Math.min(max, 8), min: 6 };
      for (const area of areas) { const r = W.fitText(t, area, tiny, m, this.rules); if (r) return r; }
      return this.rules.rtl ? null : W.fitText(t, areas.at(-1), tiny, m, { ...this.rules, split: this.rules.split === 'char' ? 'char' : 'any' });
    }

    draw(f, b, scale) {
      const font = fontOf(b, this.rules);
      const { weight, extra } = weigh(font, b.stroke);
      // Arapça, Çince, Japonca ve Korecede eğik yazı alışılmış değildir.
      const slant = b.slant && !['ar', 'zh', 'ja', 'ko'].includes(this.lang) ? 'italic' : '';
      const m = metricsFor(font, weight, slant);
      const base = Math.max(12, b.glyph / m.cap);
      const fit = this.fit(b, m, base, scale);
      if (!fit) return false;
      const pct = (v, t) => `${(v / t) * 100}%`;
      const kids = [];
      if (b.patch) {
        const c = document.createElement('canvas');
        c.width = b.patch.w; c.height = b.patch.h;
        c.getContext('2d').putImageData(new ImageData(b.patch.rgba, b.patch.w, b.patch.h), 0, 0);
        kids.push(css(c, { position: 'absolute', left: pct(b.patch.x, f.w), top: pct(b.patch.y, f.h), width: pct(b.patch.w, f.w), height: pct(b.patch.h, f.h) }));
      }
      const s = css(svg('svg', { viewBox: `0 0 ${f.w} ${f.h}`, preserveAspectRatio: 'none' }), {
        position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', overflow: 'visible',
      });
      if (b.mode === 'panel') {
        s.append(svg('rect', { x: b.box.x0 - 4, y: b.box.y0 - 4, width: b.box.x1 - b.box.x0 + 8, height: b.box.y1 - b.box.y0 + 8, rx: 8, fill: b.bg, 'fill-opacity': 0.93 }));
      }
      const t = svg('text', { 'font-family': font, 'font-size': fit.size, 'font-weight': weight, 'font-style': slant || 'normal', 'text-anchor': 'middle', fill: b.color, lang: this.lang, direction: this.rules.rtl ? 'rtl' : 'ltr' });
      if (b.mode === 'outline') {
        for (const [k, v] of Object.entries({ stroke: b.outline, 'stroke-width': fit.size * 0.22, 'stroke-linejoin': 'round', 'paint-order': 'stroke' })) t.setAttribute(k, v);
      }
      if (b.mode === 'flat' && extra) {
        for (const [k, v] of Object.entries({ stroke: b.color, 'stroke-width': extra * m.cap * fit.size, 'stroke-linejoin': 'round' })) t.setAttribute(k, v);
      }
      for (const l of fit.lines) {
        const sp = svg('tspan', { x: l.x, y: l.y });
        sp.textContent = l.text;
        t.append(sp);
      }
      const title = svg('title', {});
      title.textContent = b.original;
      t.prepend(title);
      css(t, {'pointer-events':'bounding-box',cursor:'help'});
      t.addEventListener('click', e => {
        if (e.isTrusted && e.altKey && W.retryEnabled?.()) {
          e.preventDefault(); e.stopPropagation();
          W.retryBubble(f,b);
        }
      });
      s.append(t);
      kids.push(s);
      if (b.confidence < 0.75) {
        const dot = css(document.createElement('div'), {
          position: 'absolute', left: pct(b.box.x1, f.w), top: pct(b.box.y0, f.h), width: '10px', height: '10px', margin: '-5px 0 0 -2px',
          'border-radius': '50%', background: '#e0a030', border: '1px solid #fff', 'pointer-events': 'auto', cursor: 'help',
        });
        dot.className = 'low';
        dot.title = `Düşük güven. Özgün metin: ${b.original.replace(/\s+/g, ' ')}`;
        kids.push(dot);
      }
      b.fit = fit;
      b.node.replaceChildren(...kids);
      return true;
    }

    rescale(scale) {
      for (const f of this.frames.values()) for (const b of f.blocks) this.draw(f, b, scale);
    }

    show(on) {
      css(this.host, { display: on ? 'block' : 'none' });
      if (on) this.reposition(); // gizliyken eklenen çerçevelerin yeri ölçülemez
    }

    destroy() {
      this.ro.disconnect();
      this.host.remove();
      if (this.oldPosition !== null) this.container.style.position = this.oldPosition;
    }
  }

  W.Layer = Layer;
})();
