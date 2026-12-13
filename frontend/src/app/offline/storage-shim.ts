// Some phone browsers refuse web storage for pages opened straight from the file manager.
// Replacing it with an in-memory copy keeps the app working; progress then lasts until the page closes.
function ensureStorage(name: 'localStorage' | 'sessionStorage'): void {
  try {
    const storage = window[name];
    storage.setItem('7hand.probe', '1');
    storage.removeItem('7hand.probe');
    return;
  } catch {
    // fall through to the in-memory replacement
  }

  const data = new Map<string, string>();
  const memoryStorage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, String(value))
  };

  try {
    Object.defineProperty(window, name, { value: memoryStorage, configurable: true });
  } catch (error) {
    console.error(`Could not provide ${name}`, error);
  }
}

ensureStorage('localStorage');
ensureStorage('sessionStorage');
