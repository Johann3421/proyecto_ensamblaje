import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

ROOT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT_DIR / "backend"
FRONTEND_DIR = ROOT_DIR / "frontend"
FRONTEND_DIST_DIR = FRONTEND_DIR / "dist"

sys.path.insert(0, str(BACKEND_DIR))

# Forzar entorno de producción + frontend compilado real para probar Nivel 1 y Nivel 2 completo
os.environ["ENV"] = "production"
if FRONTEND_DIST_DIR.exists():
    os.environ["STATIC_DIR"] = str(FRONTEND_DIST_DIR)

from app.database import Base, get_db  # noqa: E402
from app.main import IS_PRODUCTION, _is_production_env, app  # noqa: E402


EXPECTED_ROBOTS_TAG = "noindex, nofollow, noarchive, nosnippet, noimageindex"
EXPECTED_REFERRER_POLICY = "no-referrer"
REQUIRED_BOTS = [
    "Googlebot",
    "GPTBot",
    "ClaudeBot",
    "PerplexityBot",
    "Google-Extended",
    "CCBot",
    "Bytespider",
]


def _setup_in_memory_db():
    test_engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    Base.metadata.create_all(bind=test_engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    return override_get_db


@pytest.fixture()
def client():
    override_get_db = _setup_in_memory_db()
    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app, raise_server_exceptions=True) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def test_robots_txt_file_and_endpoint(client):
    public_robots = FRONTEND_DIR / "public" / "robots.txt"
    dist_robots = FRONTEND_DIST_DIR / "robots.txt"
    assert public_robots.is_file()
    assert dist_robots.is_file()

    content = public_robots.read_text(encoding="utf-8")
    assert dist_robots.read_text(encoding="utf-8") == content

    for agent in REQUIRED_BOTS + ["*"]:
        pattern = rf"User-agent:\s*{re.escape(agent)}\s+Disallow:\s*/"
        assert re.search(pattern, content), f"Falta Disallow: / para {agent} en robots.txt"

    # Incluso crawlers deben poder leer /robots.txt (200 OK)
    for ua in REQUIRED_BOTS + ["Mozilla/5.0"]:
        resp = client.get("/robots.txt", headers={"User-Agent": ua})
        assert resp.status_code == 200
        assert "text/plain" in resp.headers.get("content-type", "")
        assert "Disallow: /" in resp.text
        assert resp.headers.get("x-robots-tag") == EXPECTED_ROBOTS_TAG
        assert resp.headers.get("referrer-policy") == EXPECTED_REFERRER_POLICY


def test_index_html_neutralized_and_meta_robots():
    html_files = [FRONTEND_DIR / "index.html"]
    if (FRONTEND_DIST_DIR / "index.html").is_file():
        html_files.append(FRONTEND_DIST_DIR / "index.html")

    for html_path in html_files:
        html = html_path.read_text(encoding="utf-8")
        assert '<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">' in html
        assert '<meta name="referrer" content="no-referrer">' in html

        title_match = re.search(r"<title>(.*?)</title>", html, re.IGNORECASE | re.DOTALL)
        assert title_match is not None
        title = title_match.group(1).strip()
        assert title and "kenya" not in title.lower() and "pipeline" not in title.lower() and "calidad" not in title.lower()


def test_nginx_conf_privacy_rules():
    nginx_conf = (FRONTEND_DIR / "nginx.conf").read_text(encoding="utf-8")
    assert nginx_conf.count("{") == nginx_conf.count("}")
    assert "location = /robots.txt" in nginx_conf
    assert "sitemap" in nginx_conf and "return 404;" in nginx_conf
    assert f'add_header X-Robots-Tag "{EXPECTED_ROBOTS_TAG}" always;' in nginx_conf
    assert f'add_header Referrer-Policy "{EXPECTED_REFERRER_POLICY}" always;' in nginx_conf
    assert "location ^~ /assets/" in nginx_conf
    assert "if ($is_blocked_bot)" in nginx_conf
    for bot in REQUIRED_BOTS:
        assert bot.lower() in nginx_conf.lower(), f"Falta {bot} en nginx.conf"
    assert "location ^~ /api" in nginx_conf


def test_swagger_openapi_disabled_and_sitemap_blocked_in_production(client):
    assert IS_PRODUCTION is True
    assert app.docs_url is None
    assert app.redoc_url is None
    assert app.openapi_url is None

    for path in ["/docs", "/redoc", "/openapi.json", "/api/docs", "/api/redoc", "/api/openapi.json", "/sitemap.xml", "/sitemap_index.xml"]:
        resp = client.get(path, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
        assert resp.status_code == 404, f"{path} debería retornar 404 en producción"
        assert resp.headers.get("x-robots-tag") == EXPECTED_ROBOTS_TAG
        assert resp.headers.get("referrer-policy") == EXPECTED_REFERRER_POLICY


@pytest.mark.parametrize(
    "crawler_ua",
    [
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.0; +https://openai.com/gptbot)",
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0)",
        "Google-Extended",
        "CCBot/2.0 (https://commoncrawl.org/faq/)",
        "Mozilla/5.0 (Linux; Android 5.0) Bytespider",
        "Scrapy/2.11.0 (+https://scrapy.org)",
        "Mozilla/5.0 HeadlessChrome/120.0.0.0",
    ],
)
def test_crawlers_get_404_across_routes(client, crawler_ua):
    for path in ["/", "/pipeline?order=OCAM-2026-1443-13-1", "/assets/index-fake.js", "/api/health", "/api/models", "/uploads/missing.webp"]:
        resp = client.get(path, headers={"User-Agent": crawler_ua})
        assert resp.status_code == 404, f"{crawler_ua} en {path} debería retornar 404"
        assert resp.headers.get("x-robots-tag") == EXPECTED_ROBOTS_TAG
        assert resp.headers.get("referrer-policy") == EXPECTED_REFERRER_POLICY


@pytest.mark.parametrize(
    "scraper_ua",
    [
        "python-requests/2.32.3",
        "Python-urllib/3.12",
        "aiohttp/3.9.5",
        "libwww-perl/6.72",
    ],
)
def test_frontend_scrapers_blocked_on_ui_but_b2b_allowed_on_api(client, scraper_ua):
    ui_resp = client.get("/", headers={"User-Agent": scraper_ua})
    assert ui_resp.status_code == 404

    asset_resp = client.get("/assets/app.js", headers={"User-Agent": scraper_ua})
    assert asset_resp.status_code == 404

    api_resp = client.get("/api/health", headers={"User-Agent": scraper_ua})
    assert api_resp.status_code == 200
    assert api_resp.json()["status"] == "ok"


@pytest.mark.parametrize(
    "b2b_ua",
    [
        "python-requests/2.32.3",
        "python-httpx/0.25.1",
        "curl/8.4.0",
        "Go-http-client/1.1",
        "axios/1.7.2",
        "SekaiTech-ERP-Webhook/1.0",
        "",
    ],
)
def test_b2b_and_webhook_clients_remain_operational(client, b2b_ua):
    headers = {"User-Agent": b2b_ua} if b2b_ua else {}
    health_resp = client.get("/api/health", headers=headers)
    assert health_resp.status_code == 200
    assert health_resp.json()["status"] == "ok"
    assert health_resp.headers.get("x-robots-tag") == EXPECTED_ROBOTS_TAG
    assert health_resp.headers.get("referrer-policy") == EXPECTED_REFERRER_POLICY

    models_resp = client.get("/api/models", headers=headers)
    assert models_resp.status_code == 200
    assert isinstance(models_resp.json(), list)


def test_direct_link_browser_access_works_without_extra_auth(client):
    browser_ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    resp = client.get("/pipeline?order=OCAM-2026-1443-13-1", headers={"User-Agent": browser_ua})
    assert resp.status_code == 200
    assert resp.headers.get("x-robots-tag") == EXPECTED_ROBOTS_TAG
    assert resp.headers.get("referrer-policy") == EXPECTED_REFERRER_POLICY

    if (FRONTEND_DIST_DIR / "index.html").is_file():
        assert '<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex">' in resp.text
        assets_dir = FRONTEND_DIST_DIR / "assets"
        js_files = list(assets_dir.glob("*.js"))
        assert js_files, "Debe existir bundle JS compilado en dist/assets"
        asset_resp = client.get(f"/assets/{js_files[0].name}", headers={"User-Agent": browser_ua})
        assert asset_resp.status_code == 200
        assert asset_resp.headers.get("x-robots-tag") == EXPECTED_ROBOTS_TAG


def test_env_detection_helpers(monkeypatch):
    monkeypatch.setenv("ENV", "development")
    assert _is_production_env() is False

    monkeypatch.setenv("ENV", "production")
    assert _is_production_env() is True

    monkeypatch.delenv("ENV", raising=False)
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    monkeypatch.delenv("ENABLE_DOCS", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:pass@postgres:5432/db")
    assert _is_production_env() is True

    # Verificar que en ENV=development un subproceso limpio mantiene Swagger habilitado
    env = os.environ.copy()
    env["ENV"] = "development"
    env.pop("DATABASE_URL", None)
    env.pop("DOMAIN", None)
    env.pop("STATIC_DIR", None)
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                f"import sys, json; sys.path.insert(0, {json.dumps(str(BACKEND_DIR))}); "
                "from app.main import app, IS_PRODUCTION; "
                "print(json.dumps({'prod': IS_PRODUCTION, 'docs': app.docs_url, 'openapi': app.openapi_url}))"
            ),
        ],
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(proc.stdout.strip().splitlines()[-1])
    assert info == {"prod": False, "docs": "/docs", "openapi": "/openapi.json"}
