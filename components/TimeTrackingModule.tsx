import React, { useState, useMemo, useEffect } from 'react';
import { Camera } from './Camera';
import { Employee, TimeLog, LogType, Project, Company, SecullumEmployee, JobFunction } from '../types';
import { secullumService } from '../services/secullumService';
import { storageService } from '../services/storageService';
import { generateId } from '../src/lib/utils';
import {
  cleanDigits,
  extractSecullumJobRole,
  mapSecullumEmployee,
  parseLocalDateStr,
  parseSecullumBatidasToLogs,
  shiftLocalDateStr,
  toLocalDateStr
} from '../utils/secullumMapper';
import {
  Users,
  Search,
  Calendar,
  Filter,
  Download,
  Fingerprint,
  Globe,
  Clock,
  CheckCircle2,
  AlertCircle,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';

interface TimeTrackingModuleProps {
  employees: Employee[];
  logs: TimeLog[];
  projects: Project[];
  companies: Company[];
  jobFunctions?: JobFunction[];
  secullumEmployees?: SecullumEmployee[];
  selectedDate?: string;
  onDateChange?: (date: string) => void;
  onRegisterPoint: (photo: string) => Promise<void>;
  onImportLogs: (logs: TimeLog[]) => Promise<void>;
  onDeleteLogs: (ids: string[]) => Promise<void>;
  onSaveEmployees?: (employees: Employee[]) => Promise<void> | void;
  onSaveJobFunction?: (jf: JobFunction) => Promise<void> | void;
  onFeedback?: (type: 'success' | 'error', msg: string) => void;
  isProcessing: boolean;
  hasMoreLogs?: boolean;
  isLoadingMoreLogs?: boolean;
  onLoadMoreLogs?: () => void;
}

export const TimeTrackingModule: React.FC<TimeTrackingModuleProps> = ({
  employees,
  logs,
  projects,
  companies,
  jobFunctions = [],
  secullumEmployees = [],
  selectedDate: controlledDate,
  onDateChange,
  onRegisterPoint,
  onSaveEmployees,
  onSaveJobFunction,
  onFeedback,
  isProcessing,
  hasMoreLogs = false,
  isLoadingMoreLogs = false,
  onLoadMoreLogs
}) => {
  const [activeTab, setActiveTab] = useState<'biometric' | 'api'>('biometric');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedProject, setSelectedProject] = useState('all');
  const [selectedCompany, setSelectedCompany] = useState('all');
  const [onlyWithPunches, setOnlyWithPunches] = useState(false);

  const todayStr = toLocalDateStr(new Date());
  const [internalDate, setInternalDate] = useState(todayStr);
  const selectedDate = controlledDate ?? internalDate;

  const setSelectedDate = (nextDate: string) => {
    setInternalDate(nextDate);
    onDateChange?.(nextDate);
  };

  const [syncStartDate, setSyncStartDate] = useState(() => shiftLocalDateStr(todayStr, -15));
  const [syncEndDate, setSyncEndDate] = useState(todayStr);
  const [autoSyncEmployees, setAutoSyncEmployees] = useState(true);
  const [lastSyncTimestamp, setLastSyncTimestamp] = useState<number | null>(null);
  const [apiLog, setApiLog] = useState<string | null>(null);
  const [syncBanner, setSyncBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isProcessingLocal, setIsProcessingLocal] = useState(false);

  useEffect(() => {
    let mounted = true;
    secullumService.getLastTimeLogSync().then(ts => {
      if (!mounted || !ts) return;
      setLastSyncTimestamp(ts);
      const lastLocal = toLocalDateStr(new Date(ts));
      const suggestedStart = shiftLocalDateStr(lastLocal, -1);
      setSyncStartDate(suggestedStart <= todayStr ? suggestedStart : todayStr);
    });
    return () => {
      mounted = false;
    };
  }, [todayStr]);

  const navigateDate = (days: number) => {
    setSelectedDate(shiftLocalDateStr(selectedDate, days));
  };

  const handleSeculumImport = async () => {
    if (!syncStartDate || !syncEndDate || syncStartDate > syncEndDate) {
      const msg = 'Informe um período válido (Data Início menor ou igual à Data Fim).';
      setSyncBanner({ type: 'error', text: msg });
      onFeedback?.('error', msg);
      return;
    }

    setIsProcessingLocal(true);
    setSyncBanner(null);

    setApiLog(`Iniciando sincronização real com a API Secullum...
Endpoint: GET /api/secullum/batidas
Período: ${syncStartDate} até ${syncEndDate}
Último sinc salvo: ${lastSyncTimestamp ? new Date(lastSyncTimestamp).toLocaleString('pt-BR') : 'Nenhum'}`);

    try {
      const response = await fetch(
        `/api/secullum/batidas?dataInicio=${encodeURIComponent(syncStartDate)}&dataFim=${encodeURIComponent(syncEndDate)}`
      );
      const payload = await response.json();

      if (!response.ok) {
        throw new Error(payload.details || payload.error || 'Erro ao consultar batidas na API Secullum.');
      }

      const remoteFuncionarios: any[] = Array.isArray(payload.funcionarios) ? payload.funcionarios : [];
      const batidas: any[] = Array.isArray(payload.batidas) ? payload.batidas : [];

      setApiLog(
        prev =>
          prev +
          `\n\nResposta recebida:
- Bancos Secullum: ${(payload.bankIds || []).join(', ')}
- Colaboradores na API Secullum: ${remoteFuncionarios.length}
- Registros diários retornados (/Batidas): ${batidas.length}`
      );

      // Build current local employee list and auto-register any Secullum employees that have punches or are missing
      let workingEmployees = [...employees];
      let newlyCreatedCount = 0;

      if (autoSyncEmployees && remoteFuncionarios.length > 0) {
        const existingByCpf = new Set(workingEmployees.map(e => cleanDigits(e.cpf)).filter(Boolean));
        const employeesWithPunches = new Set(
          batidas
            .filter(b =>
              ['Entrada1', 'Saida1', 'Entrada2', 'Saida2', 'Entrada3', 'Saida3', 'Entrada4', 'Saida4', 'Entrada5', 'Saida5']
                .some(col => typeof b[col] === 'string' && /^\d{1,2}:\d{2}/.test(b[col].trim()))
            )
            .map(b => String(b.FuncionarioId ?? ''))
        );

        const toCreate: Employee[] = [];
        const seenMissingCpf = new Set<string>();
        const newJobFunctions = new Set<string>();

        for (const rf of remoteFuncionarios) {
          const cpfDigits = cleanDigits(rf.Cpf);
          const remoteIdStr = String(rf.Id ?? rf.id ?? '');
          const hasPunches = employeesWithPunches.has(remoteIdStr);
          const isActive = !rf.Demissao;

          if (!cpfDigits || !rf.Nome) continue;
          if (!isActive && !hasPunches) continue;
          if (existingByCpf.has(cpfDigits) || seenMissingCpf.has(cpfDigits)) continue;

          seenMissingCpf.add(cpfDigits);
          const mapped = mapSecullumEmployee(rf, companies, projects, jobFunctions);
          const roleName = extractSecullumJobRole(rf, jobFunctions);
          if (
            roleName &&
            roleName !== '(Não informado)' &&
            !jobFunctions.some(jf => jf.name.trim().toLowerCase() === roleName.trim().toLowerCase())
          ) {
            newJobFunctions.add(roleName);
          }

          toCreate.push({
            ...mapped,
            id: generateId(),
            photoBase64: '',
            createdAt: Date.now()
          } as Employee);
        }

        if (newJobFunctions.size > 0 && onSaveJobFunction) {
          for (const jfName of newJobFunctions) {
            await onSaveJobFunction({
              id: generateId(),
              name: jfName,
              createdAt: Date.now()
            });
          }
        }

        if (toCreate.length > 0 && onSaveEmployees) {
          await onSaveEmployees(toCreate);
          workingEmployees = [...workingEmployees, ...toCreate];
          newlyCreatedCount = toCreate.length;
        }
      }

      // Parse real Batidas into local calendar-safe TimeLog entries
      const parsed = parseSecullumBatidasToLogs({
        batidas,
        remoteFuncionarios,
        localEmployees: workingEmployees,
        secullumEmployees,
        startDateStr: syncStartDate,
        endDateStr: syncEndDate
      });

      // Fetch ALL existing timelogs in Firestore for the synced date range so diffing is exact
      const rangeStartMs = parseLocalDateStr(syncStartDate, 0, 0, 0, 0).getTime();
      const rangeEndMs = parseLocalDateStr(syncEndDate, 23, 59, 59, 999).getTime();
      const existingInRange = await storageService.getLogsByDateRange(rangeStartMs, rangeEndMs, 5000);

      const existingMap = new Map<string, TimeLog>(existingInRange.map(l => [l.id, l]));
      const freshIds = new Set<string>(parsed.logs.map(l => l.id));

      const logsToSave: TimeLog[] = [];
      let newCount = 0;
      let changedCount = 0;
      let unchangedCount = 0;

      for (const incomingLog of parsed.logs) {
        const existingLog = existingMap.get(incomingLog.id);
        if (!existingLog) {
          logsToSave.push(incomingLog);
          newCount++;
        } else if (
          existingLog.timestamp !== incomingLog.timestamp ||
          existingLog.type !== incomingLog.type ||
          existingLog.employeeName !== incomingLog.employeeName ||
          existingLog.employeeId !== incomingLog.employeeId
        ) {
          logsToSave.push(incomingLog);
          changedCount++;
        } else {
          unchangedCount++;
        }
      }

      // Remove stale Secullum-imported logs inside this synced date range that no longer match fresh Secullum slots
      const staleIdsToDelete = existingInRange
        .filter(l => l.id.startsWith('api-seculum-') && !freshIds.has(l.id))
        .map(l => l.id);

      setApiLog(
        prev =>
          prev +
          `\n\nResultado do processamento:
- Colaboradores vinculados com batidas: ${parsed.matchedEmployeeCount}
- Colaboradores cadastrados automaticamente: ${newlyCreatedCount}
- Colaboradores sem vínculo local: ${parsed.unmatchedSecullumEmployees.length}
- Novas marcações: ${newCount}
- Marcações atualizadas: ${changedCount}
- Marcações antigas/substituídas removidas: ${staleIdsToDelete.length}
- Marcações inalteradas (mantidas): ${unchangedCount}`
      );

      if (parsed.unmatchedSecullumEmployees.length > 0) {
        const sampleUnmatched = parsed.unmatchedSecullumEmployees
          .slice(0, 10)
          .map(u => `${u.name}${u.cpf ? ` (${u.cpf})` : ''}`)
          .join(', ');
        setApiLog(
          prev =>
            prev +
            `\n\nAviso - Colaboradores da Secullum não encontrados localmente: ${sampleUnmatched}${
              parsed.unmatchedSecullumEmployees.length > 10 ? '...' : ''
            }`
        );
      }

      if (logsToSave.length > 0 || staleIdsToDelete.length > 0) {
        await storageService.syncBatchLogs(logsToSave, staleIdsToDelete);
      }

      const nowTs = Date.now();
      await secullumService.saveLastTimeLogSync(nowTs);
      setLastSyncTimestamp(nowTs);

      const summaryMsg = `Sincronização Secullum concluída: ${newCount} novas, ${changedCount} atualizadas, ${staleIdsToDelete.length} substituídas (${parsed.matchedEmployeeCount} colaboradores com batidas).`;
      setSyncBanner({ type: 'success', text: summaryMsg });
      onFeedback?.('success', summaryMsg);
    } catch (error: any) {
      console.error('Erro na sincronização Secullum:', error);
      const errMsg = error?.message || 'Erro ao sincronizar batidas com a API Secullum.';
      setApiLog(prev => `${prev || ''}\n\nERRO: ${errMsg}`);
      setSyncBanner({ type: 'error', text: errMsg });
      onFeedback?.('error', errMsg);
    } finally {
      setIsProcessingLocal(false);
    }
  };

  const filteredLogs = useMemo(() => {
    const employeeMap = new Map(employees.map(e => [e.id, e]));
    return logs.filter(log => {
      const logDate = toLocalDateStr(new Date(log.timestamp));
      if (logDate !== selectedDate) return false;

      const employee = employeeMap.get(log.employeeId);
      if (!employee) return false;

      if (selectedProject !== 'all' && !employee.projects?.includes(selectedProject)) return false;
      if (selectedCompany !== 'all' && employee.company !== selectedCompany) return false;

      return employee.name.toLowerCase().includes(searchTerm.toLowerCase());
    });
  }, [logs, employees, selectedDate, selectedProject, selectedCompany, searchTerm]);

  const dailyAggregatedData = useMemo(() => {
    const data: {
      [empId: string]: {
        name: string;
        logs: TimeLog[];
        slots: Array<number | undefined>;
        company: string;
        job: string;
      };
    } = {};

    employees
      .filter(emp => {
        if (selectedProject !== 'all' && !emp.projects?.includes(selectedProject)) return false;
        if (selectedCompany !== 'all' && emp.company !== selectedCompany) return false;
        if (searchTerm && !emp.name.toLowerCase().includes(searchTerm.toLowerCase())) return false;
        return true;
      })
      .forEach(emp => {
        data[emp.id] = {
          name: emp.name,
          logs: [],
          slots: [undefined, undefined, undefined, undefined],
          company: emp.company,
          job: emp.role
        };
      });

    filteredLogs.forEach(log => {
      if (data[log.employeeId]) {
        data[log.employeeId].logs.push(log);
      }
    });

    Object.keys(data).forEach(empId => {
      const empLogs = data[empId].logs.sort((a, b) => a.timestamp - b.timestamp);

      // Preserve Secullum column slots if present, otherwise fill sequentially
      const slotMap: Record<string, number> = {};
      const nonSlotLogs: TimeLog[] = [];
      let hasExplicitSlots = false;

      for (const l of empLogs) {
        const slotMatch = l.id.match(/-(Entrada1|Saida1|Entrada2|Saida2|Entrada3|Saida3|Entrada4|Saida4|Entrada5|Saida5)$/);
        if (slotMatch) {
          slotMap[slotMatch[1]] = l.timestamp;
          hasExplicitSlots = true;
        } else {
          nonSlotLogs.push(l);
        }
      }

      if (hasExplicitSlots) {
        const slots: Array<number | undefined> = [
          slotMap['Entrada1'],
          slotMap['Saida1'],
          slotMap['Entrada2'],
          slotMap['Saida2']
        ];
        // Fill any remaining empty display slots with non-slot (e.g. biometric) punches in chronological order
        for (const extraLog of nonSlotLogs) {
          const emptyIdx = slots.findIndex(s => s === undefined);
          if (emptyIdx === -1) break;
          slots[emptyIdx] = extraLog.timestamp;
        }
        data[empId].slots = slots;
      } else {
        data[empId].slots = [
          empLogs[0]?.timestamp,
          empLogs[1]?.timestamp,
          empLogs[2]?.timestamp,
          empLogs[3]?.timestamp
        ];
      }
    });

    return data;
  }, [employees, filteredLogs, selectedProject, selectedCompany, searchTerm]);

  const sortedAggregatedRows = useMemo(() => {
    const entries = Object.entries(dailyAggregatedData);
    const filtered = onlyWithPunches ? entries.filter(([, row]) => row.logs.length > 0) : entries;
    return filtered.sort(([, a], [, b]) => {
      if (a.logs.length > 0 && b.logs.length === 0) return -1;
      if (a.logs.length === 0 && b.logs.length > 0) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [dailyAggregatedData, onlyWithPunches]);

  const employeesWithPunchesCount = useMemo(
    () => Object.values(dailyAggregatedData).filter(d => d.logs.length > 0).length,
    [dailyAggregatedData]
  );

  const formatTime = (timestamp?: number) => {
    if (!timestamp) return '--:--';
    return new Date(timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  };

  const calculateTotalHours = (empLogs: TimeLog[]) => {
    if (empLogs.length < 2) return '0.00';

    const sorted = [...empLogs].sort((a, b) => a.timestamp - b.timestamp);
    let totalMs = 0;

    // Prefer IN -> OUT pairing; fallback to sequential pairs when all types match
    let lastIn: number | null = null;
    let pairedByType = false;

    for (const log of sorted) {
      if (log.type === LogType.IN) {
        if (lastIn === null) lastIn = log.timestamp;
      } else if (log.type === LogType.OUT && lastIn !== null) {
        totalMs += log.timestamp - lastIn;
        lastIn = null;
        pairedByType = true;
      }
    }

    if (!pairedByType) {
      totalMs = 0;
      for (let i = 0; i < sorted.length - 1; i += 2) {
        totalMs += sorted[i + 1].timestamp - sorted[i].timestamp;
      }
    }

    return (totalMs / (1000 * 60 * 60)).toFixed(2);
  };

  return (
    <div className="space-y-6">
      {/* Tabs */}
      <div className="flex bg-slate-100 p-1 rounded-2xl w-fit">
        <button
          onClick={() => setActiveTab('biometric')}
          className={`flex items-center gap-2 px-6 py-3 rounded-xl font-bold transition-all ${
            activeTab === 'biometric'
              ? 'bg-white text-indigo-600 shadow-sm'
              : 'text-slate-500 hover:text-slate-700'
          }`}
        >
          <Fingerprint className="w-4 h-4" />
          Registro Biométrico
        </button>
        <button
          onClick={() => setActiveTab('api')}
          className={`flex items-center gap-2 px-6 py-3 rounded-xl font-bold transition-all ${
            activeTab === 'api'
              ? 'bg-white text-indigo-600 shadow-sm'
              : 'text-slate-500 hover:text-slate-700'
          }`}
        >
          <Globe className="w-4 h-4" />
          Importação API Seculum
        </button>
      </div>

      {activeTab === 'biometric' ? (
        <div className="max-w-xl mx-auto flex flex-col items-center">
          <div className="text-center mb-8">
            <h2 className="text-3xl font-black text-slate-800 mb-2">Ponto Facial</h2>
            <p className="text-slate-500">Posicione seu rosto dentro do círculo para identificação.</p>
          </div>

          <Camera onCapture={onRegisterPoint} isLoading={isProcessing} />

          <div className="mt-8 bg-indigo-50 p-6 rounded-3xl border border-indigo-100 text-indigo-800 flex items-start gap-4 w-full">
            <AlertCircle className="w-5 h-5 mt-1 shrink-0" />
            <div>
              <h4 className="font-bold mb-1">Dicas de Uso:</h4>
              <ul className="text-sm space-y-1 opacity-80 list-disc list-inside">
                <li>Garanta que o ambiente esteja bem iluminado</li>
                <li>Mantenha o rosto centralizado no visor</li>
                <li>Evite acessórios que cubram muito o rosto</li>
              </ul>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white p-8 rounded-[40px] shadow-sm border border-slate-200">
          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6 mb-6">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 bg-indigo-50 rounded-3xl flex items-center justify-center text-indigo-600 shrink-0">
                <Globe className="w-8 h-8" />
              </div>
              <div>
                <h3 className="text-2xl font-black text-slate-800">API Secullum</h3>
                <p className="text-slate-500 font-medium">Sincronização real de batidas do cartão ponto (REP / Ponto Web).</p>
              </div>
            </div>

            <button
              onClick={handleSeculumImport}
              disabled={isProcessingLocal || isProcessing}
              className="flex items-center gap-3 px-8 py-4 bg-indigo-600 text-white rounded-2xl font-black hover:bg-indigo-700 transition shadow-xl shadow-indigo-200 disabled:opacity-50"
            >
              <Download className={`w-5 h-5 ${isProcessingLocal ? 'animate-bounce' : ''}`} />
              {isProcessingLocal ? 'Sincronizando...' : 'Sincronizar com Secullum'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6 p-4 bg-slate-50 rounded-2xl border border-slate-100">
            <div>
              <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Data Início da Importação</label>
              <input
                type="date"
                value={syncStartDate}
                onChange={e => setSyncStartDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Data Fim da Importação</label>
              <input
                type="date"
                value={syncEndDate}
                onChange={e => setSyncEndDate(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div className="flex items-end">
              <label className="flex items-center gap-2.5 p-2.5 bg-white border border-slate-200 rounded-xl cursor-pointer w-full">
                <input
                  type="checkbox"
                  checked={autoSyncEmployees}
                  onChange={e => setAutoSyncEmployees(e.target.checked)}
                  className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                />
                <span className="text-xs font-bold text-slate-700">
                  Cadastrar colaboradores faltantes automaticamente
                </span>
              </label>
            </div>
          </div>

          {syncBanner && (
            <div
              className={`mb-6 p-4 rounded-2xl border text-sm font-semibold flex items-center gap-3 ${
                syncBanner.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {syncBanner.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 shrink-0" />
              ) : (
                <AlertCircle className="w-5 h-5 shrink-0" />
              )}
              <span>{syncBanner.text}</span>
            </div>
          )}

          {apiLog && (
            <div className="mb-6 p-4 bg-slate-900 rounded-2xl border border-slate-800 font-mono text-[11px] text-emerald-400 overflow-x-auto">
              <div className="flex justify-between items-center mb-2 border-b border-slate-800 pb-2">
                <span className="text-slate-400 uppercase font-bold tracking-widest text-[10px]">
                  Log de Integração Secullum
                </span>
                <button onClick={() => setApiLog(null)} className="text-slate-400 hover:text-white transition">
                  Fechar
                </button>
              </div>
              <pre className="whitespace-pre-wrap">{apiLog}</pre>
            </div>
          )}

          <div className="p-6 bg-slate-50 rounded-3xl border border-slate-100 mt-4">
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center text-amber-500 shadow-sm shrink-0">
                <Clock className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-bold text-slate-800 mb-1">Status da Integração</h4>
                <p className="text-xs text-slate-500 leading-relaxed font-medium">
                  A integração consulta diretamente os endpoints oficiais da Secullum (Batidas e Funcionários) para o período selecionado, preservando a data local de cada marcação e vinculando automaticamente por CPF.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Point Summary Table */}
      <div className="bg-white rounded-[40px] shadow-sm border border-slate-200 overflow-hidden">
        <div className="p-8 border-b border-slate-100">
          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
            <div>
              <h3 className="text-xl font-black text-slate-800 uppercase tracking-tight">Espelho de Ponto</h3>
              <p className="text-xs text-slate-400 font-bold uppercase mt-1">
                {employeesWithPunchesCount} colaboradores com batidas no dia • {sortedAggregatedRows.length} exibidos
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Date Filter */}
              <div className="flex items-center gap-1">
                <button
                  onClick={() => navigateDate(-1)}
                  className="p-2 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 text-slate-400 hover:text-indigo-600 transition-all shadow-sm"
                  title="Dia Anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <div className="flex items-center gap-2 bg-slate-50 px-4 py-2 rounded-2xl border border-slate-200">
                  <Calendar className="w-4 h-4 text-slate-400" />
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={e => setSelectedDate(e.target.value)}
                    className="bg-transparent border-none outline-none text-sm font-bold text-slate-700"
                  />
                </div>

                <button
                  onClick={() => navigateDate(1)}
                  className="p-2 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 text-slate-400 hover:text-indigo-600 transition-all shadow-sm"
                  title="Próximo Dia"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {/* Project Filter */}
              <div className="flex items-center gap-2 bg-slate-50 px-4 py-2 rounded-2xl border border-slate-200">
                <Filter className="w-4 h-4 text-slate-400" />
                <select
                  value={selectedProject}
                  onChange={e => setSelectedProject(e.target.value)}
                  className="bg-transparent border-none outline-none text-sm font-bold text-slate-700"
                >
                  <option value="all">Todas as Obras</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Company Filter */}
              <div className="flex items-center gap-2 bg-slate-50 px-4 py-2 rounded-2xl border border-slate-200">
                <Users className="w-4 h-4 text-slate-400" />
                <select
                  value={selectedCompany}
                  onChange={e => setSelectedCompany(e.target.value)}
                  className="bg-transparent border-none outline-none text-sm font-bold text-slate-700"
                >
                  <option value="all">Todas as Empresas</option>
                  {companies.map(c => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Search */}
              <div className="flex items-center gap-2 bg-slate-50 px-4 py-2 rounded-2xl border border-slate-200">
                <Search className="w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  placeholder="Pesquisar colaborador..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  className="bg-transparent border-none outline-none text-sm font-bold text-slate-700 w-40"
                />
              </div>

              <label className="flex items-center gap-2 bg-slate-50 px-3 py-2 rounded-2xl border border-slate-200 cursor-pointer text-xs font-bold text-slate-600">
                <input
                  type="checkbox"
                  checked={onlyWithPunches}
                  onChange={e => setOnlyWithPunches(e.target.checked)}
                  className="w-3.5 h-3.5 text-indigo-600 rounded border-slate-300"
                />
                Com batidas
              </label>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase font-black tracking-widest">
              <tr>
                <th className="px-8 py-5 text-left">Colaborador</th>
                <th className="px-8 py-5 text-center">Entrada 1</th>
                <th className="px-8 py-5 text-center">Saída 1</th>
                <th className="px-8 py-5 text-center">Entrada 2</th>
                <th className="px-8 py-5 text-center">Saída 2</th>
                <th className="px-8 py-5 text-center">Total Horas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedAggregatedRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-8 py-20 text-center text-slate-400 font-medium">
                    Nenhum registro encontrado para os filtros selecionados.
                  </td>
                </tr>
              ) : (
                sortedAggregatedRows.map(([empId, data]) => (
                  <tr key={empId} className="hover:bg-slate-50 transition-colors group">
                    <td className="px-8 py-5">
                      <div>
                        <div className="font-black text-slate-800 text-sm">{data.name}</div>
                        <div className="text-[10px] font-bold text-slate-400 uppercase">
                          {data.job} • {data.company}
                        </div>
                      </div>
                    </td>
                    <td className="px-8 py-5 text-center">
                      <span
                        className={`text-xs font-black p-2 rounded-lg ${
                          data.slots[0] ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-100 text-slate-400'
                        }`}
                      >
                        {formatTime(data.slots[0])}
                      </span>
                    </td>
                    <td className="px-8 py-5 text-center">
                      <span
                        className={`text-xs font-black p-2 rounded-lg ${
                          data.slots[1] ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-400'
                        }`}
                      >
                        {formatTime(data.slots[1])}
                      </span>
                    </td>
                    <td className="px-8 py-5 text-center">
                      <span
                        className={`text-xs font-black p-2 rounded-lg ${
                          data.slots[2] ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-100 text-slate-400'
                        }`}
                      >
                        {formatTime(data.slots[2])}
                      </span>
                    </td>
                    <td className="px-8 py-5 text-center">
                      <span
                        className={`text-xs font-black p-2 rounded-lg ${
                          data.slots[3] ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-400'
                        }`}
                      >
                        {formatTime(data.slots[3])}
                      </span>
                    </td>
                    <td className="px-8 py-5 text-center">
                      <div className="flex items-center justify-center gap-2">
                        <div className="text-sm font-black text-emerald-600 bg-emerald-50 px-3 py-1 rounded-full">
                          {calculateTotalHours(data.logs)}h
                        </div>
                        {data.logs.length % 2 !== 0 && (
                          <div className="p-1 bg-rose-100 text-rose-500 rounded-full" title="Ponto em aberto">
                            <AlertCircle className="w-3 h-3" />
                          </div>
                        )}
                        {data.logs.length >= 4 && (
                          <div className="p-1 bg-emerald-100 text-emerald-500 rounded-full">
                            <CheckCircle2 className="w-3 h-3" />
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {hasMoreLogs && onLoadMoreLogs && (
          <div className="p-4 border-t border-slate-100 flex justify-center">
            <button
              type="button"
              onClick={onLoadMoreLogs}
              disabled={isLoadingMoreLogs}
              className="px-6 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs rounded-xl border border-indigo-200 transition disabled:opacity-50"
            >
              {isLoadingMoreLogs ? 'Carregando...' : 'Carregar registros anteriores'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
