/* ============================================================
   محرك المزامنة الفورية — جهة التطبيق (يدعم Firebase Realtime Database)
   - يشفر كل سجل E2E بمفتاح العائلة محلياً (AES-256) قبل مغادرة الهاتف
   - لا ترسل أي بيانات مقروءة ولا بطاقات بنكية ولا أرقام سرية
   - يعمل Offline-First: حفظ محلي فوري ومزامنة تلقائية عند عودة الإنترنت
   - بث لحظي مباشر عبر Server-Sent Events (SSE)
   ============================================================ */

const SyncEngine = {
  es: null,
  online: false,
  retryMs: 2500,

  // الرابط الافتراضي لمشروع Firebase الخاص بك
  defaultFirebaseUrl: 'https://alkhazna-e3861-default-rtdb.firebaseio.com',

  deviceId: (() => {
    let d = localStorage.getItem('khaznaty_device');
    if (!d) {
      d = 'dev-' + Math.random().toString(36).slice(2, 12);
      localStorage.setItem('khaznaty_device', d);
    }
    return d;
  })(),

  getCfg() {
    try { return JSON.parse(localStorage.getItem('khaznaty_sync')) || null; } catch { return null; }
  },
  saveCfg(c) { localStorage.setItem('khaznaty_sync', JSON.stringify(c)); },
  isOn() { const c = this.getCfg(); return !!(c && c.familyId && c.key); },

  token() {
    const c = this.getCfg();
    return c ? CryptoEngine.hashPinSync(c.key, 'khaznaty_family_token') : '';
  },

  getDbUrl() {
    const saved = localStorage.getItem('khaznaty_firebase_url');
    if (saved !== null) return saved.trim().replace(/\/+$/, '');
    return this.defaultFirebaseUrl.replace(/\/+$/, '');
  },

  setDbUrl(url) {
    if (url) {
      localStorage.setItem('khaznaty_firebase_url', url.trim().replace(/\/+$/, ''));
    } else {
      localStorage.removeItem('khaznaty_firebase_url');
    }
  },

  isFirebase() {
    const url = this.getDbUrl();
    return url.startsWith('http://') || url.startsWith('https://');
  },

  /* إنشاء عائلة جديدة (المدير) — يولّد كود انضمام يُعطى للأفراد */
  createFamily() {
    const familyId = 'FAM' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const key = Array.from(crypto.getRandomValues(new Uint8Array(12)))
      .map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    this.saveCfg({ familyId, key, createdAt: new Date().toISOString() });

    // تهيئة بصمة التوكن في Firebase لحماية العائلة
    if (this.isFirebase()) {
      const dbUrl = this.getDbUrl();
      fetch(`${dbUrl}/families/${encodeURIComponent(familyId)}/token.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.token())
      }).catch(() => {});
    }
    return familyId + '-' + key;
  },

  joinCode() {
    const c = this.getCfg();
    return c ? c.familyId + '-' + c.key : null;
  },

  /* الانضمام بكود عائلة موجود */
  joinFamily(code) {
    const clean = (code || '').trim().toUpperCase().replace(/\s/g, '');
    const idx = clean.indexOf('-');
    if (idx < 4) throw new Error('كود غير صالح');
    const familyId = clean.slice(0, idx);
    const key = clean.slice(idx + 1);
    if (!familyId.startsWith('FAM') || key.length < 8) throw new Error('كود غير صالح');
    this.saveCfg({ familyId, key, joinedAt: new Date().toISOString() });

    // التحقق من التوكن أو تهيئته
    if (this.isFirebase()) {
      const dbUrl = this.getDbUrl();
      const myToken = CryptoEngine.hashPinSync(key, 'khaznaty_family_token');
      fetch(`${dbUrl}/families/${encodeURIComponent(familyId)}/token.json`)
        .then(r => r.json())
        .then(remoteToken => {
          if (!remoteToken) {
            fetch(`${dbUrl}/families/${encodeURIComponent(familyId)}/token.json`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(myToken)
            }).catch(() => {});
          } else if (remoteToken !== myToken) {
            console.warn('تحذير: توكن العائلة غير مطابق');
          }
        }).catch(() => {});
    }
  },

  leaveFamily() {
    localStorage.removeItem('khaznaty_sync');
    localStorage.removeItem('khaznaty_sync_queue');
    if (this.es) { this.es.close(); this.es = null; }
    this.online = false;
  },

  /* بدء المزامنة بعد تسجيل الدخول */
  async start() {
    if (!this.isOn()) return;
    await this.pullState();
    this.connect();
    this.flushQueue();
  },

  /* اختبار جاهزية قاعدة البيانات */
  async testConnection() {
    const dbUrl = this.getDbUrl();
    try {
      const res = await fetch(`${dbUrl}/.json?shallow=true`, { method: 'GET' });
      if (res.status === 404) {
        return { ok: false, error: 'لم يتم تفعيل Realtime Database في هذا الرابط بعد' };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: 'قواعد الأمان (Rules) مغلقة — تأكد من تفعيل وضع الاختبار (Test Mode)' };
      }
      if (res.ok) {
        return { ok: true, status: res.status };
      }
      return { ok: false, error: `استجابة برمز ${res.status}` };
    } catch (e) {
      return { ok: false, error: 'تعذر الاتصال بقاعدة البيانات: ' + (e.message || 'فحص الشبكة') };
    }
  },

  /* جلب كل سجلات العائلة ودمجها */
  async pullState() {
    if (!this.isOn()) return;
    const c = this.getCfg();

    if (this.isFirebase()) {
      const dbUrl = this.getDbUrl();
      try {
        const r = await fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}/records.json`);
        if (!r.ok) throw new Error('Firebase pull error: ' + r.status);
        const data = await r.json();
        if (data && typeof data === 'object') {
          const records = Object.values(data).filter(item => item && item.collection && item.data);
          await this.applyRecords(records, false);
        }
        this.setOnline(true);
      } catch (e) {
        this.setOnline(false);
      }
      return;
    }

    // الوضع المحلي القديم
    try {
      const r = await fetch(`/sync/state?familyId=${encodeURIComponent(c.familyId)}&token=${encodeURIComponent(this.token())}`);
      if (!r.ok) throw new Error('state failed');
      const { records } = await r.json();
      await this.applyRecords(records || [], false);
      this.setOnline(true);
    } catch (e) {
      this.setOnline(false);
    }
  },

  /* الاتصال اللحظي عبر SSE */
  connect() {
    if (!this.isOn() || this.es) return;
    const c = this.getCfg();

    if (this.isFirebase()) {
      const dbUrl = this.getDbUrl();
      const sseUrl = `${dbUrl}/families/${encodeURIComponent(c.familyId)}/records.json`;
      try {
        this.es = new EventSource(sseUrl);
      } catch (e) {
        return this.scheduleRetry();
      }

      const onEventHandler = (ev) => this.handleFirebaseEvent(ev);
      this.es.addEventListener('put', onEventHandler);
      this.es.addEventListener('patch', onEventHandler);
      this.es.onmessage = onEventHandler;

      this.es.onopen = () => {
        this.setOnline(true);
        this.retryMs = 2500;
        this.flushQueue();
      };

      this.es.onerror = () => {
        this.setOnline(false);
        if (this.es) { this.es.close(); this.es = null; }
        this.scheduleRetry();
      };
      return;
    }

    // الوضع المحلي القديم
    const url = `/sync/events?familyId=${encodeURIComponent(c.familyId)}&token=${encodeURIComponent(this.token())}&sender=${this.deviceId}`;
    try { this.es = new EventSource(url); } catch { return this.scheduleRetry(); }
    this.es.onopen = () => { this.setOnline(true); this.retryMs = 2000; this.flushQueue(); };
    this.es.onmessage = async (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'records') {
          await this.applyRecords(msg.records, true);
        }
      } catch {}
    };
    this.es.onerror = () => {
      this.setOnline(false);
      if (this.es) { this.es.close(); this.es = null; }
      this.scheduleRetry();
    };
  },

  /* معالجة أحداث Firebase اللحظية */
  handleFirebaseEvent(ev) {
    try {
      if (!ev.data || ev.data === 'null') return;
      const parsed = JSON.parse(ev.data);
      if (!parsed) return;
      const { path, data } = parsed;
      if (!data) return;

      const records = [];
      if (path === '/' || path === '') {
        if (typeof data === 'object') {
          for (const k in data) {
            if (data[k] && data[k].collection && data[k].data) {
              records.push(data[k]);
            }
          }
        }
      } else if (data && data.collection && data.data) {
        records.push(data);
      }

      if (records.length) {
        // فلترة الرسائل الصادرة من نفس الجهاز لمنع التكرار
        const incoming = records.filter(r => r.senderId !== this.deviceId);
        if (incoming.length) {
          this.applyRecords(incoming, true);
        }
      }
    } catch (err) {
      console.warn('Firebase parse error:', err);
    }
  },

  scheduleRetry() {
    setTimeout(() => {
      if (this.isOn() && !this.es) {
        this.pullState().then(() => this.connect());
      }
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 1.5, 30000);
  },

  setOnline(v) {
    if (this.online !== v) {
      this.online = v;
      if (window.App?.session?.userId) {
        try { window.App.renderHeader(); } catch {}
      }
    }
  },

  /* نشر سجلات (تشفير E2E ثم إرسال أو وضع في الطابور) */
  async publish(collection, items) {
    if (!this.isOn() || !items?.length) return;
    const c = this.getCfg();
    const records = [];
    for (const it of items) {
      records.push({
        collection,
        id: it.id,
        updatedAt: Date.now(),
        data: await CryptoEngine.encryptData(it.obj, c.key + '::family_e2e'),
        senderId: this.deviceId
      });
    }
    this.sendOrQueue(records);
  },

  async sendOrQueue(records) {
    const c = this.getCfg();

    if (this.isFirebase()) {
      const dbUrl = this.getDbUrl();
      const patchData = {};
      for (const r of records) {
        const key = `${r.collection}__${r.id}`;
        patchData[key] = {
          collection: r.collection,
          id: r.id,
          data: r.data,
          updatedAt: r.updatedAt || Date.now(),
          senderId: this.deviceId
        };
      }

      try {
        const res = await fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}/records.json`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patchData)
        });
        if (!res.ok) throw new Error('Firebase write failed: ' + res.status);
        this.setOnline(true);
      } catch (e) {
        const q = this.getQueue();
        q.push(...records);
        localStorage.setItem('khaznaty_sync_queue', JSON.stringify(q.slice(-300)));
        this.setOnline(false);
      }
      return;
    }

    // الوضع المحلي القديم
    try {
      const r = await fetch('/sync/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ familyId: c.familyId, token: this.token(), senderId: this.deviceId, records })
      });
      if (!r.ok) throw new Error('publish failed');
      this.setOnline(true);
    } catch (e) {
      const q = this.getQueue();
      q.push(...records);
      localStorage.setItem('khaznaty_sync_queue', JSON.stringify(q.slice(-300)));
      this.setOnline(false);
    }
  },

  getQueue() {
    try { return JSON.parse(localStorage.getItem('khaznaty_sync_queue')) || []; } catch { return []; }
  },

  async flushQueue() {
    const q = this.getQueue();
    if (!q.length || !this.isOn()) return;
    localStorage.removeItem('khaznaty_sync_queue');
    await this.sendOrQueue(q);
  },

  /* فك تشفير السجلات الواردة وتسليمها للتطبيق */
  async applyRecords(records, isLive) {
    if (!records?.length) return;
    const c = this.getCfg();
    let applied = 0;
    for (const r of records) {
      try {
        const obj = await CryptoEngine.decryptData(r.data, c.key + '::family_e2e');
        if (window.App?.applySyncRecord) {
          const changed = window.App.applySyncRecord(r.collection, r.id, obj);
          if (changed) applied++;
        }
      } catch (e) { /* سجل بمفتاح مختلف — تجاهل */ }
    }
    if (applied > 0 && window.App?.onSyncApplied) {
      window.App.onSyncApplied(applied, isLive);
    }
  },

  /* نسخ سحابي احتياطي مشفر لمعالجة مسح الكوكيز أو تبديل الهاتف */
  async publishVault(userId, encryptedBlob) {
    if (!this.isOn() || !this.isFirebase()) return;
    const c = this.getCfg();
    const dbUrl = this.getDbUrl();
    try {
      await fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}/vaults/${encodeURIComponent(userId)}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updatedAt: Date.now(),
          cipher: encryptedBlob,
          senderId: this.deviceId
        })
      });
    } catch (e) {
      console.warn('Vault backup failed:', e);
    }
  }
};

window.SyncEngine = SyncEngine;

/* إعادة المحاولة تلقائياً عند عودة اتصال الجهاز */
window.addEventListener('online', () => {
  if (SyncEngine.isOn()) {
    SyncEngine.pullState().then(() => {
      SyncEngine.connect();
      SyncEngine.flushQueue();
    });
  }
});
