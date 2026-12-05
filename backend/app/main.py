import os
import shutil
import time
import re
from datetime import datetime, timezone, timedelta
from typing import List, Optional
from fastapi import FastAPI, APIRouter, Depends, HTTPException, UploadFile, File, Form, Response, Request, Query
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text, func
from sqlalchemy.orm import Session

from .database import engine, Base, SessionLocal, get_db
from .models import QCUser, QCModel, QCChecklistItem, QCOrder, QCStationAssignment, QCPCUnit, QCStepLog, QCIssue, QCStepStationOverride, QCSupervisorAudit
from .schemas import (
    QCUserSchema, QCUserCreate, QCUserUpdate, AddUnitsRequest, ModelSchema, ChecklistItemSchema, ChecklistReorderRequest,
    OrderCreateRequest, OrderUpdateRequest, OrderDetailSchema, StationAssignmentCreate, StationAssignmentSchema,
    StepLogCreate, StepLogSchema, StepUncheckRequest,
    IssueCreate, IssueSchema,
    ReassignEmergencyRequest, TransferUnitRequest, StepReassignRequest,
    SupervisorAuditCreate, SupervisorAuditSchema, SupervisorStepPhotoVerify,
    AuthRegister, AuthLogin, TokenResponse, AdminPhotoCorrectionRequest
)
from .seed_data import seed_database, DEFAULT_USERS, PROWORK_52_STEPS
from .excel_handler import generate_checklist_excel, parse_checklist_excel, generate_checklist_template
from .auth import hash_password, verify_password, create_access_token, require_auth

STATIC_DIR = os.path.abspath(
    os.getenv("STATIC_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "static")
)

def _is_production_env() -> bool:
    env_val = (os.getenv("ENV") or os.getenv("APP_ENV") or os.getenv("ENVIRONMENT") or "").strip().lower()
    if env_val in ("dev", "development", "local", "test", "testing"):
        return False
    if env_val in ("prod", "production"):
        return True
    if (os.getenv("ENABLE_DOCS") or "").strip().lower() in ("1", "true", "yes"):
        return False
    db_url = (os.getenv("DATABASE_URL") or "").lower()
    has_domain = bool(os.getenv("DOMAIN"))
    return ("postgres" in db_url) or has_domain or os.path.exists(STATIC_DIR)

IS_PRODUCTION = _is_production_env()

PRIVACY_HEADERS = {
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
    "Referrer-Policy": "no-referrer",
}

ROBOTS_TXT_CONTENT = "\n".join([
    "User-agent: Googlebot",
    "Disallow: /",
    "",
    "User-agent: GPTBot",
    "Disallow: /",
    "",
    "User-agent: ClaudeBot",
    "Disallow: /",
    "",
    "User-agent: PerplexityBot",
    "Disallow: /",
    "",
    "User-agent: Google-Extended",
    "Disallow: /",
    "",
    "User-agent: CCBot",
    "Disallow: /",
    "",
    "User-agent: Bytespider",
    "Disallow: /",
    "",
    "User-agent: Bingbot",
    "Disallow: /",
    "",
    "User-agent: ChatGPT-User",
    "Disallow: /",
    "",
    "User-agent: OAI-SearchBot",
    "Disallow: /",
    "",
    "User-agent: anthropic-ai",
    "Disallow: /",
    "",
    "User-agent: *",
    "Disallow: /",
    "",
])

# Crawlers web, bots IA y scrapers dedicados; no afecta clientes HTTP B2B/webhooks en /api/
WEB_AI_CRAWLER_UA_RE = re.compile(
    r"(googlebot|adsbot-google|mediapartners-google|apis-google|google-extended|"
    r"gptbot|chatgpt-user|oai-searchbot|claudebot|claude-web|anthropic-ai|"
    r"perplexitybot|perplexity-user|ccbot|bytespider|bytedance|"
    r"bingbot|msnbot|adidxbot|slurp|duckduckbot|baiduspider|yandexbot|yandeximages|sogou|exabot|"
    r"applebot|qwantify|seznambot|petalbot|facebookbot|facebot|meta-externalagent|meta-externalfetcher|"
    r"amazonbot|cohere-ai|youbot|diffbot|omgili|omgilibot|timpibot|ai2bot|webzio-extended|"
    r"ahrefsbot|semrushbot|mj12bot|dotbot|blexbot|dataforseobot|imagesiftbot|rogerbot|megaindex|"
    r"ia_archiver|archive\.org_bot|screaming[\s_-]?frog|scrapy|httrack|heritrix|nutch|mechanize|phantomjs|headlesschrome)",
    re.IGNORECASE,
)

# Scrapers HTTP genéricos bloqueados solo en rutas de frontend (/ y /assets/), nunca en /api/ ni /uploads/
FRONTEND_SCRAPER_UA_RE = re.compile(
    r"(python-requests|python-urllib|aiohttp|libwww-perl)",
    re.IGNORECASE,
)

app = FastAPI(
    title="API" if IS_PRODUCTION else "QC KENYA - API de Control de Calidad Industrial",
    description="" if IS_PRODUCTION else "Sistema de Flujo en Cadena (Pipeline) para Control de Calidad de Computadoras KENYA",
    version="2.0.0",
    docs_url=None if IS_PRODUCTION else "/docs",
    redoc_url=None if IS_PRODUCTION else "/redoc",
    openapi_url=None if IS_PRODUCTION else "/openapi.json",
)

# Privacidad Nivel 1/2 + Bloqueo de crawlers + Logger HTTP para Dokploy
@app.middleware("http")
async def privacy_and_log_requests(request: Request, call_next):
    start_time = time.time()
    path = request.url.path.lower()
    user_agent = request.headers.get("user-agent", "")

    blocked = False
    if path != "/robots.txt":
        if path == "/sitemap.xml" or (path.startswith("/sitemap") and path.endswith(".xml")):
            blocked = True
        elif IS_PRODUCTION and path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json", "/api/docs", "/api/redoc", "/api/openapi.json"):
            blocked = True
        elif WEB_AI_CRAWLER_UA_RE.search(user_agent):
            blocked = True
        elif not (path == "/api" or path.startswith("/api/") or path.startswith("/uploads/")) and FRONTEND_SCRAPER_UA_RE.search(user_agent):
            blocked = True

    if blocked:
        response = PlainTextResponse("Not Found", status_code=404)
    else:
        response = await call_next(request)

    for header_key, header_val in PRIVACY_HEADERS.items():
        response.headers[header_key] = header_val

    process_time = (time.time() - start_time) * 1000
    print(f"[HTTP] {request.method} {request.url.path} -> {response.status_code} ({process_time:.1f}ms)")
    return response

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Montar carpeta de uploads para fotos
UPLOAD_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")

# Migraciones automáticas seguras
def auto_migrate_schema():
    Base.metadata.create_all(bind=engine)
    migrations = [
        "ALTER TABLE qc_users ADD COLUMN IF NOT EXISTS email VARCHAR(150);",
        "ALTER TABLE qc_users ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255);",
        "ALTER TABLE qc_users ADD COLUMN IF NOT EXISTS avatar VARCHAR(255);",
        "ALTER TABLE qc_users ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;",
        "ALTER TABLE qc_issues ADD COLUMN IF NOT EXISTS photo_url VARCHAR(500);",
        "ALTER TABLE qc_step_logs ADD COLUMN IF NOT EXISTS photo_url VARCHAR(500);",
        "ALTER TABLE qc_step_logs ADD COLUMN IF NOT EXISTS is_supervisor_verified BOOLEAN DEFAULT FALSE;",
        "ALTER TABLE qc_step_logs ADD COLUMN IF NOT EXISTS duration_seconds INTEGER;",
        "ALTER TABLE qc_station_assignments ADD COLUMN IF NOT EXISTS is_cleaning_station BOOLEAN DEFAULT FALSE;",
        "ALTER TABLE qc_station_assignments ADD COLUMN IF NOT EXISTS station_type VARCHAR(50) DEFAULT 'ASSEMBLY';",
        "ALTER TABLE qc_station_assignments ADD COLUMN IF NOT EXISTS step_numbers TEXT;",
        "ALTER TABLE qc_station_assignments ADD COLUMN IF NOT EXISTS secondary_user_id VARCHAR(50);",
        "ALTER TABLE qc_station_assignments ADD COLUMN IF NOT EXISTS secondary_user_name VARCHAR(100);",
        "ALTER TABLE qc_orders ADD COLUMN IF NOT EXISTS supervisor_id VARCHAR(50);",
        "ALTER TABLE qc_orders ADD COLUMN IF NOT EXISTS supervisor_name VARCHAR(100);",
        "ALTER TABLE qc_orders ADD COLUMN IF NOT EXISTS supervisor_steps TEXT;",
        "ALTER TABLE qc_supervisor_audits ADD COLUMN IF NOT EXISTS photo_url VARCHAR(500);",
        "ALTER TABLE qc_checklist_items ADD COLUMN IF NOT EXISTS is_cleaning BOOLEAN DEFAULT FALSE;",
        "ALTER TABLE qc_checklist_items ADD COLUMN IF NOT EXISTS is_pre_assembly BOOLEAN DEFAULT FALSE;",
        """UPDATE qc_checklist_items
           SET is_pre_assembly = TRUE
           WHERE (is_cleaning IS NULL OR is_cleaning = FALSE)
             AND (
                 LOWER(operation) LIKE '%memtest%'
                 OR LOWER(operation) = 'instalación de sistema operativo'
                 OR LOWER(operation) LIKE '%occt%'
                 OR LOWER(operation) = 'instalación y verificación de drivers'
                 OR LOWER(operation) LIKE '%temperatura bajo carga%'
                 OR LOWER(operation) LIKE '%pre-ensambl%'
                 OR LOWER(operation) LIKE '%pre ensambl%'
             );""",
        """UPDATE qc_checklist_items
           SET is_cleaning = FALSE
           WHERE is_cleaning = TRUE
             AND (
                 LOWER(operation) LIKE '%bomba%'
                 OR LOWER(operation) LIKE '%cooler%'
                 OR LOWER(operation) LIKE '%disipador%'
                 OR LOWER(operation) LIKE '%socket%'
                 OR LOWER(operation) LIKE '%procesador%'
                 OR LOWER(operation) LIKE '%memoria ram%'
                 OR LOWER(operation) LIKE '%tarjeta de video%'
                 OR LOWER(operation) LIKE '%placa madre%'
                 OR LOWER(operation) LIKE '%fuente de poder%'
             )
             AND LOWER(operation) NOT LIKE '%rejilla%';""",
        """CREATE TABLE IF NOT EXISTS qc_step_station_overrides (
            id SERIAL PRIMARY KEY,
            order_id VARCHAR(50) NOT NULL,
            unit_number INTEGER,
            step_number INTEGER NOT NULL,
            from_station INTEGER NOT NULL,
            target_station INTEGER NOT NULL,
            transferred_by VARCHAR(100) NOT NULL,
            reason TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );""",
    ]
    for sql in migrations:
        try:
            with engine.connect() as conn:
                conn.execute(text(sql))
                conn.commit()
        except Exception:
            try:
                # Fallback sintaxis sin IF NOT EXISTS (ej. SQLite)
                with engine.connect() as conn:
                    conn.execute(text(sql.replace(" IF NOT EXISTS", "")))
                    conn.commit()
            except Exception:
                pass

    # Limpiar sufijos estáticos '(Estación X)' o '(Admin QC)' de la BD para que las estaciones sean 100% dinámicas
    try:
        with SessionLocal() as db:
            users = db.query(QCUser).all()
            for u in users:
                clean = re.sub(r'\s*\([Ee]staci[oó]n\s*\d+\)', '', u.name)
                clean = re.sub(r'\s*\([Aa]dmin\s*QC\)', '', clean)
                clean = re.sub(r'\s*\([Ss]uplente[^)]*\)', '', clean).strip()
                if clean and clean != u.name:
                    u.name = clean

            assignments = db.query(QCStationAssignment).all()
            for a in assignments:
                clean = re.sub(r'\s*\([Ee]staci[oó]n\s*\d+\)', '', a.user_name)
                clean = re.sub(r'\s*\([Aa]dmin\s*QC\)', '', clean)
                clean = re.sub(r'\s*\([Ss]uplente[^)]*\)', '', clean).strip()
                if clean and clean != a.user_name:
                    a.user_name = clean

            db.commit()
    except Exception as e:
        print(f"[Migration] Nota al limpiar nombres de usuarios: {e}")

    print("[DB Migration] Esquema de base de datos verificado y actualizado.")

# Utilidades de Zona Horaria (Hora Perú UTC-5) y Medición de Tiempos entre Pasos
PERU_TZ = timezone(timedelta(hours=-5))

def to_utc_iso(dt: Optional[datetime]) -> Optional[str]:
    """Serializa un datetime UTC a formato ISO-8601 canónico con 'Z' explícito (UTC)."""
    if not dt:
        return None
    dt_utc = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    return dt_utc.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

def format_peru_date(dt: Optional[datetime]) -> Optional[str]:
    """Convierte una fecha UTC a formato Fecha Perú (America/Lima / UTC-5): ej. '13/11/2026'"""
    if not dt:
        return None
    dt_utc = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    return dt_utc.astimezone(PERU_TZ).strftime("%d/%m/%Y")

def format_peru_time(dt: Optional[datetime]) -> Optional[str]:
    """Convierte una fecha UTC a formato Hora Perú (America/Lima / UTC-5) en formato 12h: ej. '10:34:12 a. m.'"""
    if not dt:
        return None
    dt_utc = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    peru_dt = dt_utc.astimezone(PERU_TZ)
    hour = peru_dt.strftime("%I:%M:%S")
    am_pm = "a. m." if peru_dt.hour < 12 else "p. m."
    return f"{hour} {am_pm}"

def format_peru_datetime(dt: Optional[datetime]) -> Optional[str]:
    """Convierte una fecha UTC a formato Fecha y Hora Perú (America/Lima / UTC-5): ej. '13/11/2026, 10:34:12 a. m.'"""
    if not dt:
        return None
    dt_utc = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    peru_dt = dt_utc.astimezone(PERU_TZ)
    date_part = peru_dt.strftime("%d/%m/%Y")
    hour = peru_dt.strftime("%I:%M:%S")
    am_pm = "a. m." if peru_dt.hour < 12 else "p. m."
    return f"{date_part}, {hour} {am_pm}"

def sanitize_photo_url(url: Optional[str]) -> Optional[str]:
    """Sanea URLs de fotos eliminando placeholders falsos como 'Sin foto' o cadenas vacías"""
    if not url:
        return None
    clean = str(url).strip()
    if clean.lower() in ("sin foto", "none", "null", "undefined", ""):
        return None
    return clean

def format_duration(seconds: Optional[int]) -> Optional[str]:
    """Formatea segundos a formato amigable: ej. '45s', '2m 15s', '1h 05m'"""
    if seconds is None:
        return None
    s = max(0, int(seconds))
    if s < 60:
        return f"{s}s"
    m = s // 60
    rem_s = s % 60
    if m < 60:
        return f"{m}m {rem_s}s" if rem_s > 0 else f"{m}m"
    h = m // 60
    rem_m = m % 60
    return f"{h}h {rem_m:02d}m"

def compute_log_dict(l: QCStepLog, prev_log: Optional[QCStepLog] = None, unit_start: Optional[datetime] = None) -> dict:
    dur = getattr(l, "duration_seconds", None)
    if dur is None:
        if prev_log and prev_log.timestamp and l.timestamp:
            delta = (l.timestamp - prev_log.timestamp).total_seconds()
            if delta >= 0:
                dur = int(delta)
        elif unit_start and l.timestamp:
            delta = (l.timestamp - unit_start).total_seconds()
            if delta >= 0:
                dur = int(delta)

    return {
        "id": getattr(l, "id", None),
        "step_number": l.step_number,
        "photo_url": sanitize_photo_url(l.photo_url),
        "user_name": l.user_name,
        "user_id": getattr(l, "user_id", None),
        "is_supervisor_verified": bool(l.is_supervisor_verified),
        "timestamp": to_utc_iso(l.timestamp),
        "peru_time": format_peru_time(l.timestamp),
        "peru_date": format_peru_date(l.timestamp),
        "peru_datetime": format_peru_datetime(l.timestamp),
        "duration_seconds": dur,
        "duration_formatted": format_duration(dur)
    }

def _remap_step_csv(csv_str: Optional[str], old_to_new: dict) -> Optional[str]:
    if not csv_str:
        return csv_str
    parsed = []
    for part in str(csv_str).split(","):
        p = part.strip()
        if p.isdigit():
            n = int(p)
            parsed.append(old_to_new.get(n, n))
    if not parsed:
        return csv_str
    return ",".join(str(x) for x in sorted(set(parsed)))

def sync_orders_on_step_remap(db: Session, model_name: str, old_to_new: dict):
    """Mantiene sincronizados logs, fotos, incidencias, estaciones y supervisor_steps al renumerar pasos de un modelo."""
    changed = {k: v for k, v in (old_to_new or {}).items() if k != v}
    if not changed:
        return
    clean_name = model_name.strip().upper()
    orders = db.query(QCOrder).filter(QCOrder.model_name == clean_name).all()
    if not orders:
        return
    order_ids = [o.order_id for o in orders]
    old_keys = list(changed.keys())

    # Cargar en memoria antes de reasignar para evitar colisiones intermedias entre números intercambiados
    for log_item in db.query(QCStepLog).filter(QCStepLog.order_id.in_(order_ids), QCStepLog.step_number.in_(old_keys)).all():
        log_item.step_number = changed[log_item.step_number]

    for issue_item in db.query(QCIssue).filter(QCIssue.order_id.in_(order_ids), QCIssue.step_number.in_(old_keys)).all():
        issue_item.step_number = changed[issue_item.step_number]

    for ov_item in db.query(QCStepStationOverride).filter(QCStepStationOverride.order_id.in_(order_ids), QCStepStationOverride.step_number.in_(old_keys)).all():
        ov_item.step_number = changed[ov_item.step_number]

    for ord_item in orders:
        if ord_item.supervisor_steps:
            ord_item.supervisor_steps = _remap_step_csv(ord_item.supervisor_steps, changed)

    for st_assign in db.query(QCStationAssignment).filter(QCStationAssignment.order_id.in_(order_ids)).all():
        if st_assign.step_numbers:
            remapped_csv = _remap_step_csv(st_assign.step_numbers, changed)
            st_assign.step_numbers = remapped_csv
            nums = [int(x) for x in remapped_csv.split(",") if x.strip().isdigit()]
        else:
            nums = [changed.get(n, n) for n in range(st_assign.start_step, st_assign.end_step + 1)]
        if nums:
            st_assign.start_step = min(nums)
            st_assign.end_step = max(nums)

# Inicialización de base de datos en startup
def canonical_resequence_model(
    db: Session,
    model_name: str,
    priority_step_id: Optional[int] = None,
    priority_direction: Optional[str] = None,
    ordered_ids: Optional[List[int]] = None,
    sync_orders: bool = False,
) -> List[QCChecklistItem]:
    """
    Garantiza que la secuencia de pasos de un modelo sea estrictamente canónica y ordenada (Ley de Tesler):
    1. Pasos de Pre-ensamblado (is_pre_assembly=True, is_cleaning=False) ordenados de 1 a P.
    2. Pasos de Ensamblaje físico (is_pre_assembly=False, is_cleaning=False) ordenados de P+1 a K.
    3. Pasos de Limpieza y Empaque final (is_cleaning=True) ordenados y numerados de K+1 a Total.
    4. Cero duplicados, cero huecos y partición estricta sin saltos numéricos en interfaz ni estaciones.
    """
    clean_name = model_name.strip().upper()
    items = db.query(QCChecklistItem).filter(
        QCChecklistItem.model_name == clean_name
    ).all()
    if not items:
        return []

    old_numbers = {it.id: it.step_number for it in items}
    rank_map = {sid: idx for idx, sid in enumerate(ordered_ids)} if ordered_ids else {}

    def _sort_key(it: QCChecklistItem):
        block = (1 if it.is_cleaning else 0, 0 if it.is_pre_assembly else 1)
        if rank_map:
            custom_key = (0, rank_map[it.id]) if it.id in rank_map else (1, it.step_number)
            return (*block, *custom_key, it.id)
        tie = 0
        if priority_step_id is not None and it.id == priority_step_id:
            tie = -1 if priority_direction == "BEFORE" else 1
        return (*block, it.step_number, tie, it.id)

    items.sort(key=_sort_key)

    old_to_new = {}
    for idx, it in enumerate(items, start=1):
        prev_num = old_numbers.get(it.id, idx)
        if prev_num != idx:
            old_to_new[prev_num] = idx
        if it.step_number != idx:
            it.step_number = idx

    if sync_orders and old_to_new:
        sync_orders_on_step_remap(db, clean_name, old_to_new)

    db.commit()
    return items

def auto_heal_checklist_sequence(db: Optional[Session] = None):
    """
    Auto-healing para sanear y garantizar la secuencia canónica de todos los modelos:
    1. Corrige flags is_cleaning erróneamente asignados a pasos de ensamble.
    2. Normaliza todos los modelos para que Ensamblaje sea 1..N y Limpieza N+1..Total.
    """
    own_session = False
    if db is None:
        db = SessionLocal()
        own_session = True
    try:
        # Corregir pasos de ensamble que fueron forzados erróneamente como limpieza
        db.execute(text("""
            UPDATE qc_checklist_items
            SET is_cleaning = FALSE
            WHERE is_cleaning = TRUE
              AND (
                  LOWER(operation) LIKE '%(ensamblaje)%'
                  OR LOWER(operation) LIKE '%retirar película de tapa frontal%'
                  OR LOWER(operation) LIKE '%retirar pelicula de tapa frontal%'
                  OR model_name IN ('ALL IN ONE', 'ENSAMBLAJE')
              );
        """))
        # Sanear registros con falsos placeholders de foto como 'Sin foto'
        db.execute(text("""
            UPDATE qc_step_logs
            SET photo_url = NULL
            WHERE photo_url IS NOT NULL
              AND LOWER(TRIM(photo_url)) IN ('sin foto', 'none', 'null', 'undefined', '');
        """))
        db.commit()

        # Resecuenciar canónicamente todos los modelos existentes
        models = db.query(QCModel).all()
        for m in models:
            canonical_resequence_model(db, m.name)

        # Sincronizar estaciones de limpieza de órdenes existentes para que coincidan con los pasos de limpieza del modelo
        orders = db.query(QCOrder).all()
        for ord_item in orders:
            model_clean_steps = [
                s.step_number for s in db.query(QCChecklistItem).filter(
                    QCChecklistItem.model_name == ord_item.model_name,
                    QCChecklistItem.is_cleaning == True
                ).order_by(QCChecklistItem.step_number.asc()).all()
            ]
            if model_clean_steps:
                clean_asgns = db.query(QCStationAssignment).filter(
                    QCStationAssignment.order_id == ord_item.order_id,
                    QCStationAssignment.is_cleaning_station == True
                ).order_by(QCStationAssignment.station_number.asc()).all()
                if clean_asgns:
                    final_clean = clean_asgns[-1]
                    clean_str = ",".join(str(n) for n in model_clean_steps)
                    if not final_clean.step_numbers or final_clean.start_step != min(model_clean_steps):
                        final_clean.step_numbers = clean_str
                        final_clean.start_step = min(model_clean_steps)
                        final_clean.end_step = max(model_clean_steps)
                        db.commit()

        print("[DB Auto-Healing] Checklists de todos los modelos resecuenciados canónicamente (Ensamblaje 1..N, Limpieza N+1..M).")
    except Exception as e:
        db.rollback()
        print(f"[DB Auto-Healing Warning] No se pudo resecuenciar modelos: {e}")
    finally:
        if own_session and db:
            db.close()

def reorder_ezent_checklist(db: Optional[Session] = None):
    """Reordena el paso 55 de EZENT a la posición 47 (bloque estético previo al cierre y empaque)"""
    own_session = False
    if db is None:
        db = SessionLocal()
        own_session = True
    try:
        step55 = db.query(QCChecklistItem).filter(
            QCChecklistItem.model_name == "EZENT",
            QCChecklistItem.step_number == 55
        ).first()
        if step55 and "tapa" in (step55.operation or "").lower():
            # Asignar temporalmente 999
            step55.step_number = 999
            db.commit()

            # Desplazar 47..54 hacia 48..55 en orden descendente
            steps_to_shift = db.query(QCChecklistItem).filter(
                QCChecklistItem.model_name == "EZENT",
                QCChecklistItem.step_number >= 47,
                QCChecklistItem.step_number <= 54
            ).order_by(QCChecklistItem.step_number.desc()).all()

            for s in steps_to_shift:
                s.step_number += 1
            db.commit()

            # Asignar paso 999 a 47
            step55.step_number = 47
            step55.is_cleaning = True
            db.commit()
            print("[DB Migration] Checklist de EZENT reordenado: Paso de tapa interna reubicado a #47 exitosamente.")
    except Exception as e:
        db.rollback()
        print(f"[DB Migration Warning] Error reordenando checklist de EZENT: {e}")
    finally:
        if own_session and db:
            db.close()

def add_pre_assembly_steps_to_ezent(db: Optional[Session] = None):
    """
    Añade la estación de pre-ensamblado (5 pasos: MemTest, Instalar SO, OCCT, Drivers, Temperatura)
    al inicio de la secuencia de EZENT (CYBERTEL) y EZENT de forma idempotente y canónica.
    """
    own_session = False
    if db is None:
        db = SessionLocal()
        own_session = True
    try:
        target_models = ["EZENT (CYBERTEL)", "EZENT"]
        for target_model in target_models:
            count = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == target_model).count()
            if count == 0:
                continue

            # Verificar si ya tiene el paso de MemTest (idempotente)
            existing_memtest = db.query(QCChecklistItem).filter(
                QCChecklistItem.model_name == target_model,
                func.lower(QCChecklistItem.operation).like("%memtest%")
            ).first()
            if existing_memtest:
                continue

            # Desplazar todos los pasos existentes 5 posiciones hacia adelante en orden descendente
            existing_steps = db.query(QCChecklistItem).filter(
                QCChecklistItem.model_name == target_model
            ).order_by(QCChecklistItem.step_number.desc()).all()

            for s in existing_steps:
                s.step_number += 5
            db.flush()

            # Insertar los 5 nuevos pasos de Pre-ensamblado
            pre_assembly_steps = [
                (
                    1,
                    "Prueba de Memoria RAM (MemTest)",
                    "Realizar prueba de diagnóstico y estrés a los módulos de memoria RAM con MemTest en banco de pruebas para verificar integridad y ausencia de errores de direccionamiento.",
                    "Fotografía clara de la pantalla de MemTest mostrando la prueba finalizada con 0 errores (Pass complete, no errors)."
                ),
                (
                    2,
                    "Instalación de Sistema Operativo",
                    "Realizar la instalación limpia del Sistema Operativo Windows 11 Pro desde la unidad de despliegue en el almacenamiento principal (SSD / NVMe).",
                    "Fotografía de la pantalla de bienvenida o primer inicio en el escritorio de Windows 11 Pro con el asistente completado."
                ),
                (
                    3,
                    "Prueba de Estrés y Rendimiento (OCCT)",
                    "Ejecutar la herramienta OCCT para someter a prueba de carga y estabilidad la CPU, memoria y componentes principales bajo estrés continuo.",
                    "Fotografía de la pantalla del software OCCT mostrando la prueba de estabilidad completada sin caídas de voltaje ni errores detectados."
                ),
                (
                    4,
                    "Instalación y Verificación de Drivers",
                    "Instalar la totalidad de controladores oficiales (Chipset, Gráficos, Red LAN/Wi-Fi, Audio) y comprobar su correcto reconocimiento.",
                    "Fotografía de la ventana del Administrador de Dispositivos con todos los componentes reconocidos sin símbolos de advertencia amarillos ni dispositivos desconocidos."
                ),
                (
                    5,
                    "Verificación de Temperatura bajo Carga",
                    "Monitorear las temperaturas operativas de CPU y componentes bajo carga de trabajo para validar el correcto anclaje térmico del disipador y ventilación.",
                    "Fotografía del software de telemetría térmica (HWMonitor / OCCT / CoreTemp) con temperaturas estables dentro del rango operativo normal (< 75°C - 80°C bajo carga)."
                )
            ]

            for step_num, op, desc, qc in pre_assembly_steps:
                db.add(QCChecklistItem(
                    model_name=target_model,
                    step_number=step_num,
                    operation=op,
                    description=desc,
                    qc_criteria=qc,
                    media_url="",
                    media_type="image",
                    is_cleaning=False,
                    is_pre_assembly=True
                ))
            db.commit()

            canonical_resequence_model(db, target_model)
            print(f"[DB Migration] Pre-ensamblado (5 pasos) agregado exitosamente a {target_model}.")
    except Exception as e:
        db.rollback()
        print(f"[DB Migration Warning] Error agregando pre-ensamblado a EZENT: {e}")
    finally:
        if own_session and db:
            db.close()

def move_ezent_serigrafiado_first(db: Optional[Session] = None):
    """
    Migración one-shot idempotente: en EZENT (CYBERTEL) (orden de 63 PCs), si los últimos pasos de limpieza
    son las verificaciones de serigrafiado, los mueve al inicio del bloque de limpieza y remapea logs/órdenes.
    """
    own_session = False
    if db is None:
        db = SessionLocal()
        own_session = True
    try:
        for target_model in ("EZENT (CYBERTEL)", "EZENT"):
            cleaning_items = db.query(QCChecklistItem).filter(
                QCChecklistItem.model_name == target_model,
                QCChecklistItem.is_cleaning == True
            ).order_by(QCChecklistItem.step_number.asc(), QCChecklistItem.id.asc()).all()

            serigrafiado_items = [it for it in cleaning_items if "serigrafiado" in (it.operation or "").lower()]
            other_cleaning_items = [it for it in cleaning_items if "serigrafiado" not in (it.operation or "").lower()]

            if serigrafiado_items and other_cleaning_items and cleaning_items[-len(serigrafiado_items):] == serigrafiado_items:
                ordered_cleaning_ids = [it.id for it in (serigrafiado_items + other_cleaning_items)]
                canonical_resequence_model(db, target_model, ordered_ids=ordered_cleaning_ids, sync_orders=True)
                print(f"[DB Migration] Pasos de serigrafiado movidos al inicio de limpieza en {target_model} con remapeo de logs/órdenes.")
    except Exception as e:
        db.rollback()
        print(f"[DB Migration Warning] Error reordenando limpieza de EZENT (CYBERTEL): {e}")
    finally:
        if own_session and db:
            db.close()

# Inicialización de base de datos en startup
@app.on_event("startup")
def startup_db_init():
    print("[DB] Verificando tablas y sembrando datos iniciales...")
    for attempt in range(1, 11):
        db_session = None
        try:
            Base.metadata.create_all(bind=engine)
            auto_migrate_schema()
            db_session = SessionLocal()
            seed_database(db_session)
            auto_heal_checklist_sequence(db_session)
            reorder_ezent_checklist(db_session)
            add_pre_assembly_steps_to_ezent(db_session)
            move_ezent_serigrafiado_first(db_session)
            print(f"[DB] Base de datos y orden inicial sembrada correctamente.")
            break
        except Exception as e:
            print(f"[DB Warning] Intento {attempt}/10 falló: {e}")
            time.sleep(1)
        finally:
            if db_session:
                db_session.close()

# Router de API
api_router = APIRouter()

@api_router.get("/health")
def health_check():
    return {"status": "ok", "timestamp": to_utc_iso(datetime.utcnow()), "service": "QC-KENYA-API"}

# =============================================
# AUTH ENDPOINTS
# =============================================
@api_router.post("/auth/register", response_model=TokenResponse)
def register_user(req: AuthRegister, db: Session = Depends(get_db)):
    """Vincular email y contraseña a un usuario EXISTENTE."""
    # Verificar que el usuario existe
    user = db.query(QCUser).filter(QCUser.id == req.user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="No se encontró un técnico con ese ID. El administrador debe crear el usuario primero.")
    
    if not user.is_active:
        raise HTTPException(status_code=400, detail="Este usuario está desactivado.")
    
    # Verificar que el email no esté ya en uso
    existing_email = db.query(QCUser).filter(QCUser.email == req.email).first()
    if existing_email and existing_email.id != req.user_id:
        raise HTTPException(status_code=400, detail="Este email ya está registrado por otro usuario.")
    
    # Verificar que el usuario no tenga ya credenciales
    if user.password_hash:
        raise HTTPException(status_code=400, detail="Este usuario ya tiene credenciales registradas. Use login.")
    
    # Registrar credenciales
    user.email = req.email.strip().lower()
    user.password_hash = hash_password(req.password)
    db.commit()
    db.refresh(user)
    
    # Generar token
    token = create_access_token({"sub": user.id, "role": user.role})
    return TokenResponse(
        access_token=token,
        user=QCUserSchema.model_validate(user)
    )

@api_router.post("/auth/login", response_model=TokenResponse)
def login_user(req: AuthLogin, db: Session = Depends(get_db)):
    """Autenticar usuario con email o ID y contraseña."""
    identifier = req.email.strip().lower()
    
    # 1. Buscar por email o por ID
    user = db.query(QCUser).filter(
        (func.lower(QCUser.email) == identifier) | 
        (func.lower(QCUser.id) == identifier)
    ).first()
    
    # 2. Si no se encuentra, buscar por coincidencia en nombre
    if not user:
        user = db.query(QCUser).filter(func.lower(QCUser.name).like(f"%{identifier}%")).first()
        
    if not user:
        print(f"[Auth Error] Usuario no encontrado para: '{identifier}'")
        raise HTTPException(status_code=401, detail="Usuario o correo electrónico no encontrado.")
    
    # 3. Auto-healing si no tiene contraseña en base de datos
    if not user.password_hash:
        print(f"[Auth Info] Auto-asignando credenciales para {user.id}")
        default_u = next((u for u in DEFAULT_USERS if u["id"] == user.id), None)
        if default_u and default_u.get("password"):
            user.password_hash = hash_password(default_u["password"])
            if not user.email and default_u.get("email"):
                user.email = default_u["email"].strip().lower()
            db.commit()
            db.refresh(user)
        else:
            raise HTTPException(status_code=401, detail="Este usuario aún no tiene contraseña configurada.")
    
    # 4. Verificar contraseña
    is_valid = verify_password(req.password, user.password_hash)
    if not is_valid:
        # Check fallback con password por defecto
        default_u = next((u for u in DEFAULT_USERS if u["id"] == user.id), None)
        if default_u and req.password == default_u.get("password"):
            # Sincronizar hash
            user.password_hash = hash_password(default_u["password"])
            db.commit()
            db.refresh(user)
            is_valid = True
            
    if not is_valid:
        print(f"[Auth Error] Contraseña incorrecta para usuario {user.id}")
        raise HTTPException(status_code=401, detail="Contraseña incorrecta.")
    
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Usuario desactivado. Contacte al administrador.")
    
    # Asegurar únicamente que el superusuario inicial ADM-01 conserve rol ADMIN
    if user.id == "ADM-01" and user.role != "ADMIN":
        user.role = "ADMIN"
        db.commit()
        db.refresh(user)
    
    token = create_access_token({"sub": user.id, "role": user.role})
    return TokenResponse(
        access_token=token,
        user=QCUserSchema.model_validate(user)
    )

@api_router.get("/auth/me", response_model=QCUserSchema)
def get_current_user_info(current_user: QCUser = Depends(require_auth), db: Session = Depends(get_db)):
    """Obtener información del usuario autenticado con auto-healing de roles."""
    if current_user.id == "ADM-01" and current_user.role != "ADMIN":
        current_user.role = "ADMIN"
        db.commit()
        db.refresh(current_user)
    return current_user

@api_router.get("/users", response_model=List[QCUserSchema])
def get_users(include_inactive: bool = False, db: Session = Depends(get_db)):
    query = db.query(QCUser)
    if not include_inactive:
        query = query.filter(QCUser.is_active == True)
    return query.order_by(QCUser.role, QCUser.name).all()

@api_router.post("/users", response_model=QCUserSchema)
def create_user(req: QCUserCreate, db: Session = Depends(get_db)):
    user_id = req.id.strip() if req.id else f"OP-{int(time.time()) % 10000:04d}"
    existing = db.query(QCUser).filter(QCUser.id == user_id).first()
    if existing:
        raise HTTPException(status_code=400, detail="El ID del usuario ya existe")
    
    avatar = req.avatar
    if not avatar:
        parts = req.name.strip().split()
        avatar = "".join([p[0].upper() for p in parts[:2]]) if parts else "OP"
        
    new_user = QCUser(
        id=user_id,
        name=req.name.strip(),
        role=req.role,
        avatar=avatar,
        is_active=True
    )
    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    return new_user

@api_router.put("/users/{user_id}", response_model=QCUserSchema)
def update_user(user_id: str, req: QCUserUpdate, db: Session = Depends(get_db)):
    user = db.query(QCUser).filter(QCUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")
    
    if req.name is not None:
        user.name = req.name.strip()
        # Actualizar en cascada en las asignaciones de estación activas
        db.query(QCStationAssignment).filter(QCStationAssignment.user_id == user_id).update({
            "user_name": user.name
        })
    if req.role is not None:
        user.role = req.role
    if req.avatar is not None:
        user.avatar = req.avatar
    elif req.name is not None:
        parts = req.name.strip().split()
        user.avatar = "".join([p[0].upper() for p in parts[:2]]) if parts else user.avatar
    if req.is_active is not None:
        user.is_active = req.is_active

    db.commit()
    db.refresh(user)
    return user

@api_router.delete("/users/{user_id}")
def delete_user(user_id: str, db: Session = Depends(get_db)):
    user = db.query(QCUser).filter(QCUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")
    
    # Si tiene asignaciones activas, se desactiva en vez de borrar físicamente
    active_assignments = db.query(QCStationAssignment).filter(QCStationAssignment.user_id == user_id).count()
    if active_assignments > 0:
        user.is_active = False
        db.commit()
        return {"message": f"Técnico {user.name} desactivado (conserva histórico)"}
    
    db.delete(user)
    db.commit()
    return {"message": f"Técnico {user.name} eliminado exitosamente"}

@api_router.get("/models")
def get_models(db: Session = Depends(get_db)):
    models = db.query(QCModel).all()
    results = []
    for m in models:
        step_count = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == m.name).count()
        results.append({
            "id": m.id,
            "name": m.name,
            "description": m.description,
            "step_count": step_count,
            "created_at": m.created_at
        })
    return results

@api_router.post("/models")
def create_model(data: dict, db: Session = Depends(get_db)):
    name = data.get("name", "").strip().upper()
    if not name:
        raise HTTPException(status_code=400, detail="El nombre del modelo es requerido")
    existing = db.query(QCModel).filter(QCModel.name == name).first()
    if existing:
        raise HTTPException(status_code=400, detail=f"El modelo '{name}' ya existe")
    
    new_model = QCModel(name=name, description=data.get("description", ""))
    db.add(new_model)
    db.commit()
    db.refresh(new_model)

    # Opciones de plantilla inicial de pasos
    init_template = data.get("template", "STANDARD")  # "STANDARD", "CLONE", "EMPTY"
    clone_from = data.get("clone_from")

    if init_template == "CLONE" and clone_from:
        source_items = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == clone_from).order_by(QCChecklistItem.step_number).all()
        for it in source_items:
            db.add(QCChecklistItem(
                model_name=name,
                step_number=it.step_number,
                operation=it.operation,
                description=it.description,
                qc_criteria=it.qc_criteria,
                media_url=it.media_url,
                media_type=it.media_type
            ))
        db.commit()
    elif init_template == "STANDARD":
        for num, op, desc, crit, media, mtype in PROWORK_52_STEPS:
            db.add(QCChecklistItem(
                model_name=name,
                step_number=num,
                operation=op,
                description=desc,
                qc_criteria=crit,
                media_url=media,
                media_type=mtype
            ))
        db.commit()

    step_count = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == name).count()
    return {
        "id": new_model.id,
        "name": new_model.name,
        "description": new_model.description,
        "step_count": step_count,
        "created_at": new_model.created_at
    }

@api_router.delete("/models/{model_name}")
def delete_model(model_name: str, db: Session = Depends(get_db)):
    model_name = model_name.strip().upper()
    existing = db.query(QCModel).filter(QCModel.name == model_name).first()
    if not existing:
        raise HTTPException(status_code=404, detail=f"Modelo '{model_name}' no encontrado")
    
    # Verificar si está asociado a órdenes de producción
    orders_count = db.query(QCOrder).filter(QCOrder.model_name == model_name).count()
    if orders_count > 0:
        raise HTTPException(
            status_code=400,
            detail=f"No se puede eliminar el modelo '{model_name}' porque está vinculado a {orders_count} orden(es) de producción"
        )
    
    # Eliminar pasos del checklist asociados y el modelo
    deleted_steps = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).delete()
    db.delete(existing)
    db.commit()
    return {
        "message": f"Modelo '{model_name}' eliminado exitosamente ({deleted_steps} pasos removidos)",
        "model_name": model_name
    }

@api_router.post("/models/{model_name}/populate-template")
def populate_model_template(model_name: str, data: dict = {}, db: Session = Depends(get_db)):
    """Rellena o complementa el checklist de un modelo con la plantilla estándar de 52 pasos o desde otro modelo"""
    model_name = model_name.strip().upper()
    model = db.query(QCModel).filter(QCModel.name == model_name).first()
    if not model:
        raise HTTPException(status_code=404, detail=f"Modelo '{model_name}' no encontrado")
    
    template_type = data.get("template", "STANDARD")  # "STANDARD" or "CLONE"
    clone_from = data.get("clone_from")
    mode = data.get("mode", "APPEND_MISSING")  # "REPLACE" or "APPEND_MISSING"

    if mode == "REPLACE":
        db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).delete()
        db.commit()

    existing_steps = {it.step_number for it in db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).all()}
    added_count = 0

    if template_type == "CLONE" and clone_from:
        source_items = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == clone_from).order_by(QCChecklistItem.step_number).all()
        for it in source_items:
            if mode == "APPEND_MISSING" and it.step_number in existing_steps:
                continue
            db.add(QCChecklistItem(
                model_name=model_name,
                step_number=it.step_number,
                operation=it.operation,
                description=it.description,
                qc_criteria=it.qc_criteria,
                media_url=it.media_url,
                media_type=it.media_type,
                is_cleaning=bool(it.is_cleaning)
            ))
            existing_steps.add(it.step_number)
            added_count += 1
    else:
        for num, op, desc, crit, media, mtype in PROWORK_52_STEPS:
            if mode == "APPEND_MISSING" and num in existing_steps:
                continue
            is_clean = num in (12, 13, 14, 43, 52) or any(k in (op + " " + desc).lower() for k in ["limpieza", "película", "pelicula", "microfibra"])
            db.add(QCChecklistItem(
                model_name=model_name,
                step_number=num,
                operation=op,
                description=desc,
                qc_criteria=crit,
                media_url=media,
                media_type=mtype,
                is_cleaning=is_clean
            ))
            existing_steps.add(num)
            added_count += 1

    db.commit()
    total_steps = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).count()
    return {
        "message": f"Se agregaron {added_count} pasos al modelo '{model_name}' (Total: {total_steps} pasos)",
        "added_count": added_count,
        "total_steps": total_steps
    }

@api_router.post("/models/{model_name}/resequence")
def resequence_model_steps(model_name: str, db: Session = Depends(get_db)):
    """Renumbra y particiona todos los pasos: Ensamblaje (1..N) y Limpieza (N+1..Total) sin huecos (Ley de Tesler)"""
    clean_name = model_name.strip().upper()
    items = canonical_resequence_model(db, clean_name)
    if not items:
        return {"message": f"El modelo '{clean_name}' no tiene pasos registrados", "updated_count": 0, "total_steps": 0}

    return {
        "message": f"Secuencia reordenada consecutivamente (1 a {len(items)}). Ensamblaje primero (1..N) y Limpieza al final (N+1..{len(items)}).",
        "updated_count": len(items),
        "total_steps": len(items)
    }

@api_router.get("/models/{model_name}/diagnostics")
def get_model_diagnostics(model_name: str, db: Session = Depends(get_db)):
    """Diagnóstico de integridad del checklist: pasos faltantes en la secuencia y cobertura de fases críticas de calidad"""
    model_name = model_name.strip().upper()
    items = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).order_by(QCChecklistItem.step_number).all()
    
    step_numbers = [it.step_number for it in items]
    step_set = set(step_numbers)
    max_step = max(step_numbers) if step_numbers else 0
    total_steps = len(items)

    missing_in_sequence = []
    if max_step > 0:
        for i in range(1, max_step + 1):
            if i not in step_set:
                missing_in_sequence.append(i)

    duplicates = []
    seen = set()
    for s in step_numbers:
        if s in seen and s not in duplicates:
            duplicates.append(s)
        seen.add(s)

    all_text = " ".join([f"{it.operation} {it.description or ''} {it.qc_criteria}" for it in items]).lower()
    
    has_cleaning = any(k in all_text for k in ["limpieza", "limpiar", "microfibra", "polvo", "aspirar"])
    has_intermediate_cleaning = any(k in all_text for k in ["limpieza intermedia", "limpieza de componentes", "limpieza y bios"])
    has_final_cleaning = any(k in all_text for k in ["limpieza final", "limpieza y embalaje", "embalaje final"])
    has_bios = any(k in all_text for k in ["bios", "uefi", "boot", "arranque"])
    has_os = any(k in all_text for k in ["sistema operativo", "windows", "so ", "drivers"])
    has_stress_tests = any(k in all_text for k in ["test", "temperatura", "prueba de", "bench", "estrés"])
    has_packaging = any(k in all_text for k in ["embalaje", "empaque", "caja", "sellado", "rotulado"])

    recommendations = []
    if total_steps == 0:
        recommendations.append("El modelo no tiene pasos registrados. Puedes autocompletarlo con la plantilla estándar de 52 pasos.")
    else:
        if missing_in_sequence:
            rec_seq = ', '.join(map(str, missing_in_sequence[:8])) + ('...' if len(missing_in_sequence) > 8 else '')
            recommendations.append(f"Hay {len(missing_in_sequence)} hueco(s) en la numeración (Faltan: {rec_seq}). Usa 'Re-secuenciar' o 'Rellenar Faltantes'.")
        if duplicates:
            recommendations.append(f"Hay números de paso duplicados ({', '.join(map(str, duplicates))}).")
        if not has_cleaning:
            recommendations.append("Atención de Calidad: No se encontraron pasos de limpieza (la línea exige al menos 1 estación de limpieza para el lote).")
        if not has_bios:
            recommendations.append("Sugerencia: Falta paso de configuración y actualización de BIOS.")
        if not has_os:
            recommendations.append("Sugerencia: Falta paso de instalación de Sistema Operativo y drivers.")
        if total_steps < 52:
            recommendations.append(f"El catálogo maestro SekaiTech tiene 52 pasos ({52 - total_steps} pasos disponibles para incorporar).")

    return {
        "model_name": model_name,
        "total_steps": total_steps,
        "max_step": max_step,
        "missing_in_sequence": missing_in_sequence,
        "duplicates": duplicates,
        "has_cleaning": has_cleaning,
        "has_intermediate_cleaning": has_intermediate_cleaning,
        "has_final_cleaning": has_final_cleaning,
        "has_bios": has_bios,
        "has_os": has_os,
        "has_stress_tests": has_stress_tests,
        "has_packaging": has_packaging,
        "recommendations": recommendations,
        "is_healthy": len(missing_in_sequence) == 0 and len(duplicates) == 0 and total_steps > 0
    }

def infer_step_is_pre_assembly(operation: str, description: str, qc_criteria: str) -> bool:
    """Infiere si un paso pertenece al módulo técnico de Pre-ensamblado (MemTest, SO, OCCT, Drivers, Temp)"""
    combined = f"{(operation or '').lower()} {(description or '').lower()} {(qc_criteria or '').lower()}"
    return any(k in combined for k in [
        "memtest", "instalar so", "instalación de sistema operativo",
        "occt", "temperatura bajo carga", "pre-ensambl", "pre ensambl"
    ]) or "instalación y verificación de drivers" in combined

def infer_step_is_cleaning(operation: str, description: str, qc_criteria: str) -> bool:
    """Infiere automáticamente si un paso pertenece al bloque de limpieza QC o empaque (Ley de Tesler)"""
    combined = f"{(operation or '').lower()} {(description or '').lower()} {(qc_criteria or '').lower()}"
    is_hardware = any(k in combined for k in [
        "bomba", "cooler", "disipador", "socket", "cpu", "procesador", "ram", "memoria",
        "placa madre", "motherboard", "tarjeta de video", "tarjeta gráfica", "tarjeta grafica",
        "tarjeta wi-fi", "tarjeta wifi", "gpu", "nvme", "disco", "ssd", "hdd",
        "fuente de poder", "conectar cable", "bios", "uefi", "windows", "driver", "sistema operativo",
        "ventilación interna", "ventilacion interna", "ventiladores"
    ])
    if is_hardware and not any(k in combined for k in ["limpieza de rejillas", "rejillas de ventilación", "rejillas de ventilacion"]):
        return False
    return any(k in combined for k in [
        "limpieza", "limpiar", "microfibra", "alcohol isoprop", "soplado", "polvo",
        "aire comprimido", "película", "pelicula", "adhesivo de transporte", "sello de seguridad",
        "sellos qc", "embalaje", "empaque", "caja del case", "tapa frontal", "tapa interna",
        "tapa de la parte interna", "placa e/s", "bolsa", "tecnopor", "caja principal",
        "armar caja", "incluir en la caja", "almohadilla", "espuma", "antenas", "manual",
        "quitar stiker", "quitar adeciv", "quitar adhesiv", "rejillas de ventilación",
        "rejillas de ventilacion", "manchas y huellas", "manchas", "huellas", "carcasa trasera",
        "base y brazo", "cable de poder", "teclado y mouse", "cámara web y parlantes"
    ])

@api_router.get("/models/{model_name}/checklist", response_model=List[ChecklistItemSchema])
def get_model_checklist(model_name: str, db: Session = Depends(get_db)):
    items = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).order_by(QCChecklistItem.step_number).all()
    return items

@api_router.post("/models/{model_name}/checklist")
def save_checklist_item(model_name: str, item: ChecklistItemSchema, db: Session = Depends(get_db)):
    clean_name = model_name.strip().upper()
    # Respetar la clasificación explícita del usuario sin sobrescrituras forzadas
    if item.is_pre_assembly is not None:
        pre_val = bool(item.is_pre_assembly)
    else:
        pre_val = infer_step_is_pre_assembly(item.operation, item.description, item.qc_criteria)

    if item.is_cleaning is not None:
        clean_val = bool(item.is_cleaning)
    else:
        clean_val = infer_step_is_cleaning(item.operation, item.description, item.qc_criteria)

    if pre_val:
        clean_val = False

    target_item = None
    old_step_number = None
    if item.id:
        existing = db.query(QCChecklistItem).filter(QCChecklistItem.id == item.id).first()
        if existing:
            old_step_number = existing.step_number
            existing.step_number = item.step_number
            existing.operation = item.operation
            existing.description = item.description
            existing.qc_criteria = item.qc_criteria
            existing.media_url = item.media_url
            existing.media_type = item.media_type
            existing.is_cleaning = clean_val
            existing.is_pre_assembly = pre_val
            target_item = existing

    if not target_item:
        step_num = item.step_number if item.step_number and item.step_number > 0 else 9999
        target_item = QCChecklistItem(
            model_name=clean_name,
            step_number=step_num,
            operation=item.operation,
            description=item.description,
            qc_criteria=item.qc_criteria,
            media_url=item.media_url,
            media_type=item.media_type,
            is_cleaning=clean_val,
            is_pre_assembly=pre_val
        )
        db.add(target_item)

    db.commit()
    db.refresh(target_item)

    # Priorizar posición deseada por el admin al insertar/mover y sincronizar órdenes activas
    priority_dir = "BEFORE" if (old_step_number is None or item.step_number <= old_step_number) else "AFTER"
    canonical_resequence_model(
        db,
        clean_name,
        priority_step_id=target_item.id,
        priority_direction=priority_dir,
        sync_orders=True,
    )
    db.refresh(target_item)
    return target_item

@api_router.post("/models/{model_name}/checklist/reorder", response_model=List[ChecklistItemSchema])
def reorder_checklist_items(model_name: str, payload: ChecklistReorderRequest, db: Session = Depends(get_db)):
    """Reordena pasos de un modelo respetando módulos canónicos y remapeando logs/órdenes vinculadas."""
    clean_name = model_name.strip().upper()
    if not payload.ordered_ids:
        return db.query(QCChecklistItem).filter(QCChecklistItem.model_name == clean_name).order_by(QCChecklistItem.step_number.asc()).all()
    items = canonical_resequence_model(
        db,
        clean_name,
        ordered_ids=payload.ordered_ids,
        sync_orders=True,
    )
    return items

@api_router.post("/models/{model_name}/checklist/{step_id}/set-category", response_model=ChecklistItemSchema)
def set_step_category(model_name: str, step_id: int, category: str = Query("ASSEMBLY", description="PRE_ASSEMBLY, ASSEMBLY, or CLEANING"), db: Session = Depends(get_db)):
    clean_name = model_name.strip().upper()
    item = db.query(QCChecklistItem).filter(QCChecklistItem.id == step_id, QCChecklistItem.model_name == clean_name).first()
    if not item:
        raise HTTPException(status_code=404, detail="Paso no encontrado")
    
    cat_upper = category.upper()
    if cat_upper == "PRE_ASSEMBLY":
        item.is_pre_assembly = True
        item.is_cleaning = False
    elif cat_upper == "CLEANING":
        item.is_pre_assembly = False
        item.is_cleaning = True
    else:  # ASSEMBLY
        item.is_pre_assembly = False
        item.is_cleaning = False

    db.commit()
    canonical_resequence_model(db, clean_name, sync_orders=True)
    db.refresh(item)
    return item

@api_router.delete("/models/{model_name}/checklist/{step_id}")
def delete_checklist_item(model_name: str, step_id: int, db: Session = Depends(get_db)):
    clean_name = model_name.strip().upper()
    item = db.query(QCChecklistItem).filter(QCChecklistItem.id == step_id, QCChecklistItem.model_name == clean_name).first()
    if not item:
        raise HTTPException(status_code=404, detail="Paso no encontrado")
    deleted_num = item.step_number
    db.delete(item)
    db.commit()
    canonical_resequence_model(db, clean_name, sync_orders=True)
    return {"message": f"Paso #{deleted_num} eliminado y secuencia renumerada canónicamente"}

@api_router.post("/models/{model_name}/checklist/{step_id}/toggle-cleaning")
def toggle_step_cleaning(model_name: str, step_id: int, db: Session = Depends(get_db)):
    """Cambia directamente el estado is_cleaning (Limpieza vs Ensamblaje) y reordena canónicamente"""
    clean_name = model_name.strip().upper()
    item = db.query(QCChecklistItem).filter(QCChecklistItem.id == step_id, QCChecklistItem.model_name == clean_name).first()
    if not item:
        raise HTTPException(status_code=404, detail="Paso no encontrado")
    item.is_cleaning = not bool(item.is_cleaning)
    db.commit()
    canonical_resequence_model(db, clean_name, sync_orders=True)
    db.refresh(item)
    return {
        "message": f"Paso #{item.step_number} marcado como {'LIMPIEZA' if item.is_cleaning else 'ENSAMBLAJE'}",
        "is_cleaning": item.is_cleaning,
        "step_number": item.step_number
    }

@api_router.post("/models/{model_name}/classify-cleaning")
def classify_cleaning_steps(model_name: str, db: Session = Depends(get_db)):
    """Auto-clasifica exclusivamente pasos de estética final, limpieza y empaque"""
    model_name = model_name.strip().upper()
    items = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).all()
    if not items:
        raise HTTPException(status_code=404, detail=f"No hay pasos para el modelo '{model_name}'")
    
    updated_count = 0
    for it in items:
        should_clean = infer_step_is_cleaning(it.operation, it.description, it.qc_criteria)
        if bool(it.is_cleaning) != should_clean:
            it.is_cleaning = should_clean
            updated_count += 1
            
    db.commit()
    return {
        "message": f"Se clasificaron los pasos de limpieza del modelo {model_name} ({updated_count} actualizados)",
        "updated": updated_count
    }

@api_router.delete("/models/{model_name}/checklist")
def delete_all_model_checklist(model_name: str, db: Session = Depends(get_db)):
    """Elimina todos los pasos configurados en el checklist de un modelo"""
    count = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).count()
    if count == 0:
        return {"message": f"El modelo {model_name} no tenía pasos registrados", "deleted_count": 0}
    
    db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).delete()
    db.commit()
    return {
        "message": f"Se eliminaron los {count} pasos del checklist para el modelo {model_name}",
        "deleted_count": count
    }

@api_router.get("/checklist/template")
def download_checklist_template(model_name: Optional[str] = None, category: str = "ALL"):
    """Descarga la plantilla Excel oficial (.xlsx) para importar pasos por sección o completa"""
    cat_upper = (category or "ALL").upper()
    template_bytes = generate_checklist_template(model_name or "", category=cat_upper)
    prefix = (
        "Plantilla_Importacion_Limpieza" if cat_upper == "CLEANING"
        else "Plantilla_Importacion_Ensamblaje" if cat_upper == "ASSEMBLY"
        else "Plantilla_Importacion_Checklist"
    )
    filename = f"{prefix}_{model_name.upper() if model_name else 'QC_KENYA'}.xlsx"
    return Response(
        content=template_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

@api_router.get("/models/{model_name}/template")
def download_model_checklist_template(model_name: str, category: str = "ALL"):
    """Alias para descargar la plantilla con el nombre del modelo preconfigurado"""
    return download_checklist_template(model_name=model_name, category=category)

@api_router.get("/models/{model_name}/export-excel")
def export_model_excel(model_name: str, category: str = "ALL", db: Session = Depends(get_db)):
    items = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).order_by(QCChecklistItem.step_number).all()
    items_data = [
        {
            "step_number": it.step_number,
            "operation": it.operation,
            "description": it.description,
            "qc_criteria": it.qc_criteria,
            "media_url": it.media_url,
            "is_cleaning": bool(it.is_cleaning)
        }
        for it in items
    ]
    cat_upper = (category or "ALL").upper()
    excel_bytes = generate_checklist_excel(model_name, items_data, category=cat_upper)
    prefix = (
        "Checklist_Limpieza_QC_KENYA" if cat_upper == "CLEANING"
        else "Checklist_Ensamblaje_QC_KENYA" if cat_upper == "ASSEMBLY"
        else "Checklist_QC_KENYA"
    )
    filename = f"{prefix}_{model_name}.xlsx"
    return Response(
        content=excel_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

@api_router.post("/models/{model_name}/import-excel")
async def import_model_excel(
    model_name: str,
    category: str = Query("ALL", description="ALL, ASSEMBLY, or CLEANING"),
    mode: str = Query("REPLACE_SECTION", description="REPLACE_SECTION or APPEND"),
    file: UploadFile = File(...),
    db: Session = Depends(get_db)
):
    content = await file.read()
    cat_upper = (category or "ALL").upper()
    parsed_items = parse_checklist_excel(content, target_category=cat_upper)
    
    if not parsed_items:
        raise HTTPException(
            status_code=400,
            detail="No se encontraron filas de pasos válidas en el archivo. Verifique que contenga columnas 'Operacion' y 'Criterio_Control_Calidad', o utilice la Plantilla Oficial descargable."
        )
    
    if cat_upper == "CLEANING":
        # Apartado de limpieza: No tocar pasos de ensamblaje
        if mode != "APPEND":
            db.query(QCChecklistItem).filter(
                QCChecklistItem.model_name == model_name,
                QCChecklistItem.is_cleaning == True
            ).delete()
            db.flush()
        
        # Encontrar paso de inicio después de los pasos de ensamblaje existentes
        existing_assembly = db.query(QCChecklistItem).filter(
            QCChecklistItem.model_name == model_name,
            QCChecklistItem.is_cleaning == False
        ).all()
        max_assembly_step = max((s.step_number for s in existing_assembly), default=0)
        
        for idx, it in enumerate(parsed_items, start=1):
            db.add(QCChecklistItem(
                model_name=model_name,
                step_number=max_assembly_step + idx,
                operation=it["operation"],
                description=it.get("description", ""),
                qc_criteria=it["qc_criteria"],
                media_url=it.get("media_url", ""),
                media_type=it.get("media_type", "image"),
                is_cleaning=True
            ))
        db.commit()
        return {
            "message": f"Se importaron {len(parsed_items)} pasos de limpieza exitosamente en el apartado de Limpieza para el modelo {model_name}",
            "count": len(parsed_items),
            "category": "CLEANING"
        }

    elif cat_upper == "ASSEMBLY":
        # Apartado de ensamblaje: No tocar pasos de limpieza existentes
        if mode != "APPEND":
            db.query(QCChecklistItem).filter(
                QCChecklistItem.model_name == model_name,
                QCChecklistItem.is_cleaning == False
            ).delete()
            db.flush()
        
        # Guardar pasos de limpieza existentes para reubicarlos al final de la secuencia
        existing_cleaning = db.query(QCChecklistItem).filter(
            QCChecklistItem.model_name == model_name,
            QCChecklistItem.is_cleaning == True
        ).order_by(QCChecklistItem.step_number).all()

        # Insertar pasos de ensamblaje correlativos (1, 2, 3...)
        for idx, it in enumerate(parsed_items, start=1):
            db.add(QCChecklistItem(
                model_name=model_name,
                step_number=idx,
                operation=it["operation"],
                description=it.get("description", ""),
                qc_criteria=it["qc_criteria"],
                media_url=it.get("media_url", ""),
                media_type=it.get("media_type", "image"),
                is_cleaning=False
            ))
        db.flush()

        # Re-secuenciar pasos de limpieza al final
        total_assembly = len(parsed_items)
        for c_idx, clean_step in enumerate(existing_cleaning, start=1):
            clean_step.step_number = total_assembly + c_idx

        db.commit()
        return {
            "message": f"Se importaron {len(parsed_items)} pasos de ensamblaje exitosamente en el apartado de Ensamblaje para el modelo {model_name}",
            "count": len(parsed_items),
            "category": "ASSEMBLY"
        }

    else:
        # Importación completa de todo el modelo (reemplazo general)
        db.query(QCChecklistItem).filter(QCChecklistItem.model_name == model_name).delete()
        for idx, it in enumerate(parsed_items, start=1):
            is_clean_auto = bool(it.get("is_cleaning", False)) or infer_step_is_cleaning(it["operation"], it.get("description", ""), it.get("qc_criteria", ""))
            db.add(QCChecklistItem(
                model_name=model_name,
                step_number=idx,
                operation=it["operation"],
                description=it.get("description", ""),
                qc_criteria=it["qc_criteria"],
                media_url=it.get("media_url", ""),
                media_type=it.get("media_type", "image"),
                is_cleaning=is_clean_auto
            ))
        db.commit()
        return {
            "message": f"Se importaron {len(parsed_items)} pasos correctamente para el modelo {model_name}",
            "count": len(parsed_items),
            "category": "ALL"
        }

def resolve_order(db: Session, raw_order_id: Optional[str]) -> Optional[QCOrder]:
    """
    Busca una orden de trabajo de forma tolerante y canónica (Ley de Tesler).
    Maneja:
    1. Coincidencia exacta
    2. Reemplazo de '+' como espacios (form-urlencoded)
    3. Normalización de espacios múltiples repetidos
    """
    if not raw_order_id:
        return None
    raw = str(raw_order_id).strip()
    if not raw:
        return None

    # 1. Coincidencia exacta
    exact = db.query(QCOrder).filter(QCOrder.order_id == raw).first()
    if exact:
        return exact

    # 2. Deshacer '+' de form-urlencoded (ej: 'OCAM-2026-1443-13-0+++++---2' -> 'OCAM-2026-1443-13-0     ---2')
    plus_replaced = raw.replace("+", " ")
    with_spaces = db.query(QCOrder).filter(QCOrder.order_id == plus_replaced).first()
    if with_spaces:
        return with_spaces

    # 3. Comparación canónica normalizando espacios múltiples
    clean_target = re.sub(r"\s+", " ", plus_replaced).strip().upper()
    all_orders = db.query(QCOrder).all()
    for o in all_orders:
        o_clean = re.sub(r"\s+", " ", o.order_id.replace("+", " ")).strip().upper()
        if o_clean == clean_target:
            return o

    return None

@api_router.get("/orders")
def list_orders(user_id: Optional[str] = None, db: Session = Depends(get_db)):
    q = db.query(QCOrder)
    if user_id:
        req_u = db.query(QCUser).filter(QCUser.id == user_id).first()
        if req_u and req_u.role != "ADMIN":
            assigned_st_orders = [
                sa[0] for sa in db.query(QCStationAssignment.order_id).filter(
                    (QCStationAssignment.user_id == user_id) | (QCStationAssignment.secondary_user_id == user_id)
                ).distinct().all()
            ]
            # Coincidencia como supervisor asignado (soporta ID único o lista separada por comas)
            sup_filter = (
                (QCOrder.supervisor_id == user_id) |
                (QCOrder.supervisor_id.like(f"{user_id},%")) |
                (QCOrder.supervisor_id.like(f"%, {user_id}%")) |
                (QCOrder.supervisor_id.like(f"%,{user_id}%"))
            )
            if req_u.role == "SUPERVISOR":
                # Si el usuario tiene rol SUPERVISOR, también tiene acceso a órdenes sin supervisor asignado
                sup_filter = sup_filter | (QCOrder.supervisor_id.is_(None)) | (QCOrder.supervisor_id == "")

            q = q.filter(sup_filter | (QCOrder.order_id.in_(assigned_st_orders)))

    orders = q.order_by(QCOrder.created_at.desc()).all()
    results = []
    for o in orders:
        total = o.total_units
        passed = db.query(QCPCUnit).filter(QCPCUnit.order_id == o.order_id, QCPCUnit.overall_status == "PASSED").count()
        in_progress = db.query(QCPCUnit).filter(QCPCUnit.order_id == o.order_id, QCPCUnit.overall_status == "IN_PROGRESS").count()
        failed = db.query(QCPCUnit).filter(QCPCUnit.order_id == o.order_id, QCPCUnit.overall_status == "FAILED").count()
        pending = total - passed - in_progress - failed
        
        results.append({
            "order_id": o.order_id,
            "model_name": o.model_name,
            "part_number": o.part_number,
            "total_units": total,
            "total_stations": o.total_stations,
            "status": o.status,
            "supervisor_id": o.supervisor_id,
            "supervisor_name": o.supervisor_name,
            "supervisor_steps": o.supervisor_steps,
            "created_at": o.created_at,
            "created_by": o.created_by,
            "stats": {
                "passed": passed,
                "in_progress": in_progress,
                "failed": failed,
                "pending": max(0, pending)
            }
        })
    return results

def normalize_supervisor_steps(steps_val) -> Optional[str]:
    """Ordena estrictamente de 1 a N los pasos de supervisión eliminando duplicados"""
    if not steps_val:
        return None
    if isinstance(steps_val, list):
        nums = sorted(set(int(x) for x in steps_val if str(x).strip().isdigit()))
        return ",".join(str(x) for x in nums) if nums else None
    if isinstance(steps_val, str):
        nums = sorted(set(int(x.strip()) for x in steps_val.split(",") if x.strip().isdigit()))
        return ",".join(str(x) for x in nums) if nums else None
    return None

@api_router.post("/orders")
def create_order(req: OrderCreateRequest, db: Session = Depends(get_db)):
    existing = db.query(QCOrder).filter(QCOrder.order_id == req.order_id).first()
    if existing:
        raise HTTPException(status_code=400, detail="El número de orden ya existe")

    steps = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == req.model_name).order_by(QCChecklistItem.step_number).all()
    total_steps = len(steps)
    if total_steps == 0:
        raise HTTPException(status_code=400, detail="El modelo seleccionado no tiene pasos configurados en su checklist")

    num_stations = len(req.stations)
    if num_stations < 1:
        raise HTTPException(status_code=400, detail="Debe asignar al menos 1 estación de trabajo")

    # Regla: Si el modelo tiene pasos de limpieza registrados, la línea debe incluir al menos 1 estación de limpieza
    model_clean_steps = db.query(QCChecklistItem).filter(
        QCChecklistItem.model_name == req.model_name,
        QCChecklistItem.is_cleaning == True
    ).count()

    cleaning_stations = [
        st for st in req.stations
        if st.is_cleaning_station or st.station_type == "CLEANING" or "limpieza" in (st.station_name or "").lower()
    ]
    if model_clean_steps > 0 and len(cleaning_stations) < 1:
        raise HTTPException(
            status_code=400,
            detail=f"Regla de Calidad: El modelo '{req.model_name}' contiene pasos de limpieza QC y requiere al menos 1 estación designada para Limpieza."
        )

    # Obtener nombre del supervisor o inspectores múltiples
    sup_id_str = req.supervisor_id
    sup_name = req.supervisor_name
    if req.supervisor_ids and len(req.supervisor_ids) > 0:
        sup_id_str = ", ".join(str(s).strip() for s in req.supervisor_ids if str(s).strip())
        if req.supervisor_names and len(req.supervisor_names) > 0:
            sup_name = ", ".join(str(n).strip() for n in req.supervisor_names if str(n).strip())
        else:
            sup_users = db.query(QCUser).filter(QCUser.id.in_(req.supervisor_ids)).all()
            name_map = {u.id: u.name for u in sup_users}
            sup_name = ", ".join(name_map.get(sid, sid) for sid in req.supervisor_ids)
    elif req.supervisor_id and not sup_name:
        sup_user = db.query(QCUser).filter(QCUser.id == req.supervisor_id).first()
        if sup_user:
            sup_name = sup_user.name

    sup_steps_str = normalize_supervisor_steps(req.supervisor_steps)

    order = QCOrder(
        order_id=req.order_id,
        model_name=req.model_name,
        part_number=req.part_number,
        total_units=req.total_units,
        total_stations=num_stations,
        status="IN_PROGRESS",
        supervisor_id=sup_id_str,
        supervisor_name=sup_name,
        supervisor_steps=sup_steps_str,
        created_by=req.created_by
    )
    db.add(order)
    db.commit()

    is_manual = req.assignment_mode == "MANUAL" or any(st.step_numbers or (st.start_step and st.end_step) for st in req.stations)
    if is_manual:
        # Asignación manual personalizada de pasos por estación
        for s_idx, st in enumerate(req.stations, start=1):
            step_nums_str = None
            s_start = st.start_step or 1
            s_end = st.end_step or 1

            if st.step_numbers:
                if isinstance(st.step_numbers, list):
                    clean_nums = sorted(list(set(int(x) for x in st.step_numbers if str(x).isdigit())))
                    step_nums_str = ",".join(str(x) for x in clean_nums)
                    if clean_nums:
                        s_start = min(clean_nums)
                        s_end = max(clean_nums)
                else:
                    step_nums_str = str(st.step_numbers).strip()
                    nums = [int(x.strip()) for x in step_nums_str.split(",") if x.strip().isdigit()]
                    if nums:
                        s_start = min(nums)
                        s_end = max(nums)
            elif st.start_step and st.end_step:
                step_nums_str = ",".join(str(n) for n in range(st.start_step, st.end_step + 1))

            is_clean = bool(st.is_cleaning_station or st.station_type == "CLEANING" or "limpieza" in (st.station_name or "").lower())
            s_type = st.station_type or ("CLEANING" if is_clean else "ASSEMBLY")

            db.add(QCStationAssignment(
                order_id=req.order_id,
                station_number=s_idx,
                station_name=st.station_name or f"Estación {s_idx}",
                user_id=st.user_id,
                user_name=st.user_name,
                secondary_user_id=st.secondary_user_id,
                secondary_user_name=st.secondary_user_name,
                start_step=s_start,
                end_step=s_end,
                step_numbers=step_nums_str,
                is_cleaning_station=is_clean,
                station_type=s_type
            ))
    else:
        # Asignación automática inteligente:
        # Separa los pasos de limpieza de los pasos de ensamblaje
        cleaning_steps = [
            s.step_number for s in steps
            if getattr(s, 'is_cleaning', False)
               or "limpieza" in (s.operation + " " + (s.description or "")).lower()
               or "limpiar" in (s.operation or "").lower()
               or "película" in (s.operation or "").lower()
               or "pelicula" in (s.operation or "").lower()
               or "microfibra" in (s.operation or "").lower()
               or s.step_number in (12, 13, 14, 43, 52)
        ]
        cleaning_steps = sorted(list(set(cleaning_steps)))
        assembly_steps = [s.step_number for s in steps if s.step_number not in cleaning_steps]
        assembly_steps = sorted(list(set(assembly_steps)))

        # Clasificar estaciones recibidas
        clean_sts = [st for st in req.stations if st.is_cleaning_station or st.station_type == "CLEANING" or "limpieza" in (st.station_name or "").lower()]
        asmb_sts = [st for st in req.stations if st not in clean_sts]

        # Si no quedaron estaciones de ensamblaje (caso extremo), usar las no-limpieza
        if not asmb_sts:
            asmb_sts = req.stations[:-2] if len(req.stations) > 2 else req.stations

        # Repartir assembly_steps ÚNICAMENTE entre asmb_sts (CERO pasos de limpieza a ensamble)
        station_step_map = {}
        if asmb_sts:
            base_count = len(assembly_steps) // len(asmb_sts)
            remainder = len(assembly_steps) % len(asmb_sts)
            cur = 0
            for i, st in enumerate(asmb_sts):
                cnt = base_count + (1 if i < remainder else 0)
                station_step_map[st.station_number] = assembly_steps[cur:cur + cnt]
                cur += cnt

        # Repartir cleaning_steps ÚNICAMENTE entre clean_sts
        if clean_sts:
            if len(clean_sts) == 2:
                mid_cutoff = len(cleaning_steps) // 2 or 1
                station_step_map[clean_sts[0].station_number] = cleaning_steps[:mid_cutoff]
                station_step_map[clean_sts[1].station_number] = cleaning_steps[mid_cutoff:]
            else:
                c_base = len(cleaning_steps) // len(clean_sts)
                c_rem = len(cleaning_steps) % len(clean_sts)
                c_cur = 0
                for i, st in enumerate(clean_sts):
                    cnt = c_base + (1 if i < c_rem else 0)
                    station_step_map[st.station_number] = cleaning_steps[c_cur:c_cur + cnt]
                    c_cur += cnt

        for s_idx, st in enumerate(req.stations, start=1):
            st_steps = station_step_map.get(st.station_number, [])
            step_nums_str = ",".join(str(n) for n in st_steps) if st_steps else None
            s_start = min(st_steps) if st_steps else 1
            s_end = max(st_steps) if st_steps else 1
            is_clean = bool(st.is_cleaning_station or st.station_type == "CLEANING" or "limpieza" in (st.station_name or "").lower())
            s_type = st.station_type or ("CLEANING" if is_clean else "ASSEMBLY")

            db.add(QCStationAssignment(
                order_id=req.order_id,
                station_number=s_idx,
                station_name=st.station_name or f"Estación {s_idx}",
                user_id=st.user_id,
                user_name=st.user_name,
                secondary_user_id=st.secondary_user_id,
                secondary_user_name=st.secondary_user_name,
                start_step=s_start,
                end_step=s_end,
                step_numbers=step_nums_str,
                is_cleaning_station=is_clean,
                station_type=s_type
            ))
    db.commit()

    for u_num in range(1, req.total_units + 1):
        db.add(QCPCUnit(
            order_id=req.order_id,
            unit_number=u_num,
            serial_number=f"KEN-{req.model_name[:3]}-{req.order_id[-4:]}-{u_num:03d}",
            current_station=1,
            overall_status="PENDING",
            current_step_progress=0
        ))
    db.commit()

    return {"message": "Orden y pipeline creados exitosamente", "order_id": req.order_id}

@api_router.put("/orders/{order_id}")
def update_order(order_id: str, req: OrderUpdateRequest, db: Session = Depends(get_db)):
    """Actualiza una orden existente (modelo, part_number, estado, total_units, supervisor asignado y estaciones)."""
    order = db.query(QCOrder).filter(QCOrder.order_id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")

    if req.model_name and req.model_name != order.model_name:
        mod = db.query(QCModel).filter(QCModel.name == req.model_name).first()
        if not mod:
            raise HTTPException(status_code=400, detail=f"El modelo '{req.model_name}' no existe")
        order.model_name = req.model_name

    if req.part_number is not None:
        order.part_number = req.part_number

    if req.status is not None:
        order.status = req.status

    if req.supervisor_ids is not None:
        if len(req.supervisor_ids) > 0:
            order.supervisor_id = ", ".join(str(s).strip() for s in req.supervisor_ids if str(s).strip())
            if req.supervisor_names and len(req.supervisor_names) > 0:
                order.supervisor_name = ", ".join(str(n).strip() for n in req.supervisor_names if str(n).strip())
            else:
                sup_users = db.query(QCUser).filter(QCUser.id.in_(req.supervisor_ids)).all()
                name_map = {u.id: u.name for u in sup_users}
                order.supervisor_name = ", ".join(name_map.get(sid, sid) for sid in req.supervisor_ids)
        else:
            order.supervisor_id = None
            order.supervisor_name = None
    elif req.supervisor_id is not None:
        order.supervisor_id = req.supervisor_id or None
        if req.supervisor_name:
            order.supervisor_name = req.supervisor_name
        elif req.supervisor_id:
            sup_u = db.query(QCUser).filter(QCUser.id == req.supervisor_id).first()
            if sup_u:
                order.supervisor_name = sup_u.name
        else:
            order.supervisor_name = None

    if req.supervisor_steps is not None:
        order.supervisor_steps = normalize_supervisor_steps(req.supervisor_steps)

    # Ajuste de unidades si se modificó total_units
    if req.total_units is not None and req.total_units > 0 and req.total_units != order.total_units:
        current_count = db.query(QCPCUnit).filter(QCPCUnit.order_id == order_id).count()
        if req.total_units > current_count:
            # Agregar nuevas PCs correlativas
            for u_num in range(current_count + 1, req.total_units + 1):
                db.add(QCPCUnit(
                    order_id=order_id,
                    unit_number=u_num,
                    serial_number=f"KEN-{order.model_name[:3]}-{order.order_id[-4:]}-{u_num:03d}",
                    current_station=1,
                    overall_status="PENDING",
                    current_step_progress=0
                ))
        elif req.total_units < current_count:
            # Eliminar unidades sobrantes sólo si están en PENDING y progreso 0
            excess_units = db.query(QCPCUnit).filter(
                QCPCUnit.order_id == order_id,
                QCPCUnit.unit_number > req.total_units,
                QCPCUnit.overall_status == "PENDING",
                QCPCUnit.current_step_progress == 0
            ).all()
            for eu in excess_units:
                db.delete(eu)
        order.total_units = req.total_units

    # Actualizar estaciones si se enviaron
    if req.stations:
        cleaning_stations = [
            st for st in req.stations
            if st.is_cleaning_station or st.station_type == "CLEANING" or "limpieza" in (st.station_name or "").lower()
        ]
        cleaning_count = len(cleaning_stations)

        # Consultar si el modelo tiene pasos de limpieza
        model_to_check = req.model_name or order.model_name
        model_clean_steps = db.query(QCChecklistItem).filter(
            QCChecklistItem.model_name == model_to_check,
            QCChecklistItem.is_cleaning == True
        ).count()

        if model_clean_steps > 0 and cleaning_count < 1:
            raise HTTPException(
                status_code=400,
                detail=f"Regla de Calidad: El modelo '{model_to_check}' contiene pasos de limpieza QC y requiere al menos 1 estación designada para Limpieza."
            )

        for st_in in req.stations:
            asgn = db.query(QCStationAssignment).filter(
                QCStationAssignment.order_id == order_id,
                QCStationAssignment.station_number == st_in.station_number
            ).first()
            if asgn:
                asgn.user_id = st_in.user_id
                asgn.user_name = st_in.user_name
                asgn.secondary_user_id = st_in.secondary_user_id
                asgn.secondary_user_name = st_in.secondary_user_name
                if st_in.station_name:
                    asgn.station_name = st_in.station_name
                if st_in.start_step is not None:
                    asgn.start_step = st_in.start_step
                if st_in.end_step is not None:
                    asgn.end_step = st_in.end_step
                if st_in.step_numbers is not None:
                    if isinstance(st_in.step_numbers, list):
                        nums = [int(x) for x in st_in.step_numbers if str(x).isdigit()]
                        asgn.step_numbers = ",".join(str(x) for x in sorted(nums))
                        if nums:
                            asgn.start_step = min(nums)
                            asgn.end_step = max(nums)
                    else:
                        asgn.step_numbers = str(st_in.step_numbers)
                asgn.is_cleaning_station = bool(st_in.is_cleaning_station or st_in.station_type == "CLEANING" or "limpieza" in (st_in.station_name or "").lower())
                asgn.station_type = st_in.station_type or ("CLEANING" if asgn.is_cleaning_station else "ASSEMBLY")
            else:
                step_nums_str = None
                calc_start = st_in.start_step or 1
                calc_end = st_in.end_step or 1
                if st_in.step_numbers:
                    if isinstance(st_in.step_numbers, list):
                        nums = [int(x) for x in st_in.step_numbers if str(x).isdigit()]
                        step_nums_str = ",".join(str(x) for x in sorted(nums))
                        if nums:
                            calc_start = min(nums)
                            calc_end = max(nums)
                    else:
                        step_nums_str = str(st_in.step_numbers)
                is_clean = bool(st_in.is_cleaning_station or st_in.station_type == "CLEANING" or "limpieza" in (st_in.station_name or "").lower())
                db.add(QCStationAssignment(
                    order_id=order_id,
                    station_number=st_in.station_number,
                    station_name=st_in.station_name or f"Estación {st_in.station_number}",
                    user_id=st_in.user_id,
                    user_name=st_in.user_name,
                    secondary_user_id=st_in.secondary_user_id,
                    secondary_user_name=st_in.secondary_user_name,
                    start_step=calc_start,
                    end_step=calc_end,
                    step_numbers=step_nums_str,
                    is_cleaning_station=is_clean,
                    station_type=st_in.station_type or ("CLEANING" if is_clean else "ASSEMBLY")
                ))

    db.commit()
    db.refresh(order)
    return {"message": "Orden actualizada exitosamente", "order_id": order.order_id}

@api_router.put("/orders/{order_id}/stations")
def update_order_stations(order_id: str, stations_data: List[StationAssignmentCreate], db: Session = Depends(get_db)):
    """Actualiza la configuración de estaciones, técnicos y asignación manual de pasos para una orden existente"""
    order = db.query(QCOrder).filter(QCOrder.order_id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    
    # Validar mínimo 1 estación de limpieza si el modelo contiene pasos de limpieza
    cleaning_stations = [
        st for st in stations_data
        if st.is_cleaning_station or st.station_type == "CLEANING" or "limpieza" in (st.station_name or "").lower()
    ]
    cleaning_count = len(cleaning_stations)

    model_clean_steps = db.query(QCChecklistItem).filter(
        QCChecklistItem.model_name == order.model_name,
        QCChecklistItem.is_cleaning == True
    ).count()

    if model_clean_steps > 0 and cleaning_count < 1:
        raise HTTPException(
            status_code=400,
            detail=f"Regla de Calidad: El modelo '{order.model_name}' contiene pasos de limpieza QC y requiere al menos 1 estación designada para Limpieza."
        )

    for st_in in stations_data:
        asgn = db.query(QCStationAssignment).filter(
            QCStationAssignment.order_id == order_id,
            QCStationAssignment.station_number == st_in.station_number
        ).first()
        if asgn:
            asgn.user_id = st_in.user_id
            asgn.user_name = st_in.user_name
            asgn.secondary_user_id = st_in.secondary_user_id
            asgn.secondary_user_name = st_in.secondary_user_name
            if st_in.station_name:
                asgn.station_name = st_in.station_name
            if st_in.start_step is not None:
                asgn.start_step = st_in.start_step
            if st_in.end_step is not None:
                asgn.end_step = st_in.end_step
            if st_in.step_numbers is not None:
                if isinstance(st_in.step_numbers, list):
                    asgn.step_numbers = ",".join(str(x) for x in sorted(st_in.step_numbers))
                else:
                    asgn.step_numbers = str(st_in.step_numbers)
            asgn.is_cleaning_station = bool(st_in.is_cleaning_station or st_in.station_type == "CLEANING" or "limpieza" in (st_in.station_name or "").lower())
            asgn.station_type = st_in.station_type or ("CLEANING" if asgn.is_cleaning_station else "ASSEMBLY")
    
    db.commit()
    return {"message": "Configuración de estaciones actualizada correctamente"}

@api_router.get("/orders/{order_id}")
def get_order_detail(order_id: str, db: Session = Depends(get_db)):
    order = resolve_order(db, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    real_order_id = order.order_id
    stations = db.query(QCStationAssignment).filter(QCStationAssignment.order_id == real_order_id).order_by(QCStationAssignment.station_number).all()
    for st in stations:
        u = db.query(QCUser).filter(QCUser.id == st.user_id).first()
        if u and u.name != st.user_name:
            st.user_name = u.name
            db.commit()
    units = db.query(QCPCUnit).filter(QCPCUnit.order_id == real_order_id).order_by(QCPCUnit.unit_number).all()
    return {"order": order, "stations": stations, "units": units}

@api_router.get("/orders/{order_id}/matrix")
def get_order_matrix(order_id: str, db: Session = Depends(get_db)):
    order = resolve_order(db, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    real_order_id = order.order_id
    
    stations = db.query(QCStationAssignment).filter(QCStationAssignment.order_id == real_order_id).order_by(QCStationAssignment.station_number).all()
    for st in stations:
        u = db.query(QCUser).filter(QCUser.id == st.user_id).first()
        if u and u.name != st.user_name:
            st.user_name = u.name
            db.commit()

    units = db.query(QCPCUnit).filter(QCPCUnit.order_id == real_order_id).order_by(QCPCUnit.unit_number).all()
    logs = db.query(QCStepLog).filter(QCStepLog.order_id == real_order_id).all()
    issues = db.query(QCIssue).filter(QCIssue.order_id == real_order_id).all()

    return {
        "order": {
            "order_id": order.order_id,
            "model_name": order.model_name,
            "part_number": order.part_number,
            "total_units": order.total_units,
            "total_stations": order.total_stations,
            "status": order.status,
            "supervisor_id": order.supervisor_id,
            "supervisor_name": order.supervisor_name,
            "supervisor_steps": order.supervisor_steps,
        },
        "stations": stations,
        "units": units,
        "logs_count": len(logs),
        "issues": issues
    }

@api_router.post("/orders/{order_id}/reset")
def reset_order(order_id: str, db: Session = Depends(get_db)):
    order = resolve_order(db, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    real_order_id = order.order_id
    
    # Limpiar logs e incidencias de esta orden
    db.query(QCStepLog).filter(QCStepLog.order_id == real_order_id).delete()
    db.query(QCIssue).filter(QCIssue.order_id == real_order_id).delete()
    
    # Reiniciar todas las unidades al estado inicial
    units = db.query(QCPCUnit).filter(QCPCUnit.order_id == real_order_id).all()
    for u in units:
        u.current_station = 1
        u.overall_status = "PENDING"
        u.current_step_progress = 0
        u.started_at = None
        u.completed_at = None
    
    order.status = "IN_PROGRESS"
    db.commit()
    return {"message": f"Orden {real_order_id} reiniciada por completo. {len(units)} PCs listas en Estación 1."}

@api_router.delete("/orders/{order_id}")
def delete_order(order_id: str, db: Session = Depends(get_db)):
    order = resolve_order(db, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    real_order_id = order.order_id
    
    db.query(QCStepLog).filter(QCStepLog.order_id == real_order_id).delete()
    db.query(QCIssue).filter(QCIssue.order_id == real_order_id).delete()
    db.query(QCStationAssignment).filter(QCStationAssignment.order_id == real_order_id).delete()
    db.query(QCPCUnit).filter(QCPCUnit.order_id == real_order_id).delete()
    db.delete(order)
    db.commit()
    return {"message": f"Orden {real_order_id} y todos sus registros han sido eliminados"}

@api_router.post("/orders/{order_id}/units")
def add_units_to_order(order_id: str, req: AddUnitsRequest, db: Session = Depends(get_db)):
    order = resolve_order(db, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    
    existing_units = db.query(QCPCUnit).filter(QCPCUnit.order_id == order_id).all()
    max_unit_num = max([u.unit_number for u in existing_units]) if existing_units else 0
    
    count = max(1, req.count)
    added_unit_numbers = []
    prefix = req.custom_prefix or f"KEN-{order.model_name[:3]}-{order.order_id[-4:]}"

    for i in range(1, count + 1):
        u_num = max_unit_num + i
        new_unit = QCPCUnit(
            order_id=order_id,
            unit_number=u_num,
            serial_number=f"{prefix}-{u_num:03d}",
            current_station=1,
            overall_status="PENDING",
            current_step_progress=0
        )
        db.add(new_unit)
        added_unit_numbers.append(u_num)
    
    db.commit()
    order.total_units = db.query(QCPCUnit).filter(QCPCUnit.order_id == order_id).count()
    db.commit()
    
    return {
        "message": f"Se agregaron {count} PC(s) a la orden {order_id} (PCs #{added_unit_numbers[0]} a #{added_unit_numbers[-1]})",
        "total_units": order.total_units
    }

@api_router.delete("/orders/{order_id}/units/{unit_number}")
def delete_unit_from_order(order_id: str, unit_number: int, db: Session = Depends(get_db)):
    order = db.query(QCOrder).filter(QCOrder.order_id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    
    unit = db.query(QCPCUnit).filter(QCPCUnit.order_id == order_id, QCPCUnit.unit_number == unit_number).first()
    if not unit:
        raise HTTPException(status_code=404, detail=f"PC #{unit_number} no encontrada en esta orden")
    
    db.query(QCStepLog).filter(QCStepLog.order_id == order_id, QCStepLog.unit_number == unit_number).delete()
    db.query(QCIssue).filter(QCIssue.order_id == order_id, QCIssue.unit_number == unit_number).delete()
    db.delete(unit)
    db.commit()
    
    order.total_units = db.query(QCPCUnit).filter(QCPCUnit.order_id == order_id).count()
    db.commit()
    return {"message": f"PC #{unit_number} eliminada de la orden {order_id}", "total_units": order.total_units}

@api_router.post("/orders/{order_id}/units/{unit_number}/reset")
def reset_single_unit(order_id: str, unit_number: int, db: Session = Depends(get_db)):
    order = resolve_order(db, order_id)
    real_order_id = order.order_id if order else order_id

    unit = db.query(QCPCUnit).filter(QCPCUnit.order_id == real_order_id, QCPCUnit.unit_number == unit_number).first()
    if not unit:
        raise HTTPException(status_code=404, detail=f"PC #{unit_number} no encontrada")
    
    db.query(QCStepLog).filter(QCStepLog.order_id == real_order_id, QCStepLog.unit_number == unit_number).delete()
    db.query(QCIssue).filter(QCIssue.order_id == real_order_id, QCIssue.unit_number == unit_number).delete()
    
    unit.current_station = 1
    unit.overall_status = "PENDING"
    unit.current_step_progress = 0
    unit.started_at = None
    unit.completed_at = None
    
    db.commit()
    return {"message": f"PC #{unit_number} reiniciada a Estación 1 con progreso en 0"}

@api_router.post("/orders/{order_id}/units/{unit_number}/resume")
async def resume_unit(order_id: str, unit_number: int, request: Request, db: Session = Depends(get_db)):
    """Subsanar fallas de una unidad y reincorporarla activamente al flujo de producción"""
    order = resolve_order(db, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    real_order_id = order.order_id

    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == real_order_id, 
        QCPCUnit.unit_number == unit_number
    ).first()
    if not unit:
        raise HTTPException(status_code=404, detail=f"PC #{unit_number} no encontrada")

    body = {}
    try:
        body = await request.json()
    except Exception:
        body = {}

    user_name = body.get("user_name") or "Control de Calidad"
    user_id = body.get("user_id") or "SUPERVISOR"
    notes = body.get("notes") or f"Falla subsanada. PC #{unit_number} reanudada en Estación {unit.current_station}."

    # Subsanar todas las fallas abiertas de esta unidad
    open_issues = db.query(QCIssue).filter(
        QCIssue.order_id == real_order_id,
        QCIssue.unit_number == unit_number,
        QCIssue.status == "OPEN"
    ).all()
    for iss in open_issues:
        iss.status = "RESOLVED"

    # Restaurar el estado de la unidad según su progreso real
    if unit.completed_at is not None or unit.current_station > order.total_stations:
        unit.overall_status = "PASSED"
    else:
        unit.overall_status = "IN_PROGRESS"

    # Registrar evento RESUME en la auditoría forense
    resume_log = QCStepLog(
        order_id=real_order_id,
        unit_number=unit_number,
        step_number=0,
        station_number=unit.current_station,
        user_id=user_id,
        user_name=user_name,
        status="RESUME",
        notes=notes,
        timestamp=datetime.utcnow()
    )
    db.add(resume_log)
    db.commit()

    return {
        "message": f"Falla subsanada exitosamente. PC #{unit_number} reanudada en Estación {unit.current_station}.",
        "unit_number": unit_number,
        "current_station": unit.current_station,
        "overall_status": unit.overall_status,
        "resolved_issues": len(open_issues)
    }

@api_router.post("/issues/{issue_id}/resolve")
async def resolve_issue(issue_id: int, request: Request, db: Session = Depends(get_db)):
    """Subsanar un reporte de falla individual y desbloquear la PC si ya no tiene fallas abiertas"""
    issue = db.query(QCIssue).filter(QCIssue.id == issue_id).first()
    if not issue:
        raise HTTPException(status_code=404, detail="Falla no encontrada")

    issue.status = "RESOLVED"
    db.flush()
    order = resolve_order(db, issue.order_id)
    real_order_id = order.order_id if order else issue.order_id

    remaining_open = db.query(QCIssue).filter(
        QCIssue.order_id == real_order_id,
        QCIssue.unit_number == issue.unit_number,
        QCIssue.status == "OPEN",
        QCIssue.id != issue_id
    ).count()

    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == real_order_id,
        QCPCUnit.unit_number == issue.unit_number
    ).first()

    if unit and remaining_open == 0 and unit.overall_status == "FAILED":
        if order and (unit.completed_at is not None or unit.current_station > order.total_stations):
            unit.overall_status = "PASSED"
        else:
            unit.overall_status = "IN_PROGRESS"

    body = {}
    try:
        body = await request.json()
    except Exception:
        body = {}

    user_name = body.get("user_name") or "Control de Calidad"
    user_id = body.get("user_id") or "SUPERVISOR"
    notes = body.get("notes") or f"Falla #{issue_id} ('{issue.issue_title}') subsanada."

    resume_log = QCStepLog(
        order_id=real_order_id,
        unit_number=issue.unit_number,
        step_number=issue.step_number or 0,
        station_number=issue.station_number,
        user_id=user_id,
        user_name=user_name,
        status="RESUME",
        notes=notes,
        timestamp=datetime.utcnow()
    )
    db.add(resume_log)
    db.commit()

    return {
        "message": f"Falla #{issue_id} subsanada exitosamente.",
        "issue_id": issue_id,
        "remaining_open_issues": remaining_open,
        "unit_overall_status": unit.overall_status if unit else None
    }

def get_station_effective_steps(
    db: Session, 
    order_id: str, 
    model_name: str, 
    station_number: int, 
    unit_number: Optional[int] = None
) -> List[int]:
    """
    Fuente única de verdad (Single Source of Truth) para calcular los pasos
    efectivos que una estación debe ejecutar y validar, garantizando concordancia
    al 100% entre lo que ve el operario en pantalla y lo que valida el backend al despachar.
    """
    all_model_steps = db.query(QCChecklistItem).filter(
        QCChecklistItem.model_name == model_name
    ).order_by(QCChecklistItem.step_number.asc()).all()
    
    valid_step_numbers = set()
    clean_step_numbers = set()
    for s in all_model_steps:
        valid_step_numbers.add(s.step_number)
        if getattr(s, "is_cleaning", False):
            clean_step_numbers.add(s.step_number)
            
    assignment = db.query(QCStationAssignment).filter(
        QCStationAssignment.order_id == order_id,
        QCStationAssignment.station_number == station_number
    ).first()
    
    if not assignment:
        return []

    assigned_step_numbers = set()
    if assignment.step_numbers:
        try:
            assigned_step_numbers = {
                int(x.strip()) for x in assignment.step_numbers.split(",") if x.strip().isdigit()
            }
        except Exception:
            assigned_step_numbers = set()
            
    if not assigned_step_numbers and assignment.start_step and assignment.end_step:
        raw_range = set(range(assignment.start_step, assignment.end_step + 1))
        if assignment.is_cleaning_station and clean_step_numbers:
            inter = raw_range & clean_step_numbers
            if inter:
                assigned_step_numbers = inter
            elif not any(s in raw_range for s in valid_step_numbers - clean_step_numbers):
                assigned_step_numbers = clean_step_numbers
            else:
                assigned_step_numbers = raw_range
        else:
            assigned_step_numbers = raw_range
    elif assignment.is_cleaning_station and clean_step_numbers and not assigned_step_numbers:
        assigned_step_numbers = clean_step_numbers

    station_own_steps = assigned_step_numbers & valid_step_numbers

    overrides = db.query(QCStepStationOverride).filter(QCStepStationOverride.order_id == order_id).all()
    active_overrides = [
        o for o in overrides 
        if o.unit_number is None or (unit_number is not None and o.unit_number == unit_number)
    ]
    out_steps = {o.step_number for o in active_overrides if o.from_station == station_number}
    in_steps = {o.step_number for o in active_overrides if o.target_station == station_number and o.step_number in valid_step_numbers}

    effective_steps = sorted(list((station_own_steps - out_steps) | in_steps))
    return effective_steps

@api_router.get("/operator/{user_id}/station")
def get_operator_workspace(
    user_id: str,
    order_id: Optional[str] = None,
    unit_number: Optional[int] = None,
    station_number: Optional[int] = None,
    db: Session = Depends(get_db)
):
    # Identificar al usuario que realiza la consulta
    requesting_user = db.query(QCUser).filter(QCUser.id == user_id).first()
    is_admin = requesting_user and requesting_user.role == "ADMIN"
    is_supervisor = requesting_user and requesting_user.role in ["SUPERVISOR", "ADMIN"]

    all_orders = db.query(QCOrder).order_by(QCOrder.created_at.desc()).all()
    available_orders_info = []
    for ord_item in all_orders:
        user_asgn = next((a for a in ord_item.stations if a.user_id == user_id or a.secondary_user_id == user_id), None)
        order_sup_ids = [s.strip() for s in (ord_item.supervisor_id or "").split(",") if s.strip()]
        is_order_sup = (user_id in order_sup_ids) or (is_supervisor and not order_sup_ids)

        can_access = (
            is_admin
            or is_order_sup
            or (user_asgn is not None)
        )
        if not can_access:
            continue

        available_orders_info.append({
            "order_id": ord_item.order_id,
            "model_name": ord_item.model_name,
            "total_units": ord_item.total_units,
            "status": ord_item.status,
            "is_assigned": user_asgn is not None or is_order_sup,
            "assigned_station": user_asgn.station_number if user_asgn else (0 if is_order_sup else 1),
            "assigned_station_name": user_asgn.station_name if user_asgn else ("Supervisión" if is_order_sup else "Estación 1"),
            "is_support": False
        })

    # Si el usuario es un operario común y no tiene ninguna orden asignada
    if not available_orders_info and not is_admin:
        return {
            "active": False,
            "message": f"Hola {requesting_user.name if requesting_user else user_id}, no tienes órdenes de trabajo asignadas en este momento."
        }

    # Determinar orden base: SOLO entre las órdenes a las que el usuario tiene acceso legítimo
    allowed_order_ids = {o["order_id"] for o in available_orders_info}
    target_order = None
    if order_id:
        resolved_cand = resolve_order(db, order_id)
        if resolved_cand:
            if resolved_cand.order_id in allowed_order_ids or is_admin:
                target_order = resolved_cand
            else:
                return {
                    "active": False,
                    "message": f"Hola {requesting_user.name if requesting_user else user_id}, no tienes tareas asignadas en la orden {resolved_cand.order_id}."
                }

    if not target_order:
        # Priorizar la primera orden asignada al usuario que esté en progreso
        first_in_prog = next((o["order_id"] for o in available_orders_info if o["status"] == "IN_PROGRESS"), None)
        if first_in_prog:
            target_order = db.query(QCOrder).filter(QCOrder.order_id == first_in_prog).first()
        elif available_orders_info:
            target_order = db.query(QCOrder).filter(QCOrder.order_id == available_orders_info[0]["order_id"]).first()
        elif is_admin:
            target_order = db.query(QCOrder).order_by(QCOrder.created_at.desc()).first()

    if not target_order:
        return {
            "active": False,
            "message": "No hay órdenes de trabajo disponibles para tu usuario."
        }

    # Identificar si la solicitud es para el Puesto de Supervisión (Estación 0)
    target_sup_ids = [s.strip() for s in (target_order.supervisor_id or "").split(",") if s.strip()] if target_order else []
    user_assignments = db.query(QCStationAssignment).filter(
        QCStationAssignment.order_id == target_order.order_id,
        (QCStationAssignment.user_id == user_id) | (QCStationAssignment.secondary_user_id == user_id)
    ).all() if target_order else []

    is_supervisor_role = (requesting_user and requesting_user.role in ["SUPERVISOR", "ADMIN"]) or (user_id in target_sup_ids)
    wants_supervisor_station = (station_number == 0) or (
        is_supervisor_role 
        and not user_assignments 
        and (station_number is None or station_number == 0)
    ) or (
        requesting_user and requesting_user.role in ["SUPERVISOR", "ADMIN"]
        and (station_number is None or station_number == 0)
    )

    # MODO SUPERVISIÓN EXCLUSIVO: Estación propia del Supervisor (Estación 0)
    if target_order and wants_supervisor_station:
        order = target_order
        all_stations = db.query(QCStationAssignment).filter(
            QCStationAssignment.order_id == order.order_id
        ).order_by(QCStationAssignment.station_number).all()

        step_to_station = {}
        for st in all_stations:
            st_steps = []
            if st.step_numbers:
                try:
                    st_steps = [int(x.strip()) for x in st.step_numbers.split(",") if x.strip().isdigit()]
                except Exception:
                    st_steps = []
            if not st_steps and st.start_step and st.end_step:
                st_steps = list(range(st.start_step, st.end_step + 1))
            for sn in st_steps:
                step_to_station[sn] = {
                    "station_number": st.station_number,
                    "station_name": st.station_name,
                    "is_cleaning_station": bool(st.is_cleaning_station)
                }

        all_steps_raw = db.query(QCChecklistItem).filter(
            QCChecklistItem.model_name == order.model_name
        ).order_by(QCChecklistItem.step_number, QCChecklistItem.id).all()
        unique_steps_map = {}
        for it in all_steps_raw:
            if it.step_number not in unique_steps_map:
                unique_steps_map[it.step_number] = it
        all_steps = [unique_steps_map[k] for k in sorted(unique_steps_map.keys())]

        sup_step_nums = []
        if order.supervisor_steps:
            try:
                sup_step_nums = [int(x.strip()) for x in order.supervisor_steps.split(",") if x.strip().isdigit()]
            except Exception:
                sup_step_nums = []

        # Si no hay pasos asignados específicamente, TODOS los pasos del modelo están a disposición de la estación de supervisión
        if not sup_step_nums:
            sup_step_nums = [s.step_number for s in all_steps]

        sup_step_nums_set = set(sup_step_nums)
        supervisor_station_steps = []
        for s in all_steps:
            if s.step_number in sup_step_nums_set:
                st_info = step_to_station.get(s.step_number, {"station_number": 0, "station_name": "Supervisión", "is_cleaning_station": False})
                supervisor_station_steps.append({
                    "id": s.id,
                    "model_name": s.model_name,
                    "step_number": s.step_number,
                    "operation": s.operation,
                    "description": s.description,
                    "qc_criteria": s.qc_criteria,
                    "media_url": s.media_url,
                    "media_type": s.media_type,
                    "is_delegated_in": False,
                    "station_number": 0,
                    "origin_station_number": st_info["station_number"],
                    "origin_station_name": st_info["station_name"],
                    "station_name": "Puesto de Supervisión & Calidad",
                    "is_cleaning_station": False,
                    "is_supervisor_step": True,
                    "assigned_technicians": [],
                    "primary_technician": requesting_user.name if requesting_user else (order.supervisor_name or "Supervisor")
                })

        all_order_units = db.query(QCPCUnit).filter(
            QCPCUnit.order_id == order.order_id
        ).order_by(QCPCUnit.unit_number).all()

        active_unit = None
        if unit_number is not None:
            active_unit = next((u for u in all_order_units if u.unit_number == unit_number), None)
        if not active_unit and all_order_units:
            # 1. Priorizar la PC que tenga actividad real más reciente registrada en QCStepLog
            latest_real_log = db.query(QCStepLog).filter(
                QCStepLog.order_id == order.order_id
            ).order_by(QCStepLog.id.desc()).first()
            if latest_real_log:
                active_unit = next((u for u in all_order_units if u.unit_number == latest_real_log.unit_number), None)

            # 2. Si no hay logs o no se encontró, buscar unidad con estado IN_PROGRESS
            if not active_unit:
                in_prog = next((u for u in all_order_units if u.overall_status == "IN_PROGRESS"), None)
                active_unit = in_prog if in_prog else all_order_units[0]

        completed_steps_ids = []
        completed_step_logs = []
        technician_step_numbers = []
        supervisor_step_numbers = []
        supervisor_step_logs = []
        if active_unit:
            step_ops = {s.step_number: s.operation for s in all_steps}
            logs = db.query(QCStepLog).filter(
                QCStepLog.order_id == order.order_id,
                QCStepLog.unit_number == active_unit.unit_number,
                QCStepLog.status == "PASS"
            ).order_by(QCStepLog.id.asc()).all()

            op_logs = [l for l in logs if not l.is_supervisor_verified]
            sup_logs = [l for l in logs if l.is_supervisor_verified]

            op_by_step = {}
            for l in op_logs:
                existing = op_by_step.get(l.step_number)
                if not existing or (l.photo_url and not existing.photo_url) or (l.id > existing.id and (not existing.photo_url or l.photo_url)):
                    op_by_step[l.step_number] = l
            deduped_op_logs = sorted(op_by_step.values(), key=lambda x: x.step_number)

            sup_by_step = {}
            for l in sup_logs:
                existing = sup_by_step.get(l.step_number)
                if not existing or (l.photo_url and not existing.photo_url) or (l.id > existing.id and (not existing.photo_url or l.photo_url)):
                    sup_by_step[l.step_number] = l
            deduped_sup_logs = sorted(sup_by_step.values(), key=lambda x: x.step_number)

            technician_step_numbers = [l.step_number for l in deduped_op_logs]
            supervisor_step_numbers = [l.step_number for l in deduped_sup_logs]
            completed_steps_ids = supervisor_step_numbers

            completed_step_logs = []
            for idx, l in enumerate(deduped_op_logs):
                prev_l = deduped_op_logs[idx - 1] if idx > 0 else None
                entry = compute_log_dict(l, prev_l, active_unit.started_at if active_unit else None)
                entry["operation"] = step_ops.get(l.step_number, f"Paso {l.step_number}")
                completed_step_logs.append(entry)

            supervisor_step_logs = []
            for idx, l in enumerate(deduped_sup_logs):
                prev_l = deduped_sup_logs[idx - 1] if idx > 0 else None
                entry = compute_log_dict(l, prev_l, active_unit.started_at if active_unit else None)
                entry["operation"] = step_ops.get(l.step_number, f"Paso {l.step_number}")
                supervisor_step_logs.append(entry)

        supervisor_audit = None
        if active_unit:
            import json
            aud = db.query(QCSupervisorAudit).filter(
                QCSupervisorAudit.order_id == order.order_id,
                QCSupervisorAudit.unit_number == active_unit.unit_number
            ).order_by(QCSupervisorAudit.created_at.desc()).first()
            if aud:
                checks = []
                if aud.checks_json:
                    try:
                        checks = json.loads(aud.checks_json)
                    except Exception:
                        checks = []
                supervisor_audit = {
                    "id": aud.id,
                    "order_id": aud.order_id,
                    "unit_number": aud.unit_number,
                    "supervisor_id": aud.supervisor_id,
                    "supervisor_name": aud.supervisor_name,
                    "status": aud.status,
                    "checks": checks,
                    "photo_url": aud.photo_url,
                    "notes": aud.notes or "",
                    "created_at": to_utc_iso(aud.created_at),
                    "peru_time": format_peru_time(aud.created_at),
                    "peru_date": format_peru_date(aud.created_at),
                    "peru_datetime": format_peru_datetime(aud.created_at)
                }

        virtual_assignment = {
            "id": 0,
            "order_id": order.order_id,
            "station_number": 0,
            "station_name": "Puesto de Supervisión & Control de Calidad",
            "user_id": requesting_user.id if requesting_user else user_id,
            "user_name": requesting_user.name if requesting_user else (order.supervisor_name or "Supervisor"),
            "start_step": supervisor_station_steps[0]["step_number"] if supervisor_station_steps else 1,
            "end_step": supervisor_station_steps[-1]["step_number"] if supervisor_station_steps else 1,
            "step_numbers": ",".join(str(s["step_number"]) for s in supervisor_station_steps),
            "is_cleaning_station": False,
            "is_supervisor_station": True
        }

        return {
            "active": True,
            "is_supervisor_mode": True,
            "assignment": virtual_assignment,
            "order": order,
            "supervisor_id": order.supervisor_id,
            "supervisor_name": order.supervisor_name,
            "available_orders": available_orders_info,
            "station_steps": supervisor_station_steps,
            "transferred_out_steps": [],
            "pending_prior_steps": [],
            "all_stations": all_stations,
            "active_unit": active_unit,
            "units_in_station": all_order_units,
            "completed_step_numbers": completed_steps_ids,
            "technician_step_numbers": technician_step_numbers,
            "supervisor_step_numbers": supervisor_step_numbers,
            "completed_step_logs": completed_step_logs,
            "supervisor_step_logs": supervisor_step_logs,
            "queue_units": [u for u in all_order_units if active_unit and u.unit_number != active_unit.unit_number],
            "completed_units": [u for u in all_order_units if u.overall_status == "PASSED"],
            "is_support_operator": False,
            "requesting_user": {
                "id": requesting_user.id if requesting_user else user_id,
                "name": requesting_user.name if requesting_user else (order.supervisor_name or "Supervisor"),
                "role": requesting_user.role if requesting_user else "SUPERVISOR"
            },
            "supervisor_audit": supervisor_audit,
            "user_assigned_stations": []
        }

    order = target_order
    assignment = None

    # Obtener todas las estaciones asignadas al usuario en esta orden
    user_assignments = db.query(QCStationAssignment).filter(
        QCStationAssignment.order_id == order.order_id,
        (QCStationAssignment.user_id == user_id) | (QCStationAssignment.secondary_user_id == user_id)
    ).order_by(QCStationAssignment.station_number.asc()).all()
    user_st_numbers = {a.station_number: a for a in user_assignments}

    # 1. Si el usuario solicitó explícitamente una estación válida
    if station_number is not None and station_number > 0:
        if station_number in user_st_numbers:
            assignment = user_st_numbers[station_number]
        elif is_admin:
            assignment = db.query(QCStationAssignment).filter(
                QCStationAssignment.order_id == order.order_id,
                QCStationAssignment.station_number == station_number
            ).first()

    # 2. Auto-Resolución Inteligente (Ley de Tesler):
    # Si no se pasó estación, pero sí se solicitó una unidad específica (unit_number),
    # verificar en qué estación está esa PC y si el usuario está asignado a ella.
    if not assignment and unit_number is not None and user_assignments:
        req_unit_obj = db.query(QCPCUnit).filter(
            QCPCUnit.order_id == order.order_id,
            QCPCUnit.unit_number == unit_number
        ).first()
        if req_unit_obj and req_unit_obj.current_station in user_st_numbers:
            assignment = user_st_numbers[req_unit_obj.current_station]

    # 3. Si aún no hay asignación y el usuario tiene múltiples estaciones:
    # Buscar cuál de sus estaciones tiene PCs pendientes de ensamblar
    if not assignment and user_assignments:
        st_with_work = db.query(QCPCUnit.current_station).filter(
            QCPCUnit.order_id == order.order_id,
            QCPCUnit.current_station.in_(list(user_st_numbers.keys())),
            QCPCUnit.overall_status.in_(["IN_PROGRESS", "PENDING"])
        ).order_by(QCPCUnit.current_station.asc()).first()
        if st_with_work and st_with_work[0] in user_st_numbers:
            assignment = user_st_numbers[st_with_work[0]]
        else:
            assignment = user_assignments[0]

    # 4. Fallback ÚNICAMENTE para administrador o supervisor auditor de esta orden
    order_sup_ids = [s.strip().upper() for s in (order.supervisor_id or "").split(",") if s.strip()]
    is_order_sup = is_admin or (is_supervisor and ((user_id or "").upper() in order_sup_ids or not order_sup_ids))
    if not assignment and is_order_sup:
        target_st = station_number or 1
        assignment = db.query(QCStationAssignment).filter(
            QCStationAssignment.order_id == order.order_id,
            QCStationAssignment.station_number == target_st
        ).first()
        if not assignment:
            assignment = db.query(QCStationAssignment).filter(
                QCStationAssignment.order_id == order.order_id
            ).first()

    if not assignment:
        return {
            "active": False,
            "message": f"Hola {requesting_user.name if requesting_user else user_id}, no tienes una estación de trabajo asignada en la orden {order.order_id}."
        }

    # Sincronizar nombre únicamente con el titular asignado a la estación (NUNCA pisar con el nombre de apoyo o supervisor)
    u_latest = db.query(QCUser).filter(QCUser.id == assignment.user_id).first()
    if u_latest and u_latest.id == assignment.user_id and u_latest.name != assignment.user_name:
        assignment.user_name = u_latest.name
        db.commit()
    
    # DEDUPLICAR all_steps por step_number para evitar duplicados en checklists importados o modificados
    all_steps_raw = db.query(QCChecklistItem).filter(QCChecklistItem.model_name == order.model_name).order_by(QCChecklistItem.step_number, QCChecklistItem.id).all()
    unique_steps_map = {}
    for it in all_steps_raw:
        if it.step_number not in unique_steps_map:
            unique_steps_map[it.step_number] = it
    all_steps = [unique_steps_map[k] for k in sorted(unique_steps_map.keys())]

    units_in_station = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == order.order_id,
        QCPCUnit.current_station == assignment.station_number,
        QCPCUnit.overall_status.in_(["PENDING", "IN_PROGRESS"])
    ).order_by(QCPCUnit.unit_number).all()

    # Selección de PC en estación física (operario):
    active_unit = None
    if unit_number is not None:
        cand_unit = db.query(QCPCUnit).filter(
            QCPCUnit.order_id == order.order_id,
            QCPCUnit.unit_number == unit_number
        ).first()
        if cand_unit:
            # Solo permitir si está en la estación actual o ya pasó (modo histórico)
            if cand_unit.current_station >= assignment.station_number:
                active_unit = cand_unit
            # Si cand_unit.current_station < assignment.station_number:
            # La PC aún se encuentra en una estación anterior, ¡ignorar y no seleccionarla como activa!

    if not active_unit and units_in_station:
        # 1. Priorizar la unidad de esta estación con actividad real más reciente registrada en QCStepLog
        station_unit_nums = [u.unit_number for u in units_in_station]
        latest_station_log = db.query(QCStepLog).filter(
            QCStepLog.order_id == order.order_id,
            QCStepLog.unit_number.in_(station_unit_nums)
        ).order_by(QCStepLog.id.desc()).first()
        if latest_station_log:
            active_unit = next((u for u in units_in_station if u.unit_number == latest_station_log.unit_number), None)

        # 2. Si no hay logs en las unidades de esta estación, buscar la primera con status IN_PROGRESS
        if not active_unit:
            in_prog = next((u for u in units_in_station if u.overall_status == "IN_PROGRESS"), None)
            active_unit = in_prog if in_prog else units_in_station[0]

    # Consultar reasignaciones / derivaciones de pasos para esta orden
    overrides = db.query(QCStepStationOverride).filter(QCStepStationOverride.order_id == order.order_id).all()
    active_overrides = [
        o for o in overrides 
        if o.unit_number is None or (active_unit and o.unit_number == active_unit.unit_number)
    ]
    out_step_map = {o.step_number: o for o in active_overrides if o.from_station == assignment.station_number}
    in_step_map = {o.step_number: o for o in active_overrides if o.target_station == assignment.station_number}

    # Determinar qué pasos pertenecen originalmente a esta estación de manera canónica
    effective_station_step_nums = set(
        get_station_effective_steps(
            db, 
            order.order_id, 
            order.model_name, 
            assignment.station_number, 
            active_unit.unit_number if active_unit else None
        )
    )

    all_stations = db.query(QCStationAssignment).filter(
        QCStationAssignment.order_id == order.order_id
    ).order_by(QCStationAssignment.station_number).all()

    # Mapeo de técnicos asignados a cada paso (soporte para 2 o más técnicos por estación o pasos compartidos)
    step_techs_map = {}
    for st in all_stations:
        st_steps = []
        if st.step_numbers:
            try:
                st_steps = [int(x.strip()) for x in st.step_numbers.split(",") if x.strip().isdigit()]
            except Exception:
                st_steps = []
        if not st_steps and st.start_step and st.end_step:
            st_steps = list(range(st.start_step, st.end_step + 1))
        
        for sn in st_steps:
            if sn not in step_techs_map:
                step_techs_map[sn] = []
            if st.user_id and st.user_name:
                if not any(t["id"] == st.user_id for t in step_techs_map[sn]):
                    step_techs_map[sn].append({
                        "id": st.user_id,
                        "name": st.user_name,
                        "station_number": st.station_number,
                        "station_name": st.station_name,
                        "is_secondary": False
                    })
            if st.secondary_user_id and st.secondary_user_name:
                if not any(t["id"] == st.secondary_user_id for t in step_techs_map[sn]):
                    step_techs_map[sn].append({
                        "id": st.secondary_user_id,
                        "name": st.secondary_user_name,
                        "station_number": st.station_number,
                        "station_name": st.station_name,
                        "is_secondary": True
                    })

    # Calcular la lista de pasos que esta estación debe ejecutar con DEDUPLICACIÓN ESTRICTA
    station_steps = []
    seen_station_step_nums = set()
    for s in all_steps:
        if s.step_number in seen_station_step_nums:
            continue

        assigned_techs = step_techs_map.get(s.step_number, [])
        if not assigned_techs:
            assigned_techs = []
            if assignment.user_name:
                assigned_techs.append({"id": assignment.user_id, "name": assignment.user_name, "station_number": assignment.station_number, "is_secondary": False})
            if assignment.secondary_user_name:
                assigned_techs.append({"id": assignment.secondary_user_id, "name": assignment.secondary_user_name, "station_number": assignment.station_number, "is_secondary": True})

        if s.step_number in in_step_map:
            # Paso recibido de otra estación
            o = in_step_map[s.step_number]
            station_steps.append({
                "id": s.id,
                "model_name": s.model_name,
                "step_number": s.step_number,
                "operation": s.operation,
                "description": s.description,
                "qc_criteria": s.qc_criteria,
                "media_url": s.media_url,
                "media_type": s.media_type,
                "is_delegated_in": True,
                "delegated_from_station": o.from_station,
                "delegated_reason": o.reason,
                "assigned_technicians": assigned_techs,
                "has_two_technicians": len(assigned_techs) >= 2,
                "primary_technician": assignment.user_name,
                "secondary_technician": assignment.secondary_user_name
            })
            seen_station_step_nums.add(s.step_number)
        elif s.step_number in effective_station_step_nums:
            # Paso propio de la estación
            station_steps.append({
                "id": s.id,
                "model_name": s.model_name,
                "step_number": s.step_number,
                "operation": s.operation,
                "description": s.description,
                "qc_criteria": s.qc_criteria,
                "media_url": s.media_url,
                "media_type": s.media_type,
                "is_delegated_in": False,
                "assigned_technicians": assigned_techs,
                "has_two_technicians": len(assigned_techs) >= 2,
                "primary_technician": assignment.user_name,
                "secondary_technician": assignment.secondary_user_name
            })
            seen_station_step_nums.add(s.step_number)

    # Pasos transferidos fuera de esta estación
    transferred_out_steps = []
    for s in all_steps:
        if s.step_number in out_step_map:
            o = out_step_map[s.step_number]
            transferred_out_steps.append({
                "step_number": s.step_number,
                "operation": s.operation,
                "target_station": o.target_station,
                "reason": o.reason,
                "transferred_by": o.transferred_by
            })

    completed_steps_ids = []
    completed_step_logs = []
    technician_step_numbers = []
    supervisor_step_numbers = []
    supervisor_step_logs = []
    pending_prior_steps = []
    if active_unit:
        # Consultar ítems del checklist para enriquecer logs con nombre de la operación
        step_ops = {s.step_number: s.operation for s in all_steps}

        logs = db.query(QCStepLog).filter(
            QCStepLog.order_id == order.order_id,
            QCStepLog.unit_number == active_unit.unit_number,
            QCStepLog.status == "PASS"
        ).order_by(QCStepLog.id.asc()).all()

        op_logs = [l for l in logs if not l.is_supervisor_verified]
        sup_logs = [l for l in logs if l.is_supervisor_verified]

        op_by_step = {}
        for l in op_logs:
            existing = op_by_step.get(l.step_number)
            if not existing or (l.photo_url and not existing.photo_url) or (l.id > existing.id and (not existing.photo_url or l.photo_url)):
                op_by_step[l.step_number] = l
        deduped_op_logs = sorted(op_by_step.values(), key=lambda x: x.step_number)

        sup_by_step = {}
        for l in sup_logs:
            existing = sup_by_step.get(l.step_number)
            if not existing or (l.photo_url and not existing.photo_url) or (l.id > existing.id and (not existing.photo_url or l.photo_url)):
                sup_by_step[l.step_number] = l
        deduped_sup_logs = sorted(sup_by_step.values(), key=lambda x: x.step_number)

        technician_step_numbers = [l.step_number for l in deduped_op_logs]
        supervisor_step_numbers = [l.step_number for l in deduped_sup_logs]

        # Para el TÉCNICO, sus pasos completados son ESTRICTAMENTE los del técnico:
        completed_steps_ids = technician_step_numbers
        completed_step_logs = []
        for idx, l in enumerate(deduped_op_logs):
            prev_l = deduped_op_logs[idx - 1] if idx > 0 else None
            entry = compute_log_dict(l, prev_l, active_unit.started_at if active_unit else None)
            entry["operation"] = step_ops.get(l.step_number, f"Paso {l.step_number}")
            completed_step_logs.append(entry)

        supervisor_step_logs = []
        for idx, l in enumerate(deduped_sup_logs):
            prev_l = deduped_sup_logs[idx - 1] if idx > 0 else None
            entry = compute_log_dict(l, prev_l, active_unit.started_at if active_unit else None)
            entry["operation"] = step_ops.get(l.step_number, f"Paso {l.step_number}")
            supervisor_step_logs.append(entry)

        # Identificar si hay pasos de estaciones previas que aún falten completar por técnicos
        # CONDICIÓN ESTRICTA: Solo calcular si la unidad está FÍSICAMENTE en esta estación actual
        # (si la unidad ya pasó la estación o no hay unidad activa, pending_prior_steps debe ser vacío)
        if active_unit and active_unit.current_station == assignment.station_number:
            # Extraer únicamente los números de pasos asignados a estaciones PREVIAS a esta
            prior_station_step_nums = set()
            for st in all_stations:
                if st.station_number < assignment.station_number:
                    prior_station_step_nums.update(
                        get_station_effective_steps(
                            db,
                            order.order_id,
                            order.model_name,
                            st.station_number,
                            active_unit.unit_number
                        )
                    )

            current_station_step_nums = {s["step_number"] for s in station_steps}
            seen_prior_step_nums = set()
            for s in all_steps:
                if (s.step_number in prior_station_step_nums
                    and s.step_number not in technician_step_numbers 
                    and s.step_number not in current_station_step_nums
                    and s.step_number not in seen_prior_step_nums):
                    pending_prior_steps.append(s)
                    seen_prior_step_nums.add(s.step_number)

    queue_units = [u for u in units_in_station if active_unit and u.unit_number != active_unit.unit_number]
    # Todas las unidades despachadas que ya pasaron por esta estación en orden correlativo
    completed_units = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == order.order_id,
        QCPCUnit.current_station > assignment.station_number
    ).order_by(QCPCUnit.unit_number.asc()).all()

    # Consultar último visto bueno de auditoría de supervisión para la unidad activa
    supervisor_audit = None
    if active_unit:
        import json
        aud = db.query(QCSupervisorAudit).filter(
            QCSupervisorAudit.order_id == order.order_id,
            QCSupervisorAudit.unit_number == active_unit.unit_number
        ).order_by(QCSupervisorAudit.created_at.desc()).first()
        if aud:
            checks = []
            if aud.checks_json:
                try:
                    checks = json.loads(aud.checks_json)
                except Exception:
                    checks = []
            supervisor_audit = {
                "id": aud.id,
                "order_id": aud.order_id,
                "unit_number": aud.unit_number,
                "supervisor_id": aud.supervisor_id,
                "supervisor_name": aud.supervisor_name,
                "status": aud.status,
                "checks": checks,
                "photo_url": aud.photo_url,
                "notes": aud.notes or "",
                "created_at": to_utc_iso(aud.created_at),
                "peru_time": format_peru_time(aud.created_at),
                "peru_date": format_peru_date(aud.created_at),
                "peru_datetime": format_peru_datetime(aud.created_at)
            }

    return {
        "active": True,
        "assignment": assignment,
        "order": order,
        "supervisor_id": order.supervisor_id,
        "supervisor_name": order.supervisor_name,
        "available_orders": available_orders_info,
        "station_steps": station_steps,
        "transferred_out_steps": transferred_out_steps,
        "pending_prior_steps": pending_prior_steps,
        "all_stations": all_stations,
        "active_unit": active_unit,
        "units_in_station": units_in_station,
        "completed_step_numbers": completed_steps_ids,
        "technician_step_numbers": technician_step_numbers,
        "supervisor_step_numbers": supervisor_step_numbers,
        "completed_step_logs": completed_step_logs,
        "supervisor_step_logs": supervisor_step_logs,
        "queue_units": queue_units,
        "completed_units": completed_units,
        "is_support_operator": False,
        "requesting_user": {
            "id": requesting_user.id if requesting_user else user_id,
            "name": requesting_user.name if requesting_user else user_id,
            "role": requesting_user.role if requesting_user else "OPERATOR"
        },
        "supervisor_audit": supervisor_audit,
        "user_assigned_stations": [
            {
                "station_number": a.station_number,
                "station_name": a.station_name,
                "is_cleaning_station": bool(a.is_cleaning_station)
            }
            for a in user_assignments
        ] if user_assignments else []
    }

@api_router.post("/supervisor/verify-step-photo")
def supervisor_verify_step_photo(req: SupervisorStepPhotoVerify, db: Session = Depends(get_db)):
    """El supervisor valida que un paso ya se cumplió tomando la foto de evidencia."""
    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == req.order_id,
        QCPCUnit.unit_number == req.unit_number
    ).first()
    if not unit:
        raise HTTPException(status_code=404, detail="Unidad de PC no encontrada")

    # Eliminar SOLO logs previos de supervisión para este paso, respetando intacto el registro del técnico
    db.query(QCStepLog).filter(
        QCStepLog.order_id == req.order_id,
        QCStepLog.unit_number == req.unit_number,
        QCStepLog.step_number == req.step_number,
        QCStepLog.status == "PASS",
        QCStepLog.is_supervisor_verified == True
    ).delete()

    supervisor_log = QCStepLog(
        order_id=req.order_id,
        unit_number=req.unit_number,
        step_number=req.step_number,
        station_number=req.station_number or unit.current_station,
        user_id=req.supervisor_id,
        user_name=f"{req.supervisor_name} (Supervisor)",
        status="PASS",
        photo_url=req.photo_url,
        is_supervisor_verified=True,
        notes=req.notes or "Cumplimiento verificado con foto por Supervisor de Calidad",
        timestamp=datetime.utcnow()
    )
    db.add(supervisor_log)

    if unit.overall_status == "PENDING":
        unit.overall_status = "IN_PROGRESS"
        unit.started_at = datetime.utcnow()

    db.commit()
    db.refresh(supervisor_log)

    clean_photo = sanitize_photo_url(supervisor_log.photo_url)
    return {
        "message": f"Paso {req.step_number} verificado con foto por el supervisor {req.supervisor_name}",
        "log": {
            "id": supervisor_log.id,
            "step_number": supervisor_log.step_number,
            "photo_url": clean_photo,
            "user_name": supervisor_log.user_name,
            "is_supervisor_verified": True,
            "timestamp": to_utc_iso(supervisor_log.timestamp),
            "peru_time": format_peru_time(supervisor_log.timestamp),
            "peru_date": format_peru_date(supervisor_log.timestamp),
            "peru_datetime": format_peru_datetime(supervisor_log.timestamp)
        }
    }

@api_router.post("/supervisor/approve-unit")
def approve_unit_supervisor(req: SupervisorAuditCreate, db: Session = Depends(get_db)):
    """Registrar Visto Bueno o Dictamen de Auditoría de Calidad por el Supervisor para una PC"""
    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == req.order_id,
        QCPCUnit.unit_number == req.unit_number
    ).first()
    if not unit:
        raise HTTPException(status_code=404, detail="Unidad de PC no encontrada")

    import json
    checks_str = json.dumps(req.checks or [])
    
    audit_record = QCSupervisorAudit(
        order_id=req.order_id,
        unit_number=req.unit_number,
        supervisor_id=req.supervisor_id,
        supervisor_name=req.supervisor_name,
        status=req.status or "APPROVED",
        checks_json=checks_str,
        photo_url=req.photo_url,
        notes=req.notes or ""
    )
    db.add(audit_record)

    # Registrar en logs de calidad oficiales
    audit_log = QCStepLog(
        order_id=req.order_id,
        unit_number=req.unit_number,
        step_number=999, # Código de Auditoría Oficial de Supervisión
        station_number=unit.current_station,
        user_id=req.supervisor_id,
        user_name=f"{req.supervisor_name} (Supervisor)",
        status="PASS" if req.status == "APPROVED" else "FAIL",
        photo_url=req.photo_url,
        is_supervisor_verified=True,
        notes=f"Auditoría Supervisor: {req.notes or 'Visto Bueno Conforme'}. Verificaciones: {', '.join(req.checks or [])}"
    )
    db.add(audit_log)

    if req.status == "REJECTED":
        unit.overall_status = "FAILED"
    elif req.status == "APPROVED" and unit.overall_status == "FAILED":
        unit.overall_status = "IN_PROGRESS"

    db.commit()
    db.refresh(audit_record)

    return {
        "message": f"✓ Visto Bueno registrado exitosamente para la PC #{req.unit_number} por {req.supervisor_name}",
        "audit": {
            "id": audit_record.id,
            "order_id": audit_record.order_id,
            "unit_number": audit_record.unit_number,
            "supervisor_id": audit_record.supervisor_id,
            "supervisor_name": audit_record.supervisor_name,
            "status": audit_record.status,
            "checks": req.checks or [],
            "photo_url": audit_record.photo_url,
            "notes": audit_record.notes,
            "created_at": to_utc_iso(audit_record.created_at),
            "peru_time": format_peru_time(audit_record.created_at),
            "peru_date": format_peru_date(audit_record.created_at),
            "peru_datetime": format_peru_datetime(audit_record.created_at)
        }
    }

@api_router.get("/supervisor/unit/{order_id}/{unit_number}/audit")
def get_unit_supervisor_audit(order_id: str, unit_number: int, db: Session = Depends(get_db)):
    """Consultar auditorías y visto bueno de supervisión para una PC específica"""
    audits = db.query(QCSupervisorAudit).filter(
        QCSupervisorAudit.order_id == order_id,
        QCSupervisorAudit.unit_number == unit_number
    ).order_by(QCSupervisorAudit.created_at.desc()).all()
    
    import json
    result = []
    for a in audits:
        checks = []
        if a.checks_json:
            try:
                checks = json.loads(a.checks_json)
            except Exception:
                checks = []
        result.append({
            "id": a.id,
            "order_id": a.order_id,
            "unit_number": a.unit_number,
            "supervisor_id": a.supervisor_id,
            "supervisor_name": a.supervisor_name,
            "status": a.status,
            "checks": checks,
            "photo_url": a.photo_url,
            "notes": a.notes,
            "created_at": to_utc_iso(a.created_at),
            "peru_time": format_peru_time(a.created_at),
            "peru_date": format_peru_date(a.created_at),
            "peru_datetime": format_peru_datetime(a.created_at)
        })
    return {"order_id": order_id, "unit_number": unit_number, "audits": result, "latest": result[0] if result else None}


@api_router.post("/operator/submit-step")
def submit_step_check(req: StepLogCreate, db: Session = Depends(get_db)):
    order = resolve_order(db, req.order_id)
    real_order_id = order.order_id if order else req.order_id

    req_user = db.query(QCUser).filter(QCUser.id == req.user_id).first()
    if req_user and req_user.role == "OPERATOR":
        # Validar que el operario esté asignado a esta estación en esta orden
        st_asgn = db.query(QCStationAssignment).filter(
            QCStationAssignment.order_id == real_order_id,
            QCStationAssignment.station_number == req.station_number,
            (QCStationAssignment.user_id == req.user_id) | (QCStationAssignment.secondary_user_id == req.user_id)
        ).first()
        if not st_asgn:
            # Comprobar si hay override/transferencia delegada para este paso
            has_override = db.query(QCStepStationOverride).filter(
                QCStepStationOverride.order_id == real_order_id,
                QCStepStationOverride.step_number == req.step_number,
                QCStepStationOverride.target_station == req.station_number
            ).first()
            if not has_override:
                raise HTTPException(status_code=403, detail="No estás asignado a esta estación de trabajo.")

    if req.status == "PASS":
        # Validación de evidencia fotográfica obligatoria (Norma QC)
        if not req.photo_url or not req.photo_url.strip():
            raise HTTPException(
                status_code=400,
                detail=f"No se puede aprobar el paso #{req.step_number} sin adjuntar la fotografía de evidencia obligatoria."
            )

        # Limpiar únicamente logs del TÉCNICO previos para este paso (respetando certificaciones del supervisor)
        db.query(QCStepLog).filter(
            QCStepLog.order_id == real_order_id,
            QCStepLog.unit_number == req.unit_number,
            QCStepLog.step_number == req.step_number,
            QCStepLog.status == "PASS",
            QCStepLog.is_supervisor_verified == False
        ).delete()

    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == real_order_id,
        QCPCUnit.unit_number == req.unit_number
    ).first()
    if not unit:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")
    if unit.current_station != req.station_number:
        raise HTTPException(
            status_code=400,
            detail=f"La PC #{req.unit_number} se encuentra en la Estación {unit.current_station}, no en la Estación {req.station_number}."
        )

    now_utc = datetime.utcnow()
    duration_s = None
    if req.status == "PASS":
        # Buscar el último paso previo aprobado del técnico para medir el tiempo tomado
        prev_log = db.query(QCStepLog).filter(
            QCStepLog.order_id == real_order_id,
            QCStepLog.unit_number == req.unit_number,
            QCStepLog.status == "PASS",
            QCStepLog.is_supervisor_verified == False,
            QCStepLog.step_number < req.step_number
        ).order_by(QCStepLog.step_number.desc(), QCStepLog.timestamp.desc()).first()

        if prev_log and prev_log.timestamp:
            delta = (now_utc - prev_log.timestamp).total_seconds()
            if delta >= 0:
                duration_s = int(delta)
        elif unit.started_at:
            delta = (now_utc - unit.started_at).total_seconds()
            if delta >= 0:
                duration_s = int(delta)

    new_log = QCStepLog(
        order_id=real_order_id,
        unit_number=req.unit_number,
        step_number=req.step_number,
        station_number=req.station_number,
        user_id=req.user_id,
        user_name=req.user_name,
        status=req.status,
        photo_url=req.photo_url,
        is_supervisor_verified=False,
        notes=req.notes,
        duration_seconds=duration_s,
        timestamp=now_utc
    )
    db.add(new_log)

    if unit:
        if unit.overall_status == "PENDING" or unit.started_at is None:
            unit.overall_status = "IN_PROGRESS"
            unit.started_at = now_utc
        if req.status == "PASS":
            unit.current_step_progress = max(unit.current_step_progress, req.step_number)
        elif req.status == "FAIL":
            unit.overall_status = "FAILED"

    db.commit()
    return {
        "message": "Paso registrado con trazabilidad completa",
        "log_id": new_log.id,
        "timestamp": to_utc_iso(new_log.timestamp),
        "peru_time": format_peru_time(new_log.timestamp),
        "peru_date": format_peru_date(new_log.timestamp),
        "peru_datetime": format_peru_datetime(new_log.timestamp),
        "duration_seconds": new_log.duration_seconds,
        "duration_formatted": format_duration(new_log.duration_seconds)
    }

@api_router.post("/operator/uncheck-step")
def uncheck_step(req: StepUncheckRequest, db: Session = Depends(get_db)):
    """Desmarcar un proceso previamente aprobado para permitir correcciones inmediatas"""
    order = resolve_order(db, req.order_id)
    real_order_id = order.order_id if order else req.order_id

    # 1. Determinar si quien solicita desmarcar es supervisor o técnico
    req_user = db.query(QCUser).filter(QCUser.id == req.user_id).first()
    is_sup = req_user and req_user.role in ["SUPERVISOR", "ADMIN"]
    if not is_sup and order and order.supervisor_id:
        sup_ids = [s.strip().upper() for s in order.supervisor_id.split(",") if s.strip()]
        if (req.user_id or "").upper() in sup_ids:
            is_sup = True
    if not is_sup:
        st_asgn = db.query(QCStationAssignment).filter(
            QCStationAssignment.order_id == real_order_id,
            QCStationAssignment.station_number == req.station_number,
            (QCStationAssignment.user_id == req.user_id) | (QCStationAssignment.secondary_user_id == req.user_id)
        ).first()
        if not st_asgn:
            raise HTTPException(status_code=403, detail="No estás asignado a esta estación de trabajo.")

    q = db.query(QCStepLog).filter(
        QCStepLog.order_id == real_order_id,
        QCStepLog.unit_number == req.unit_number,
        QCStepLog.step_number == req.step_number,
        QCStepLog.status == "PASS"
    )
    if is_sup:
        q = q.filter(QCStepLog.is_supervisor_verified == True)
    else:
        q = q.filter(QCStepLog.is_supervisor_verified == False)
    q.delete()

    # 2. Registrar log de desmarcado en la auditoría
    uncheck_log = QCStepLog(
        order_id=real_order_id,
        unit_number=req.unit_number,
        step_number=req.step_number,
        station_number=req.station_number,
        user_id=req.user_id,
        user_name=req.user_name,
        status="UNCHECK",
        notes=req.reason or "Paso desmarcado para corrección por el técnico",
        timestamp=datetime.utcnow()
    )
    db.add(uncheck_log)

    # 3. Recalcular el progreso acumulado de la PC basado en pasos reales del técnico
    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == real_order_id,
        QCPCUnit.unit_number == req.unit_number
    ).first()
    
    if unit:
        remaining_logs = db.query(QCStepLog).filter(
            QCStepLog.order_id == real_order_id,
            QCStepLog.unit_number == req.unit_number,
            QCStepLog.status == "PASS",
            QCStepLog.is_supervisor_verified == False
        ).all()
        unit.current_step_progress = max([l.step_number for l in remaining_logs], default=0)
        
    db.commit()
    return {"message": f"Paso #{req.step_number} desmarcado", "step_number": req.step_number}

@api_router.post("/operator/finish-station")
def finish_station(data: dict, db: Session = Depends(get_db)):
    raw_order_id = data.get("order_id")
    raw_unit_number = data.get("unit_number")
    raw_station_number = data.get("station_number")

    order = resolve_order(db, raw_order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")
    order_id = order.order_id

    try:
        unit_number = int(raw_unit_number)
        station_number = int(raw_station_number)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Número de unidad o estación inválido")

    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == order_id,
        QCPCUnit.unit_number == unit_number
    ).first()
    
    if not unit:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")

    if unit.current_station != station_number:
        raise HTTPException(
            status_code=400,
            detail=f"No se puede despachar: La PC #{unit_number} se encuentra en la Estación {unit.current_station}, no en la Estación {station_number}."
        )

    if unit.overall_status == "FAILED":
        raise HTTPException(
            status_code=400,
            detail=f"No se puede despachar: La PC #{unit_number} tiene una falla reportada pendiente de subsanar."
        )

    # Fuente única de verdad para pasos efectivos de la estación
    effective_steps = get_station_effective_steps(
        db=db,
        order_id=order_id,
        model_name=order.model_name,
        station_number=station_number,
        unit_number=unit_number
    )

    if effective_steps:
        # 1. Comprobar que todos los pasos de la estación estén completados (status == "PASS")
        completed_logs = db.query(QCStepLog).filter(
            QCStepLog.order_id == order_id,
            QCStepLog.unit_number == unit_number,
            QCStepLog.step_number.in_(effective_steps),
            QCStepLog.status == "PASS"
        ).all()
        completed_set = {l.step_number for l in completed_logs}
        missing = [s for s in effective_steps if s not in completed_set]
        if missing:
            raise HTTPException(
                status_code=400,
                detail=f"No se puede avanzar: Faltan completar {len(missing)} paso(s) en la Estación {station_number} (Pasos: {', '.join(map(str, missing[:5]))})."
            )

        # 2. VALIDACIÓN ESTRICTA: TODOS los pasos de la estación DEBEN tener fotografía de evidencia
        steps_without_photo = [
            s for s in effective_steps
            if not any(l.step_number == s and l.photo_url and l.photo_url.strip() for l in completed_logs)
        ]
        if steps_without_photo:
            raise HTTPException(
                status_code=400,
                detail=f"No se puede avanzar de estación: Faltan fotografías de evidencia obligatoria en {len(steps_without_photo)} paso(s) (Pasos: {', '.join(map(str, steps_without_photo[:5]))})."
            )

    # Cálculo robusto del total real de estaciones
    max_station_assignment = db.query(func.max(QCStationAssignment.station_number)).filter(
        QCStationAssignment.order_id == order_id
    ).scalar()
    total_stations = max(order.total_stations or 1, max_station_assignment or 1)

    next_station = station_number + 1
    is_finished = next_station > total_stations

    if is_finished:
        unit.current_station = next_station
        unit.overall_status = "PASSED"
        unit.completed_at = datetime.utcnow()
    else:
        unit.current_station = next_station
        unit.overall_status = "PENDING"

    db.commit()

    # Ley de Tesler: Buscar la siguiente unidad en cola para esta estación
    next_unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == order_id,
        QCPCUnit.current_station == station_number,
        QCPCUnit.overall_status.in_(["PENDING", "IN_PROGRESS"]),
        QCPCUnit.unit_number != unit_number
    ).order_by(QCPCUnit.unit_number.asc()).first()

    return {
        "message": f"PC #{unit_number} completada y aprobada (Fin de Línea)" if is_finished else f"PC #{unit_number} completada y enviada a Estación {next_station}",
        "next_station": next_station,
        "is_finished": is_finished,
        "next_unit_number": next_unit.unit_number if next_unit else None
    }

@api_router.post("/admin/correct-step-photo")
def correct_step_photo(req: AdminPhotoCorrectionRequest, db: Session = Depends(get_db)):
    """Permite al Admin/Supervisor corregir o eliminar una foto, registrando auditoría forense y retroceder la PC a estaciones previas"""
    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == req.order_id,
        QCPCUnit.unit_number == req.unit_number
    ).first()
    if not unit:
        raise HTTPException(status_code=404, detail="Unidad de PC no encontrada")

    current_log = db.query(QCStepLog).filter(
        QCStepLog.order_id == req.order_id,
        QCStepLog.unit_number == req.unit_number,
        QCStepLog.step_number == req.step_number,
        QCStepLog.status == "PASS"
    ).first()

    old_photo = current_log.photo_url if current_log and current_log.photo_url else "Sin foto"

    # 1. Registrar auditoría forense inmutable de la corrección administrativa
    action_label = "FOTO RECHAZADA/BORRADA" if req.action == "DELETE" else "FOTO REEMPLAZADA"
    audit_entry = QCStepLog(
        order_id=req.order_id,
        unit_number=req.unit_number,
        step_number=req.step_number,
        station_number=unit.current_station,
        user_id=req.admin_name,
        user_name=f"{req.admin_name} (Admin)",
        status="ADMIN_CORRECTION",
        photo_url=old_photo if req.action == "DELETE" else (req.new_photo_url or old_photo),
        notes=f"[{action_label}] Motivo del Admin: {req.reason}. Foto anterior: {old_photo}",
        timestamp=datetime.utcnow()
    )
    db.add(audit_entry)

    # 2. Aplicar acción técnica sobre el paso
    if req.action == "DELETE":
        if current_log:
            db.delete(current_log)
    elif req.action == "REPLACE":
        if current_log:
            current_log.photo_url = req.new_photo_url
            current_log.notes = f"Foto corregida por {req.admin_name}: {req.reason}"
        else:
            new_log = QCStepLog(
                order_id=req.order_id,
                unit_number=req.unit_number,
                step_number=req.step_number,
                station_number=unit.current_station,
                user_id=req.admin_name,
                user_name=f"{req.admin_name} (Admin)",
                status="PASS",
                photo_url=req.new_photo_url,
                notes=f"Foto asignada por {req.admin_name}: {req.reason}",
                timestamp=datetime.utcnow()
            )
            db.add(new_log)

    # 3. Retorno de estación si fue solicitado
    msg_station = ""
    if req.return_to_station and req.return_to_station > 0:
        prev_station = unit.current_station
        unit.current_station = req.return_to_station
        unit.overall_status = "IN_PROGRESS"

        reassign_log = QCStepLog(
            order_id=req.order_id,
            unit_number=req.unit_number,
            step_number=req.step_number,
            station_number=req.return_to_station,
            user_id=req.admin_name,
            user_name=f"{req.admin_name} (Admin)",
            status="REASSIGNED",
            notes=f"PC devuelta de E{prev_station} a E{req.return_to_station} para subsanación. Observación: {req.reason}",
            timestamp=datetime.utcnow()
        )
        db.add(reassign_log)
        msg_station = f" y devuelta a Estación {req.return_to_station}"

    # Recalcular progreso acumulado
    remaining = db.query(QCStepLog).filter(
        QCStepLog.order_id == req.order_id,
        QCStepLog.unit_number == req.unit_number,
        QCStepLog.status == "PASS"
    ).all()
    unit.current_step_progress = max([l.step_number for l in remaining], default=0)

    db.commit()
    return {
        "message": f"Evidencia de Paso #{req.step_number} procesada{msg_station}. Historial registrado.",
        "unit_number": unit.unit_number,
        "current_station": unit.current_station
    }

@api_router.post("/operator/report-issue")
def report_issue(req: IssueCreate, db: Session = Depends(get_db)):
    issue = QCIssue(
        order_id=req.order_id,
        unit_number=req.unit_number,
        step_number=req.step_number,
        station_number=req.station_number,
        reported_by=req.reported_by,
        issue_title=req.issue_title,
        description=req.description,
        severity=req.severity,
        photo_url=req.photo_url,
        status="OPEN"
    )
    db.add(issue)

    # Registrar el evento FAIL en QCStepLog para auditoría forense
    fail_log = QCStepLog(
        order_id=req.order_id,
        unit_number=req.unit_number,
        step_number=req.step_number,
        station_number=req.station_number,
        user_id=req.reported_by,
        user_name=req.reported_by,
        status="FAIL",
        notes=f"[{req.severity}] {req.issue_title}: {req.description}",
        timestamp=datetime.utcnow()
    )
    db.add(fail_log)

    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == req.order_id,
        QCPCUnit.unit_number == req.unit_number
    ).first()
    if unit:
        unit.overall_status = "FAILED"

    db.commit()
    return {
        "message": f"Falla registrada con evidencia fotográfica en PC #{req.unit_number}. Unidad aislada del pipeline.",
        "issue_id": issue.id,
        "photo_url": req.photo_url,
        "unit_number": req.unit_number
    }

@api_router.post("/operator/transfer-station")
def transfer_unit_station(req: TransferUnitRequest, db: Session = Depends(get_db)):
    """Derivar o transferir una PC de una estación a otra para balanceo de carga o terminación de tareas"""
    unit = db.query(QCPCUnit).filter(
        QCPCUnit.order_id == req.order_id,
        QCPCUnit.unit_number == req.unit_number
    ).first()
    if not unit:
        raise HTTPException(status_code=404, detail=f"PC #{req.unit_number} no encontrada")

    order = db.query(QCOrder).filter(QCOrder.order_id == req.order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Orden no encontrada")

    # Registrar en la auditoría forense la derivación de estación
    transfer_log = QCStepLog(
        order_id=req.order_id,
        unit_number=req.unit_number,
        step_number=0,
        station_number=req.from_station,
        user_id=req.transferred_by,
        user_name=req.transferred_by,
        status="TRANSFER",
        notes=f"Derivada a Estación {req.target_station}. Motivo: {req.reason or 'Reasignación de flujo'}",
        timestamp=datetime.utcnow()
    )
    db.add(transfer_log)

    unit.current_station = req.target_station
    if req.target_station > order.total_stations:
        unit.overall_status = "PASSED"
        unit.completed_at = datetime.utcnow()
    else:
        if unit.overall_status == "PENDING":
            unit.overall_status = "IN_PROGRESS"

    db.commit()
    return {
        "message": f"PC #{req.unit_number} derivada exitosamente a Estación {req.target_station}",
        "target_station": req.target_station
    }

@api_router.post("/operator/reassign-step")
def reassign_step_to_station(req: StepReassignRequest, db: Session = Depends(get_db)):
    """Reasignar un paso individual de checklist a otra estación (para la PC actual o para todo el lote)"""
    existing = db.query(QCStepStationOverride).filter(
        QCStepStationOverride.order_id == req.order_id,
        QCStepStationOverride.unit_number == req.unit_number,
        QCStepStationOverride.step_number == req.step_number
    ).first()

    if existing:
        existing.from_station = req.from_station
        existing.target_station = req.target_station
        existing.transferred_by = req.transferred_by
        existing.reason = req.reason
    else:
        override = QCStepStationOverride(
            order_id=req.order_id,
            unit_number=req.unit_number,
            step_number=req.step_number,
            from_station=req.from_station,
            target_station=req.target_station,
            transferred_by=req.transferred_by,
            reason=req.reason
        )
        db.add(override)

    # Registrar en auditoría forense
    scope_text = f"PC #{req.unit_number}" if req.unit_number else "Todo el lote"
    step_item = db.query(QCChecklistItem).filter(QCChecklistItem.step_number == req.step_number).first()
    op_name = step_item.operation if step_item else f"Paso #{req.step_number}"
    
    log = QCStepLog(
        order_id=req.order_id,
        unit_number=req.unit_number or 0,
        step_number=req.step_number,
        station_number=req.from_station,
        user_id=req.transferred_by,
        user_name=req.transferred_by,
        status="REASSIGN_STEP",
        notes=f"Paso #{req.step_number} ({op_name}) derivado: E{req.from_station} ➔ E{req.target_station} [{scope_text}]. Motivo: {req.reason}",
        timestamp=datetime.utcnow()
    )
    db.add(log)
    db.commit()

    return {
        "message": f"Paso #{req.step_number} reasignado exitosamente a Estación {req.target_station}",
        "step_number": req.step_number,
        "target_station": req.target_station
    }

@api_router.post("/orders/reassign-emergency")
def reassign_station_emergency(req: ReassignEmergencyRequest, db: Session = Depends(get_db)):
    assignment = db.query(QCStationAssignment).filter(
        QCStationAssignment.order_id == req.order_id,
        QCStationAssignment.station_number == req.station_number
    ).first()

    if not assignment:
        raise HTTPException(status_code=404, detail="Estación no encontrada en esta orden")

    old_user = f"{assignment.user_name} ({assignment.user_id})"
    assignment.user_id = req.new_user_id
    assignment.user_name = req.new_user_name

    log_reassign = QCStepLog(
        order_id=req.order_id,
        unit_number=0,
        step_number=assignment.start_step,
        station_number=req.station_number,
        user_id=req.new_user_id,
        user_name=req.new_user_name,
        status="REASSIGNED",
        notes=f"Reasignación de emergencia de {old_user} a {req.new_user_name}. Motivo: {req.reason}",
        timestamp=datetime.utcnow()
    )
    db.add(log_reassign)
    db.commit()

    return {"message": f"Estación {req.station_number} reasignada con éxito a {req.new_user_name}"}

@api_router.post("/upload-media")
async def upload_media(file: UploadFile = File(...)):
    filename = f"{int(datetime.utcnow().timestamp())}_{file.filename}"
    filepath = os.path.join(UPLOAD_DIR, filename)
    with open(filepath, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)
    
    return {
        "url": f"/uploads/{filename}",
        "filename": filename,
        "type": "gif" if filename.lower().endswith(".gif") else "image"
    }

@api_router.post("/camera/capture-base64")
async def capture_camera_photo(data: dict):
    """Guarda una fotografía capturada en tiempo real comprimida en WebP/JPEG"""
    import base64
    image_data = data.get("image")
    if not image_data:
        raise HTTPException(status_code=400, detail="No se recibió imagen de la cámara")
    
    ext = "webp" if "image/webp" in image_data else "jpg"
    if "," in image_data:
        image_data = image_data.split(",")[1]
        
    try:
        img_bytes = base64.b64decode(image_data)
        prefix = data.get("prefix", "step")
        filename = f"{prefix}_{int(datetime.utcnow().timestamp())}_{int(time.time() * 1000) % 1000}.{ext}"
        filepath = os.path.join(UPLOAD_DIR, filename)
        with open(filepath, "wb") as f:
            f.write(img_bytes)
            
        return {
            "url": f"/uploads/{filename}",
            "filename": filename,
            "type": "image"
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error procesando captura de cámara: {str(e)}")

def transcode_evidence_video(input_path: str, output_path: str, max_duration_sec: float = 8.5) -> bool:
    """
    Transcodifica video a H.264 MP4 ultra-compatible y optimizado:
    - Escala segura dentro de caja 1280x1280 manteniendo relación de aspecto y dimensiones estrictamente pares
    - Pixel format yuv420p y perfil main universal para compatibilidad total en iOS, Android y navegadores web
    - Sin pista de audio (-an) para ahorrar espacio y eliminar ruidos de taller
    - CRF 28 + preset veryfast para compresión sin pérdida visual de inspección (~100KB-400KB)
    - -movflags +faststart para reproducción web instantánea sin esperar descarga completa
    - -fflags +genpts y -avoid_negative_ts make_zero para normalizar WebM de MediaRecorder
    - Trunca estrictamente a max_duration_sec
    """
    import subprocess
    ffmpeg_exe = None
    try:
        import imageio_ffmpeg
        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        ffmpeg_exe = shutil.which("ffmpeg")

    if not ffmpeg_exe or not os.path.exists(ffmpeg_exe):
        ffmpeg_exe = shutil.which("ffmpeg")

    if not ffmpeg_exe:
        print("[WARN] ffmpeg no encontrado en el sistema; se mantendrá archivo original")
        return False

    cmd = [
        ffmpeg_exe, "-y",
        "-fflags", "+genpts",
        "-i", input_path,
        "-t", str(max_duration_sec),
        "-avoid_negative_ts", "make_zero",
        "-vf", "scale=w=1280:h=1280:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
        "-c:v", "libx264",
        "-profile:v", "main",
        "-pix_fmt", "yuv420p",
        "-preset", "veryfast",
        "-crf", "28",
        "-an",
        "-movflags", "+faststart",
        output_path
    ]
    try:
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=45)
        if res.returncode == 0 and os.path.exists(output_path) and os.path.getsize(output_path) > 0:
            return True
        else:
            err_msg = res.stderr.decode("utf-8", errors="ignore")
            print(f"[ERROR] Fallo transcodificación ffmpeg (code {res.returncode}): {err_msg[-400:]}")
            return False
    except Exception as e:
        print(f"[ERROR] Excepción ejecutando ffmpeg: {e}")
        return False

@api_router.post("/camera/upload-video")
async def upload_camera_video(
    file: UploadFile = File(...),
    prefix: str = Form("step")
):
    """
    Recibe video grabado por cámara o subido como evidencia,
    lo transcodifica profesionalmente a MP4 H.264 (máx 8.5s, sin audio, 720p CRF 28)
    para un consumo mínimo de disco en el VPS (~100KB - 400KB).
    Si la transcodificación no se puede realizar, conserva la extensión original real
    sin corromper el contenedor.
    """
    import tempfile

    contents = await file.read()
    if not contents or len(contents) == 0:
        raise HTTPException(status_code=400, detail="El archivo de video recibido está vacío.")

    timestamp = int(datetime.utcnow().timestamp())
    random_part = int(time.time() * 1000) % 1000

    # Determinar extensión original real
    orig_name = (file.filename or "").lower()
    in_ext = ".mp4" if orig_name.endswith(".mp4") else ".webm"

    temp_dir = tempfile.gettempdir()
    in_temp = os.path.join(temp_dir, f"raw_{timestamp}_{random_part}{in_ext}")

    mp4_filename = f"{prefix}_vid_{timestamp}_{random_part}.mp4"
    mp4_filepath = os.path.join(UPLOAD_DIR, mp4_filename)

    try:
        with open(in_temp, "wb") as buffer:
            buffer.write(contents)

        success = transcode_evidence_video(in_temp, mp4_filepath, max_duration_sec=8.5)
        if success and os.path.exists(mp4_filepath) and os.path.getsize(mp4_filepath) > 0:
            final_filename = mp4_filename
            final_filepath = mp4_filepath
        else:
            # Fallback seguro: conservar la extensión real de entrada para que el navegador
            # y el servidor sirvan el MIME type correcto sin corromper el contenedor
            final_filename = f"{prefix}_vid_{timestamp}_{random_part}{in_ext}"
            final_filepath = os.path.join(UPLOAD_DIR, final_filename)
            shutil.copyfile(in_temp, final_filepath)

        file_size_kb = round(os.path.getsize(final_filepath) / 1024, 1) if os.path.exists(final_filepath) else 0

        return {
            "url": f"/uploads/{final_filename}",
            "filename": final_filename,
            "type": "video",
            "size_kb": file_size_kb,
            "duration": 8
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error procesando video de evidencia: {str(e)}")
    finally:
        if os.path.exists(in_temp):
            try:
                os.remove(in_temp)
            except Exception:
                pass

@api_router.get("/orders/{order_id}/logs")
def get_order_audit_logs(order_id: str, db: Session = Depends(get_db)):
    order = db.query(QCOrder).filter(QCOrder.order_id == order_id).first()
    step_ops = {}
    if order:
        clean_model = (order.model_name or "").strip().upper()
        items = db.query(QCChecklistItem).filter(
            func.upper(func.trim(QCChecklistItem.model_name)) == clean_model
        ).order_by(QCChecklistItem.step_number.asc()).all()
        step_ops = {item.step_number: item.operation for item in items}

    logs = db.query(QCStepLog).filter(QCStepLog.order_id == order_id).order_by(QCStepLog.timestamp.desc()).all()

    # Consultar tiempos de inicio de las PCs de esta orden para medir tiempo del paso inicial
    units = db.query(QCPCUnit).filter(QCPCUnit.order_id == order_id).all()
    unit_starts = {u.unit_number: u.started_at for u in units}

    # Agrupar logs por unidad para calcular duraciones de pasos consecutivos
    logs_by_unit = {}
    for l in logs:
        logs_by_unit.setdefault(l.unit_number, []).append(l)

    duration_map = {}
    for u_num, u_logs in logs_by_unit.items():
        # Ordenar cronológicamente ascendente para medir diferencias de tiempo
        sorted_u_logs = sorted(u_logs, key=lambda x: (x.timestamp or datetime.min, x.step_number, x.id or 0))
        for i, cur in enumerate(sorted_u_logs):
            dur = cur.duration_seconds
            if dur is None:
                prev_l = sorted_u_logs[i - 1] if i > 0 else None
                if prev_l and prev_l.timestamp and cur.timestamp:
                    delta = (cur.timestamp - prev_l.timestamp).total_seconds()
                    if delta >= 0:
                        dur = int(delta)
                elif unit_starts.get(u_num) and cur.timestamp:
                    delta = (cur.timestamp - unit_starts[u_num]).total_seconds()
                    if delta >= 0:
                        dur = int(delta)
            duration_map[cur.id] = dur

    result = []
    for l in logs:
        op_name = step_ops.get(l.step_number)
        if not op_name:
            if l.step_number == 999:
                op_name = "Auditoría Supervisor"
            else:
                op_name = f"Paso {l.step_number}"
        dur = duration_map.get(l.id, l.duration_seconds)
        clean_photo = sanitize_photo_url(l.photo_url)
        result.append({
            "id": l.id,
            "order_id": l.order_id,
            "unit_number": l.unit_number,
            "step_number": l.step_number,
            "station_number": l.station_number,
            "user_id": l.user_id,
            "user_name": l.user_name,
            "status": l.status,
            "photo_url": clean_photo,
            "is_supervisor_verified": bool(l.is_supervisor_verified),
            "notes": l.notes,
            "timestamp": to_utc_iso(l.timestamp),
            "peru_time": format_peru_time(l.timestamp),
            "peru_date": format_peru_date(l.timestamp),
            "peru_datetime": format_peru_datetime(l.timestamp),
            "duration_seconds": dur,
            "duration_formatted": format_duration(dur),
            "operation": op_name
        })
    return result

# Registrar todas las rutas de API
app.include_router(api_router, prefix="/api")

@app.get("/robots.txt", include_in_schema=False)
async def robots_txt():
    robots_file = os.path.join(STATIC_DIR, "robots.txt")
    if os.path.isfile(robots_file):
        return FileResponse(robots_file, media_type="text/plain")
    return PlainTextResponse(ROBOTS_TXT_CONTENT, media_type="text/plain")

# Servir Frontend Compilado (Vite React) de forma integrada
if os.path.exists(STATIC_DIR):
    assets_dir = os.path.join(STATIC_DIR, "assets")
    if os.path.exists(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}")
    async def serve_react_app(full_path: str):
        # Filtro estricto contra escaneos de seguridad, rutas no-SPA y path traversal
        clean_path = full_path.strip().lower()
        blocked_prefixes = (".env", ".git", ".kube", ".docker", ".npmrc", ".pypirc", "actuator", "php", "wp-", "bin/", "etc/")
        blocked_extensions = (".php", ".bak", ".old", "~", ".ini", ".conf", ".sql", ".sh", ".yml", ".yaml")
        
        if clean_path == "api" or clean_path.startswith("api/") or \
           clean_path == "sitemap.xml" or (clean_path.startswith("sitemap") and clean_path.endswith(".xml")) or \
           (IS_PRODUCTION and clean_path in ("docs", "redoc", "openapi.json")) or \
           any(part.startswith(".") for part in full_path.split("/") if part) or \
           any(clean_path.startswith(p) or f"/{p}" in clean_path for p in blocked_prefixes) or \
           any(clean_path.endswith(ext) for ext in blocked_extensions):
            raise HTTPException(status_code=404, detail="Recurso no encontrado")

        file_path = os.path.join(STATIC_DIR, full_path)
        # Prevención contra path traversal
        if not os.path.abspath(file_path).startswith(os.path.abspath(STATIC_DIR)):
            raise HTTPException(status_code=403, detail="Acceso denegado")

        if full_path and os.path.isfile(file_path):
            return FileResponse(file_path)
        index_file = os.path.join(STATIC_DIR, "index.html")
        if os.path.exists(index_file):
            return FileResponse(
                index_file,
                headers={
                    "Cache-Control": "no-cache, no-store, must-revalidate, max-age=0",
                    "Pragma": "no-cache",
                    "Expires": "0"
                }
            )
        return {"message": "API activa", "status": "ok"} if IS_PRODUCTION else {"message": "QC KENYA API activa", "status": "ok"}
