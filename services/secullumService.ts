import { auth, db } from '../src/firebase';
import {
  collection,
  doc,
  setDoc,
  updateDoc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  writeBatch,
  onSnapshot,
  QueryDocumentSnapshot,
  DocumentData
} from 'firebase/firestore';
import { SecullumEmployee } from '../types';

const SECULLUM_COLLECTION = 'secullum_employees';
const DEFAULT_PAGE_SIZE = 100;
const MAX_BATCH_OPS = 450;

const fallbackSecullumCallbacks = new Set<(data: SecullumEmployee[]) => void>();

function getUid(): string | null {
  return auth.currentUser?.uid || null;
}

let explicitAdminMode: boolean | null = null;

function isEffectiveAdmin(): boolean {
  const user = auth.currentUser;
  const isBootstrap = Boolean(user && user.email === 'guillehorta81@gmail.com' && user.emailVerified);
  return explicitAdminMode !== null ? explicitAdminMode || isBootstrap : isBootstrap;
}

function getLocalSecullumKey(): string {
  const uid = getUid() || 'anon';
  return `fs_cache_${uid}_secullum_employees`;
}

function getLocalSyncMetaKey(): string {
  const uid = getUid() || 'anon';
  return `fs_cache_${uid}_secullum_sync_metadata`;
}

function getSyncDocId(uid: string): string {
  return `${uid}_sync_metadata`;
}

function getLocalSecullumEmployees(): SecullumEmployee[] {
  if (!getUid()) return [];
  const cached = localStorage.getItem(getLocalSecullumKey());
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (_) {}
  }
  return [];
}

function saveLocalSecullumEmployees(data: SecullumEmployee[]) {
  if (!getUid()) return;
  const key = getLocalSecullumKey();
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (e) {
    console.warn(`LocalStorage write failed for key ${key}:`, e);
    try {
      localStorage.setItem(key, JSON.stringify(data.slice(-100)));
    } catch (e2) {
      console.error(`Failed to write fallback cache for key ${key}:`, e2);
    }
  }
  fallbackSecullumCallbacks.forEach(cb => {
    try {
      cb(data);
    } catch (e) {
      console.error("Error executing callback for secullum employees:", e);
    }
  });
}

export interface SecullumPageMeta {
  hasMore: boolean;
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
}

export const secullumService = {
  setAdminMode(isAdmin: boolean) {
    explicitAdminMode = isAdmin;
  },

  async upsertEmployees(employeesData: any[]): Promise<void> {
    const uid = getUid();
    if (!uid) return;

    const now = Date.now();
    const current = getLocalSecullumEmployees();
    const prepared: SecullumEmployee[] = [];

    for (const remoteData of employeesData) {
      const remoteId = (remoteData.id || remoteData.Id)?.toString();
      if (!remoteId || remoteId === 'sync_metadata' || remoteId.endsWith('_sync_metadata')) continue;

      const docId = `${uid}_${remoteId}`;
      const existing = current.find(emp => emp.id === docId || emp.id === remoteId);
      const secullumEmployee: SecullumEmployee = {
        id: docId,
        data: remoteData,
        lastImportedAt: now,
        ...(existing?.linkedEmployeeId ? { linkedEmployeeId: existing.linkedEmployeeId } : {}),
        ownerId: uid
      };

      prepared.push(secullumEmployee);

      const idx = current.findIndex(emp => emp.id === docId || emp.id === remoteId);
      if (idx >= 0) {
        current[idx] = { ...current[idx], ...secullumEmployee };
      } else {
        current.push(secullumEmployee);
      }
    }

    saveLocalSecullumEmployees(current);

    try {
      for (let i = 0; i < prepared.length; i += MAX_BATCH_OPS) {
        const batch = writeBatch(db);
        const chunk = prepared.slice(i, i + MAX_BATCH_OPS);
        for (const item of chunk) {
          const docRef = doc(db, SECULLUM_COLLECTION, item.id);
          batch.set(docRef, item, { merge: true });
        }
        await batch.commit();
      }
    } catch (error) {
      console.warn("Firestore collection [secullum_employees] batch error, saved in offline cache:", error);
    }
  },

  subscribeSecullumEmployees(
    callback: (data: SecullumEmployee[]) => void,
    pageSize = DEFAULT_PAGE_SIZE,
    onPageMeta?: (meta: SecullumPageMeta) => void
  ): () => void {
    const uid = getUid();
    if (!uid) {
      callback([]);
      onPageMeta?.({ hasMore: false, lastDoc: null });
      return () => {};
    }

    const adminView = isEffectiveAdmin();
    let unsub = () => {};
    try {
      const q = adminView
        ? query(collection(db, SECULLUM_COLLECTION), limit(pageSize))
        : query(
            collection(db, SECULLUM_COLLECTION),
            where('ownerId', '==', uid),
            orderBy('lastImportedAt', 'desc'),
            limit(pageSize)
          );
      unsub = onSnapshot(q, (snapshot) => {
        const data = snapshot.docs
          .map(d => d.data() as SecullumEmployee)
          .filter(emp => !emp.id.endsWith('_sync_metadata') && emp.id !== 'sync_metadata')
          .sort((a, b) => (b.lastImportedAt || 0) - (a.lastImportedAt || 0));

        saveLocalSecullumEmployees(data);
        onPageMeta?.({
          hasMore: snapshot.docs.length === pageSize,
          lastDoc: snapshot.docs[snapshot.docs.length - 1] || null
        });
        callback(data);
      }, (error) => {
        console.warn("Error subscribing to secullum employees, using cache-back:", error);
        onPageMeta?.({ hasMore: false, lastDoc: null });
        callback(getLocalSecullumEmployees());
      });
    } catch (err) {
      console.warn("Firestore subscription crash for secullum employees:", err);
      callback(getLocalSecullumEmployees());
    }

    fallbackSecullumCallbacks.add(callback);
    return () => {
      unsub();
      fallbackSecullumCallbacks.delete(callback);
    };
  },

  async loadMoreSecullumEmployees(
    lastDoc: QueryDocumentSnapshot<DocumentData> | null,
    pageSize = DEFAULT_PAGE_SIZE
  ): Promise<{ items: SecullumEmployee[]; hasMore: boolean; lastDoc: QueryDocumentSnapshot<DocumentData> | null }> {
    const uid = getUid();
    if (!uid || !lastDoc) return { items: [], hasMore: false, lastDoc: null };

    const adminView = isEffectiveAdmin();
    try {
      const q = adminView
        ? query(collection(db, SECULLUM_COLLECTION), startAfter(lastDoc), limit(pageSize))
        : query(
            collection(db, SECULLUM_COLLECTION),
            where('ownerId', '==', uid),
            orderBy('lastImportedAt', 'desc'),
            startAfter(lastDoc),
            limit(pageSize)
          );
      const snap = await getDocs(q);
      const items = snap.docs
        .map(d => d.data() as SecullumEmployee)
        .filter(emp => !emp.id.endsWith('_sync_metadata') && emp.id !== 'sync_metadata')
        .sort((a, b) => (b.lastImportedAt || 0) - (a.lastImportedAt || 0));
      return {
        items,
        hasMore: snap.docs.length === pageSize,
        lastDoc: snap.docs[snap.docs.length - 1] || null
      };
    } catch (error) {
      console.warn("Firestore loadMoreSecullumEmployees failed:", error);
      return { items: [], hasMore: false, lastDoc: null };
    }
  },

  async getAllSecullumEmployees(maxItems = 200): Promise<SecullumEmployee[]> {
    const uid = getUid();
    if (!uid) return [];
    const adminView = isEffectiveAdmin();
    try {
      const q = adminView
        ? query(collection(db, SECULLUM_COLLECTION), limit(maxItems))
        : query(
            collection(db, SECULLUM_COLLECTION),
            where('ownerId', '==', uid),
            orderBy('lastImportedAt', 'desc'),
            limit(maxItems)
          );
      const querySnapshot = await getDocs(q);
      const data = querySnapshot.docs
        .map(d => d.data() as SecullumEmployee)
        .filter(emp => !emp.id.endsWith('_sync_metadata') && emp.id !== 'sync_metadata')
        .sort((a, b) => (b.lastImportedAt || 0) - (a.lastImportedAt || 0));
      saveLocalSecullumEmployees(data);
      return data;
    } catch (error) {
      console.warn("Firestore getAllSecullumEmployees failed, returning cache:", error);
      return getLocalSecullumEmployees();
    }
  },

  async linkToEmployee(secullumId: string, employeeId: string): Promise<void> {
    const uid = getUid();
    if (!uid) return;

    const current = getLocalSecullumEmployees();
    const idx = current.findIndex(emp => emp.id === secullumId);
    if (idx >= 0) {
      current[idx] = { ...current[idx], linkedEmployeeId: employeeId };
      saveLocalSecullumEmployees(current);
    }

    try {
      const docRef = doc(db, SECULLUM_COLLECTION, secullumId);
      await updateDoc(docRef, { linkedEmployeeId: employeeId });
    } catch (error) {
      console.warn("Firestore linkToEmployee quota/offline error, linked locally:", error);
    }
  },

  async getLastTimeLogSync(): Promise<number | null> {
    const uid = getUid();
    if (!uid) return null;

    const metaKey = getLocalSyncMetaKey();
    const localMeta = localStorage.getItem(metaKey);
    if (localMeta) {
      const ts = Number(localMeta);
      if (!isNaN(ts)) return ts;
    }

    try {
      const docRef = doc(db, SECULLUM_COLLECTION, getSyncDocId(uid));
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const data = docSnap.data();
        if (data && data.data && typeof data.data.lastSyncTimestamp === 'number') {
          try {
            localStorage.setItem(metaKey, data.data.lastSyncTimestamp.toString());
          } catch (e) {
            console.warn("Failed to set sync metadata in localStorage:", e);
          }
          return data.data.lastSyncTimestamp;
        }
      }
    } catch (error) {
      console.warn("Error fetching last sync from database, returning local timestamp:", error);
    }

    return localMeta ? Number(localMeta) : null;
  },

  async saveLastTimeLogSync(timestamp: number): Promise<void> {
    const uid = getUid();
    if (!uid) return;

    const metaKey = getLocalSyncMetaKey();
    try {
      localStorage.setItem(metaKey, timestamp.toString());
    } catch (e) {
      console.warn("Failed to update sync metadata in localStorage:", e);
    }

    try {
      const syncId = getSyncDocId(uid);
      const docRef = doc(db, SECULLUM_COLLECTION, syncId);
      const secullumEmployee: SecullumEmployee = {
        id: syncId,
        data: {
          lastSyncTimestamp: timestamp
        },
        lastImportedAt: Date.now(),
        ownerId: uid
      };
      await setDoc(docRef, secullumEmployee);
    } catch (error) {
      console.warn("Error committing sync metadata, saved only in offline cache:", error);
    }
  }
};
