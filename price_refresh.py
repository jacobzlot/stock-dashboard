"""
Live price refresher.

Pulls current quotes for every ticker in the `stocks` table in batches and
updates price, change %, prev close, volume, market cap, P/E and price_updated_at.
Fundamentals stay on the slower FinViz cron (cron_scrape.py).

Providers (set PRICE_PROVIDER, default "yahoo"):
  yahoo  - free, no API key, ~15 min delayed, consolidated volume.
  alpaca - free account at alpaca.markets, real-time IEX prices.
           Needs ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY.
           IEX volume is only a slice of the market, so volume is not written.

Usage:
  python price_refresh.py            # one refresh, then exit
  python price_refresh.py --loop     # run forever (Railway worker service)
  python price_refresh.py --test 20  # one refresh of the first 20 tickers

Env:
  PRICE_REFRESH_SECONDS  seconds between refreshes while the market is open (default 60)
  PRICE_BATCH_SIZE       tickers per provider request (default 200)
  REFRESH_EXTENDED_HOURS "true" to also refresh 4:00-9:30 and 16:00-20:00 ET
"""
import os
import sys
import time
import math
from datetime import datetime, time as dtime, timezone
from zoneinfo import ZoneInfo

import requests

DATABASE_URL = os.environ.get("DATABASE_URL")
DB_PATH = os.environ.get("DB_PATH", "stocks.db")
USE_POSTGRES = DATABASE_URL is not None

PROVIDER = os.environ.get("PRICE_PROVIDER", "yahoo").lower()
INTERVAL = int(os.environ.get("PRICE_REFRESH_SECONDS", "60"))
BATCH_SIZE = int(os.environ.get("PRICE_BATCH_SIZE", "200"))
EXTENDED = os.environ.get("REFRESH_EXTENDED_HOURS", "false").lower() == "true"
CLOSED_SLEEP = 300  # seconds between checks while the market is closed

ET = ZoneInfo("America/New_York")

if USE_POSTGRES:
    import psycopg2
    import psycopg2.extras
else:
    import sqlite3


def log(msg):
    print(f"[{datetime.now(ET).strftime('%Y-%m-%d %H:%M:%S ET')}] {msg}", flush=True)


def _num(v):
    """Return a finite float or None."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


# ── Market hours ───────────────────────────────────────────

def market_session(now=None):
    """'open', 'extended' or 'closed' (weekends; holidays are not tracked,
    a holiday refresh just rewrites the same prices)."""
    now = now or datetime.now(ET)
    if now.weekday() >= 5:
        return "closed"
    t = now.time()
    if dtime(9, 30) <= t < dtime(16, 0):
        return "open"
    if dtime(4, 0) <= t < dtime(20, 0):
        return "extended"
    return "closed"


# ── Database ───────────────────────────────────────────────

def connect():
    if USE_POSTGRES:
        return psycopg2.connect(DATABASE_URL)
    return sqlite3.connect(DB_PATH)


def ensure_schema(conn):
    cur = conn.cursor()
    if USE_POSTGRES:
        cur.execute("ALTER TABLE stocks ADD COLUMN IF NOT EXISTS price_updated_at TIMESTAMPTZ")
    else:
        cols = [r[1] for r in cur.execute("PRAGMA table_info(stocks)")]
        if "price_updated_at" not in cols:
            cur.execute("ALTER TABLE stocks ADD COLUMN price_updated_at TEXT")
    conn.commit()


def get_tickers(conn):
    cur = conn.cursor()
    cur.execute("SELECT ticker FROM stocks ORDER BY market_cap DESC NULLS LAST")
    return [r[0] for r in cur.fetchall()]


def write_quotes(conn, quotes):
    """quotes: list of (ticker, price, prev_close, change_frac, volume_or_None)."""
    if not quotes:
        return 0
    cur = conn.cursor()
    if USE_POSTGRES:
        psycopg2.extras.execute_values(
            cur,
            """
            UPDATE stocks AS s SET
                price = v.price,
                prev_close = COALESCE(v.prev_close, s.prev_close),
                price_change_pct = COALESCE(v.chg, s.price_change_pct),
                volume = COALESCE(v.volume, s.volume),
                market_cap = CASE WHEN s.shares_outstanding > 0
                                  THEN ROUND(v.price * s.shares_outstanding)::bigint
                                  ELSE s.market_cap END,
                pe_ratio = CASE WHEN s.eps_ttm > 0 THEN ROUND(v.price / s.eps_ttm, 2)
                                ELSE s.pe_ratio END,
                price_updated_at = NOW()
            FROM (VALUES %s) AS v(ticker, price, prev_close, chg, volume)
            WHERE s.ticker = v.ticker
            """,
            quotes,
            template="(%s, %s::numeric, %s::numeric, %s::numeric, %s::bigint)",
            page_size=500,
        )
    else:
        now = datetime.now(timezone.utc).isoformat()
        cur.executemany(
            """
            UPDATE stocks SET
                price = ?,
                prev_close = COALESCE(?, prev_close),
                price_change = COALESCE(?, price_change),
                volume = COALESCE(?, volume),
                market_cap = CASE WHEN shares_outstanding > 0
                                  THEN CAST(ROUND(? * shares_outstanding) AS INTEGER)
                                  ELSE market_cap END,
                pe_ratio = CASE WHEN eps_ttm > 0 THEN ROUND(? / eps_ttm, 2) ELSE pe_ratio END,
                price_updated_at = ?
            WHERE ticker = ?
            """,
            [(p, pc, ch, vol, p, p, now, t) for (t, p, pc, ch, vol) in quotes],
        )
    conn.commit()
    return len(quotes)


# ── Providers ──────────────────────────────────────────────

def _change(price, prev):
    if price is None or not prev:
        return None
    return round((price - prev) / prev, 6)


def fetch_yahoo(tickers):
    import yfinance as yf

    # Yahoo uses '-' for share classes (BRK-B); FinViz uses '.' or '-'.
    ymap = {t.replace(".", "-"): t for t in tickers}
    df = yf.download(
        list(ymap.keys()), period="5d", interval="1d", group_by="ticker",
        auto_adjust=False, progress=False, threads=True, prepost=EXTENDED,
    )
    out = []
    if df is None or df.empty:
        return out
    for ysym, ticker in ymap.items():
        try:
            sub = df[ysym].dropna(subset=["Close"])
        except KeyError:
            continue
        if sub.empty:
            continue
        price = _num(sub["Close"].iloc[-1])
        if price is None or price <= 0:
            continue
        prev = _num(sub["Close"].iloc[-2]) if len(sub) > 1 else None
        vol = _num(sub["Volume"].iloc[-1])
        out.append((ticker, round(price, 4), prev, _change(price, prev),
                    int(vol) if vol is not None else None))
    return out


def fetch_alpaca(tickers):
    key = os.environ.get("ALPACA_API_KEY_ID")
    secret = os.environ.get("ALPACA_API_SECRET_KEY")
    if not key or not secret:
        raise RuntimeError("ALPACA_API_KEY_ID / ALPACA_API_SECRET_KEY not set")
    amap = {t.replace("-", "."): t for t in tickers}
    r = requests.get(
        "https://data.alpaca.markets/v2/stocks/snapshots",
        params={"symbols": ",".join(amap.keys()), "feed": "iex"},
        headers={"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret},
        timeout=30,
    )
    r.raise_for_status()
    data = r.json()
    data = data.get("snapshots", data)  # tolerate either response shape
    out = []
    for asym, snap in (data or {}).items():
        ticker = amap.get(asym)
        if not ticker or not snap:
            continue
        price = _num((snap.get("latestTrade") or {}).get("p")) \
            or _num((snap.get("dailyBar") or {}).get("c"))
        if price is None or price <= 0:
            continue
        prev = _num((snap.get("prevDailyBar") or {}).get("c"))
        out.append((ticker, round(price, 4), prev, _change(price, prev), None))
    return out


PROVIDERS = {"yahoo": fetch_yahoo, "alpaca": fetch_alpaca}


# ── Refresh ────────────────────────────────────────────────

def refresh_once(limit=None):
    fetch = PROVIDERS.get(PROVIDER)
    if not fetch:
        raise SystemExit(f"Unknown PRICE_PROVIDER '{PROVIDER}' (use: {', '.join(PROVIDERS)})")
    start = time.time()
    conn = connect()
    try:
        ensure_schema(conn)
        tickers = get_tickers(conn)
        if limit:
            tickers = tickers[:limit]
        written = failed_batches = 0
        for i in range(0, len(tickers), BATCH_SIZE):
            batch = tickers[i:i + BATCH_SIZE]
            try:
                written += write_quotes(conn, fetch(batch))
            except Exception as e:
                failed_batches += 1
                conn.rollback()
                log(f"  batch {i // BATCH_SIZE + 1} failed: {type(e).__name__}: {e}")
        log(f"{PROVIDER}: updated {written}/{len(tickers)} tickers in {time.time() - start:.1f}s"
            + (f" ({failed_batches} failed batches)" if failed_batches else ""))
        return written
    finally:
        conn.close()


def run_loop():
    log(f"Price refresher started: provider={PROVIDER}, every {INTERVAL}s, "
        f"extended_hours={EXTENDED}, db={'postgres' if USE_POSTGRES else DB_PATH}")
    refreshed_since_close = False
    while True:
        session = market_session()
        active = session == "open" or (session == "extended" and EXTENDED)
        if active or not refreshed_since_close:
            # Also run once right after the close to capture final prices.
            try:
                refresh_once()
                refreshed_since_close = not active
            except Exception as e:
                log(f"refresh failed: {type(e).__name__}: {e}")
            time.sleep(INTERVAL if active else CLOSED_SLEEP)
        else:
            time.sleep(CLOSED_SLEEP)
        if market_session() == "open" or (EXTENDED and market_session() == "extended"):
            refreshed_since_close = False


if __name__ == "__main__":
    args = sys.argv[1:]
    if "--loop" in args:
        run_loop()
    else:
        limit = int(args[args.index("--test") + 1]) if "--test" in args else None
        refresh_once(limit)
