"""
First-start database setup. Runs before the web server (see Procfile).
If DATABASE_URL points at an empty Postgres, create the tables and seed them
from the bundled stocks.db. Does nothing if the stocks table already has data.
"""
import os
import sys

DATABASE_URL = os.environ.get("DATABASE_URL")


def main():
    if not DATABASE_URL:
        print("[init_db] No DATABASE_URL; using SQLite, nothing to do")
        return
    import psycopg2
    try:
        conn = psycopg2.connect(DATABASE_URL)
    except Exception as e:
        print(f"[init_db] Cannot connect to Postgres: {e}")
        sys.exit(1)
    cur = conn.cursor()
    cur.execute("SELECT to_regclass('public.stocks')")
    exists = cur.fetchone()[0] is not None
    count = 0
    if exists:
        cur.execute("SELECT COUNT(*) FROM stocks")
        count = cur.fetchone()[0]
    conn.close()
    if count:
        print(f"[init_db] stocks table has {count} rows; skipping seed")
        return
    print("[init_db] Empty database; creating schema and seeding from stocks.db")
    from migrate import migrate
    migrate("stocks.db", DATABASE_URL)


if __name__ == "__main__":
    main()
