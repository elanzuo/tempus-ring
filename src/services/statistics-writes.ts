import type { StatisticsBackend } from '../types/statistics-types';
import type { PreferenceBackend, PreferenceTransition } from './preference-store';
import { hasWebStatistics, StatisticsStorageError } from './statistics-storage';
import { reserveWrites } from './write-queue';

type WriteKind = 'statistics' | 'clear' | 'mixed';
const REVISION = 'tempus_ring_statistics_revision';
const MIXED_PREFERENCES = 'tempus_ring_mixed_preferences';
const MAX_MIXED_HISTORY = 32;
const LOCK = 'tempus-ring:statistics';
const EMPTY = 'empty';
const queues = { web: {}, desktop: {} };

interface WriteContext {
  readonly mixedTransitions: readonly PreferenceTransition[];
  recordMixedPreference(transition: PreferenceTransition): void;
}

interface Publication {
  next: string;
  marker: string;
}

// Only the writer knows its records are visible despite an unpublished revision.
let unpublished: Publication | undefined;

// Keep the native cause and preserve more specific errors from nested metadata operations.
async function synchronize<T>(message: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof StatisticsStorageError) throw error;
    throw new StatisticsStorageError(message, error);
  }
}

// Cleanup must neither replace the original error nor trigger a retry of a committed append.
function cleanup(message: string, action: () => void) {
  try {
    action();
  } catch (error) {
    console.warn(new StatisticsStorageError(message, error));
  }
}

// A Web Lock orders callbacks, but WebKit can hand it off before the other tab
// sees the localStorage mutations. Publish only the revision in IndexedDB.
function openRevisions(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LOCK, 1);
    request.onupgradeneeded = () => {
      try {
        request.result.createObjectStore('metadata');
      } catch (error) {
        reject(error);
        cleanup('Cannot abort statistics metadata upgrade', () => request.transaction?.abort());
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function revision(db: IDBDatabase, next?: string | null): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('metadata', next === undefined ? 'readonly' : 'readwrite');
    const store = tx.objectStore('metadata');
    const request =
      next === undefined
        ? store.get(REVISION)
        : next === null
          ? store.delete(REVISION)
          : store.put(next, REVISION);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () =>
      reject(new StatisticsStorageError('Cannot synchronize statistics', tx.error));
  });
}

function visible(previous: string) {
  return previous === EMPTY ? !hasWebStatistics() : localStorage.getItem(REVISION) === previous;
}

function waitForRevision(previous: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(false), 3000);
    function stop() {
      clearTimeout(timeout);
      window.removeEventListener('storage', changed);
    }
    function finish(ready: boolean) {
      stop();
      resolve(ready);
    }
    function changed() {
      try {
        if (visible(previous)) finish(true);
      } catch (error) {
        stop();
        reject(error);
      }
    }
    window.addEventListener('storage', changed);
    changed();
  });
}

async function prepareRevision(db: IDBDatabase, clearing: boolean) {
  const previous = await revision(db);
  const local = unpublished?.next === previous ? unpublished : undefined;
  const knownFailure = local && localStorage.getItem(REVISION) === local.marker;
  if (previous && !knownFailure && !visible(previous) && !(await waitForRevision(previous))) {
    // Drop an orphaned marker without allocating space in a full localStorage.
    await revision(db, null);
    throw new StatisticsStorageError('Statistics changed in another tab. Retry the operation.');
  }

  // Reserve marker space before appending. A clear must work even at full quota.
  const next = clearing ? EMPTY : crypto.randomUUID();
  let marker = knownFailure ? local.marker : previous;
  if (!marker || marker === EMPTY) {
    marker = '0'.repeat(next.length);
    if (!clearing) localStorage.setItem(REVISION, marker);
  }
  await revision(db, next);
  unpublished = undefined;
  return { next, marker };
}

function publishRevision(publication: Publication) {
  const publish = () => localStorage.setItem(REVISION, publication.next);
  try {
    publish();
  } catch (error) {
    console.warn(new StatisticsStorageError('Cannot publish statistics revision', error));
    // Retry only the marker under the same lock, never the record mutation.
    cleanup('Cannot retry statistics revision publication', () => {
      if (localStorage.getItem(REVISION) !== publication.marker) return;
      unpublished = publication;
      publish();
      unpublished = undefined;
    });
  }
}

function readMixedTransitions(db: IDBDatabase): Promise<PreferenceTransition[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('metadata', 'readonly');
    const request = tx.objectStore('metadata').get(MIXED_PREFERENCES);
    tx.oncomplete = () =>
      resolve(Array.isArray(request.result) ? (request.result as PreferenceTransition[]) : []);
    tx.onabort = () =>
      reject(new StatisticsStorageError('Cannot read mixed restore preferences', tx.error));
  });
}

function writeMixedTransitions(
  db: IDBDatabase,
  history: readonly PreferenceTransition[]
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('metadata', 'readwrite');
    tx.objectStore('metadata').put(history, MIXED_PREFERENCES);
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(new StatisticsStorageError('Cannot record mixed restore preferences', tx.error));
  });
}

async function webWrite(
  operation: (context?: WriteContext) => Promise<void>,
  clearing: boolean,
  mixed: boolean
) {
  const db = await synchronize('Cannot open statistics metadata', openRevisions);
  try {
    const publication = await synchronize('Cannot prepare statistics revision', () =>
      prepareRevision(db, clearing)
    );
    if (clearing) {
      await operation();
      cleanup('Cannot remove statistics revision', () => localStorage.removeItem(REVISION));
      return;
    }
    const mixedTransitions = mixed
      ? await synchronize('Cannot read mixed restore preferences', () => readMixedTransitions(db))
      : [];
    let recorded: PreferenceTransition | undefined;
    const context: WriteContext | undefined = mixed
      ? {
          mixedTransitions,
          recordMixedPreference(transition) {
            recorded = transition;
          },
        }
      : undefined;
    try {
      await operation(context);
    } finally {
      if (recorded) {
        const previous = mixedTransitions[mixedTransitions.length - 1];
        const contiguous =
          previous !== undefined &&
          previous.to === recorded.from &&
          previous.editToken === recorded.editToken;
        const nextHistory = (contiguous ? [...mixedTransitions, recorded] : [recorded]).slice(
          -MAX_MIXED_HISTORY
        );
        try {
          await synchronize('Cannot record mixed restore preferences', () =>
            writeMixedTransitions(db, nextHistory)
          );
        } catch (error) {
          console.warn(error);
        }
      }
      publishRevision(publication);
    }
  } finally {
    cleanup('Cannot close statistics metadata', () => db.close());
  }
}

async function withStatisticsLock(
  backend: StatisticsBackend,
  operation: (context?: WriteContext) => Promise<void>,
  kind: WriteKind
) {
  let acquired = false;
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks) return operation();
    await locks.request(LOCK, () => {
      acquired = true;
      return backend.coordination === 'web'
        ? webWrite(operation, kind === 'clear', kind === 'mixed')
        : operation();
    });
  } catch (error) {
    if (acquired) throw error;
    throw new StatisticsStorageError('Cannot acquire statistics lock', error);
  }
}

/** Use the store's queue even when a wrapper changes the backend object. */
export function enqueue(
  backend: StatisticsBackend,
  operation: () => Promise<void>,
  kind: 'statistics' | 'clear' = 'statistics'
) {
  return reserveWrites([queues[backend.coordination]], () =>
    withStatisticsLock(backend, operation, kind)
  );
}

/** Watch before queuing both stores and keep independent saves ahead of imported preferences. */
export async function restoreMixed(
  backend: StatisticsBackend,
  preferences: PreferenceBackend,
  writePreferences: () => Promise<PreferenceTransition | undefined>,
  commitRecords: () => Promise<void>
) {
  const watch = preferences.watchPreferences?.();
  try {
    await reserveWrites([queues[backend.coordination], preferences.preferenceQueue], () =>
      withStatisticsLock(
        backend,
        async (context) => {
          if (!watch?.changed(context?.mixedTransitions)) {
            const transition = await writePreferences();
            if (transition) context?.recordMixedPreference(transition);
          }
          await commitRecords();
        },
        'mixed'
      )
    );
  } finally {
    watch?.stop();
  }
}
