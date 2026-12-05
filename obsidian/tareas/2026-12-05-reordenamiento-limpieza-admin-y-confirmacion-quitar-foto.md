---
title: Reordenamiento de Limpieza (Orden 63 PCs), Reorden Admin de Pasos y Confirmación Móvil Anti-Borrado de Foto
fecha: 2026-12-05
tipo: feat
estado: completado
tags: [checklist, reordenamiento, limpieza, ezent, serigrafiado, mobile, fitts, evidencia]
---

# 🛠️ Reordenamiento de Limpieza en Orden 63 PCs, Controles Admin y Protección Móvil de Evidencias

## 1. Contexto y Requerimientos
1. **Orden de 63 PCs (`OCAM-2026-1375-24-1`, modelo `EZENT (CYBERTEL)`):** Los dos últimos pasos de limpieza (`verificacion de serigrafiado de logo de la entidad` y `verificar serigrafiado del numero de serie`, antiguos `#62` y `#63`) debían ubicarse como los **primeros pasos de limpieza** (`#49` y `#50`) preservando la correspondencia exacta de las fotos ya registradas.
2. **Reordenamiento por el Administrador:** Permitir al administrador cambiar libremente el orden de los pasos dentro de cada bloque sin conflictos de ID ni desfase en registros históricos.
3. **Protección en Móvil:** Mostrar confirmación explícita antes de quitar una imagen de evidencia al tocar accidentalmente en el apartado móvil.

## 2. Solución Técnica

### A. Backend (`backend/app/main.py`, `backend/app/schemas.py`)
- **`sync_orders_on_step_remap()`:** Sincroniza automáticamente `QCStepLog.step_number`, `QCIssue.step_number`, `QCStepStationOverride.step_number`, `QCOrder.supervisor_steps` y `QCStationAssignment` (`step_numbers`, `start_step`, `end_step`) cada vez que cambian números de paso en un modelo, cargando en memoria para evitar colisiones intermedias.
- **`canonical_resequence_model()` & `save_checklist_item()`:** Soporte de `ordered_ids` y prioridad `BEFORE`/`AFTER` al editar manualmente el `N°` de un paso existente dentro de su bloque.
- **Nuevo endpoint `POST /api/models/{model_name}/checklist/reorder`:** Reordena pasos vía `{ ordered_ids }` respetando separación canónica (Pre-ensamblaje $\rightarrow$ Ensamblaje $\rightarrow$ Limpieza QC) y sincronizando órdenes.
- **`move_ezent_serigrafiado_first()`:** Migración one-shot idempotente en startup que mueve los pasos de serigrafiado al inicio del bloque de limpieza de `EZENT (CYBERTEL)` (`#49` y `#50`) cuando están al final, remapeando los logs/fotos existentes y `supervisor_steps` (`7,8,9,49,50,54,59,60,63`).

### B. Panel Admin de Checklists (`ChecklistEditorView.jsx`, `ChecklistStepModal.jsx`)
- Botones táctiles `↑` / `↓` en cada tarjeta de paso y botón rápido **"Al inicio"** en detalle expandido.
- Arrastrar y soltar nativo (HTML5 Drag & Drop) intra-sección.
- Campo `N° (Orden)` funcional para reubicar pasos desde el modal.

### C. Confirmación Móvil Anti-Borrado Accidental (`OperatorWorkspaceView.jsx`, `IssueReportModal.jsx`, `SupervisorAuditModal.jsx`)
- **`OperatorWorkspaceView.jsx`:** Al tocar un paso ya completado con foto (casilla `Hecho (Quitar)`, título o botón `Completado`), `handleToggleStep()` abre el modal Bento inferior `¿Estás seguro de quitar la imagen?` con miniatura previa y botones táctiles (`No, mantener` / `Sí, quitar imagen`), integrado con `registerBackHandler`.
- **`IssueReportModal.jsx` & `SupervisorAuditModal.jsx`:** Confirmación inline de segundo toque antes de quitar la imagen adjunta.

## 3. Verificación
- `python -m py_compile backend/app/main.py` -> OK.
- `npm run build` en `frontend/` -> compilado sin errores.
- `pytest backend/tests/test_checklist_reorder.py backend/tests/test_privacy.py -v` -> ejecutado tras último cambio.
