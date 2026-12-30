(() => {
  const W = globalThis.WTC ??= {};
  let host, label, detail, bar, stop, timer, last;
  function build() {
    host = document.createElement('aside');
    host.setAttribute('translate','no');
    host.style.cssText = 'all:initial!important;position:fixed!important;bottom:18px!important;right:18px!important;z-index:2147483646!important';
    const root = host.attachShadow({mode:'closed'});
    const make = (tag,text='') => {
      const node = document.createElement(tag);
      node.textContent = text;
      root.append(node);
      return node;
    };
    make('style',`
      :host{font:13px system-ui}
      section{display:grid;grid-template-columns:1fr auto auto;gap:8px;align-items:center;
        font:13px/1.45 system-ui;color:#e3f7ef;background:#091411f5;border:1px solid #295444;
        border-radius:16px;padding:12px;width:min(278px,80vw);box-shadow:0 10px 40px #0005}
      strong:before{content:'';background:#55ecac;width:6px;height:6px;border-radius:50%;margin-right:8px;display:none}
      section.busy strong:before{display:inline-block;animation:pulse 1.25s infinite alternate}
      @keyframes pulse{to{opacity:.45;transform:rotate(90deg)}}
      @media(prefers-reduced-motion:reduce){section.busy strong:before{animation:none}}
      small,progress{grid-column:1/-1;color:#b1ccbf;font-size:12px;overflow-wrap:anywhere}
      progress{width:100%;height:5px;accent-color:#55ecac}
      button{border:0;background:#1a332b;color:#bfffe2;padding:6px;border-radius:8px;cursor:pointer}
      .mini small,.mini progress,.mini button:first-of-type{display:none}
    `);
    const box = make('section');
    label = make('strong'); label.setAttribute('role','status');
    detail = make('small'); bar = make('progress');
    stop = make('button','Durdur');
    const fold = make('button','−'); fold.title = 'Küçült / genişlet';
    fold.onclick = () => { fold.textContent = box.classList.toggle('mini') ? '+' : '−'; };
    box.append(label,stop,fold,bar,detail);
    document.documentElement.append(host);
  }
  W.panel = (enabled,s,onStop) => {
    if (!enabled) { host?.remove(); last = null; return; }
    const key = [s.phase,s.busy,s.title,s.detail,s.progress.done,s.progress.total].join('|');
    if (last === key && (!s.busy || host?.isConnected)) return;
    last = key;
    if (!host?.isConnected) build();
    clearTimeout(timer);
    label.parentNode.classList.toggle('busy',s.busy);
    label.textContent = s.title;
    detail.textContent = s.detail;
    stop.onclick = onStop;
    stop.hidden = s.phase !== 'running';
    bar.hidden = !s.busy;
    bar.max = s.progress.total || 1;
    if (s.progress.total) bar.value = s.progress.done;
    else bar.removeAttribute('value');
    if (!s.busy && s.phase !== 'error') timer = setTimeout(()=>host.remove(),3000);
  };
})();
