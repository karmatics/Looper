/**
 * LooperStore — Automatic IndexedDB persistence for Looper Studio.
 * Saves & restores projects (segments + script + HTML cues) and dropped local video Blobs
 * transparently with zero user setup.
 */
class LooperStore {
  static DB_NAME = 'LunoLooperDB';
  static DB_VERSION = 1;
  static STORE_KV = 'kv';
  static STORE_PROJECTS = 'projects';
  static MAX_BLOB_BYTES = 300 * 1024 * 1024; // 300 MB soft cap

  static _dbPromise = null;

  static isSupported() {
    return typeof indexedDB !== 'undefined';
  }

  static open() {
    if (!this.isSupported()) return Promise.resolve(null);
    if (this._dbPromise) return this._dbPromise;

    this._dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.STORE_KV)) {
            db.createObjectStore(this.STORE_KV);
          }
          if (!db.objectStoreNames.contains(this.STORE_PROJECTS)) {
            db.createObjectStore(this.STORE_PROJECTS, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return this._dbPromise;
  }

  static async _tx(storeName, mode, fn) {
    const db = await this.open();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  static makeVideoKey(meta = {}) {
    if (meta.name && meta.size) return `file:${meta.name}:${meta.size}`;
    if (meta.url && !meta.isObjectUrl) return `url:${meta.url}`;
    if (meta.name) return `name:${meta.name}`;
    return 'default';
  }

  static async saveLastSession({ project, videoMeta = null, videoBlob = null } = {}) {
    const key = this.makeVideoKey(videoMeta || {});
    const now = Date.now();

    if (project) {
      const record = {
        key,
        updatedAt: now,
        videoName: videoMeta?.name || '',
        videoUrl: videoMeta && !videoMeta.isObjectUrl ? (videoMeta.url || '') : '',
        project
      };
      await this._tx(this.STORE_PROJECTS, 'readwrite', s => s.put(record));
      await this._tx(this.STORE_KV, 'readwrite', s => s.put(record, 'lastProject'));
      try {
        localStorage.setItem('luno_looper_last_project', JSON.stringify(record));
      } catch (_) {}
    }

    if (videoBlob && typeof Blob !== 'undefined' && videoBlob instanceof Blob) {
      if (videoBlob.size <= this.MAX_BLOB_BYTES) {
        await this._tx(this.STORE_KV, 'readwrite', s => s.put({
          key,
          name: videoMeta?.name || videoBlob.name || 'video.mp4',
          type: videoBlob.type || 'video/mp4',
          size: videoBlob.size,
          blob: videoBlob,
          updatedAt: now
        }, 'lastVideo'));
      }
    } else if (videoMeta && !videoMeta.isObjectUrl && videoMeta.url) {
      await this._tx(this.STORE_KV, 'readwrite', s => s.put({
        key,
        name: videoMeta.name || 'Remote Video',
        url: videoMeta.url,
        updatedAt: now
      }, 'lastVideo'));
    }

    return true;
  }

  static async loadProjectForVideo(videoMeta = {}) {
    const key = this.makeVideoKey(videoMeta);
    const rec = await this._tx(this.STORE_PROJECTS, 'readonly', s => s.get(key));
    return rec?.project || null;
  }

  static async loadLastSession() {
    let lastProject = await this._tx(this.STORE_KV, 'readonly', s => s.get('lastProject'));
    const lastVideo = await this._tx(this.STORE_KV, 'readonly', s => s.get('lastVideo'));

    if (!lastProject) {
      try {
        const raw = localStorage.getItem('luno_looper_last_project');
        if (raw) lastProject = JSON.parse(raw);
      } catch (_) {}
    }

    return {
      project: lastProject?.project || null,
      videoName: lastVideo?.name || lastProject?.videoName || '',
      videoUrl: lastVideo?.url || lastProject?.videoUrl || '',
      videoBlob: lastVideo?.blob || null,
      updatedAt: lastProject?.updatedAt || lastVideo?.updatedAt || 0
    };
  }

  static async clearSession() {
    await this._tx(this.STORE_KV, 'readwrite', s => s.delete('lastProject'));
    await this._tx(this.STORE_KV, 'readwrite', s => s.delete('lastVideo'));
    try { localStorage.removeItem('luno_looper_last_project'); } catch (_) {}
    return true;
  }
}

globalThis.LooperStore = LooperStore;
if (typeof module !== 'undefined' && module.exports) module.exports = LooperStore;