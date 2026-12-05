import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

ROOT_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT_DIR / "backend"
sys.path.insert(0, str(BACKEND_DIR))

os.environ["ENV"] = "production"

from app.database import Base, get_db  # noqa: E402
from app.main import app, move_ezent_serigrafiado_first  # noqa: E402
from app.models import (  # noqa: E402
    QCChecklistItem,
    QCIssue,
    QCModel,
    QCOrder,
    QCStationAssignment,
    QCStepLog,
)


def _create_session_factory():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture()
def db_session():
    Session = _create_session_factory()
    db = Session()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture()
def client(db_session):
    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _seed_ezent_cybertel_63(db):
    db.add(QCModel(name="EZENT (CYBERTEL)", description="Test"))
    # 6 pre-assembly, 42 assembly (steps 1..48), 15 cleaning (steps 49..63)
    for n in range(1, 7):
        db.add(
            QCChecklistItem(
                model_name="EZENT (CYBERTEL)",
                step_number=n,
                operation=f"Pre {n}",
                qc_criteria="OK",
                is_pre_assembly=True,
                is_cleaning=False,
            )
        )
    for n in range(7, 49):
        db.add(
            QCChecklistItem(
                model_name="EZENT (CYBERTEL)",
                step_number=n,
                operation=f"Ensamblaje {n}",
                qc_criteria="OK",
                is_pre_assembly=False,
                is_cleaning=False,
            )
        )
    cleaning_ops = [
        (49, "Verificar que no tenga piesas o Pernos Sueltos"),
        (50, "Verificar Estado fisico"),
        (51, "Quitar stiker o adecivos"),
        (52, "Limpiar placa E/S"),
        (53, "Limpieza del case"),
        (54, "Poner bolsa del case"),
        (55, "Hacer hueco a la bolsa del case"),
        (56, "Poner tecnopor portector del case"),
        (57, "Verificar que la pc tenga su base(modelo cybertel)"),
        (58, "Revisar que la bolsa hermética  tenga ficha TyC kenya, Manual, Antenas,"),
        (59, "Armar caja principal"),
        (60, "Pegar Stiker KENYA Con serie Acuerdo al PC."),
        (61, "En  la caja debe incluir, PC, Teclado mouse, cable de Poder, Pad Mouse,Bolsa hermetica Manual con Antenas Wifi."),
        (62, "verificacion de serigrafiado de logo de la entidad"),
        (63, "verificar serigrafiado del numero de serie"),
    ]
    for n, op in cleaning_ops:
        db.add(
            QCChecklistItem(
                model_name="EZENT (CYBERTEL)",
                step_number=n,
                operation=op,
                qc_criteria="OK",
                is_pre_assembly=False,
                is_cleaning=True,
            )
        )

    db.add(
        QCOrder(
            order_id="OCAM-2026-1375-24-1",
            model_name="EZENT (CYBERTEL)",
            part_number="E7CT299NWXHX3",
            total_units=63,
            total_stations=5,
            supervisor_id="OP-105",
            supervisor_name="GIANFRANCO",
            supervisor_steps="7,8,9,52,57,58,61,62,63",
        )
    )
    db.add(
        QCStationAssignment(
            order_id="OCAM-2026-1375-24-1",
            station_number=5,
            station_name="Limpieza Intermedia y Desprotección",
            user_id="OP-106",
            user_name="JHOAN A",
            start_step=49,
            end_step=63,
            step_numbers="49,50,51,52,53,54,55,56,57,58,59,60,61,62,63",
            is_cleaning_station=True,
            station_type="CLEANING",
        )
    )
    db.add_all(
        [
            QCStepLog(
                order_id="OCAM-2026-1375-24-1",
                unit_number=23,
                step_number=62,
                station_number=5,
                user_id="OP-106",
                user_name="JHOAN A",
                status="PASS",
                photo_url="/uploads/foto_logo_serigrafiado.webp",
            ),
            QCStepLog(
                order_id="OCAM-2026-1375-24-1",
                unit_number=23,
                step_number=63,
                station_number=5,
                user_id="OP-106",
                user_name="JHOAN A",
                status="PASS",
                photo_url="/uploads/foto_serie_serigrafiado.webp",
            ),
            QCStepLog(
                order_id="OCAM-2026-1375-24-1",
                unit_number=24,
                step_number=49,
                station_number=5,
                user_id="OP-106",
                user_name="JHOAN A",
                status="PASS",
                photo_url="/uploads/foto_pernos_sueltos.webp",
            ),
            QCIssue(
                order_id="OCAM-2026-1375-24-1",
                unit_number=10,
                step_number=52,
                station_number=5,
                reported_by="GIANFRANCO",
                issue_title="Placa con huella",
            ),
        ]
    )
    db.commit()


def test_move_ezent_serigrafiado_first_and_remap_logs(db_session):
    _seed_ezent_cybertel_63(db_session)
    move_ezent_serigrafiado_first(db_session)

    items = (
        db_session.query(QCChecklistItem)
        .filter(QCChecklistItem.model_name == "EZENT (CYBERTEL)")
        .order_by(QCChecklistItem.step_number.asc())
        .all()
    )
    assert len(items) == 63
    by_num = {it.step_number: it for it in items}
    assert by_num[49].operation == "verificacion de serigrafiado de logo de la entidad"
    assert by_num[50].operation == "verificar serigrafiado del numero de serie"
    assert by_num[51].operation == "Verificar que no tenga piesas o Pernos Sueltos"
    assert by_num[63].operation.startswith("En  la caja debe incluir")

    # Fotos existentes remapeadas a los nuevos números sin perder relación operación-foto
    logs = db_session.query(QCStepLog).filter(QCStepLog.order_id == "OCAM-2026-1375-24-1").all()
    photo_by_step = {(l.unit_number, l.step_number): l.photo_url for l in logs}
    assert photo_by_step[(23, 49)] == "/uploads/foto_logo_serigrafiado.webp"
    assert photo_by_step[(23, 50)] == "/uploads/foto_serie_serigrafiado.webp"
    assert photo_by_step[(24, 51)] == "/uploads/foto_pernos_sueltos.webp"

    issue = db_session.query(QCIssue).filter(QCIssue.order_id == "OCAM-2026-1375-24-1").first()
    assert issue.step_number == 54  # antiguo 52 -> 54

    order = db_session.query(QCOrder).filter(QCOrder.order_id == "OCAM-2026-1375-24-1").first()
    assert order.supervisor_steps == "7,8,9,49,50,54,59,60,63"

    # Idempotencia: segunda llamada no altera nada
    move_ezent_serigrafiado_first(db_session)
    items_after = (
        db_session.query(QCChecklistItem)
        .filter(QCChecklistItem.model_name == "EZENT (CYBERTEL)")
        .order_by(QCChecklistItem.step_number.asc())
        .all()
    )
    assert [it.operation for it in items_after] == [it.operation for it in items]


def test_admin_reorder_endpoint_and_manual_step_number_edit(client, db_session):
    _seed_ezent_cybertel_63(db_session)
    # 1. Reorder vía endpoint dedicado
    cleaning = (
        db_session.query(QCChecklistItem)
        .filter(QCChecklistItem.model_name == "EZENT (CYBERTEL)", QCChecklistItem.is_cleaning == True)
        .order_by(QCChecklistItem.step_number.asc())
        .all()
    )
    # Mover últimos 2 al principio vía endpoint admin
    reordered_ids = [cleaning[-2].id, cleaning[-1].id] + [c.id for c in cleaning[:-2]]
    resp = client.post(
        "/api/models/EZENT%20(CYBERTEL)/checklist/reorder",
        json={"ordered_ids": reordered_ids},
    )
    assert resp.status_code == 200
    data = resp.json()
    step49 = next(d for d in data if d["step_number"] == 49)
    step50 = next(d for d in data if d["step_number"] == 50)
    assert "serigrafiado de logo" in step49["operation"]
    assert "serigrafiado del numero" in step50["operation"]

    # 2. Edición directa de step_number desde el modal (mover #50 a #49, BEFORE)
    resp_edit = client.post(
        "/api/models/EZENT%20(CYBERTEL)/checklist",
        json={
            "id": step50["id"],
            "model_name": "EZENT (CYBERTEL)",
            "step_number": 49,
            "operation": step50["operation"],
            "description": step50["description"],
            "qc_criteria": step50["qc_criteria"],
            "media_url": "",
            "media_type": "gif",
            "is_cleaning": True,
            "is_pre_assembly": False,
        },
    )
    assert resp_edit.status_code == 200
    assert resp_edit.json()["step_number"] == 49
    # Verificar que el logo anterior pasó a #50 y su foto siguió al paso correcto
    logo_log = (
        db_session.query(QCStepLog)
        .filter(
            QCStepLog.order_id == "OCAM-2026-1375-24-1",
            QCStepLog.unit_number == 23,
            QCStepLog.photo_url == "/uploads/foto_logo_serigrafiado.webp",
        )
        .first()
    )
    assert logo_log.step_number == 50
