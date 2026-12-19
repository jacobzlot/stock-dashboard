"""
Technical analysis engine.

Computes a broad set of indicators from daily OHLCV data and turns them into a
scored, plain-English report: trend, momentum, volatility, volume, relative
strength, market structure, key levels, candlestick patterns, divergences and
an ATR-based trade framework.

Everything is computed from price data alone (Yahoo Finance via yfinance), so
it works for any ticker Yahoo covers.
"""
import math
import threading
import time

import numpy as np
import pandas as pd

CACHE_TTL_SECONDS = 600
CHART_BARS = 504  # ~2 years of daily bars sent to the browser
_cache = {}
_cache_lock = threading.Lock()


# ── Data ───────────────────────────────────────────────────

def _download(ticker, period="5y"):
    import yfinance as yf
    df = yf.Ticker(ticker).history(period=period, interval="1d", auto_adjust=True)
    if df is None or df.empty:
        return None
    df = df[["Open", "High", "Low", "Close", "Volume"]].dropna(subset=["Close"])
    df.index = pd.to_datetime(df.index).tz_localize(None).normalize()
    df = df[~df.index.duplicated(keep="last")]
    return df


def _cached(key, fn):
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL_SECONDS:
            return hit[1]
    val = fn()
    with _cache_lock:
        _cache[key] = (now, val)
        if len(_cache) > 200:  # crude bound on memory
            oldest = sorted(_cache.items(), key=lambda kv: kv[1][0])[:50]
            for k, _ in oldest:
                _cache.pop(k, None)
    return val


# ── Indicator math ─────────────────────────────────────────

def sma(s, n):
    return s.rolling(n, min_periods=n).mean()


def ema(s, n):
    return s.ewm(span=n, adjust=False, min_periods=n).mean()


def wilder(s, n):
    return s.ewm(alpha=1 / n, adjust=False, min_periods=n).mean()


def rsi(close, n=14):
    d = close.diff()
    gain = wilder(d.clip(lower=0), n)
    loss = wilder(-d.clip(upper=0), n)
    rs = gain / loss.replace(0, np.nan)
    out = 100 - 100 / (1 + rs)
    return out.where(loss != 0, 100.0)


def true_range(df):
    pc = df["Close"].shift()
    return pd.concat([df["High"] - df["Low"], (df["High"] - pc).abs(), (df["Low"] - pc).abs()], axis=1).max(axis=1)


def atr(df, n=14):
    return wilder(true_range(df), n)


def adx(df, n=14):
    up = df["High"].diff()
    down = -df["Low"].diff()
    plus_dm = pd.Series(np.where((up > down) & (up > 0), up, 0.0), index=df.index)
    minus_dm = pd.Series(np.where((down > up) & (down > 0), down, 0.0), index=df.index)
    tr = wilder(true_range(df), n)
    plus_di = 100 * wilder(plus_dm, n) / tr
    minus_di = 100 * wilder(minus_dm, n) / tr
    dx = 100 * (plus_di - minus_di).abs() / (plus_di + minus_di).replace(0, np.nan)
    return wilder(dx, n), plus_di, minus_di


def macd(close, fast=12, slow=26, signal=9):
    line = ema(close, fast) - ema(close, slow)
    sig = ema(line, signal)
    return line, sig, line - sig


def stochastic(df, n=14, k_smooth=3, d_smooth=3):
    ll = df["Low"].rolling(n).min()
    hh = df["High"].rolling(n).max()
    raw = 100 * (df["Close"] - ll) / (hh - ll).replace(0, np.nan)
    k = raw.rolling(k_smooth).mean()
    return k, k.rolling(d_smooth).mean()


def bollinger(close, n=20, k=2):
    mid = sma(close, n)
    sd = close.rolling(n).std(ddof=0)
    return mid + k * sd, mid, mid - k * sd


def obv(df):
    direction = np.sign(df["Close"].diff()).fillna(0)
    return (direction * df["Volume"]).cumsum()


def cmf(df, n=20):
    rng = (df["High"] - df["Low"]).replace(0, np.nan)
    mfm = ((df["Close"] - df["Low"]) - (df["High"] - df["Close"])) / rng
    mfv = mfm.fillna(0) * df["Volume"]
    return mfv.rolling(n).sum() / df["Volume"].rolling(n).sum().replace(0, np.nan)


def mfi(df, n=14):
    tp = (df["High"] + df["Low"] + df["Close"]) / 3
    flow = tp * df["Volume"]
    pos = flow.where(tp > tp.shift(), 0.0).rolling(n).sum()
    neg = flow.where(tp < tp.shift(), 0.0).rolling(n).sum()
    return 100 - 100 / (1 + pos / neg.replace(0, np.nan))


def cci(df, n=20):
    tp = (df["High"] + df["Low"] + df["Close"]) / 3
    m = tp.rolling(n).mean()
    md = tp.rolling(n).apply(lambda x: np.mean(np.abs(x - x.mean())), raw=True)
    return (tp - m) / (0.015 * md.replace(0, np.nan))


def williams_r(df, n=14):
    hh = df["High"].rolling(n).max()
    ll = df["Low"].rolling(n).min()
    return -100 * (hh - df["Close"]) / (hh - ll).replace(0, np.nan)


def ichimoku(df):
    def mid(n):
        return (df["High"].rolling(n).max() + df["Low"].rolling(n).min()) / 2
    tenkan, kijun = mid(9), mid(26)
    span_a = (tenkan + kijun) / 2      # plotted 26 bars ahead
    span_b = mid(52)                   # plotted 26 bars ahead
    return tenkan, kijun, span_a, span_b


def anchored_vwap(df, start_idx):
    sub = df.iloc[start_idx:]
    tp = (sub["High"] + sub["Low"] + sub["Close"]) / 3
    return (tp * sub["Volume"]).cumsum() / sub["Volume"].cumsum().replace(0, np.nan)


def swing_points(df, left=5, right=5):
    """Indices of confirmed swing highs/lows (fractal pivots)."""
    h, l = df["High"].values, df["Low"].values
    highs, lows = [], []
    for i in range(left, len(df) - right):
        win_h = h[i - left:i + right + 1]
        win_l = l[i - left:i + right + 1]
        if h[i] == win_h.max() and (win_h == h[i]).sum() == 1:
            highs.append(i)
        if l[i] == win_l.min() and (win_l == l[i]).sum() == 1:
            lows.append(i)
    return highs, lows


# ── Helpers ────────────────────────────────────────────────

def _f(x, nd=2):
    if x is None:
        return None
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    if math.isnan(x) or math.isinf(x):
        return None
    return round(x, nd)


def _last(s):
    s = s.dropna()
    return float(s.iloc[-1]) if len(s) else None


def _at(s, back):
    s = s.dropna()
    return float(s.iloc[-1 - back]) if len(s) > back else None


def _pct(a, b):
    if a is None or b is None or b == 0:
        return None
    return (a - b) / abs(b) * 100


def _money(x):
    return "n/a" if x is None else f"${x:,.2f}"


def _series(index, s, nd=2):
    out = []
    for t, v in zip(index, s.values):
        v = _f(v, nd)
        if v is not None:
            out.append({"time": t.strftime("%Y-%m-%d"), "value": v})
    return out


def _signal(name, value, score, verdict, detail, category):
    return {"name": name, "value": value, "score": score, "verdict": verdict, "detail": detail, "category": category}


def _verdict_from_score(score):
    return "bullish" if score > 0 else "bearish" if score < 0 else "neutral"


def _rating(score):
    if score >= 50:
        return "Strong Buy"
    if score >= 15:
        return "Buy"
    if score > -15:
        return "Neutral"
    if score > -50:
        return "Sell"
    return "Strong Sell"


def _cluster_levels(prices, tol_pct):
    """Group nearby price levels; returns list of (level, touches)."""
    clusters = []
    for p in sorted(prices):
        if clusters and abs(p - clusters[-1][-1]) / clusters[-1][-1] * 100 <= tol_pct:
            clusters[-1].append(p)
        else:
            clusters.append([p])
    return [(float(np.mean(c)), len(c)) for c in clusters]


# ── Candlestick patterns ───────────────────────────────────

def detect_candles(df, trend_up):
    """Detect common candlestick patterns on the last 3 sessions."""
    out = []
    if len(df) < 4:
        return out
    o, h, l, c = (df[k].values for k in ("Open", "High", "Low", "Close"))
    atr_v = _last(atr(df)) or 1
    dates = df.index

    def body(i): return abs(c[i] - o[i])
    def rng(i): return max(h[i] - l[i], 1e-9)
    def upper(i): return h[i] - max(o[i], c[i])
    def lower(i): return min(o[i], c[i]) - l[i]
    def green(i): return c[i] > o[i]

    n = len(df)
    for i in range(n - 3, n):
        d = dates[i].strftime("%b %d")
        if body(i) <= 0.1 * rng(i) and rng(i) > 0.3 * atr_v:
            out.append({"date": d, "pattern": "Doji", "bias": "neutral",
                        "meaning": "Indecision: buyers and sellers ended the session even. Meaningful after an extended move."})
        if lower(i) >= 2 * body(i) and upper(i) <= 0.3 * max(body(i), 1e-9) + 0.1 * rng(i) and body(i) > 0.05 * rng(i):
            if not trend_up:
                out.append({"date": d, "pattern": "Hammer", "bias": "bullish",
                            "meaning": "Sellers pushed price down intraday but buyers reclaimed it: a potential bottoming signal in a downtrend."})
            else:
                out.append({"date": d, "pattern": "Hanging Man", "bias": "bearish",
                            "meaning": "Long lower wick after an advance: early warning that selling pressure is appearing."})
        if upper(i) >= 2 * body(i) and lower(i) <= 0.3 * max(body(i), 1e-9) + 0.1 * rng(i) and body(i) > 0.05 * rng(i):
            if trend_up:
                out.append({"date": d, "pattern": "Shooting Star", "bias": "bearish",
                            "meaning": "Buyers pushed higher but sellers rejected the move: a potential top in an uptrend."})
            else:
                out.append({"date": d, "pattern": "Inverted Hammer", "bias": "bullish",
                            "meaning": "Buyers tested higher prices in a downtrend: needs confirmation from the next session."})
        p = i - 1
        if green(i) and not green(p) and c[i] >= o[p] and o[i] <= c[p] and body(i) > body(p):
            out.append({"date": d, "pattern": "Bullish Engulfing", "bias": "bullish",
                        "meaning": "Today's up-candle fully engulfed the prior down-candle: buyers took control."})
        if not green(i) and green(p) and o[i] >= c[p] and c[i] <= o[p] and body(i) > body(p):
            out.append({"date": d, "pattern": "Bearish Engulfing", "bias": "bearish",
                        "meaning": "Today's down-candle fully engulfed the prior up-candle: sellers took control."})
        if body(i) >= 0.9 * rng(i) and rng(i) > 1.5 * atr_v:
            out.append({"date": d, "pattern": "Bullish Marubozu" if green(i) else "Bearish Marubozu",
                        "bias": "bullish" if green(i) else "bearish",
                        "meaning": "A wide-range candle with almost no wicks: strong one-sided conviction."})
    # Three-candle patterns ending on the last bar
    i = n - 1
    a, b = i - 2, i - 1
    if (not green(a) and body(a) > 0.6 * atr_v and body(b) < 0.3 * body(a)
            and green(i) and c[i] > (o[a] + c[a]) / 2):
        out.append({"date": dates[i].strftime("%b %d"), "pattern": "Morning Star", "bias": "bullish",
                    "meaning": "Three-candle reversal: a selloff, a pause, then a strong recovery."})
    if (green(a) and body(a) > 0.6 * atr_v and body(b) < 0.3 * body(a)
            and not green(i) and c[i] < (o[a] + c[a]) / 2):
        out.append({"date": dates[i].strftime("%b %d"), "pattern": "Evening Star", "bias": "bearish",
                    "meaning": "Three-candle reversal: a rally, a pause, then a strong decline."})
    if all(green(k) for k in (a, b, i)) and c[a] < c[b] < c[i] and all(body(k) > 0.5 * rng(k) for k in (a, b, i)):
        out.append({"date": dates[i].strftime("%b %d"), "pattern": "Three White Soldiers", "bias": "bullish",
                    "meaning": "Three strong consecutive up days: sustained buying."})
    if all(not green(k) for k in (a, b, i)) and c[a] > c[b] > c[i] and all(body(k) > 0.5 * rng(k) for k in (a, b, i)):
        out.append({"date": dates[i].strftime("%b %d"), "pattern": "Three Black Crows", "bias": "bearish",
                    "meaning": "Three strong consecutive down days: sustained selling."})
    return out


# ── Divergences ────────────────────────────────────────────

def detect_divergences(df, osc, name, lookback=90):
    """Regular bullish/bearish divergence between price swings and an oscillator."""
    out = []
    sub = df.iloc[-lookback:]
    o = osc.reindex(sub.index)
    highs, lows = swing_points(sub, 3, 3)
    if len(highs) >= 2:
        i1, i2 = highs[-2], highs[-1]
        p1, p2 = sub["High"].iloc[i1], sub["High"].iloc[i2]
        o1, o2 = o.iloc[i1], o.iloc[i2]
        if p2 > p1 and o2 < o1 and not (np.isnan(o1) or np.isnan(o2)):
            out.append({"type": "Bearish divergence", "bias": "bearish", "indicator": name,
                        "detail": f"Price made a higher high ({_money(p1)} on {sub.index[i1]:%b %d} to {_money(p2)} on {sub.index[i2]:%b %d}) "
                                  f"while {name} made a lower high ({o1:.1f} to {o2:.1f}). Upward momentum is fading."})
    if len(lows) >= 2:
        i1, i2 = lows[-2], lows[-1]
        p1, p2 = sub["Low"].iloc[i1], sub["Low"].iloc[i2]
        o1, o2 = o.iloc[i1], o.iloc[i2]
        if p2 < p1 and o2 > o1 and not (np.isnan(o1) or np.isnan(o2)):
            out.append({"type": "Bullish divergence", "bias": "bullish", "indicator": name,
                        "detail": f"Price made a lower low ({_money(p1)} on {sub.index[i1]:%b %d} to {_money(p2)} on {sub.index[i2]:%b %d}) "
                                  f"while {name} made a higher low ({o1:.1f} to {o2:.1f}). Downward momentum is fading."})
    return out


# ── Main analysis ──────────────────────────────────────────

def analyze(ticker):
    ticker = ticker.upper().strip()
    return _cached(("tech", ticker), lambda: _analyze(ticker))


def _analyze(ticker):
    df = _download(ticker, "5y")
    if df is None or len(df) < 60:
        return {"error": f"Not enough price history for {ticker}", "ticker": ticker}
    try:
        bench = _cached(("bench", "SPY"), lambda: _download("SPY", "5y"))
    except Exception:
        bench = None

    close, vol = df["Close"], df["Volume"]
    price = float(close.iloc[-1])
    prev = float(close.iloc[-2])
    n = len(df)

    # Indicators
    ind = {
        "sma20": sma(close, 20), "sma50": sma(close, 50), "sma100": sma(close, 100), "sma200": sma(close, 200),
        "ema9": ema(close, 9), "ema21": ema(close, 21),
    }
    ind["bb_up"], ind["bb_mid"], ind["bb_lo"] = bollinger(close)
    ind["rsi"] = rsi(close)
    ind["macd"], ind["macd_sig"], ind["macd_hist"] = macd(close)
    ind["stoch_k"], ind["stoch_d"] = stochastic(df)
    ind["adx"], ind["pdi"], ind["mdi"] = adx(df)
    ind["atr"] = atr(df)
    ind["obv"] = obv(df)
    ind["cmf"] = cmf(df)
    ind["mfi"] = mfi(df)
    ind["cci"] = cci(df)
    ind["willr"] = williams_r(df)
    tenkan, kijun, span_a, span_b = ichimoku(df)
    vol_avg50 = sma(vol, 50)

    L = {k: _last(v) for k, v in ind.items()}
    atr_v = L["atr"] or price * 0.02
    atr_pct = atr_v / price * 100
    signals = []

    # ── Trend ──
    trend_pts = 0
    for key, label, w in (("sma20", "20-day SMA", 1), ("sma50", "50-day SMA", 1), ("sma200", "200-day SMA", 2)):
        v = L[key]
        if v is None:
            continue
        dist = _pct(price, v)
        sc = w if price > v else -w
        trend_pts += sc
        signals.append(_signal(f"Price vs {label}", f"{dist:+.1f}%", sc, _verdict_from_score(sc),
                               f"Price is {abs(dist):.1f}% {'above' if dist > 0 else 'below'} its {label} ({_money(v)}).", "trend"))

    s50, s200 = ind["sma50"], ind["sma200"]
    cross = None
    if L["sma50"] is not None and L["sma200"] is not None:
        diff = (s50 - s200).dropna()
        flips = np.where(np.sign(diff).diff().fillna(0) != 0)[0]
        if len(flips):
            k = flips[-1]
            days_ago = len(diff) - 1 - k
            kind = "Golden Cross" if diff.iloc[k] > 0 else "Death Cross"
            cross = {"type": kind, "date": diff.index[k].strftime("%Y-%m-%d"), "days_ago": int(days_ago)}
        sc = 2 if L["sma50"] > L["sma200"] else -2
        trend_pts += sc
        detail = f"The 50-day ({_money(L['sma50'])}) is {'above' if sc > 0 else 'below'} the 200-day ({_money(L['sma200'])}): the long-term trend is {'up' if sc > 0 else 'down'}."
        if cross and cross["days_ago"] <= 60:
            detail += f" A {cross['type']} occurred {cross['days_ago']} sessions ago."
        signals.append(_signal("50/200 SMA alignment", "Golden" if sc > 0 else "Death", sc, _verdict_from_score(sc), detail, "trend"))

    ma_stack = [L.get(k) for k in ("ema9", "ema21", "sma50", "sma200")]
    if all(v is not None for v in ma_stack):
        if price > ma_stack[0] > ma_stack[1] > ma_stack[2] > ma_stack[3]:
            signals.append(_signal("Moving-average stack", "Fully bullish", 2, "bullish",
                                   "Price > 9 EMA > 21 EMA > 50 SMA > 200 SMA: every timeframe is aligned upward, the textbook definition of a strong uptrend.", "trend"))
            trend_pts += 2
        elif price < ma_stack[0] < ma_stack[1] < ma_stack[2] < ma_stack[3]:
            signals.append(_signal("Moving-average stack", "Fully bearish", -2, "bearish",
                                   "Price < 9 EMA < 21 EMA < 50 SMA < 200 SMA: every timeframe is aligned downward.", "trend"))
            trend_pts -= 2

    slope200 = _pct(L["sma200"], _at(s200, 20)) if L["sma200"] else None
    if slope200 is not None:
        sc = 1 if slope200 > 0.5 else -1 if slope200 < -0.5 else 0
        signals.append(_signal("200-day SMA slope (20d)", f"{slope200:+.2f}%", sc, _verdict_from_score(sc),
                               f"The 200-day average is {'rising' if sc > 0 else 'falling' if sc < 0 else 'flat'} ({slope200:+.2f}% over 20 sessions).", "trend"))

    if L["adx"] is not None:
        a, pdi, mdi = L["adx"], L["pdi"], L["mdi"]
        strength = "very strong" if a >= 40 else "strong" if a >= 25 else "weak / developing" if a >= 20 else "absent (range-bound)"
        sc = 0
        if a >= 20:
            sc = (2 if a >= 25 else 1) * (1 if pdi > mdi else -1)
        signals.append(_signal("ADX (14)", f"{a:.1f}", sc, _verdict_from_score(sc),
                               f"Trend strength is {strength}. +DI {pdi:.1f} vs -DI {mdi:.1f}: {'buyers' if pdi > mdi else 'sellers'} have directional control.", "trend"))

    ichi_state = None
    sa, sb = _at(span_a, 26), _at(span_b, 26)  # cloud currently under price
    if sa is not None and sb is not None:
        top, bot = max(sa, sb), min(sa, sb)
        if price > top:
            ichi_state, sc = "above", 1
        elif price < bot:
            ichi_state, sc = "below", -1
        else:
            ichi_state, sc = "inside", 0
        tenk, kij = _last(tenkan), _last(kijun)
        detail = f"Price is {ichi_state} the Ichimoku cloud ({_money(bot)} - {_money(top)})."
        if tenk and kij:
            detail += f" Tenkan {_money(tenk)} is {'above' if tenk > kij else 'below'} Kijun {_money(kij)}."
            sc += 1 if tenk > kij and ichi_state == "above" else -1 if tenk < kij and ichi_state == "below" else 0
        signals.append(_signal("Ichimoku cloud", ichi_state.title(), sc, _verdict_from_score(sc), detail, "trend"))

    # Market structure (HH/HL)
    sh, sl = swing_points(df.iloc[-180:], 5, 5)
    sub = df.iloc[-180:]
    structure = "undetermined"
    if len(sh) >= 2 and len(sl) >= 2:
        hh = sub["High"].iloc[sh[-1]] > sub["High"].iloc[sh[-2]]
        hl = sub["Low"].iloc[sl[-1]] > sub["Low"].iloc[sl[-2]]
        if hh and hl:
            structure, sc = "Higher highs & higher lows (uptrend)", 2
        elif not hh and not hl:
            structure, sc = "Lower highs & lower lows (downtrend)", -2
        elif hh and not hl:
            structure, sc = "Expanding range (higher high, lower low)", 0
        else:
            structure, sc = "Contracting range (lower high, higher low)", 0
        signals.append(_signal("Market structure", {2: "Uptrend", -2: "Downtrend"}.get(sc, "Expanding" if "Expanding" in structure else "Contracting"), sc, _verdict_from_score(sc),
                               f"Recent swing points show {structure.lower()}. Last swing high {_money(sub['High'].iloc[sh[-1]])}, last swing low {_money(sub['Low'].iloc[sl[-1]])}.", "trend"))

    # ── Momentum ──
    r = L["rsi"]
    if r is not None:
        if r >= 80: sc, txt = -2, "extremely overbought; pullback risk is elevated"
        elif r >= 70: sc, txt = -1, "overbought; strong, but stretched"
        elif r >= 55: sc, txt = 1, "in the bullish zone with room to run"
        elif r > 45: sc, txt = 0, "neutral"
        elif r > 30: sc, txt = -1, "in the bearish zone"
        elif r > 20: sc, txt = 1, "oversold; bounce potential is rising"
        else: sc, txt = 2, "extremely oversold; mean-reversion bounces are common from here"
        r5 = _at(ind["rsi"], 5)
        signals.append(_signal("RSI (14)", f"{r:.1f}", sc, _verdict_from_score(sc),
                               f"RSI is {txt}. It was {r5:.1f} five sessions ago ({'rising' if r > r5 else 'falling'})." if r5 else f"RSI is {txt}.", "momentum"))

    m, ms, mh = L["macd"], L["macd_sig"], L["macd_hist"]
    if m is not None and ms is not None:
        hist = ind["macd_hist"].dropna()
        flips = np.where(np.sign(hist).diff().fillna(0) != 0)[0]
        since = len(hist) - 1 - flips[-1] if len(flips) else None
        rising = mh > _at(ind["macd_hist"], 1)
        sc = (1 if m > ms else -1) + (1 if (m > ms and rising) else -1 if (m < ms and not rising) else 0)
        detail = f"MACD {m:.2f} is {'above' if m > ms else 'below'} its signal line {ms:.2f} and {'above' if m > 0 else 'below'} zero. Histogram is {'expanding' if (mh > 0) == rising else 'contracting'}."
        if since is not None and since <= 10:
            detail += f" A {'bullish' if m > ms else 'bearish'} crossover happened {since} session{'s' if since != 1 else ''} ago."
        signals.append(_signal("MACD (12,26,9)", f"{mh:+.2f}", sc, _verdict_from_score(sc), detail, "momentum"))

    k, d = L["stoch_k"], L["stoch_d"]
    if k is not None and d is not None:
        sc = 0
        if k > 80: sc, txt = (-1 if k < d else 0), "overbought"
        elif k < 20: sc, txt = (1 if k > d else 0), "oversold"
        else: sc, txt = (1 if k > d else -1), "mid-range"
        signals.append(_signal("Stochastic (14,3,3)", f"{k:.1f}", sc, _verdict_from_score(sc),
                               f"%K {k:.1f} / %D {d:.1f}: {txt}, %K {'above' if k > d else 'below'} %D.", "momentum"))

    if L["cci"] is not None:
        c_ = L["cci"]
        sc = -1 if c_ > 200 else 1 if c_ > 100 else 1 if c_ < -200 else -1 if c_ < -100 else 0
        signals.append(_signal("CCI (20)", f"{round(c_) + 0:.0f}", sc, _verdict_from_score(sc),
                               "CCI above +100 signals strong momentum; beyond ±200 signals exhaustion." if abs(c_) > 100 else "CCI is within its normal ±100 band.", "momentum"))

    if L["willr"] is not None:
        w = L["willr"]
        sc = -1 if w > -10 else 1 if w < -90 else 0
        signals.append(_signal("Williams %R (14)", f"{w:.0f}", sc, _verdict_from_score(sc),
                               f"Close is in the {'top' if w > -20 else 'bottom' if w < -80 else 'middle'} of its 14-day range.", "momentum"))

    roc = {lbl: _pct(price, _at(close, b)) for lbl, b in (("1W", 5), ("1M", 21), ("3M", 63), ("6M", 126), ("1Y", 252), ("3Y", 756))}
    ytd_start = close[close.index.year == close.index[-1].year]
    roc["YTD"] = _pct(price, float(ytd_start.iloc[0])) if len(ytd_start) else None
    if roc["3M"] is not None:
        sc = 1 if roc["3M"] > 5 else -1 if roc["3M"] < -5 else 0
        signals.append(_signal("3-month rate of change", f"{roc['3M']:+.1f}%", sc, _verdict_from_score(sc),
                               f"Intermediate momentum: {roc['3M']:+.1f}% over 63 sessions.", "momentum"))

    # ── Volatility ──
    bu, bm, bl = L["bb_up"], L["bb_mid"], L["bb_lo"]
    vol_info = {}
    if bu is not None:
        pct_b = (price - bl) / (bu - bl) if bu != bl else 0.5
        bw = (ind["bb_up"] - ind["bb_lo"]) / ind["bb_mid"] * 100
        bw_now = _last(bw)
        bw_rank = float((bw.iloc[-126:] < bw_now).mean() * 100) if bw_now is not None else None
        squeeze = bw_rank is not None and bw_rank <= 10
        sc = -1 if pct_b > 1 else 1 if pct_b < 0 else 0
        detail = f"%B {pct_b:.2f} (0 = lower band {_money(bl)}, 1 = upper band {_money(bu)}). Bandwidth {bw_now:.1f}% sits in the {bw_rank:.0f}th percentile of the last 6 months."
        if squeeze:
            detail += " This is a Bollinger squeeze: volatility is compressed and a large move often follows. Direction is set by the breakout."
        signals.append(_signal("Bollinger Bands (20,2)", f"%B {pct_b:.2f}", sc, _verdict_from_score(sc), detail, "volatility"))
        vol_info.update({"pct_b": _f(pct_b), "bandwidth": _f(bw_now), "bandwidth_rank": _f(bw_rank, 0), "squeeze": bool(squeeze)})

    logret = np.log(close).diff()
    hv20 = _f(logret.iloc[-20:].std() * math.sqrt(252) * 100, 1)
    hv252 = _f(logret.iloc[-252:].std() * math.sqrt(252) * 100, 1)
    hv_series = logret.rolling(20).std() * math.sqrt(252) * 100
    hv_rank = _f((hv_series.iloc[-252:] < hv_series.iloc[-1]).mean() * 100, 0)
    regime = "high" if (hv_rank or 0) >= 75 else "low" if (hv_rank or 0) <= 25 else "normal"
    roll_max = close.iloc[-252:].cummax()
    dd = close.iloc[-252:] / roll_max - 1
    vol_info.update({
        "atr": _f(atr_v), "atr_pct": _f(atr_pct), "hv20": hv20, "hv1y": hv252, "hv_rank": hv_rank, "regime": regime,
        "max_drawdown_1y": _f(dd.min() * 100, 1), "current_drawdown": _f(dd.iloc[-1] * 100, 1),
        "beta": None,
    })

    # ── Volume ──
    vol_ratio = float(vol.iloc[-1] / vol_avg50.iloc[-1]) if vol_avg50.iloc[-1] else None
    up_vol = vol.iloc[-50:][close.diff().iloc[-50:] > 0].sum()
    dn_vol = vol.iloc[-50:][close.diff().iloc[-50:] < 0].sum()
    ud_ratio = float(up_vol / dn_vol) if dn_vol else None
    obv_s = ind["obv"]
    if ud_ratio is not None:
        sc = 1 if ud_ratio > 1.2 else -1 if ud_ratio < 0.8 else 0
        signals.append(_signal("Up/down volume (50d)", f"{ud_ratio:.2f}x", sc, _verdict_from_score(sc),
                               f"Volume on up days is {ud_ratio:.2f}x volume on down days: {'accumulation' if sc > 0 else 'distribution' if sc < 0 else 'balanced flows'}.", "volume"))
    obv_now, obv_20 = _last(obv_s), _at(obv_s, 20)
    if obv_now is not None and obv_20 is not None:
        p20 = _pct(price, _at(close, 20))
        obv_up = obv_now > obv_20
        sc = 1 if obv_up else -1
        detail = f"On-balance volume is {'rising' if obv_up else 'falling'} over 20 sessions"
        if (p20 or 0) > 0 and not obv_up:
            detail += ", but price rose: the advance lacks volume confirmation."
            sc = -1
        elif (p20 or 0) < 0 and obv_up:
            detail += ", but price fell: quiet accumulation may be underway."
            sc = 1
        else:
            detail += ", confirming the price direction."
        signals.append(_signal("On-Balance Volume", "Rising" if obv_up else "Falling", sc, _verdict_from_score(sc), detail, "volume"))
    if L["cmf"] is not None:
        cm_ = L["cmf"]
        sc = 1 if cm_ > 0.05 else -1 if cm_ < -0.05 else 0
        signals.append(_signal("Chaikin Money Flow (20)", f"{cm_:+.2f}", sc, _verdict_from_score(sc),
                               f"Closes are landing {'near the highs' if cm_ > 0 else 'near the lows'} of daily ranges on volume: {'buying' if sc > 0 else 'selling' if sc < 0 else 'no clear'} pressure.", "volume"))
    if L["mfi"] is not None:
        mf = L["mfi"]
        sc = -1 if mf > 80 else 1 if mf < 20 else (1 if mf > 50 else -1) if abs(mf - 50) > 10 else 0
        signals.append(_signal("Money Flow Index (14)", f"{mf:.1f}", sc, _verdict_from_score(sc),
                               "Volume-weighted RSI. " + ("Overbought (>80)." if mf > 80 else "Oversold (<20)." if mf < 20 else "Within normal range."), "volume"))
    if vol_ratio is not None:
        day_chg = _pct(price, prev)
        sc = 0
        if vol_ratio >= 1.5:
            sc = 1 if day_chg > 0 else -1
        signals.append(_signal("Last session volume", f"{vol_ratio:.2f}x avg", sc, _verdict_from_score(sc),
                               f"Volume was {vol_ratio:.2f}x the 50-day average on a {day_chg:+.2f}% move" +
                               (": an institutional-size session." if vol_ratio >= 1.5 else "."), "volume"))

    # Anchored VWAP from 52-week low and high
    w52 = df.iloc[-252:]
    lo_i = n - len(w52) + int(np.argmin(w52["Low"].values))
    hi_i = n - len(w52) + int(np.argmax(w52["High"].values))
    avwap_lo = _last(anchored_vwap(df, lo_i))
    avwap_hi = _last(anchored_vwap(df, hi_i))

    # ── Relative strength ──
    rel = {}
    if bench is not None and len(bench) > 60:
        b = bench["Close"].reindex(df.index).ffill()
        for lbl, back in (("1M", 21), ("3M", 63), ("6M", 126), ("1Y", 252)):
            sp, bp = _pct(price, _at(close, back)), _pct(float(b.iloc[-1]), float(b.iloc[-1 - back]) if len(b) > back else None)
            rel[lbl] = {"stock": _f(sp, 1), "spy": _f(bp, 1), "excess": _f(sp - bp, 1) if sp is not None and bp is not None else None}
        r_ = logret.iloc[-252:]
        rb = np.log(b).diff().reindex(r_.index)
        mask = r_.notna() & rb.notna()
        if mask.sum() > 60 and rb[mask].var() > 0:
            vol_info["beta"] = _f(np.cov(r_[mask], rb[mask])[0, 1] / rb[mask].var())
            vol_info["corr_spy"] = _f(np.corrcoef(r_[mask], rb[mask])[0, 1])
        ex = [rel[k]["excess"] for k in ("3M", "6M") if rel.get(k, {}).get("excess") is not None]
        if ex:
            avg = sum(ex) / len(ex)
            sc = 2 if avg > 10 else 1 if avg > 2 else -2 if avg < -10 else -1 if avg < -2 else 0
            signals.append(_signal("Relative strength vs S&P 500", f"{avg:+.1f}%", sc, _verdict_from_score(sc),
                                   f"Over 3-6 months the stock has {'outperformed' if avg > 0 else 'underperformed'} SPY by {abs(avg):.1f} points on average.", "relative"))

    # ── Key levels ──
    hi52, lo52 = float(w52["High"].max()), float(w52["Low"].min())
    pos52 = (price - lo52) / (hi52 - lo52) * 100 if hi52 != lo52 else 50
    sc = 1 if pos52 >= 80 else -1 if pos52 <= 20 else 0
    signals.append(_signal("52-week range position", f"{pos52:.0f}%", sc, _verdict_from_score(sc),
                           f"Trading {_pct(price, hi52):+.1f}% from the 52-week high ({_money(hi52)}) and {_pct(price, lo52):+.1f}% from the low ({_money(lo52)}). "
                           + ("Stocks near highs tend to keep making highs (momentum effect)." if pos52 >= 80 else "Near the lows: the trend is against buyers until it turns." if pos52 <= 20 else ""), "trend"))

    sh_all, sl_all = swing_points(w52, 4, 4)
    tol = max(atr_pct * 0.6, 0.8)
    cand = [float(w52["High"].iloc[i]) for i in sh_all] + [float(w52["Low"].iloc[i]) for i in sl_all]
    cand += [hi52, lo52]
    clusters = _cluster_levels(cand, tol)
    levels = []
    for lvl, touches in clusters:
        levels.append({"price": _f(lvl), "touches": touches,
                       "type": "resistance" if lvl > price else "support",
                       "distance_pct": _f(_pct(lvl, price), 1),
                       "strength": "strong" if touches >= 3 else "moderate" if touches == 2 else "minor",
                       "source": "swing pivots"})
    for key, label in (("sma50", "50-day SMA"), ("sma200", "200-day SMA")):
        if L[key] is not None:
            levels.append({"price": _f(L[key]), "touches": None, "type": "resistance" if L[key] > price else "support",
                           "distance_pct": _f(_pct(L[key], price), 1), "strength": "dynamic", "source": label})
    for v, label in ((avwap_lo, "VWAP anchored at 52w low"), (avwap_hi, "VWAP anchored at 52w high")):
        if v is not None:
            levels.append({"price": _f(v), "touches": None, "type": "resistance" if v > price else "support",
                           "distance_pct": _f(_pct(v, price), 1), "strength": "dynamic", "source": label})
    supports = sorted([l for l in levels if l["type"] == "support"], key=lambda l: -l["price"])[:5]
    resistances = sorted([l for l in levels if l["type"] == "resistance"], key=lambda l: l["price"])[:5]

    # Classic floor pivots from the prior session
    ph, pl, pc = float(df["High"].iloc[-2]), float(df["Low"].iloc[-2]), float(df["Close"].iloc[-2])
    pp = (ph + pl + pc) / 3
    pivots = {"P": pp, "R1": 2 * pp - pl, "S1": 2 * pp - ph, "R2": pp + (ph - pl), "S2": pp - (ph - pl),
              "R3": ph + 2 * (pp - pl), "S3": pl - 2 * (ph - pp)}
    pivots = {k: _f(v) for k, v in pivots.items()}

    # Fibonacci retracement of the dominant 52-week swing
    up_swing = lo_i < hi_i
    span = hi52 - lo52
    fib = []
    for ratio in (0.0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0):
        lvl = hi52 - span * ratio if up_swing else lo52 + span * ratio
        fib.append({"ratio": ratio, "price": _f(lvl)})
    fib_note = (f"Measured from the 52-week {'low to high' if up_swing else 'high to low'} "
                f"({_money(lo52 if up_swing else hi52)} to {_money(hi52 if up_swing else lo52)}).")

    # ── Patterns & divergences ──
    trend_up = (L["sma50"] or 0) > (L["sma200"] or 0) and price > (L["sma50"] or 0)
    candles = detect_candles(df, trend_up)
    divergences = detect_divergences(df, ind["rsi"], "RSI") + detect_divergences(df, ind["macd_hist"], "MACD histogram")
    for dv in divergences:
        signals.append(_signal(f"{dv['indicator']} divergence", dv["type"].split()[0], 1 if dv["bias"] == "bullish" else -1,
                               dv["bias"], dv["detail"], "momentum"))
    for cd in candles:
        if cd["bias"] != "neutral":
            signals.append(_signal(f"Candle: {cd['pattern']}", cd["date"], 1 if cd["bias"] == "bullish" else -1,
                                   cd["bias"], cd["meaning"], "pattern"))

    # ── Gauge metadata for compact visual rendering ──
    # mid set → diverging bar from mid; otherwise a marker on a lo..hi track with shaded zones.
    lv = locals()
    gauge_spec = {
        "Price vs 20-day SMA": (_pct(price, L["sma20"]), -15, 15, 0, None),
        "Price vs 50-day SMA": (_pct(price, L["sma50"]), -25, 25, 0, None),
        "Price vs 200-day SMA": (_pct(price, L["sma200"]), -40, 40, 0, None),
        "200-day SMA slope (20d)": (slope200, -5, 5, 0, None),
        "ADX (14)": (L["adx"], 0, 60, None, [20, 25]),
        "RSI (14)": (L["rsi"], 0, 100, None, [30, 70]),
        "MACD (12,26,9)": ((L["macd_hist"] or 0) / atr_v * 100 if L["macd_hist"] is not None else None, -40, 40, 0, None),
        "Stochastic (14,3,3)": (L["stoch_k"], 0, 100, None, [20, 80]),
        "CCI (20)": (L["cci"], -300, 300, None, [-100, 100]),
        "Williams %R (14)": (L["willr"], -100, 0, None, [-80, -20]),
        "3-month rate of change": (roc.get("3M"), -30, 30, 0, None),
        "Bollinger Bands (20,2)": (lv.get("pct_b"), -0.25, 1.25, None, [0, 1]),
        "Up/down volume (50d)": (ud_ratio, 0, 2, 1, None),
        "Chaikin Money Flow (20)": (L["cmf"], -0.4, 0.4, 0, None),
        "Money Flow Index (14)": (L["mfi"], 0, 100, None, [20, 80]),
        "Last session volume": (vol_ratio, 0, 3, None, [1, 1.5]),
        "Relative strength vs S&P 500": (lv.get("avg"), -30, 30, 0, None),
        "52-week range position": (pos52, 0, 100, None, [20, 80]),
    }
    for sg in signals:
        spec = gauge_spec.get(sg["name"])
        if spec and spec[0] is not None:
            v, lo, hi, mid, zones = spec
            sg["gauge"] = {"v": _f(min(max(v, lo), hi), 3), "lo": lo, "hi": hi, "mid": mid, "zones": zones}

    # ── Scoring ──
    weights = {"trend": 0.35, "momentum": 0.25, "volume": 0.15, "relative": 0.15, "volatility": 0.05, "pattern": 0.05}
    cat_scores = {}
    for cat in weights:
        sigs = [s for s in signals if s["category"] == cat]
        if not sigs:
            continue
        maxp = sum(2 for _ in sigs)
        cat_scores[cat] = max(-100, min(100, sum(s["score"] for s in sigs) / maxp * 100 * 1.6))
    tw = sum(weights[c] for c in cat_scores)
    composite = sum(cat_scores[c] * weights[c] for c in cat_scores) / tw if tw else 0
    composite = float(max(-100, min(100, composite)))

    def horizon(names):
        sigs = [s for s in signals if s["name"] in names or any(s["name"].startswith(nm) for nm in names)]
        if not sigs:
            return 0.0
        return float(max(-100, min(100, sum(s["score"] for s in sigs) / (2 * len(sigs)) * 100 * 1.6)))

    short_term = horizon(["RSI (14)", "Stochastic", "MACD", "Williams", "CCI", "Price vs 20-day SMA", "Last session volume",
                          "Chaikin", "Candle:", "Bollinger"])
    medium_term = horizon(["Price vs 50-day SMA", "MACD", "3-month rate of change", "ADX", "Market structure", "On-Balance",
                           "Up/down volume", "Relative strength", "Ichimoku", "Money Flow"])
    long_term = horizon(["Price vs 200-day SMA", "50/200 SMA", "200-day SMA slope", "Moving-average stack", "52-week range",
                         "Relative strength"])

    bulls = sum(1 for s in signals if s["score"] > 0)
    bears = sum(1 for s in signals if s["score"] < 0)
    neutral = len(signals) - bulls - bears

    # ── Trade framework ──
    near_sup = supports[0]["price"] if supports else _f(price - 2 * atr_v)
    near_res = resistances[0]["price"] if resistances else _f(price + 2 * atr_v)
    stop_atr = price - 2 * atr_v
    stop_struct = (near_sup - 0.5 * atr_v) if near_sup else stop_atr
    # Use the tighter of a structure stop (just under support) and a 2x ATR stop,
    # but never closer than 1 ATR so normal noise doesn't trigger it.
    stop = max(stop_atr, stop_struct) if stop_struct < price else stop_atr
    stop = min(stop, price - atr_v)
    risk = price - stop
    # Targets: first resistance that pays at least 1.5R, then the next one at least 1R beyond it.
    res_prices = [r_["price"] for r_ in sorted(resistances, key=lambda r_: r_["price"])]
    t1 = next((p_ for p_ in res_prices if p_ - price >= 1.5 * risk), price + 2 * risk)
    t2 = next((p_ for p_ in res_prices if p_ - t1 >= risk), max(t1 + risk, price + 3 * risk))
    trade = {
        "bias": "long" if composite >= 15 else "short" if composite <= -15 else "wait",
        "entry_zone": [_f(max(near_sup or price - atr_v, price - atr_v)), _f(price)],
        "stop": _f(stop), "risk_per_share": _f(risk), "risk_pct": _f(risk / price * 100),
        "target1": _f(t1), "target2": _f(t2),
        "rr1": _f((t1 - price) / risk) if risk > 0 else None,
        "rr2": _f((t2 - price) / risk) if risk > 0 else None,
        "bull_trigger": _f(near_res), "bear_trigger": _f(near_sup),
        "atr_stop_2x": _f(stop_atr),
        "expected_move_1w": _f(price * (hv20 or 0) / 100 * math.sqrt(5 / 252)),
        "expected_move_1m": _f(price * (hv20 or 0) / 100 * math.sqrt(21 / 252)),
    }

    # ── Narrative ──
    rating = _rating(composite)
    lt, st_ = long_term, short_term
    if lt >= 15:
        headline = "Uptrend with momentum" if st_ >= 15 else "Uptrend, short-term pullback" if st_ <= -15 else "Uptrend, momentum pausing"
    elif lt <= -15:
        headline = "Downtrend, short-term bounce" if st_ >= 15 else "Downtrend, momentum negative" if st_ <= -15 else "Downtrend, momentum stalling"
    else:
        headline = "Range-bound, mixed signals"
    narrative = _narrative(ticker, price, composite, rating, L, roc, structure, cross, vol_info, rel, supports,
                           resistances, trade, divergences, candles, ichi_state, ud_ratio, regime)

    # ── Chart payload ──
    ind["hv20"] = hv_series
    ind["bbw"] = (ind["bb_up"] - ind["bb_lo"]) / ind["bb_mid"] * 100
    ind["vol_avg"] = vol_avg50
    ind["dd"] = (close / close.rolling(252, min_periods=1).max() - 1) * 100
    if bench is not None and len(bench) > 60:
        bb_ = bench["Close"].reindex(df.index).ffill()
        ind["spy"] = bb_
    view = df.iloc[-CHART_BARS:]
    ind = {k: v.iloc[-CHART_BARS:] for k, v in ind.items()}
    idx = view.index
    df = view
    chart = {
        "candles": [{"time": t.strftime("%Y-%m-%d"), "open": _f(o), "high": _f(h), "low": _f(l), "close": _f(c)}
                    for t, o, h, l, c in zip(idx, df["Open"], df["High"], df["Low"], df["Close"])],
        "volume": [{"time": t.strftime("%Y-%m-%d"), "value": int(v), "up": bool(c >= o)}
                   for t, v, o, c in zip(idx, df["Volume"].fillna(0), df["Open"], df["Close"])],
        "sma20": _series(idx, ind["sma20"]), "sma50": _series(idx, ind["sma50"]), "sma200": _series(idx, ind["sma200"]),
        "ema9": _series(idx, ind["ema9"]), "ema21": _series(idx, ind["ema21"]),
        "bb_up": _series(idx, ind["bb_up"]), "bb_lo": _series(idx, ind["bb_lo"]), "bb_mid": _series(idx, ind["bb_mid"]),
        "rsi": _series(idx, ind["rsi"], 1),
        "macd": _series(idx, ind["macd"], 3), "macd_sig": _series(idx, ind["macd_sig"], 3), "macd_hist": _series(idx, ind["macd_hist"], 3),
        "stoch_k": _series(idx, ind["stoch_k"], 1), "stoch_d": _series(idx, ind["stoch_d"], 1),
        "adx": _series(idx, ind["adx"], 1), "pdi": _series(idx, ind["pdi"], 1), "mdi": _series(idx, ind["mdi"], 1),
        "obv": _series(idx, ind["obv"], 0),
        "cmf": _series(idx, ind["cmf"], 3), "mfi": _series(idx, ind["mfi"], 1),
        "hv20": _series(idx, ind["hv20"], 1), "bbw": _series(idx, ind["bbw"], 2),
        "vol_avg": _series(idx, ind["vol_avg"], 0), "dd": _series(idx, ind["dd"], 2),
        "spy": _series(idx, ind["spy"], 2) if "spy" in ind else [],
        "markers": _chart_markers(ind),
    }

    return {
        "ticker": ticker,
        "as_of": idx[-1].strftime("%Y-%m-%d"),
        "price": _f(price), "change": _f(price - prev), "change_pct": _f(_pct(price, prev)),
        "score": _f(composite, 0), "rating": rating, "headline": headline,
        "horizons": {"short": {"score": _f(short_term, 0), "rating": _rating(short_term), "label": "Short term (days to weeks)"},
                     "medium": {"score": _f(medium_term, 0), "rating": _rating(medium_term), "label": "Medium term (weeks to months)"},
                     "long": {"score": _f(long_term, 0), "rating": _rating(long_term), "label": "Long term (months+)"}},
        "category_scores": {k: _f(v, 0) for k, v in cat_scores.items()},
        "tally": {"bullish": bulls, "bearish": bears, "neutral": neutral},
        "signals": signals,
        "narrative": narrative,
        "performance": {k: _f(v, 1) for k, v in roc.items()},
        "relative": rel,
        "volatility": vol_info,
        "levels": {"supports": supports, "resistances": resistances, "pivots": pivots, "fibonacci": fib, "fib_note": fib_note,
                   "high_52w": _f(hi52), "low_52w": _f(lo52), "pos_52w": _f(pos52, 0),
                   "avwap_52w_low": _f(avwap_lo), "avwap_52w_high": _f(avwap_hi)},
        "patterns": {"candles": candles, "divergences": divergences, "structure": structure, "ma_cross": cross},
        "trade": trade,
        "indicators": {k: _f(v, 3 if k.startswith("macd") else 2) for k, v in L.items() if not k == "obv"},
        "chart": chart,
    }


def _chart_markers(ind):
    marks = []
    diff = (ind["sma50"] - ind["sma200"]).dropna()
    flips = np.where(np.sign(diff).diff().fillna(0) != 0)[0]
    for k in flips:
        golden = diff.iloc[k] > 0
        marks.append({"time": diff.index[k].strftime("%Y-%m-%d"), "position": "belowBar" if golden else "aboveBar",
                      "shape": "arrowUp" if golden else "arrowDown", "text": "Golden Cross" if golden else "Death Cross",
                      "kind": "golden" if golden else "death"})
    return marks


def _narrative(ticker, price, score, rating, L, roc, structure, cross, vol, rel, sups, ress, trade, divs, candles,
               ichi, ud, regime):
    paras = []
    tone = {"Strong Buy": "strongly bullish", "Buy": "bullish", "Neutral": "mixed", "Sell": "bearish",
            "Strong Sell": "strongly bearish"}[rating]
    s200 = L.get("sma200")
    s50 = L.get("sma50")
    lead = f"{ticker}'s technical picture is {tone} (composite score {score:+.0f} on a -100 to +100 scale). "
    if s200:
        lead += f"Price ({_money(price)}) sits {'above' if price > s200 else 'below'} the 200-day moving average ({_money(s200)}), "
        lead += "which keeps the primary trend " + ("up" if price > s200 else "down") + ". "
    if s50:
        lead += f"Against the 50-day ({_money(s50)}), price is {_pct(price, s50):+.1f}%. "
    if structure != "undetermined":
        lead += f"Swing structure shows {structure.lower()}."
    paras.append({"title": "Bottom line", "text": lead.strip()})

    mom = []
    r = L.get("rsi")
    if r is not None:
        mom.append(f"RSI is {r:.0f}" + (", overbought" if r >= 70 else ", oversold" if r <= 30 else ""))
    if L.get("macd") is not None and L.get("macd_sig") is not None:
        mom.append(f"MACD is {'above' if L['macd'] > L['macd_sig'] else 'below'} its signal line")
    if L.get("adx") is not None:
        mom.append(f"ADX at {L['adx']:.0f} says the trend is {'strong' if L['adx'] >= 25 else 'weak'}")
    txt = "; ".join(mom) + "."
    if roc.get("1M") is not None and roc.get("3M") is not None:
        txt += f" Returns: {roc['1M']:+.1f}% over 1 month, {roc['3M']:+.1f}% over 3 months"
        if roc.get("1Y") is not None:
            txt += f", {roc['1Y']:+.1f}% over 1 year"
        txt += "."
    for dv in divs:
        txt += f" Warning: {dv['type'].lower()} on {dv['indicator']}."
    paras.append({"title": "Momentum", "text": txt})

    v = f"Volatility is {regime} for this stock: 20-day historical volatility {vol.get('hv20')}% (percentile {vol.get('hv_rank') or 0:.0f} of the past year), "
    v += f"and the average daily range (ATR) is {_money(vol.get('atr'))}, about {vol.get('atr_pct')}% of price. "
    if vol.get("squeeze"):
        v += "Bollinger Bands are in a squeeze, which often precedes a sharp move. "
    if vol.get("beta") is not None:
        v += f"Beta to the S&P 500 is {vol['beta']:.2f}. "
    v += f"The stock is {abs(vol.get('current_drawdown') or 0):.1f}% below its 1-year peak; its worst drawdown over the year was {vol.get('max_drawdown_1y')}%."
    paras.append({"title": "Volatility & risk", "text": v})

    fl = ""
    if ud is not None:
        fl += f"Over 50 sessions, up-day volume is {ud:.2f}x down-day volume, pointing to {'accumulation' if ud > 1.1 else 'distribution' if ud < 0.9 else 'balanced flows'}. "
    if L.get("cmf") is not None:
        fl += f"Chaikin Money Flow is {L['cmf']:+.2f}. "
    if rel.get("3M", {}).get("excess") is not None:
        fl += f"Versus the S&P 500, the stock is {rel['3M']['excess']:+.1f} points over 3 months"
        if rel.get("1Y", {}).get("excess") is not None:
            fl += f" and {rel['1Y']['excess']:+.1f} points over 1 year"
        fl += "."
    if fl:
        paras.append({"title": "Volume & relative strength", "text": fl.strip()})

    lv = ""
    if sups:
        lv += "Nearest support: " + ", ".join(f"{_money(s['price'])} ({s['source']}{', ' + s['strength'] if s['strength'] != 'dynamic' else ''})" for s in sups[:3]) + ". "
    if ress:
        lv += "Nearest resistance: " + ", ".join(f"{_money(s['price'])} ({s['source']}{', ' + s['strength'] if s['strength'] != 'dynamic' else ''})" for s in ress[:3]) + ". "
    paras.append({"title": "Key levels", "text": lv.strip() or "No clear levels detected."})

    sc = (f"Bullish case: a daily close above {_money(trade['bull_trigger'])} on above-average volume opens a move toward "
          f"{_money(trade['target2'])}. Bearish case: a close below {_money(trade['bear_trigger'])} would break nearby support; "
          f"a 2x ATR stop sits at {_money(trade['atr_stop_2x'])}. The typical one-week move at current volatility is about "
          f"±{_money(trade['expected_move_1w'])}.")
    paras.append({"title": "Scenarios", "text": sc})
    return paras
