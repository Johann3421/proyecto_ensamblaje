import React, { useState, useEffect, useMemo } from 'react';
import confetti from 'canvas-confetti';
import { Check, CheckCircle, AlertTriangle, AlertCircle, Loader2, Play, Video, Coffee, Inbox, Shield, RefreshCw, ShieldCheck, PlayCircle, ArrowRightCircle, ClipboardList, Users, Camera, Layers, Zap, Monitor, Clock, Timer, Trash2, X } from 'lucide-react';
import { API_BASE } from '../utils/api';
import Card from '../components/Card';
import CameraCaptureModal from '../modals/CameraCaptureModal';
import ReassignStepModal from '../modals/ReassignStepModal';
import TransferUnitModal from '../modals/TransferUnitModal';
import SupervisorAuditModal from '../modals/SupervisorAuditModal';
import { formatStepNumbersRange } from '../utils/steps';
import { formatPeruTime, formatPeruDate, formatPeruDateTime, formatDuration } from '../utils/timeFormat';
import { registerBackHandler } from '../utils/backHandler';
import { hapticTap, hapticSuccess, hapticWarning, hapticError, hapticSelection } from '../utils/haptics';

export default function OperatorWorkspaceView({ workspace, currentUser, onOpenMedia, onOpenIssue, onPreviewPhoto, onSelectUnit, onSelectOrder, onSelectStation, onRefresh, notify }) {
  if (!workspace || !workspace.active) {
    return (
      <Card className="p-8 text-center max-w-sm mx-auto">
        <Coffee className="w-12 h-12 text-amber-500 mx-auto mb-3" />
        <h3 className="text-sm font-bold text-gray-900">Sin Tareas Asignadas</h3>
        <p className="text-xs text-gray-500 mt-1">{workspace?.message || 'El administrador no ha lanzado un lote o no estás asignado.'}</p>
        <button onClick={onRefresh} className="mt-4 text-xs bg-blue-600 text-white px-4 py-2 rounded-lg font-semibold touch-target">
          Comprobar Nuevamente
        </button>
      </Card>
    );
  }

  const { 
    assignment, 
    order, 
    available_orders = [], 
    station_steps = [], 
    transferred_out_steps = [], 
    pending_prior_steps = [], 
    all_stations = [], 
    active_unit, 
    units_in_station = [], 
    completed_step_numbers = [], 
    completed_step_logs = [], 
    queue_units = [], 
    completed_units = [],
    is_support_operator = false,
    supervisor_audit = null,
    user_assigned_stations = []
  } = workspace;

  const [completedSteps, setCompletedSteps] = useState(completed_step_numbers || []);
  const [stepLogsMap, setStepLogsMap] = useState({});
  const [operatorStepLogsMap, setOperatorStepLogsMap] = useState({});
  const [supervisorStepLogsMap, setSupervisorStepLogsMap] = useState({});
  const [technicianDoneSteps, setTechnicianDoneSteps] = useState([]);
  const [supervisorDoneSteps, setSupervisorDoneSteps] = useState([]);
  const [submittingStep, setSubmittingStep] = useState(null);
  const [finishingUnit, setFinishingUnit] = useState(false);
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [reassignStepModalData, setReassignStepModalData] = useState(null);
  const [photoStepModal, setPhotoStepModal] = useState(null);
  const [supervisorPhotoStepModal, setSupervisorPhotoStepModal] = useState(null);
  const [requirePhotoVerification, setRequirePhotoVerification] = useState(true);
  const [supervisorAuditModalOpen, setSupervisorAuditModalOpen] = useState(false);
  const [activeSupervisorAudit, setActiveSupervisorAudit] = useState(supervisor_audit);
  const [showSupervisorGuide, setShowSupervisorGuide] = useState(false);
  const [confirmRemoveImageStep, setConfirmRemoveImageStep] = useState(null);

  const isSupervisorUser = useMemo(() => {
    if (currentUser?.role === 'SUPERVISOR' || currentUser?.role === 'ADMIN') return true;
    if (!order?.supervisor_id) return false;
    const supIds = order.supervisor_id.split(',').map(s => s.trim().toUpperCase());
    return supIds.includes((currentUser.id || "").toUpperCase()) || supIds.includes((currentUser.name || "").toUpperCase());
  }, [currentUser, order?.supervisor_id]);

  const isAssignedTechToCurrentStation = assignment?.user_id === currentUser.id || assignment?.secondary_user_id === currentUser.id;
  const isSupervisorMode = Boolean(
    workspace.is_supervisor_mode || 
    assignment.is_supervisor_station || 
    assignment.station_number === 0
  );

  const isHistorical = Boolean(
    !isSupervisorMode && 
    active_unit && 
    assignment?.station_number && 
    active_unit.current_station > assignment.station_number
  );

  useEffect(() => {
    setActiveSupervisorAudit(supervisor_audit || null);
  }, [supervisor_audit, active_unit?.unit_number]);

  // Interceptar botón Atrás (Android/Móvil) para cerrar modales o volver a la PC activa
  useEffect(() => {
    return registerBackHandler(() => {
      if (confirmRemoveImageStep) {
        setConfirmRemoveImageStep(null);
        return true;
      }
      if (photoStepModal) {
        setPhotoStepModal(null);
        return true;
      }
      if (supervisorPhotoStepModal) {
        setSupervisorPhotoStepModal(null);
        return true;
      }
      if (transferModalOpen) {
        setTransferModalOpen(false);
        return true;
      }
      if (reassignStepModalData) {
        setReassignStepModalData(null);
        return true;
      }
      if (supervisorAuditModalOpen) {
        setSupervisorAuditModalOpen(false);
        return true;
      }
      // Si el operario está consultando una PC histórica despachada, volver a la PC activa de su estación
      if (isHistorical && units_in_station && units_in_station.length > 0) {
        localStorage.setItem('qc_active_unit', units_in_station[0].unit_number);
        onSelectUnit && onSelectUnit(units_in_station[0].unit_number);
        return true;
      }
      return false;
    });
  }, [
    confirmRemoveImageStep, photoStepModal, supervisorPhotoStepModal, transferModalOpen,
    reassignStepModalData, supervisorAuditModalOpen, isHistorical,
    units_in_station, onSelectUnit
  ]);

  useEffect(() => {
    // Si estamos en modo supervisor, completedSteps refleja los pasos certificados por el supervisor.
    // Si estamos en modo técnico, completedSteps refleja estrictamente los pasos verificados por el técnico.
    const techSteps = workspace.technician_step_numbers || (isSupervisorMode ? [] : (completed_step_numbers || []));
    const supSteps = workspace.supervisor_step_numbers || (isSupervisorMode ? (completed_step_numbers || []) : []);
    
    setTechnicianDoneSteps(techSteps);
    setSupervisorDoneSteps(supSteps);
    setCompletedSteps(isSupervisorMode ? supSteps : techSteps);

    const opMap = {};
    (completed_step_logs || []).forEach(l => {
      if (!l.is_supervisor_verified) {
        opMap[l.step_number] = l;
      }
    });
    setOperatorStepLogsMap(opMap);

    const supMap = {};
    (workspace.supervisor_step_logs || []).forEach(l => {
      supMap[l.step_number] = l;
    });
    (completed_step_logs || []).forEach(l => {
      if (l.is_supervisor_verified) {
        supMap[l.step_number] = l;
      }
    });
    setSupervisorStepLogsMap(supMap);
    setStepLogsMap({ ...supMap, ...opMap });
  }, [completed_step_numbers, completed_step_logs, workspace.supervisor_step_logs, workspace.technician_step_numbers, workspace.supervisor_step_numbers, active_unit?.unit_number, isSupervisorMode]);

  // Deduplicación reactiva infalible de pasos de la estación
  const uniqueStationSteps = useMemo(() => {
    const map = new Map();
    (station_steps || []).forEach(s => {
      if (!map.has(s.step_number)) {
        map.set(s.step_number, s);
      }
    });
    return Array.from(map.values()).sort((a, b) => a.step_number - b.step_number);
  }, [station_steps]);

  // Deduplicación reactiva de pasos heredados pendientes (excluye duplicados y pasos de la estación actual)
  const filteredPendingPriorSteps = useMemo(() => {
    const stationStepNums = new Set(uniqueStationSteps.map(s => s.step_number));
    const map = new Map();
    (pending_prior_steps || []).forEach(s => {
      if (!stationStepNums.has(s.step_number) && !map.has(s.step_number)) {
        map.set(s.step_number, s);
      }
    });
    return Array.from(map.values()).sort((a, b) => a.step_number - b.step_number);
  }, [pending_prior_steps, uniqueStationSteps]);

  const totalStationSteps = uniqueStationSteps.length;
  const lastStationStep = uniqueStationSteps[uniqueStationSteps.length - 1];
  const stepsMissingPhotos = useMemo(() => {
    return uniqueStationSteps.filter(s => {
      const opPhoto = operatorStepLogsMap[s.step_number]?.photo_url;
      const supPhoto = supervisorStepLogsMap[s.step_number]?.photo_url;
      const genPhoto = stepLogsMap[s.step_number]?.photo_url;
      return !(opPhoto || supPhoto || genPhoto);
    });
  }, [uniqueStationSteps, operatorStepLogsMap, supervisorStepLogsMap, stepLogsMap]);
  const hasLastStepPhoto = lastStationStep ? Boolean(operatorStepLogsMap[lastStationStep.step_number]?.photo_url || supervisorStepLogsMap[lastStationStep.step_number]?.photo_url || stepLogsMap[lastStationStep.step_number]?.photo_url) : false;
  const allStepsHavePhoto = totalStationSteps > 0 && stepsMissingPhotos.length === 0;
  const allStepsDone = totalStationSteps > 0 && uniqueStationSteps.every(s => 
    technicianDoneSteps.includes(s.step_number) || supervisorDoneSteps.includes(s.step_number) || Boolean(stepLogsMap[s.step_number])
  );
  const isStationComplete = allStepsDone && allStepsHavePhoto;

  // Pasos certificados oficialmente por el supervisor
  const supervisorVerifiedCount = useMemo(() => {
    return uniqueStationSteps.filter(s => supervisorDoneSteps.includes(s.step_number) || Boolean(supervisorStepLogsMap[s.step_number])).length;
  }, [uniqueStationSteps, supervisorDoneSteps, supervisorStepLogsMap]);

  // Pasos completados por los técnicos de planta
  const technicianVerifiedCount = useMemo(() => {
    return uniqueStationSteps.filter(s => technicianDoneSteps.includes(s.step_number)).length;
  }, [uniqueStationSteps, technicianDoneSteps]);

  // isSupervisorUser moved to top memo

  // Pasos específicos asignados para supervisión en esta orden
  const supervisedStepsSet = useMemo(() => {
    if (!order?.supervisor_steps) return null;
    const nums = order.supervisor_steps.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
    return nums.length > 0 ? new Set(nums) : null;
  }, [order?.supervisor_steps]);

  const [filterSupervisorOnly, setFilterSupervisorOnly] = useState(false);

  // Pasos de la estación filtrados si el supervisor activa su filtro personal
  const displayedStationSteps = useMemo(() => {
    if (isSupervisorMode) return uniqueStationSteps;
    if (!filterSupervisorOnly || !supervisedStepsSet) return uniqueStationSteps;
    return uniqueStationSteps.filter(s => supervisedStepsSet.has(s.step_number));
  }, [uniqueStationSteps, filterSupervisorOnly, supervisedStepsSet, isSupervisorMode]);

  // Primer paso pendiente para Hero Mode y Barra Rápida en Thumb Zone
  const activePendingStep = useMemo(() => {
    if (!uniqueStationSteps || uniqueStationSteps.length === 0) return null;
    if (isSupervisorMode) {
      return uniqueStationSteps.find(st => !supervisorDoneSteps.includes(st.step_number) && !supervisorStepLogsMap[st.step_number]) || null;
    }
    return uniqueStationSteps.find(st => !technicianDoneSteps.includes(st.step_number) && !operatorStepLogsMap[st.step_number]) || null;
  }, [uniqueStationSteps, technicianDoneSteps, supervisorDoneSteps, operatorStepLogsMap, supervisorStepLogsMap, isSupervisorMode]);

  // Modo de visualización de Checklist (Fase 2: Enfoque 1 a 1 vs Lista Completa)
  const [checklistMode, setChecklistMode] = useState(() => {
    return typeof window !== 'undefined' && window.innerWidth < 768 ? 'focus' : 'all';
  });
  const [focusedStepNumber, setFocusedStepNumber] = useState(null);

  // Sincronizar el paso enfocado al cambiar de PC o si el activo cambia
  useEffect(() => {
    if (activePendingStep) {
      setFocusedStepNumber(activePendingStep.step_number);
    } else if (displayedStationSteps.length > 0) {
      setFocusedStepNumber(displayedStationSteps[0].step_number);
    }
  }, [active_unit?.unit_number, activePendingStep?.step_number]);

  const focusedStep = useMemo(() => {
    if (!displayedStationSteps || displayedStationSteps.length === 0) return null;
    return displayedStationSteps.find(s => s.step_number === focusedStepNumber) || activePendingStep || displayedStationSteps[0];
  }, [displayedStationSteps, focusedStepNumber, activePendingStep]);

  const executeUncheckStep = async (step, mode = "operator") => {
    if (!step) return;
    if (mode === "supervisor") {
      try {
        setSubmittingStep(step.step_number);
        const res = await fetch(`${API_BASE}/operator/uncheck-step`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            order_id: order.order_id,
            unit_number: active_unit.unit_number,
            step_number: step.step_number,
            station_number: step.origin_station_number || assignment.station_number,
            user_id: currentUser.id,
            user_name: currentUser.name,
            reason: "Visto Bueno de supervisión retirado para corrección"
          })
        });
        if (!res.ok) throw new Error("Error al retirar visto bueno del supervisor");
        setSupervisorDoneSteps(prev => prev.filter(num => num !== step.step_number));
        setCompletedSteps(prev => prev.filter(num => num !== step.step_number));
        setSupervisorStepLogsMap(prev => {
          const updated = { ...prev };
          delete updated[step.step_number];
          return updated;
        });
        hapticWarning();
        notify(`↩ Imagen y V°B° del Paso #${step.step_number} retirados`);
      } catch (err) {
        hapticError();
        if (notify) notify(err.message || "Error al retirar supervisión", "danger");
      } finally {
        setSubmittingStep(null);
      }
      return;
    }

    try {
      setSubmittingStep(step.step_number);
      const res = await fetch(`${API_BASE}/operator/uncheck-step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: order.order_id,
          unit_number: active_unit.unit_number,
          step_number: step.step_number,
          station_number: assignment.station_number,
          user_id: currentUser.id,
          user_name: currentUser.name,
          reason: "Desmarcado por operario para corrección"
        })
      });
      if (!res.ok) throw new Error("Error al desmarcar el paso");
      setTechnicianDoneSteps(prev => prev.filter(num => num !== step.step_number));
      setCompletedSteps(prev => prev.filter(num => num !== step.step_number));
      setOperatorStepLogsMap(prev => {
        const updated = { ...prev };
        delete updated[step.step_number];
        return updated;
      });
      setStepLogsMap(prev => {
        const updated = { ...prev };
        if (!supervisorStepLogsMap[step.step_number]) {
          delete updated[step.step_number];
        }
        return updated;
      });
      hapticWarning();
      notify(`↩ Imagen y Paso #${step.step_number} desmarcados`);
    } catch (err) {
      hapticError();
      if (notify) notify(err.message || "Error al desmarcar paso", "danger");
      else console.error("Error:", err);
    } finally {
      setSubmittingStep(null);
    }
  };

  const handleToggleStep = async (step) => {
    if (isHistorical) {
      notify?.("Esta PC ya completó tu estación y está en modo histórico (solo lectura).", "info");
      return;
    }
    if (isSupervisorMode) {
      const isAlreadyVerified = supervisorDoneSteps.includes(step.step_number) || Boolean(supervisorStepLogsMap[step.step_number]);
      if (isAlreadyVerified) {
        hapticWarning();
        setConfirmRemoveImageStep({
          step,
          mode: "supervisor",
          photoUrl: supervisorStepLogsMap[step.step_number]?.photo_url || supervisorStepLogsMap[step.step_number]?.media_url || null
        });
      } else {
        setSupervisorPhotoStepModal(step);
      }
      return;
    }
    const isDone = technicianDoneSteps.includes(step.step_number);
    if (isDone) {
      hapticWarning();
      const opLog = operatorStepLogsMap[step.step_number] || stepLogsMap[step.step_number];
      setConfirmRemoveImageStep({
        step,
        mode: "operator",
        photoUrl: opLog?.photo_url || opLog?.media_url || null
      });
    } else {
      // Exigencia técnica de foto: obligatoria para todo paso por Norma QC de Calidad
      const isLastStep = lastStationStep && step.step_number === lastStationStep.step_number;
      const requiresPhotoForStep = requirePhotoVerification || isLastStep || step.requires_photo !== false;
      if (requiresPhotoForStep) {
        setPhotoStepModal(step);
      } else {
        // Marcar paso conforme sin foto por el técnico
        try {
          setSubmittingStep(step.step_number);
          const res = await fetch(`${API_BASE}/operator/submit-step`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              order_id: order.order_id,
              unit_number: active_unit.unit_number,
              step_number: step.step_number,
              station_number: assignment.station_number,
              user_id: currentUser.id,
              user_name: currentUser.name,
              status: "PASS",
              notes: "Aprobado por operario"
            })
          });
          if (!res.ok) throw new Error("Error registrando el paso");
          const data = await res.json().catch(() => ({}));
          setTechnicianDoneSteps(prev => [...new Set([...prev, step.step_number])]);
          setCompletedSteps(prev => [...new Set([...prev, step.step_number])]);
          const newOpLog = {
            step_number: step.step_number,
            user_name: currentUser.name,
            is_supervisor_verified: false,
            timestamp: data.timestamp || new Date().toISOString(),
            peru_time: data.peru_time || formatPeruTime(data.timestamp || new Date().toISOString()),
            peru_date: data.peru_date || formatPeruDate(data.timestamp || new Date().toISOString()),
            peru_datetime: data.peru_datetime || formatPeruDateTime(data.timestamp || new Date().toISOString()),
            duration_seconds: data.duration_seconds,
            duration_formatted: data.duration_formatted || formatDuration(data.duration_seconds)
          };
          setOperatorStepLogsMap(prev => ({
            ...prev,
            [step.step_number]: newOpLog
          }));
          setStepLogsMap(prev => ({
            ...prev,
            [step.step_number]: newOpLog
          }));
          hapticSuccess();
          notify(`✓ Paso #${step.step_number} verificado`);
          if (technicianDoneSteps.length + 1 >= totalStationSteps && confetti) {
            confetti({ particleCount: 60, spread: 60, origin: { y: 0.8 } });
          }
        } catch (err) {
          hapticError();
          if (notify) notify(err.message || "Error registrando paso", "danger");
          else console.error("Error:", err);
        } finally {
          setSubmittingStep(null);
        }
      }
    }
  };

  const handleVerifyStepWithPhoto = async (step, photoUrl) => {
    try {
      setSubmittingStep(step.step_number);
      const res = await fetch(`${API_BASE}/operator/submit-step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: order.order_id,
          unit_number: active_unit.unit_number,
          step_number: step.step_number,
          station_number: assignment.station_number,
          user_id: currentUser.id,
          user_name: currentUser.name,
          status: "PASS",
          photo_url: photoUrl,
          notes: "Verificado con fotografía de evidencia"
        })
      });
      if (!res.ok) throw new Error("Error registrando el paso con foto");
      const data = await res.json().catch(() => ({}));
      
      setTechnicianDoneSteps(prev => [...new Set([...prev, step.step_number])]);
      setCompletedSteps(prev => [...new Set([...prev, step.step_number])]);
      const newOpLog = {
        step_number: step.step_number,
        photo_url: photoUrl,
        user_name: currentUser.name,
        is_supervisor_verified: false,
        timestamp: data.timestamp || new Date().toISOString(),
        peru_time: data.peru_time || formatPeruTime(data.timestamp || new Date().toISOString()),
        peru_date: data.peru_date || formatPeruDate(data.timestamp || new Date().toISOString()),
        peru_datetime: data.peru_datetime || formatPeruDateTime(data.timestamp || new Date().toISOString()),
        duration_seconds: data.duration_seconds,
        duration_formatted: data.duration_formatted || formatDuration(data.duration_seconds)
      };
      setOperatorStepLogsMap(prev => ({
        ...prev,
        [step.step_number]: newOpLog
      }));
      setStepLogsMap(prev => ({
        ...prev,
        [step.step_number]: newOpLog
      }));
      setPhotoStepModal(null);
      hapticSuccess();
      notify(`📸 ✓ Paso #${step.step_number} verificado con foto`);
      if (technicianDoneSteps.length + 1 >= totalStationSteps && confetti) {
        confetti({ particleCount: 60, spread: 60, origin: { y: 0.8 } });
      }

      // Auto-avance ergonómico en Modo Continuo (Fase 2)
      const nextPending = displayedStationSteps.find(st => 
        st.step_number > step.step_number && 
        !technicianDoneSteps.includes(st.step_number) && 
        st.step_number !== step.step_number
      ) || displayedStationSteps.find(st => 
        !technicianDoneSteps.includes(st.step_number) && 
        st.step_number !== step.step_number
      );
      if (nextPending) {
        setFocusedStepNumber(nextPending.step_number);
      }

      // Auto-avance suave al siguiente paso pendiente en modo Lista
      setTimeout(() => {
        const nextStepCard = document.getElementById(`step-card-${step.step_number + 1}`);
        if (nextStepCard) {
          nextStepCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 150);
    } catch (err) {
      hapticError();
      if (notify) notify(err.message || "Error subiendo evidencia", "danger");
      else console.error("Error:", err);
    } finally {
      setSubmittingStep(null);
    }
  };

  const handleSupervisorVerifyStepPhoto = async (step, photoUrl) => {
    try {
      setSubmittingStep(step.step_number);
      const res = await fetch(`${API_BASE}/supervisor/verify-step-photo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: order.order_id,
          unit_number: active_unit.unit_number,
          step_number: step.step_number,
          station_number: step.origin_station_number || step.station_number || 0,
          supervisor_id: currentUser.id,
          supervisor_name: currentUser.name,
          photo_url: photoUrl,
          notes: `Cumplimiento verificado con foto por ${currentUser.name} (Supervisor de Calidad)`
        })
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || "Error registrando foto de cumplimiento por supervisor");
      }
      const data = await res.json().catch(() => ({}));
      const serverLog = data.log || {};
      setSupervisorDoneSteps(prev => [...new Set([...prev, step.step_number])]);
      if (isSupervisorMode) {
        setCompletedSteps(prev => [...new Set([...prev, step.step_number])]);
      }
      const nowIso = new Date().toISOString();
      const newSupLog = {
        step_number: step.step_number,
        photo_url: photoUrl,
        user_name: serverLog.user_name || `${currentUser.name} (Supervisor)`,
        is_supervisor_verified: true,
        timestamp: serverLog.timestamp || nowIso,
        peru_time: serverLog.peru_time || formatPeruTime(nowIso),
        peru_date: serverLog.peru_date || formatPeruDate(nowIso),
        peru_datetime: serverLog.peru_datetime || formatPeruDateTime(nowIso)
      };
      setSupervisorStepLogsMap(prev => ({
        ...prev,
        [step.step_number]: newSupLog
      }));
      setSupervisorPhotoStepModal(null);
      hapticSuccess();
      notify(`📸 ✓ V°B° de cumplimiento Paso #${step.step_number} registrado`);

      // Auto-avance del supervisor en Modo Continuo
      const nextPendingSup = displayedStationSteps.find(st => 
        st.step_number > step.step_number && 
        !supervisorDoneSteps.includes(st.step_number) && 
        st.step_number !== step.step_number
      ) || displayedStationSteps.find(st => 
        !supervisorDoneSteps.includes(st.step_number) && 
        st.step_number !== step.step_number
      );
      if (nextPendingSup) {
        setFocusedStepNumber(nextPendingSup.step_number);
      }
    } catch (err) {
      hapticError();
      if (notify) notify(err.message || "Error al registrar foto de supervisión", "danger");
    } finally {
      setSubmittingStep(null);
    }
  };

  const handleFinishStation = async () => {
    if (!active_unit || isHistorical) return;
    try {
      setFinishingUnit(true);
      const res = await fetch(`${API_BASE}/operator/finish-station`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: order.order_id,
          unit_number: active_unit.unit_number,
          station_number: assignment.station_number
        })
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || "Error al despachar");
      }
      const data = await res.json();
      
      hapticSuccess();
      if (data.is_finished && confetti) {
        confetti({ particleCount: 90, spread: 80, origin: { y: 0.6 } });
      }

      const nextUnitNum = data.next_unit_number;
      setCompletedSteps([]);
      setOperatorStepLogsMap({});
      setStepLogsMap({});

      if (nextUnitNum) {
        notify?.(data.is_finished
          ? `🎉 ¡PC #${active_unit.unit_number} Aprobada y Finalizada (Fin de Línea)! Iniciando PC #${nextUnitNum}...`
          : `✓ PC #${active_unit.unit_number} enviada a siguiente estación. Iniciando PC #${nextUnitNum}...`, 
          "success");
        localStorage.setItem('qc_active_unit', nextUnitNum);
        onSelectUnit && onSelectUnit(nextUnitNum);
      } else {
        notify?.(data.message || `✓ PC #${active_unit.unit_number} despachada exitosamente.`, "success");
        localStorage.removeItem('qc_active_unit');
        onRefresh && onRefresh();
      }
    } catch (err) {
      hapticError();
      if (notify) notify(err.message || "Error al despachar estación", "danger");
      else console.error("Error:", err);
    } finally {
      setFinishingUnit(false);
    }
  };

  const handleResumeUnitFromWorkspace = async () => {
    if (!active_unit) return;
    try {
      const res = await fetch(`${API_BASE}/orders/${order.order_id}/units/${active_unit.unit_number}/resume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: currentUser?.id || "OPERATOR",
          user_name: currentUser?.name || "Operario de Puesto",
          notes: `Falla subsanada en puesto. PC #${active_unit.unit_number} reanudada en Estación ${assignment.station_number}.`
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error al subsanar falla");
      hapticSuccess();
      notify?.(data.message || `✓ Falla subsanada. PC #${active_unit.unit_number} reanudada.`, "success");
      onRefresh && onRefresh();
    } catch (err) {
      hapticError();
      if (notify) notify(err.message || "Error al subsanar falla", "danger");
      else console.error("Error:", err);
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4 fade-in pb-28 lg:pb-8">
      {/* Selector de Estaciones para Operadores con Múltiples Puestos Asignados */}
      {/* Selector de Estaciones para Operadores con Múltiples Puestos Asignados */}
      {!isSupervisorMode && user_assigned_stations && user_assigned_stations.length > 1 && (
        <Card className="p-3 bg-emerald-50/80 border border-emerald-300 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-emerald-700 text-white flex items-center justify-center font-bold text-sm shadow-xs flex-shrink-0">
                <Layers className="w-4 h-4" />
              </div>
              <div>
                <span className="text-xs font-bold text-emerald-950 block leading-tight">
                  Puestos asignados a tu usuario ({user_assigned_stations.length})
                </span>
                <span className="text-[10px] text-emerald-800 block mt-0.5">
                  Estás en <strong>E{assignment.station_number}: {assignment.station_name}</strong>. Cambia de puesto cuando sea necesario:
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {user_assigned_stations.map(st => {
                const isCurrent = assignment.station_number === st.station_number;
                return (
                  <button
                    key={st.station_number}
                    type="button"
                    onClick={() => {
                      if (!isCurrent && onSelectStation) {
                        onSelectStation(st.station_number);
                      }
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition touch-target flex items-center gap-1.5 ${
                      isCurrent
                        ? "bg-emerald-800 text-white shadow-xs"
                        : "bg-white text-emerald-900 border border-emerald-300 hover:bg-emerald-100"
                    }`}
                  >
                    <span>E{st.station_number}: {st.station_name}</span>
                    {st.is_cleaning_station ? (
                      <span className="text-[9px] opacity-80">[Limpieza]</span>
                    ) : (st.station_type === 'PRE_ASSEMBLY' || st.is_pre_assembly_station || (st.station_name && st.station_name.toLowerCase().includes('pre'))) ? (
                      <span className="text-[9px] opacity-80">[Pre-ensamblaje]</span>
                    ) : null}
                    {isCurrent && <span className="w-1.5 h-1.5 rounded-full bg-emerald-300"></span>}
                  </button>
                );
              })}
            </div>
          </div>
        </Card>
      )}

      {/* Selector de Inspección para Supervisor y Admin */}
      {/* Selector de Inspección para Supervisor y Admin */}
      {isSupervisorUser && all_stations && all_stations.length > 0 && (
        <Card className="p-3 bg-amber-50/80 border border-amber-300 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-amber-600 text-white flex items-center justify-center font-bold text-sm shadow-xs flex-shrink-0">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-amber-950 block leading-tight">
                    {isSupervisorMode ? 'Puesto Oficial de Supervisión & Calidad' : `Auditando Estación E${assignment.station_number}`}
                  </span>
                  <span className="text-[9px] font-bold bg-amber-200 text-amber-900 px-1.5 py-0.5 rounded-md">
                    {isSupervisorMode ? 'Tus Pasos Asignados' : 'Vista de Estación Específica'}
                  </span>
                </div>
                <span className="text-[10px] text-amber-800 block mt-0.5">
                  {isSupervisorMode
                    ? 'Verifica y toma evidencias fotográficas de tus pasos asignados en cualquier PC sin cambiar de estación.'
                    : 'Inspeccionando todos los pasos del puesto seleccionado en tiempo real.'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {!isSupervisorMode && (
                <button
                  type="button"
                  onClick={() => onSelectStation && onSelectStation(0)}
                  className="px-2.5 py-1.5 rounded-xl text-xs font-extrabold bg-amber-600 hover:bg-amber-700 text-white shadow-xs flex items-center gap-1 transition touch-target"
                  title="Volver a mi puesto de supervisión"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>⭐ Ir a Mi Estación</span>
                </button>
              )}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-bold text-amber-900 flex-shrink-0">Puesto:</span>
                <select
                  value={assignment.station_number}
                  onChange={(e) => onSelectStation && onSelectStation(parseInt(e.target.value, 10))}
                  className="text-xs font-bold border border-amber-400 bg-white text-gray-900 rounded-xl px-2.5 py-1.5 focus:ring-2 focus:ring-amber-500 shadow-xs touch-target"
                >
                  <option value={0}>⭐ Mi Estación: Pasos de Supervisión {isSupervisorMode ? `(${uniqueStationSteps.length} pasos)` : ''}</option>
                  {all_stations.map(st => {
                    const isPreSt = st.station_type === 'PRE_ASSEMBLY' || st.is_pre_assembly_station || (st.station_name && st.station_name.toLowerCase().includes('pre'));
                    return (
                      <option key={st.station_number} value={st.station_number}>
                        Auditar E{st.station_number}: {st.station_name} (Titular: {st.user_name}) {isPreSt ? '🔬 [Pre-ensamblaje]' : st.is_cleaning_station ? '🧼 [Limpieza]' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Header de Estación y Selector de Orden */}
      {/* Header estación y Selector de Orden */}
      <Card className="p-3.5 border border border-stone-200/80 space-y-3">
        {/* Selector de Orden Activa para el Técnico */}
        {available_orders && available_orders.length > 1 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-gray-100">
            <label className="text-[11px] font-bold text-gray-700 flex items-center gap-1.5">
              <ClipboardList className="w-3.5 h-3.5 text-blue-600" />
              <span>Cambiar Orden de Trabajo:</span>
            </label>
            <select
              value={order.order_id}
              onChange={(e) => onSelectOrder && onSelectOrder(e.target.value)}
              className="text-xs font-bold border border-stone-200 bg-stone-50 hover:bg-stone-100 text-stone-900 rounded-xl px-2.5 py-1.5 focus:ring-2 focus:ring-blue-400/20 focus:outline-none touch-target"
            >
              {available_orders.map(o => (
                <option key={o.order_id} value={o.order_id}>
                  {o.order_id} ({o.model_name}) · {o.is_assigned ? `Tu Estación: E${o.assigned_station}` : 'Estación 1'}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              {(() => {
                const isPreCurrent = assignment.station_type === 'PRE_ASSEMBLY' || assignment.is_pre_assembly_station || (assignment.station_name && assignment.station_name.toLowerCase().includes('pre'));
                return (
                  <>
                    <span className={`text-xs font-bold text-white px-2 py-0.5 rounded shadow-xs ${
                      assignment.station_number === 0
                        ? 'bg-amber-600'
                        : isPreCurrent
                          ? 'bg-purple-600'
                          : (assignment.is_cleaning_station ? 'bg-emerald-600' : 'bg-blue-600')
                    }`}>
                      {assignment.station_number === 0 ? 'SUPERVISIÓN' : `E${assignment.station_number}`}
                    </span>
                    <h2 className="text-sm font-bold text-gray-900 truncate">{assignment.station_name}</h2>
                    {assignment.station_number === 0 ? (
                      <span className="text-[10px] font-bold text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                        <ShieldCheck className="w-3 h-3 text-amber-700" /> Pasos Oficiales del Supervisor
                      </span>
                    ) : isPreCurrent ? (
                      <span className="text-[10px] font-bold text-purple-900 bg-purple-100 border border-purple-300 px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                        🔬 Banco de Pruebas & Pre-ensamblaje
                      </span>
                    ) : assignment.is_cleaning_station && (
                      <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 border border-emerald-300 px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                        🧼 Estación de Limpieza Obligatoria
                      </span>
                    )}
                  </>
                );
              })()}
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Orden: <strong className="text-blue-600 font-mono">{order.order_id}</strong> · Modelo: <strong>{order.model_name}</strong> ({order.total_units} PCs)
            </p>
          </div>
          <div className="text-right flex-shrink-0">
            <span className="text-xs font-bold text-stone-800 bg-stone-100 px-2.5 py-1 rounded-lg border border-stone-200 block">
              {formatStepNumbersRange(assignment.step_numbers || (assignment.start_step ? `${assignment.start_step}-${assignment.end_step}` : ""))}
            </span>
            <span className="text-[10px] text-gray-400 block mt-1">
              {assignment.station_number === 0 ? 'Supervisor: ' : 'Operario: '}<strong>{assignment.user_name}</strong>
            </span>
          </div>
        </div>
      </Card>

      {active_unit ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          
          {/* ============================================================ */}
          {/* PANEL ASIDE IZQUIERDO: UNIDAD ACTIVA, PROGRESO Y DESPACHO     */}
          {/* ============================================================ */}
          <aside className="lg:col-span-4 xl:col-span-4 lg:sticky lg:top-18 space-y-4 flex-shrink-0">
            
            {/* Tarjeta de Control de la PC Activa */}
            <Card className="overflow-hidden border border-stone-200/90 shadow-sm bg-white rounded-3xl">
          {isHistorical && (
            <div className="bg-amber-50/90 border-b border-amber-300 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <CheckCircle className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                <div>
                  <span className="text-xs font-bold text-amber-950 block leading-tight">
                    Consulta Histórica (Solo Lectura) · PC #{active_unit.unit_number.toString().padStart(2, '0')}
                  </span>
                  <span className="text-[10px] text-amber-800 block mt-0.5">
                    Esta PC ya completó tu puesto y se encuentra en <strong>Estación {active_unit.current_station}</strong>.
                  </span>
                </div>
              </div>
              {units_in_station && units_in_station.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    localStorage.setItem('qc_active_unit', units_in_station[0].unit_number);
                    onSelectUnit && onSelectUnit(units_in_station[0].unit_number);
                  }}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs flex items-center gap-1.5 transition touch-target self-start sm:self-auto"
                >
                  <span>← Volver a PC #{units_in_station[0].unit_number.toString().padStart(2, '0')} en Curso</span>
                </button>
              )}
            </div>
          )}

          {active_unit.overall_status === "FAILED" && (
            <div className="bg-rose-50/95 border-b border-rose-300 p-3 space-y-2">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-600 flex-shrink-0 mt-0.5" />
                <div>
                  <span className="text-xs font-bold text-rose-950 block leading-tight">
                    PC #{active_unit.unit_number.toString().padStart(2, '0')} — Bloqueada por Falla Reportada
                  </span>
                  <span className="text-[10px] text-rose-800 block mt-0.5 leading-snug">
                    Esta unidad tiene un reporte de falla pendiente de subsanar antes de continuar.
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleResumeUnitFromWorkspace}
                className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs flex items-center justify-center gap-1.5 transition touch-target"
              >
                <CheckCircle className="w-4 h-4 text-white" />
                <span>✓ Subsanar Falla y Reanudar PC en Línea</span>
              </button>
            </div>
          )}

              <div className="bg-white text-stone-900 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600">
                  {!isSupervisorMode && active_unit.current_station > assignment.station_number ? 'Consultando Historial' : 'Trabajando en'}
                </span>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-black text-stone-900">PC #{active_unit.unit_number.toString().padStart(2, '0')}</h3>
                  {(units_in_station.length > 1 || (completed_units && completed_units.length > 0)) && (
                    <select
                      value={active_unit.unit_number}
                      onChange={(e) => {
                        const nextUnit = parseInt(e.target.value, 10);
                        if (nextUnit !== active_unit.unit_number) {
                          setCompletedSteps([]);
                          setStepLogsMap({});
                          onSelectUnit && onSelectUnit(nextUnit);
                        }
                      }}
                      className="text-xs bg-stone-100 text-stone-800 font-bold border border-stone-200 rounded-lg px-2 py-0.5 focus:outline-none touch-target"
                      title="Cambiar a otra PC disponible"
                    >
                      <optgroup label="PCs en tu estación">
                        {units_in_station.map(u => (
                          <option key={u.unit_number} value={u.unit_number} className="text-gray-900 font-semibold">
                            PC #{u.unit_number.toString().padStart(2, '0')} {isSupervisorMode && u.current_station ? `[Estación ${u.current_station}]` : ''} {u.unit_number === active_unit.unit_number ? '(Activa)' : ''}
                          </option>
                        ))}
                      </optgroup>
                      {!isSupervisorMode && completed_units && completed_units.length > 0 && (
                        <optgroup label={`PCs ya despachadas (${completed_units.length})`}>
                          {completed_units.map(u => (
                            <option key={u.unit_number} value={u.unit_number} className="text-emerald-900 font-semibold">
                              ✓ PC #{u.unit_number.toString().padStart(2, '0')} (Enviada a E{u.current_station})
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  )}
                </div>
                <p className="text-xs text-stone-400 font-mono">{active_unit.serial_number}</p>
              </div>
              <div className="flex items-center gap-1.5">
                {!isSupervisorMode && (
                  <button
                    type="button"
                    onClick={() => setTransferModalOpen(true)}
                    className="flex flex-col items-center gap-0.5 bg-stone-100 hover:bg-stone-200 text-stone-700 px-2.5 py-1.5 rounded-xl transition touch-target border border-stone-200/60"
                    title="Derivar PC a otra estación"
                  >
                    <ArrowRightCircle className="w-4 h-4 text-blue-600" />
                    <span className="text-[9px] font-bold text-stone-700">Derivar</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenIssue(active_unit, uniqueStationSteps[0] || { step_number: 1, operation: "Inspección de Unidad" })}
                  className="flex flex-col items-center gap-0.5 bg-stone-100 hover:bg-stone-200 text-stone-700 px-2.5 py-1.5 rounded-xl transition touch-target border border-stone-200/60"
                  title="Reportar Falla"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  <span className="text-[9px] font-bold text-stone-700">Falla</span>
                </button>
              </div>
            </div>

                {/* Barra de Progreso */}
            {/* Barra de Progreso Bento Apple */}
            <div className="space-y-2">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-stone-700 font-semibold flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{isSupervisorMode ? `Avance de Ensamblaje (Técnicos de Planta)` : `Progreso PC #${active_unit.unit_number.toString().padStart(2, '0')}`}</span>
                  </span>
                  <span className="font-bold text-stone-900 font-mono">
                    {technicianVerifiedCount}/{totalStationSteps}
                  </span>
                </div>
                <div className="w-full bg-stone-100 h-2.5 rounded-full overflow-hidden border border-stone-200/60">
                  <div
                    className="bg-emerald-500 h-full rounded-full transition-all duration-300 shadow-xs"
                    style={{ width: `${((technicianVerifiedCount / Math.max(totalStationSteps, 1)) * 100)}%` }}
                  ></div>
                </div>
              </div>

              {isSupervisorMode && (
                <div className="pt-1.5 border-t border-stone-100">
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-amber-900 flex items-center gap-1 text-[11px] font-semibold">
                      <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
                      <span>Certificación Oficial (V°B° Supervisor)</span>
                    </span>
                    <span className="font-bold text-amber-800 font-mono text-[11px]">
                      {supervisorVerifiedCount}/{totalStationSteps}
                    </span>
                  </div>
                  <div className="w-full bg-stone-100 h-2 rounded-full overflow-hidden border border-stone-200/60">
                    <div
                      className="bg-amber-500 h-full rounded-full transition-all duration-300 shadow-xs"
                      style={{ width: `${((supervisorVerifiedCount / Math.max(totalStationSteps, 1)) * 100)}%` }}
                    ></div>
                  </div>
                </div>
              )}
            </div>


                {/* BOTÓN DE DESPACHO / ACCIÓN PRINCIPAL EN EL ASIDE (LEY DE FITTS) */}
                <div className="pt-2 border-t border-stone-100 space-y-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400 block">
                    Acción de Estación
                  </span>
          <div className="p-3 pt-0">
            {isSupervisorMode ? (
              <button
                type="button"
                onClick={() => setSupervisorAuditModalOpen(true)}
                className="w-full py-3.5 bg-amber-600 hover:bg-amber-700 active:scale-[0.99] text-white font-bold text-sm rounded-2xl shadow-md flex items-center justify-center gap-2 transition touch-target"
              >
                <ShieldCheck className="w-5 h-5" />
                <span>
                  {activeSupervisorAudit?.status === "APPROVED"
                    ? `V°B° Oficial Otorgado a PC #${active_unit.unit_number.toString().padStart(2, '0')} (Ver / Modificar)`
                    : `🛡️ Emitir V°B° Oficial Normativo a PC #${active_unit.unit_number.toString().padStart(2, '0')}`}
                </span>
              </button>
            ) : isHistorical ? (
              <div className="bg-stone-50 p-4 rounded-2xl text-center border border-stone-200 space-y-2.5">
                <div className="flex items-center justify-center gap-2 text-stone-800">
                  <CheckCircle className="w-4 h-4 text-emerald-600" />
                  <span className="text-xs font-bold">
                    PC #{active_unit.unit_number.toString().padStart(2, '0')} ya completada y despachada
                  </span>
                </div>
                <p className="text-[11px] text-stone-500">
                  Esta unidad se encuentra actualmente en la <strong>Estación {active_unit.current_station}</strong>. Puedes revisar sus evidencias arriba.
                </p>
                {units_in_station && units_in_station.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      localStorage.setItem('qc_active_unit', units_in_station[0].unit_number);
                      onSelectUnit && onSelectUnit(units_in_station[0].unit_number);
                    }}
                    className="mt-1 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs inline-flex items-center gap-1.5 transition touch-target"
                  >
                    <span>Continuar con PC #{units_in_station[0].unit_number.toString().padStart(2, '0')} en tu estación →</span>
                  </button>
                ) : (
                  <span className="text-[11px] text-stone-400 italic block mt-1">
                    No tienes más PCs en cola en este momento.
                  </span>
                )}
              </div>
            ) : active_unit.overall_status === "FAILED" ? (
              <div className="bg-rose-50 p-3.5 rounded-2xl text-center border border-rose-300 space-y-2">
                <p className="text-xs font-bold text-rose-900 flex items-center justify-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  <span>PC Bloqueada por Falla</span>
                </p>
                <p className="text-[11px] text-rose-800 leading-snug">
                  No se puede despachar la PC #{active_unit.unit_number.toString().padStart(2, '0')} mientras tenga una falla activa.
                </p>
                <button
                  type="button"
                  onClick={handleResumeUnitFromWorkspace}
                  className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs flex items-center justify-center gap-1.5 transition touch-target"
                >
                  <CheckCircle className="w-4 h-4" />
                  <span>✓ Subsanar Falla Ahora</span>
                </button>
              </div>
            ) : isStationComplete ? (
              <button
                onClick={handleFinishStation}
                disabled={finishingUnit}
                className="w-full py-4 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold text-base rounded-2xl shadow-lg flex items-center justify-center gap-3 transition touch-target pulse-glow"
              >
                {finishingUnit ? (
                  <><Loader2 className="w-6 h-6 animate-spin" /><span>Despachando...</span></>
                ) : assignment.station_number >= order.total_stations ? (
                  <><CheckCircle className="w-6 h-6" /><span>🎉 Finalizar y Aprobar PC #{active_unit.unit_number.toString().padStart(2, '0')} (Fin de Línea)</span></>
                ) : (
                  <><ArrowRightCircle className="w-6 h-6" /><span>Despachar PC #{active_unit.unit_number.toString().padStart(2, '0')} a Estación {assignment.station_number + 1} →</span></>
                )}
              </button>
            ) : allStepsDone && stepsMissingPhotos.length > 0 ? (
              <div className="bg-amber-50 p-3.5 rounded-2xl text-center border border-amber-300 space-y-2">
                <p className="text-xs font-bold text-amber-900 flex items-center justify-center gap-1.5">
                  <Camera className="w-4 h-4 text-amber-700" />
                  <span>Fotos obligatorias requeridas ({stepsMissingPhotos.length} pendiente{stepsMissingPhotos.length > 1 ? 's' : ''})</span>
                </p>
                <p className="text-[11px] text-amber-800 leading-snug">
                  Para despachar la PC debes adjuntar la foto de evidencia de: <strong>Paso #{stepsMissingPhotos[0]?.step_number}: {stepsMissingPhotos[0]?.operation}</strong>.
                </p>
                <button
                  type="button"
                  onClick={() => setPhotoStepModal(stepsMissingPhotos[0])}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl transition inline-flex items-center gap-1.5 shadow-xs touch-target"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Tomar Foto de Paso #{stepsMissingPhotos[0]?.step_number} Ahora</span>
                </button>
              </div>
            ) : (
              <div className="bg-stone-50 p-3.5 rounded-2xl text-center text-xs text-stone-500 border border-stone-200">
                Completa los {totalStationSteps} pasos de la <strong>PC #{active_unit.unit_number.toString().padStart(2, '0')}</strong> para habilitar su despacho.
              </div>
            )}
          </div>

                </div>

                {/* Indicador de calidad fotográfica */}
                <div className="pt-2 border-t border-stone-100">
            <div className="flex items-center justify-between pt-2 border-t border-stone-100">
              <span className="text-[11px] font-bold text-stone-600 flex items-center gap-1.5">
                <Camera className="w-3.5 h-3.5 text-emerald-600" />
                <span>Control de Calidad Fotográfica:</span>
              </span>
              <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-stone-100 text-stone-700 border border-stone-200 flex items-center gap-1">
                <span>Norma QC Oficial</span>
              </span>
            </div>

                </div>
              </div>

          {activeSupervisorAudit?.status === "APPROVED" && (
            <div className="p-3 bg-emerald-50/90 border-b border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-xs">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold text-xs shadow-xs flex-shrink-0">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-emerald-950">
                      Unidad con V°B° Oficial del Supervisor QC
                    </span>
                    <span className="text-[9px] font-bold bg-emerald-200 text-emerald-900 px-1.5 py-0.2 rounded-md">
                      LIBERADA
                    </span>
                  </div>
                  <span className="text-[10px] text-emerald-800 block">
                    Auditado por <strong>{activeSupervisorAudit.supervisor_name}</strong> {activeSupervisorAudit.created_at ? `· ${formatPeruDate(activeSupervisorAudit.created_at)} ${formatPeruTime(activeSupervisorAudit.created_at, false)}` : ''}
                  </span>
                </div>
              </div>
              {isSupervisorUser && (
                <button
                  type="button"
                  onClick={() => setSupervisorAuditModalOpen(true)}
                  className="px-2.5 py-1 text-[11px] font-bold bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg transition touch-target flex items-center gap-1 self-start sm:self-auto"
                >
                  <span>Revisar / Modificar V°B°</span>
                </button>
              )}
            </div>
          )}
          {isSupervisorUser && (
            <div className="p-3 bg-gradient-to-br from-amber-50/90 via-orange-50/40 to-white border-b-2 border-amber-300 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-amber-600 text-white flex items-center justify-center font-bold text-sm shadow-xs flex-shrink-0">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-xs font-bold text-amber-950">
                        Protocolo del Supervisor QC
                      </h4>
                      {activeSupervisorAudit?.status === "APPROVED" ? (
                        <span className="text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                          <CheckCircle className="w-3.5 h-3.5 text-emerald-600" /> V°B° APROBADO
                        </span>
                      ) : (
                        <span className="text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300 px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse">
                          ⏳ Pendiente de Auditoría
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowSupervisorGuide(!showSupervisorGuide)}
                        className="text-[11px] text-amber-900 font-bold underline hover:text-amber-700 ml-1"
                      >
                        {showSupervisorGuide ? "Ocultar Guía ▲" : "Ver Guía de 4 Puntos ▼"}
                      </button>
                    </div>
                    <p className="text-[11px] text-amber-800 mt-0.5">
                      Auditoría normativa para PC #{active_unit.unit_number.toString().padStart(2, '0')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => setSupervisorAuditModalOpen(true)}
                    className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition shadow-sm touch-target ${
                      activeSupervisorAudit?.status === "APPROVED"
                        ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                        : "bg-amber-600 hover:bg-amber-700 text-white shadow-md font-extrabold"
                    }`}
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>{activeSupervisorAudit?.status === "APPROVED" ? "Ver / Modificar V°B°" : "🛡️ Emitir V°B°"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenIssue(active_unit, uniqueStationSteps[0] || { step_number: 1, operation: "Auditoría Supervisor" })}
                    className="px-2.5 py-2 rounded-xl text-xs font-bold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition touch-target flex items-center gap-1"
                    title="Reportar defecto o rechazo"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Rechazo</span>
                  </button>
                </div>
              </div>

              {/* Guía detallada colapsable */}
              {showSupervisorGuide && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1.5 border-t border-amber-200 fade-in">
                  <div className="p-2 rounded-xl bg-white border border-amber-200 shadow-xs flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-amber-100 text-amber-900 font-bold text-[11px] flex items-center justify-center flex-shrink-0 mt-0.5">1</span>
                    <div>
                      <strong className="text-xs text-gray-900 block">1. Auditoría de Fotos</strong>
                      <span className="text-[11px] text-gray-600 leading-tight block">
                        Revisar fotos de placa madre, cooler, pasta térmica y precintos tomadas en las estaciones.
                      </span>
                    </div>
                  </div>

                  <div className="p-2 rounded-xl bg-white border border-amber-200 shadow-xs flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-amber-100 text-amber-900 font-bold text-[11px] flex items-center justify-center flex-shrink-0 mt-0.5">2</span>
                    <div>
                      <strong className="text-xs text-gray-900 block">2. Doble Limpieza (Obligatoria)</strong>
                      <span className="text-[11px] text-gray-600 leading-tight block">
                        Inspeccionar que el chasis esté 100% libre de huellas, restos de cintillos cortados y polvo.
                      </span>
                    </div>
                  </div>

                  <div className="p-2 rounded-xl bg-white border border-amber-200 shadow-xs flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-amber-100 text-amber-900 font-bold text-[11px] flex items-center justify-center flex-shrink-0 mt-0.5">3</span>
                    <div>
                      <strong className="text-xs text-gray-900 block">3. Hardware, BIOS & POST</strong>
                      <span className="text-[11px] text-gray-600 leading-tight block">
                        Comprobar encendido a la primera, RAM Dual Channel, XMP/EXPO y sin cables tocando ventiladores.
                      </span>
                    </div>
                  </div>

                  <div className="p-2 rounded-xl bg-white border border-amber-200 shadow-xs flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-amber-100 text-amber-900 font-bold text-[11px] flex items-center justify-center flex-shrink-0 mt-0.5">4</span>
                    <div>
                      <strong className="text-xs text-gray-900 block">4. Trazabilidad & KENYA</strong>
                      <span className="text-[11px] text-gray-600 leading-tight block">
                        Serie ({active_unit.serial_number}) idéntica a etiqueta física y sticker frontal de marca KENYA OK.
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

            </Card>

            {/* Selector Rápido de PCs en la Estación */}
      {/* SELECTOR RÁPIDO DE PCs (Libre Selección por el Técnico) */}
      {((units_in_station && units_in_station.length > 0) || (completed_units && completed_units.length > 0) || isSupervisorMode) && (
        <Card className="p-2.5 bg-gradient-to-r from-blue-50/90 to-indigo-50/90 border border-stone-200 shadow-sm">
          <div className="flex items-center justify-between mb-1.5 px-0.5">
            <span className="text-[11px] font-bold text-gray-800 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-600" />
              <span>
                {isSupervisorMode 
                  ? `Todas las PCs de la Orden (${units_in_station.length}):` 
                  : `PCs en tu estación (${units_in_station.length}):`}
              </span>
            </span>
            <span className="text-[9px] font-bold text-blue-600 bg-white px-2 py-0.5 rounded-md border border-stone-200">
              Toca para cambiar
            </span>
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            {units_in_station.length === 0 && (
              <span className="text-[11px] text-stone-500 italic py-1 px-1">
                No hay PCs pendientes en esta estación.
              </span>
            )}
            {units_in_station.map(u => {
              const isCurrent = active_unit && active_unit.unit_number === u.unit_number;
              return (
                <button
                  key={u.unit_number}
                  type="button"
                  onClick={() => {
                    if (!isCurrent) {
                      hapticSelection();
                      setCompletedSteps([]);
                      setTechnicianDoneSteps([]);
                      setSupervisorDoneSteps([]);
                      setStepLogsMap({});
                      setOperatorStepLogsMap({});
                      setSupervisorStepLogsMap({});
                      onSelectUnit && onSelectUnit(u.unit_number);
                    }
                  }}
                  className={`flex-shrink-0 px-3.5 py-2 min-h-[44px] rounded-xl text-xs font-bold transition flex items-center gap-1.5 touch-manipulation active:scale-95 ${
                    isCurrent
                      ? "bg-blue-600 text-white shadow-md scale-105"
                      : "bg-white hover:bg-stone-200 text-gray-700 border border-gray-200"
                  }`}
                >
                  <span>#{u.unit_number.toString().padStart(2, '0')}</span>
                  {isSupervisorMode && u.current_station && (
                    <span className={`text-[9px] px-1 rounded font-bold ${
                      isCurrent ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600 border border-stone-200'
                    }`}>
                      E{u.current_station}
                    </span>
                  )}
                  {isCurrent && <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse"></span>}
                </button>
              );
            })}
          </div>

          {/* Fila de acceso a PCs ya completadas y despachadas de la estación */}
          {completed_units && completed_units.length > 0 && !isSupervisorMode && (
            <div className="mt-2 pt-2 border-t border-indigo-100 flex flex-col gap-1.5">
              <span className="text-[10px] font-bold text-stone-600 flex items-center gap-1">
                <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                <span>Despachadas a siguiente estación ({completed_units.length}):</span>
              </span>
              <div className="flex items-center gap-1.5 flex-wrap max-h-32 overflow-y-auto pr-1">
                {completed_units.map(u => {
                  const isCurrent = active_unit && active_unit.unit_number === u.unit_number;
                  return (
                    <button
                      key={u.unit_number}
                      type="button"
                      onClick={() => {
                        if (!isCurrent) {
                          hapticSelection();
                          setCompletedSteps([]);
                          setTechnicianDoneSteps([]);
                          setSupervisorDoneSteps([]);
                          setStepLogsMap({});
                          setOperatorStepLogsMap({});
                          setSupervisorStepLogsMap({});
                          onSelectUnit && onSelectUnit(u.unit_number);
                        }
                      }}
                      className={`flex-shrink-0 px-2.5 py-1.5 min-h-[38px] rounded-lg text-[11px] font-bold transition flex items-center gap-1 touch-manipulation active:scale-95 ${
                        isCurrent
                          ? "bg-emerald-700 text-white shadow-xs"
                          : "bg-emerald-50 text-emerald-800 border border-emerald-300 hover:bg-emerald-100"
                      }`}
                      title={`Ver historial de PC #${u.unit_number} (enviada a Estación ${u.current_station})`}
                    >
                      <span>✓ PC #{u.unit_number.toString().padStart(2, '0')}</span>
                      <span className="text-[8px] opacity-80">(E{u.current_station})</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
      )}

            {/* Cola de otras PCs disponibles */}
      {/* Cola de otras PCs disponibles en esta estación */}
      {queue_units.length > 0 && (
        <Card className="p-3">
          <div className="flex items-center justify-between mb-2">
            <h4 className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
              <RefreshCw className="w-4 h-4 text-blue-600" />
              <span>Otras PCs en tu estación ({queue_units.length}):</span>
            </h4>
            <span className="text-[10px] text-gray-400">Toca para cambiar</span>
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
            {queue_units.map(u => (
              <div
                key={u.unit_number}
                onClick={() => {
                  hapticSelection();
                  setCompletedSteps([]);
                  setTechnicianDoneSteps([]);
                  setSupervisorDoneSteps([]);
                  setStepLogsMap({});
                  setOperatorStepLogsMap({});
                  setSupervisorStepLogsMap({});
                  onSelectUnit && onSelectUnit(u.unit_number);
                }}
                className="flex justify-between items-center p-2.5 bg-gray-50 hover:bg-stone-100 active:bg-stone-200 rounded-xl border border-gray-200 cursor-pointer transition touch-target"
              >
                <div className="flex items-center gap-2">
                  <span className="font-bold text-gray-900 text-xs">PC #{u.unit_number.toString().padStart(2, '0')}</span>
                  <span className="text-gray-400 font-mono text-[10px] hidden sm:inline">{u.serial_number}</span>
                </div>
                <button
                  type="button"
                  className="px-2.5 py-1 bg-stone-100 hover:bg-stone-200 text-blue-600 border border-stone-200 font-bold text-[11px] rounded-lg transition"
                >
                  Trabajar en esta PC
                </button>
              </div>
            ))}
          </div>
        </Card>
      )}

          </aside>

          {/* ============================================================ */}
          {/* ÁREA PRINCIPAL (MAIN): LISTA DE PASOS DEL CHECKLIST           */}
          {/* ============================================================ */}
          <main className="lg:col-span-8 xl:col-span-8 space-y-4 min-w-0">
            
            {/* Encabezado del Checklist */}
            <Card className="p-4 bg-white border border-stone-200/90 shadow-sm rounded-3xl flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                  <span>Checklist Estación {assignment.station_number}: {assignment.station_name}</span>
                  <span className="text-[10px] font-bold bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full border border-blue-200">
                    {uniqueStationSteps.length} Pasos
                  </span>
                </h3>
                <p className="text-xs text-stone-500 mt-0.5">
                  Marca cada paso completado con su respectiva evidencia técnica o fotográfica.
                </p>
              </div>

              {isSupervisorMode && (
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-bold text-stone-500 uppercase">Filtro:</span>
                  <button
                    type="button"
                    onClick={() => setFilterSupervisorOnly(!filterSupervisorOnly)}
                    className={`px-2.5 py-1 rounded-xl text-xs font-bold transition ${
                      filterSupervisorOnly
                        ? "bg-amber-600 text-white shadow-xs"
                        : "bg-stone-100 text-stone-600 hover:bg-stone-200"
                    }`}
                  >
                    {filterSupervisorOnly ? "Solo mis pasos" : "Ver todos"}
                  </button>
                </div>
              )}
            </Card>

            {/* Pasos Heredados de Otras Estaciones (si existen) */}
          {!isSupervisorMode && filteredPendingPriorSteps && filteredPendingPriorSteps.length > 0 && (
            <div className="p-3 bg-amber-50 border-b border-amber-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  <span>Pasos Pendientes Heredados ({filteredPendingPriorSteps.length})</span>
                </span>
                <span className="text-[9px] bg-amber-200 text-amber-900 font-bold px-1.5 py-0.5 rounded">
                  Derivados
                </span>
              </div>
              <p className="text-[10px] text-amber-800 leading-tight">
                Esta PC llegó con procesos previos pendientes. Toca para completarlos:
              </p>
              <div className="space-y-1.5 pt-1">
                {filteredPendingPriorSteps.map((st) => {
                  const isDone = completedSteps.includes(st.step_number);
                  const isSubmitting = submittingStep === st.step_number;
                  const stepLog = stepLogsMap[st.step_number];

                  return (
                    <div
                      key={st.step_number}
                      className={`rounded-xl border p-2.5 transition select-none flex items-center justify-between gap-2 ${
                        isDone
                          ? "bg-emerald-50 border-emerald-400"
                          : "bg-white border-amber-300 hover:border-amber-400 shadow-sm"
                      }`}
                    >
                      <div 
                        className="flex-1 min-w-0 cursor-pointer"
                        onClick={() => handleToggleStep(st)}
                      >
                        <span className="text-xs font-bold text-gray-900 block">
                          #{st.step_number} {st.operation}
                        </span>
                        <span className="text-[10px] text-gray-500 block truncate">
                          {st.qc_criteria}
                        </span>
                        {stepLog?.photo_url && (() => {
                          const isVid = stepLog.photo_url.toLowerCase().endsWith('.mp4') || stepLog.photo_url.toLowerCase().endsWith('.webm');
                          return (
                            <div 
                              onClick={(e) => {
                                e.stopPropagation();
                                onPreviewPhoto && onPreviewPhoto({
                                  url: stepLog.photo_url,
                                  title: `PC #${active_unit?.unit_number ? active_unit.unit_number.toString().padStart(2, '0') : '??'} · Paso #${st.step_number}: ${st.operation}`,
                                  subtitle: `Estación ${assignment?.station_number ?? 0} · ${st.operation}`,
                                  operation: st.operation,
                                  user_name: stepLog.user_name,
                                  timestamp: stepLog.timestamp,
                                  peru_date: stepLog.peru_date || formatPeruDate(stepLog.timestamp),
                                  peru_time: stepLog.peru_time || formatPeruTime(stepLog.timestamp),
                                  peru_datetime: stepLog.peru_datetime || formatPeruDateTime(stepLog.timestamp),
                                  duration_seconds: stepLog.duration_seconds,
                                  duration_formatted: stepLog.duration_formatted || formatDuration(stepLog.duration_seconds),
                                  order_id: order?.order_id,
                                  unit_number: active_unit?.unit_number,
                                  step_number: st.step_number,
                                  station_number: assignment?.station_number
                                });
                              }}
                              className="mt-1.5 inline-flex items-center gap-1.5 bg-emerald-100 hover:bg-emerald-200 px-2 py-0.5 rounded-lg text-[10px] font-bold text-emerald-900 border border-emerald-300 transition cursor-pointer flex-wrap"
                            >
                              {isVid ? (
                                <>
                                  <Play className="w-3 h-3 fill-emerald-800 text-emerald-800" />
                                  <span>Ver Video (8s)</span>
                                </>
                              ) : (
                                <>
                                  <img src={stepLog.photo_url} alt="Foto" className="w-4 h-4 object-cover rounded border border-emerald-400" />
                                  <span>Ver Foto</span>
                                </>
                              )}
                              {(stepLog.peru_time || stepLog.timestamp) && (
                                <span className="font-mono text-[9px] text-emerald-800 border-l border-emerald-300 pl-1.5 flex items-center gap-0.5">
                                  <Clock className="w-2.5 h-2.5" />
                                  {stepLog.peru_time || formatPeruTime(stepLog.timestamp)}
                                </span>
                              )}
                              {(stepLog.duration_seconds !== null && stepLog.duration_seconds !== undefined) && (
                                <span className="font-bold text-[9px] text-blue-900 bg-blue-50 px-1 py-0.2 rounded border border-blue-200 flex items-center gap-0.5">
                                  <Timer className="w-2.5 h-2.5" />
                                  {stepLog.duration_formatted || formatDuration(stepLog.duration_seconds)}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <button
                          type="button"
                          onClick={() => setPhotoStepModal(st)}
                          className="min-h-[44px] px-3 bg-stone-100 hover:bg-stone-200 active:scale-95 text-stone-700 rounded-xl text-xs font-semibold border border-stone-300 flex items-center gap-1.5 touch-manipulation"
                          title="Tomar o actualizar foto para este paso"
                        >
                          <Camera className="w-4 h-4 text-blue-600" />
                          <span className="hidden sm:inline">Foto</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleStep(st)}
                          disabled={isSubmitting}
                          className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 active:scale-95 touch-manipulation shadow-xs ${
                            isDone 
                              ? "bg-emerald-600 hover:bg-emerald-700 text-white" 
                              : "bg-blue-600 hover:bg-blue-700 text-white"
                          }`}
                        >
                          {isDone ? <Check className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
                          <span>{isDone ? "Completado" : "Verificar"}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

            {/* Pasos Derivados a Otras Estaciones (si existen) */}
          {!isSupervisorMode && transferred_out_steps && transferred_out_steps.length > 0 && (
            <div className="p-2.5 bg-stone-50 border-b border-stone-200 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-stone-900 flex items-center gap-1.5">
                  <ArrowRightCircle className="w-3.5 h-3.5 text-blue-600" />
                  <span>Procesos derivados a otras áreas ({transferred_out_steps.length}):</span>
                </span>
                <span className="text-[9px] bg-stone-200 text-stone-900 font-semibold px-1.5 py-0.5 rounded">
                  En otra estación
                </span>
              </div>
              <div className="space-y-1">
                {transferred_out_steps.map((to, idx) => (
                  <div key={idx} className="flex justify-between items-center bg-white p-2 rounded-lg border border-stone-200 text-xs">
                    <span className="text-[11px] font-semibold text-gray-800 truncate max-w-[220px]">
                      #{to.step_number} {to.operation}
                    </span>
                    <span className="text-[10px] font-bold text-blue-600 bg-stone-100 px-2 py-0.5 rounded border border-stone-200 flex-shrink-0">
                      ➔ Estación {to.target_station}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

            {/* Lista Principal de Pasos de la Estación */}
            <Card className="overflow-hidden border border-stone-200/90 shadow-sm bg-white rounded-3xl">
          <div className="p-3 sm:p-4 space-y-3">
            {/* Cabecera Bento del Checklist con Selector de Modo (Fase 2) */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-stone-100 gap-2.5">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center border border-blue-200/60 flex-shrink-0">
                  <ClipboardList className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-xs sm:text-sm font-bold text-stone-900">
                    Operaciones de Estación {assignment.station_number}
                  </h3>
                  <p className="text-[11px] text-stone-500">
                    {technicianVerifiedCount} de {totalStationSteps} pasos listos {isSupervisorMode && `· ${supervisorVerifiedCount} V°B°`}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-auto">
                <div className="bg-stone-100 p-0.5 rounded-xl border border-stone-200/80 flex items-center">
                  <button
                    type="button"
                    onClick={() => { hapticSelection(); setChecklistMode('focus'); }}
                    className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1.5 touch-manipulation active:scale-95 ${
                      checklistMode === 'focus' ? 'bg-white text-blue-600 shadow-xs' : 'text-stone-600 hover:text-stone-900'
                    }`}
                    title="Modo enfoque continuo 1 a 1 para celular y pantalla táctil"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>Paso a Paso</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { hapticSelection(); setChecklistMode('all'); }}
                    className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1.5 touch-manipulation active:scale-95 ${
                      checklistMode === 'all' ? 'bg-white text-blue-600 shadow-xs' : 'text-stone-600 hover:text-stone-900'
                    }`}
                    title="Ver listado completo de todos los pasos"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>Lista ({totalStationSteps})</span>
                  </button>
                </div>
              </div>
            </div>

            {totalStationSteps === 0 ? (
              <div className="p-6 text-center text-stone-500 bg-stone-50 border border-dashed border-stone-300 rounded-2xl text-xs">
                <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
                <p className="font-bold text-stone-900">Esta estación no tiene pasos asignados</p>
                <p className="text-[11px] text-stone-500 mt-0.5">
                  La orden no cuenta con pasos configurados para esta estación. Contacta al supervisor o administrador de línea.
                </p>
              </div>
            ) : displayedStationSteps.length === 0 ? (
              <div className="p-6 text-center text-stone-500 bg-stone-50 border border-dashed border-stone-300 rounded-2xl text-xs">
                <ShieldCheck className="w-8 h-8 text-blue-600 mx-auto mb-2" />
                <p className="font-bold text-stone-900">No hay pasos con tu filtro de supervisión en esta estación</p>
                <p className="text-[11px] text-stone-500 mt-0.5">
                  Los pasos asignados a tu supervisión se encuentran en otras estaciones de la línea.
                </p>
                <button
                  type="button"
                  onClick={() => setFilterSupervisorOnly(false)}
                  className="mt-3 px-3 py-1.5 bg-blue-600 text-white font-bold rounded-lg text-xs hover:bg-stone-800 transition shadow-xs"
                >
                  Ver todos los pasos de la estación
                </button>
              </div>
            ) : checklistMode === 'focus' && focusedStep ? (
              /* MODO ENFOQUE PASO A PASO (Fase 2 - Bento Apple Focus Mode) */
              isStationComplete ? (
                <div className="p-6 text-center bg-gradient-to-b from-emerald-50/60 to-white rounded-2xl border border-emerald-200/80 space-y-4">
                  <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center shadow-sm">
                    <CheckCircle className="w-9 h-9" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-black text-stone-900">
                      🎉 ¡Estación {assignment.station_number} Completada al 100%!
                    </h3>
                    <p className="text-xs text-stone-600 max-w-sm mx-auto">
                      Los {totalStationSteps} pasos de la <strong>PC #{active_unit.unit_number.toString().padStart(2, '0')}</strong> han sido ejecutados y validados con evidencia.
                    </p>
                  </div>

                  <div className="pt-2 max-w-md mx-auto space-y-2">
                    <button
                      onClick={handleFinishStation}
                      disabled={finishingUnit}
                      className="w-full min-h-[54px] bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-black text-sm rounded-2xl shadow-lg flex items-center justify-center gap-2.5 transition touch-manipulation pulse-glow"
                    >
                      {finishingUnit ? (
                        <><Loader2 className="w-5 h-5 animate-spin" /><span>Despachando...</span></>
                      ) : assignment.station_number >= order.total_stations ? (
                        <><CheckCircle className="w-5 h-5" /><span>🎉 Finalizar PC #{active_unit.unit_number.toString().padStart(2, '0')} (Fin de Línea)</span></>
                      ) : (
                        <><ArrowRightCircle className="w-5 h-5" /><span>Despachar PC #{active_unit.unit_number.toString().padStart(2, '0')} a Estación {assignment.station_number + 1} →</span></>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setChecklistMode('all')}
                      className="text-xs text-stone-500 hover:text-stone-800 font-semibold underline block mx-auto py-1"
                    >
                      Ver desglose de todos los pasos y fotos
                    </button>
                  </div>
                </div>
              ) : (() => {
                const currentStepIndex = displayedStationSteps.findIndex(s => s.step_number === focusedStep.step_number);
                const isTechnicianDone = technicianDoneSteps.includes(focusedStep.step_number);
                const supLog = supervisorStepLogsMap[focusedStep.step_number];
                const isSupervisorVerified = supervisorDoneSteps.includes(focusedStep.step_number) || Boolean(supLog);
                const isStepComplete = isSupervisorMode ? isSupervisorVerified : isTechnicianDone;
                const opLog = operatorStepLogsMap[focusedStep.step_number];

                return (
                  <div className="bg-white rounded-2xl border-2 border-blue-500/70 shadow-md p-4 space-y-4">
                    {/* Barra superior del paso */}
                    <div className="flex items-center justify-between gap-2 border-b border-stone-100 pb-3">
                      <div className="flex items-center gap-2.5">
                        <span className="w-9 h-9 rounded-xl bg-blue-600 text-white font-black text-sm flex items-center justify-center shadow-xs">
                          #{focusedStep.step_number}
                        </span>
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400 block">
                            Paso {currentStepIndex + 1} de {displayedStationSteps.length}
                          </span>
                          <span className="text-xs font-bold text-stone-800">
                            {isStepComplete ? "✓ Validado con Evidencia" : "En Espera de Evidencia"}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isStepComplete ? (
                          <span className="bg-emerald-100 text-emerald-800 border border-emerald-300 px-2.5 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1">
                            <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                            <span>OK</span>
                          </span>
                        ) : (
                          <span className="bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1 animate-pulse">
                            <Clock className="w-3.5 h-3.5 text-amber-600" />
                            <span>Pendiente</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Nombre de la Operación */}
                    <div>
                      <h2 className="text-base sm:text-lg font-black text-stone-900 leading-snug">
                        {focusedStep.operation}
                      </h2>
                      {focusedStep.description && (
                        <p className="text-xs text-stone-500 mt-1 leading-relaxed">
                          {focusedStep.description}
                        </p>
                      )}
                    </div>

                    {/* Criterio de Calidad QC */}
                    <div className={`p-3.5 rounded-2xl border flex items-start gap-2.5 ${
                      isStepComplete ? 'bg-emerald-50/70 border-emerald-300' : 'bg-stone-50 border-stone-200'
                    }`}>
                      <AlertCircle className={`w-4 h-4 mt-0.5 flex-shrink-0 ${
                        isStepComplete ? 'text-emerald-700' : 'text-blue-600'
                      }`} />
                      <div className="text-xs text-stone-800">
                        <strong className="block text-stone-900 font-bold mb-0.5">Criterio de Calidad:</strong>
                        <span>{focusedStep.qc_criteria || "Verificación estándar de ensamblaje"}</span>
                      </div>
                    </div>

                    {/* Guía Multimedia si existe */}
                    {focusedStep.media_url && (
                      <button
                        type="button"
                        onClick={() => onOpenMedia(focusedStep)}
                        className="w-full py-2.5 px-3 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold text-xs rounded-xl border border-blue-200 flex items-center justify-center gap-2 transition touch-manipulation active:scale-98"
                      >
                        <PlayCircle className="w-4 h-4 text-blue-600" />
                        <span>Ver Guía Visual / Video de Ensamblaje</span>
                      </button>
                    )}

                    {/* Evidencia registrada */}
                    {(opLog?.photo_url || supLog?.photo_url) && (
                      <div className="pt-2 border-t border-stone-100 space-y-2">
                        <span className="text-[10px] font-bold text-stone-400 uppercase tracking-wider block">
                          Evidencias Registradas:
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {opLog?.photo_url && (
                            <div 
                              onClick={() => onPreviewPhoto && onPreviewPhoto({
                                url: opLog.photo_url,
                                order_id: order?.order_id,
                                unit_number: active_unit?.unit_number,
                                step_number: focusedStep.step_number,
                                station_number: assignment?.station_number,
                                title: `PC #${active_unit?.unit_number ? active_unit.unit_number.toString().padStart(2, '0') : '??'} · Paso #${focusedStep.step_number}: ${focusedStep.operation}`,
                                subtitle: `Estación ${assignment?.station_number ?? 0} · Técnico: ${opLog.user_name}`,
                                operation: focusedStep.operation,
                                user_name: opLog.user_name,
                                is_supervisor_verified: false,
                                timestamp: opLog.timestamp,
                                peru_date: opLog.peru_date || formatPeruDate(opLog.timestamp),
                                peru_time: opLog.peru_time || formatPeruTime(opLog.timestamp),
                                peru_datetime: opLog.peru_datetime || formatPeruDateTime(opLog.timestamp),
                                duration_seconds: opLog.duration_seconds,
                                duration_formatted: opLog.duration_formatted || formatDuration(opLog.duration_seconds)
                              })}
                              className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-300 flex items-center gap-2.5 cursor-pointer hover:bg-emerald-100 transition touch-manipulation"
                            >
                              <img src={opLog.photo_url} alt="Foto" className="w-11 h-11 object-cover rounded-lg border border-emerald-400 flex-shrink-0" />
                              <div className="text-[11px] min-w-0 flex-1">
                                <span className="font-bold text-emerald-900 block truncate">✓ Evidencia Técnico</span>
                                <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-emerald-700 font-mono flex-wrap">
                                  <span>{opLog.peru_date || formatPeruDate(opLog.timestamp)}</span>
                                  <span>{opLog.peru_time || "Registrado"}</span>
                                </div>
                              </div>
                            </div>
                          )}
                          {supLog?.photo_url && (
                            <div 
                              onClick={() => onPreviewPhoto && onPreviewPhoto({
                                url: supLog.photo_url,
                                order_id: order?.order_id,
                                unit_number: active_unit?.unit_number,
                                step_number: focusedStep.step_number,
                                station_number: assignment?.station_number,
                                title: `PC #${active_unit?.unit_number ? active_unit.unit_number.toString().padStart(2, '0') : '??'} · V°B° Paso #${focusedStep.step_number}: ${focusedStep.operation}`,
                                subtitle: `Supervisión de Calidad · ${supLog.user_name}`,
                                operation: focusedStep.operation,
                                user_name: supLog.user_name,
                                is_supervisor_verified: true,
                                timestamp: supLog.timestamp,
                                peru_date: supLog.peru_date || formatPeruDate(supLog.timestamp),
                                peru_time: supLog.peru_time || formatPeruTime(supLog.timestamp),
                                peru_datetime: supLog.peru_datetime || formatPeruDateTime(supLog.timestamp),
                                duration_seconds: supLog.duration_seconds,
                                duration_formatted: supLog.duration_formatted || formatDuration(supLog.duration_seconds)
                              })}
                              className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-300 flex items-center gap-2.5 cursor-pointer hover:bg-indigo-100 transition touch-manipulation"
                            >
                              <img src={supLog.photo_url} alt="Foto Sup" className="w-11 h-11 object-cover rounded-lg border border-indigo-400 flex-shrink-0" />
                              <div className="text-[11px] min-w-0 flex-1">
                                <span className="font-bold text-indigo-900 block truncate">🛡️ V°B° Supervisor</span>
                                <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-indigo-700 font-mono flex-wrap">
                                  <span>{supLog.peru_date || formatPeruDate(supLog.timestamp)}</span>
                                  <span>{supLog.peru_time || "Auditado"}</span>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* BOTÓN PRIMARIO GIGANTE DE ACCIÓN (Ley de Fitts >= 54px) */}
                    <div className="pt-2">
                      {isSupervisorMode ? (
                        <button
                          type="button"
                          onClick={() => setSupervisorPhotoStepModal(focusedStep)}
                          className="w-full min-h-[54px] px-4 py-3 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white font-black text-sm rounded-2xl shadow-md flex items-center justify-center gap-2 transition touch-manipulation"
                        >
                          <ShieldCheck className="w-5 h-5 flex-shrink-0" />
                          <span>{isSupervisorVerified ? "Actualizar Foto y V°B° (Supervisor)" : `📸 Validar y Emitir V°B° Paso #${focusedStep.step_number}`}</span>
                        </button>
                      ) : isStepComplete ? (
                        <button
                          type="button"
                          onClick={() => setPhotoStepModal(focusedStep)}
                          className="w-full min-h-[52px] px-4 py-3 bg-emerald-50 hover:bg-emerald-100 active:scale-95 text-emerald-800 border-2 border-emerald-300 font-bold text-xs sm:text-sm rounded-2xl shadow-xs flex items-center justify-center gap-2 transition touch-manipulation"
                        >
                          <CheckCircle className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                          <span>✓ Paso #{focusedStep.step_number} OK (Toca para cambiar foto)</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPhotoStepModal(focusedStep)}
                          className="w-full min-h-[56px] px-4 py-3 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-black text-sm sm:text-base rounded-2xl shadow-lg flex items-center justify-center gap-2.5 transition touch-manipulation pulse-glow"
                        >
                          <Camera className="w-6 h-6 flex-shrink-0" />
                          <span>📸 Tomar Evidencia Paso #{focusedStep.step_number}</span>
                        </button>
                      )}
                    </div>

                    {/* Fila de Navegación Ergonómica (Anterior, Derivar, Siguiente) */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-stone-100">
                      <button
                        type="button"
                        disabled={currentStepIndex <= 0}
                        onClick={() => {
                          if (currentStepIndex > 0) {
                            hapticTap();
                            setFocusedStepNumber(displayedStationSteps[currentStepIndex - 1].step_number);
                          }
                        }}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold text-stone-700 bg-stone-100 hover:bg-stone-200 disabled:opacity-30 disabled:pointer-events-none transition touch-manipulation active:scale-95 flex items-center gap-1.5"
                      >
                        <span>← Anterior</span>
                      </button>

                      {!isStepComplete && (
                        <button
                          type="button"
                          onClick={() => setReassignStepModalData(focusedStep)}
                          className="min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold text-sky-700 bg-sky-50 hover:bg-sky-100 border border-sky-200 transition touch-manipulation active:scale-95 flex items-center gap-1"
                          title="Derivar a otra estación"
                        >
                          <ArrowRightCircle className="w-4 h-4 text-sky-600" />
                          <span className="hidden sm:inline">Derivar</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={currentStepIndex >= displayedStationSteps.length - 1}
                        onClick={() => {
                          if (currentStepIndex < displayedStationSteps.length - 1) {
                            hapticTap();
                            setFocusedStepNumber(displayedStationSteps[currentStepIndex + 1].step_number);
                          }
                        }}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold text-stone-700 bg-stone-100 hover:bg-stone-200 disabled:opacity-30 disabled:pointer-events-none transition touch-manipulation active:scale-95 flex items-center gap-1.5"
                      >
                        <span>Siguiente →</span>
                      </button>
                    </div>
                  </div>
                );
              })()
            ) : (
              /* MODO LISTA COMPLETA TRADICIONAL */
              displayedStationSteps.map((st) => {
              const isTechnicianDone = technicianDoneSteps.includes(st.step_number);
              const isSubmitting = submittingStep === st.step_number;
              const opLog = operatorStepLogsMap[st.step_number];
              const supLog = supervisorStepLogsMap[st.step_number];
              const isSupervisorVerified = supervisorDoneSteps.includes(st.step_number) || Boolean(supLog);
              // Para el supervisor, el paso SOLO es verde ("hecho") si ÉL lo verificó oficialmente
              // Para el técnico, el paso SOLO es verde ("hecho") si el TÉCNICO completó su propio paso
              const isStepComplete = isSupervisorMode ? isSupervisorVerified : isTechnicianDone;
              const isDone = isStepComplete;
              const isSupervisedByRole = isSupervisorUser && (!supervisedStepsSet || supervisedStepsSet.has(st.step_number));
              const isHeroStep = activePendingStep && activePendingStep.step_number === st.step_number && !isStepComplete;

              return (
                <div
                  key={st.step_number}
                  id={`step-card-${st.step_number}`}
                  className={`w-full text-left rounded-2xl border-2 overflow-hidden transition-all duration-200 select-none ${
                    isStepComplete
                      ? 'bg-emerald-50/70 border-emerald-400 shadow-sm'
                      : isHeroStep
                        ? 'bg-blue-50/30 border-blue-500 ring-2 ring-blue-400/40 shadow-md'
                        : isSupervisorMode
                          ? isTechnicianDone
                            ? 'bg-emerald-50/30 border-emerald-300 hover:border-emerald-400 shadow-xs'
                            : 'bg-stone-50/90 border-stone-300 hover:border-amber-400 shadow-xs'
                          : isSubmitting
                            ? 'bg-stone-100 border-stone-300 scale-[0.99] opacity-80'
                            : 'bg-white border-stone-200 hover:border-stone-300 hover:shadow-md shadow-sm'
                  }`}
                >
                  <div className="flex items-stretch">
                    {/* Panel izquierdo — Checkbox visual grande interactivo */}
                    <div 
                      onClick={() => handleToggleStep(st)}
                      className={`w-14 sm:w-16 flex-shrink-0 flex flex-col items-center justify-center gap-1 py-4 transition-colors cursor-pointer touch-manipulation ${
                        isStepComplete
                          ? 'bg-emerald-500 hover:bg-emerald-600 text-white'
                          : isHeroStep
                            ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-xs'
                            : isSupervisorMode
                              ? isTechnicianDone
                              ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-r border-emerald-200'
                              : 'bg-stone-100 hover:bg-amber-50 text-stone-600 border-r border-stone-200'
                            : isSubmitting
                              ? 'bg-stone-400 text-white'
                              : 'bg-stone-100 hover:bg-stone-200 text-stone-600'
                      }`}
                    >
                      {isSubmitting ? (
                        <Loader2 className="w-7 h-7 text-white animate-spin" />
                      ) : isStepComplete ? (
                        <>
                          <CheckCircle className="w-7 h-7 text-white" />
                          <span className="text-[9px] font-bold text-emerald-100 uppercase">
                            {isSupervisorMode ? "V°B° OK" : "Hecho"}
                          </span>
                          <span className="text-[8px] text-emerald-200 opacity-90 font-mono">
                            {isSupervisorMode ? "(Editar)" : "(Quitar)"}
                          </span>
                        </>
                      ) : isSupervisorMode ? (
                        isTechnicianDone ? (
                          <>
                            <div className="w-8 h-8 rounded-full border-2 border-emerald-500 bg-white flex items-center justify-center shadow-xs">
                              <Check className="w-4 h-4 text-emerald-600" />
                            </div>
                            <span className="text-[9px] font-extrabold text-emerald-800 uppercase tracking-tight text-center leading-tight">
                              Técnico OK
                            </span>
                            <span className="text-[7px] text-amber-700 font-bold tracking-tight">
                              (Falta V°B°)
                            </span>
                          </>
                        ) : (
                          <>
                            <div className="w-8 h-8 rounded-full border-2 border-dashed border-amber-500 bg-white flex items-center justify-center shadow-xs">
                              <Clock className="w-4 h-4 text-amber-600" />
                            </div>
                            <span className="text-[9px] font-extrabold text-amber-800 uppercase tracking-tight">
                              Pendiente
                            </span>
                          </>
                        )
                      ) : (
                        <>
                          <div className="w-8 h-8 rounded-full border-2 border-dashed border-stone-400 bg-white flex items-center justify-center">
                            <Check className="w-4 h-4 text-stone-300" />
                          </div>
                          <span className="text-[9px] font-bold text-stone-500 uppercase">
                            {requirePhotoVerification ? "Foto" : "Toca"}
                          </span>
                        </>
                      )}
                    </div>

                    {/* Contenido del paso */}
                    <div className="flex-1 min-w-0 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div 
                          className="flex-1 min-w-0 cursor-pointer"
                          onClick={() => handleToggleStep(st)}
                        >
                          <p className={`text-sm font-bold leading-snug mb-1 ${
                            isStepComplete ? 'text-emerald-900' : 'text-stone-900'
                          }`}>
                            <span className={`text-[10px] font-bold mr-1.5 px-1.5 py-0.5 rounded ${
                              isStepComplete ? 'bg-emerald-200 text-emerald-800' : 'bg-stone-200 text-stone-700'
                            }`}>
                              #{st.step_number}
                            </span>
                            {st.operation}
                            {st.origin_station_number ? (
                              <span className="text-[9px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-1.5 py-0.5 rounded ml-1.5 inline-block">
                                Línea E{st.origin_station_number} {st.origin_station_name ? `· ${st.origin_station_name}` : ''}
                              </span>
                            ) : (st.station_number > 0 && (
                              <span className="text-[9px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-1.5 py-0.5 rounded ml-1.5 inline-block">
                                Estación {st.station_number} {st.station_name ? `· ${st.station_name}` : ''}
                              </span>
                            ))}
                            {st.is_delegated_in && (
                              <span className="text-[9px] font-bold bg-stone-200 text-stone-800 px-1.5 py-0.5 rounded border border-stone-200 ml-1.5 inline-block">
                                Recibido de E{st.delegated_from_station}
                              </span>
                            )}
                            {isSupervisorMode ? (
                              isSupervisorVerified ? (
                                <span className="text-[9px] font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 px-2 py-0.5 rounded-full ml-1.5 inline-flex items-center gap-1 shadow-2xs">
                                  <ShieldCheck className="w-3 h-3 text-emerald-700" />
                                  <span>V°B° Supervisor Aprobado</span>
                                </span>
                              ) : isTechnicianDone ? (
                                <span className="text-[9px] font-bold bg-emerald-50 text-emerald-900 border border-emerald-300 px-2 py-0.5 rounded-full ml-1.5 inline-flex items-center gap-1 shadow-2xs">
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span>Operario completó ({opLog?.user_name || 'Técnico'}) · Falta tu V°B°</span>
                                </span>
                              ) : (
                                <span className="text-[9px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-full ml-1.5 inline-flex items-center gap-1">
                                  <Clock className="w-3 h-3 text-amber-600" />
                                  <span>Pendiente de verificación</span>
                                </span>
                              )
                            ) : (
                              isSupervisorUser && (
                                supervisedStepsSet ? (
                                  supervisedStepsSet.has(st.step_number) ? (
                                    <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 px-2 py-0.5 rounded ml-1.5 inline-flex items-center gap-1">
                                      <ShieldCheck className="w-3 h-3 text-emerald-700" />
                                      <span>Supervisión Asignada</span>
                                    </span>
                                  ) : (
                                    <span className="text-[9px] text-stone-400 font-medium ml-1.5 hidden sm:inline">
                                      (Sin supervisión requerida)
                                    </span>
                                  )
                                ) : null
                              )
                            )}
                          </p>

                          {/* Indicador de 2 técnicos asignados */}
                          {st.assigned_technicians && st.assigned_technicians.length > 1 && (
                            <div className="flex items-center gap-1.5 flex-wrap my-1">
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 px-2 py-0.5 rounded-md">
                                <Users className="w-3 h-3 text-indigo-600" />
                                <span>2 Técnicos:</span>
                                <strong>{st.assigned_technicians.map(t => t.name).join(' & ')}</strong>
                              </span>
                            </div>
                          )}

                          {st.description && (
                            <p className="text-[11px] text-gray-500 leading-relaxed mb-2">{st.description}</p>
                          )}
                          <div className={`flex items-start gap-1.5 rounded-lg px-2 py-1.5 ${
                            isStepComplete ? 'bg-emerald-100/60' : 'bg-stone-100 border border-stone-200'
                          }`}>
                            <AlertCircle className={`w-3.5 h-3.5 mt-0.5 flex-shrink-0 ${
                              isStepComplete ? 'text-emerald-700' : 'text-stone-500'
                            }`} />
                            <p className={`text-xs ${
                              isStepComplete ? 'text-emerald-950 font-medium' : 'text-stone-800'
                            }`}>
                              <strong>Criterio de Calidad:</strong> {st.qc_criteria || "Verificación estándar de ensamblaje"}
                            </p>
                          </div>

                          {/* Alerta contextual para el técnico cuando el supervisor revisó antes */}
                          {isSupervisorVerified && !isTechnicianDone && !isSupervisorMode && (
                            <div className="mt-2.5 p-2 bg-amber-50/90 border border-amber-300 rounded-xl flex items-center justify-between gap-2 shadow-2xs">
                              <div className="flex items-center gap-2">
                                <ShieldCheck className="w-4 h-4 text-amber-600 flex-shrink-0" />
                                <div>
                                  <p className="text-xs font-bold text-amber-900 leading-tight">
                                    Supervisión Registrada Previamente ({supLog?.user_name || 'Supervisor'})
                                  </p>
                                  <p className="text-[10px] text-amber-700 leading-tight mt-0.5">
                                    ⚠️ El técnico de la estación debe ejecutar y verificar su propio paso de forma obligatoria.
                                  </p>
                                </div>
                              </div>
                            </div>
                          )}

                          {/* Miniaturas de Evidencias (Técnico y Supervisor totalmente separados) */}
                          <div className="mt-2 flex items-center gap-3 flex-wrap">
                            {/* Evidencia tomada por el TÉCNICO */}
                            {(opLog?.photo_url || opLog?.media_url) && (() => {
                              const mediaUrl = opLog.photo_url || opLog.media_url;
                              const isVid = mediaUrl.toLowerCase().endsWith('.mp4') || mediaUrl.toLowerCase().endsWith('.webm');
                              return (
                                <div className="flex items-center gap-2 bg-emerald-50/60 p-1.5 rounded-xl border border-emerald-200">
                                  <div
                                    className="w-11 h-11 rounded-lg bg-black relative flex items-center justify-center shadow-2xs cursor-pointer overflow-hidden group hover:opacity-90 border-2 border-emerald-400 flex-shrink-0"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onPreviewPhoto && onPreviewPhoto({
                                        url: mediaUrl,
                                        title: `PC #${active_unit?.unit_number ? active_unit.unit_number.toString().padStart(2, '0') : '??'} · Paso #${st.step_number}: ${st.operation}`,
                                        subtitle: `Estación ${assignment?.station_number ?? 0} · Técnico: ${opLog?.user_name || 'Operario'}`,
                                        operation: st.operation,
                                        user_name: opLog?.user_name || 'Operario',
                                        is_supervisor_verified: false,
                                        timestamp: opLog?.timestamp,
                                        peru_date: opLog?.peru_date || formatPeruDate(opLog?.timestamp),
                                        peru_time: opLog?.peru_time || formatPeruTime(opLog?.timestamp),
                                        peru_datetime: opLog?.peru_datetime || formatPeruDateTime(opLog?.timestamp),
                                        duration_seconds: opLog?.duration_seconds,
                                        duration_formatted: opLog?.duration_formatted || formatDuration(opLog?.duration_seconds),
                                        order_id: order?.order_id,
                                        unit_number: active_unit?.unit_number,
                                        step_number: st.step_number,
                                        station_number: assignment?.station_number
                                      });
                                    }}
                                  >
                                    {isVid ? (
                                      <>
                                        <video src={`${mediaUrl}#t=0.001`} className="w-full h-full object-cover" muted playsInline preload="metadata" />
                                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                                          <Play className="w-4 h-4 text-white fill-white" />
                                        </div>
                                      </>
                                    ) : (
                                      <img src={mediaUrl} alt={`Evidencia técnico #${st.step_number}`} className="w-full h-full object-cover" />
                                    )}
                                  </div>
                                  <div className="text-[10px]">
                                    <span className="font-bold flex items-center gap-1 text-emerald-800">
                                      <Check className="w-3 h-3 text-emerald-600 flex-shrink-0" />
                                      <span>{isVid ? "Video (8s)" : "Foto"} del técnico</span>
                                    </span>
                                    <span className="text-[9px] text-stone-600 block">
                                      {opLog?.user_name || 'Operario'}
                                    </span>
                                    <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                      {opLog?.timestamp && (
                                        <span className="inline-flex items-center gap-0.5 text-[9px] font-mono text-emerald-900 bg-emerald-100/90 px-1.5 py-0.5 rounded border border-emerald-300">
                                          <Clock className="w-2.5 h-2.5 text-emerald-700" />
                                          <span>{opLog.peru_date ? `${opLog.peru_date} ` : ''}{opLog.peru_time || formatPeruTime(opLog.timestamp)}</span>
                                        </span>
                                      )}
                                      {(opLog?.duration_seconds !== null && opLog?.duration_seconds !== undefined) && (
                                        <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-blue-900 bg-blue-100/90 px-1.5 py-0.5 rounded border border-blue-300">
                                          <Timer className="w-2.5 h-2.5 text-blue-700" />
                                          <span>Tomó {opLog.duration_formatted || formatDuration(opLog.duration_seconds)}</span>
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })()}

                            {/* Evidencia tomada por el SUPERVISOR */}
                            {(supLog?.photo_url || supLog?.media_url) && (() => {
                              const mediaUrl = supLog.photo_url || supLog.media_url;
                              const isVid = mediaUrl.toLowerCase().endsWith('.mp4') || mediaUrl.toLowerCase().endsWith('.webm');
                              return (
                                <div className="flex items-center gap-2 bg-indigo-50/70 p-1.5 rounded-xl border border-indigo-200">
                                  <div
                                    className="w-11 h-11 rounded-lg bg-black relative flex items-center justify-center shadow-2xs cursor-pointer overflow-hidden group hover:opacity-90 border-2 border-indigo-400 flex-shrink-0"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onPreviewPhoto && onPreviewPhoto({
                                        url: mediaUrl,
                                        title: `PC #${active_unit?.unit_number ? active_unit.unit_number.toString().padStart(2, '0') : '??'} · Paso #${st.step_number}: ${st.operation}`,
                                        subtitle: `Supervisión de Calidad · ${st.operation}`,
                                        operation: st.operation,
                                        user_name: supLog?.user_name || 'Supervisor',
                                        is_supervisor_verified: true,
                                        timestamp: supLog?.timestamp,
                                        peru_date: supLog?.peru_date || formatPeruDate(supLog?.timestamp),
                                        peru_time: supLog?.peru_time || formatPeruTime(supLog?.timestamp),
                                        peru_datetime: supLog?.peru_datetime || formatPeruDateTime(supLog?.timestamp),
                                        order_id: order?.order_id,
                                        unit_number: active_unit?.unit_number,
                                        step_number: st.step_number,
                                        station_number: 0
                                      });
                                    }}
                                  >
                                    {isVid ? (
                                      <>
                                        <video src={`${mediaUrl}#t=0.001`} className="w-full h-full object-cover" muted playsInline preload="metadata" />
                                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                                          <Play className="w-4 h-4 text-white fill-white" />
                                        </div>
                                      </>
                                    ) : (
                                      <img src={mediaUrl} alt={`Evidencia supervisor #${st.step_number}`} className="w-full h-full object-cover" />
                                    )}
                                  </div>
                                  <div className="text-[10px]">
                                    <span className="font-bold flex items-center gap-1 text-indigo-900">
                                      <ShieldCheck className="w-3 h-3 text-indigo-600 flex-shrink-0" />
                                      <span>V°B° Supervisor</span>
                                    </span>
                                    <span className="text-[9px] text-stone-600 block">
                                      {supLog?.user_name || 'Supervisor'}
                                    </span>
                                    {supLog?.timestamp && (
                                      <span className="inline-flex items-center gap-0.5 text-[9px] font-mono text-indigo-900 bg-indigo-100/90 px-1.5 py-0.5 rounded border border-indigo-300 mt-0.5">
                                        <Clock className="w-2.5 h-2.5 text-indigo-700" />
                                        <span>{supLog.peru_date ? `${supLog.peru_date} ` : ''}{supLog.peru_time || formatPeruTime(supLog.timestamp)}</span>
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            })()}
                          </div>

                          {/* Botón de Acción Directo de Supervisor para Tomar Foto de Cumplimiento */}
                          {(isSupervisedByRole || isSupervisorMode) && (
                            <div className="mt-2.5 pt-2 border-t border-stone-200 flex items-center gap-2 flex-wrap">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSupervisorPhotoStepModal(st);
                                }}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition touch-target ${
                                  isSupervisorVerified
                                    ? "bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300"
                                    : "bg-amber-600 hover:bg-amber-700 text-white shadow-sm font-extrabold"
                                }`}
                                title="Supervisor: Tomar foto oficial evidenciando que ya se cumplió"
                              >
                                <Camera className="w-3.5 h-3.5" />
                                <span>{isSupervisorVerified ? "Actualizar Foto Cumplimiento" : "📸 Verificar y Tomar Foto (Supervisor)"}</span>
                              </button>
                              <span className="text-[10px] text-stone-600 font-medium">
                                {isSupervisorVerified ? `V°B° emitido por ${supLog?.user_name || 'Supervisor'}` : "Valida con foto para aprobar este paso"}
                              </span>
                            </div>
                          )}

                          {isSupervisorMode ? (
                            <p className="text-[9px] text-stone-500 mt-2 flex items-center gap-1">
                              <Camera className="w-2.5 h-2.5 text-amber-600" />
                              <span>{isSupervisorVerified ? "Paso certificado. Toca para volver a capturar si requieres corregir." : "Toca el paso para tomar la foto de cumplimiento y otorgar V°B°."}</span>
                            </p>
                          ) : isTechnicianDone ? (
                            <p className="text-[9px] text-emerald-600 mt-2 flex items-center gap-1 font-medium">
                              <span>↩</span> Toca la casilla izquierda si deseas desmarcar
                            </p>
                          ) : !isSubmitting && (
                            <p className="text-[9px] text-gray-400 mt-2 flex items-center gap-1">
                              <Camera className="w-2.5 h-2.5 text-blue-500" />
                              {requirePhotoVerification ? "Toca para tomar foto de verificación y aprobar" : "Toca para marcar conforme"}
                            </p>
                          )}
                        </div>

                        {/* Bloque Ergonómico Unificado de Acción Industrial */}
                        <div className="flex items-center gap-1.5 ml-2 flex-shrink-0">
                          {/* Botón Primario Unificado (Touch Target >= 48px) */}
                          {isSupervisorMode ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSupervisorPhotoStepModal(st);
                              }}
                              className={`min-h-[48px] px-3.5 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-xs touch-manipulation active:scale-95 ${
                                isSupervisorVerified
                                  ? "bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300"
                                  : "bg-amber-600 hover:bg-amber-700 text-white shadow-sm font-extrabold"
                              }`}
                              title="Supervisor: Tomar foto oficial evidenciando que ya se cumplió"
                            >
                              <ShieldCheck className="w-5 h-5 flex-shrink-0" />
                              <span className="hidden sm:inline">{isSupervisorVerified ? "V°B° Aprobado" : "Emitir V°B°"}</span>
                              <span className="sm:hidden">{isSupervisorVerified ? "V°B° OK" : "V°B°"}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPhotoStepModal(st);
                              }}
                              className={`min-h-[48px] px-3.5 sm:px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 touch-manipulation active:scale-95 ${
                                isStepComplete
                                  ? "bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 shadow-2xs"
                                  : isHeroStep
                                    ? "bg-blue-600 hover:bg-blue-700 text-white shadow-md font-extrabold pulse-glow"
                                    : "bg-blue-600 hover:bg-blue-700 text-white shadow-sm font-bold"
                              }`}
                              title={isStepComplete ? "Evidencia registrada. Toca para ver o re-tomar" : "Tomar foto y verificar paso"}
                            >
                              {isStepComplete ? (
                                <>
                                  <CheckCircle className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                                  <span className="hidden sm:inline">Evidencia OK</span>
                                  <span className="sm:hidden">OK</span>
                                </>
                              ) : (
                                <>
                                  <Camera className="w-5 h-5 flex-shrink-0" />
                                  <span className="hidden sm:inline">Tomar Evidencia</span>
                                  <span className="sm:hidden">Foto</span>
                                </>
                              )}
                            </button>
                          )}

                          {/* Acciones complementarias (Touch Target >= 44px) */}
                          {st.media_url && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); onOpenMedia(st); }}
                              className="w-11 h-11 min-h-[44px] min-w-[44px] bg-stone-100 hover:bg-stone-200 text-blue-600 border border-stone-200 rounded-xl flex items-center justify-center transition active:scale-95 touch-manipulation"
                              title="Ver guía visual"
                            >
                              <PlayCircle className="w-5 h-5" />
                            </button>
                          )}
                          {!isStepComplete && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setReassignStepModalData(st);
                              }}
                              className="w-11 h-11 min-h-[44px] min-w-[44px] bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 rounded-xl flex items-center justify-center transition shadow-xs active:scale-95 touch-manipulation"
                              title="Derivar este proceso a otra estación"
                            >
                              <ArrowRightCircle className="w-5 h-5 text-sky-600" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            }))}
          </div>

            </Card>

            {/* Confirmación al Final del Checklist */}
            <Card className="p-4 bg-white border border-stone-200/90 shadow-sm rounded-3xl text-center">
              <div className="flex items-center justify-center gap-2 text-xs font-bold text-stone-700">
                <CheckCircle className="w-4 h-4 text-emerald-600" />
                <span>Fin del Checklist · Estación {assignment.station_number}</span>
              </div>
              <p className="text-[11px] text-stone-400 mt-0.5">
                {isStationComplete
                  ? "✓ Todos los pasos y fotos han sido registrados. Puedes despachar la unidad desde el panel lateral izquierdo o aquí:"
                  : `Progreso: ${technicianVerifiedCount} de ${totalStationSteps} pasos completados.`}
              </p>
              {isStationComplete && (
                <div className="mt-3 max-w-sm mx-auto">
          <div className="p-3 pt-0">
            {isSupervisorMode ? (
              <button
                type="button"
                onClick={() => setSupervisorAuditModalOpen(true)}
                className="w-full py-3.5 bg-amber-600 hover:bg-amber-700 active:scale-[0.99] text-white font-bold text-sm rounded-2xl shadow-md flex items-center justify-center gap-2 transition touch-target"
              >
                <ShieldCheck className="w-5 h-5" />
                <span>
                  {activeSupervisorAudit?.status === "APPROVED"
                    ? `V°B° Oficial Otorgado a PC #${active_unit.unit_number.toString().padStart(2, '0')} (Ver / Modificar)`
                    : `🛡️ Emitir V°B° Oficial Normativo a PC #${active_unit.unit_number.toString().padStart(2, '0')}`}
                </span>
              </button>
            ) : isHistorical ? (
              <div className="bg-stone-50 p-4 rounded-2xl text-center border border-stone-200 space-y-2.5">
                <div className="flex items-center justify-center gap-2 text-stone-800">
                  <CheckCircle className="w-4 h-4 text-emerald-600" />
                  <span className="text-xs font-bold">
                    PC #{active_unit.unit_number.toString().padStart(2, '0')} ya completada y despachada
                  </span>
                </div>
                <p className="text-[11px] text-stone-500">
                  Esta unidad se encuentra actualmente en la <strong>Estación {active_unit.current_station}</strong>. Puedes revisar sus evidencias arriba.
                </p>
                {units_in_station && units_in_station.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      localStorage.setItem('qc_active_unit', units_in_station[0].unit_number);
                      onSelectUnit && onSelectUnit(units_in_station[0].unit_number);
                    }}
                    className="mt-1 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs inline-flex items-center gap-1.5 transition touch-target"
                  >
                    <span>Continuar con PC #{units_in_station[0].unit_number.toString().padStart(2, '0')} en tu estación →</span>
                  </button>
                ) : (
                  <span className="text-[11px] text-stone-400 italic block mt-1">
                    No tienes más PCs en cola en este momento.
                  </span>
                )}
              </div>
            ) : active_unit.overall_status === "FAILED" ? (
              <div className="bg-rose-50 p-3.5 rounded-2xl text-center border border-rose-300 space-y-2">
                <p className="text-xs font-bold text-rose-900 flex items-center justify-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  <span>PC Bloqueada por Falla</span>
                </p>
                <p className="text-[11px] text-rose-800 leading-snug">
                  No se puede despachar la PC #{active_unit.unit_number.toString().padStart(2, '0')} mientras tenga una falla activa.
                </p>
                <button
                  type="button"
                  onClick={handleResumeUnitFromWorkspace}
                  className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs flex items-center justify-center gap-1.5 transition touch-target"
                >
                  <CheckCircle className="w-4 h-4" />
                  <span>✓ Subsanar Falla Ahora</span>
                </button>
              </div>
            ) : isStationComplete ? (
              <button
                onClick={handleFinishStation}
                disabled={finishingUnit}
                className="w-full py-4 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold text-base rounded-2xl shadow-lg flex items-center justify-center gap-3 transition touch-target pulse-glow"
              >
                {finishingUnit ? (
                  <><Loader2 className="w-6 h-6 animate-spin" /><span>Despachando...</span></>
                ) : assignment.station_number >= order.total_stations ? (
                  <><CheckCircle className="w-6 h-6" /><span>🎉 Finalizar y Aprobar PC #{active_unit.unit_number.toString().padStart(2, '0')} (Fin de Línea)</span></>
                ) : (
                  <><ArrowRightCircle className="w-6 h-6" /><span>Despachar PC #{active_unit.unit_number.toString().padStart(2, '0')} a Estación {assignment.station_number + 1} →</span></>
                )}
              </button>
            ) : allStepsDone && stepsMissingPhotos.length > 0 ? (
              <div className="bg-amber-50 p-3.5 rounded-2xl text-center border border-amber-300 space-y-2">
                <p className="text-xs font-bold text-amber-900 flex items-center justify-center gap-1.5">
                  <Camera className="w-4 h-4 text-amber-700" />
                  <span>Fotos obligatorias requeridas ({stepsMissingPhotos.length} pendiente{stepsMissingPhotos.length > 1 ? 's' : ''})</span>
                </p>
                <p className="text-[11px] text-amber-800 leading-snug">
                  Para despachar la PC debes adjuntar la foto de evidencia de: <strong>Paso #{stepsMissingPhotos[0]?.step_number}: {stepsMissingPhotos[0]?.operation}</strong>.
                </p>
                <button
                  type="button"
                  onClick={() => setPhotoStepModal(stepsMissingPhotos[0])}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl transition inline-flex items-center gap-1.5 shadow-xs touch-target"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Tomar Foto de Paso #{stepsMissingPhotos[0]?.step_number} Ahora</span>
                </button>
              </div>
            ) : (
              <div className="bg-stone-50 p-3.5 rounded-2xl text-center text-xs text-stone-500 border border-stone-200">
                Completa los {totalStationSteps} pasos de la <strong>PC #{active_unit.unit_number.toString().padStart(2, '0')}</strong> para habilitar su despacho.
              </div>
            )}
          </div>

                </div>
              )}
            </Card>
          </main>
        </div>
      ) : (
        <div className="max-w-lg mx-auto py-8">
        <Card className="p-8 text-center bg-white border border-stone-200/80 rounded-3xl shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-stone-100 text-stone-400 flex items-center justify-center mx-auto mb-3 shadow-2xs">
            <Inbox className="w-7 h-7" />
          </div>
          <h3 className="text-base font-bold text-stone-800">Sin PCs en tu estación</h3>
          <p className="text-xs text-stone-500 mt-1 max-w-sm mx-auto">
            {completed_units && completed_units.length > 0 && (!units_in_station || units_in_station.length === 0)
              ? `Has completado y despachado ${completed_units.length} PC(s). Esperando que la estación anterior procese nuevas unidades...`
              : "Esperando que la estación anterior complete y despache unidades a tu puesto..."}
          </p>
          {completed_units && completed_units.length > 0 && (
            <div className="mt-4 pt-3 border-t border-stone-100">
              <span className="text-[11px] font-bold text-stone-600 block mb-2">
                Consultar historial de PCs que ya pasaron por tu estación ({completed_units.length}):
              </span>
              <div className="flex items-center justify-center gap-1.5 flex-wrap max-h-48 overflow-y-auto p-1">
                {completed_units.map(u => (
                  <button
                    key={u.unit_number}
                    type="button"
                    onClick={() => {
                      onSelectUnit && onSelectUnit(u.unit_number);
                    }}
                    className="px-2.5 py-1 text-xs font-bold bg-stone-50 hover:bg-stone-100 text-stone-700 border border-stone-200 rounded-lg transition"
                  >
                    PC #{u.unit_number.toString().padStart(2, '0')}
                  </button>
                ))}
              </div>
            </div>
          )}
        </Card>

        </div>
      )}

      {/* Modal Confirmación Móvil: Quitar Imagen de Evidencia (Anti-clic accidental) */}
      {confirmRemoveImageStep && (
        <div
          className="fixed inset-0 z-[95] bg-black/75 flex items-end sm:items-center justify-center sm:p-4 fade-in backdrop-blur-xs"
          onClick={() => setConfirmRemoveImageStep(null)}
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-2xl w-full sm:max-w-sm overflow-hidden shadow-2xl border border-stone-200 p-5 space-y-4 safe-area-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-extrabold text-stone-900 leading-snug">
                  ¿Estás seguro de quitar la imagen?
                </h3>
                <p className="text-xs text-stone-600 mt-1 leading-relaxed">
                  El <strong>Paso #{confirmRemoveImageStep.step.step_number}</strong> ({confirmRemoveImageStep.step.operation}) volverá a quedar pendiente y tendrás que volver a tomar la foto de evidencia.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmRemoveImageStep(null)}
                className="p-1.5 text-stone-400 hover:text-stone-700 rounded-lg"
                aria-label="Cancelar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {confirmRemoveImageStep.photoUrl && (
              <div className="flex items-center gap-2.5 p-2 rounded-xl bg-stone-50 border border-stone-200">
                <img
                  src={confirmRemoveImageStep.photoUrl}
                  alt={`Evidencia Paso ${confirmRemoveImageStep.step.step_number}`}
                  className="w-12 h-12 rounded-lg object-cover border border-stone-300 flex-shrink-0"
                />
                <span className="text-[11px] font-medium text-stone-600 leading-tight">
                  Evidencia actual guardada en este paso
                </span>
              </div>
            )}

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setConfirmRemoveImageStep(null)}
                className="flex-1 min-h-[48px] px-4 py-2.5 bg-stone-100 hover:bg-stone-200 active:scale-95 text-stone-800 font-bold text-xs rounded-xl transition touch-manipulation"
              >
                No, mantener
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = confirmRemoveImageStep;
                  setConfirmRemoveImageStep(null);
                  await executeUncheckStep(target.step, target.mode);
                }}
                className="flex-1 min-h-[48px] px-4 py-2.5 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white font-bold text-xs rounded-xl shadow-sm flex items-center justify-center gap-1.5 transition touch-manipulation"
              >
                <Trash2 className="w-4 h-4" />
                <span>Sí, quitar imagen</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modales */}
      {/* Modal Captura de Foto para Paso */}
      {photoStepModal && active_unit && (
        <CameraCaptureModal
          title={`PC #${active_unit.unit_number.toString().padStart(2, '0')} · Paso #${photoStepModal.step_number}: ${photoStepModal.operation}`}
          subtitle={photoStepModal.operation}
          prefix={`step_${order.order_id}_pc${active_unit.unit_number}_p${photoStepModal.step_number}`}
          onCapture={(photoUrl) => {
            handleVerifyStepWithPhoto(photoStepModal, photoUrl);
          }}
          onClose={() => setPhotoStepModal(null)}
        />
      )}

      {/* Modal Captura de Foto de Cumplimiento (Supervisor) */}
      {supervisorPhotoStepModal && active_unit && (
        <CameraCaptureModal
          title={`🛡️ FOTO DE CUMPLIMIENTO (SUPERVISOR) · PC #${active_unit.unit_number.toString().padStart(2, '0')}`}
          subtitle={`Paso #${supervisorPhotoStepModal.step_number}: ${supervisorPhotoStepModal.operation}`}
          prefix={`sup_${order.order_id}_pc${active_unit.unit_number}_p${supervisorPhotoStepModal.step_number}`}
          onCapture={(photoUrl) => {
            handleSupervisorVerifyStepPhoto(supervisorPhotoStepModal, photoUrl);
          }}
          onClose={() => setSupervisorPhotoStepModal(null)}
        />
      )}

      {/* Modal Derivar Estación Completa */}
      {transferModalOpen && active_unit && (
        <TransferUnitModal
          unit={active_unit}
          order={order}
          currentStation={assignment.station_number}
          allStations={all_stations}
          currentUser={currentUser}
          onClose={() => setTransferModalOpen(false)}
          onSuccess={(msg) => {
            notify(msg);
            setTransferModalOpen(false);
            onRefresh();
          }}
        />
      )}

      {/* Modal Derivar Proceso / Paso Individual */}
      {reassignStepModalData && active_unit && (
        <ReassignStepModal
          step={reassignStepModalData}
          unit={active_unit}
          order={order}
          currentStation={assignment.station_number}
          allStations={all_stations}
          currentUser={currentUser}
          onClose={() => setReassignStepModalData(null)}
          onSuccess={(msg) => {
            notify(msg);
            setReassignStepModalData(null);
            onRefresh();
          }}
        />
      )}

      {/* Modal Oficial de Auditoría y V°B° del Supervisor QC */}
      {supervisorAuditModalOpen && active_unit && (
        <SupervisorAuditModal
          isOpen={supervisorAuditModalOpen}
          onClose={() => setSupervisorAuditModalOpen(false)}
          orderId={order.order_id}
          unitNumber={active_unit.unit_number}
          serialNumber={active_unit.serial_number}
          modelName={order.model_name}
          currentUser={currentUser}
          notify={notify}
          onSuccess={(res) => {
            setActiveSupervisorAudit({
              supervisor_name: currentUser.name,
              status: res.unit?.supervisor_approved ? "APPROVED" : "REJECTED",
              created_at: new Date().toISOString(),
              notes: res.notes || ""
            });
            onRefresh && onRefresh();
          }}
        />
      )}

      {/* Barra de Acción Rápida Móvil en Zona del Pulgar (Fase 2 - Bento Apple Thumb Zone) */}
      {active_unit && !isHistorical && (() => {
        // En Modo Focus, el paso objetivo es estrictamente el paso actualmente enfocado por el operario (Ley de Tesler)
        const targetStep = checklistMode === 'focus' && focusedStep
          ? focusedStep
          : (isSupervisorMode ? activePendingStep : (activePendingStep || stepsMissingPhotos[0] || displayedStationSteps[0]));
        const isTargetStepDone = targetStep ? (isSupervisorMode ? supervisorDoneSteps.includes(targetStep.step_number) : technicianDoneSteps.includes(targetStep.step_number)) : false;

        return (
          <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-stone-200/90 px-3.5 py-2.5 shadow-[0_-8px_24px_rgba(0,0,0,0.08)] flex items-center justify-between gap-3 safe-area-bottom">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-black text-stone-900 font-mono">
                  PC #{active_unit.unit_number.toString().padStart(2, '0')}
                </span>
                <span className="text-[10px] text-stone-500 font-medium truncate">
                  · {isSupervisorMode ? `Sup. E${assignment.station_number}` : `Estación ${assignment.station_number}`}
                </span>
              </div>
              <p className="text-[11px] text-stone-600 font-medium truncate">
                {active_unit.overall_status === "FAILED" ? (
                  <span className="text-rose-600 font-bold">Bloqueada por falla activa</span>
                ) : isStationComplete ? (
                  <span className="text-emerald-700 font-bold">✓ Lista para despacho ({technicianVerifiedCount}/{totalStationSteps})</span>
                ) : targetStep ? (
                  <span>Paso #{targetStep.step_number}: <strong>{targetStep.operation}</strong></span>
                ) : (
                  <span>{technicianVerifiedCount}/{totalStationSteps} pasos listos</span>
                )}
              </p>
            </div>

            <div className="flex-shrink-0">
              {active_unit.overall_status === "FAILED" ? (
                <button
                  type="button"
                  onClick={handleResumeUnitFromWorkspace}
                  className="min-h-[48px] px-4 py-2 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white font-bold text-xs rounded-xl shadow-md flex items-center gap-1.5 touch-manipulation"
                >
                  <CheckCircle className="w-4 h-4" />
                  <span>Subsanar</span>
                </button>
              ) : isStationComplete ? (
                <button
                  type="button"
                  onClick={handleFinishStation}
                  disabled={finishingUnit}
                  className="min-h-[48px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md flex items-center gap-2 touch-manipulation pulse-glow"
                >
                  {finishingUnit ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <ArrowRightCircle className="w-5 h-5" />
                  )}
                  <span>Despachar →</span>
                </button>
              ) : isSupervisorMode ? (
                <button
                  type="button"
                  onClick={() => {
                    if (targetStep) setSupervisorPhotoStepModal(targetStep);
                    else setSupervisorAuditModalOpen(true);
                  }}
                  className="min-h-[48px] px-4 py-2 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white font-bold text-xs rounded-xl shadow-md flex items-center gap-2 touch-manipulation"
                >
                  <ShieldCheck className="w-5 h-5" />
                  <span>{targetStep ? (isTargetStepDone ? `Re-V°B° #${targetStep.step_number}` : `V°B° #${targetStep.step_number}`) : "Emitir V°B°"}</span>
                </button>
              ) : targetStep ? (
                <button
                  type="button"
                  onClick={() => setPhotoStepModal(targetStep)}
                  className={`min-h-[48px] px-4 py-2 active:scale-95 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md flex items-center gap-2 touch-manipulation ${
                    isTargetStepDone ? "bg-emerald-600 hover:bg-emerald-700" : "bg-blue-600 hover:bg-blue-700"
                  }`}
                >
                  <Camera className="w-5 h-5" />
                  <span>{isTargetStepDone ? `Cambiar #${targetStep.step_number}` : `Foto #${targetStep.step_number}`}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (stepsMissingPhotos.length > 0) setPhotoStepModal(stepsMissingPhotos[0]);
                  }}
                  className="min-h-[48px] px-4 py-2 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white font-bold text-xs rounded-xl shadow-md flex items-center gap-2 touch-manipulation"
                >
                  <Camera className="w-5 h-5" />
                  <span>Subir Foto</span>
                </button>
              )}
            </div>
          </div>
        );
      })()}

    </div>
  );
}
