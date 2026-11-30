/* ============================================================
   محرك المزامنة الفورية — جهة التطبيق
   - يشفر كل سجل E2E بمفتاح العائلة قبل مغادرة الجهاز
   - يعمل Offline-First: يخزن محلياً دائماً، ويزامن فور توفر الاتصال
   - بث لحظي عبر SSE + طابور إعادة إرسال عند انقطاع النت
   ============================================================ */

const SyncEngine = {
  es: null,
  online: false,
  retryMs: 2000,

  deviceId: (() => {
    let d = localStorage.getItem('khaznaty_device');
    if (!d) { d = 'dev-' + Math.random().toString(36).slice(2, 12); localStorage.setItem('khaznaty_device', d); }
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

  /* إنشاء عائلة جديدة (المدير) — يولّد كود انضمام يُعطى للأفراد */
  createFamily() {
    const familyId = 'FAM' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const key = Array.from(crypto.getRandomValues(new Uint8Array(12)))
      .map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    this.saveCfg({ familyId, key, createdAt: new Date().toISOString() });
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

  /* جلب كل سجلات العائلة ودمجها */
  async pullState() {
    if (!this.isOn()) return;
    const c = this.getCfg();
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

  /* الاتصال اللحظي */
  connect() {
    if (!this.isOn() || this.es) return;
    const c = this.getCfg();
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

  scheduleRetry() {
    setTimeout(() => { if (this.isOn() && !this.es) { this.pullState().then(() => this.connect()); } }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 1.6, 30000);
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
        collection, id: it.id, updatedAt: Date.now(),
        data: await CryptoEngine.encryptData(it.obj, c.key + '::family_e2e')
      });
    }
    this.sendOrQueue(records);
  },

  async sendOrQueue(records) {
    const c = this.getCfg();
    try {
      const r = await fetch('/sync/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ familyId: c.familyId, token: this.token(), senderId: this.deviceId, records })
      });
      if (!r.ok) throw new Error('publish failed');
      this.setOnline(true);
    } catch (e) {
      // لا يوجد اتصال — احفظ في الطابور وسيُرسل تلقائياً عند عودة النت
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
  }
};

window.SyncEngine = SyncEngine;

/* إعادة المحاولة تلقائياً عند عودة اتصال الجهاز */
window.addEventListener('online', () => {
  if (SyncEngine.isOn()) { SyncEngine.pullState().then(() => { SyncEngine.connect(); SyncEngine.flushQueue(); }); }
});
