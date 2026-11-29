# Stock Analysis Dashboard

A full-featured stock screening and analysis dashboard powered by FinViz data, built with Flask + AG Grid, deployable on Railway with automated data refresh via cron.

## Features

- **2,400+ stocks** with 90+ financial metrics from FinViz
- **Preset views**: Overview, Valuation, Profitability, Growth, Health, Technical, All Columns
- **Custom column picker**: Choose exactly which metrics to display
- **Industry filtering**: Filter by any of 94 industries
- **Market cap filtering**: Mega, Large, Mid, Small, Micro cap tiers
- **Quick search**: Search by ticker or company name
- **Shortlist**: Star stocks for further review with persistent storage
- **Stock detail panel**: Click any ticker for deep-dive with industry peer comparison
- **Metrics guide**: Built-in reference explaining every financial metric
- **CSV export**: Export current view to CSV
- **Live prices**: refreshed every 60s during market hours; fundamentals refreshed daily

---

## Local Development

```bash
# Install dependencies
pip install -r requirements.txt

# Run the dashboard
python app.py

# Visit http://localhost:5000
```

## Architecture

Three Railway services share one Postgres database:

| Service | Start command | Runs | Updates |
|---|---|---|---|
| **web** | *(Procfile `web`)* | always | serves the dashboard and API |
| **prices** | `python price_refresh.py --loop` | always (worker) | price, change %, prev close, volume, market cap, P/E every 60s while the market is open |
| **fundamentals** | `python cron_scrape.py` | cron, daily | every other metric, from FinViz (~100 min per run) |

The browser polls `/api/quotes` every 60s and updates changed cells in place.

## Railway Deployment

1. **Postgres**: in the project, *+ New → Database → PostgreSQL*. If it is new, load the schema
   (`psql "$DATABASE_URL" -f postgres_schema.sql`) and seed it (`python migrate.py "$DATABASE_URL"`).
2. **web service**: deploy this repo. Railway uses the `Procfile` `web` line. Add the variable
   `DATABASE_URL = ${{Postgres.DATABASE_URL}}`.
3. **prices service**: *+ New → GitHub Repo* (same repo). Settings → Start Command:
   `python price_refresh.py --loop`. Same `DATABASE_URL` variable. No public domain needed.
4. **fundamentals service**: same repo again. Start Command `python cron_scrape.py`,
   Cron Schedule `0 9 * * 1-5` (weekdays, before the open, UTC). Same `DATABASE_URL`.
5. **web → Settings → Networking → Generate Domain** to get the public URL.

### Variables

| Variable | Service | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | all | — | Postgres connection string (SQLite `stocks.db` is used when unset) |
| `PRICE_PROVIDER` | prices | `yahoo` | `yahoo` (free, no key, ~15 min delayed) or `alpaca` (free account, real-time IEX prices) |
| `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY` | prices | — | Only for `PRICE_PROVIDER=alpaca` |
| `PRICE_REFRESH_SECONDS` | prices | `60` | Seconds between refreshes while the market is open |
| `PRICE_BATCH_SIZE` | prices | `200` | Tickers per provider request |
| `REFRESH_EXTENDED_HOURS` | prices | `false` | Also refresh 4:00–9:30 and 16:00–20:00 ET |
| `WEB_CONCURRENCY` | web | `2` | Gunicorn worker processes (4 threads each) |
| `DB_POOL_MAX` | web | `10` | Max Postgres connections per worker |
| `QUOTES_CACHE_SECONDS` | web | `15` | Server-side cache for `/api/quotes` |
| `SCRAPE_DELAY` | fundamentals | `2.5` | Seconds between FinViz requests |

Run a one-off price refresh to test: `python price_refresh.py --test 20`.

---

## Project Structure

```
stock-dashboard/
├── app.py                 # Flask backend (API + routes)
├── templates/
│   └── index.html         # Dashboard frontend (AG Grid)
├── scraper.py             # FinViz scraper
├── cron_scrape.py         # Daily FinViz fundamentals refresh
├── price_refresh.py       # Live price refresher (worker)
├── setup_database.py      # SQLite schema creation
├── load_data.py           # JSON → SQLite data loader
├── reprocess_json.py      # Fix multi-value fields in JSON
├── stocks.db              # Seed database (2,400+ stocks)
├── stock_data.json        # Raw scraped data backup
├── requirements.txt       # Python dependencies
├── Procfile               # Process definition
└── README.md              # This file
```

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/` | GET | Dashboard UI |
| `/api/meta` | GET | Column metadata, industries, stats |
| `/api/stocks` | GET | All stocks (with query filters) |
| `/api/stocks?industry=X` | GET | Filter by industry |
| `/api/stocks?min_cap=X&max_cap=Y` | GET | Filter by market cap |
| `/api/stocks?shortlist_only=true` | GET | Shortlisted stocks only |
| `/api/stock/<ticker>` | GET | Full detail + peers + history |
| `/api/quotes` | GET | Latest price snapshot for all tickers (polled by the grid) |
| `/api/shortlist` | GET | Current shortlist |
| `/api/shortlist` | POST | Add/remove/toggle ticker |
| `/api/shortlist/bulk` | POST | Bulk shortlist operations |
| `/api/industry_stats` | GET | Aggregate stats per industry |
| `/api/metrics_guide` | GET | Metrics reference data |

## Tech Stack

- **Backend**: Flask + Postgres (SQLite locally) + Gunicorn
- **Frontend**: Vanilla JS + AG Grid Community Edition
- **Scraper**: BeautifulSoup + Requests
- **Prices**: yfinance or Alpaca
- **Deployment**: Railway
