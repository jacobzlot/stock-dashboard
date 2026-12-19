/* Technicals mode for the stock detail panel.
   Technicals.mount(container, ticker, { toggleHtml }) renders the dark technical analysis view;
   Technicals.unmount() tears down charts. Requires lightweight-charts (global LightweightCharts). */
(function () {
  const UP = '#00c805', DOWN = '#ff5000', NEU = '#8e8e93';
  const OVERLAYS = [
    { key: 'ema9', label: 'EMA 9', color: '#f5d90a', on: false },
    { key: 'ema21', label: 'EMA 21', color: '#ff9f0a', on: true },
    { key: 'sma20', label: 'SMA 20', color: '#64d2ff', on: false },
    { key: 'sma50', label: 'SMA 50', color: '#bf5af2', on: true },
    { key: 'sma200', label: 'SMA 200', color: '#ffffff', on: true },
    { key: 'bb', label: 'Bollinger', color: '#5e5ce6', on: false },
    { key: 'levels', label: 'S/R', color: NEU, on: true },
    { key: 'crosses', label: 'Crosses', color: UP, on: true },
  ];
  const PANES = {
    RSI: { lines: [['rsi', '#bf5af2']], bands: [70, 30], fixed: [0, 100] },
    MACD: { lines: [['macd', '#64d2ff'], ['macd_sig', '#ff9f0a']], hist: 'macd_hist' },
    Stoch: { lines: [['stoch_k', '#64d2ff'], ['stoch_d', '#ff9f0a']], bands: [80, 20], fixed: [0, 100] },
    ADX: { lines: [['adx', '#ffffff'], ['pdi', UP], ['mdi', DOWN]], bands: [25] },
    OBV: { lines: [['obv', '#64d2ff']] },
  };
  const CATS = { trend: 'Trend', momentum: 'Momentum', volume: 'Volume', volatility: 'Volatility', relative: 'Rel. strength', pattern: 'Patterns' };
  const TIPS = {
    rating: 'Weighted blend of every signal below: trend 35%, momentum 25%, volume 15%, relative strength 15%, patterns and volatility 10%. Scale −100 to +100.',
    horizon: 'Short = oscillators and candles (days–weeks). Medium = 50-day, MACD, structure, flows (weeks–months). Long = 200-day trend and alignment (months+).',
    levels: 'Support/resistance from clustered swing highs and lows over 52 weeks, plus 50/200-day averages and VWAPs anchored at the 52-week high and low. Bars = number of touches.',
    fib: 'Fibonacci retracements of the dominant 52-week swing. 38.2–61.8% is where pullbacks most often stall.',
    pivots: 'Classic floor-trader pivots from the prior session; used by intraday traders as reference levels.',
    trade: 'Long-side framework. Stop = tighter of 2×ATR or just below nearest support (never inside 1×ATR). Targets = first resistance paying ≥1.5R, then next ≥1R beyond. Reference points, not advice.',
    perf: 'Total return of the stock (bar) vs the S&P 500 ETF SPY (thin bar). Right column = excess return.',
    atr: 'Average True Range (14): the typical daily high-to-low move.',
    hv: '20-day historical volatility, annualized. Bar = percentile vs the past year.',
    beta: 'Sensitivity to the S&P 500 over the past year. 1.0 moves with the market.',
    dd: 'Distance below the highest close of the past year.',
    pos52: 'Where price sits within its 52-week low-to-high range.',
    squeeze: 'Bollinger bandwidth percentile over 6 months. ≤10th percentile = squeeze, often followed by a large move.',
  };

  let charts = [], series = {}, candle = null, priceLines = [], data = null, idx = null, root = null, tipEl = null;

  const money = v => v == null ? '--' : '$' + Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (v, d = 1) => v == null ? '--' : (v > 0 ? '+' : '') + Number(v).toFixed(d) + '%';
  const cls = v => v == null ? 'mut' : v > 0 ? 'up' : v < 0 ? 'down' : 'mut';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const verdictOf = r => /Buy/.test(r) ? 'bullish' : /Sell/.test(r) ? 'bearish' : 'neutral';
  const colorOf = v => v === 'bullish' ? UP : v === 'bearish' ? DOWN : NEU;
  const ti = text => `<i class="ti" data-tip="${esc(text)}">i</i>`;

  // ── Tooltip (one floating element, driven by data-tip) ──
  let tipRoot = null;
  function onTipOver(e) {
      const t = e.target.closest('[data-tip]'); if (!t || !tipEl) return;
      tipEl.textContent = t.dataset.tip; tipEl.classList.add('show');
      const r = t.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
      let x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
      let y = r.top - h - 8; if (y < 8) y = r.bottom + 8;
      tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  }
  function onTipOut(e) { if (tipEl && e.target.closest('[data-tip]')) tipEl.classList.remove('show'); }
  function initTips() {
    tipEl = document.createElement('div'); tipEl.className = 'tx-tip'; document.body.appendChild(tipEl);
    tipRoot = root;
    tipRoot.addEventListener('mouseover', onTipOver);
    tipRoot.addEventListener('mouseout', onTipOut);
  }

  // ── Charts ──
  function opts(showTime) {
    return {
      autoSize: true,
      layout: { background: { type: 'solid', color: '#000' }, textColor: '#6b6b73', fontSize: 11, fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif' },
      grid: { vertLines: { visible: false }, horzLines: { color: '#111113' } },
      rightPriceScale: { borderVisible: false, minimumWidth: 64 },
      timeScale: { borderVisible: false, visible: showTime, rightOffset: 4 },
      crosshair: { mode: 0, vertLine: { color: '#3a3a3f', labelBackgroundColor: '#2c2c30' }, horzLine: { color: '#3a3a3f', labelBackgroundColor: '#2c2c30' } },
      handleScale: { axisPressedMouseMove: { time: true, price: false } },
    };
  }
  const padded = s => { const m = new Map(s.map(p => [p.time, p])); return data.chart.candles.map(c => m.get(c.time) || { time: c.time }); };

  function buildMain(el) {
    const ch = LightweightCharts.createChart(el, opts(true));
    candle = ch.addCandlestickSeries({ upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, priceLineColor: '#6b6b73', priceLineStyle: 2 });
    candle.setData(data.chart.candles);
    const vol = ch.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    ch.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    vol.setData(data.chart.volume.map(v => ({ time: v.time, value: v.value, color: v.up ? 'rgba(0,200,5,.28)' : 'rgba(255,80,0,.28)' })));
    const line = (k, color, w = 1.5, style = 0) => { const s = ch.addLineSeries({ color, lineWidth: w, lineStyle: style, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }); s.setData(padded(data.chart[k])); return s; };
    series = {};
    for (const o of OVERLAYS) {
      if (o.key === 'bb') series.bb = [line('bb_up', o.color, 1), line('bb_mid', o.color, 1, 2), line('bb_lo', o.color, 1)];
      else if (data.chart[o.key]) series[o.key] = [line(o.key, o.color, o.key === 'sma200' ? 2 : 1.5)];
    }
    ch.subscribeCrosshairMove(legend);
    return ch;
  }

  function buildPane(el, which) {
    const ch = LightweightCharts.createChart(el, opts(false));
    const d = PANES[which];
    if (d.hist) {
      const h = ch.addHistogramSeries({ lastValueVisible: false, priceLineVisible: false });
      h.setData(padded(data.chart[d.hist]).map(p => p.value == null ? p : { ...p, color: p.value >= 0 ? 'rgba(0,200,5,.5)' : 'rgba(255,80,0,.5)' }));
    }
    let first = null;
    for (const [k, color] of d.lines) {
      const s = ch.addLineSeries({ color, lineWidth: 1.5, priceLineVisible: false, crosshairMarkerVisible: false,
        autoscaleInfoProvider: d.fixed ? () => ({ priceRange: { minValue: d.fixed[0], maxValue: d.fixed[1] } }) : undefined });
      s.setData(padded(data.chart[k])); first = first || s;
    }
    if (d.fixed) ch.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
    for (const b of d.bands || []) first.createPriceLine({ price: b, color: '#3a3a3f', lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    return ch;
  }

  function applyOverlays() {
    for (const o of OVERLAYS) (series[o.key] || []).forEach(s => s.applyOptions({ visible: o.on }));
    priceLines.forEach(l => candle.removePriceLine(l)); priceLines = [];
    if (OVERLAYS.find(o => o.key === 'levels').on) {
      data.levels.supports.slice(0, 3).forEach(s => priceLines.push(candle.createPriceLine({ price: s.price, color: 'rgba(0,200,5,.5)', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'S' })));
      data.levels.resistances.slice(0, 3).forEach(r => priceLines.push(candle.createPriceLine({ price: r.price, color: 'rgba(255,80,0,.5)', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'R' })));
    }
    const on = OVERLAYS.find(o => o.key === 'crosses').on;
    candle.setMarkers(on ? data.chart.markers.map(m => ({ time: m.time, position: m.position, shape: m.shape, text: m.kind === 'golden' ? 'Golden' : 'Death', color: m.kind === 'golden' ? UP : DOWN })) : []);
  }

  function legend(p) {
    const el = root.querySelector('#tx-legend'); if (!el) return;
    const key = p && p.time ? (typeof p.time === 'string' ? p.time : `${p.time.year}-${String(p.time.month).padStart(2, '0')}-${String(p.time.day).padStart(2, '0')}`) : null;
    const c = data.chart.candles[key != null ? idx.get(key) : data.chart.candles.length - 1]; if (!c) return;
    const at = k => { const f = (data.chart[k] || []).find(x => x.time === c.time); return f ? f.value : '--'; };
    el.innerHTML = `<span>${c.time}</span><span>O <b>${c.open}</b></span><span>H <b>${c.high}</b></span><span>L <b>${c.low}</b></span><span>C <b class="${c.close >= c.open ? 'up' : 'down'}">${c.close}</b></span>`
      + OVERLAYS.filter(o => o.on && data.chart[o.key]).map(o => `<span style="color:${o.color}">${o.label} <b>${at(o.key)}</b></span>`).join('');
  }

  function setRange(bars) { const n = data.chart.candles.length; charts[0].timeScale().setVisibleLogicalRange({ from: Math.max(0, n - bars), to: n + 3 }); }

  function mountCharts() {
    charts.forEach(c => c.remove());
    charts = [buildMain(root.querySelector('#tx-main'))];
    root.querySelectorAll('.tx-pane').forEach(p => {
      const el = p.querySelector('.pc'); el.innerHTML = '';
      charts.push(buildPane(el, p.querySelector('.tx-pane-tabs .active').dataset.ind));
    });
    let syncing = false;
    charts.forEach(src => src.timeScale().subscribeVisibleLogicalRangeChange(r => {
      if (syncing || !r) return; syncing = true;
      charts.forEach(d => d !== src && d.timeScale().setVisibleLogicalRange(r)); syncing = false;
    }));
    charts.forEach((src, i) => src.subscribeCrosshairMove(p => charts.forEach((d, j) => {
      if (i === j) return;
      try { p.time ? d.setCrosshairPosition(NaN, p.time, j === 0 ? candle : undefined) : d.clearCrosshairPosition(); } catch (e) {}
    })));
    applyOverlays();
    setRange(+root.querySelector('#tx-range .active').dataset.bars);
    legend(null);
  }

  // ── Visual primitives ──
  function gaugeSVG(score) {
    const W = 150, H = 86, cx = W / 2, cy = 74, r = 62;
    const pt = (a, rr = r) => [cx + rr * Math.cos(a), cy - rr * Math.sin(a)];
    const arc = (a0, a1, c) => { const [x0, y0] = pt(a0), [x1, y1] = pt(a1); return `<path d="M${x0},${y0} A${r},${r} 0 0 1 ${x1},${y1}" stroke="${c}" stroke-width="7" fill="none" stroke-linecap="round"/>`; };
    let s = '';
    [DOWN, '#8a3c1c', '#3a3a3f', '#1b6e1e', UP].forEach((c, i) => { s += arc(Math.PI * (1 - i / 5) - 0.04, Math.PI * (1 - (i + 1) / 5) + 0.04, c); });
    const [nx, ny] = pt(Math.PI * (1 - (score + 100) / 200), r - 16);
    s += `<line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="4" fill="#fff"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" width="150" height="86" role="img" aria-label="Score ${score}">${s}</svg>`;
  }
  function dbar(v) {
    const w = Math.min(Math.abs(v), 100) / 2, left = v >= 0 ? 50 : 50 - w;
    return `<div class="tx-g"><div class="c" style="left:50%"></div><div class="f" style="left:${left}%;width:${w}%;background:${v >= 0 ? UP : DOWN}"></div></div>`;
  }
  function gauge(g, verdict) {
    if (!g) return '<div class="tx-g-blank"></div>';
    const P = x => ((x - g.lo) / (g.hi - g.lo)) * 100, col = colorOf(verdict);
    if (g.mid != null) {
      const a = P(g.mid), b = P(g.v);
      return `<div class="tx-g"><div class="c" style="left:${a}%"></div><div class="f" style="left:${Math.min(a, b)}%;width:${Math.abs(b - a)}%;background:${col}"></div></div>`;
    }
    let z = '';
    if (g.zones) {
      const z1 = P(g.zones[0]), z2 = P(g.zones[g.zones.length - 1]);
      z = `<div class="z" style="left:0;width:${z1}%"></div><div class="z" style="left:${z2}%;right:0"></div>` + g.zones.map(x => `<div class="c" style="left:${P(x)}%;background:#3a3a3f"></div>`).join('');
    }
    return `<div class="tx-g">${z}<div class="mk" style="left:${P(g.v)}%;background:${col === NEU ? '#fff' : col}"></div></div>`;
  }
  const arrow = v => `<span class="arrow" style="color:${colorOf(v)}">${v === 'bullish' ? '▲' : v === 'bearish' ? '▼' : '●'}</span>`;

  // Mini chart (SVG). Series are arrays aligned to the last N candles; null = gap.
  const N = 252;
  const S = key => { const m = new Map((data.chart[key] || []).map(p => [p.time, p.value])); return data.chart.candles.slice(-N).map(c => m.has(c.time) ? m.get(c.time) : null); };
  function spark(o) {
    const W = 400, H = o.h || 60, R = 40, n = (o.lines?.[0]?.v || o.hist?.v || o.bars?.v || o.area?.v).length;
    const vals = [...(o.lines || []).flatMap(l => l.v), ...(o.hist ? o.hist.v : []), ...(o.bars ? o.bars.v : []), ...(o.area ? o.area.v : []), ...(o.refs || [])].filter(v => v != null && isFinite(v));
    if (!vals.length) return '';
    let [lo, hi] = o.range || [Math.min(...vals), Math.max(...vals)];
    if (o.cap) hi = Math.min(hi, o.cap);
    if (o.hist || o.bars || o.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    if (o.bars) lo = 0;
    const pad = (hi - lo) * 0.06 || 1; if (!o.range) { hi += pad; if (!o.bars) lo -= pad; }
    const x = i => (i / (n - 1)) * (W - R), y = v => 3 + (1 - (v - lo) / (hi - lo)) * (H - 6);
    let s = '';
    (o.bands || []).forEach(([a, b]) => { s += `<rect x="0" y="${y(b)}" width="${W - R}" height="${y(a) - y(b)}" fill="rgba(255,255,255,.04)"/>`; });
    (o.refs || []).forEach(v => { s += `<line x1="0" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#303034" stroke-dasharray="3 3"/><text x="${W - R + 4}" y="${y(v) + 3}">${v}</text>`; });
    if (o.zero) s += `<line x1="0" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="#303034"/>`;
    const bw = Math.max(1, (W - R) / n - 0.4);
    if (o.bars) o.bars.v.forEach((v, i) => { if (v != null) { const t = y(Math.min(v, hi)); s += `<rect x="${x(i) - bw / 2}" y="${t}" width="${bw}" height="${y(0) - t}" fill="${o.bars.c[i]}"/>`; } });
    if (o.hist) o.hist.v.forEach((v, i) => { if (v != null) s += `<rect x="${x(i) - bw / 2}" y="${Math.min(y(v), y(0))}" width="${bw}" height="${Math.abs(y(0) - y(v))}" fill="${v >= 0 ? 'rgba(0,200,5,.55)' : 'rgba(255,80,0,.55)'}"/>`; });
    const path = v => { let d = '', pen = false; v.forEach((p, i) => { if (p == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p).toFixed(1); pen = true; }); return d; };
    if (o.area) { const d = path(o.area.v); if (d) s += `<path d="${d}L${x(n - 1)},${y(0)}L0,${y(0)}Z" fill="${o.area.fill}"/><path d="${d}" stroke="${o.area.color}" stroke-width="1.2" fill="none"/>`; }
    (o.lines || []).forEach(l => { s += `<path d="${path(l.v)}" stroke="${l.color}" stroke-width="${l.w || 1.3}" fill="none" ${l.dash ? 'stroke-dasharray="4 3"' : ''}/>`; });
    const lead = o.lines?.[0] || o.area || o.hist, last = lead ? [...lead.v].reverse().find(v => v != null) : null;
    if (last != null && !o.noLast) s += `<rect x="${W - R + 2}" y="${y(last) - 7}" width="${R - 2}" height="14" rx="3" fill="${lead.color || '#303034'}"/><text x="${W - R + 5}" y="${y(last) + 3.5}" style="fill:#000;font-weight:700">${o.fmt ? o.fmt(last) : last}</text>`;
    else if (!o.refs) s += `<text x="${W - R + 4}" y="10">${o.fmt ? o.fmt(hi) : Math.round(hi)}</text><text x="${W - R + 4}" y="${H - 2}">${o.fmt ? o.fmt(lo) : Math.round(lo)}</text>`;
    return `<svg class="tx-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px">${s}</svg>`;
  }
  const sub = (title, keys) => `<div class="tx-sub">${title}${keys ? ' ' + keys.map(([l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join('') : ''}<span style="margin-left:auto">1Y</span></div>`;
  const kfmt = v => Math.abs(v) >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(0) + 'M' : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : Math.round(v);

  // ── Rows ──
  const sigRow = s => `<div class="metric-row tx-row"><span class="label"><span>${esc(s.name.replace('Candle: ', ''))}</span>${ti(s.detail)}</span>${gauge(s.gauge, s.verdict)}<span class="value num" style="color:${s.verdict === 'neutral' ? 'var(--t-text)' : colorOf(s.verdict)}">${esc(s.value)}</span>${arrow(s.verdict)}</div>`;
  const row = (label, value, tip, g, v = null) => g
    ? `<div class="metric-row tx-row"><span class="label"><span>${label}</span>${tip ? ti(tip) : ''}</span>${g}<span class="value num">${value}</span>${v ? arrow(v) : '<span></span>'}</div>`
    : `<div class="metric-row tx-row plain"><span class="label"><span>${label}</span>${tip ? ti(tip) : ''}</span><span class="value num">${value}</span>${v ? arrow(v) : '<span></span>'}</div>`;
  const sigs = cat => data.signals.filter(s => s.category === cat).map(sigRow).join('');
  const sec = (title, body, side = '') => `<div class="tx-sec"><h3><span>${title}</span><span class="side">${side}</span></h3>${body}</div>`;
  const posG = (p, c = '#fff') => `<div class="tx-g"><div class="mk" style="left:${Math.max(0, Math.min(100, p ?? 0))}%;background:${c}"></div></div>`;

  // ── Header & chart ──
  function header(d, toggleHtml) {
    return `<div class="tx-price-header">
      <div>
        <span class="live-price num">${money(d.price)}</span><span class="price-change num ${cls(d.change)}">${d.change >= 0 ? '+' : '−'}${money(Math.abs(d.change))} (${pct(d.change_pct, 2)})</span>
        <div class="price-source">Yahoo Finance · daily close ${d.as_of}</div>
        <div class="tx-headline"><i style="background:${colorOf(verdictOf(d.rating))}"></i>${esc(d.headline)}</div>
      </div>${toggleHtml}</div>`;
  }
  function chartArea() {
    const pane = sel => `<div class="tx-pane"><div class="tx-pane-tabs">${Object.keys(PANES).map(k => `<button class="${k === sel ? 'active' : ''}" data-ind="${k}">${k}</button>`).join('')}</div><div class="pc"></div></div>`;
    return `<div class="tx-legend num" id="tx-legend"></div><div class="tx-main" id="tx-main"></div>${pane('RSI')}${pane('MACD')}
      <div class="tx-tabs-row">
        <div class="period-tabs tx-period" id="tx-range">${[['1M', 21], ['3M', 63], ['6M', 126], ['1Y', 252], ['2Y', 504]].map(([l, b]) => `<button class="period-tab ${l === '6M' ? 'active' : ''}" data-bars="${b}">${l}</button>`).join('')}</div>
        <div class="tx-chips" id="tx-overlays">${OVERLAYS.map(o => `<button class="tx-chip ${o.on ? 'on' : ''}" data-key="${o.key}"><i style="background:${o.color}"></i>${o.label}</button>`).join('')}</div>
      </div>`;
  }

  // ── Right column: rating + snapshot ──
  function summary(d) {
    const t = d.tally, tot = t.bullish + t.bearish + t.neutral || 1, v = d.volatility, L = d.levels;
    const hz = (l, h) => `<div class="metric-row tx-row"><span class="label"><span>${l}</span></span>${dbar(h.score)}<span class="value" style="color:${colorOf(verdictOf(h.rating))}">${h.rating}</span>${arrow(verdictOf(h.rating))}</div>`;
    const cat = (k, s) => `<div class="metric-row tx-row"><span class="label"><span>${CATS[k] || k}</span></span>${dbar(s)}<span class="value num ${cls(s)}">${s > 0 ? '+' : ''}${s}</span><span></span></div>`;
    return sec(`Technical Rating`, `
        <div class="tx-rating">${gaugeSVG(d.score)}<div><div class="r ${cls(d.score)}">${d.rating}</div><div class="s num">Score ${d.score > 0 ? '+' : ''}${d.score} / 100</div></div></div>
        <div class="tx-tally"><div style="width:${t.bullish / tot * 100}%;background:${UP}"></div><div style="width:${t.neutral / tot * 100}%;background:#3a3a3f"></div><div style="width:${t.bearish / tot * 100}%;background:${DOWN}"></div></div>
        <div class="tx-tally-l num"><span class="up">${t.bullish} bullish</span><span>${t.neutral} neutral</span><span class="down">${t.bearish} bearish</span></div>`, ti(TIPS.rating))
      + sec('Time Horizon', hz('Short term', d.horizons.short) + hz('Medium term', d.horizons.medium) + hz('Long term', d.horizons.long), ti(TIPS.horizon))
      + sec('Score Breakdown', Object.entries(d.category_scores).map(([k, s]) => cat(k, s)).join(''))
      + sec('Snapshot',
        row('ATR (14)', `${money(v.atr)} <span class="mut">${v.atr_pct}%</span>`, TIPS.atr)
        + row('Volatility (20d)', `${v.hv20 ?? '--'}%`, TIPS.hv, posG(v.hv_rank, v.hv_rank >= 75 ? DOWN : v.hv_rank <= 25 ? UP : '#fff'))
        + row('Beta vs SPY', v.beta ?? '--', TIPS.beta)
        + row('52-week range', `${L.pos_52w}%`, TIPS.pos52, posG(L.pos_52w))
        + row('Off 52-week high', `<span class="${cls(v.current_drawdown)}">${pct(v.current_drawdown)}</span>`, TIPS.dd)
        + row('RSI (14)', d.indicators.rsi ?? '--', null, posG(d.indicators.rsi, '#bf5af2')));
  }

  // ── Detail sections ──
  function sections(d) {
    const v = d.volatility, c = data.chart.candles.slice(-N);
    const trend = sec('Trend',
      sub('Price vs averages', [['Price', '#fff'], ['SMA 50', '#bf5af2'], ['SMA 200', '#8e8e93']])
      + spark({ h: 90, lines: [{ v: c.map(x => x.close), color: '#ffffff' }, { v: S('sma50'), color: '#bf5af2' }, { v: S('sma200'), color: '#8e8e93', dash: 1 }], fmt: x => x.toFixed(0) })
      + sub('ADX trend strength', [['ADX', '#fff'], ['+DI', UP], ['−DI', DOWN]])
      + spark({ h: 50, lines: [{ v: S('adx'), color: '#ffffff' }, { v: S('pdi'), color: UP, w: 1 }, { v: S('mdi'), color: DOWN, w: 1 }], refs: [25], noLast: 1 })
      + sigs('trend'));
    const mom = sec('Momentum',
      sub('RSI (14)', null) + spark({ h: 55, lines: [{ v: S('rsi'), color: '#bf5af2' }], range: [0, 100], bands: [[30, 70]], refs: [30, 70], noLast: 1 })
      + sub('MACD (12,26,9)', [['MACD', '#64d2ff'], ['Signal', '#ff9f0a']]) + spark({ h: 55, hist: { v: S('macd_hist') }, lines: [{ v: S('macd'), color: '#64d2ff' }, { v: S('macd_sig'), color: '#ff9f0a' }], noLast: 1, fmt: x => x.toFixed(1) })
      + sub('Stochastic', [['%K', '#64d2ff'], ['%D', '#ff9f0a']]) + spark({ h: 45, lines: [{ v: S('stoch_k'), color: '#64d2ff' }, { v: S('stoch_d'), color: '#ff9f0a' }], range: [0, 100], bands: [[20, 80]], refs: [20, 80], noLast: 1 })
      + sigs('momentum'));
    const vols = data.chart.volume.slice(-N);
    const vol = sec('Volume & Money Flow',
      sub('Volume', [['50-day avg', '#fff']]) + spark({ h: 55, cap: (() => { const a = vols.map(x => x.value).sort((p, q) => p - q); return a[Math.floor(a.length * 0.97)] * 1.15; })(), bars: { v: vols.map(x => x.value), c: vols.map(x => x.up ? 'rgba(0,200,5,.45)' : 'rgba(255,80,0,.45)') }, lines: [{ v: S('vol_avg'), color: '#ffffff', w: 1 }], noLast: 1, fmt: kfmt })
      + sub('On-balance volume', null) + spark({ h: 45, lines: [{ v: S('obv'), color: '#64d2ff' }], noLast: 1, fmt: kfmt })
      + sub('Chaikin money flow', null) + spark({ h: 40, hist: { v: S('cmf') }, noLast: 1, fmt: x => x.toFixed(2) })
      + sigs('volume'));
    const vola = sec('Volatility & Risk',
      sub('Historical volatility (20d, annualized)', null) + spark({ h: 50, area: { v: S('hv20'), color: '#ff9f0a', fill: 'rgba(255,159,10,.12)' }, noLast: 1, fmt: x => x.toFixed(0) + '%' })
      + sub('Drawdown from 1-year high', null) + spark({ h: 50, area: { v: S('dd'), color: DOWN, fill: 'rgba(255,80,0,.15)' }, zero: 1, noLast: 1, fmt: x => x.toFixed(0) + '%' })
      + sub('Bollinger bandwidth', null) + spark({ h: 40, lines: [{ v: S('bbw'), color: '#5e5ce6' }], noLast: 1, fmt: x => x.toFixed(0) + '%' })
      + sigs('volatility')
      + row('ATR (14)', `${money(v.atr)} <span class="mut">${v.atr_pct}%</span>`, TIPS.atr)
      + row('Volatility percentile', v.hv_rank ?? '--', TIPS.hv, posG(v.hv_rank))
      + row('1-year volatility', `${v.hv1y ?? '--'}%`, null)
      + row('Max drawdown (1Y)', `<span class="down">${pct(v.max_drawdown_1y)}</span>`, null)
      + row('Beta / correlation to SPY', `${v.beta ?? '--'} / ${v.corr_spy ?? '--'}`, TIPS.beta)
      + row('Bollinger squeeze', v.squeeze ? '<span class="up">Active</span>' : 'No', TIPS.squeeze, posG(100 - (v.bandwidth_rank ?? 50))));
    // Relative strength: both normalized to 100 one year ago
    const px = c.map(x => x.close), spy = S('spy');
    const base = (arr) => { const f = arr.find(v => v != null); return arr.map(v => v == null || !f ? null : v / f * 100); };
    const nS = base(px), nB = base(spy), ratio = nS.map((v, i) => v != null && nB[i] != null ? v / nB[i] * 100 : null);
    const R = d.relative, P = d.performance;
    const max = Math.max(10, ...['1W', '1M', '3M', '6M', 'YTD', '1Y'].flatMap(k => [Math.abs(P[k] || 0), Math.abs(R[k]?.spy || 0)]));
    const pbar = (val, h, col) => { if (val == null) return `<div class="tx-pbar" style="height:${h}px"></div>`; const w = Math.abs(val) / max * 50, l = val >= 0 ? 50 : 50 - w; return `<div class="tx-pbar" style="height:${h}px"><div class="m"></div><div class="f" style="left:${l}%;width:${w}%;background:${col}"></div></div>`; };
    const rel = sec('Relative Strength',
      (spy.some(v => v != null) ? sub(`${esc(d.ticker)} vs S&amp;P 500, rebased to 100`, [[d.ticker, UP], ['SPY', '#8e8e93']]) + spark({ h: 80, lines: [{ v: nS, color: UP }, { v: nB, color: '#8e8e93' }], refs: [100], noLast: 1 })
        + sub('Ratio (rising = outperforming)', null) + spark({ h: 40, lines: [{ v: ratio, color: '#64d2ff' }], refs: [100], noLast: 1 }) : '<p class="mut">Benchmark unavailable</p>')
      + sigs('relative')
      + `<div class="tx-perf"><div class="tx-sub" style="margin-top:12px"><span>Period</span><span style="margin-left:auto">${esc(d.ticker)} / SPY / Excess</span></div>`
      + ['1W', '1M', '3M', '6M', 'YTD', '1Y'].map(k => `<div class="metric-row tx-row"><span class="label"><span>${k}</span></span><div>${pbar(P[k], 7, P[k] >= 0 ? UP : DOWN)}${pbar(R[k]?.spy, 3, '#55555c')}</div><span class="value num ${cls(P[k])}">${pct(P[k])}</span><span class="value num ${cls(R[k]?.excess)}">${R[k] ? pct(R[k].excess) : '--'}</span></div>`).join('') + '</div>');
    const lv = sec(`<span>Key Levels</span>`, `<div class="tx-ladder" id="tx-ladder">${ladder(d, 'sr')}</div>`
      + row('52-week high', money(d.levels.high_52w)) + row('52-week low', money(d.levels.low_52w))
      + row('VWAP from 52w low', money(d.levels.avwap_52w_low), 'Volume-weighted average price of everyone who bought since the 52-week low.')
      + row('VWAP from 52w high', money(d.levels.avwap_52w_high), 'Volume-weighted average price of everyone who bought since the 52-week high.'),
      `<span id="tx-ltip">${ti(TIPS.levels)}</span><span class="tx-seg" id="tx-lmode"><button class="active" data-m="sr">S/R</button><button data-m="fib">Fib</button><button data-m="piv">Pivots</button></span>`);
    return `<div class="tx-sections">${trend}${mom}${vol}${vola}${rel}${lv}${tradeSec(d)}${patternSec(d)}</div>`;
  }

  function tradeSec(d) {
    const t = d.trade, p = d.price, r = t.risk_per_share || 1;
    const lo = t.stop - 0.4 * r, hi = t.target2 + 0.3 * r, X = v => ((v - lo) / (hi - lo)) * 100;
    const pt = (v, label, color) => `<div class="pt" style="left:${X(v)}%;color:${color}"><div class="dot"></div><b class="num">${money(v)}</b>${label}</div>`;
    const bias = { long: ['up', 'Long bias'], short: ['down', 'Counter-trend'], wait: ['mut', 'Wait for trigger'] }[t.bias];
    return sec('Trade Setup', `<div class="tx-rr">
        <div class="track"><div style="width:${X(t.stop)}%"></div><div style="width:${X(p) - X(t.stop)}%;background:var(--t-down-dim)"></div><div style="width:${X(t.target2) - X(p)}%;background:var(--t-up-dim)"></div></div>
        ${pt(t.stop, 'Stop', DOWN)}${pt(p, 'Now', '#fff')}${pt(t.target1, `T1 ${t.rr1}R`, UP)}${pt(t.target2, `T2 ${t.rr2}R`, UP)}
      </div>`
      + row('Bias', `<span class="${bias[0]}">${bias[1]}</span>`)
      + row('Bull trigger', `<span class="up">${money(t.bull_trigger)}</span>`, 'A daily close above this resistance on strong volume confirms upside.')
      + row('Bear trigger', `<span class="down">${money(t.bear_trigger)}</span>`, 'A daily close below this support breaks the setup.')
      + row('Entry zone', `${money(t.entry_zone[0])} – ${money(t.entry_zone[1])}`)
      + row('Stop', `<span class="down">${money(t.stop)}</span>`, null)
      + row('Risk per share', `${money(t.risk_per_share)} <span class="mut">${t.risk_pct}%</span>`)
      + row('Target 1 / 2', `${money(t.target1)} / ${money(t.target2)}`)
      + row('Typical move 1W / 1M', `±${money(t.expected_move_1w)} / ±${money(t.expected_move_1m)}`, 'One standard deviation move implied by 20-day volatility.'), ti(TIPS.trade));
  }

  function patternSec(d) {
    const P = d.patterns, rows = [];
    P.candles.forEach(c => rows.push(row(`${esc(c.pattern)} <span class="mut">${esc(c.date)}</span>`, `<span style="color:${colorOf(c.bias)}">${c.bias}</span>`, c.meaning, undefined, c.bias)));
    P.divergences.forEach(v => rows.push(row(`${esc(v.type)} <span class="mut">${esc(v.indicator)}</span>`, `<span style="color:${colorOf(v.bias)}">${v.bias}</span>`, v.detail, undefined, v.bias)));
    if (P.ma_cross) { const b = P.ma_cross.type === 'Golden Cross' ? 'bullish' : 'bearish'; rows.push(row(`${P.ma_cross.type} <span class="mut">${P.ma_cross.days_ago}d ago</span>`, P.ma_cross.date, '50-day average crossed the 200-day.', undefined, b)); }
    const sb = /uptrend/.test(P.structure) ? 'bullish' : /downtrend/.test(P.structure) ? 'bearish' : 'neutral';
    rows.push(row('Swing structure', esc(P.structure.split(' (')[0]), 'From the last ~9 months of pivot highs and lows.', undefined, sb));
    if (!P.divergences.length) rows.push(row('Divergences', '<span class="mut">None</span>', 'No price/RSI or price/MACD divergence in 90 sessions: momentum agrees with price.'));
    return sec('Patterns', rows.join(''));
  }

  function render(d, toggleHtml) {
    return `<div class="tx">
      <div class="tx-top"><div>${header(d, toggleHtml)}${chartArea()}</div><aside>${summary(d)}</aside></div>
      ${sections(d)}
      <details class="tx-more"><summary>Full written analysis</summary><div class="body">${d.narrative.map(p => `<p><b>${esc(p.title)}</b>${esc(p.text)}</p>`).join('')}</div></details>
      <div class="tx-disc">Generated automatically from daily price and volume data. Not investment advice.</div>
    </div>`;
  }

  function wire(d) {
    root.querySelector('#tx-range').addEventListener('click', e => { const b = e.target.closest('.period-tab'); if (!b) return; root.querySelectorAll('#tx-range .period-tab').forEach(x => x.classList.toggle('active', x === b)); setRange(+b.dataset.bars); });
    root.querySelector('#tx-overlays').addEventListener('click', e => { const b = e.target.closest('.tx-chip'); if (!b) return; const o = OVERLAYS.find(x => x.key === b.dataset.key); o.on = !o.on; b.classList.toggle('on', o.on); applyOverlays(); legend(null); });
    root.querySelectorAll('.tx-pane-tabs').forEach(t => t.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      t.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
      const r = charts[0].timeScale().getVisibleLogicalRange(); mountCharts(); if (r) charts[0].timeScale().setVisibleLogicalRange(r);
    }));
    root.querySelector('#tx-lmode').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      root.querySelectorAll('#tx-lmode button').forEach(x => x.classList.toggle('active', x === b));
      root.querySelector('#tx-ladder').innerHTML = ladder(d, b.dataset.m);
      root.querySelector('#tx-ltip').innerHTML = ti({ sr: TIPS.levels, fib: TIPS.fib, piv: TIPS.pivots }[b.dataset.m]);
    });
  }

  function ladder(d, mode) {
    const L = d.levels; let pts;
    if (mode === 'fib') pts = L.fibonacci.map(f => ({ price: f.price, label: (f.ratio * 100).toFixed(1) + '%', tip: `${(f.ratio * 100).toFixed(1)}% retracement. ${L.fib_note}` }));
    else if (mode === 'piv') pts = ['R3', 'R2', 'R1', 'P', 'S1', 'S2', 'S3'].map(k => ({ price: L.pivots[k], label: k, tip: `${k} floor pivot for the next session` }));
    else pts = [...L.resistances, ...L.supports].map(l => ({ price: l.price, label: l.source.replace('swing pivots', 'Swing').replace('VWAP anchored at 52w ', 'VWAP ').replace('-day SMA', 'd SMA'), touches: l.touches,
      tip: `${l.source}${l.touches ? `, ${l.touches} touches` : ''} · ${l.strength} · ${pct(l.distance_pct)} from price` }));
    pts = pts.filter(p => p.price != null);
    const all = [...pts.map(p => p.price), d.price], lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1;
    const y = p => 6 + (1 - (p - lo) / span) * 88;
    // Nudge labels apart so they never overlap (min 7% vertical gap).
    const rows = [...pts.map(p => ({ ...p })), { price: d.price, now: true }].sort((a, b) => b.price - a.price);
    rows.forEach(r => r.y = y(r.price));
    for (let i = 1; i < rows.length; i++) if (rows[i].y - rows[i - 1].y < 7.5) rows[i].y = rows[i - 1].y + 7.5;
    const over = rows.length ? rows[rows.length - 1].y - 96 : 0; if (over > 0) rows.forEach(r => r.y -= over * (r.y / rows[rows.length - 1].y));
    return rows.map(r => {
      if (r.now) return `<div class="tx-lv now" style="top:${r.y}%"><span class="src">Now</span><span class="ln"></span><span class="p num">${money(r.price)}</span></div>`;
      const color = r.price >= d.price ? DOWN : UP;
      const w = r.touches ? `<span class="w">${[1, 2, 3, 4].map(i => `<b class="${r.touches >= i ? 'on' : ''}"></b>`).join('')}</span>` : '';
      return `<div class="tx-lv" style="top:${r.y}%;color:${color}" data-tip="${esc(r.tip)}"><span class="src">${esc(r.label)}</span>${w}<span class="ln"></span><span class="p num">${money(r.price)}</span></div>`;
    }).join('');
  }

  async function mount(container, ticker, { toggleHtml = '', isCurrent = () => true } = {}) {
    unmount();
    root = container;
    root.innerHTML = `<div class="tx"><div class="tx-top"><div><div class="tx-price-header"><div></div>${toggleHtml}</div><div class="tx-loading"><div class="tx-spin"></div>Analyzing ${esc(ticker)}…</div></div><aside></aside></div></div>`;
    initTips();
    let d;
    try { const r = await fetch(`/api/stock/${encodeURIComponent(ticker)}/technicals`); d = await r.json(); } catch (e) { d = { error: e.message }; }
    if (!isCurrent() || root !== container) return;
    if (!d || d.error) { root.innerHTML = `<div class="tx"><div class="tx-price-header"><div></div>${toggleHtml}</div><div class="tx-err">Technical analysis unavailable: ${esc(d && d.error)}</div></div>`; return; }
    if (typeof LightweightCharts === 'undefined') { root.innerHTML = `<div class="tx"><div class="tx-err">Chart library failed to load.</div></div>`; return; }
    data = d; idx = new Map(d.chart.candles.map((c, i) => [c.time, i]));
    root.innerHTML = render(d, toggleHtml);
    mountCharts();
    wire(d);
  }

  function unmount() {
    charts.forEach(c => { try { c.remove(); } catch (e) {} });
    charts = []; series = {}; candle = null; priceLines = []; data = null;
    if (tipEl) { tipEl.remove(); tipEl = null; }
    if (tipRoot) { tipRoot.removeEventListener('mouseover', onTipOver); tipRoot.removeEventListener('mouseout', onTipOut); tipRoot = null; }
    root = null;
  }

  window.Technicals = { mount, unmount };
})();
