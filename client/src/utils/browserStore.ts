/**
 * Something of the visitor's that is kept in this browser, in the shape `useSyncExternalStore` takes.
 * Every storage access is guarded: when the browser refuses storage, the value still works until the
 * page is reloaded and `persistent` is false, so the page can say it will not be kept. A change made
 * in another tab of the site arrives here too.
 */
export interface BrowserSnapshot<T> {
  value: T;
  /** False when the value lives only in this tab because the browser storage cannot be used. */
  persistent: boolean;
}

/** `read` makes a value of what was saved, or an empty one of `undefined`; damaged data counts as none. */
export function createBrowserStore<T>(key: string, read: (saved: unknown) => T) {
  /** Set once storage fails; from then on this tab keeps the value in memory. */
  let memory: { value: T } | null = null;
  let snapshot: BrowserSnapshot<T> | null = null;
  const listeners = new Set<() => void>();
  let watchingOtherTabs = false;

  function load(): BrowserSnapshot<T> {
    if (memory) return { value: memory.value, persistent: false };
    let raw: string | null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {
      memory = { value: read(undefined) };
      return { value: memory.value, persistent: false };
    }
    let saved: unknown;
    try {
      saved = raw ? JSON.parse(raw) : undefined;
    } catch {
      // A damaged value is replaced on the next change.
      saved = undefined;
    }
    return { value: read(saved), persistent: true };
  }

  function current(): BrowserSnapshot<T> {
    if (!snapshot) snapshot = load();
    return snapshot;
  }

  function emit() {
    for (const listener of listeners) listener();
  }

  function onOtherTab(event: StorageEvent) {
    if (event.key !== null && event.key !== key) return;
    if (memory) return;
    snapshot = null;
    emit();
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (!watchingOtherTabs) {
      watchingOtherTabs = true;
      window.addEventListener('storage', onOtherTab);
    }
    return () => {
      listeners.delete(listener);
    };
  }

  /** Keeps a new value; `saved` is what goes into the storage, as JSON. */
  function save(value: T, saved: unknown = value) {
    let persistent = false;
    if (!memory) {
      try {
        window.localStorage.setItem(key, JSON.stringify(saved));
        persistent = true;
      } catch {
        persistent = false;
      }
    }
    if (!persistent) memory = { value };
    snapshot = { value, persistent };
    emit();
  }

  return { current, subscribe, save };
}
