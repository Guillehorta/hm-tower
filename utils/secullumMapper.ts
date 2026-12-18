import { Company, Employee, JobFunction, LogType, Project, SecullumEmployee, TimeLog } from '../types';
import { maskCPF } from '../src/lib/utils';

export function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseLocalDateStr(
  dateStr: string,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0
): Date {
  const clean = String(dateStr || '').slice(0, 10);
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) {
    const fallback = new Date();
    fallback.setHours(hour, minute, second, ms);
    return fallback;
  }
  const [y, m, d] = parts;
  return new Date(y, m - 1, d, hour, minute, second, ms);
}

export function shiftLocalDateStr(dateStr: string, deltaDays: number): string {
  const d = parseLocalDateStr(dateStr, 12, 0, 0, 0);
  d.setDate(d.getDate() + deltaDays);
  return toLocalDateStr(d);
}

export function cleanDigits(val?: string | number | null): string {
  if (val === undefined || val === null) return '';
  return String(val).replace(/\D/g, '');
}

export function normalizeText(val?: string | null): string {
  if (!val) return '';
  return String(val)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function clampStr(val: unknown, maxLen: number): string {
  if (val === undefined || val === null) return '';
  const str = String(val).trim();
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

export function extractSecullumDepartmentName(remoteEmp: any): string {
  if (!remoteEmp) return '';
  if (typeof remoteEmp.Departamento === 'string') return remoteEmp.Departamento.trim();
  return String(
    remoteEmp.Departamento?.Descricao ||
      remoteEmp.Departamento?.Nome ||
      remoteEmp.DepartamentoDescricao ||
      remoteEmp.DepartamentoNome ||
      ''
  ).trim();
}

export function extractSecullumCompanyName(remoteEmp: any): string {
  if (!remoteEmp) return '';
  if (typeof remoteEmp.Empresa === 'string') return remoteEmp.Empresa.trim();
  return String(
    remoteEmp.Empresa?.Nome ||
      remoteEmp.Empresa?.RazaoSocial ||
      remoteEmp.EmpresaNome ||
      ''
  ).trim();
}

export function extractSecullumJobRole(remoteEmp: any, jobFunctions: JobFunction[]): string {
  const rawRole = String(
    remoteEmp?.Funcao?.Descricao ||
      remoteEmp?.Funcao?.Nome ||
      remoteEmp?.FuncaoDescricao ||
      remoteEmp?.FuncaoNome ||
      remoteEmp?.CargoDescricao ||
      remoteEmp?.Cargo ||
      '(Não informado)'
  ).trim();

  const existingJF = jobFunctions.find(
    jf => normalizeText(jf.name) === normalizeText(rawRole)
  );
  return clampStr(existingJF ? existingJF.name : rawRole, 120);
}

export function findMatchingProjectIds(remoteEmp: any, projects: Project[]): string[] {
  const matched = new Set<string>();

  const deptName = normalizeText(extractSecullumDepartmentName(remoteEmp));
  if (deptName) {
    // 1. Direct containment match
    const exactMatch = projects.find(p => {
      const pNorm = normalizeText(p.name);
      return pNorm === deptName || pNorm.includes(deptName) || deptName.includes(pNorm);
    });
    if (exactMatch) {
      matched.add(exactMatch.id);
    } else {
      // 2. Significant keyword match (e.g. "HAWAY RESIDENCIAL" vs "RESIDENCIAL HAWAY")
      const stopWords = new Set(['RESIDENCIAL', 'OBRA', 'EDIFICIO', 'CONDOMINIO', 'DUPLEX', 'DA', 'DE', 'DO']);
      const deptTokens = deptName
        .split(' ')
        .filter(t => t.length >= 3 && !stopWords.has(t));
      const fallbackTokens = deptTokens.length > 0 ? deptTokens : deptName.split(' ').filter(t => t.length >= 3);

      for (const proj of projects) {
        const projNorm = normalizeText(proj.name);
        if (fallbackTokens.some(token => projNorm.includes(token))) {
          matched.add(proj.id);
        }
      }
    }
  }

  // Legacy ObraId fallback if ever provided
  const obraId = Number(remoteEmp?.ObraId);
  let targetProjectName = '';
  if (obraId === 2) targetProjectName = 'Haway';
  else if (obraId === 3) targetProjectName = 'Belle Vie';
  else if (obraId === 4) targetProjectName = 'Guestier';
  if (targetProjectName) {
    const found = projects.find(p => normalizeText(p.name).includes(normalizeText(targetProjectName)));
    if (found) matched.add(found.id);
  }

  if (Array.isArray(remoteEmp?.mergedProjects)) {
    remoteEmp.mergedProjects.forEach((pId: string) => {
      if (pId) matched.add(pId);
    });
  }

  return Array.from(matched);
}

export function isSecullumEmployeeDismissed(remoteEmp: any): boolean {
  const rawDemissionDate =
    remoteEmp?.Demissao ||
    remoteEmp?.DataDemissao ||
    remoteEmp?.Data_Demissao ||
    remoteEmp?.DataDemissaoFormatada;

  return Boolean(
    rawDemissionDate &&
      rawDemissionDate !== 'null' &&
      rawDemissionDate !== 'undefined' &&
      rawDemissionDate !== '' &&
      !String(rawDemissionDate).startsWith('0001-01-01') &&
      !String(rawDemissionDate).startsWith('1900-01-01')
  );
}

export function mapSecullumEmployee(
  remoteEmp: any,
  companies: Company[],
  projects: Project[],
  jobFunctions: JobFunction[]
): Omit<Employee, 'id' | 'createdAt' | 'photoBase64'> {
  const name = clampStr((remoteEmp?.Nome || '').toUpperCase(), 200);
  const cpf = clampStr(maskCPF(remoteEmp?.Cpf || ''), 30);
  const pis = clampStr(remoteEmp?.NumeroPis || '', 30);
  const email = clampStr(remoteEmp?.Email || '', 254);
  const phone = clampStr(remoteEmp?.Celular || remoteEmp?.Telefone || '', 40);
  const role = extractSecullumJobRole(remoteEmp, jobFunctions);
  const department = clampStr(extractSecullumDepartmentName(remoteEmp), 120);
  const autoProjects = findMatchingProjectIds(remoteEmp, projects);

  const remoteCompanyRaw = extractSecullumCompanyName(remoteEmp);
  const remoteCompanyNorm = normalizeText(remoteCompanyRaw);
  const empresaId = Number(remoteEmp?.EmpresaId);

  let company = '';
  let regime: 'CLT' | 'Diarista' | 'Empreiteiro' = 'CLT';

  const matchedCompany = remoteCompanyNorm
    ? companies.find(c => normalizeText(c.name) === remoteCompanyNorm) ||
      companies.find(
        c => normalizeText(c.name).includes(remoteCompanyNorm) || remoteCompanyNorm.includes(normalizeText(c.name))
      )
    : undefined;

  const hmTower =
    companies.find(c => normalizeText(c.name).includes('HM TOWER'))?.name ||
    'HM TOWER ENGENHARIA E CONSTRUÇÕES LTDA';
  const rks =
    companies.find(c => normalizeText(c.name).includes('RKS'))?.name ||
    'RKS EMPREITEIRA DE MÃO-DE-OBRA';
  const diaristas =
    companies.find(c => normalizeText(c.name).includes('DIARISTA'))?.name || 'DIARISTAS';
  const producao =
    companies.find(c => normalizeText(c.name).includes('PRODUCAO'))?.name || 'PRODUÇÃO';

  if (remoteCompanyNorm.includes('DIARISTA') || empresaId === 3) {
    company = matchedCompany?.name || diaristas;
    regime = 'Diarista';
  } else if (remoteCompanyNorm.includes('PRODUCAO') || empresaId === 4) {
    company = matchedCompany?.name || producao;
    regime = 'Empreiteiro';
  } else if (remoteCompanyNorm.includes('RKS') || empresaId === 2) {
    company = matchedCompany?.name || rks;
    regime = 'CLT';
  } else if (remoteCompanyNorm.includes('HM TOWER') || empresaId === 1) {
    company = matchedCompany?.name || hmTower;
    regime = 'CLT';
  } else {
    company = matchedCompany?.name || remoteCompanyRaw;
  }

  const status: 'Ativo' | 'Inativo' = isSecullumEmployeeDismissed(remoteEmp) ? 'Inativo' : 'Ativo';

  let admissionDate = toLocalDateStr(new Date());
  if (remoteEmp?.Admissao) {
    admissionDate = String(remoteEmp.Admissao).split('T')[0];
  }

  const birthDate = remoteEmp?.Nascimento ? String(remoteEmp.Nascimento).split('T')[0] : '';

  const cityName =
    typeof remoteEmp?.Cidade === 'string'
      ? remoteEmp.Cidade
      : remoteEmp?.Cidade?.Descricao || remoteEmp?.Cidade?.Nome || '';

  return {
    name,
    role,
    jobFunction: role,
    department,
    company: clampStr(company, 200),
    projects: autoProjects,
    admissionDate: clampStr(admissionDate, 32),
    cpf,
    birthDate: clampStr(birthDate, 32),
    regime,
    status,
    email,
    phone,
    address: clampStr(remoteEmp?.Endereco || '', 300),
    neighborhood: clampStr(remoteEmp?.Bairro || '', 120),
    city: clampStr(cityName, 120),
    state: clampStr(remoteEmp?.Uf || '', 30),
    zipCode: clampStr(remoteEmp?.Cep || '', 20),
    entryTime: '08:00',
    exitTime: '18:00',
    weeklyHours: 44,
    benefits: {
      va: { active: false, value: 0 },
      vm: { active: false, value: 0 }
    },
    documents: {
      pis: { number: pis }
    },
    uniforms: {
      shoeSize: '',
      pantsSize: 'M',
      shirtSize: 'M'
    }
  };
}

export const SECULLUM_PUNCH_SLOTS: Array<{ key: string; type: LogType }> = [
  { key: 'Entrada1', type: LogType.IN },
  { key: 'Saida1', type: LogType.OUT },
  { key: 'Entrada2', type: LogType.IN },
  { key: 'Saida2', type: LogType.OUT },
  { key: 'Entrada3', type: LogType.IN },
  { key: 'Saida3', type: LogType.OUT },
  { key: 'Entrada4', type: LogType.IN },
  { key: 'Saida4', type: LogType.OUT },
  { key: 'Entrada5', type: LogType.IN },
  { key: 'Saida5', type: LogType.OUT }
];

export interface ParsedSecullumBatidasResult {
  logs: TimeLog[];
  matchedEmployeeCount: number;
  unmatchedSecullumEmployees: Array<{ funcId: string; name: string; cpf?: string }>;
  totalBatidaRows: number;
}

function sanitizeDocIdSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
}

export function buildSecullumPunchLogId(employeeId: string, dateStr: string, slotKey: string): string {
  const safeEmpId = sanitizeDocIdSegment(employeeId);
  const safeDate = sanitizeDocIdSegment(dateStr);
  const safeSlot = sanitizeDocIdSegment(slotKey);
  return `api-seculum-${safeEmpId}-${safeDate}-${safeSlot}`.slice(0, 128);
}

export function parseSecullumBatidasToLogs(params: {
  batidas: any[];
  remoteFuncionarios: any[];
  localEmployees: Employee[];
  secullumEmployees?: SecullumEmployee[];
  startDateStr: string;
  endDateStr: string;
}): ParsedSecullumBatidasResult {
  const {
    batidas,
    remoteFuncionarios,
    localEmployees,
    secullumEmployees = [],
    startDateStr,
    endDateStr
  } = params;

  // Build quick lookup maps for remote Secullum employees
  const remoteByKey = new Map<string, any>();
  const remoteById = new Map<string, any>();
  for (const rf of remoteFuncionarios) {
    const idStr = String(rf.Id ?? rf.id ?? '');
    if (!idStr) continue;
    remoteById.set(idStr, rf);
    if (rf._bankId !== undefined) {
      remoteByKey.set(`${rf._bankId}_${idStr}`, rf);
    }
  }
  for (const se of secullumEmployees) {
    const raw = se.data || {};
    const idStr = String(raw.Id ?? raw.id ?? '');
    if (idStr && !remoteById.has(idStr)) {
      remoteById.set(idStr, raw);
    }
  }

  // Build lookup maps for local employees
  const localById = new Map<string, Employee>();
  const localByCpf = new Map<string, Employee>();
  const localByPis = new Map<string, Employee>();
  const localByName = new Map<string, Employee>();

  for (const emp of localEmployees) {
    localById.set(emp.id, emp);
    const cpfDigits = cleanDigits(emp.cpf);
    if (cpfDigits) {
      const existing = localByCpf.get(cpfDigits);
      if (!existing || (emp.status === 'Ativo' && existing.status !== 'Ativo')) {
        localByCpf.set(cpfDigits, emp);
      }
    }
    const pisDigits = cleanDigits(emp.documents?.pis?.number);
    if (pisDigits && !localByPis.has(pisDigits)) {
      localByPis.set(pisDigits, emp);
    }
    const normName = normalizeText(emp.name);
    if (normName && !localByName.has(normName)) {
      localByName.set(normName, emp);
    }
  }

  // Map secullumEmployees linkedEmployeeId
  const linkedLocalByRemoteId = new Map<string, Employee>();
  for (const se of secullumEmployees) {
    if (se.linkedEmployeeId) {
      const localEmp = localById.get(se.linkedEmployeeId);
      const rawId = String(se.data?.Id ?? se.data?.id ?? '');
      if (localEmp && rawId) {
        linkedLocalByRemoteId.set(rawId, localEmp);
      }
    }
  }

  const timePattern = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
  const logsMap = new Map<string, TimeLog>();
  const matchedEmpIds = new Set<string>();
  const unmatchedMap = new Map<string, { funcId: string; name: string; cpf?: string }>();

  for (const row of batidas) {
    const rawDate = row?.Data ? String(row.Data).slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) continue;
    if (rawDate < startDateStr || rawDate > endDateStr) continue;

    // Extract time slots first so non-punch justification-only rows (ATD, FALTA, etc.) don't flag missing employees
    const validPunches: Array<{ slotKey: string; type: LogType; hh: number; mm: number; ss: number }> = [];
    for (const slot of SECULLUM_PUNCH_SLOTS) {
      const rawVal = row[slot.key];
      if (!rawVal || typeof rawVal !== 'string') continue;
      const match = rawVal.trim().match(timePattern);
      if (!match) continue;
      const hh = Number(match[1]);
      const mm = Number(match[2]);
      const ss = match[3] ? Number(match[3]) : 0;
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) continue;
      validPunches.push({ slotKey: slot.key, type: slot.type, hh, mm, ss });
    }

    if (validPunches.length === 0) continue;

    const funcIdStr = String(row.FuncionarioId ?? '');
    const remoteEmp =
      (row._bankId !== undefined ? remoteByKey.get(`${row._bankId}_${funcIdStr}`) : undefined) ||
      remoteById.get(funcIdStr);

    let localEmp: Employee | undefined;
    if (remoteEmp) {
      const cpfDigits = cleanDigits(remoteEmp.Cpf);
      if (cpfDigits) localEmp = localByCpf.get(cpfDigits);
      if (!localEmp && funcIdStr) localEmp = linkedLocalByRemoteId.get(funcIdStr);
      if (!localEmp) {
        const pisDigits = cleanDigits(remoteEmp.NumeroPis || row.Funcionario?.NumeroPis);
        if (pisDigits) localEmp = localByPis.get(pisDigits);
      }
      if (!localEmp && remoteEmp.Nome) {
        localEmp = localByName.get(normalizeText(remoteEmp.Nome));
      }
    } else {
      if (funcIdStr) localEmp = linkedLocalByRemoteId.get(funcIdStr);
      if (!localEmp && row.Funcionario?.NumeroPis) {
        const pisDigits = cleanDigits(row.Funcionario.NumeroPis);
        if (pisDigits) localEmp = localByPis.get(pisDigits);
      }
    }

    if (!localEmp) {
      const key = funcIdStr || 'unknown';
      if (!unmatchedMap.has(key)) {
        unmatchedMap.set(key, {
          funcId: key,
          name: remoteEmp?.Nome || `ID Secullum ${key}`,
          cpf: remoteEmp?.Cpf
        });
      }
      continue;
    }

    matchedEmpIds.add(localEmp.id);
    const [y, m, d] = rawDate.split('-').map(Number);

    for (const p of validPunches) {
      const punchTime = new Date(y, m - 1, d, p.hh, p.mm, p.ss, 0).getTime();
      const logId = buildSecullumPunchLogId(localEmp.id, rawDate, p.slotKey);
      logsMap.set(logId, {
        id: logId,
        employeeId: localEmp.id,
        employeeName: localEmp.name.slice(0, 200),
        type: p.type,
        timestamp: punchTime,
        location: { latitude: 0, longitude: 0 },
        capturedPhoto: '',
        verified: true,
        confidence: 1
      });
    }
  }

  return {
    logs: Array.from(logsMap.values()),
    matchedEmployeeCount: matchedEmpIds.size,
    unmatchedSecullumEmployees: Array.from(unmatchedMap.values()),
    totalBatidaRows: batidas.length
  };
}
