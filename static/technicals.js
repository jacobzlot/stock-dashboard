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

  // ── Small visual primitives ──
  function gaugeSVG(score) {
    const W = 220, H = 128, cx = W / 2, cy = 104, r = 88;
    const pt = (a, rr = r) => [cx + rr * Math.cos(a), cy - rr * Math.sin(a)];
    const arc = (a0, a1, c) => { const [x0, y0] = pt(a0), [x1, y1] = pt(a1); return `<path d="M${x0},${y0} A${r},${r} 0 0 1 ${x1},${y1}" stroke="${c}" stroke-width="9" fill="none" stroke-linecap="round"/>`; };
    let s = '';
    [DOWN, '#8a3c1c', '#3a3a3f', '#1b6e1e', UP].forEach((c, i) => { s += arc(Math.PI * (1 - i / 5) - 0.035, Math.PI * (1 - (i + 1) / 5) + 0.035, c); });
    const a = Math.PI * (1 - (score + 100) / 200), [nx, ny] = pt(a, r - 20);
    s += `<line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="5" fill="#fff"/>`;
    s += `<text x="${cx - r}" y="${cy + 20}" fill="#6b6b73" font-size="10" text-anchor="middle">Sell</text><text x="${cx + r}" y="${cy + 20}" fill="#6b6b73" font-size="10" text-anchor="middle">Buy</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:230px" role="img" aria-label="Score ${score}">${s}</svg>`;
  }
  function dbar(v, color) {
    const w = Math.min(Math.abs(v), 100) / 2, left = v >= 0 ? 50 : 50 - w;
    return `<div class="tx-dbar"><div class="m"></div><div class="f" style="left:${left}%;width:${w}%;background:${color || (v >= 0 ? UP : DOWN)}"></div></div>`;
  }
  function gauge(g, verdict) {
    if (!g) return '<div class="tx-g-blank"></div>';
    const P = x => ((x - g.lo) / (g.hi - g.lo)) * 100;
    const col = colorOf(verdict);
    if (g.mid != null) {
      const a = P(g.mid), b = P(g.v);
      return `<div class="tx-g"><div class="c" style="left:${a}%"></div><div class="f" style="left:${Math.min(a, b)}%;width:${Math.abs(b - a)}%;background:${col}"></div></div>`;
    }
    let z = '';
    if (g.zones) {
      const [z1, z2] = [P(g.zones[0]), P(g.zones[g.zones.length - 1])];
      z += `<div class="z" style="left:0;width:${z1}%;background:rgba(255,255,255,.04)"></div><div class="z" style="left:${z2}%;right:0;background:rgba(255,255,255,.04)"></div>`;
      g.zones.forEach(x => { z += `<div class="c" style="left:${P(x)}%;background:#3a3a3f"></div>`; });
    }
    return `<div class="tx-g">${z}<div class="mk" style="left:${P(g.v)}%;background:${col === NEU ? '#fff' : col}"></div></div>`;
  }

  // ── Sections ──
  function header(d, toggleHtml) {
    const hv = verdictOf(d.rating);
    return `<div class="tx-top">
      <div>
        <div class="tx-price num">${money(d.price)}</div>
        <div class="tx-chg num ${cls(d.change)}">${d.change >= 0 ? '+' : '−'}${money(Math.abs(d.change))} (${pct(d.change_pct, 2)}) <span class="mut" style="font-weight:400">· ${d.as_of}</span></div>
        <div class="tx-head-pill"><i style="background:${colorOf(hv)}"></i>${esc(d.headline)}</div>
      </div>
      ${toggleHtml}
    </div>`;
  }

  function chartArea() {
    const pane = sel => `<div class="tx-pane"><div class="tx-pane-tabs">${Object.keys(PANES).map(k => `<button class="${k === sel ? 'active' : ''}" data-ind="${k}">${k}</button>`).join('')}</div><div class="pc"></div></div>`;
    return `<div class="tx-controls">
        <div class="tx-pills" id="tx-range">${[['1M', 21], ['3M', 63], ['6M', 126], ['1Y', 252], ['2Y', 504]].map(([l, b]) => `<button class="tx-pill ${l === '6M' ? 'active' : ''}" data-bars="${b}">${l}</button>`).join('')}</div>
        <div class="tx-pills" id="tx-overlays">${OVERLAYS.map(o => `<button class="tx-chip ${o.on ? 'on' : ''}" data-key="${o.key}"><i style="background:${o.color}"></i>${o.label}</button>`).join('')}</div>
      </div>
      <div class="tx-legend num" id="tx-legend"></div>
      <div class="tx-main" id="tx-main"></div>${pane('RSI')}${pane('MACD')}`;
  }

  function stats(d) {
    const v = d.volatility, L = d.levels;
    const mini = (p, c) => `<div class="mini"><b style="width:${Math.max(0, Math.min(100, p))}%;background:${c}"></b></div>`;
    const cell = (l, tip, val, extra = '') => `<div class="tx-stat"><div class="l">${l} ${ti(tip)}</div><div class="v num">${val}</div>${extra}</div>`;
    return `<div class="tx-stats">
      ${cell('ATR', TIPS.atr, `${money(v.atr)} <span class="mut" style="font-size:11px">${v.atr_pct}%</span>`)}
      ${cell('Volatility', TIPS.hv, `${v.hv20 ?? '--'}%`, mini(v.hv_rank, v.hv_rank >= 75 ? DOWN : v.hv_rank <= 25 ? UP : NEU))}
      ${cell('Beta', TIPS.beta, v.beta ?? '--')}
      ${cell('52W range', TIPS.pos52, `${L.pos_52w}%`, mini(L.pos_52w, '#fff'))}
      ${cell('Off high', TIPS.dd, `<span class="${cls(v.current_drawdown)}">${pct(v.current_drawdown)}</span>`)}
      ${cell('Squeeze', TIPS.squeeze, v.squeeze ? '<span class="up">Active</span>' : 'No', mini(100 - (v.bandwidth_rank ?? 50), v.squeeze ? UP : NEU))}
    </div>`;
  }

  function sidebar(d) {
    const t = d.tally, tot = t.bullish + t.bearish + t.neutral || 1;
    const key = [...d.signals].sort((a, b) => Math.abs(b.score) - Math.abs(a.score)).slice(0, 6);
    return `<div class="tx-card"><h4>Technical rating ${ti(TIPS.rating)}</h4><div class="tx-rating">${gaugeSVG(d.score)}
        <div class="r ${cls(d.score)}">${d.rating}</div><div class="s num">${d.score > 0 ? '+' : ''}${d.score} / 100</div>
        <div class="tx-tally"><div style="width:${t.bullish / tot * 100}%;background:${UP}"></div><div style="width:${t.neutral / tot * 100}%;background:#3a3a3f"></div><div style="width:${t.bearish / tot * 100}%;background:${DOWN}"></div></div>
        <div class="tx-tally-l num"><span class="up">${t.bullish} bullish</span><span>${t.neutral} neutral</span><span class="down">${t.bearish} bearish</span></div>
      </div></div>
      <div class="tx-card"><h4>Horizon ${ti(TIPS.horizon)}</h4>
        ${[['Short', d.horizons.short], ['Medium', d.horizons.medium], ['Long', d.horizons.long]].map(([l, h]) => `<div class="tx-hz"><span>${l}</span>${dbar(h.score)}<span class="tag ${verdictOf(h.rating)}">${h.rating}</span></div>`).join('')}
      </div>
      <div class="tx-card"><h4>By category</h4>
        ${Object.entries(d.category_scores).map(([k, s]) => `<div class="tx-hz"><span>${CATS[k] || k}</span>${dbar(s)}<span class="num ${cls(s)}" style="justify-self:end;font-weight:700">${s > 0 ? '+' : ''}${s}</span></div>`).join('')}
      </div>
      <div class="tx-card"><h4>Strongest signals</h4><div class="tx-chips">
        ${key.map(s => `<span class="tx-kchip" data-tip="${esc(s.detail)}"><i style="background:${colorOf(s.verdict)}"></i>${esc(s.name.replace('Candle: ', ''))} <b class="num">${esc(s.value)}</b></span>`).join('')}
      </div></div>`;
  }

  function tiles(d, cat) {
    const list = d.signals.filter(s => cat === 'all' || s.category === cat);
    return list.map(s => `<div class="tx-tile ${s.verdict}">
        <div class="n"><span>${esc(s.name.replace('Candle: ', ''))}</span>${ti(s.detail)}</div>
        <div class="v num"><span>${esc(s.value)}</span><span class="arrow" style="color:${colorOf(s.verdict)}">${s.verdict === 'bullish' ? '▲' : s.verdict === 'bearish' ? '▼' : '●'}</span></div>
        ${gauge(s.gauge, s.verdict)}
      </div>`).join('');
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

  function trade(d) {
    const t = d.trade, p = d.price;
    const lo = Math.min(t.stop, t.bear_trigger ?? t.stop) - 0.5 * (t.risk_per_share || 1), hi = Math.max(t.target2, t.bull_trigger ?? 0) + 0.3 * (t.risk_per_share || 1);
    const X = v => ((v - lo) / (hi - lo)) * 100;
    const pt = (v, label, color, top) => `<div class="pt ${top ? 'top' : ''}" style="left:${X(v)}%;color:${color}">${top ? `<b class="num">${money(v)}</b>${label}<div class="dot"></div>` : `<div class="dot"></div><b class="num">${money(v)}</b>${label}`}</div>`;
    const bias = { long: ['bullish', 'Long bias'], short: ['bearish', 'Counter-trend'], wait: ['neutral', 'Wait for trigger'] }[t.bias];
    return `<div class="tx-card"><h4><span>Trade setup ${ti(TIPS.trade)}</span><span class="tag ${bias[0]}">${bias[1]}</span></h4>
      <div class="tx-rr">
        <div class="track"><div style="width:${X(t.stop)}%;background:transparent"></div><div style="width:${X(p) - X(t.stop)}%;background:var(--t-down-dim);border-left:2px solid ${DOWN}"></div><div style="width:${X(t.target2) - X(p)}%;background:var(--t-up-dim);border-right:2px solid ${UP}"></div></div>
        ${pt(t.stop, 'Stop', DOWN)}${pt(p, 'Now', '#fff')}${pt(t.target1, `T1 · ${t.rr1}R`, UP)}${pt(t.target2, `T2 · ${t.rr2}R`, UP)}
      </div>
      <div class="tx-kv">
        <div data-tip="A daily close above this resistance on strong volume confirms upside."><span>Bull trigger</span><b class="num up">${money(t.bull_trigger)}</b></div>
        <div data-tip="A daily close below this support breaks the setup."><span>Bear trigger</span><b class="num down">${money(t.bear_trigger)}</b></div>
        <div><span>Risk / share</span><b class="num">${money(t.risk_per_share)} <span class="mut" style="font-size:11px">${t.risk_pct}%</span></b></div>
        <div data-tip="One standard deviation move implied by 20-day volatility."><span>Typical move 1W / 1M</span><b class="num">±${money(t.expected_move_1w)} / ±${money(t.expected_move_1m)}</b></div></div>
    </div>`;
  }

  function perf(d) {
    const R = d.relative, P = d.performance;
    const rows = ['1W', '1M', '3M', '6M', 'YTD', '1Y'].map(k => ({ k, s: P[k], b: R[k] ? R[k].spy : null, ex: R[k] ? R[k].excess : null }));
    const max = Math.max(10, ...rows.flatMap(r => [Math.abs(r.s || 0), Math.abs(r.b || 0)]));
    const bar = (v, h, c) => { if (v == null) return `<div class="tx-pbar" style="height:${h}px"></div>`; const w = Math.abs(v) / max * 50, l = v >= 0 ? 50 : 50 - w; return `<div class="tx-pbar" style="height:${h}px"><div class="m"></div><div class="f" style="left:${l}%;width:${w}%;background:${c}"></div></div>`; };
    return `<div class="tx-card"><h4>Returns vs S&amp;P 500 ${ti(TIPS.perf)}</h4>
      <div class="tx-plegend"><span><i style="background:${UP}"></i>${esc(d.ticker)}</span><span><i style="background:#55555c"></i>SPY</span><span style="margin-left:auto">Excess</span></div>
      <div class="tx-perf">${rows.map(r => `<span class="lbl">${r.k}</span><div class="bars">${bar(r.s, 8, r.s >= 0 ? UP : DOWN)}${bar(r.b, 4, '#55555c')}</div><span class="val num ${cls(r.ex ?? r.s)}" data-tip="${esc(d.ticker)} ${pct(r.s)} · SPY ${pct(r.b)}">${r.ex != null ? pct(r.ex) : pct(r.s)}</span>`).join('')}</div>
    </div>`;
  }

  function patterns(d) {
    const P = d.patterns, chips = [];
    P.candles.forEach(c => chips.push({ v: c.bias, t: `${c.pattern} · ${c.date}`, tip: c.meaning }));
    P.divergences.forEach(v => chips.push({ v: v.bias, t: `${v.type} · ${v.indicator}`, tip: v.detail }));
    if (P.ma_cross) chips.push({ v: P.ma_cross.type === 'Golden Cross' ? 'bullish' : 'bearish', t: `${P.ma_cross.type} · ${P.ma_cross.days_ago}d ago`, tip: `50-day crossed the 200-day on ${P.ma_cross.date}.` });
    chips.push({ v: /uptrend/.test(P.structure) ? 'bullish' : /downtrend/.test(P.structure) ? 'bearish' : 'neutral', t: P.structure.split(' (')[0], tip: 'Swing structure from the last ~9 months of pivot highs and lows.' });
    if (d.volatility.squeeze) chips.push({ v: 'neutral', t: 'Bollinger squeeze', tip: TIPS.squeeze });
    return `<div class="tx-card"><h4>Patterns</h4><div class="tx-chips">${chips.map(c => `<span class="tx-kchip" data-tip="${esc(c.tip)}"><i style="background:${colorOf(c.v)}"></i>${esc(c.t)}</span>`).join('')}</div></div>`;
  }

  function render(d, toggleHtml) {
    const cats = ['all', ...Object.keys(CATS).filter(k => d.signals.some(s => s.category === k))];
    return `<div class="tx">
      <div class="tx-grid">
        <div>${header(d, toggleHtml)}${chartArea()}${stats(d)}</div>
        <aside>${sidebar(d)}</aside>
      </div>
      <div class="tx-section"><h3>Signals</h3><div class="tx-filter" id="tx-cat">${cats.map(c => `<button class="tx-pill ${c === 'all' ? 'active' : ''}" data-cat="${c}">${c === 'all' ? 'All' : CATS[c]}</button>`).join('')}</div></div>
      <div class="tx-tiles" id="tx-tiles">${tiles(d, 'all')}</div>
      <div class="tx-section"><h3>Levels &amp; setup</h3></div>
      <div class="tx-3">
        <div class="tx-card"><h4><span>Key levels <span id="tx-ltip">${ti(TIPS.levels)}</span></span><span class="tx-seg" id="tx-lmode"><button class="active" data-m="sr">S/R</button><button data-m="fib">Fib</button><button data-m="piv">Pivots</button></span></h4><div class="tx-ladder" id="tx-ladder">${ladder(d, 'sr')}</div></div>
        <div>${trade(d)}${patterns(d)}</div>
        ${perf(d)}
      </div>
      <details class="tx-more"><summary>Full written analysis</summary><div class="body">${d.narrative.map(p => `<p><b>${esc(p.title)}</b>${esc(p.text)}</p>`).join('')}</div></details>
      <div class="tx-disc">Generated automatically from daily price and volume data. Not investment advice.</div>
    </div>`;
  }

  function wire(d) {
    root.querySelector('#tx-range').addEventListener('click', e => { const b = e.target.closest('.tx-pill'); if (!b) return; root.querySelectorAll('#tx-range .tx-pill').forEach(x => x.classList.toggle('active', x === b)); setRange(+b.dataset.bars); });
    root.querySelector('#tx-overlays').addEventListener('click', e => { const b = e.target.closest('.tx-chip'); if (!b) return; const o = OVERLAYS.find(x => x.key === b.dataset.key); o.on = !o.on; b.classList.toggle('on', o.on); applyOverlays(); legend(null); });
    root.querySelectorAll('.tx-pane-tabs').forEach(t => t.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      t.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
      const r = charts[0].timeScale().getVisibleLogicalRange(); mountCharts(); if (r) charts[0].timeScale().setVisibleLogicalRange(r);
    }));
    root.querySelector('#tx-cat').addEventListener('click', e => { const b = e.target.closest('.tx-pill'); if (!b) return; root.querySelectorAll('#tx-cat .tx-pill').forEach(x => x.classList.toggle('active', x === b)); root.querySelector('#tx-tiles').innerHTML = tiles(d, b.dataset.cat); });
    root.querySelector('#tx-lmode').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      root.querySelectorAll('#tx-lmode button').forEach(x => x.classList.toggle('active', x === b));
      root.querySelector('#tx-ladder').innerHTML = ladder(d, b.dataset.m);
      root.querySelector('#tx-ltip').innerHTML = ti({ sr: TIPS.levels, fib: TIPS.fib, piv: TIPS.pivots }[b.dataset.m]);
    });
  }

  async function mount(container, ticker, { toggleHtml = '', isCurrent = () => true } = {}) {
    unmount();
    root = container;
    root.innerHTML = `<div class="tx"><div class="tx-grid"><div><div class="tx-top"><div></div>${toggleHtml}</div><div class="tx-loading"><div class="tx-spin"></div>Analyzing ${esc(ticker)}…</div></div><aside></aside></div></div>`;
    initTips();
    let d;
    try { const r = await fetch(`/api/stock/${encodeURIComponent(ticker)}/technicals`); d = await r.json(); } catch (e) { d = { error: e.message }; }
    if (!isCurrent() || root !== container) return;
    if (!d || d.error) { root.innerHTML = `<div class="tx"><div class="tx-top"><div></div>${toggleHtml}</div><div class="tx-err">Technical analysis unavailable: ${esc(d && d.error)}</div></div>`; return; }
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
