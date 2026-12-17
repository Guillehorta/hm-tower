import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Project,
  Employee,
  Supplier,
  ServiceExecution,
  PhotographicReport,
  Location,
  User,
  UserRole
} from '../types';
import { Camera } from './Camera';
import { compressImage } from '../utils/imageCompressor';
import { generateId } from '../src/lib/utils';

interface PhotographicReportViewProps {
  projects: Project[];
  employees: Employee[];
  suppliers: Supplier[];
  serviceExecutions: ServiceExecution[];
  photographicReports: PhotographicReport[];
  currentUser: User;
  onSaveReport: (report: PhotographicReport) => Promise<void> | void;
  onDeleteReport: (id: string) => Promise<void> | void;
  onFeedback: (type: 'success' | 'error', msg: string) => void;
  onConfirm?: (title: string, message: string, onConfirm: () => void) => void;
  hasMoreReports?: boolean;
  isLoadingMoreReports?: boolean;
  onLoadMoreReports?: () => void;
}

const getLocalDateString = (dateObj = new Date()): string => {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const PhotographicReportView: React.FC<PhotographicReportViewProps> = ({
  projects,
  employees,
  suppliers,
  serviceExecutions,
  photographicReports,
  currentUser,
  onSaveReport,
  onDeleteReport,
  onFeedback,
  onConfirm,
  hasMoreReports = false,
  isLoadingMoreReports = false,
  onLoadMoreReports
}) => {
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [filterDate, setFilterDate] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Camera & capture modal states
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [capturedAt, setCapturedAt] = useState<number>(Date.now());
  const [capturedDate, setCapturedDate] = useState<string>(getLocalDateString());
  const [capturedLocation, setCapturedLocation] = useState<Location>({ latitude: 0, longitude: 0 });
  const [isFetchingLocation, setIsFetchingLocation] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  // Post-capture form fields
  const [selectedComponentPath, setSelectedComponentPath] = useState<string>('');
  const [unitSearch, setUnitSearch] = useState<string>('');
  const [isUnitDropdownOpen, setIsUnitDropdownOpen] = useState<boolean>(false);

  const [executorType, setExecutorType] = useState<'Colaborador' | 'Prestador de Serviço'>('Colaborador');
  const [selectedExecutorId, setSelectedExecutorId] = useState<string>('');
  const [executorSearch, setExecutorSearch] = useState<string>('');
  const [isExecutorDropdownOpen, setIsExecutorDropdownOpen] = useState<boolean>(false);

  const [selectedServicePath, setSelectedServicePath] = useState<string>('');
  const [serviceSearch, setServiceSearch] = useState<string>('');
  const [isServiceDropdownOpen, setIsServiceDropdownOpen] = useState<boolean>(false);

  const [observation, setObservation] = useState<string>('');
  const [viewingPhoto, setViewingPhoto] = useState<PhotographicReport | null>(null);

  const unitDropdownRef = useRef<HTMLDivElement>(null);
  const executorDropdownRef = useRef<HTMLDivElement>(null);
  const serviceDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (unitDropdownRef.current && !unitDropdownRef.current.contains(event.target as Node)) {
        setIsUnitDropdownOpen(false);
      }
      if (executorDropdownRef.current && !executorDropdownRef.current.contains(event.target as Node)) {
        setIsExecutorDropdownOpen(false);
      }
      if (serviceDropdownRef.current && !serviceDropdownRef.current.contains(event.target as Node)) {
        setIsServiceDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedProject = useMemo(
    () => projects.find(p => p.id === selectedProjectId) || null,
    [projects, selectedProjectId]
  );

  // Build flat list of EAP components (Unidades)
  const componentOptions = useMemo(() => {
    if (!selectedProject) return [];
    const options: { path: string; label: string; level: 'constructionUnit' | 'block' | 'floor' | 'unit' }[] = [];

    (selectedProject.constructionUnits || []).forEach(cu => {
      options.push({ path: cu.id, label: cu.name, level: 'constructionUnit' });
      (cu.blocks || []).forEach(block => {
        options.push({ path: `${cu.id}|${block.id}`, label: `${cu.name} > ${block.name}`, level: 'block' });
        (block.floors || []).forEach(floor => {
          options.push({
            path: `${cu.id}|${block.id}|${floor.id}`,
            label: `${cu.name} > ${block.name} > ${floor.name}`,
            level: 'floor'
          });
          (floor.units || []).forEach(unit => {
            options.push({
              path: `${cu.id}|${block.id}|${floor.id}|${unit.id}`,
              label: `${cu.name} > ${block.name} > ${floor.name} > ${unit.name}`,
              level: 'unit'
            });
          });
        });
      });
    });

    return options;
  }, [selectedProject]);

  // Build flat list of Services from project's cost structure + mark ongoing services
  const serviceOptions = useMemo(() => {
    if (!selectedProject) return [];

    const ongoingSet = new Set<string>();
    const ongoingForSelectedUnitSet = new Set<string>();

    serviceExecutions
      .filter(ex => ex.projectId === selectedProject.id && ex.startDateReal && !ex.endDateReal)
      .forEach(ex => {
        ongoingSet.add(ex.servicePath);
        if (selectedComponentPath && ex.componentPath === selectedComponentPath) {
          ongoingForSelectedUnitSet.add(ex.servicePath);
        }
      });

    const list: {
      path: string;
      name: string;
      breadcrumb: string;
      isOngoing: boolean;
      isOngoingOnUnit: boolean;
    }[] = [];

    (selectedProject.costStructure || []).forEach(cc => {
      (cc.stages || []).forEach(stage => {
        (stage.subStages || []).forEach(ss => {
          (ss.services || []).forEach(sv => {
            const path = `${cc.id}|${stage.id}|${ss.id}|${sv.id}`;
            list.push({
              path,
              name: sv.name,
              breadcrumb: `${cc.name} > ${stage.name} > ${ss.name}`,
              isOngoing: ongoingSet.has(path),
              isOngoingOnUnit: ongoingForSelectedUnitSet.has(path)
            });
          });
        });
      });
    });

    // Sort: ongoing on selected unit first, then ongoing in project, then alphabetical
    return list.sort((a, b) => {
      if (a.isOngoingOnUnit !== b.isOngoingOnUnit) return a.isOngoingOnUnit ? -1 : 1;
      if (a.isOngoing !== b.isOngoing) return a.isOngoing ? -1 : 1;
      return a.name.localeCompare(b.name, 'pt-BR');
    });
  }, [selectedProject, serviceExecutions, selectedComponentPath]);

  const executorOptions = useMemo(() => {
    if (!selectedProject) return [];
    if (executorType === 'Colaborador') {
      return employees
        .filter(e => e.status === 'Ativo')
        .sort((a, b) => {
          const aMatch = a.projects?.includes(selectedProject.name) || a.projects?.includes(selectedProject.id) ? 0 : 1;
          const bMatch = b.projects?.includes(selectedProject.name) || b.projects?.includes(selectedProject.id) ? 0 : 1;
          if (aMatch !== bMatch) return aMatch - bMatch;
          return a.name.localeCompare(b.name, 'pt-BR');
        })
        .map(e => ({
          id: e.id,
          name: e.name,
          subtitle: e.jobFunction || e.role || 'Colaborador'
        }));
    } else {
      return suppliers
        .slice()
        .sort((a, b) => {
          const aMatch = a.projects?.includes(selectedProject.id) ? 0 : 1;
          const bMatch = b.projects?.includes(selectedProject.id) ? 0 : 1;
          if (aMatch !== bMatch) return aMatch - bMatch;
          return a.name.localeCompare(b.name, 'pt-BR');
        })
        .map(s => ({
          id: s.id,
          name: s.name,
          subtitle: `${s.type}${s.document ? ` - ${s.document}` : ''}`
        }));
    }
  }, [selectedProject, executorType, employees, suppliers]);

  const fetchAutoLocation = (): Promise<Location> => {
    setIsFetchingLocation(true);
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        setIsFetchingLocation(false);
        resolve({ latitude: 0, longitude: 0 });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const loc: Location = {
            latitude: Number(pos.coords.latitude.toFixed(6)),
            longitude: Number(pos.coords.longitude.toFixed(6))
          };
          try {
            const resp = await fetch(
              `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${loc.latitude}&lon=${loc.longitude}`,
              { headers: { 'Accept-Language': 'pt-BR' } }
            );
            if (resp.ok) {
              const data = await resp.json();
              if (data?.display_name) {
                const addrParts = [
                  data.address?.road,
                  data.address?.suburb || data.address?.neighbourhood,
                  data.address?.city || data.address?.town || data.address?.municipality
                ].filter(Boolean);
                loc.address = addrParts.length > 0 ? addrParts.join(', ') : data.display_name;
              }
            }
          } catch {
            // Silently ignore reverse geocoding errors; coordinates are preserved
          }
          setIsFetchingLocation(false);
          resolve(loc);
        },
        () => {
          setIsFetchingLocation(false);
          resolve({ latitude: 0, longitude: 0 });
        },
        { timeout: 8000, enableHighAccuracy: true }
      );
    });
  };

  const resetFormFields = () => {
    setSelectedComponentPath('');
    setUnitSearch('');
    setExecutorType('Colaborador');
    setSelectedExecutorId('');
    setExecutorSearch('');
    setSelectedServicePath('');
    setServiceSearch('');
    setObservation('');
  };

  const handleOpenCamera = () => {
    if (!selectedProjectId) {
      onFeedback('error', 'Selecione uma obra primeiro.');
      return;
    }
    setCapturedPhoto(null);
    resetFormFields();
    setIsCameraOpen(true);
    fetchAutoLocation().then(loc => setCapturedLocation(loc));
  };

  const handlePhotoCaptured = async (rawBase64: string) => {
    const now = new Date();
    setCapturedAt(now.getTime());
    setCapturedDate(getLocalDateString(now));

    try {
      const compressed = await compressImage(rawBase64, 1024, 1024, 0.78);
      setCapturedPhoto(compressed);
    } catch {
      setCapturedPhoto(rawBase64);
    }

    // Refresh location at capture moment if still 0,0
    if (capturedLocation.latitude === 0 && capturedLocation.longitude === 0) {
      const loc = await fetchAutoLocation();
      setCapturedLocation(loc);
    }
  };

  const handleRetake = () => {
    setCapturedPhoto(null);
    fetchAutoLocation().then(loc => setCapturedLocation(loc));
  };

  const handleCancelCapture = () => {
    setIsCameraOpen(false);
    setCapturedPhoto(null);
    resetFormFields();
  };

  const handleSave = async () => {
    if (!selectedProjectId || !capturedPhoto) return;

    if (!selectedComponentPath) {
      onFeedback('error', 'Selecione a Unidade onde o serviço está sendo executado.');
      return;
    }
    if (!selectedExecutorId) {
      onFeedback('error', `Selecione o ${executorType} que está executando o serviço.`);
      return;
    }
    if (!selectedServicePath) {
      onFeedback('error', 'Selecione o Serviço em execução.');
      return;
    }

    const compObj = componentOptions.find(c => c.path === selectedComponentPath);
    const execObj = executorOptions.find(e => e.id === selectedExecutorId);
    const servObj = serviceOptions.find(s => s.path === selectedServicePath);

    if (!compObj || !execObj || !servObj) {
      onFeedback('error', 'Dados selecionados inválidos. Verifique os campos e tente novamente.');
      return;
    }

    setIsSaving(true);
    try {
      const newReport: PhotographicReport = {
        id: generateId(),
        projectId: selectedProjectId,
        date: capturedDate,
        capturedAt,
        photoBase64: capturedPhoto,
        location: capturedLocation,
        componentPath: compObj.path,
        componentName: compObj.label,
        executorType,
        executorId: execObj.id,
        executorName: execObj.name,
        servicePath: servObj.path,
        serviceName: servObj.name,
        observation: observation.trim(),
        createdBy: currentUser.name,
        createdByUid: currentUser.id,
        createdAt: Date.now()
      };

      await onSaveReport(newReport);
      onFeedback('success', 'Foto salva no Relatório Fotográfico e integrada ao Diário de Obras!');
      setIsCameraOpen(false);
      setCapturedPhoto(null);
      resetFormFields();
    } catch (err) {
      console.error('Erro ao salvar relatório fotográfico:', err);
      onFeedback('error', 'Erro ao salvar o registro fotográfico.');
    } finally {
      setIsSaving(false);
    }
  };

  const filteredReports = useMemo(() => {
    if (!selectedProjectId) return [];
    return photographicReports
      .filter(r => r.projectId === selectedProjectId)
      .filter(r => !filterDate || r.date === filterDate)
      .filter(r => {
        if (!searchTerm.trim()) return true;
        const q = searchTerm.toLowerCase();
        return (
          r.componentName.toLowerCase().includes(q) ||
          r.serviceName.toLowerCase().includes(q) ||
          r.executorName.toLowerCase().includes(q) ||
          (r.observation || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.capturedAt || b.createdAt) - (a.capturedAt || a.createdAt));
  }, [photographicReports, selectedProjectId, filterDate, searchTerm]);

  const selectedUnitLabel = componentOptions.find(c => c.path === selectedComponentPath)?.label || '';
  const selectedExecutorLabel = executorOptions.find(e => e.id === selectedExecutorId)?.name || '';
  const selectedServiceObj = serviceOptions.find(s => s.path === selectedServicePath);

  const canDeleteReport = (report: PhotographicReport) =>
    currentUser.role === UserRole.ADMIN ||
    currentUser.role === UserRole.MANAGER ||
    report.createdByUid === currentUser.id;

  return (
    <div className="space-y-8">
      {/* Project Selection & Action Bar */}
      <div className="bg-slate-50 p-6 rounded-2xl border border-slate-200 flex flex-col md:flex-row items-stretch md:items-end justify-between gap-4">
        <div className="flex-1 max-w-xl">
          <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 ml-1">
            Selecione a Obra
          </label>
          <select
            value={selectedProjectId}
            onChange={(e) => {
              setSelectedProjectId(e.target.value);
              setIsCameraOpen(false);
              setCapturedPhoto(null);
              resetFormFields();
            }}
            className="w-full px-4 py-3 bg-white border border-slate-200 rounded-xl text-slate-800 text-sm focus:ring-2 focus:ring-indigo-500 outline-none transition"
          >
            <option value="">-- Selecione uma Obra --</option>
            {projects.map(p => (
              <option key={p.id} value={p.id}>
                {p.code ? `${p.code} - ` : ''}{p.name}
              </option>
            ))}
          </select>
        </div>

        {selectedProjectId && !isCameraOpen && (
          <button
            type="button"
            onClick={handleOpenCamera}
            className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-sm shadow-lg shadow-indigo-200 transition flex items-center justify-center gap-2.5 cursor-pointer shrink-0"
          >
            <i className="fas fa-camera text-base"></i>
            Abrir Câmera para Tirar Foto
          </button>
        )}
      </div>

      {/* Camera / Post-Capture Form Section */}
      {selectedProjectId && isCameraOpen && (
        <div className="bg-white border-2 border-indigo-100 rounded-3xl p-6 md:p-8 shadow-lg space-y-6 animate-in fade-in duration-200">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                <i className={`fas ${capturedPhoto ? 'fa-clipboard-check' : 'fa-camera'}`}></i>
              </div>
              <div>
                <h3 className="font-bold text-slate-800 text-base">
                  {capturedPhoto ? 'Dados do Registro Fotográfico' : 'Capturar Foto da Obra'}
                </h3>
                <p className="text-xs text-slate-500">
                  {capturedPhoto
                    ? 'Preencha a unidade, o executante, o serviço em execução e observações.'
                    : 'Aponte a câmera para o serviço em execução ou envie uma imagem do dispositivo.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCancelCapture}
              className="w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition"
              title="Fechar"
            >
              <i className="fas fa-times"></i>
            </button>
          </div>

          {!capturedPhoto ? (
            <div className="flex flex-col items-center space-y-4">
              <Camera
                onCapture={handlePhotoCaptured}
                facingMode="environment"
                overlayMode="photo"
              />
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <i className={`fas ${isFetchingLocation ? 'fa-circle-notch animate-spin text-indigo-500' : 'fa-map-marker-alt text-emerald-500'}`}></i>
                {isFetchingLocation ? (
                  <span>Obtendo localização automática...</span>
                ) : capturedLocation.latitude !== 0 ? (
                  <span>
                    Localização capturada: {capturedLocation.latitude.toFixed(5)}, {capturedLocation.longitude.toFixed(5)}
                  </span>
                ) : (
                  <span>Localização automática será registrada ao capturar (se autorizada).</span>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* Left Column: Photo Preview + Auto Date & Location */}
              <div className="lg:col-span-5 space-y-4">
                <div className="relative rounded-2xl overflow-hidden border border-slate-200 bg-slate-900 shadow-md">
                  <img
                    src={capturedPhoto}
                    alt="Foto capturada"
                    className="w-full max-h-[360px] object-contain mx-auto"
                  />
                  <button
                    type="button"
                    onClick={handleRetake}
                    className="absolute bottom-3 right-3 px-3 py-2 bg-black/70 hover:bg-black/90 text-white text-xs font-bold rounded-xl backdrop-blur flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <i className="fas fa-redo"></i> Tirar Outra Foto
                  </button>
                </div>

                {/* Automatic Metadata Card */}
                <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 space-y-2.5 text-xs">
                  <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                    Dados Capturados Automaticamente
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 flex items-center gap-1.5">
                      <i className="fas fa-calendar-alt text-indigo-500"></i> Data / Hora:
                    </span>
                    <span className="font-bold text-slate-800">
                      {new Date(capturedAt).toLocaleString('pt-BR')}
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-slate-500 flex items-center gap-1.5 shrink-0">
                      <i className="fas fa-map-marker-alt text-rose-500"></i> Localização:
                    </span>
                    <span className="font-bold text-slate-800 text-right">
                      {isFetchingLocation ? (
                        <span className="text-indigo-600">Obtendo GPS...</span>
                      ) : capturedLocation.latitude !== 0 || capturedLocation.longitude !== 0 ? (
                        <>
                          {capturedLocation.address && (
                            <span className="block text-[11px] text-slate-700">{capturedLocation.address}</span>
                          )}
                          <span className="text-[10px] font-mono text-slate-500">
                            {capturedLocation.latitude.toFixed(6)}, {capturedLocation.longitude.toFixed(6)}
                          </span>
                        </>
                      ) : (
                        <span className="text-slate-400 font-normal italic">Indisponível / não autorizada</span>
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {/* Right Column: Unit, Executor, Service, Observation */}
              <div className="lg:col-span-7 space-y-5">
                {/* 1. Unidade */}
                <div className="relative" ref={unitDropdownRef}>
                  <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                    Unidade <span className="text-rose-500">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsUnitDropdownOpen(prev => !prev)}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-left text-sm flex items-center justify-between hover:border-indigo-300 focus:ring-2 focus:ring-indigo-500 transition"
                  >
                    <span className={selectedUnitLabel ? 'text-slate-800 font-medium truncate' : 'text-slate-400'}>
                      {selectedUnitLabel || '-- Selecione a Unidade / Local --'}
                    </span>
                    <i className={`fas fa-chevron-${isUnitDropdownOpen ? 'up' : 'down'} text-slate-400 text-xs ml-2`}></i>
                  </button>

                  {isUnitDropdownOpen && (
                    <div className="absolute z-50 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-2xl p-3 max-h-72 flex flex-col gap-2">
                      <div className="relative">
                        <i className="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
                        <input
                          type="text"
                          autoFocus
                          value={unitSearch}
                          onChange={(e) => setUnitSearch(e.target.value)}
                          placeholder="Buscar unidade, pavimento, bloco..."
                          className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div className="overflow-y-auto space-y-1 max-h-52">
                        {componentOptions
                          .filter(opt => opt.label.toLowerCase().includes(unitSearch.toLowerCase()))
                          .map(opt => {
                            const isSelected = selectedComponentPath === opt.path;
                            return (
                              <button
                                key={opt.path}
                                type="button"
                                onClick={() => {
                                  setSelectedComponentPath(opt.path);
                                  setIsUnitDropdownOpen(false);
                                }}
                                className={`w-full text-left px-3 py-2 rounded-lg text-xs flex items-center justify-between transition ${
                                  isSelected
                                    ? 'bg-indigo-600 text-white font-bold'
                                    : 'hover:bg-slate-50 text-slate-700'
                                }`}
                              >
                                <span className="truncate">{opt.label}</span>
                                <span className={`text-[9px] uppercase px-1.5 py-0.5 rounded font-bold ml-2 shrink-0 ${
                                  isSelected ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-500'
                                }`}>
                                  {opt.level === 'unit'
                                    ? 'Unidade'
                                    : opt.level === 'floor'
                                      ? 'Pavimento'
                                      : opt.level === 'block'
                                        ? 'Bloco'
                                        : 'Unid. Const.'}
                                </span>
                              </button>
                            );
                          })}
                        {componentOptions.length === 0 && (
                          <div className="text-xs text-slate-400 italic text-center py-4">
                            Nenhuma unidade cadastrada nesta obra.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* 2. Fornecedor ou Colaborador */}
                <div className="space-y-2" ref={executorDropdownRef}>
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider">
                      Executante do Serviço <span className="text-rose-500">*</span>
                    </label>
                    <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                      <button
                        type="button"
                        onClick={() => {
                          setExecutorType('Colaborador');
                          setSelectedExecutorId('');
                          setExecutorSearch('');
                        }}
                        className={`px-3 py-1 rounded-md text-[11px] font-bold transition ${
                          executorType === 'Colaborador'
                            ? 'bg-white text-indigo-600 shadow-sm'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        Colaborador
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExecutorType('Prestador de Serviço');
                          setSelectedExecutorId('');
                          setExecutorSearch('');
                        }}
                        className={`px-3 py-1 rounded-md text-[11px] font-bold transition ${
                          executorType === 'Prestador de Serviço'
                            ? 'bg-white text-indigo-600 shadow-sm'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        Fornecedor
                      </button>
                    </div>
                  </div>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setIsExecutorDropdownOpen(prev => !prev)}
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-left text-sm flex items-center justify-between hover:border-indigo-300 focus:ring-2 focus:ring-indigo-500 transition"
                    >
                      <span className={selectedExecutorLabel ? 'text-slate-800 font-medium truncate' : 'text-slate-400'}>
                        {selectedExecutorLabel || `-- Selecione o ${executorType === 'Colaborador' ? 'Colaborador' : 'Fornecedor'} --`}
                      </span>
                      <i className={`fas fa-chevron-${isExecutorDropdownOpen ? 'up' : 'down'} text-slate-400 text-xs ml-2`}></i>
                    </button>

                    {isExecutorDropdownOpen && (
                      <div className="absolute z-50 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-2xl p-3 max-h-72 flex flex-col gap-2">
                        <div className="relative">
                          <i className="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
                          <input
                            type="text"
                            autoFocus
                            value={executorSearch}
                            onChange={(e) => setExecutorSearch(e.target.value)}
                            placeholder={`Buscar ${executorType === 'Colaborador' ? 'colaborador' : 'fornecedor'}...`}
                            className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>
                        <div className="overflow-y-auto space-y-1 max-h-52">
                          {executorOptions
                            .filter(opt =>
                              opt.name.toLowerCase().includes(executorSearch.toLowerCase()) ||
                              opt.subtitle.toLowerCase().includes(executorSearch.toLowerCase())
                            )
                            .map(opt => {
                              const isSelected = selectedExecutorId === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedExecutorId(opt.id);
                                    setIsExecutorDropdownOpen(false);
                                  }}
                                  className={`w-full text-left px-3 py-2 rounded-lg text-xs flex items-center justify-between transition ${
                                    isSelected
                                      ? 'bg-indigo-600 text-white font-bold'
                                      : 'hover:bg-slate-50 text-slate-700'
                                  }`}
                                >
                                  <span className="truncate">{opt.name}</span>
                                  <span className={`text-[10px] ml-2 shrink-0 ${isSelected ? 'text-indigo-100' : 'text-slate-400'}`}>
                                    {opt.subtitle}
                                  </span>
                                </button>
                              );
                            })}
                          {executorOptions.length === 0 && (
                            <div className="text-xs text-slate-400 italic text-center py-4">
                              Nenhum {executorType === 'Colaborador' ? 'colaborador ativo' : 'fornecedor'} cadastrado.
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* 3. Serviço em execução */}
                <div className="relative" ref={serviceDropdownRef}>
                  <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                    Serviço em Execução <span className="text-rose-500">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setIsServiceDropdownOpen(prev => !prev)}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-left text-sm flex items-center justify-between hover:border-indigo-300 focus:ring-2 focus:ring-indigo-500 transition"
                  >
                    <span className={selectedServiceObj ? 'text-slate-800 font-medium truncate' : 'text-slate-400'}>
                      {selectedServiceObj ? selectedServiceObj.name : '-- Selecione o Serviço em Execução --'}
                    </span>
                    <i className={`fas fa-chevron-${isServiceDropdownOpen ? 'up' : 'down'} text-slate-400 text-xs ml-2`}></i>
                  </button>

                  {isServiceDropdownOpen && (
                    <div className="absolute z-50 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-2xl p-3 max-h-72 flex flex-col gap-2">
                      <div className="relative">
                        <i className="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
                        <input
                          type="text"
                          autoFocus
                          value={serviceSearch}
                          onChange={(e) => setServiceSearch(e.target.value)}
                          placeholder="Buscar serviço..."
                          className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div className="overflow-y-auto space-y-1 max-h-52">
                        {serviceOptions
                          .filter(opt =>
                            opt.name.toLowerCase().includes(serviceSearch.toLowerCase()) ||
                            opt.breadcrumb.toLowerCase().includes(serviceSearch.toLowerCase())
                          )
                          .map(opt => {
                            const isSelected = selectedServicePath === opt.path;
                            return (
                              <button
                                key={opt.path}
                                type="button"
                                onClick={() => {
                                  setSelectedServicePath(opt.path);
                                  setIsServiceDropdownOpen(false);
                                }}
                                className={`w-full text-left px-3 py-2 rounded-lg text-xs transition ${
                                  isSelected
                                    ? 'bg-indigo-600 text-white'
                                    : 'hover:bg-slate-50 text-slate-700'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold truncate">{opt.name}</span>
                                  {(opt.isOngoingOnUnit || opt.isOngoing) && (
                                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded uppercase shrink-0 ${
                                      isSelected
                                        ? 'bg-indigo-500 text-white'
                                        : opt.isOngoingOnUnit
                                          ? 'bg-emerald-100 text-emerald-700'
                                          : 'bg-amber-100 text-amber-700'
                                    }`}>
                                      {opt.isOngoingOnUnit ? 'Em andamento nesta unidade' : 'Em andamento'}
                                    </span>
                                  )}
                                </div>
                                <div className={`text-[10px] truncate mt-0.5 ${isSelected ? 'text-indigo-100' : 'text-slate-400'}`}>
                                  {opt.breadcrumb}
                                </div>
                              </button>
                            );
                          })}
                        {serviceOptions.length === 0 && (
                          <div className="text-xs text-slate-400 italic text-center py-4">
                            Nenhum serviço cadastrado na estrutura de custos desta obra.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* 4. Observação Genérica */}
                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                    Observação
                  </label>
                  <textarea
                    rows={3}
                    value={observation}
                    onChange={(e) => setObservation(e.target.value)}
                    placeholder="Descreva observações sobre a execução, qualidade, pendências ou detalhes da foto..."
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition resize-y"
                  />
                </div>

                {/* Save & Cancel Actions */}
                <div className="flex justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleCancelCapture}
                    disabled={isSaving}
                    className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl font-bold text-sm transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={isSaving}
                    className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white rounded-xl font-bold text-sm shadow-lg shadow-emerald-100 transition flex items-center gap-2 cursor-pointer"
                  >
                    {isSaving ? (
                      <>
                        <i className="fas fa-circle-notch animate-spin"></i> Salvando...
                      </>
                    ) : (
                      <>
                        <i className="fas fa-save"></i> Salvar Registro Fotográfico
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Gallery of Captured Photos for Selected Project */}
      {selectedProjectId ? (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <i className="fas fa-images text-indigo-600"></i>
              Registros Fotográficos ({filteredReports.length})
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative">
                <i className="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filtrar por unidade, serviço, executante..."
                  className="pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-indigo-500 w-64"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={filterDate}
                  onChange={(e) => setFilterDate(e.target.value)}
                  className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                />
                {filterDate && (
                  <button
                    type="button"
                    onClick={() => setFilterDate('')}
                    className="px-2.5 py-2 text-xs text-slate-500 hover:text-rose-600 bg-slate-100 rounded-xl"
                    title="Limpar filtro de data"
                  >
                    Limpar
                  </button>
                )}
              </div>
            </div>
          </div>

          {filteredReports.length === 0 ? (
            <div className="text-center py-16 bg-slate-50 border-2 border-dashed border-slate-200 rounded-3xl">
              <i className="fas fa-camera-retro text-slate-300 text-4xl mb-3"></i>
              <p className="text-slate-500 text-sm font-medium">
                Nenhum registro fotográfico encontrado para esta seleção.
              </p>
              <p className="text-slate-400 text-xs mt-1">
                Clique em "Abrir Câmera para Tirar Foto" para registrar uma nova evidência.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredReports.map(report => (
                <div
                  key={report.id}
                  className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition flex flex-col"
                >
                  <div
                    onClick={() => setViewingPhoto(report)}
                    className="relative h-52 bg-slate-900 cursor-pointer group overflow-hidden"
                  >
                    <img
                      src={report.photoBase64}
                      alt={report.serviceName}
                      className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                    />
                    <div className="absolute top-3 left-3 px-2.5 py-1 bg-black/70 text-white text-[10px] font-bold rounded-lg backdrop-blur">
                      {new Date(report.capturedAt).toLocaleString('pt-BR')}
                    </div>
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition flex items-center justify-center opacity-0 group-hover:opacity-100">
                      <span className="px-3 py-1.5 bg-white/90 text-slate-800 rounded-full text-xs font-bold shadow">
                        <i className="fas fa-search-plus mr-1"></i> Ampliar
                      </span>
                    </div>
                  </div>

                  <div className="p-4 flex-1 flex flex-col justify-between space-y-3 text-xs">
                    <div className="space-y-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase text-indigo-600 block">Serviço</span>
                        <p className="font-bold text-slate-800 text-sm leading-snug">{report.serviceName}</p>
                      </div>

                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Unidade</span>
                        <p className="font-semibold text-slate-700 leading-snug">{report.componentName}</p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                        <div>
                          <span className="text-[10px] font-bold uppercase text-slate-400 block">
                            {report.executorType === 'Prestador de Serviço' ? 'Fornecedor' : 'Colaborador'}
                          </span>
                          <p className="font-semibold text-slate-700">{report.executorName}</p>
                        </div>
                      </div>

                      {report.observation && (
                        <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-slate-600 text-[11px] leading-relaxed">
                          <span className="font-bold text-slate-500 uppercase text-[9px] block mb-0.5">Observação:</span>
                          {report.observation}
                        </div>
                      )}
                    </div>

                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <div className="truncate flex items-center gap-1" title={report.location?.address || ''}>
                        <i className="fas fa-map-marker-alt text-rose-400"></i>
                        {report.location && (report.location.latitude !== 0 || report.location.longitude !== 0) ? (
                          <a
                            href={`https://maps.google.com/?q=${report.location.latitude},${report.location.longitude}`}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:text-indigo-600 underline truncate"
                          >
                            {report.location.address ||
                              `${report.location.latitude.toFixed(4)}, ${report.location.longitude.toFixed(4)}`}
                          </a>
                        ) : (
                          <span>Sem GPS</span>
                        )}
                      </div>

                      {canDeleteReport(report) && (
                        <button
                          type="button"
                          onClick={() => {
                            const doDelete = () => {
                              onDeleteReport(report.id);
                              onFeedback('success', 'Registro fotográfico excluído.');
                            };
                            if (onConfirm) {
                              onConfirm(
                                'Excluir Foto',
                                'Deseja realmente excluir este registro fotográfico? Ele também será removido do Diário de Obras.',
                                doDelete
                              );
                            } else {
                              doDelete();
                            }
                          }}
                          className="text-slate-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition shrink-0"
                          title="Excluir registro"
                        >
                          <i className="fas fa-trash-alt"></i>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {hasMoreReports && onLoadMoreReports && (
            <div className="flex justify-center pt-4">
              <button
                type="button"
                onClick={onLoadMoreReports}
                disabled={isLoadingMoreReports}
                className="px-6 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs rounded-xl border border-indigo-200 transition flex items-center gap-2 disabled:opacity-50"
              >
                {isLoadingMoreReports ? (
                  <>
                    <i className="fas fa-circle-notch animate-spin"></i> Carregando...
                  </>
                ) : (
                  <>
                    <i className="fas fa-plus-circle"></i> Carregar fotos anteriores
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="text-center py-20 bg-slate-50 border-2 border-dashed border-slate-200 rounded-3xl">
          <i className="fas fa-camera text-slate-300 text-5xl mb-4"></i>
          <h3 className="text-base font-bold text-slate-700">Selecione uma Obra</h3>
          <p className="text-slate-400 text-xs mt-1">
            Escolha uma obra acima para abrir a câmera, registrar fotos em campo e visualizar o histórico.
          </p>
        </div>
      )}

      {/* Lightbox Modal */}
      {viewingPhoto && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setViewingPhoto(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-3xl w-full overflow-hidden shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h4 className="font-bold text-slate-800 text-sm">{viewingPhoto.serviceName}</h4>
                <p className="text-xs text-slate-500">{viewingPhoto.componentName}</p>
              </div>
              <button
                type="button"
                onClick={() => setViewingPhoto(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center"
              >
                <i className="fas fa-times"></i>
              </button>
            </div>
            <div className="bg-slate-900 flex items-center justify-center max-h-[65vh]">
              <img
                src={viewingPhoto.photoBase64}
                alt={viewingPhoto.serviceName}
                className="max-h-[65vh] w-auto object-contain"
              />
            </div>
            <div className="p-4 bg-slate-50 text-xs text-slate-600 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <span className="font-bold text-slate-400 uppercase text-[10px] block">Executante</span>
                <span className="font-semibold text-slate-800">
                  {viewingPhoto.executorName} ({viewingPhoto.executorType === 'Prestador de Serviço' ? 'Fornecedor' : 'Colaborador'})
                </span>
              </div>
              <div>
                <span className="font-bold text-slate-400 uppercase text-[10px] block">Data e Localização</span>
                <span className="font-semibold text-slate-800 block">
                  {new Date(viewingPhoto.capturedAt).toLocaleString('pt-BR')}
                </span>
                {viewingPhoto.location && (viewingPhoto.location.latitude !== 0 || viewingPhoto.location.longitude !== 0) && (
                  <span className="text-[11px] text-slate-500">
                    {viewingPhoto.location.address || `${viewingPhoto.location.latitude}, ${viewingPhoto.location.longitude}`}
                  </span>
                )}
              </div>
              {viewingPhoto.observation && (
                <div className="sm:col-span-2">
                  <span className="font-bold text-slate-400 uppercase text-[10px] block">Observação</span>
                  <p className="text-slate-700 mt-0.5">{viewingPhoto.observation}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
