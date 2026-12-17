import {
  Employee,
  TimeLog,
  Company,
  Project,
  JobFunction,
  User,
  LaborTracking,
  DailyMeasurement,
  Contract,
  ContractMeasurement,
  Supplier,
  ServiceExecution,
  FVS,
  WeatherLog,
  WorkDiary,
  PhotographicReport
} from '../types';
import { auth, db } from '../src/firebase';
import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  query,
  orderBy,
  where,
  limit,
  startAfter,
  writeBatch,
  onSnapshot,
  QueryDocumentSnapshot,
  DocumentData
} from 'firebase/firestore';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

const MAX_BATCH_OPS = 450;

const handleFirestoreError = (
  error: unknown,
  operationType: OperationType,
  path: string | null,
  rethrow = false
) => {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId || null,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    }
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error:', serialized);
  if (rethrow) {
    throw new Error(serialized);
  }
};

const KEYS = {
  EMPLOYEES: 'employees',
  LOGS: 'timelogs',
  COMPANIES: 'companies',
  PROJECTS: 'projects',
  JOB_FUNCTIONS: 'jobfunctions',
  USERS: 'users',
  CURRENT_USER: 'facepoint_current_user',
  LABOR_TRACKING: 'labortracking',
  MEASUREMENTS: 'measurements',
  CONTRACTS: 'contracts',
  CONTRACT_MEASUREMENTS: 'contractmeasurements',
  SUPPLIERS: 'suppliers',
  SERVICE_EXECUTIONS: 'executions',
  FVS: 'fvs',
  WEATHER_LOGS: 'weatherlogs',
  WORK_DIARIES: 'workdiaries',
  PHOTOGRAPHIC_REPORTS: 'photographicreports'
} as const;

export interface PaginationMeta {
  hasMore: boolean;
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
}

export interface PaginatedResult<T> {
  items: T[];
  hasMore: boolean;
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
}

// Omit undefined keys cleanly before writing to Firestore (prevents null bloat)
const sanitizeForFirestore = (obj: any): any => {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeForFirestore);

  const result: any = {};
  Object.keys(obj).forEach(key => {
    const val = obj[key];
    if (val === undefined) return;
    if (val !== null && typeof val === 'object' && !(val instanceof Date)) {
      result[key] = sanitizeForFirestore(val);
    } else {
      result[key] = val;
    }
  });
  return result;
};

function getCurrentUid(): string | null {
  return auth.currentUser?.uid || null;
}

function getCacheKey(key: string): string {
  const uid = getCurrentUid() || 'anon';
  return `fs_cache_${uid}_${key}`;
}

function withOwner<T extends Record<string, any>>(data: T, collectionKey?: string): T & { ownerId?: string } {
  const uid = getCurrentUid();
  let existingCreatedAt: number | undefined;
  let existingOwnerId: string | undefined;
  if (collectionKey && data.id) {
    const existing = getLocalCollection(collectionKey).find(item => item.id === data.id);
    if (existing) {
      if (typeof existing.createdAt === 'number') existingCreatedAt = existing.createdAt;
      if (typeof existing.ownerId === 'string') existingOwnerId = existing.ownerId;
    }
  }
  return {
    ...data,
    ...(existingCreatedAt !== undefined ? { createdAt: existingCreatedAt } : {}),
    ...(uid ? { ownerId: existingOwnerId || data.ownerId || uid } : {})
  };
}

// In-Memory set of fallback observer clients
const fallbackCallbacks: { [key: string]: Set<(data: any[]) => void> } = {};

function registerFallbackCallback(key: string, callback: (data: any[]) => void): () => void {
  if (!fallbackCallbacks[key]) {
    fallbackCallbacks[key] = new Set();
  }
  fallbackCallbacks[key].add(callback);
  return () => {
    fallbackCallbacks[key]?.delete(callback);
  };
}

function triggerFallbackCallbacks(key: string) {
  const callbacks = fallbackCallbacks[key];
  if (callbacks) {
    const data = getLocalCollection(key);
    callbacks.forEach(cb => {
      try {
        cb(data);
      } catch (e) {
        console.error("Error running fallback callback for", key, e);
      }
    });
  }
}

function getLocalCollection(key: string): any[] {
  if (!getCurrentUid()) return [];
  const cached = localStorage.getItem(getCacheKey(key));
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (e) {
      console.error("Error parsing local cache for key", key, e);
    }
  }
  return [];
}

function saveLocalCollection(key: string, data: any[], trigger = true) {
  if (!getCurrentUid()) return;
  const storageKey = getCacheKey(key);
  try {
    localStorage.setItem(storageKey, JSON.stringify(data));
  } catch (e) {
    console.warn(`LocalStorage write failed for key ${storageKey}:`, e);
    try {
      const strippedData = data.slice(-50).map(item => {
        if (!item || typeof item !== 'object') return item;
        const cleaned = { ...item };
        delete cleaned.instructionFile;
        delete cleaned.fvsPhotos;
        delete cleaned.capturedPhoto;
        delete cleaned.photo;
        delete cleaned.photoBase64;
        return cleaned;
      });
      localStorage.setItem(storageKey, JSON.stringify(strippedData));
    } catch (e2) {
      try {
        const minimalData = data.slice(-10).map(item => {
          if (!item || typeof item !== 'object') return item;
          const cleaned = { ...item };
          delete cleaned.instructionFile;
          delete cleaned.fvsPhotos;
          delete cleaned.capturedPhoto;
          delete cleaned.photo;
          delete cleaned.photoBase64;
          return cleaned;
        });
        localStorage.setItem(storageKey, JSON.stringify(minimalData));
      } catch (e3) {
        console.warn(`Storage quota exhausted for key ${key}, skipping local cache write.`);
      }
    }
  }
  if (trigger) {
    triggerFallbackCallbacks(key);
  }
}

function subscribeOwnerCollection<T>(
  collectionKey: string,
  orderField: string,
  orderDirection: 'asc' | 'desc',
  pageSize: number,
  callback: (data: T[]) => void,
  onPageMeta?: (meta: PaginationMeta) => void
): () => void {
  const uid = getCurrentUid();
  if (!uid) {
    callback([]);
    onPageMeta?.({ hasMore: false, lastDoc: null });
    return () => {};
  }

  let unsub = () => {};
  try {
    const q = query(
      collection(db, collectionKey),
      where('ownerId', '==', uid),
      orderBy(orderField, orderDirection),
      limit(pageSize)
    );
    unsub = onSnapshot(
      q,
      snapshot => {
        const data = snapshot.docs.map(d => d.data() as T);
        saveLocalCollection(collectionKey, data, false);
        onPageMeta?.({
          hasMore: snapshot.docs.length === pageSize,
          lastDoc: snapshot.docs[snapshot.docs.length - 1] || null
        });
        callback(data);
      },
      err => {
        handleFirestoreError(err, OperationType.LIST, collectionKey);
        onPageMeta?.({ hasMore: false, lastDoc: null });
        callback(getLocalCollection(collectionKey));
      }
    );
  } catch (err) {
    console.warn(`Failed ${collectionKey} setup:`, err);
    callback(getLocalCollection(collectionKey));
  }
  const unsubFallback = registerFallbackCallback(collectionKey, callback);
  return () => {
    unsub();
    unsubFallback();
  };
}

async function loadMoreOwnerCollection<T>(
  collectionKey: string,
  orderField: string,
  orderDirection: 'asc' | 'desc',
  lastDoc: QueryDocumentSnapshot<DocumentData> | null,
  pageSize: number
): Promise<PaginatedResult<T>> {
  const uid = getCurrentUid();
  if (!uid || !lastDoc) {
    return { items: [], hasMore: false, lastDoc: null };
  }

  try {
    const q = query(
      collection(db, collectionKey),
      where('ownerId', '==', uid),
      orderBy(orderField, orderDirection),
      startAfter(lastDoc),
      limit(pageSize)
    );
    const snap = await getDocs(q);
    const items = snap.docs.map(d => d.data() as T);
    return {
      items,
      hasMore: snap.docs.length === pageSize,
      lastDoc: snap.docs[snap.docs.length - 1] || null
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionKey);
    return { items: [], hasMore: false, lastDoc: null };
  }
}

async function getOwnerCollection<T>(
  collectionKey: string,
  orderField: string,
  orderDirection: 'asc' | 'desc',
  maxItems: number
): Promise<T[]> {
  const uid = getCurrentUid();
  if (!uid) return [];
  try {
    const q = query(
      collection(db, collectionKey),
      where('ownerId', '==', uid),
      orderBy(orderField, orderDirection),
      limit(maxItems)
    );
    const snap = await getDocs(q);
    const data = snap.docs.map(d => d.data() as T);
    saveLocalCollection(collectionKey, data, false);
    return data;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionKey);
    return getLocalCollection(collectionKey);
  }
}

type BatchOp =
  | { type: 'set'; col: string; id: string; data: any }
  | { type: 'update'; col: string; id: string; data: any }
  | { type: 'delete'; col: string; id: string };

async function commitBatchedOps(ops: BatchOp[]): Promise<void> {
  if (ops.length === 0) return;
  for (let i = 0; i < ops.length; i += MAX_BATCH_OPS) {
    const batch = writeBatch(db);
    const chunk = ops.slice(i, i + MAX_BATCH_OPS);
    for (const op of chunk) {
      const ref = doc(db, op.col, op.id);
      if (op.type === 'set') {
        batch.set(ref, sanitizeForFirestore(op.data));
      } else if (op.type === 'update') {
        batch.update(ref, sanitizeForFirestore(op.data));
      } else {
        batch.delete(ref);
      }
    }
    await batch.commit();
  }
}

interface StorageService {
  subscribeFVS: (cb: (data: FVS[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeProjects: (cb: (data: Project[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeEmployees: (cb: (data: Employee[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeSuppliers: (cb: (data: Supplier[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeContracts: (cb: (data: Contract[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeContractMeasurements: (cb: (data: ContractMeasurement[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeExecutions: (cb: (data: ServiceExecution[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeCompanies: (cb: (data: Company[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeJobFunctions: (cb: (data: JobFunction[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeLaborTrackings: (cb: (data: LaborTracking[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeLogs: (cb: (data: TimeLog[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeWeatherLogs: (cb: (data: WeatherLog[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeWorkDiaries: (cb: (data: WorkDiary[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribePhotographicReports: (cb: (data: PhotographicReport[]) => void, pageSize?: number, onPageMeta?: (meta: PaginationMeta) => void) => () => void;
  subscribeUsers: (cb: (data: User[]) => void, isAdmin?: boolean) => () => void;

  loadMoreEmployees: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<Employee>>;
  loadMoreContractMeasurements: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<ContractMeasurement>>;
  loadMoreExecutions: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<ServiceExecution>>;
  loadMoreLaborTrackings: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<LaborTracking>>;
  loadMoreLogs: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<TimeLog>>;
  loadMoreWeatherLogs: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<WeatherLog>>;
  loadMoreWorkDiaries: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<WorkDiary>>;
  loadMorePhotographicReports: (lastDoc: QueryDocumentSnapshot<DocumentData> | null, pageSize?: number) => Promise<PaginatedResult<PhotographicReport>>;

  getProjects: (maxItems?: number) => Promise<Project[]>;
  getEmployees: (maxItems?: number) => Promise<Employee[]>;
  getSuppliers: (maxItems?: number) => Promise<Supplier[]>;
  saveSupplier: (supplier: Supplier) => Promise<void>;
  deleteSupplier: (id: string) => Promise<void>;
  getContracts: (maxItems?: number) => Promise<Contract[]>;
  saveContract: (contract: Contract) => Promise<void>;
  deleteContract: (id: string) => Promise<void>;
  getContractMeasurements: (maxItems?: number) => Promise<ContractMeasurement[]>;
  saveContractMeasurement: (m: ContractMeasurement) => Promise<void>;
  deleteContractMeasurement: (id: string) => Promise<void>;
  getFVS: (maxItems?: number) => Promise<FVS[]>;
  saveFVS: (fvs: FVS) => Promise<void>;
  deleteFVS: (id: string) => Promise<void>;
  getUsers: (maxItems?: number) => Promise<User[]>;
  getUser: (id: string) => Promise<User | null>;
  getUserByEmail: (email: string) => Promise<User | null>;
  saveUser: (user: User) => Promise<void>;
  deleteUser: (id: string) => Promise<void>;
  getCurrentUser: () => User | null;
  setCurrentUser: (user: User | null) => void;
  saveProject: (project: Project) => Promise<void>;
  updateProjectTeams: (projectId: string, teams: string[]) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
  saveEmployee: (employee: Employee) => Promise<void>;
  saveEmployees: (employees: Employee[]) => Promise<void>;
  batchSaveAndDeleteEmployees: (toSave: Employee[], idsToDelete: string[]) => Promise<void>;
  deleteEmployee: (id: string) => Promise<void>;
  saveLog: (log: TimeLog) => Promise<void>;
  saveLogs: (logs: TimeLog[]) => Promise<void>;
  deleteLogs: (ids: string[]) => Promise<void>;
  saveServiceExecution: (execution: ServiceExecution) => Promise<void>;
  saveServiceExecutions: (executions: ServiceExecution[]) => Promise<void>;
  deleteServiceExecutions: (ids: string[]) => Promise<void>;
  deleteTrackingsAndSyncExecutions: (
    trackingIds: string[],
    executionsToUpdate: ServiceExecution[],
    executionIdsToDelete: string[]
  ) => Promise<void>;
  saveCompany: (company: Company) => Promise<void>;
  deleteCompany: (id: string) => Promise<void>;
  saveJobFunction: (jobFunction: JobFunction) => Promise<void>;
  deleteJobFunction: (id: string) => Promise<void>;
  getLaborTrackings: (maxItems?: number) => Promise<LaborTracking[]>;
  saveLaborTracking: (tracking: LaborTracking) => Promise<void>;
  saveLaborTrackings: (trackings: LaborTracking[]) => Promise<void>;
  deleteLaborTrackings: (ids: string[]) => Promise<void>;
  getMeasurements: (maxItems?: number) => Promise<DailyMeasurement[]>;
  saveMeasurement: (m: DailyMeasurement) => Promise<void>;
  saveWeatherLog: (log: WeatherLog) => Promise<void>;
  saveWeatherLogs: (logs: WeatherLog[]) => Promise<void>;
  saveWorkDiary: (diary: WorkDiary) => Promise<void>;
  deleteWorkDiary: (id: string) => Promise<void>;
  savePhotographicReport: (report: PhotographicReport) => Promise<void>;
  deletePhotographicReport: (id: string) => Promise<void>;
}

export const storageService: StorageService = {
  // Sync Listeners (All auth-gated, owner-scoped, ordered, and bounded)
  subscribeFVS: (callback, pageSize = 100, onPageMeta) =>
    subscribeOwnerCollection<FVS>(KEYS.FVS, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeProjects: (callback, pageSize = 100, onPageMeta) =>
    subscribeOwnerCollection<Project>(KEYS.PROJECTS, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeEmployees: (callback, pageSize = 200, onPageMeta) =>
    subscribeOwnerCollection<Employee>(KEYS.EMPLOYEES, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeSuppliers: (callback, pageSize = 200, onPageMeta) =>
    subscribeOwnerCollection<Supplier>(KEYS.SUPPLIERS, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeContracts: (callback, pageSize = 100, onPageMeta) =>
    subscribeOwnerCollection<Contract>(KEYS.CONTRACTS, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeContractMeasurements: (callback, pageSize = 100, onPageMeta) =>
    subscribeOwnerCollection<ContractMeasurement>(KEYS.CONTRACT_MEASUREMENTS, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeExecutions: (callback, pageSize = 300, onPageMeta) =>
    subscribeOwnerCollection<ServiceExecution>(KEYS.SERVICE_EXECUTIONS, 'projectId', 'asc', pageSize, callback, onPageMeta),

  subscribeCompanies: (callback, pageSize = 100, onPageMeta) =>
    subscribeOwnerCollection<Company>(KEYS.COMPANIES, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeJobFunctions: (callback, pageSize = 200, onPageMeta) =>
    subscribeOwnerCollection<JobFunction>(KEYS.JOB_FUNCTIONS, 'createdAt', 'desc', pageSize, callback, onPageMeta),

  subscribeLaborTrackings: (callback, pageSize = 100, onPageMeta) =>
    subscribeOwnerCollection<LaborTracking>(KEYS.LABOR_TRACKING, 'date', 'desc', pageSize, callback, onPageMeta),

  subscribeLogs: (callback, pageSize = 100, onPageMeta) =>
    subscribeOwnerCollection<TimeLog>(KEYS.LOGS, 'timestamp', 'desc', pageSize, callback, onPageMeta),

  subscribeWeatherLogs: (callback, pageSize = 90, onPageMeta) =>
    subscribeOwnerCollection<WeatherLog>(KEYS.WEATHER_LOGS, 'date', 'desc', pageSize, callback, onPageMeta),

  subscribeWorkDiaries: (callback, pageSize = 60, onPageMeta) =>
    subscribeOwnerCollection<WorkDiary>(KEYS.WORK_DIARIES, 'date', 'desc', pageSize, callback, onPageMeta),

  subscribePhotographicReports: (callback, pageSize = 30, onPageMeta) =>
    subscribeOwnerCollection<PhotographicReport>(KEYS.PHOTOGRAPHIC_REPORTS, 'capturedAt', 'desc', pageSize, callback, onPageMeta),

  subscribeUsers: (callback, isAdmin = false) => {
    const uid = getCurrentUid();
    if (!uid) {
      callback([]);
      return () => {};
    }

    let unsub = () => {};
    try {
      const canListAll = isAdmin && auth.currentUser?.email === 'guillehorta81@gmail.com' && auth.currentUser?.emailVerified;
      const q = canListAll
        ? query(collection(db, KEYS.USERS), limit(100))
        : query(collection(db, KEYS.USERS), where('id', '==', uid), limit(1));

      unsub = onSnapshot(
        q,
        snapshot => {
          const data = snapshot.docs.map(d => d.data() as User);
          saveLocalCollection(KEYS.USERS, data, false);
          callback(data);
        },
        err => {
          handleFirestoreError(err, OperationType.LIST, KEYS.USERS);
          callback(getLocalCollection(KEYS.USERS));
        }
      );
    } catch (err) {
      console.warn("Failed Users setup:", err);
      callback(getLocalCollection(KEYS.USERS));
    }
    const unsubFallback = registerFallbackCallback(KEYS.USERS, callback);
    return () => {
      unsub();
      unsubFallback();
    };
  },

  // Cursor Pagination Helpers
  loadMoreEmployees: (lastDoc, pageSize = 100) =>
    loadMoreOwnerCollection<Employee>(KEYS.EMPLOYEES, 'createdAt', 'desc', lastDoc, pageSize),

  loadMoreContractMeasurements: (lastDoc, pageSize = 50) =>
    loadMoreOwnerCollection<ContractMeasurement>(KEYS.CONTRACT_MEASUREMENTS, 'createdAt', 'desc', lastDoc, pageSize),

  loadMoreExecutions: (lastDoc, pageSize = 200) =>
    loadMoreOwnerCollection<ServiceExecution>(KEYS.SERVICE_EXECUTIONS, 'projectId', 'asc', lastDoc, pageSize),

  loadMoreLaborTrackings: (lastDoc, pageSize = 100) =>
    loadMoreOwnerCollection<LaborTracking>(KEYS.LABOR_TRACKING, 'date', 'desc', lastDoc, pageSize),

  loadMoreLogs: (lastDoc, pageSize = 100) =>
    loadMoreOwnerCollection<TimeLog>(KEYS.LOGS, 'timestamp', 'desc', lastDoc, pageSize),

  loadMoreWeatherLogs: (lastDoc, pageSize = 60) =>
    loadMoreOwnerCollection<WeatherLog>(KEYS.WEATHER_LOGS, 'date', 'desc', lastDoc, pageSize),

  loadMoreWorkDiaries: (lastDoc, pageSize = 30) =>
    loadMoreOwnerCollection<WorkDiary>(KEYS.WORK_DIARIES, 'date', 'desc', lastDoc, pageSize),

  loadMorePhotographicReports: (lastDoc, pageSize = 20) =>
    loadMoreOwnerCollection<PhotographicReport>(KEYS.PHOTOGRAPHIC_REPORTS, 'capturedAt', 'desc', lastDoc, pageSize),

  // Bounded On-Demand Reads
  getProjects: (maxItems = 100) => getOwnerCollection<Project>(KEYS.PROJECTS, 'createdAt', 'desc', maxItems),
  getEmployees: (maxItems = 200) => getOwnerCollection<Employee>(KEYS.EMPLOYEES, 'createdAt', 'desc', maxItems),
  getSuppliers: (maxItems = 200) => getOwnerCollection<Supplier>(KEYS.SUPPLIERS, 'createdAt', 'desc', maxItems),
  getContracts: (maxItems = 100) => getOwnerCollection<Contract>(KEYS.CONTRACTS, 'createdAt', 'desc', maxItems),
  getContractMeasurements: (maxItems = 100) => getOwnerCollection<ContractMeasurement>(KEYS.CONTRACT_MEASUREMENTS, 'createdAt', 'desc', maxItems),
  getFVS: (maxItems = 100) => getOwnerCollection<FVS>(KEYS.FVS, 'createdAt', 'desc', maxItems),
  getLaborTrackings: (maxItems = 100) => getOwnerCollection<LaborTracking>(KEYS.LABOR_TRACKING, 'date', 'desc', maxItems),
  getMeasurements: (maxItems = 100) => getOwnerCollection<DailyMeasurement>(KEYS.MEASUREMENTS, 'createdAt', 'desc', maxItems),

  saveSupplier: async (supplier: Supplier) => {
    const key = KEYS.SUPPLIERS;
    const owned = withOwner(supplier, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(s => s.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteSupplier: async (id: string) => {
    const key = KEYS.SUPPLIERS;
    const current = getLocalCollection(key).filter(s => s.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  saveContract: async (contract: Contract) => {
    const key = KEYS.CONTRACTS;
    const owned = withOwner(contract, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(c => c.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteContract: async (id: string) => {
    const key = KEYS.CONTRACTS;
    const current = getLocalCollection(key).filter(c => c.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  saveContractMeasurement: async (m: ContractMeasurement) => {
    const key = KEYS.CONTRACT_MEASUREMENTS;
    const owned = withOwner(m, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(x => x.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteContractMeasurement: async (id: string) => {
    const key = KEYS.CONTRACT_MEASUREMENTS;
    const current = getLocalCollection(key).filter(x => x.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  saveFVS: async (fvs: FVS) => {
    const key = KEYS.FVS;
    const owned = withOwner(fvs, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(f => f.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteFVS: async (id: string) => {
    const key = KEYS.FVS;
    const current = getLocalCollection(key).filter(f => f.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  getUsers: async (maxItems = 100): Promise<User[]> => {
    const uid = getCurrentUid();
    if (!uid) return [];
    try {
      const isBootstrapAdmin = auth.currentUser?.email === 'guillehorta81@gmail.com' && auth.currentUser?.emailVerified;
      const q = isBootstrapAdmin
        ? query(collection(db, KEYS.USERS), limit(maxItems))
        : query(collection(db, KEYS.USERS), where('id', '==', uid), limit(1));
      const snap = await getDocs(q);
      const data = snap.docs.map(d => d.data() as User);
      saveLocalCollection(KEYS.USERS, data, false);
      return data;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, KEYS.USERS);
      return getLocalCollection(KEYS.USERS);
    }
  },

  getUser: async (id: string): Promise<User | null> => {
    try {
      const docRef = doc(db, KEYS.USERS, id);
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const u = docSnap.data() as User;
        const users = getLocalCollection(KEYS.USERS);
        const idx = users.findIndex(item => item.id === u.id);
        if (idx >= 0) { users[idx] = u; } else { users.push(u); }
        saveLocalCollection(KEYS.USERS, users, false);
        return u;
      }
      const localUsers = getLocalCollection(KEYS.USERS);
      return localUsers.find(u => u.id === id) || null;
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `${KEYS.USERS}/${id}`);
      const localUsers = getLocalCollection(KEYS.USERS);
      return localUsers.find(u => u.id === id) || null;
    }
  },

  getUserByEmail: async (email: string): Promise<User | null> => {
    try {
      const q = query(collection(db, KEYS.USERS), where("email", "==", email), limit(1));
      const snap = await getDocs(q);
      if (!snap.empty) {
        const u = snap.docs[0].data() as User;
        const users = getLocalCollection(KEYS.USERS);
        const idx = users.findIndex(item => item.id === u.id);
        if (idx >= 0) { users[idx] = u; } else { users.push(u); }
        saveLocalCollection(KEYS.USERS, users, false);
        return u;
      }
      const localUsers = getLocalCollection(KEYS.USERS);
      return localUsers.find(u => u.email === email) || null;
    } catch (err) {
      const localUsers = getLocalCollection(KEYS.USERS);
      return localUsers.find(u => u.email === email) || null;
    }
  },

  saveUser: async (user: User) => {
    // Never persist password field in Firestore
    const { password: _omitted, ...safeUser } = user as User & { password?: string };
    const key = KEYS.USERS;
    const current = getLocalCollection(key);
    const index = current.findIndex(u => u.id === safeUser.id);
    const finalUser =
      index >= 0 && typeof current[index].createdAt === 'number'
        ? { ...safeUser, createdAt: current[index].createdAt }
        : safeUser;
    if (index >= 0) {
      current[index] = finalUser;
    } else {
      current.push(finalUser);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, finalUser.id), sanitizeForFirestore(finalUser));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${finalUser.id}`);
    }
  },

  deleteUser: async (id: string) => {
    const key = KEYS.USERS;
    const current = getLocalCollection(key).filter(u => u.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  getCurrentUser: (): User | null => {
    const data = localStorage.getItem(KEYS.CURRENT_USER);
    return data ? JSON.parse(data) : null;
  },

  setCurrentUser: (user: User | null) => {
    if (user) {
      try {
        localStorage.setItem(KEYS.CURRENT_USER, JSON.stringify(user));
      } catch (e) {
        console.error("Failed to save current user to localStorage due to storage limits:", e);
      }
    } else {
      localStorage.removeItem(KEYS.CURRENT_USER);
    }
  },

  saveCompany: async (company: Company) => {
    const key = KEYS.COMPANIES;
    const owned = withOwner(company, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(c => c.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteCompany: async (id: string) => {
    const key = KEYS.COMPANIES;
    const current = getLocalCollection(key).filter(c => c.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  saveJobFunction: async (jobFunction: JobFunction) => {
    const key = KEYS.JOB_FUNCTIONS;
    const owned = withOwner(jobFunction, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(j => j.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteJobFunction: async (id: string) => {
    const key = KEYS.JOB_FUNCTIONS;
    const current = getLocalCollection(key).filter(j => j.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  saveLaborTracking: async (tracking: LaborTracking) => {
    const key = KEYS.LABOR_TRACKING;
    const owned = withOwner(tracking, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(t => t.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  saveLaborTrackings: async (trackings: LaborTracking[]) => {
    const key = KEYS.LABOR_TRACKING;
    const ownedList = trackings.map(t => withOwner(t, key));
    const current = getLocalCollection(key);
    ownedList.forEach(t => {
      const idx = current.findIndex(x => x.id === t.id);
      if (idx >= 0) { current[idx] = t; } else { current.push(t); }
    });
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(
        ownedList.map(t => ({ type: 'set', col: key, id: t.id, data: t }))
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, key);
    }
  },

  deleteLaborTrackings: async (ids: string[]) => {
    const key = KEYS.LABOR_TRACKING;
    const current = getLocalCollection(key).filter(t => !ids.includes(t.id));
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(ids.map(id => ({ type: 'delete', col: key, id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, key);
    }
  },

  saveMeasurement: async (m: DailyMeasurement) => {
    const key = KEYS.MEASUREMENTS;
    const owned = withOwner(m, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(x => x.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteProject: async (id: string) => {
    const key = KEYS.PROJECTS;
    const current = getLocalCollection(key).filter(p => p.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  saveProject: async (project: Project) => {
    const key = KEYS.PROJECTS;
    const owned = withOwner(project, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(p => p.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  updateProjectTeams: async (projectId: string, teams: string[]) => {
    const key = KEYS.PROJECTS;
    const current = getLocalCollection(key);
    const index = current.findIndex(p => p.id === projectId);
    if (index >= 0) {
      current[index] = { ...current[index], teams };
      saveLocalCollection(key, current);
    }

    try {
      await updateDoc(doc(db, key, projectId), { teams });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${key}/${projectId}`);
    }
  },

  saveEmployee: async (employee: Employee) => {
    const key = KEYS.EMPLOYEES;
    const owned = withOwner(employee, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(e => e.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  saveEmployees: async (employees: Employee[]) => {
    const key = KEYS.EMPLOYEES;
    const ownedList = employees.map(emp => withOwner(emp, key));
    const current = getLocalCollection(key);
    ownedList.forEach(emp => {
      const idx = current.findIndex(x => x.id === emp.id);
      if (idx >= 0) { current[idx] = emp; } else { current.push(emp); }
    });
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(
        ownedList.map(emp => ({ type: 'set', col: key, id: emp.id, data: emp }))
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, key);
    }
  },

  batchSaveAndDeleteEmployees: async (toSave: Employee[], idsToDelete: string[]) => {
    const key = KEYS.EMPLOYEES;
    const ownedSave = toSave.map(emp => withOwner(emp, key));
    let current = getLocalCollection(key).filter(e => !idsToDelete.includes(e.id));
    ownedSave.forEach(emp => {
      const idx = current.findIndex(x => x.id === emp.id);
      if (idx >= 0) { current[idx] = emp; } else { current.push(emp); }
    });
    saveLocalCollection(key, current);

    try {
      const ops: BatchOp[] = [
        ...ownedSave.map(emp => ({ type: 'set' as const, col: key, id: emp.id, data: emp })),
        ...idsToDelete.map(id => ({ type: 'delete' as const, col: key, id }))
      ];
      await commitBatchedOps(ops);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, key);
    }
  },

  deleteEmployee: async (id: string) => {
    const key = KEYS.EMPLOYEES;
    const current = getLocalCollection(key).filter(e => e.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  saveLog: async (log: TimeLog) => {
    const key = KEYS.LOGS;
    const owned = withOwner(log, key);
    const current = getLocalCollection(key);
    const index = current.findIndex(l => l.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  saveLogs: async (logs: TimeLog[]) => {
    const key = KEYS.LOGS;
    const ownedList = logs.map(l => withOwner(l, key));
    const current = getLocalCollection(key);
    ownedList.forEach(log => {
      const idx = current.findIndex(x => x.id === log.id);
      if (idx >= 0) { current[idx] = log; } else { current.push(log); }
    });
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(
        ownedList.map(log => ({ type: 'set', col: key, id: log.id, data: log }))
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, key);
    }
  },

  deleteLogs: async (ids: string[]) => {
    const key = KEYS.LOGS;
    const current = getLocalCollection(key).filter(log => !ids.includes(log.id));
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(ids.map(id => ({ type: 'delete', col: key, id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, key);
    }
  },

  saveServiceExecution: async (execution: ServiceExecution) => {
    const key = KEYS.SERVICE_EXECUTIONS;
    const owned = withOwner(
      { ...execution, createdAt: execution.createdAt ?? Date.now() },
      key
    );
    const current = getLocalCollection(key);
    const index = current.findIndex(x => x.id === owned.id);
    if (index >= 0) {
      current[index] = owned;
    } else {
      current.push(owned);
    }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  saveServiceExecutions: async (executions: ServiceExecution[]) => {
    const key = KEYS.SERVICE_EXECUTIONS;
    const ownedList = executions.map(ex =>
      withOwner({ ...ex, createdAt: ex.createdAt ?? Date.now() }, key)
    );
    const current = getLocalCollection(key);
    ownedList.forEach(ex => {
      const idx = current.findIndex(x => x.id === ex.id);
      if (idx >= 0) { current[idx] = ex; } else { current.push(ex); }
    });
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(
        ownedList.map(ex => ({ type: 'set', col: key, id: ex.id, data: ex }))
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, key);
    }
  },

  deleteServiceExecutions: async (ids: string[]) => {
    const key = KEYS.SERVICE_EXECUTIONS;
    const current = getLocalCollection(key).filter(ex => !ids.includes(ex.id));
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(ids.map(id => ({ type: 'delete', col: key, id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, key);
    }
  },

  deleteTrackingsAndSyncExecutions: async (
    trackingIds: string[],
    executionsToUpdate: ServiceExecution[],
    executionIdsToDelete: string[]
  ) => {
    const currentTrackings = getLocalCollection(KEYS.LABOR_TRACKING).filter(
      t => !trackingIds.includes(t.id)
    );
    saveLocalCollection(KEYS.LABOR_TRACKING, currentTrackings);

    const ownedUpdates = executionsToUpdate.map(ex =>
      withOwner({ ...ex, createdAt: ex.createdAt ?? Date.now() }, KEYS.SERVICE_EXECUTIONS)
    );

    let currentExecs = getLocalCollection(KEYS.SERVICE_EXECUTIONS).filter(
      ex => !executionIdsToDelete.includes(ex.id)
    );
    ownedUpdates.forEach(ex => {
      const idx = currentExecs.findIndex(x => x.id === ex.id);
      if (idx >= 0) { currentExecs[idx] = ex; } else { currentExecs.push(ex); }
    });
    saveLocalCollection(KEYS.SERVICE_EXECUTIONS, currentExecs);

    try {
      const ops: BatchOp[] = [
        ...trackingIds.map(id => ({ type: 'delete' as const, col: KEYS.LABOR_TRACKING, id })),
        ...ownedUpdates.map(ex => ({
          type: 'set' as const,
          col: KEYS.SERVICE_EXECUTIONS,
          id: ex.id,
          data: ex
        })),
        ...executionIdsToDelete.map(id => ({
          type: 'delete' as const,
          col: KEYS.SERVICE_EXECUTIONS,
          id
        }))
      ];
      await commitBatchedOps(ops);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${KEYS.LABOR_TRACKING}+${KEYS.SERVICE_EXECUTIONS}`);
    }
  },

  saveWeatherLog: async (log: WeatherLog) => {
    const key = KEYS.WEATHER_LOGS;
    const owned = withOwner(log, key);
    const current = getLocalCollection(key);
    const idx = current.findIndex(x => x.id === owned.id);
    if (idx >= 0) { current[idx] = owned; } else { current.push(owned); }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  saveWeatherLogs: async (logs: WeatherLog[]) => {
    const key = KEYS.WEATHER_LOGS;
    const ownedList = logs.map(l => withOwner(l, key));
    const current = getLocalCollection(key);
    ownedList.forEach(l => {
      const idx = current.findIndex(x => x.id === l.id);
      if (idx >= 0) { current[idx] = l; } else { current.push(l); }
    });
    saveLocalCollection(key, current);

    try {
      await commitBatchedOps(
        ownedList.map(l => ({ type: 'set', col: key, id: l.id, data: l }))
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, key);
    }
  },

  saveWorkDiary: async (diary: WorkDiary) => {
    const key = KEYS.WORK_DIARIES;
    const owned = withOwner(diary, key);
    const current = getLocalCollection(key);
    const idx = current.findIndex(x => x.id === owned.id);
    if (idx >= 0) { current[idx] = owned; } else { current.push(owned); }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deleteWorkDiary: async (id: string) => {
    const key = KEYS.WORK_DIARIES;
    const current = getLocalCollection(key).filter(x => x.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  },

  savePhotographicReport: async (report: PhotographicReport) => {
    const uid = getCurrentUid();
    const owned: PhotographicReport = {
      ...report,
      ...(uid ? { ownerId: report.ownerId || uid, createdByUid: report.createdByUid || uid } : {})
    };
    const key = KEYS.PHOTOGRAPHIC_REPORTS;
    const current = getLocalCollection(key);
    const idx = current.findIndex(x => x.id === owned.id);
    if (idx >= 0) { current[idx] = owned; } else { current.push(owned); }
    saveLocalCollection(key, current);

    try {
      await setDoc(doc(db, key, owned.id), sanitizeForFirestore(owned));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `${key}/${owned.id}`);
    }
  },

  deletePhotographicReport: async (id: string) => {
    const key = KEYS.PHOTOGRAPHIC_REPORTS;
    const current = getLocalCollection(key).filter(x => x.id !== id);
    saveLocalCollection(key, current);

    try {
      await deleteDoc(doc(db, key, id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${key}/${id}`);
    }
  }
};
