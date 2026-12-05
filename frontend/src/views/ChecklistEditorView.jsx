import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Check, AlertTriangle, Plus, Edit, Download, Upload, Loader2, Shield, ShieldCheck, FileText, PlusCircle, Image as ImageIcon, Search, ChevronDown, ChevronUp, ClipboardList, Wrench, Trash2, RotateCcw, Trash, Layers, Settings, MoreVertical, CheckCircle2, Cpu, ArrowUp, ArrowDown, ChevronsUp, GripVertical } from 'lucide-react';
import { API_BASE } from '../utils/api';
import Badge from '../components/Badge';
import Card from '../components/Card';
import ImportChecklistModal from '../modals/ImportChecklistModal';
import CreateModelModal from '../modals/CreateModelModal';
import ChecklistStepModal from '../modals/ChecklistStepModal';
import { isStepCleaning, isStepPreAssembly } from '../utils/steps';
import { getRouteParams, updateBrowserRoute } from '../utils/router';

export default function ChecklistEditorView({ models = [], notify, onRefreshModels }) {
  const initialParams = useRef(getRouteParams()).current;
  const [selectedModel, setSelectedModel] = useState(() => {
    if (initialParams.model && models?.some(m => m.name === initialParams.model)) {
      return initialParams.model;
    }
    return initialParams.model || models[0]?.name || "PROWORK";
  });
  const [filterType, setFilterType] = useState(() => {
    return initialParams.section || "GROUPED";
  });
  const [steps, setSteps] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [editingItem, setEditingItem] = useState(null);
  const [expandedStep, setExpandedStep] = useState(null);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const [modelToDelete, setModelToDelete] = useState(null);
  const [stepToDelete, setStepToDelete] = useState(null);
  const [isDeletingStep, setIsDeletingStep] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importCategory, setImportCategory] = useState("ALL"); // "ALL" | "ASSEMBLY" | "CLEANING"
  const [createModelModalOpen, setCreateModelModalOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState(null);
  const [processingAction, setProcessingAction] = useState(null);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [showDiagnosticDetails, setShowDiagnosticDetails] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [draggedStep, setDraggedStep] = useState(null);
  const toolsMenuRef = useRef(null);

  const handleSelectModel = (modelName) => {
    setSelectedModel(modelName);
    updateBrowserRoute('checklists', { model: modelName, section: filterType }, false);
  };

  const handleSelectFilterType = (type) => {
    setFilterType(type);
    updateBrowserRoute('checklists', { model: selectedModel, section: type }, false);
  };

  // Sincronizar ruta en cambios del historial (Atrás / Adelante del navegador)
  useEffect(() => {
    const handlePopState = () => {
      const params = getRouteParams();
      if (params.section) {
        setFilterType(params.section);
      } else {
        setFilterType("GROUPED");
      }
      if (params.model) {
        setSelectedModel(params.model);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Mantener modelo sincronizado cuando cargue la lista de modelos
  useEffect(() => {
    const params = getRouteParams();
    if (params.model && models?.some(m => m.name === params.model)) {
      if (selectedModel !== params.model) setSelectedModel(params.model);
    } else if (models?.length > 0 && !models.some(m => m.name === selectedModel)) {
      setSelectedModel(models[0].name);
    }
  }, [models]);

  // Asegurar que la URL del navegador refleje la sección y modelo activos
  useEffect(() => {
    updateBrowserRoute('checklists', { model: selectedModel, section: filterType }, true);
  }, [selectedModel, filterType]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target)) {
        setToolsMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const openImportModal = (category = "ALL") => {
    setImportCategory(category);
    setImportModalOpen(true);
  };

  const loadDiagnostics = useCallback((mName) => {
    fetch(`${API_BASE}/models/${mName}/diagnostics`)
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data) setDiagnostics(data); })
      .catch(() => {});
  }, []);

  const loadSteps = useCallback(() => {
    fetch(`${API_BASE}/models/${selectedModel}/checklist`)
      .then(r => r.ok ? r.json() : [])
      .then(data => {
        if (Array.isArray(data)) setSteps(data);
        loadDiagnostics(selectedModel);
      })
      .catch(() => {});
  }, [selectedModel, loadDiagnostics]);

  useEffect(() => { loadSteps(); }, [selectedModel, loadSteps]);

  // Handler: Resecuenciar pasos 1 a N
  const handleResequence = async () => {
    try {
      setProcessingAction("resequence");
      const res = await fetch(`${API_BASE}/models/${selectedModel}/resequence`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al resecuenciar");
      notify?.(data.message || "Pasos renumerados consecutivamente", "success");
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    } finally {
      setProcessingAction(null);
    }
  };

  // Handler: Rellenar pasos faltantes de la plantilla estándar
  const handleFillMissing = async (mode = "APPEND_MISSING") => {
    try {
      setProcessingAction("fill");
      const res = await fetch(`${API_BASE}/models/${selectedModel}/populate-template`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template: "STANDARD", mode })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al completar pasos");
      notify?.(data.message || "Pasos completados exitosamente", "success");
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    } finally {
      setProcessingAction(null);
    }
  };

  // Handler: Eliminar modelo completo
  const executeDeleteModel = async () => {
    if (!modelToDelete) return;
    try {
      setProcessingAction("delete-model");
      const res = await fetch(`${API_BASE}/models/${modelToDelete}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al eliminar modelo");
      notify?.(data.message || `Modelo '${modelToDelete}' eliminado`, "success");
      setModelToDelete(null);
      onRefreshModels?.();
      const remaining = models.filter(m => m.name !== modelToDelete);
      if (remaining.length > 0) {
        handleSelectModel(remaining[0].name);
      }
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    } finally {
      setProcessingAction(null);
    }
  };

  const handleDeleteAllSteps = async () => {
    try {
      setIsDeletingAll(true);
      const res = await fetch(`${API_BASE}/models/${selectedModel}/checklist`, {
        method: "DELETE"
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al eliminar pasos");
      notify(data.message || `Se eliminaron todos los pasos del modelo ${selectedModel}`);
      setConfirmDeleteAll(false);
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify("Error: " + err.message);
    } finally {
      setIsDeletingAll(false);
    }
  };

  const executeDeleteSingleStep = async () => {
    if (!stepToDelete || !stepToDelete.id) return;
    try {
      setIsDeletingStep(true);
      const res = await fetch(`${API_BASE}/models/${selectedModel}/checklist/${stepToDelete.id}`, {
        method: "DELETE"
      });
      if (!res.ok) throw new Error("Error al eliminar el paso");
      notify?.(`Paso #${stepToDelete.step_number} eliminado`, "success");
      setStepToDelete(null);
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    } finally {
      setIsDeletingStep(false);
    }
  };

  // Quick toggle cleaning endpoint
  const handleToggleStepCleaning = async (st) => {
    if (!st || !st.id) return;
    try {
      const res = await fetch(`${API_BASE}/models/${selectedModel}/checklist/${st.id}/toggle-cleaning`, {
        method: "POST"
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al cambiar tipo de paso");
      notify?.(
        data.is_cleaning
          ? `Paso #${st.step_number} marcado como Limpieza QC`
          : `Paso #${st.step_number} marcado como Ensamblaje`,
        "success"
      );
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    }
  };

  // Auto-clasificar todos los pasos de limpieza del modelo
  const handleAutoClassifyCleaning = async () => {
    try {
      setProcessingAction("classify-cleaning");
      const res = await fetch(`${API_BASE}/models/${selectedModel}/classify-cleaning`, {
        method: "POST"
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al auto-clasificar");
      notify?.(data.message || "Clasificación de limpieza completada", "success");
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    } finally {
      setProcessingAction(null);
    }
  };

  const handleSetStepCategory = async (st, targetCat) => {
    if (!st || !st.id) return;
    try {
      const res = await fetch(`${API_BASE}/models/${selectedModel}/checklist/${st.id}/set-category?category=${targetCat}`, {
        method: "POST"
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al clasificar paso");
      const label = targetCat === "PRE_ASSEMBLY" ? "Pre-ensamblaje" : targetCat === "CLEANING" ? "Limpieza QC" : "Ensamblaje";
      notify?.(`Paso clasificado como ${label}`, "success");
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    }
  };

  const submitSectionOrder = async (orderedSectionSteps) => {
    if (!orderedSectionSteps || orderedSectionSteps.length === 0) return;
    try {
      setReordering(true);
      const ordered_ids = orderedSectionSteps.map(s => s.id).filter(Boolean);
      const res = await fetch(`${API_BASE}/models/${encodeURIComponent(selectedModel)}/checklist/reorder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ordered_ids })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "Error al cambiar el orden de los pasos");
      }
      notify?.("Orden de pasos actualizado", "success");
      loadSteps();
      onRefreshModels?.();
    } catch (err) {
      notify?.("Error: " + err.message, "danger");
    } finally {
      setReordering(false);
    }
  };

  const handleMoveStep = (sectionList, fromIdx, toIdx) => {
    if (!sectionList || toIdx < 0 || toIdx >= sectionList.length || fromIdx === toIdx) return;
    const next = [...sectionList];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    submitSectionOrder(next);
  };

  const isCleaning = (s) => isStepCleaning(s);
  const isPreAssembly = (s) => isStepPreAssembly(s);

  const preAssemblySteps = steps.filter(s => isPreAssembly(s) && !isCleaning(s));
  const assemblySteps = steps.filter(s => !isCleaning(s) && !isPreAssembly(s));
  const cleaningSteps = steps.filter(s => isCleaning(s));

  const filterBySearch = (list) => list.filter(s =>
    (s.operation || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
    (s.qc_criteria || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
    (s.description || "").toLowerCase().includes(searchTerm.toLowerCase())
  );

  const filteredSteps = filterBySearch(steps);
  const filteredPreAssembly = filterBySearch(preAssemblySteps);
  const filteredAssembly = filterBySearch(assemblySteps);
  const filteredCleaning = filterBySearch(cleaningSteps);

  const filteredStepsToRender =
    filterType === "PRE_ASSEMBLY" ? filteredPreAssembly :
    filterType === "ASSEMBLY" ? filteredAssembly :
    filterType === "CLEANING" ? filteredCleaning :
    filteredSteps;

  const renderStepCard = (st, idx, listContext = "default") => {
    const isClean = isCleaning(st);
    const isPre = isPreAssembly(st);
    const isExpanded = expandedStep === st.step_number;
    const sectionKey = isPre ? "pre_assembly" : isClean ? "cleaning" : "assembly";
    const sectionList = isPre ? preAssemblySteps : isClean ? cleaningSteps : assemblySteps;
    const sectionIdx = sectionList.findIndex(item => (item.id && st.id ? item.id === st.id : item.step_number === st.step_number));
    const canReorder = !searchTerm && sectionList.length > 1 && sectionIdx >= 0 && Boolean(st.id);

    return (
      <Card
        key={st.step_number || st.id || idx}
        draggable={canReorder && !reordering}
        onDragStart={(e) => {
          if (!canReorder) return;
          setDraggedStep({ id: st.id, sectionKey, index: sectionIdx });
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (draggedStep && draggedStep.sectionKey === sectionKey && draggedStep.id !== st.id) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          if (!draggedStep || draggedStep.sectionKey !== sectionKey || draggedStep.id === st.id) return;
          e.preventDefault();
          handleMoveStep(sectionList, draggedStep.index, sectionIdx);
          setDraggedStep(null);
        }}
        onDragEnd={() => setDraggedStep(null)}
        className={`overflow-hidden transition border ${
          isPre ? "border-purple-200 bg-purple-50/20" : isClean ? "border-emerald-200 bg-emerald-50/20" : "border-gray-200"
        } ${draggedStep?.id === st.id ? "opacity-50 ring-2 ring-blue-400" : ""}`}
      >
        <div
          onClick={() => setExpandedStep(isExpanded ? null : st.step_number)}
          className="w-full flex items-center gap-2.5 sm:gap-3 p-3 text-left touch-target cursor-pointer hover:bg-gray-50/80 transition"
        >
          {canReorder && (
            <span
              className="hidden sm:flex text-stone-300 hover:text-stone-500 cursor-grab active:cursor-grabbing flex-shrink-0"
              title="Arrastra para reordenar dentro de este módulo"
              onClick={(e) => e.stopPropagation()}
            >
              <GripVertical className="w-4 h-4" />
            </span>
          )}
          <span className={`w-7 h-7 rounded-full text-white font-bold text-xs flex items-center justify-center flex-shrink-0 shadow-xs ${
            isPre ? "bg-purple-600 ring-2 ring-purple-400/30" : isClean ? "bg-emerald-600 ring-2 ring-emerald-400/30" : "bg-blue-600 ring-2 ring-blue-400/20"
          }`}>
            {st.step_number}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-xs font-semibold text-gray-900 truncate">{st.operation}</p>
              <div className="flex items-center gap-1">
                {isPre ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border bg-purple-100 text-purple-800 border-purple-300 flex items-center gap-1">
                    <Cpu className="w-3 h-3 text-purple-600" />
                    <span>Pre-ensamblaje</span>
                  </span>
                ) : isClean ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border bg-emerald-100 text-emerald-800 border-emerald-300 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3 text-emerald-600" />
                    <span>Limpieza QC</span>
                  </span>
                ) : (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border bg-stone-100 text-stone-800 border-stone-200 flex items-center gap-1">
                    <Wrench className="w-3 h-3 text-blue-600" />
                    <span>Ensamblaje</span>
                  </span>
                )}
              </div>
            </div>
            {st.qc_criteria && <p className="text-[10px] text-gray-500 truncate mt-0.5">{st.qc_criteria}</p>}
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {canReorder && (
              <div className="flex items-center gap-0.5 bg-stone-100 p-0.5 rounded-lg border border-stone-200" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  disabled={sectionIdx <= 0 || reordering}
                  onClick={() => handleMoveStep(sectionList, sectionIdx, sectionIdx - 1)}
                  className="p-1.5 rounded-md text-stone-600 hover:bg-white hover:text-blue-600 disabled:opacity-30 disabled:pointer-events-none transition"
                  title="Subir una posición"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={sectionIdx >= sectionList.length - 1 || reordering}
                  onClick={() => handleMoveStep(sectionList, sectionIdx, sectionIdx + 1)}
                  className="p-1.5 rounded-md text-stone-600 hover:bg-white hover:text-blue-600 disabled:opacity-30 disabled:pointer-events-none transition"
                  title="Bajar una posición"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {st.media_url && <ImageIcon className="w-3.5 h-3.5 text-blue-500" />}
            {isExpanded ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
          </div>
        </div>

        {isExpanded && (
          <div className="px-3 pb-3 pt-2 border-t border-gray-100 space-y-2.5 fade-in bg-white/80">
            <div className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 flex-wrap text-xs ${
              isPre
                ? "bg-purple-50 border-purple-200 text-purple-900"
                : isClean
                  ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                  : "bg-stone-50 border-stone-200 text-stone-900"
            }`}>
              <div className="flex items-center gap-1.5">
                {isPre ? <Cpu className="w-4 h-4 text-purple-600" /> : isClean ? <ShieldCheck className="w-4 h-4 text-emerald-600" /> : <Wrench className="w-4 h-4 text-blue-600" />}
                <span className="font-bold">
                  {isPre ? "Módulo Exclusivo de Pre-ensamblaje" : isClean ? "Paso Exclusivo de Limpieza QC" : "Paso de Ensamblaje General"}
                </span>
                <span className="text-[10px] opacity-75">
                  ({isPre ? "Banco de pruebas / Pruebas iniciales" : isClean ? "Aislado de estaciones de ensamble" : "Asignable a puestos de armado"})
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {canReorder && sectionIdx > 0 && (
                  <button
                    type="button"
                    disabled={reordering}
                    onClick={() => handleMoveStep(sectionList, sectionIdx, 0)}
                    className="text-[10px] font-bold px-2 py-1 rounded-lg bg-white border border-blue-300 text-blue-700 shadow-2xs hover:bg-blue-50 transition flex items-center gap-1"
                    title="Mover al inicio de este bloque"
                  >
                    <ChevronsUp className="w-3 h-3" />
                    <span>Al inicio</span>
                  </button>
                )}
                <span className="text-[10px] text-gray-500 font-semibold">Mover a:</span>
                {!isPre && (
                  <button
                    type="button"
                    onClick={() => handleSetStepCategory(st, "PRE_ASSEMBLY")}
                    className="text-[10px] font-bold px-2 py-1 rounded-lg bg-white border border-purple-300 text-purple-800 shadow-2xs hover:bg-purple-50 transition"
                  >
                    🔬 Pre-ensamblaje
                  </button>
                )}
                {(isPre || isClean) && (
                  <button
                    type="button"
                    onClick={() => handleSetStepCategory(st, "ASSEMBLY")}
                    className="text-[10px] font-bold px-2 py-1 rounded-lg bg-white border border-stone-300 text-stone-800 shadow-2xs hover:bg-stone-50 transition"
                  >
                    ⚙️ Ensamblaje
                  </button>
                )}
                {!isClean && (
                  <button
                    type="button"
                    onClick={() => handleSetStepCategory(st, "CLEANING")}
                    className="text-[10px] font-bold px-2 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-800 shadow-2xs hover:bg-emerald-50 transition"
                  >
                    🧼 Limpieza QC
                  </button>
                )}
              </div>
            </div>

            {st.description && <p className="text-xs text-gray-700 leading-relaxed">{st.description}</p>}
            {st.qc_criteria && (
              <div className="bg-stone-50 border border-stone-200 p-2 rounded-lg text-xs text-stone-900">
                <span className="font-semibold">Criterio QC: </span>{st.qc_criteria}
              </div>
            )}
            {st.media_url && (
              <img src={st.media_url} alt={st.operation} className="w-full max-h-48 object-cover rounded-lg border border-gray-200" />
            )}
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => setEditingItem(st)}
                className="flex-1 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 font-semibold text-xs rounded-lg flex items-center justify-center gap-1.5 transition touch-target"
              >
                <Edit className="w-3.5 h-3.5" />
                <span>Editar Paso</span>
              </button>
              <button
                onClick={() => setStepToDelete(st)}
                className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold text-xs rounded-lg flex items-center justify-center gap-1.5 transition touch-target"
                title="Eliminar este paso"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Eliminar</span>
              </button>
            </div>
          </div>
        )}
      </Card>
    );
  };

  return (
    <div className="space-y-4 fade-in">
      {/* 1. Barra de Gestión de Modelo */}
      <Card className="p-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Selector de Modelo + Resumen de Pasos */}
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="text-xs font-semibold text-gray-500">Modelo:</span>
            <select
              value={selectedModel}
              onChange={(e) => handleSelectModel(e.target.value)}
              className="text-xs font-bold border border-gray-300 rounded-lg px-3 py-2 bg-white text-stone-800 touch-target focus:ring-2 focus:ring-blue-400/20 focus:outline-none shadow-2xs"
            >
              {models.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
            </select>

            <div className="flex items-center gap-1.5 text-xs bg-stone-100 border border-stone-200 px-2.5 py-1.5 rounded-lg text-stone-700">
              <span className="font-bold text-gray-900">{steps.length} pasos</span>
              <span className="text-gray-400">·</span>
              <span className="text-purple-700 font-semibold">{preAssemblySteps.length} pre-ensamblaje</span>
              <span className="text-gray-400">·</span>
              <span className="text-stone-700 font-medium">{assemblySteps.length} ensamblaje</span>
              <span className="text-gray-400">·</span>
              <span className="text-emerald-700 font-semibold">{cleaningSteps.length} limpieza QC</span>
            </div>

          </div>

          {/* Acciones del Modelo: Primario + Mantenimiento */}
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setCreateModelModalOpen(true)}
              className="text-xs bg-[#0071E3] hover:bg-[#0077ED] text-white font-bold px-3 py-2 rounded-xl flex items-center gap-1.5 shadow-sm transition touch-target"
              title="Crear un nuevo modelo de PC"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Nuevo Modelo</span>
            </button>

            {/* Menú de Opciones y Mantenimiento del Modelo */}
            <div className="relative" ref={toolsMenuRef}>
              <button
                type="button"
                onClick={() => setToolsMenuOpen(!toolsMenuOpen)}
                className="text-xs bg-white hover:bg-stone-50 text-stone-700 border border-stone-200 font-semibold px-3 py-2 rounded-xl flex items-center gap-1.5 shadow-2xs transition touch-target"
                title="Mantenimiento de secuencia, auto-clasificación y opciones del modelo"
              >
                <Settings className="w-3.5 h-3.5 text-stone-600" />
                <span>Mantenimiento</span>
                <ChevronDown className={`w-3.5 h-3.5 text-stone-400 transition-transform ${toolsMenuOpen ? "rotate-180" : ""}`} />
              </button>

            {toolsMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-64 bg-white rounded-xl shadow-xl border border-gray-200 py-1.5 z-30 fade-in">
                <div className="px-3 py-1 text-[10px] font-bold uppercase text-gray-400 tracking-wider">
                  Mantenimiento de Pasos
                </div>
                <button
                  type="button"
                  onClick={() => { setToolsMenuOpen(false); handleResequence(); }}
                  className="w-full text-left px-3 py-2 text-xs text-gray-700 hover:bg-stone-50 flex items-center gap-2 transition"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Re-secuenciar pasos (1 a N)</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setToolsMenuOpen(false); handleAutoClassifyCleaning(); }}
                  className="w-full text-left px-3 py-2 text-xs text-gray-700 hover:bg-stone-50 flex items-center gap-2 transition"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Auto-clasificar limpieza QC</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setToolsMenuOpen(false); handleFillMissing("APPEND_MISSING"); }}
                  className="w-full text-left px-3 py-2 text-xs text-gray-700 hover:bg-stone-50 flex items-center gap-2 transition"
                >
                  <FileText className="w-3.5 h-3.5 text-blue-600" />
                  <span>Completar catálogo estándar (52)</span>
                </button>

                <div className="border-t border-gray-100 my-1"></div>
                <div className="px-3 py-1 text-[10px] font-bold uppercase text-rose-500 tracking-wider">
                  Zona de Precaución
                </div>
                <button
                  type="button"
                  onClick={() => { setToolsMenuOpen(false); setConfirmDeleteAll(true); }}
                  disabled={steps.length === 0}
                  className="w-full text-left px-3 py-2 text-xs text-rose-600 hover:bg-rose-50 flex items-center gap-2 transition disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                  <span>Borrar todos los pasos</span>
                </button>
                {models.length > 1 && (
                  <button
                    type="button"
                    onClick={() => { setToolsMenuOpen(false); setModelToDelete(selectedModel); }}
                    className="w-full text-left px-3 py-2 text-xs text-rose-600 hover:bg-rose-50 flex items-center gap-2 transition"
                  >
                    <Trash className="w-3.5 h-3.5 text-rose-500" />
                    <span>Eliminar modelo {selectedModel}</span>
                  </button>
                )}
              </div>
            )}
            </div>
          </div>
        </div>
      </Card>

      {/* 2. Barra de Control Operativo (Vistas, Búsqueda y Acciones del Checklist) */}
      <Card className="p-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Selector de Vistas / Pestañas Segmentadas */}
          <div className="flex items-center gap-1 bg-stone-100 p-1 rounded-xl flex-shrink-0 overflow-x-auto border border-stone-200/60">
            <button
              type="button"
              onClick={() => handleSelectFilterType("GROUPED")}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap ${
                filterType === "GROUPED"
                  ? "bg-white text-stone-900 shadow-2xs"
                  : "text-stone-600 hover:text-stone-900"
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-blue-600" />
              <span>Secciones</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectFilterType("ALL")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 whitespace-nowrap ${
                filterType === "ALL"
                  ? "bg-white text-stone-900 shadow-2xs"
                  : "text-stone-600 hover:text-stone-900"
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5 text-stone-500" />
              <span>Todos ({steps.length})</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectFilterType("PRE_ASSEMBLY")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 whitespace-nowrap ${
                filterType === "PRE_ASSEMBLY"
                  ? "bg-white text-purple-900 shadow-2xs font-bold"
                  : "text-stone-600 hover:text-stone-900"
              }`}
            >
              <Cpu className="w-3.5 h-3.5 text-purple-600" />
              <span>Pre-ensamblaje ({preAssemblySteps.length})</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectFilterType("ASSEMBLY")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 whitespace-nowrap ${
                filterType === "ASSEMBLY"
                  ? "bg-white text-stone-900 shadow-2xs"
                  : "text-stone-600 hover:text-stone-900"
              }`}
            >
              <Wrench className="w-3.5 h-3.5 text-blue-600" />
              <span>Ensamblaje ({assemblySteps.length})</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectFilterType("CLEANING")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 whitespace-nowrap ${
                filterType === "CLEANING"
                  ? "bg-white text-emerald-900 shadow-2xs"
                  : "text-stone-600 hover:text-stone-900"
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              <span>Limpieza QC ({cleaningSteps.length})</span>
            </button>
          </div>

          {/* Buscador Rápido de Pasos */}
          <div className="flex-1 max-w-sm">
            <div className="flex items-center gap-2 bg-stone-50/80 border border-stone-200 rounded-xl px-3 py-1.5 focus-within:ring-2 focus-within:ring-blue-400/20 focus-within:border-blue-500 transition">
              <Search className="w-4 h-4 text-stone-400 flex-shrink-0" />
              <input
                type="text"
                placeholder="Buscar paso por operación, criterio o descripción..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full text-xs bg-transparent focus:outline-none text-stone-800"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm("")}
                  className="text-[10px] text-stone-400 hover:text-stone-600 font-bold px-1"
                >
                  ✕
                </button>
              )}
            </div>
          </div>

          {/* Acciones Derecha: Cápsula Fusionada de Utilidades + 1 Primario Destacado */}
          <div className="flex items-center gap-2 flex-shrink-0">
            {/* Cápsula Segmentada de Archivos (Importar | Exportar | Plantilla) */}
            <div className="inline-flex items-center bg-stone-100 p-0.5 rounded-xl border border-stone-200/80">
              <button
                type="button"
                onClick={() => {
                  const targetCat = filterType === "CLEANING" ? "CLEANING" : "ASSEMBLY";
                  openImportModal(targetCat);
                }}
                className="text-xs font-semibold text-stone-700 hover:text-stone-900 hover:bg-white px-2.5 py-1.5 rounded-lg transition flex items-center gap-1.5"
                title="Importar lista desde archivo Excel, CSV o texto"
              >
                <Upload className="w-3.5 h-3.5 text-stone-500" />
                <span>Importar</span>
              </button>

              <div className="w-[1px] h-3.5 bg-stone-300 mx-0.5"></div>

              <button
                type="button"
                onClick={() => {
                  const targetCat = filterType === "CLEANING" ? "CLEANING" : filterType === "ASSEMBLY" ? "ASSEMBLY" : "ALL";
                  window.open(`${API_BASE}/models/${selectedModel}/export-excel?category=${targetCat}`, "_blank");
                }}
                disabled={steps.length === 0}
                className={`text-xs font-semibold px-2.5 py-1.5 rounded-lg transition flex items-center gap-1.5 ${
                  steps.length === 0
                    ? "text-stone-400 cursor-not-allowed"
                    : "text-stone-700 hover:text-stone-900 hover:bg-white"
                }`}
                title="Exportar pasos actuales a Excel"
              >
                <Download className="w-3.5 h-3.5 text-stone-500" />
                <span>Exportar</span>
              </button>

              <div className="w-[1px] h-3.5 bg-stone-300 mx-0.5"></div>

              <button
                type="button"
                onClick={() => {
                  const targetCat = filterType === "CLEANING" ? "CLEANING" : filterType === "ASSEMBLY" ? "ASSEMBLY" : "ALL";
                  window.open(`${API_BASE}/checklist/template?model_name=${selectedModel}&category=${targetCat}`, "_blank");
                }}
                className="text-xs font-semibold text-stone-700 hover:text-stone-900 hover:bg-white px-2.5 py-1.5 rounded-lg transition flex items-center gap-1.5"
                title="Descargar plantilla oficial Excel vacía para llenar"
              >
                <FileText className="w-3.5 h-3.5 text-stone-500" />
                <span className="hidden sm:inline">Plantilla</span>
              </button>
            </div>

            {/* Único Botón Primario de Acción */}
            <button
              type="button"
              onClick={() => {
                const isClean = filterType === "CLEANING";
                const isPre = filterType === "PRE_ASSEMBLY";
                setEditingItem({
                  model_name: selectedModel,
                  step_number: isPre ? (preAssemblySteps.length + 1) : isClean ? (steps.length + 1) : (assemblySteps.length + 1),
                  operation: "",
                  description: "",
                  qc_criteria: "",
                  media_url: "",
                  is_cleaning: isClean,
                  is_pre_assembly: isPre
                });
              }}
              className="text-xs bg-[#0071E3] hover:bg-[#0077ED] text-white font-bold px-3.5 py-2 rounded-xl flex items-center gap-1.5 shadow-sm transition touch-target"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Nuevo Paso</span>
            </button>
          </div>
        </div>
      </Card>

      {/* ASISTENTE COMPACTO DE CALIDAD (LEY DE TESLER / ERGONOMÍA) */}
      {diagnostics && (
        <Card className={`p-2.5 sm:px-3.5 border transition ${
          diagnostics.is_healthy
            ? "bg-emerald-50/50 border-emerald-300"
            : diagnostics.total_steps === 0
              ? "bg-stone-50 border-stone-300"
              : "bg-amber-50/60 border-amber-300"
        }`}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className={`p-1.5 rounded-lg flex-shrink-0 ${
                diagnostics.is_healthy ? "bg-emerald-100 text-emerald-700" : diagnostics.total_steps === 0 ? "bg-stone-200 text-blue-600" : "bg-amber-100 text-amber-700"
              }`}>
                {diagnostics.is_healthy ? (
                  <ShieldCheck className="w-4 h-4" />
                ) : diagnostics.total_steps === 0 ? (
                  <ClipboardList className="w-4 h-4" />
                ) : (
                  <AlertTriangle className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-bold text-stone-900 truncate">
                    Control de Calidad: {selectedModel}
                  </span>
                  {diagnostics.is_healthy ? (
                    <span className="text-[11px] font-bold text-emerald-800 bg-emerald-100 border border-emerald-300 px-2 py-0.2 rounded-full flex items-center gap-1">
                      <Check className="w-3 h-3 text-emerald-600" />
                      <span>Secuencia Completa y Continua</span>
                    </span>
                  ) : (diagnostics.missing_in_sequence?.length || 0) > 0 ? (
                    <span className="text-[11px] font-bold text-rose-800 bg-rose-100 border border-rose-300 px-2 py-0.2 rounded-full">
                      ⚠️ {(diagnostics.missing_in_sequence?.length || 0)} pasos faltantes en secuencia
                    </span>
                  ) : diagnostics.total_steps === 0 ? (
                    <span className="text-[11px] font-bold text-stone-800 bg-stone-200 border border-stone-300 px-2 py-0.2 rounded-full">
                      Modelo sin pasos
                    </span>
                  ) : (
                    <span className="text-[11px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-2 py-0.2 rounded-full">
                      {(diagnostics.recommendations?.length || 0)} sugerencia(s)
                    </span>
                  )}
                  {(diagnostics.recommendations?.length || 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowDiagnosticDetails(!showDiagnosticDetails)}
                      className="text-[11px] font-bold text-amber-900 underline hover:text-amber-700 ml-1"
                    >
                      {showDiagnosticDetails ? "Ocultar sugerencias ▲" : "Ver sugerencias ▼"}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Acciones de reparación directa */}
            <div className="flex items-center gap-2 flex-wrap flex-shrink-0">
              {(diagnostics.missing_in_sequence?.length || 0) > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleResequence}
                    disabled={processingAction === "resequence"}
                    className="px-2.5 py-1 bg-stone-800 hover:bg-stone-900 text-white rounded-lg text-xs font-bold shadow-xs flex items-center gap-1 transition touch-target"
                  >
                    {processingAction === "resequence" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                    <span>Re-secuenciar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleFillMissing("APPEND_MISSING")}
                    disabled={processingAction === "fill"}
                    className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center gap-1 transition touch-target"
                  >
                    {processingAction === "fill" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                    <span>Rellenar Faltantes</span>
                  </button>
                </>
              )}

              {diagnostics.total_steps === 0 && (
                <button
                  type="button"
                  onClick={() => handleFillMissing("REPLACE")}
                  disabled={processingAction === "fill"}
                  className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center gap-1 transition touch-target"
                >
                  {processingAction === "fill" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                  <span>Cargar Catálogo (52)</span>
                </button>
              )}

              {diagnostics.total_steps > 0 && diagnostics.total_steps < 52 && (diagnostics.missing_in_sequence?.length || 0) === 0 && (
                <button
                  type="button"
                  onClick={() => handleFillMissing("APPEND_MISSING")}
                  disabled={processingAction === "fill"}
                  className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold shadow-xs flex items-center gap-1 transition touch-target"
                  title="Incorporar pasos restantes del catálogo maestro de 52 pasos"
                >
                  {processingAction === "fill" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlusCircle className="w-3.5 h-3.5" />}
                  <span>+ Añadir Pasos Estándar ({52 - diagnostics.total_steps})</span>
                </button>
              )}
            </div>
          </div>

          {/* Recomendaciones detalladas expandibles */}
          {showDiagnosticDetails && (diagnostics.recommendations?.length || 0) > 0 && (
            <div className="mt-2 pt-2 border-t border-amber-200 text-xs text-stone-700 space-y-1 fade-in">
              <span className="text-[11px] font-bold text-amber-900 uppercase tracking-wide block">Sugerencias del Catálogo:</span>
              <ul className="list-disc list-inside space-y-0.5 text-xs text-stone-600">
                {diagnostics.recommendations.map((rec, i) => (
                  <li key={i}>{rec}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      {/* Lista de pasos o Estado Vacío */}
      {steps.length === 0 ? (
        <Card className="p-8 text-center border-dashed border-2">
          <div className="w-14 h-14 rounded-full bg-stone-100 text-blue-600 flex items-center justify-center mx-auto mb-3">
            <ClipboardList className="w-7 h-7" />
          </div>
          <h3 className="text-sm font-bold text-gray-900">Checklist vacío para {selectedModel}</h3>
          <p className="text-xs text-gray-500 mt-1 max-w-md mx-auto leading-relaxed">
            Este modelo actualmente no tiene pasos registrados. Puedes cargar la <strong>Plantilla Oficial</strong> completa de 52 pasos en un clic, descargar la plantilla Excel, o agregarlos manualmente uno por uno.
          </p>
          <div className="flex items-center justify-center gap-2 mt-5 flex-wrap">
            <button
              onClick={() => handleFillMissing("REPLACE")}
              disabled={processingAction === "fill"}
              className="text-xs bg-blue-600 hover:bg-blue-700 text-white font-semibold px-3.5 py-2.5 rounded-xl flex items-center gap-1.5 shadow transition touch-target"
            >
              {processingAction === "fill" ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              <span>Cargar Pasos Estándar</span>
            </button>
            <button
              onClick={() => window.open(`${API_BASE}/checklist/template?model_name=${selectedModel}`, "_blank")}
              className="text-xs bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-semibold px-3.5 py-2.5 rounded-xl flex items-center gap-1.5 transition touch-target"
            >
              <Download className="w-4 h-4" />
              <span>Descargar Plantilla Excel</span>
            </button>
            <button
              onClick={() => setImportModalOpen(true)}
              className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-3.5 py-2.5 rounded-xl flex items-center gap-1.5 shadow transition touch-target"
            >
              <Upload className="w-4 h-4" />
              <span>Importar Archivo</span>
            </button>
            <button
              onClick={() => setEditingItem({
                model_name: selectedModel,
                step_number: 1,
                operation: "",
                description: "",
                qc_criteria: "",
                media_url: "",
                is_cleaning: false
              })}
              className="text-xs bg-gray-100 hover:bg-gray-200 text-gray-800 font-semibold px-3.5 py-2.5 rounded-xl flex items-center gap-1.5 transition touch-target"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo Paso Manual</span>
            </button>
          </div>
        </Card>
      ) : filteredStepsToRender.length === 0 && filterType !== "GROUPED" ? (
        <Card className="p-6 text-center text-xs text-gray-500">
          No se encontraron pasos que coincidan con la búsqueda o filtro seleccionado.
        </Card>
      ) : filterType === "GROUPED" ? (
        <div className="space-y-6">
          {/* BLOQUE PRE-ENSAMBLAJE (BANCO DE PRUEBAS) */}
          <div className="space-y-3">
            <div className="bg-purple-50/40 border border-purple-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-purple-600 text-white flex items-center justify-center flex-shrink-0 shadow-xs">
                  <Cpu className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-xs font-bold text-purple-950 flex items-center gap-1.5">
                      <span>Módulo Exclusivo de Pre-ensamblaje (Banco de Pruebas)</span>
                      <span className="text-[10px] font-bold text-purple-700 bg-purple-100 border border-purple-300 px-2 py-0.5 rounded-full">
                        Exclusivo
                      </span>
                    </h3>
                    <Badge variant="warning">{filteredPreAssembly.length} pasos de pre-ensamblado</Badge>
                    <button
                      type="button"
                      onClick={() => handleSelectFilterType("PRE_ASSEMBLY")}
                      className="text-[11px] font-semibold text-purple-800 hover:underline ml-1"
                      title="Abrir vista exclusiva de Pre-ensamblaje"
                    >
                      Aislar apartado →
                    </button>
                  </div>
                  <p className="text-[11px] text-purple-800 mt-0.5">
                    Pasos técnicos iniciales (MemTest, Instalación de SO, OCCT, Drivers, Temperatura). <strong>Asignable al puesto de pre-ensamble</strong>.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap self-start sm:self-center">
                <button
                  type="button"
                  onClick={() => setEditingItem({
                    model_name: selectedModel,
                    step_number: preAssemblySteps.length + 1,
                    operation: "",
                    description: "",
                    qc_criteria: "",
                    media_url: "",
                    is_cleaning: false,
                    is_pre_assembly: true
                  })}
                  className="text-xs bg-purple-700 hover:bg-purple-800 text-white font-bold px-3 py-1.5 rounded-lg flex items-center gap-1 shadow-xs transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Nuevo Paso de Pre-ensamblaje</span>
                </button>
              </div>
            </div>

            {filteredPreAssembly.length === 0 ? (
              <Card className="p-6 text-center border-dashed border-purple-200 bg-purple-50/20">
                <div className="w-10 h-10 rounded-full bg-purple-100 text-purple-600 flex items-center justify-center mx-auto mb-2">
                  <Cpu className="w-5 h-5" />
                </div>
                <p className="text-xs font-bold text-gray-800">Aún no hay pasos de pre-ensamblaje en este modelo</p>
                <p className="text-[11px] text-gray-500 max-w-sm mx-auto mt-1 mb-3">
                  Puedes agregar pasos de banco de pruebas (MemTest, Instalación SO, OCCT, Drivers, Temperatura).
                </p>
                <button
                  type="button"
                  onClick={() => setEditingItem({
                    model_name: selectedModel,
                    step_number: 1,
                    operation: "Prueba de Memoria RAM (MemTest)",
                    description: "Realizar prueba de diagnóstico con MemTest en banco de pruebas.",
                    qc_criteria: "Fotografía de pantalla mostrando prueba finalizada con 0 errores.",
                    media_url: "",
                    is_cleaning: false,
                    is_pre_assembly: true
                  })}
                  className="text-xs bg-purple-700 hover:bg-purple-800 text-white font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 shadow-xs transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Crear Primer Paso de Pre-ensamblaje</span>
                </button>
              </Card>
            ) : (
              <div className="space-y-2">
                {filteredPreAssembly.map((st, idx) => renderStepCard(st, idx, "pre_assembly"))}
              </div>
            )}
          </div>

          {/* BLOQUE 1: PASOS NORMALES DE ENSAMBLAJE */}
          <div className="space-y-3">
            <div className="bg-stone-50 border border-stone-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center flex-shrink-0 shadow-xs">
                  <Wrench className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-xs font-bold text-gray-900">
                      Pasos Normales de Ensamblaje
                    </h3>
                    <Badge variant="info">{filteredAssembly.length} pasos</Badge>
                    <button
                      type="button"
                      onClick={() => handleSelectFilterType("ASSEMBLY")}
                      className="text-[11px] font-semibold text-blue-600 hover:underline ml-1"
                      title="Abrir vista exclusiva de Ensamblaje con su propia ruta (/checklists/ensamblaje)"
                    >
                      Aislar apartado →
                    </button>
                  </div>
                  <p className="text-[11px] text-gray-600 mt-0.5">
                    Pasos de armado físico, cableado y configuración asignados a las estaciones de trabajo de los técnicos.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap self-start sm:self-center">
                <button
                  type="button"
                  onClick={() => setEditingItem({
                    model_name: selectedModel,
                    step_number: assemblySteps.length + 1,
                    operation: "",
                    description: "",
                    qc_criteria: "",
                    media_url: "",
                    is_cleaning: false
                  })}
                  className="text-xs bg-blue-600 hover:bg-blue-700 text-white font-bold px-3 py-1.5 rounded-lg flex items-center gap-1 shadow-xs transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Nuevo Paso de Ensamblaje</span>
                </button>
              </div>
            </div>

            {filteredAssembly.length === 0 ? (
              <Card className="p-6 text-center text-xs text-gray-500 border-dashed">
                No hay pasos normales de ensamblaje registrados para este filtro.
              </Card>
            ) : (
              <div className="space-y-2">
                {filteredAssembly.map((st, idx) => renderStepCard(st, idx, "assembly"))}
              </div>
            )}
          </div>

          {/* BLOQUE 2: BLOQUE EXCLUSIVO DE PASOS DE LIMPIEZA */}
          <div className="space-y-3">
            <div className="bg-emerald-50/30 border border-emerald-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center flex-shrink-0 shadow-xs">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
                      <span>Bloque Exclusivo de Pasos de Limpieza (QC Obligatorio)</span>
                      <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 border border-emerald-300 px-2 py-0.5 rounded-full">
                        Exclusivo
                      </span>
                    </h3>
                    <Badge variant="success">{filteredCleaning.length} pasos de limpieza</Badge>
                    <button
                      type="button"
                      onClick={() => handleSelectFilterType("CLEANING")}
                      className="text-[11px] font-semibold text-emerald-800 hover:underline ml-1"
                      title="Abrir vista exclusiva de Limpieza QC con su propia ruta (/checklists/limpieza)"
                    >
                      Aislar apartado →
                    </button>
                  </div>
                  <p className="text-[11px] text-emerald-800 mt-0.5">
                    Pasos reservados exclusivamente para limpieza profunda, microfibra, soplado y desprotección. <strong>NO</strong> se mezclan en las estaciones de ensamblaje.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap self-start sm:self-center">
                <button
                  type="button"
                  onClick={() => setEditingItem({
                    model_name: selectedModel,
                    step_number: steps.length + 1,
                    operation: "Limpieza profunda de equipo",
                    description: "Retiro de película protectora, limpieza con alcohol isopropílico y paño de microfibra.",
                    qc_criteria: "Equipo 100% libre de huellas, residuos, adhesivos y polvo.",
                    media_url: "",
                    is_cleaning: true
                  })}
                  className="text-xs bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-3 py-1.5 rounded-lg flex items-center gap-1 shadow-xs transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Nuevo Paso</span>
                </button>
              </div>
            </div>

            {filteredCleaning.length === 0 ? (
              <Card className="p-6 text-center border-dashed border-emerald-200 bg-emerald-50/20">
                <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto mb-2">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <p className="text-xs font-bold text-gray-800">Aún no hay pasos de limpieza en este modelo</p>
                <p className="text-[11px] text-gray-500 max-w-sm mx-auto mt-1 mb-3">
                  Puedes importar pasos de limpieza desde Excel, agregar un paso manual o detectar palabras clave.
                </p>
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => openImportModal("CLEANING")}
                    className="text-xs bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 shadow-xs transition"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Importar Pasos de Limpieza</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAutoClassifyCleaning}
                    disabled={processingAction === "classify-cleaning"}
                    className="text-xs bg-white hover:bg-emerald-50 text-emerald-900 border border-emerald-300 font-semibold px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 shadow-2xs transition"
                  >
                    {processingAction === "classify-cleaning" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />}
                    <span>Auto-detectar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => window.open(`${API_BASE}/checklist/template?model_name=${selectedModel}&category=CLEANING`, "_blank")}
                    className="text-xs bg-white hover:bg-stone-50 text-stone-700 border border-stone-300 font-semibold px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 shadow-2xs transition"
                  >
                    <Download className="w-3.5 h-3.5 text-stone-600" />
                    <span>Descargar Plantilla</span>
                  </button>
                </div>
              </Card>
            ) : (
              <div className="space-y-2">
                {filteredCleaning.map((st, idx) => renderStepCard(st, idx, "cleaning"))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {filterType === "PRE_ASSEMBLY" && (
            <div className="p-3 bg-purple-50 border border-purple-200 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-purple-600" />
                <span className="font-bold text-purple-950">Módulo de Pre-ensamblaje (Banco de Pruebas)</span>
                <span className="text-purple-700 font-normal">({filteredPreAssembly.length} pasos)</span>
              </div>
              <button
                type="button"
                onClick={() => setFilterType("GROUPED")}
                className="text-xs font-semibold text-purple-800 hover:text-purple-950 flex items-center gap-1 transition"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Ver vista por secciones</span>
              </button>
            </div>
          )}
          {filterType === "ASSEMBLY" && (
            <div className="p-3 bg-stone-100 border border-stone-200 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-blue-600" />
                <span className="font-bold text-stone-900">Apartado de Ensamblaje</span>
                <span className="text-stone-500 font-normal">({filteredAssembly.length} pasos)</span>
              </div>
              <button
                type="button"
                onClick={() => setFilterType("GROUPED")}
                className="text-xs font-semibold text-blue-600 hover:text-[#0077ED] flex items-center gap-1 transition"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Ver vista por secciones</span>
              </button>
            </div>
          )}
          {filterType === "CLEANING" && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span className="font-bold text-emerald-950">Apartado de Limpieza QC</span>
                <span className="text-emerald-700 font-normal">({filteredCleaning.length} pasos)</span>
              </div>
              <button
                type="button"
                onClick={() => setFilterType("GROUPED")}
                className="text-xs font-semibold text-emerald-800 hover:text-emerald-950 flex items-center gap-1 transition"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Ver vista por secciones</span>
              </button>
            </div>
          )}
          {filteredStepsToRender.map((st, idx) => {
            const prevStep = idx > 0 ? filteredStepsToRender[idx - 1] : null;
            const hasGapBefore = filterType === "ALL" && prevStep && st.step_number > prevStep.step_number + 1;
            const gapCount = hasGapBefore ? (st.step_number - prevStep.step_number - 1) : 0;

            return (
              <React.Fragment key={st.step_number || st.id || idx}>
                {hasGapBefore && (
                  <div className="p-2.5 bg-amber-50/90 border border-dashed border-amber-300 rounded-xl flex items-center justify-between gap-2 text-xs text-amber-950 my-1 fade-in">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                      <span className="font-semibold">
                        Salto numérico: Faltan {gapCount} paso(s) entre #{prevStep.step_number} y #{st.step_number}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={handleResequence}
                        disabled={processingAction === "resequence"}
                        className="px-2 py-1 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg text-[10px] font-bold shadow-2xs transition"
                        title="Renumerar para que sea continuo"
                      >
                        <span className="flex items-center gap-1"><RotateCcw className="w-3 h-3 text-stone-600" /> Re-secuenciar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFillMissing("APPEND_MISSING")}
                        disabled={processingAction === "fill"}
                        className="px-2 py-1 bg-blue-600 hover:bg-blue-600 text-white rounded-lg text-[10px] font-bold shadow-2xs transition"
                        title="Rellenar los pasos estándar correspondientes"
                      >
                        <span className="flex items-center gap-1"><ShieldCheck className="w-3 h-3 text-white" /> Rellenar</span>
                      </button>
                    </div>
                  </div>
                )}
                {renderStepCard(st, idx)}
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* Modal de Edición de Paso */}
      {editingItem && (
        <ChecklistStepModal
          item={editingItem}
          onClose={() => setEditingItem(null)}
          onDelete={(id) => {
            handleDeleteSingleStep(id, editingItem.step_number);
            setEditingItem(null);
          }}
          onSave={async (saved) => {
            const res = await fetch(`${API_BASE}/models/${selectedModel}/checklist`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(saved)
            });
            if (!res.ok) {
              const errData = await res.json().catch(() => ({}));
              notify?.(errData.detail || "Error al guardar paso", "danger");
              return;
            }
            notify("Paso guardado correctamente");
            setEditingItem(null);
            loadSteps();
            onRefreshModels?.();
          }}
        />
      )}

      {/* Modal Importar Pasos con Plantilla */}
      {importModalOpen && (
        <ImportChecklistModal
          modelName={selectedModel}
          category={importCategory}
          onClose={() => setImportModalOpen(false)}
          onSuccess={() => {
            loadSteps();
            onRefreshModels?.();
          }}
          notify={notify}
        />
      )}

      {/* Modal Confirmación: Borrar Todos los Pasos */}
      {confirmDeleteAll && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 fade-in backdrop-blur-sm">
          <div className="bg-white rounded-2xl w-full max-w-sm overflow-hidden shadow-2xl border border-gray-100 p-5 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-900">¿Eliminar todos los pasos?</h3>
              <p className="text-xs text-gray-500 mt-1">
                Modelo: <span className="font-bold text-blue-600">{selectedModel}</span> · <span className="font-semibold text-gray-700">{steps.length} pasos</span>
              </p>
            </div>
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-left flex items-start gap-2 text-rose-800">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
              <p className="text-[11px] leading-tight">
                Esta acción vaciará el checklist completo de este modelo. Puedes respaldar los pasos exportándolos a Excel antes de continuar.
              </p>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteAll(false)}
                disabled={isDeletingAll}
                className="flex-1 py-2.5 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-xl transition touch-target"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleDeleteAllSteps}
                disabled={isDeletingAll}
                className="flex-1 py-2.5 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl shadow transition touch-target flex items-center justify-center gap-1.5"
              >
                {isDeletingAll ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Borrando...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Sí, borrar todos</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Crear Nuevo Modelo */}
      <CreateModelModal
        isOpen={createModelModalOpen}
        onClose={() => setCreateModelModalOpen(false)}
        onSuccess={(newModelName) => {
          onRefreshModels?.();
          handleSelectModel(newModelName);
        }}
        existingModels={models}
        notify={notify}
      />

      {/* Modal Confirmar Eliminar Paso */}
      {stepToDelete && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 fade-in backdrop-blur-sm">
          <div className="bg-white rounded-2xl w-full max-w-sm overflow-hidden shadow-2xl border border-gray-100 p-5 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-900">¿Eliminar el paso #{stepToDelete.step_number}?</h3>
              <p className="text-xs text-gray-600 mt-1 line-clamp-2">
                {stepToDelete.operation || stepToDelete.description}
              </p>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStepToDelete(null)}
                disabled={isDeletingStep}
                className="flex-1 py-2.5 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-xl transition touch-target"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={executeDeleteSingleStep}
                disabled={isDeletingStep}
                className="flex-1 py-2.5 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl shadow transition touch-target flex items-center justify-center gap-1.5"
              >
                {isDeletingStep ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Eliminando...</span>
                  </>
                ) : (
                  <span>Eliminar</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Confirmar Eliminar Modelo */}
      {modelToDelete && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 fade-in backdrop-blur-sm">
          <div className="bg-white rounded-2xl w-full max-w-sm overflow-hidden shadow-2xl border border-gray-100 p-5 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-900">¿Eliminar modelo '{modelToDelete}'?</h3>
              <p className="text-xs text-rose-600 font-semibold mt-1">
                Esta acción eliminará permanentemente el modelo y todos sus pasos asociados.
              </p>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setModelToDelete(null)}
                disabled={processingAction === 'delete-model'}
                className="flex-1 py-2.5 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-xl transition touch-target"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={executeDeleteModel}
                disabled={processingAction === 'delete-model'}
                className="flex-1 py-2.5 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl shadow transition touch-target flex items-center justify-center gap-1.5"
              >
                {processingAction === 'delete-model' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Eliminando...</span>
                  </>
                ) : (
                  <span>Eliminar permanentemente</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// =============================================
// 4. ESPACIO DE TRABAJO DEL OPERARIO (CON SELECCIÓN LIBRE, DERIVACIÓN Y FOTO-VERIFICACIÓN)
// =============================================
