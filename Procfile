web: gunicorn app:app --workers ${WEB_CONCURRENCY:-2} --threads 4 --timeout 60
worker: python price_refresh.py --loop
