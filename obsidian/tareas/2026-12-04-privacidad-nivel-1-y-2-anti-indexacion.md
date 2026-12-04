---
title: Privacidad Nivel 1 y Nivel 2 (Anti-indexación, Bloqueo Crawlers y Blindaje OpenAPI)
fecha: 2026-12-04
tipo: feat
estado: completado
tags: [privacidad, seguridad, seo, robots, nginx, fastapi, openapi, b2b]
---

# 🔒 Privacidad Nivel 1 y Nivel 2 (Acceso solo por link directo, sin credenciales extra)

## 1. Contexto y Objetivo
Aplicar privacidad Nivel 1 y Nivel 2 al sistema manteniendo operativos el acceso directo por URL (`?order=...`) y los clientes B2B / webhooks, evitando la indexación en buscadores, rastreo por bots de IA/scraping y exposición de documentación técnica en producción.

## 2. Cambios Implementados

### A. `robots.txt` y Metadatos Frontend (`frontend/public/robots.txt`, `frontend/index.html`)
- Creado `frontend/public/robots.txt` con `Disallow: /` para `*`, `Googlebot`, `GPTBot`, `ClaudeBot`, `PerplexityBot`, `Google-Extended`, `CCBot`, `Bytespider`, `Bingbot`, `ChatGPT-User`, `OAI-SearchBot` y `anthropic-ai`.
- Neutralizado `<title>` en `frontend/index.html` a `Sistema` (sin mención de marca ni descripción).
- Agregado `<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">`, `<meta name="googlebot" ...>` y `<meta name="referrer" content="no-referrer">` (incluido en enlaces a Google Fonts).

### B. Nginx (`frontend/nginx.conf`)
- Ruta `location = /robots.txt` sirviendo `/usr/share/nginx/html/robots.txt` (`text/plain`).
- Bloqueo `404` para `location ~* ^/sitemap.*\.xml$`.
- Headers globales en `server`: `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex` y `Referrer-Policy: no-referrer` (con `proxy_hide_header` en `/api` y `/uploads` para evitar duplicados).
- Bloqueo `404` mediante `map $http_user_agent $is_blocked_bot` en `location /` y `location ^~ /assets/` para crawlers/scrapers, manteniendo operativos `/api` y `/uploads`.

### C. Backend FastAPI & Entorno (`backend/app/main.py`, `Dockerfile`, `docker-compose.yml`, `.env.example`)
- Detección automática de producción (`_is_production_env()` considerando `ENV`, `DATABASE_URL` PostgreSQL, `DOMAIN` y `STATIC_DIR`) + `ENV=production` en `Dockerfile`, `docker-compose.yml` y `.env.example`.
- Swagger (`/docs`), ReDoc (`/redoc`) y OpenAPI (`/openapi.json`) deshabilitados en producción (`docs_url=None`, `redoc_url=None`, `openapi_url=None`) y protegidos contra fallback SPA (404 explícito también en `/api/docs`, `/api/redoc`, `/api/openapi.json` y `/sitemap*.xml`).
- Endpoint `/robots.txt` (`PlainTextResponse` / `FileResponse`) accesible incluso para crawlers.
- Middleware `privacy_and_log_requests` enviando `X-Robots-Tag` y `Referrer-Policy: no-referrer` en todas las respuestas y respondiendo `404` a crawlers web/IA (`WEB_AI_CRAWLER_UA_RE`) y scrapers HTML en UI (`FRONTEND_SCRAPER_UA_RE`), sin afectar clientes B2B ni webhooks en `/api/*` (`python-requests`, `httpx`, `curl`, `Go-http-client`, `axios`, webhooks custom o UA vacío).

## 3. Archivos Modificados y Creados
- `frontend/public/robots.txt` (nuevo)
- `frontend/index.html`
- `frontend/nginx.conf`
- `backend/app/main.py`
- `Dockerfile`
- `docker-compose.yml`
- `.env.example`
- `backend/tests/test_privacy.py` (nuevo)

## 4. Verificación
- `python -m py_compile backend/app/main.py`: OK (exit code 0).
- `npm run build` en `frontend/`: compilado en 4.17s; verificados `dist/robots.txt` y `dist/index.html`.
- `pytest backend/tests/test_privacy.py -v`: **26 passed** (verificando `robots.txt`, metadata HTML, reglas `nginx.conf`, Swagger/OpenAPI desactivado en prod, bloqueo 404 a crawlers/scrapers, acceso humano directo sin credenciales extra y operatividad B2B/webhooks).
