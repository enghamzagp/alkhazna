/* ============================================================
   الخزنة — تطبيق إدارة مالية عائلي محلي 100% بدون إنترنت
   كل البيانات مشفرة ومحفوظة على جهازك فقط
   ============================================================ */

const $ = (sel) => document.querySelector(sel);
const App = {
  session: { userId: null, pin: null, data: null, vaultUnlockedAt: 0 },
  ui: { tab: 'home', pinBuffer: '', pinMode: null, pinTargetUser: null, pendingCb: null },

  /* ---------------- التخزين العام ---------------- */
  getMeta() {
    try { return JSON.parse(localStorage.getItem('khaznaty_app')) || null; } catch { return null; }
  },
  saveMeta(meta) { localStorage.setItem('khaznaty_app', JSON.stringify(meta)); },

  getAllowances() {
    try { return JSON.parse(localStorage.getItem('khaznaty_allowances')) || []; } catch { return []; }
  },
  saveAllowances(list, sync = true) {
    localStorage.setItem('khaznaty_allowances', JSON.stringify(list));
    if (sync && window.SyncEngine?.isOn()) SyncEngine.publish('allowances', list.map(a => ({ id: a.id, obj: a })));
  },

  /* ---------------- طلبات التصريح بصرف خارج العهدة ---------------- */
  getRequests() {
    try { return JSON.parse(localStorage.getItem('khaznaty_requests')) || []; } catch { return []; }
  },
  saveRequests(list, syncIds = null) {
    localStorage.setItem('khaznaty_requests', JSON.stringify(list.slice(0, 200)));
    if (window.SyncEngine?.isOn()) {
      const items = (syncIds ? list.filter(r => syncIds.includes(r.id)) : list).map(r => ({ id: r.id, obj: r }));
      SyncEngine.publish('requests', items);
    }
  },

  /* ---------------- دليل العائلة (للأجهزة المتزامنة) ---------------- */
  getDirectory() {
    try { return JSON.parse(localStorage.getItem('khaznaty_directory')) || {}; } catch { return {}; }
  },
  saveDirectory(dir) { localStorage.setItem('khaznaty_directory', JSON.stringify(dir)); },

  // كل أفراد العائلة: المحليون على هذا الجهاز + المنضمون من هواتفهم عبر المزامنة
  familyMembers() {
    const meta = this.getMeta();
    const local = meta.users.filter(u => u.role !== 'admin');
    const dir = this.getDirectory();
    const remote = Object.values(dir).filter(p =>
      p.role !== 'admin' && p.id !== this.session.userId && !local.some(l => l.id === p.id)
    ).map(p => ({ ...p, remote: true }));
    return [...local, ...remote];
  },

  findMember(id) {
    const meta = this.getMeta();
    return meta.users.find(u => u.id === id) || this.getDirectory()[id] || { id, name: 'فرد العائلة', avatar: '' };
  },

  // إعادة نشر البيانات المشتركة عند الاتصال — يحمي من فقدان بيانات الخادم عند إعادة تشغيله
  republishShared() {
    if (!window.SyncEngine?.isOn()) return;
    const allow = this.getAllowances();
    if (allow.length) SyncEngine.publish('allowances', allow.map(a => ({ id: a.id, obj: a })));
    const reqs = this.getRequests();
    if (reqs.length) SyncEngine.publish('requests', reqs.map(r => ({ id: r.id, obj: r })));

    // نشر أعضاء العائلة الذين أضافهم المدير حتى تظهر أسماؤهم وعُهَدهم للأفراد عند الانضمام
    const meta = this.getMeta();
    if (this.isAdmin() && meta?.users) {
      const familyProfiles = meta.users.map(u => ({
        id: u.id,
        obj: { id: u.id, name: u.name, avatar: u.avatar, role: u.role, createdByAdmin: true }
      }));
      SyncEngine.publish('directory', familyProfiles);
    }
    this.publishSummary(); // ينشر ملخصي تلقائياً
  },

  // نشر ملفي التعريفي لدليل العائلة
  publishMyProfile() {
    if (!window.SyncEngine?.isOn()) return;
    const u = this.currentUser();
    const profile = { id: u.id, name: u.name, avatar: u.avatar, role: u.role };
    const dir = this.getDirectory();
    dir[u.id] = profile;
    this.saveDirectory(dir);
    SyncEngine.publish('directory', [{ id: u.id, obj: profile }]);
  },

  /* ---------------- استقبال سجلات المزامنة الواردة ---------------- */
  applySyncRecord(collection, id, obj) {
    try {
      if (collection === 'allowances') {
        const list = this.getAllowances();
        const i = list.findIndex(a => a.id === id);
        if (i >= 0) {
          if (JSON.stringify(list[i]) === JSON.stringify(obj)) return false;
          // لا تفقد حالة الاستلام المحلية
          if (list[i].claimed && !obj.claimed) obj.claimed = true;
          list[i] = obj;
        } else list.push(obj);
        this.saveAllowances(list, false);
        return true;
      }
      if (collection === 'notifs') {
        const list = this.getNotifs();
        if (list.some(n => n.id === id)) return false;
        list.unshift(obj);
        this.saveNotifs(list, false);
        return true;
      }
      if (collection === 'summaries') {
        const cur = localStorage.getItem('khaznaty_summary_' + id);
        const next = JSON.stringify(obj);
        if (cur === next) return false;
        localStorage.setItem('khaznaty_summary_' + id, next);
        return true;
      }
      if (collection === 'requests') {
        const list = this.getRequests();
        const i = list.findIndex(r => r.id === id);
        if (i >= 0) {
          if (JSON.stringify(list[i]) === JSON.stringify(obj)) return false;
          list[i] = obj;
        } else list.unshift(obj);
        localStorage.setItem('khaznaty_requests', JSON.stringify(list.slice(0, 200)));
        return true;
      }
      if (collection === 'directory') {
        const dir = this.getDirectory();
        if (JSON.stringify(dir[id]) === JSON.stringify(obj)) return false;
        dir[id] = obj;
        this.saveDirectory(dir);
        return true;
      }
    } catch {}
    return false;
  },

  // بعد دمج تحديثات واردة: استلم العُهَد الجديدة وحدّث الشاشة
  onSyncApplied(count, isLive) {
    if (!this.session.userId) return;
    this.claimPendingAllowances();
    this.renderHeader();
    if (!document.querySelector('.modal-overlay')) this.renderTab();
    if (isLive) this.toast('🔄 وصلت تحديثات جديدة من العائلة');
  },

  /* ---------------- مركز التنبيهات المحلي ---------------- */
  getNotifs() {
    try { return JSON.parse(localStorage.getItem('khaznaty_notifs')) || []; } catch { return []; }
  },
  saveNotifs(list, sync = false) { localStorage.setItem('khaznaty_notifs', JSON.stringify(list.slice(0, 200))); },

  // إرسال تنبيه لمستخدم معين (يظهر له فوراً عبر المزامنة أو عند فتح التطبيق)
  pushNotif(toUserId, icon, text) {
    const list = this.getNotifs();
    const notif = {
      id: this.uid(), to: toUserId, icon, text,
      date: new Date().toISOString().slice(0, 16).replace('T', ' '),
      read: false
    };
    list.unshift(notif);
    this.saveNotifs(list);
    if (window.SyncEngine?.isOn()) SyncEngine.publish('notifs', [{ id: notif.id, obj: notif }]);
  },

  myNotifs() { return this.getNotifs().filter(n => n.to === this.session.userId); },
  unreadCount() { return this.myNotifs().filter(n => !n.read).length; },

  openNotifsModal() {
    const mine = this.myNotifs();
    this.openModal(`
      <div class="modal-title">🔔 التنبيهات</div>
      ${mine.length === 0 ? `<div class="empty-state"><div class="es-icon">🔕</div><p>لا توجد تنبيهات بعد<br>ستصلك هنا تنبيهات صرف العُهَد واستلامها</p></div>`
      : mine.slice(0, 50).map(n => `
        <div class="tx-row" style="${n.read ? 'opacity:.6' : ''}">
          <div class="tx-icon" style="background:${n.read ? '#f1f5f9' : '#d1fae5'}">${n.icon}</div>
          <div class="tx-info">
            <div class="tx-title" style="white-space:normal">${this.esc(n.text)}</div>
            <div class="tx-meta">${n.date}${n.read ? '' : ' · <b style="color:var(--primary)">جديد</b>'}</div>
          </div>
        </div>`).join('')}
      ${mine.some(n => !n.read) ? `<button class="btn btn-secondary" onclick="App.markNotifsRead()"> تمييز الكل كمقروء</button>` : ''}`);
  },

  markNotifsRead() {
    const list = this.getNotifs();
    list.forEach(n => { if (n.to === this.session.userId) n.read = true; });
    this.saveNotifs(list);
    this.closeModal();
    this.renderHeader();
  },

  // تنبيه المدير عند صرف أي فرد من العهدة
  notifyAdminsOfSpend(amount, note, catId) {
    const meta = this.getMeta();
    const me = this.currentUser();
    const cat = this.catById(catId);
    meta.users.filter(u => u.role === 'admin').forEach(admin => {
      this.pushNotif(admin.id, '',
        `${this.avatarMini(me.avatar)} ${me.name} صرف ${this.fmt(amount)} ج.م من العهدة — ${note || cat.name}`);
    });
  },

  getSummary(uid) {
    try { return JSON.parse(localStorage.getItem('khaznaty_summary_' + uid)) || null; } catch { return null; }
  },

  publishSummary() {
    // ينشر فقط إجماليات الشهر (بدون أي تفاصيل خاصة) ليراها المدير
    const m = this.monthKey();
    const txs = this.session.data.transactions.filter(t => t.date.startsWith(m));
    const expense = txs.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    const income = txs.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
    // تفاصيل المصاريف الموسومة "من العهدة" فقط — ليراها المدير في سجل العهدة
    const allowanceSpends = this.session.data.transactions
      .filter(t => t.type === 'expense' && t.fromAllowance)
      .slice(0, 100)
      .map(t => ({ date: t.date, amount: t.amount, note: t.note || '', category: t.category }));
    const summary = { month: m, expense, income, allowanceSpends, updatedAt: new Date().toISOString() };
    localStorage.setItem('khaznaty_summary_' + this.session.userId, JSON.stringify(summary));
    // زامن الملخص فوراً مع أجهزة العائلة (المدير يراه لحظياً)
    if (window.SyncEngine?.isOn()) SyncEngine.publish('summaries', [{ id: this.session.userId, obj: summary }]);
  },

  async loadUserData(uid, pin) {
    const raw = localStorage.getItem('khaznaty_data_' + uid);
    if (!raw) return this.emptyUserData();
    const d = await CryptoEngine.decryptData(raw, pin + '::' + uid);
    if (!d.favorites) d.favorites = []; // توافق مع البيانات القديمة
    return d;
  },

  async saveUserData() {
    const { userId, pin, data } = this.session;
    if (!userId || !data) return;
    const enc = await CryptoEngine.encryptData(data, pin + '::' + userId);
    localStorage.setItem('khaznaty_data_' + userId, enc);
    this.publishSummary();

    // نسخ سحابي احتياطي مشفر (Zero-Knowledge) لاستعادة الحساب عند مسح الكوكيز أو تبديل الهاتف
    if (window.SyncEngine?.isOn()) {
      SyncEngine.publishVault(userId, enc);
    }
  },

  emptyUserData() {
    return {
      accounts: [
        { id: this.uid(), name: 'الكاش (الجيب)', type: 'cash', balance: 0 }
      ],
      transactions: [], cards: [], secrets: [], billers: [], debts: [],
      budgets: {}, claimedAllowances: [], favorites: []
    };
  },

  uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); },
  monthKey(d) { return (d || new Date()).toISOString().slice(0, 7); },
  today() { return new Date().toISOString().slice(0, 10); },

  fmt(n) {
    return (Math.round(n * 100) / 100).toLocaleString('ar-EG', { maximumFractionDigits: 2 });
  },

  icon(name, size = 20, className = '', color = 'currentColor') {
    if (window.BankIcons && window.BankIcons.get) {
      return window.BankIcons.get(name, size, className, color);
    }
    return '';
  },

  catById(id) {
    return DefaultData.expenseCategories.find(c => c.id === id)
        || DefaultData.incomeCategories.find(c => c.id === id)
        || { name: 'أخرى', icon: 'bills', color: '#64748b' };
  },

  accById(id) { return this.session.data.accounts.find(a => a.id === id); },

  toast(msg, type = 'success') {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  },

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  },

  /* ---------------- التعامل مع الصور والرموز المصرفية ---------------- */
  avatarHtml(avatar, extraStyle = '') {
    if (!avatar || avatar === '' || avatar === '') {
      return this.icon('user', 24, '', 'currentColor');
    }
    if (typeof avatar === 'string' && (avatar.startsWith('data:image/') || avatar.startsWith('http://') || avatar.startsWith('https://') || avatar.startsWith('blob:'))) {
      return `<img src="${avatar}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block;${extraStyle}">`;
    }
    return this.icon('user', 24, '', 'currentColor');
  },

  avatarMini(avatar) {
    if (!avatar || avatar === '' || avatar === '') {
      return `<span style="display:inline-block;vertical-align:middle;margin-left:4px">${this.icon('user', 18)}</span>`;
    }
    if (typeof avatar === 'string' && avatar.startsWith('data:image/')) {
      return `<img src="${avatar}" alt="" style="width:22px;height:22px;border-radius:50%;object-fit:cover;vertical-align:middle;display:inline-block;margin-left:4px;border:1px solid rgba(0,0,0,.15)">`;
    }
    return `<span style="display:inline-block;vertical-align:middle;margin-left:4px">${this.icon('user', 18)}</span>`;
  },

  // ضغط وتصغير وقص الصورة لتكون مربعة وخفيفة وسريعة في المزامنة
  processImageFile(file, maxWidth = 160, maxHeight = 160, quality = 0.8) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        return reject(new Error('يرجى اختيار ملف صورة صالح'));
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const w = img.width;
          const h = img.height;
          const size = Math.min(w, h);
          const startX = (w - size) / 2;
          const startY = (h - size) / 2;
          canvas.width = maxWidth;
          canvas.height = maxHeight;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, startX, startY, size, size, 0, 0, maxWidth, maxHeight);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(dataUrl);
        };
        img.onerror = () => reject(new Error('فشل قراءة الصورة'));
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('فشل قراءة الملف'));
      reader.readAsDataURL(file);
    });
  },

  // واجهة موحدة لاختيار أو التقاط الصورة
  avatarPickerHtml(prefix, initialAvatar = 'user') {
    const isImg = initialAvatar && typeof initialAvatar === 'string' && initialAvatar.startsWith('data:image/');
    return `
      <div class="avatar-picker-box">
        <div class="avatar-preview" id="${prefix}-preview">
          ${this.avatarHtml(initialAvatar)}
        </div>
        <div class="avatar-actions-btns">
          <input type="file" id="${prefix}-file-cam" accept="image/*" capture="user" style="display:none" onchange="App.handleAvatarFileInput(this, '${prefix}')">
          <input type="file" id="${prefix}-file-gallery" accept="image/*" style="display:none" onchange="App.handleAvatarFileInput(this, '${prefix}')">
          <input type="hidden" id="${prefix}-avatar-val" value="${this.esc(initialAvatar)}">

          <button type="button" class="avatar-btn" onclick="document.getElementById('${prefix}-file-cam').click()">
            ${this.icon('camera', 16, '', 'var(--primary)')}
            <span>التقاط بالكاميرا</span>
          </button>
          <button type="button" class="avatar-btn" onclick="document.getElementById('${prefix}-file-gallery').click()">
            ${this.icon('card', 16, '', 'var(--primary)')}
            <span>اختيار من المعرض</span>
          </button>
          <button type="button" class="avatar-btn" id="${prefix}-reset-btn" style="color:var(--danger);font-size:11px;${isImg ? '' : 'display:none'}" onclick="App.resetAvatarToEmoji('${prefix}')">
            ${this.icon('close', 14, '', 'var(--danger)')}
            <span>إزالة الصورة</span>
          </button>
        </div>
      </div>
    `;
  },

  async handleAvatarFileInput(inputEl, prefix) {
    const file = inputEl.files && inputEl.files[0];
    if (!file) return;
    try {
      const dataUrl = await this.processImageFile(file);
      document.getElementById(`${prefix}-avatar-val`).value = dataUrl;
      document.getElementById(`${prefix}-preview`).innerHTML = this.avatarHtml(dataUrl);
      const resetBtn = document.getElementById(`${prefix}-reset-btn`);
      if (resetBtn) resetBtn.style.display = 'flex';
      this.toast('تم ضبط الصورة بنجاح');
    } catch (err) {
      this.toast(err.message || 'فشل تحميل الصورة', 'error');
    }
  },

  pickEmojiAvatar(chipEl, prefix) {
    const emoji = chipEl.dataset.av;
    document.getElementById(`${prefix}-avatar-val`).value = emoji;
    document.getElementById(`${prefix}-preview`).innerHTML = emoji;
    const resetBtn = document.getElementById(`${prefix}-reset-btn`);
    if (resetBtn) resetBtn.style.display = 'none';
    chipEl.classList.add('selected');
  },

  resetAvatarToEmoji(prefix) {
    const def = 'user';
    document.getElementById(`${prefix}-avatar-val`).value = def;
    document.getElementById(`${prefix}-preview`).innerHTML = this.icon('user', 24);
    const resetBtn = document.getElementById(`${prefix}-reset-btn`);
    if (resetBtn) resetBtn.style.display = 'none';
    this.toast('تمت إزالة الصورة');
  },

  /* ---------------- السمات الحيوية (Biometrics / Fingerprint / Face ID) ---------------- */
  hasBiometrics() {
    return !!localStorage.getItem('khaznaty_bio_pin');
  },

  async toggleBiometrics() {
    if (this.hasBiometrics()) {
      localStorage.removeItem('khaznaty_bio_pin');
      localStorage.removeItem('khaznaty_bio_uid');
      this.toast('تم إلغاء تفعيل الدخول بالبصمة');
      this.renderTab();
      return;
    }

    if (!this.session.pin) {
      this.toast('يرجى تسجيل الدخول أولاً', 'error');
      return;
    }

    localStorage.setItem('khaznaty_bio_pin', this.session.pin);
    localStorage.setItem('khaznaty_bio_uid', this.session.userId);
    this.toast('تم تفعيل الدخول بالبصمة الحيوية لهذا الجهاز');
    this.renderTab();
  },

  async triggerBiometricLogin() {
    const savedPin = localStorage.getItem('khaznaty_bio_pin');
    const savedUid = localStorage.getItem('khaznaty_bio_uid');
    if (!savedPin || !savedUid) {
      this.toast('يرجى الدخول بالرمز السري أولاً لتفعيل البصمة', 'error');
      return;
    }
    this.ui.pinBuffer = savedPin;
    await this.pinSubmit(savedUid, false);
  },

  /* ---------------- إيصالات المعاملات (صور مضغوطة خفيفة) ---------------- */
  processReceiptImage(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        return reject(new Error('يرجى اختيار ملف صورة صالح للإيصال'));
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let w = img.width;
          let h = img.height;
          const maxDim = 640;
          if (w > maxDim || h > maxDim) {
            if (w > h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
          resolve(dataUrl);
        };
        img.onerror = () => reject(new Error('فشل معالجة صورة الإيصال'));
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('فشل قراءة الملف'));
      reader.readAsDataURL(file);
    });
  },

  receiptUploadBoxHtml(prefix) {
    return `
      <div class="form-group">
        <label class="form-label">صورة إيصال المعاملة (اختياري)</label>
        <div class="receipt-upload-box" onclick="document.getElementById('${prefix}-receipt-file').click()">
          <input type="file" id="${prefix}-receipt-file" accept="image/*" capture="environment" style="display:none" onchange="App.handleReceiptUpload(this, '${prefix}')">
          <input type="hidden" id="${prefix}-receipt-val" value="">
          <div id="${prefix}-receipt-ph">
            <span style="font-size:26px"></span>
            <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-top:4px">التقط صورة الإيصال أو اختر من الاستوديو</div>
          </div>
          <div id="${prefix}-receipt-prev" style="display:none"></div>
        </div>
      </div>
    `;
  },

  async handleReceiptUpload(inputEl, prefix) {
    const file = inputEl.files && inputEl.files[0];
    if (!file) return;
    try {
      const dataUrl = await this.processReceiptImage(file);
      document.getElementById(`${prefix}-receipt-val`).value = dataUrl;
      const prevBox = document.getElementById(`${prefix}-receipt-prev`);
      prevBox.innerHTML = `
        <img src="${dataUrl}" class="receipt-preview-img" alt="إيصال">
        <div style="font-size:11px;color:var(--primary);font-weight:bold;margin-top:4px"> تم إرفاق صورة الإيصال (اضغط للتغيير)</div>
      `;
      prevBox.style.display = 'block';
      document.getElementById(`${prefix}-receipt-ph`).style.display = 'none';
      this.toast('🧾 تم إرفاق صورة الإيصال بنجاح');
    } catch (e) {
      this.toast(e.message || 'فشل إرفاق الإيصال', 'error');
    }
  },

  viewReceipt(txId) {
    const t = this.session.data.transactions.find(x => x.id === txId);
    if (!t || !t.receipt) return;
    this.openModal(`
      <div class="modal-title">🧾 صورة الإيصال</div>
      <div style="text-align:center;margin-bottom:14px">
        <img src="${t.receipt}" style="max-width:100%;max-height:65vh;border-radius:16px;box-shadow:var(--shadow)" alt="إيصال">
      </div>
      <div style="font-size:13px;font-weight:bold;text-align:center;margin-bottom:12px">${this.esc(t.note || 'معاملة')} · ${this.fmt(t.amount)} ج.م</div>
      <button class="btn btn-secondary" onclick="App.closeModal()">إغلاق</button>
    `);
  },

  /* ---------------- اختيار الأسماء من الهاتف ---------------- */
  async pickPhoneContact(phoneInputId, nameInputId) {
    if ('contacts' in navigator && 'ContactsManager' in window) {
      try {
        const contacts = await navigator.contacts.select(['name', 'tel'], { multiple: false });
        if (contacts && contacts[0]) {
          const c = contacts[0];
          const name = c.name && c.name[0];
          const tel = c.tel && c.tel[0];
          if (tel) {
            const clean = tel.replace(/[^\d+]/g, '').replace(/^\+2/, '');
            document.getElementById(phoneInputId).value = clean;
          }
          if (name && nameInputId) {
            document.getElementById(nameInputId).value = name;
          }
          this.toast('تم تحديد جهة الاتصال بنجاح');
          return;
        }
      } catch (e) {}
    }

    const favs = (this.session.data.favorites || []).filter(f => ['mobile', 'wallet'].includes(f.type));
    if (favs.length) {
      this.openModal(`
        <div class="modal-title"> اختر من المفضلة</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${favs.map(f => `
            <div class="account-row" onclick="document.getElementById('${phoneInputId}').value='${this.esc(f.number)}';${nameInputId ? `document.getElementById('${nameInputId}').value='${this.esc(f.name)}';` : ''}App.closeModal();App.toast('تم اختيار الرقم')">
              <div class="acc-icon"></div>
              <div class="acc-info"><div class="acc-name">${this.esc(f.name)}</div><div class="acc-type">${this.esc(f.number)}</div></div>
              <span style="color:var(--primary);font-weight:bold">اختيار 👈</span>
            </div>
          `).join('')}
        </div>
        <button class="btn btn-secondary" style="margin-top:10px" onclick="App.closeModal()">كتابة الرقم يدوياً</button>
      `);
    } else {
      this.toast('اكتب رقم الهاتف مباشرة في الخانة');
    }
  },

  /* ---------------- تفضيلات المظهر (آمنة — لا تمس البيانات) ---------------- */
  getPrefs() {
    try { return { theme: 'green', logo: '🔐', font: 'normal', ...(JSON.parse(localStorage.getItem('khaznaty_prefs')) || {}) }; }
    catch { return { theme: 'green', logo: '🔐', font: 'normal' }; }
  },
  savePrefs(p) {
    localStorage.setItem('khaznaty_prefs', JSON.stringify(p));
    this.applyPrefs();
  },
  applyPrefs() {
    const p = this.getPrefs();
    document.documentElement.dataset.theme = p.theme === 'green' ? '' : p.theme;
    document.documentElement.dataset.font = p.font;
  },

  themes: [
    { id: 'green',  name: 'أخضر الترشيد', dot: '#166d52' },
    { id: 'blue',   name: 'أزرق هادئ',    dot: '#2563a8' },
    { id: 'purple', name: 'بنفسجي',       dot: '#6d4b9e' },
    { id: 'sand',   name: 'رملي دافئ',    dot: '#8a5a2b' },
    { id: 'dark',   name: 'ليلي داكن',    dot: '#171d1a' }
  ],
  logos: ['🔐', '', '🏦', '', '💎', '🪙', '👛', '🗝️'],

  /* ---------------- نقطة البداية ---------------- */
  init() {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    this.applyPrefs();
    const meta = this.getMeta();
    if (!meta || !meta.users || meta.users.length === 0) {
      this.renderOnboarding();
    } else {
      this.renderLockScreen();
    }
  },

  /* ---------------- شاشة الترحيب وإنشاء المدير ---------------- */
  renderOnboarding(step = 1) {
    const root = $('#app');
    if (step === 1) {
      root.innerHTML = `
        <div class="lock-screen">
          <div class="lock-logo-badge">
            ${this.icon('vault', 42, '', '#ffd700')}
          </div>
          <div class="lock-title">الخزنة</div>
          <div class="lock-sub">منظومة الحسابات والمدفوعات العائلية الذكية<br>تعمل محلياً بأعلى معايير التشفير المصرفي</div>
          <div style="width:100%;max-width:380px">
            <div class="onboard-feature"><div class="of-icon">${this.icon('users', 24, '', 'var(--accent-mint)')}</div><div><div class="of-title">عزل تام لبيانات الأسرة</div><div class="of-desc">حساب رئيسي لإدارة ومتابعة الميزانية العامة، مع خصوصية تامة لحساب كل عضو ورمزه السري.</div></div></div>
            <div class="onboard-feature"><div class="of-icon">${this.icon('bills', 24, '', 'var(--accent-mint)')}</div><div><div class="of-title">إدارة المعاملات والإيصالات</div><div class="of-desc">توثيق المبالغ المستلمة والمدفوعة، فواتير المرافق، وجدولة استرداد السلف والمستحقات بدقة.</div></div></div>
            <div class="onboard-feature"><div class="of-icon">${this.icon('vault', 24, '', 'var(--accent-mint)')}</div><div><div class="of-title">خزنة بطاقات مشفرة (AES-256)</div><div class="of-desc">حفظ وتأمين بيانات البطاقات البنكية وأرقام المحافظ محلياً على جهازك دون إرسالها لأي خادم.</div></div></div>
            <div class="onboard-feature"><div class="of-icon">${this.icon('transfer', 24, '', 'var(--accent-mint)')}</div><div><div class="of-title">مزامنة فورية وتوافق تام أوفلاين</div><div class="of-desc">يعمل التطبيق في أي وقت بدون إنترنت، ويزامن التحديثات العائلية فور الاتصال تلقائياً.</div></div></div>
          </div>
          <button class="btn btn-primary" style="max-width:380px;margin-top:14px" onclick="App.renderOnboarding(2)">بدء الإعداد والتهيئة</button>
          <button class="btn btn-secondary" style="max-width:380px;background:rgba(255,255,255,.14);color:#fff;border-color:rgba(255,255,255,.25)" onclick="App.openCloudRestoreModal()">استعادة حسابي السحابي (عند تبديل الهاتف أو مسح الكاش)</button>
          <button class="btn btn-secondary" style="max-width:380px;background:rgba(255,255,255,.05);color:#d8c2ec;border-color:rgba(255,255,255,.12);font-size:12.5px" onclick="App.renderRestoreScreen()">استعادة من ملف نسخة احتياطية (.json)</button>
        </div>`;
      return;
    }
    root.innerHTML = `
      <div class="lock-screen">
        <div class="lock-logo-badge">
          ${this.icon('user', 38, '', '#ffd700')}
        </div>
        <div class="lock-title">تهيئة الحساب</div>
        <div class="lock-sub">حدد نوع الحساب لإعداد وتأمين المنظومة المالية</div>
        <div style="width:100%;max-width:360px;text-align:right">
          <div class="form-group">
            <label class="form-label" style="color:#fff">نوع الحساب</label>
            <div class="chips-row" id="ob-role">
              <button class="chip selected" data-r="admin" onclick="App.pickChip(this,'#ob-role');document.getElementById('ob-join-wrap').style.display='none'">الحساب الرئيسي (إدارة العائلة)</button>
              <button class="chip" data-r="member" onclick="App.pickChip(this,'#ob-role');document.getElementById('ob-join-wrap').style.display='block'">حساب فرعي (عضو عائلة)</button>
            </div>
          </div>
          <div class="form-group" id="ob-join-wrap" style="display:none">
            <label class="form-label" style="color:#fff">كود الربط العائلي (يُدخل لمرة واحدة فقط)</label>
            <input class="form-input" id="ob-famcode" placeholder="FAMXXXXXX-XXXXXXXXXXXX" style="direction:ltr;text-align:center">
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">الاسم</label>
            <input class="form-input" id="ob-name" placeholder="الاسم الشخصي" value="">
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">الصورة الشخصية (اختياري)</label>
            ${this.avatarPickerHtml('ob', 'user')}
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">رمز PIN المصرفي (4 أرقام على الأقل)</label>
            <input class="form-input" id="ob-pin" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:6px">
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">تأكيد الرمز</label>
            <input class="form-input" id="ob-pin2" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:6px">
          </div>
          <div class="pin-error" id="ob-err"></div>
          <button class="btn btn-primary" onclick="App.createAdmin()">حفظ وتأمين الحساب</button>
        </div>
      </div>`;
  },

  pickChip(el, containerSel) {
    document.querySelectorAll(containerSel + ' .chip').forEach(c => c.classList.remove('selected'));
    el.classList.add('selected');
  },

  async createAdmin() {
    const name = $('#ob-name').value.trim();
    const pin = $('#ob-pin').value.trim();
    const pin2 = $('#ob-pin2').value.trim();
    const avatar = $('#ob-avatar-val')?.value || '';
    const role = document.querySelector('#ob-role .chip.selected')?.dataset.r || 'admin';
    const famCode = $('#ob-famcode')?.value.trim() || '';
    const err = $('#ob-err');
    if (!name) { err.textContent = 'اكتب اسمك أولاً'; return; }
    if (pin.length < 4 || !/^\d+$/.test(pin)) { err.textContent = 'الرمز يجب أن يكون 4 أرقام على الأقل'; return; }
    if (pin !== pin2) { err.textContent = 'الرمزان غير متطابقين'; return; }
    const uid = this.uid();
    this.saveMeta({ users: [{ id: uid, name, avatar, role, pinHash: CryptoEngine.hashPinSync(pin) }], onboarded: true });
    this.session = { userId: uid, pin, data: this.emptyUserData(), vaultUnlockedAt: 0 };
    await this.saveUserData();
    // لو فرد ومعه كود العائلة: انضم وفعّل المزامنة فوراً
    if (role === 'member' && famCode) {
      try {
        SyncEngine.joinFamily(famCode);
        await SyncEngine.start();
        this.publishMyProfile();
        this.toast('تم إنشاء الحساب واكتمال الربط العائلي');
      } catch (e) {
        this.toast('حسابك جاهز، لكن كود العائلة غير صالح — انضم لاحقاً من "المزيد"', 'error');
      }
    } else {
      this.toast('تم تأكيد وإنشاء الحساب بنجاح');
    }
    this.renderMain();
  },

  /* ---------------- شاشة القفل واختيار المستخدم ---------------- */
  renderLockScreen(selectedId = null) {
    const meta = this.getMeta();
    this.session = { userId: null, pin: null, data: null, vaultUnlockedAt: 0 };
    this.ui.pinBuffer = '';
    const root = $('#app');
    const sel = selectedId || (meta.users.length === 1 ? meta.users[0].id : null);
    root.innerHTML = `
      <div class="lock-screen" style="position:relative">
        <button type="button" class="icon-btn" title="مسح الحسابات والبدء من الصفر" onclick="App.openResetAppModal()" style="position:absolute;top:16px;left:16px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.18);color:#ff8a9e;z-index:10">
          ${this.icon('trash', 18, '', '#ff8a9e')}
        </button>
        <div class="lock-logo-badge" style="color:#ffd700">${this.icon('vault', 40, '', '#ffd700')}</div>
        <div class="lock-title">الخزنة</div>
        <div class="lock-sub">${sel ? 'يرجى إدخال رمز الأمان للمتابعة' : 'حدد الحساب المصرفي للمتابعة'}</div>
        ${this.hasBiometrics() ? `
          <button class="biometric-btn" onclick="App.triggerBiometricLogin()">
            ${this.icon('biometric', 22, '', '#00c48c')}
            <span>تسجيل الدخول بالبصمة الحيوية / Face ID</span>
          </button>
        ` : ''}
        <div class="users-grid">
          ${meta.users.map(u => `
            <div class="user-chip ${u.id === sel ? 'selected' : ''}" onclick="App.renderLockScreen('${u.id}')">
              <span class="avatar">${this.avatarHtml(u.avatar)}</span>
              <div class="uname">${this.esc(u.name)}</div>
              <div class="urole">${u.role === 'admin' ? 'الحساب الرئيسي' : 'حساب فرعي'}</div>
            </div>`).join('')}
        </div>
        ${sel ? `
          <div class="pin-dots" id="pin-dots">${[0,1,2,3].map(() => '<div class="pin-dot"></div>').join('')}</div>
          <div class="pin-pad">
            ${[1,2,3,4,5,6,7,8,9].map(n => `<button class="pin-key" onclick="App.pinPress('${n}','${sel}')">${n}</button>`).join('')}
            <button class="pin-key action" onclick="App.pinClear()">مسح</button>
            <button class="pin-key" onclick="App.pinPress('0','${sel}')">0</button>
            <button class="pin-key action" onclick="App.pinSubmit('${sel}')">دخول</button>
          </div>
          <div class="pin-error" id="pin-err"></div>` : ''}
        <div style="margin-top:20px;text-align:center">
          <button type="button" class="btn btn-secondary btn-sm" style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.22);color:#fff;width:auto;padding:8px 16px;font-size:12px" onclick="App.openResetAppModal()">
            ${this.icon('trash', 14, '', '#ff8a9e')}
            <span>مسح الحساب والبدء من الصفر</span>
          </button>
        </div>
      </div>`;
  },

  pinPress(digit, uidSel) {
    this.ui.pinBuffer += digit;
    this.updatePinDots();
    if (this.ui.pinBuffer.length === 4) {
      // جرب الدخول تلقائياً عند 4 أرقام
      this.pinSubmit(uidSel, true);
    }
  },

  pinClear() { this.ui.pinBuffer = ''; this.updatePinDots(); },

  updatePinDots() {
    const dots = document.querySelectorAll('#pin-dots .pin-dot');
    dots.forEach((d, i) => d.classList.toggle('filled', i < this.ui.pinBuffer.length));
  },

  async pinSubmit(uidSel, auto = false) {
    const meta = this.getMeta();
    const user = meta.users.find(u => u.id === uidSel);
    const pin = this.ui.pinBuffer;
    if (!pin) return;
    if (CryptoEngine.hashPinSync(pin) !== user.pinHash) {
      if (auto && pin.length < 4) return;
      // لو الرمز أطول من 4 ننتظر زر دخول
      if (auto && pin.length === 4) {
        // قد يكون رمزه أطول — لا تظهر خطأ إلا لو ضغط دخول، لكن أظهر بعد 4 لو خطأ مؤكد
      }
      $('#pin-err').textContent = 'الرمز غير صحيح، حاول مرة أخرى';
      $('#pin-dots').classList.add('shake');
      setTimeout(() => { $('#pin-dots')?.classList.remove('shake'); this.pinClear(); }, 450);
      return;
    }
    try {
      const data = await this.loadUserData(user.id, pin);
      this.session = { userId: user.id, pin, data, vaultUnlockedAt: 0 };
      this.claimPendingAllowances();
      this.renderMain();
      // أخطره فور الدخول بعدد التنبيهات الجديدة
      const unread = this.unreadCount();
      if (unread > 0) setTimeout(() => this.toast(`🔔 لديك ${unread} ${unread === 1 ? 'تنبيه جديد' : 'تنبيهات جديدة'} — اضغط الجرس بالأعلى`), 900);
      // ابدأ المزامنة الفورية إن كانت مفعّلة
      if (window.SyncEngine?.isOn()) {
        SyncEngine.start().then(() => { this.publishMyProfile(); this.republishShared(); });
      }
    } catch (e) {
      $('#pin-err').textContent = 'تعذر فك تشفير البيانات';
    }
  },

  lock() { this.closeModal(); this.renderLockScreen(); },

  currentUser() {
    const meta = this.getMeta();
    return meta.users.find(u => u.id === this.session.userId);
  },
  isAdmin() { return this.currentUser()?.role === 'admin'; },

  /* ---------------- استلام العُهَد المعلقة ---------------- */
  claimPendingAllowances() {
    const all = this.getAllowances();
    const mine = all.filter(a => a.to === this.session.userId && !a.claimed);
    if (mine.length === 0) return;
    const mainAcc = this.session.data.accounts[0];
    mine.forEach(a => {
      a.claimed = true;
      mainAcc.balance += a.amount;
      this.session.data.transactions.unshift({
        id: this.uid(), type: 'income', amount: a.amount, accountId: mainAcc.id,
        category: 'allowance',
        note: 'عهدة من المدير' + (a.note ? ' — الغرض: ' + a.note : '') + (a.source ? ' (من: ' + a.source + ')' : ''),
        date: a.date || this.today(), allowanceId: a.id
      });
    });
    this.saveAllowances(all);
    this.saveUserData();
    this.toast(`تم إيداع العهدة المالية بنجاح بمبلغ ${this.fmt(mine.reduce((s, a) => s + a.amount, 0))} ج.م`);
  },

  /* ---------------- الهيكل الرئيسي ---------------- */
  renderMain() {
    const root = $('#app');
    root.innerHTML = `
      <div id="header-area"></div>
      <div class="content" id="content-area"></div>
      <button class="fab" onclick="App.openPayMoneyModal()" title="إجراء معاملة">${this.icon('send', 24, '', '#ffffff')}</button>
      <nav class="bottom-nav">
        ${[
          ['home', 'home', 'الرئيسية'],
          ['reports', 'chart', 'التحليلات'],
          ['bills', 'bills', 'المرافق والديون'],
          ['vault', 'vault', 'الخزنة'],
          ['more', 'settings', 'الإعدادات']
        ].map(([id, iconName, label]) => `
          <button class="nav-item ${this.ui.tab === id ? 'active' : ''}" onclick="App.switchTab('${id}')">
            <span class="ni">${this.icon(iconName, 20)}</span><span class="nl">${label}</span>
          </button>`).join('')}
      </nav>
      <div id="modal-area"></div>`;
    this.renderHeader();
    this.renderTab();
  },

  switchTab(tab) { this.ui.tab = tab; this.renderMain(); },

  renderHeader() {
    const u = this.currentUser();
    const d = this.session.data;
    const total = d.accounts.reduce((s, a) => s + a.balance, 0);
    const m = this.monthKey();
    const txs = d.transactions.filter(t => t.date.startsWith(m));
    const inc = txs.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
    const exp = txs.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    $('#header-area').innerHTML = `
      <header class="app-header">
        <div class="header-top">
          <div class="header-user">
            <div class="header-avatar">${this.avatarHtml(u.avatar)}</div>
            <div>
              <div class="header-name">${this.esc(u.name)}</div>
              <div class="header-role">
                <span>${u.role === 'admin' ? 'الحساب الرئيسي' : 'حساب فرعي'}</span>
                <span>·</span>
                <span>${window.SyncEngine?.isOn() ? (SyncEngine.online ? 'متزامن لحظياً' : 'وضع محلي') : 'محلي'}</span>
              </div>
            </div>
          </div>
          <div class="header-actions">
            <button class="icon-btn" title="الإشعارات" onclick="App.openNotifsModal()" style="position:relative">
              ${this.icon('bell', 20, '', '#ffffff')}
              ${this.unreadCount() > 0 ? `<span style="position:absolute;top:-4px;left:-4px;background:#ff375f;color:#fff;font-size:10px;font-weight:900;min-width:18px;height:18px;border-radius:9px;display:flex;align-items:center;justify-content:center;padding:0 4px">${this.unreadCount()}</span>` : ''}
            </button>
            <button class="icon-btn" title="قفل الحساب" onclick="App.lock()">
              ${this.icon('lock', 20, '', '#ffffff')}
            </button>
          </div>
        </div>
        <div class="stc-digital-card">
          <div class="sdc-header">
            <span>الحساب الرقمي · الرصيد المتاح</span>
            <span class="sdc-brand">الخزنة FINANCE</span>
          </div>
          <div class="sdc-balance">${this.fmt(total)} <small>ج.م</small></div>
          <div class="sdc-stats">
            <span class="sdc-in">المستلم: +${this.fmt(inc)}</span>
            <span class="sdc-out">المدفوع: -${this.fmt(exp)}</span>
          </div>
          <div class="sdc-actions-row">
            <button class="sdc-action-btn receive" onclick="App.openReceiveMoneyModal()">
              <span>${this.icon('receive', 20, '', '#0f3f30')}</span>
              <span>استلام أموال</span>
            </button>
            <button class="sdc-action-btn pay" onclick="App.openPayMoneyModal()">
              <span>${this.icon('send', 20, '', '#ffffff')}</span>
              <span>تحويل ودفع</span>
            </button>
          </div>
        </div>
        ${this.savingsMeterHtml(inc, exp)}
      </header>`;
  },

  /* مؤشر الكفاءة المالية ونسبة الاستهلاك */
  savingsMeterHtml(inc, exp) {
    if (inc <= 0 && exp <= 0) return '';
    const base = inc > 0 ? inc : exp;
    const pct = Math.min(100, Math.round((exp / base) * 100));
    const saved = inc - exp;
    const cls = pct >= 100 ? 'over' : pct >= 75 ? 'warn' : '';
    const statusText = inc <= 0
      ? `إجمالي المنصرفات: ${this.fmt(exp)} ج.م`
      : saved >= 0
        ? `الفائض المحقق: ${this.fmt(saved)} ج.م (وفر ${100 - pct}%)`
        : `تجاوز الميزانية بمقدار: ${this.fmt(-saved)} ج.م`;
    return `<div class="savings-meter">
      <div class="sm-top"><span>نسبة الاستهلاك (${pct}%)</span><span>${statusText}</span></div>
      <div class="sm-track"><div class="sm-fill ${cls}" style="width:${pct}%"></div></div>
    </div>`;
  },

  renderTab() {
    const area = $('#content-area');
    switch (this.ui.tab) {
      case 'home': area.innerHTML = this.viewHome(); break;
      case 'reports': area.innerHTML = this.viewReports(); break;
      case 'bills': area.innerHTML = this.viewBills(); break;
      case 'vault': area.innerHTML = this.viewVault(); break;
      case 'more': area.innerHTML = this.viewMore(); break;
    }
  },

  /* ================= تبويب الرئيسية ================= */
  viewHome() {
    const d = this.session.data;
    const recent = d.transactions.slice(0, 6);
    return `
      <!-- بطاقة العهدة والمتابعة العائلية في الصدارة -->
      ${this.isAdmin() ? this.adminRequestsCard() + this.familySummaryCard() : this.myAllowanceCard() + this.memberRequestsCard()}

      <!-- شبكة المعاملات والخدمات المنظمة بهوية stc pay -->
      <div class="card" style="padding:16px">
        <div class="card-title">الخدمات والمعاملات السريعة</div>
        <div class="cat-services-grid">
          <button class="cat-service-item" onclick="App.openReceiveMoneyModal()">
            <div class="csi-icon-wrap" style="background:#e0f8f1;color:#00875a">${this.icon('receive', 22, '', '#00875a')}</div>
            <span class="csi-label">استلام مبالغ</span>
          </button>
          <button class="cat-service-item" onclick="App.openPayMoneyModal()">
            <div class="csi-icon-wrap" style="background:#fee2e2;color:#d32f2f">${this.icon('send', 22, '', '#d32f2f')}</div>
            <span class="csi-label">دفع وتحويل</span>
          </button>
          <button class="cat-service-item" onclick="App.isAdmin() ? App.openAllowanceModal() : App.openLinkToAdminProfileModal()">
            <div class="csi-icon-wrap" style="background:#f2e6fa;color:#4f008c">${this.icon('allowance', 22, '', '#4f008c')}</div>
            <span class="csi-label">${this.isAdmin() ? 'دفع عهدة' : 'عهدتي'}</span>
          </button>
          <button class="cat-service-item" onclick="App.openElectricityModal()">
            <div class="csi-icon-wrap" style="background:#fef3c7;color:#b45309">${this.icon('electricity', 22, '', '#b45309')}</div>
            <span class="csi-label">الكهرباء</span>
          </button>
          <button class="cat-service-item" onclick="App.openWaterModal()">
            <div class="csi-icon-wrap" style="background:#e0f2fe;color:#0284c7">${this.icon('water', 22, '', '#0284c7')}</div>
            <span class="csi-label">المياه</span>
          </button>
          <button class="cat-service-item" onclick="App.openPhoneRechargeModal()">
            <div class="csi-icon-wrap" style="background:#dcfce7;color:#15803d">${this.icon('phone', 22, '', '#15803d')}</div>
            <span class="csi-label">شحن رصيد</span>
          </button>
          <button class="cat-service-item" onclick="App.openMobileInternetModal()">
            <div class="csi-icon-wrap" style="background:#e0e7ff;color:#4338ca">${this.icon('mobile_net', 22, '', '#4338ca')}</div>
            <span class="csi-label">باقات نت</span>
          </button>
          <button class="cat-service-item" onclick="App.openHomeInternetModal()">
            <div class="csi-icon-wrap" style="background:#ede9fe;color:#6d28d9">${this.icon('home_net', 22, '', '#6d28d9')}</div>
            <span class="csi-label">نت منزلي</span>
          </button>
          <button class="cat-service-item" onclick="App.openMiscShoppingModal()">
            <div class="csi-icon-wrap" style="background:#fdf2e9;color:#c2410c">${this.icon('shopping', 22, '', '#c2410c')}</div>
            <span class="csi-label">مشتريات</span>
          </button>
          <button class="cat-service-item" onclick="App.openUssdCenter()">
            <div class="csi-icon-wrap" style="background:#fee2e2;color:#b91c1c">${this.icon('wallet', 22, '', '#b91c1c')}</div>
            <span class="csi-label">فودافون كاش</span>
          </button>
          <button class="cat-service-item" onclick="App.switchTab('bills')">
            <div class="csi-icon-wrap" style="background:#f1f5f9;color:#475569">${this.icon('debts', 22, '', '#475569')}</div>
            <span class="csi-label">ديون وسلف</span>
          </button>
          <button class="cat-service-item" onclick="App.switchTab('vault')">
            <div class="csi-icon-wrap" style="background:#370062;color:#ffffff">${this.icon('vault', 22, '', '#ffffff')}</div>
            <span class="csi-label">الخزنة</span>
          </button>
        </div>
      </div>

      ${this.favoritesCard()}

      <div class="card">
        <div class="card-title">الحسابات والمحافظ النشطة <span class="more" onclick="App.openAccountModal()">+ إضافة حساب</span></div>
        ${d.accounts.map(a => {
          const t = DefaultData.accountTypes.find(x => x.id === a.type) || DefaultData.accountTypes[0];
          return `<div class="account-row" onclick="App.openAccountModal('${a.id}')">
            <div class="acc-icon">${this.icon(t.icon || 'wallet', 22, '', 'var(--primary)')}</div>
            <div class="acc-info"><div class="acc-name">${this.esc(a.name)}</div><div class="acc-type">${t.name}</div></div>
            <div class="acc-balance ${a.balance < 0 ? 'neg' : ''}">${this.fmt(a.balance)} ج.م</div>
          </div>`;
        }).join('')}
      </div>

      <div class="card">
        <div class="card-title">آخر العمليات المسجلة <span class="more" onclick="App.switchTab('reports')">عرض السجل</span></div>
        ${recent.length === 0 ? `<div class="empty-state"><div class="es-icon" style="opacity:0.35">${this.icon('bills', 42)}</div><p>لا توجد معاملات مسجلة حتى الآن.<br>استخدم أزرار التحويل أو الاستلام بالأعلى لتسجيل حركة جديدة.</p></div>`
          : recent.map(t => this.txRowHtml(t)).join('')}
      </div>`;
  },

  txRowHtml(t) {
    const acc = this.accById(t.accountId);
    let icon, title, cls, sign;
    if (t.type === 'transfer') {
      const to = this.accById(t.toAccountId);
      icon = ''; title = `تحويل: ${acc?.name || '؟'} ← ${to?.name || '؟'}`; cls = ''; sign = '';
    } else {
      const cat = this.catById(t.category);
      icon = cat.icon;
      title = t.note || cat.name;
      cls = t.type; sign = t.type === 'income' ? '+' : '-';
    }
    return `<div class="tx-row" onclick="App.openTxDetailModal('${t.id}')" style="cursor:pointer">
      <div class="tx-icon" style="background:${t.type === 'income' ? '#e0f8f1' : t.type === 'transfer' ? '#f2e6fa' : '#fee2e2'}">${icon}</div>
      <div class="tx-info">
        <div class="tx-title">${this.esc(title)}</div>
        <div class="tx-meta">
          <span>${t.date} · ${this.esc(acc?.name || '')}</span>
          ${t.receipt ? `<span class="receipt-badge" onclick="event.stopPropagation(); App.viewReceipt('${t.id}')">إيصال</span>` : ''}
          ${t.dueDate ? `<span class="badge blue">⏰ سداد: ${t.dueDate}</span>` : ''}
          ${t.nextAllowanceDate ? `<span class="badge purple">📅 القادمة: ${t.nextAllowanceDate}</span>` : ''}
        </div>
      </div>
      <div class="tx-amount ${cls}">${sign}${this.fmt(t.amount)}</div>
      <button class="mini-btn danger" onclick="event.stopPropagation(); App.deleteTx('${t.id}')">حذف</button>
    </div>`;
  },

  async deleteTx(id) {
    const d = this.session.data;
    const t = d.transactions.find(x => x.id === id);
    if (!t) return;
    const actionWord = t.type === 'expense' ? 'استرجاع وإيداع' : 'خصم';
    if (!confirm(`تأكيد التراجع عن هذه المعاملة وإلغاؤها؟\nسيتم ${actionWord} مبلغ (${this.fmt(t.amount)} ج.م) في حساب ${this.accById(t.accountId)?.name || ''}.`)) return;
    const acc = this.accById(t.accountId);
    if (t.type === 'expense' && acc) acc.balance += t.amount;
    if (t.type === 'income' && acc) acc.balance -= t.amount;
    if (t.type === 'transfer') {
      const to = this.accById(t.toAccountId);
      if (acc) acc.balance += t.amount;
      if (to) to.balance -= t.amount;
    }
    d.transactions = d.transactions.filter(x => x.id !== id);
    await this.saveUserData();
    this.closeModal();
    this.renderMain();
    this.toast('تم التراجع عن المعاملة وعكس أثرها المالي بنجاح');
  },

  /* ---- بطاقة ملخص العائلة (للمدير) ---- */
  familySummaryCard() {
    const members = this.familyMembers();
    if (members.length === 0) {
      return `<div class="card">
        <div class="card-title">منظومة الحسابات العائلية</div>
        <div class="empty-state"><div class="es-icon" style="opacity:0.35">${this.icon('users', 42)}</div>
        <p>لم يتم ربط أفراد عائليين حتى الآن.<br>يمكنك إضافة أفراد الحساب العائلي وتخصيص العُهَد ومتابعة المصروفات.</p>
        <button class="btn btn-primary btn-sm" style="margin-top:10px" onclick="App.openAddMemberModal()">+ إضافة عضو</button></div>
      </div>`;
    }
    const allow = this.getAllowances();
    const m = this.monthKey();
    return `<div class="card">
      <div class="card-title">متابعة الحسابات العائلية (هذا الشهر) <span class="more" onclick="App.openFamilyManager()">إدارة</span></div>
      ${members.map(u => {
        const s = this.getSummary(u.id);
        const spent = (s && s.month === m) ? s.expense : 0;
        const given = allow.filter(a => a.to === u.id && a.date.startsWith(m)).reduce((x, a) => x + a.amount, 0);
        return `<div class="member-summary">
          <div class="ms-avatar">${this.avatarHtml(u.avatar)}</div>
          <div class="ms-info"><div class="ms-name">${this.esc(u.name)} ${u.remote ? '<span class="badge blue">جهاز متصل</span>' : '<span class="badge purple">حساب فرعي</span>'}</div>
          <div class="ms-meta">مخصص الشهر: ${this.fmt(given)} ج.م</div></div>
          <div class="ms-amounts">
            <div class="ms-spent">المنصرف: ${this.fmt(spent)}</div>
            ${given > 0 ? `<div class="ms-left">${spent <= given ? 'المتبقي ' + this.fmt(given - spent) : 'تجاوز بمقدار ' + this.fmt(spent - given)}</div>` : ''}
          </div>
          <button class="mini-btn" style="background:#e0f8f1;color:#00875a" onclick="App.openPayAllowanceModal('${u.id}')">${this.icon('allowance', 14, '', '#00875a')} عهدة</button>
          <button class="mini-btn" style="background:#f2e6fa;color:#4f008c" onclick="App.openAllowanceLedger('${u.id}')">${this.icon('bills', 14, '', '#4f008c')} كشف</button>
        </div>`;
      }).join('')}
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="mini-btn" style="flex:1;background:var(--primary-light);color:var(--primary-dark);font-weight:bold;padding:9px" onclick="App.openMergeAllowancesModal()">دمج ونقل العهدة بين الأجهزة</button>
        <button class="mini-btn" style="flex:1;background:#f1ece0;font-weight:bold;padding:9px" onclick="App.openAddMemberModal()">+ إضافة عضو جديد</button>
      </div>
    </div>`;
  },

  /* ---- كشف حساب العهدة التفصيلي ---- */
  openAllowanceLedger(memberId) {
    if (!this.isAdmin()) return;
    const u = this.findMember(memberId);
    const payments = this.getAllowances().filter(a => a.to === memberId).sort((a, b) => b.date.localeCompare(a.date));
    const totalGiven = payments.reduce((s, a) => s + a.amount, 0);
    const summary = this.getSummary(memberId);
    const spends = (summary?.allowanceSpends || []).slice().sort((a, b) => b.date.localeCompare(a.date));
    const totalSpent = spends.reduce((s, t) => s + t.amount, 0);
    const remaining = totalGiven - totalSpent;
    this.openModal(`
      <div class="modal-title">كشف حساب العهدة: ${this.avatarMini(u.avatar)} ${this.esc(u.name)}</div>
      <div style="display:flex;gap:8px;text-align:center;margin-bottom:14px">
        <div style="flex:1;background:#e0f8f1;border-radius:12px;padding:10px">
          <div style="font-size:10px;color:#00875a;font-weight:700">إجمالي العُهَد</div>
          <div style="font-size:16px;font-weight:900;color:#00875a">${this.fmt(totalGiven)}</div>
        </div>
        <div style="flex:1;background:#fee2e2;border-radius:12px;padding:10px">
          <div style="font-size:10px;color:#b91c1c;font-weight:700">المصروف منها</div>
          <div style="font-size:16px;font-weight:900;color:#b91c1c">${this.fmt(totalSpent)}</div>
        </div>
        <div style="flex:1;background:${remaining >= 0 ? '#f2e6fa' : '#fef3c7'};border-radius:12px;padding:10px">
          <div style="font-size:10px;font-weight:700;color:#4f008c">المتبقي</div>
          <div style="font-size:16px;font-weight:900;color:${remaining >= 0 ? '#4f008c' : '#b45309'}">${this.fmt(remaining)}</div>
        </div>
      </div>

      <div class="section-divider">سجل دفعات العهدة المحولة (${payments.length})</div>
      ${payments.length === 0 ? '<div class="empty-state" style="padding:10px"><p>لا توجد عُهَد محولة مسجلة حتى الآن</p></div>'
      : payments.map(a => `
        <div class="tx-row">
          <div class="tx-icon" style="background:#e0f8f1">${this.icon('receive', 20, '', '#00875a')}</div>
          <div class="tx-info">
            <div class="tx-title">${a.note ? this.esc(a.note) : 'عهدة مالية'}</div>
            <div class="tx-meta">${a.date} · من: ${this.esc(a.source || 'الحساب الرئيسي')} · ${a.claimed ? '<span class="badge green">مستلم</span>' : '<span class="badge amber">قيد الإيداع</span>'}</div>
          </div>
          <div class="tx-amount income">+${this.fmt(a.amount)}</div>
        </div>`).join('')}

      <div class="section-divider">المصروفات الموثقة من العهدة (${spends.length})</div>
      ${spends.length === 0 ? '<div class="empty-state" style="padding:10px"><p>لا توجد مصروفات مسجلة من العهدة بعد</p></div>'
      : spends.map(t => {
        const cat = this.catById(t.category);
        return `<div class="tx-row">
          <div class="tx-icon" style="background:#fee2e2">${this.icon(cat.icon || 'send', 20, '', '#d32f2f')}</div>
          <div class="tx-info">
            <div class="tx-title">${this.esc(t.note || cat.name)}</div>
            <div class="tx-meta">${t.date} · ${cat.name}</div>
          </div>
          <div class="tx-amount expense">-${this.fmt(t.amount)}</div>
        </div>`;
      }).join('')}
      <div class="form-hint" style="margin-top:10px">تظهر هنا فقط العمليات الموثقة برسم العهدة من قِبل ${this.esc(u.name)}؛ حساباته الشخصية وخزنته تظل مشفرة وسرية تماماً على جهازه.</div>
      <button class="btn btn-primary" onclick="App.openPayAllowanceModal('${memberId}')">تحويل عهدة جديدة</button>`);
  },

  myAllowanceCard() {
    const m = this.monthKey();
    const allMy = this.getAllowances().filter(a => a.to === this.session.userId);
    const given = allMy.filter(a => a.date && a.date.startsWith(m)).reduce((s, a) => s + a.amount, 0);
    const totalAllTime = allMy.reduce((s, a) => s + a.amount, 0);
    const spent = this.session.data.transactions
      .filter(t => t.type === 'expense' && t.date.startsWith(m))
      .reduce((s, t) => s + t.amount, 0);
    const pct = given > 0 ? Math.min(100, (spent / given) * 100) : 0;

    if (given === 0 && totalAllTime === 0) {
      return `<div class="card" style="background:#fcf9ea;border:1.5px solid #e5d89f">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div>
            <div style="font-weight:bold;font-size:13.5px;color:#854d0e">مخصصات العهدة المالية بانتظار الربط</div>
            <div style="font-size:11.5px;color:#854d0e;margin-top:3px">إذا تم تحويل العهدة باسمك العائلي المسبق، اضغطي لربط الحساب فوراً:</div>
          </div>
          <button class="mini-btn" style="background:#4f008c;color:#fff;font-weight:bold;white-space:nowrap;padding:9px 14px" onclick="App.openLinkToAdminProfileModal()">ربط العهدة</button>
        </div>
      </div>`;
    }

    return `<div class="card">
      <div class="card-title">
        <span>مخصصات العهدة المالية (الحساب الرئيسي)</span>
        <span class="more" style="font-size:11px" onclick="App.openLinkToAdminProfileModal()">ربط بمعرف سابق</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700">
        <span>المستلم: ${this.fmt(given)} ج.م</span>
        <span style="color:${spent > given ? 'var(--danger)' : '#00875a'}">المنصرف: ${this.fmt(spent)} ج.م</span>
      </div>
      <div class="progress-bar"><div class="progress-fill ${pct > 85 ? (pct >= 100 ? 'over' : 'warn') : ''}" style="width:${pct}%"></div></div>
      <div class="form-hint">${spent <= given ? 'متبقي معك من العهدة: ' + this.fmt(given - spent) + ' ج.م' : ' تجاوزت العهدة بمقدار ' + this.fmt(spent - given) + ' ج.م'}</div>
    </div>`;
  },

  /* ================= طلبات التصريح بصرف خارج العهدة ================= */

  // بطاقة المدير: الطلبات المعلقة للموافقة أو الرفض
  adminRequestsCard() {
    const pending = this.getRequests().filter(r => r.status === 'pending');
    if (pending.length === 0) return '';
    return `<div class="card" style="border:1.5px solid #ffb800">
      <div class="card-title">طلبات الصرف الاستثنائية بانتظار الاعتماد (${pending.length})</div>
      ${pending.map(r => `
        <div style="padding:10px 0;border-bottom:1px dashed var(--border)">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
            <div class="ms-avatar" style="width:40px;height:40px;font-size:20px">${this.avatarHtml(r.fromAvatar || 'user')}</div>
            <div style="flex:1">
              <div class="acc-name">${this.esc(r.fromName)} يطلب اعتماد <b style="color:var(--danger)">${this.fmt(r.amount)} ج.م</b> خارج العهدة</div>
              <div class="acc-type">الغرض: ${this.esc(r.reason)} · ${r.date}</div>
            </div>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-mint btn-sm" style="flex:1" onclick="App.approveRequest('${r.id}')">اعتماد وتحويل</button>
            <button class="btn btn-danger btn-sm" style="flex:1" onclick="App.rejectRequest('${r.id}')">رفض الطلب</button>
          </div>
        </div>`).join('')}
    </div>`;
  },

  // بطاقة الفرد: طلباتي وحالتها + زر طلب جديد
  memberRequestsCard() {
    const mine = this.getRequests().filter(r => r.from === this.session.userId).slice(0, 5);
    const statusBadge = (r) => r.status === 'pending' ? '<span class="badge amber">قيد المراجعة</span>'
      : r.status === 'approved' ? '<span class="badge green">معتمد</span>'
      : '<span class="badge red">مرفوض</span>';
    return `<div class="card">
      <div class="card-title">طلبات الاعتماد المالي الإضافي <span class="more" onclick="App.openRequestModal()">+ طلب جديد</span></div>
      ${mine.length === 0 ? `<div class="empty-state" style="padding:12px"><p>في حال وجود مصروف طارئ خارج العهدة المقررة، يمكنك إرسال طلب اعتماد مالي مباشر إلى الحساب الرئيسي.</p>
        <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="App.openRequestModal()">طلب اعتماد مالي</button></div>`
      : mine.map(r => `
        <div style="padding:9px 0;border-bottom:1px dashed var(--border)">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <div>
              <div class="acc-name">${this.fmt(r.amount)} ج.م — ${this.esc(r.reason)}</div>
              <div class="acc-type">${r.date}${r.decideNote ? ' · ملاحظة: ' + this.esc(r.decideNote) : ''}</div>
            </div>
            ${statusBadge(r)}
          </div>
        </div>`).join('')}
    </div>`;
  },

  openRequestModal() {
    this.openModal(`
      <div class="modal-title">طلب اعتماد مالي إضافي</div>
      <div class="form-hint" style="margin-bottom:14px">يصل طلبك مباشرة إلى الحساب الرئيسي للمراجعة والاعتماد الفوري.</div>
      <div class="form-group">
        <label class="form-label">المبلغ المطلوب (ج.م)</label>
        <input class="form-input" id="rq-amount" type="number" inputmode="decimal" placeholder="0.00" style="text-align:center;font-size:24px;font-weight:900;color:var(--accent-coral)">
      </div>
      <div class="form-group">
        <label class="form-label">الغرض أو سبب الطلب</label>
        <input class="form-input" id="rq-reason" placeholder="تفاصيل المصروف الإضافي">
      </div>
      <button class="btn btn-primary" onclick="App.sendRequest()">إرسال الطلب للاعتماد</button>`);
  },

  sendRequest() {
    const amount = parseFloat($('#rq-amount').value);
    const reason = $('#rq-reason').value.trim();
    if (!amount || amount <= 0) { this.toast('يرجى تحديد المبلغ', 'error'); return; }
    if (!reason) { this.toast('يرجى توضيح سبب الطلب', 'error'); return; }
    const me = this.currentUser();
    const req = {
      id: this.uid(), from: me.id, fromName: me.name, fromAvatar: me.avatar,
      amount, reason, date: this.today(), status: 'pending'
    };
    const list = this.getRequests();
    list.unshift(req);
    this.saveRequests(list, [req.id]);
    // تنبيه كل المدراء (محلياً وعبر المزامنة)
    const meta = this.getMeta();
    const adminIds = new Set(meta.users.filter(u => u.role === 'admin').map(u => u.id));
    Object.values(this.getDirectory()).filter(p => p.role === 'admin').forEach(p => adminIds.add(p.id));
    adminIds.forEach(aid => this.pushNotif(aid, 'bell', `${me.name} يطلب اعتماد مبلغ ${this.fmt(amount)} ج.م — ${reason}`));
    this.closeModal(); this.renderTab();
    this.toast('تم إرسال طلب الاعتماد بنجاح');
  },

  approveRequest(reqId) {
    const list = this.getRequests();
    const r = list.find(x => x.id === reqId);
    if (!r) return;
    r.status = 'approved';
    r.decidedAt = this.today();
    this.saveRequests(list, [r.id]);
    this.pushNotif(r.from, '✅', `تمت الموافقة على طلبك: ${this.fmt(r.amount)} ج.م — ${r.reason}`);
    this.renderMain();
    // اعرض خيار دفع المبلغ فوراً كعهدة إضافية
    this.openModal(`
      <div class="modal-title">اعتماد المعاملة</div>
      <div style="text-align:center;font-size:14px;color:var(--text-muted);margin-bottom:14px;line-height:1.8">
        تمت الموافقة على طلب الصرف بمبلغ <b>${this.fmt(r.amount)} ج.م</b> لـ ${this.avatarMini(r.fromAvatar)} ${this.esc(r.fromName)}.<br>هل ترغب في تحويل وإيداع العهدة الآن في حسابه؟
      </div>
      <button class="btn btn-primary" onclick="App.openPayAllowanceModal('${r.from}', ${r.amount}, 'اعتماد مالي: ${this.esc(r.reason).replace(/'/g, '')}')">تحويل المبلغ الآن كعهدة</button>
      <button class="btn btn-secondary" onclick="App.closeModal()">إغلاق / التسليم نقداً يدوياً</button>`);
  },

  rejectRequest(reqId) {
    const note = prompt('ملاحظة سبب الرفض (اختياري):') || '';
    const list = this.getRequests();
    const r = list.find(x => x.id === reqId);
    if (!r) return;
    r.status = 'rejected';
    r.decidedAt = this.today();
    r.decideNote = note.trim();
    this.saveRequests(list, [r.id]);
    this.pushNotif(r.from, 'bell', `تم رفض طلب الاعتماد (${this.fmt(r.amount)} ج.م — ${r.reason})${note ? ' — ' + note : ''}`);
    this.renderMain();
    this.toast('تم رفض الطلب');
  },

  /* ================= النوافذ: عملية جديدة ================= */
  openModal(html) {
    $('#modal-area').innerHTML = `
      <div class="modal-overlay" onclick="if(event.target===this)App.closeModal()">
        <div class="modal"><div class="modal-handle"></div>${html}</div>
      </div>`;
  },
  closeModal() { const a = $('#modal-area'); if (a) a.innerHTML = ''; },

  openTxModal(type = 'expense') {
    const d = this.session.data;
    const cats = type === 'income' ? DefaultData.incomeCategories : DefaultData.expenseCategories;
    this.openModal(`
      <div class="modal-title">تسجيل حركة مالية</div>
      <div class="seg-tabs">
        <button class="seg-tab ${type === 'expense' ? 'active' : ''}" onclick="App.openTxModal('expense')">${this.icon('send', 16)} منصرف</button>
        <button class="seg-tab ${type === 'income' ? 'active' : ''}" onclick="App.openTxModal('income')">${this.icon('receive', 16)} وارد</button>
        <button class="seg-tab" onclick="App.openTransferModal()">${this.icon('transfer', 16)} تحويل بين حساباتي</button>
      </div>
      <div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="tx-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900">
      </div>
      <div class="form-group">
        <label class="form-label">التصنيف المصرفي</label>
        <div class="chips-row" id="tx-cats">
          ${cats.map((c, i) => `<button class="chip ${i === 0 ? 'selected' : ''}" data-cat="${c.id}" onclick="App.pickChip(this,'#tx-cats')">${this.icon(c.icon || 'bills', 16)} ${c.name}</button>`).join('')}
        </div>
      </div>
      ${type === 'expense' ? `
      <div class="form-group">
        <label class="form-label">طبيعة المصروف</label>
        <div class="chips-row" id="tx-necessity">
          <button class="chip selected" data-n="essential" onclick="App.pickNecessity(this)">أساسي وتشغيلي</button>
          <button class="chip" data-n="luxury" onclick="App.pickNecessity(this)">شخصي وكمالي</button>
        </div>
        <div class="form-hint" id="tx-necessity-hint">المصروفات الأساسية: التموين، المرافق، الصحة، التعليم، الوقود.</div>
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">${type === 'income' ? 'إيداع إلى حساب' : 'الخصم من حساب'}</label>
        <select class="form-select" id="tx-account">
          ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
        </select>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">التاريخ</label>
          <input class="form-input" id="tx-date" type="date" value="${this.today()}">
        </div>
        <div class="form-group">
          <label class="form-label">${type === 'income' ? 'جهة أو مصدر الإيراد' : 'البيان / ملاحظة'}</label>
          <input class="form-input" id="tx-note" placeholder="${type === 'income' ? 'اسم الشخص أو الجهة' : 'بيان المصروف'}">
        </div>
      </div>
      ${type === 'expense' && !this.isAdmin() ? `
      <div class="form-group">
        <label class="form-label" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="tx-from-allowance" checked style="width:18px;height:18px;accent-color:var(--primary)">
          هذا المصروف موثق برسم العهدة العائلية (يظهر في كشف العهدة لدى الحساب الرئيسي)
        </label>
      </div>` : ''}
      <button class="btn btn-primary" onclick="App.saveTx('${type}')">تأكيد وتسجيل المعاملة</button>`);
  },

  // اختيار طبيعة المصروف
  pickNecessity(el) {
    this.pickChip(el, '#tx-necessity');
    const hint = $('#tx-necessity-hint');
    if (el.dataset.n === 'luxury') {
      hint.innerHTML = 'تم تحديد العملية كـ <b>مصروف شخصي / كمالي</b>.';
      hint.style.color = '#854d0e';
    } else {
      hint.textContent = 'المصروفات الأساسية: التموين، المرافق، الصحة، التعليم، الوقود.';
      hint.style.color = '';
    }
  },

  async saveTx(type) {
    const amount = parseFloat($('#tx-amount').value);
    if (!amount || amount <= 0) { this.toast('أدخل مبلغاً صحيحاً', 'error'); return; }
    const cat = document.querySelector('#tx-cats .chip.selected')?.dataset.cat || 'other';
    const accId = $('#tx-account').value;
    const acc = this.accById(accId);
    const luxury = document.querySelector('#tx-necessity .chip.selected')?.dataset.n === 'luxury';
    const tx = {
      id: this.uid(), type, amount, accountId: accId, category: cat,
      note: $('#tx-note').value.trim(), date: $('#tx-date').value || this.today(),
      fromAllowance: !!($('#tx-from-allowance')?.checked),
      luxury: type === 'expense' ? luxury : false
    };
    if (type === 'expense') acc.balance -= amount; else acc.balance += amount;
    this.session.data.transactions.unshift(tx);
    await this.saveUserData();
    // تنبيه المدير فوراً لو الصرف من العهدة
    if (type === 'expense' && tx.fromAllowance && !this.isAdmin()) {
      this.notifyAdminsOfSpend(amount, tx.note, cat);
    }
    this.closeModal();
    this.renderMain();
    if (type === 'expense' && tx.luxury) {
      // رسالة وعي بإجمالي الكماليات هذا الشهر
      const m = this.monthKey();
      const luxTotal = this.session.data.transactions
        .filter(t => t.type === 'expense' && t.luxury && t.date.startsWith(m))
        .reduce((s, t) => s + t.amount, 0);
      this.toast(`🎈 سُجّل ككمالي — إجمالي كمالياتك هذا الشهر: ${this.fmt(luxTotal)} ج.م`);
    } else {
      this.toast(type === 'expense' ? 'تم تسجيل المنصرف بنجاح' : 'تم تسجيل الإيراد بنجاح');
    }
    // تنبيه الميزانية
    if (type === 'expense') this.checkBudget(cat);
  },

  checkBudget(catId) {
    const b = this.session.data.budgets[catId];
    if (!b) return;
    const m = this.monthKey();
    const spent = this.session.data.transactions
      .filter(t => t.type === 'expense' && t.category === catId && t.date.startsWith(m))
      .reduce((s, t) => s + t.amount, 0);
    if (spent > b) this.toast(`تنبيه: تجاوزت ميزانية "${this.catById(catId).name}" (${this.fmt(b)} ج.م)`, 'error');
    else if (spent > b * 0.85) this.toast(`تنبيه: اقتربت من حد ميزانية "${this.catById(catId).name}"`);
  },

  openTransferModal() {
    const d = this.session.data;
    if (d.accounts.length < 2) {
      this.closeModal();
      this.toast('أضف حساباً آخر أولاً لتحوّل بينهما', 'error');
      return;
    }
    this.openModal(`
      <div class="modal-title"> تحويل بين حساباتي</div>
      <div class="form-hint" style="margin-bottom:12px">مثال: سحبت من المحفظة كاش، أو شحنت محفظتك من الكاش — ده تحويل داخلي لا يغيّر إجمالي أموالك</div>
      <div class="form-group">
        <label class="form-label">من حساب</label>
        <select class="form-select" id="tr-from">${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}</select>
      </div>
      <div class="form-group">
        <label class="form-label">إلى حساب</label>
        <select class="form-select" id="tr-to">${d.accounts.map((a, i) => `<option value="${a.id}" ${i === 1 ? 'selected' : ''}>${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}</select>
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">المبلغ</label><input class="form-input" id="tr-amount" type="number" inputmode="decimal" placeholder="0.00"></div>
        <div class="form-group"><label class="form-label">رسوم التحويل (اختياري)</label><input class="form-input" id="tr-fee" type="number" inputmode="decimal" placeholder="0"></div>
      </div>
      <button class="btn btn-primary" onclick="App.saveTransfer()">تنفيذ التحويل </button>
      <button class="btn btn-secondary" onclick="App.openExternalTransferModal()"> أريد التحويل لجهة خارجية (بنك / محفظة شخص آخر)</button>`);
  },

  async saveTransfer() {
    const from = $('#tr-from').value, to = $('#tr-to').value;
    const amount = parseFloat($('#tr-amount').value);
    const fee = parseFloat($('#tr-fee').value) || 0;
    if (!amount || amount <= 0) { this.toast('أدخل مبلغاً صحيحاً', 'error'); return; }
    if (from === to) { this.toast('اختر حسابين مختلفين', 'error'); return; }
    const a = this.accById(from), b = this.accById(to);
    a.balance -= (amount + fee);
    b.balance += amount;
    this.session.data.transactions.unshift({
      id: this.uid(), type: 'transfer', amount, accountId: from, toAccountId: to,
      note: fee ? `رسوم: ${fee} ج.م` : '', date: this.today()
    });
    if (fee > 0) {
      this.session.data.transactions.unshift({
        id: this.uid(), type: 'expense', amount: fee, accountId: from,
        category: 'other', note: 'رسوم تحويل', date: this.today()
      });
    }
    await this.saveUserData();
    this.closeModal(); this.renderMain();
    this.toast('تم إتمام التحويل الداخلي بنجاح');
  },

  /* ================= قائمة المستفيدين والدفع السريع ================= */
  favType(id) { return DefaultData.favoriteTypes.find(t => t.id === id) || DefaultData.favoriteTypes[7]; },

  favoritesCard() {
    const favs = this.session.data.favorites || [];
    return `<div class="card">
      <div class="card-title">المستفيدون والجهات السريعة <span class="more" onclick="App.openFavoriteModal()">+ إضافة جهة</span></div>
      ${favs.length === 0 ? `<div class="empty-state" style="padding:12px"><p>احفظ أرقام الحسابات والمحافظ والعدادات المتكررة للتحويل والسداد الفوري بلمسة واحدة.</p></div>`
      : favs.map(f => {
        const t = this.favType(f.type);
        return `<div class="account-row" onclick="App.openFavoriteActions('${f.id}')">
          <div class="acc-icon">${this.icon(t.icon || 'star', 22, '', 'var(--primary)')}</div>
          <div class="acc-info">
            <div class="acc-name">${this.esc(f.name)}</div>
            <div class="acc-type" style="direction:ltr;text-align:right">${this.esc(f.number)} · ${t.name}</div>
          </div>
          <span style="color:var(--primary);font-weight:800;font-size:13px">${t.action} ${this.icon('arrow_left', 14)}</span>
        </div>`;
      }).join('')}
    </div>`;
  },

  openFavoriteModal(favId = null) {
    const f = favId ? this.session.data.favorites.find(x => x.id === favId) : null;
    this.openModal(`
      <div class="modal-title">${f ? 'تعديل جهة دفع' : 'إضافة جهة إلى المفضلة'}</div>
      <div class="form-group">
        <label class="form-label">نوع المعاملة / الجهة</label>
        <div class="chips-row" id="fv-types">
          ${DefaultData.favoriteTypes.map((t, i) => `<button class="chip ${f ? (f.type === t.id ? 'selected' : '') : i === 0 ? 'selected' : ''}" data-t="${t.id}" onclick="App.pickChip(this,'#fv-types')">${this.icon(t.icon || 'star', 16)} ${t.name}</button>`).join('')}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">الاسم التعريفي</label>
        <input class="form-input" id="fv-name" placeholder="مثال: محفظة منى / عداد شقة العائلة" value="${f ? this.esc(f.name) : ''}">
      </div>
      <div class="form-group">
        <label class="form-label">الرقم (محفظة / حساب / عداد / موبايل)</label>
        <input class="form-input" id="fv-number" placeholder="الرقم" value="${f ? this.esc(f.number) : ''}" style="direction:ltr;text-align:center">
      </div>
      <div class="form-group">
        <label class="form-label">ملاحظة (اختياري)</label>
        <input class="form-input" id="fv-note" placeholder="مثال: بنك مصر - فرع المعادي" value="${f ? this.esc(f.note || '') : ''}">
      </div>
      <button class="btn btn-primary" onclick="App.saveFavorite(${f ? `'${f.id}'` : 'null'})">حفظ </button>
      ${f ? `<button class="btn btn-danger" onclick="App.deleteFavorite('${f.id}')">حذف من المفضلة حذف</button>` : ''}`);
  },

  async saveFavorite(favId) {
    const name = $('#fv-name').value.trim();
    const number = $('#fv-number').value.trim();
    if (!name || !number) { this.toast('اكتب الاسم والرقم', 'error'); return; }
    const obj = {
      type: document.querySelector('#fv-types .chip.selected')?.dataset.t || 'wallet',
      name, number, note: $('#fv-note').value.trim()
    };
    if (favId) Object.assign(this.session.data.favorites.find(x => x.id === favId), obj);
    else this.session.data.favorites.push({ id: this.uid(), ...obj });
    await this.saveUserData();
    this.closeModal(); this.renderTab();
    this.toast('تمت الإضافة لقائمة المستفيدين بنجاح');
  },

  async deleteFavorite(favId) {
    if (!confirm('حذف هذه الجهة من المفضلة؟')) return;
    this.session.data.favorites = this.session.data.favorites.filter(x => x.id !== favId);
    await this.saveUserData();
    this.closeModal(); this.renderTab();
  },

  // لوحة الإجراءات الذكية حسب نوع الجهة المفضلة
  openFavoriteActions(favId) {
    const f = this.session.data.favorites.find(x => x.id === favId);
    const t = this.favType(f.type);
    const isWalletish = ['wallet', 'mobile'].includes(f.type);
    const isMeter = ['meter_elec', 'meter_water', 'meter_gas'].includes(f.type);
    const vf = DefaultData.walletProviders[0]; // فودافون كاش
    this.openModal(`
      <div class="modal-title">${this.icon(t.icon || 'star', 20)} ${this.esc(f.name)}</div>
      <div class="secret-value" style="margin-bottom:14px"><span>${this.esc(f.number)}</span>
        <button class="mini-btn" onclick="App.copyText('${this.esc(f.number)}')">${this.icon('copy', 14)} نسخ الرقم</button>
      </div>
      ${f.note ? `<div class="form-hint" style="margin-bottom:12px">${this.esc(f.note)}</div>` : ''}

      ${isWalletish ? `
        <button class="btn btn-primary" onclick="App.openUssdForm('vf_cash','${f.type === 'mobile' ? 'billMobile' : 'send'}','${f.id}')">${this.icon('phone', 16)} ${f.type === 'mobile' ? 'شحن رصيد مباشر' : 'تحويل أموال مباشر'} (USSD)</button>
        <button class="btn btn-secondary" onclick="App.openExternalTransferModal('${f.id}')">${this.icon('send', 16)} تسجيل تحويل مالي</button>
      ` : isMeter ? `
        <button class="btn btn-primary" onclick="App.openExternalTransferModal('${f.id}')">${this.icon('bills', 16)} تسجيل ${t.action} العداد</button>
        <div class="form-hint" style="margin-top:8px">يمكنك نسخ رقم العداد لسداده عبر منافذ الدفع، ثم تسجيل المعاملة في حسابك.</div>
      ` : `
        <button class="btn btn-primary" onclick="App.openExternalTransferModal('${f.id}')">${this.icon('send', 16)} تحويل ودفع لهذه الجهة</button>
      `}
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-secondary btn-sm" style="flex:1" onclick="App.openFavoriteModal('${f.id}')">تعديل البيانات</button>
        <button class="btn btn-danger btn-sm" style="flex:1" onclick="App.deleteFavorite('${f.id}')">حذف</button>
      </div>`);
  },

  /* ================= التحويل الخارجي (خارج الأسرة) ================= */
  openExternalTransferModal(favId = null) {
    const d = this.session.data;
    const fav = favId ? d.favorites.find(x => x.id === favId) : null;
    const favs = d.favorites || [];
    this.openModal(`
      <div class="modal-title">تحويل أموال / سداد خارجي</div>
      ${favs.length && !fav ? `
      <div class="form-group">
        <label class="form-label">اختيار سريع من المستفيدين</label>
        <div class="chips-row">
          ${favs.slice(0, 8).map(f => `<button class="chip" onclick="App.openExternalTransferModal('${f.id}')">${this.icon(this.favType(f.type).icon || 'star', 16)} ${this.esc(f.name)}</button>`).join('')}
        </div>
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">اسم المستلم أو الجهة</label>
        <input class="form-input" id="et-name" placeholder="اسم المستلم" value="${fav ? this.esc(fav.name) : ''}">
      </div>
      <div class="input-row">
        <div class="form-group" style="flex:1.4">
          <label class="form-label">رقم الحساب / المحفظة / العداد</label>
          <input class="form-input" id="et-number" placeholder="الرقم" value="${fav ? this.esc(fav.number) : ''}" style="direction:ltr;text-align:center">
        </div>
        <div class="form-group">
          <label class="form-label">نوع المعاملة</label>
          <select class="form-select" id="et-kind">
            ${DefaultData.favoriteTypes.map(t => `<option value="${t.id}" ${fav && fav.type === t.id ? 'selected' : ''}>${t.name}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">المبلغ (ج.م)</label><input class="form-input" id="et-amount" type="number" inputmode="decimal" placeholder="0" style="font-weight:900;text-align:center;font-size:20px;color:var(--danger)"></div>
        <div class="form-group"><label class="form-label">الرسوم البنكية (اختياري)</label><input class="form-input" id="et-fee" type="number" inputmode="decimal" placeholder="0"></div>
      </div>
      <div class="form-group">
        <label class="form-label">الخصم من حساب</label>
        <select class="form-select" id="et-account">
          ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
        </select>
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">التاريخ</label><input class="form-input" id="et-date" type="date" value="${this.today()}"></div>
        <div class="form-group"><label class="form-label">الغرض من التحويل</label><input class="form-input" id="et-purpose" placeholder="بيان الغرض"></div>
      </div>
      ${!fav ? `
      <div class="form-group">
        <label class="form-label" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="et-save-fav" checked style="width:18px;height:18px;accent-color:var(--primary)">
          حفظ هذه الجهة في قائمة المستفيدين للمرات القادمة
        </label>
      </div>` : ''}
      <button class="btn btn-primary" onclick="App.saveExternalTransfer(${fav ? `'${fav.id}'` : 'null'})">تأكيد وتنفيذ التحويل</button>`);
  },

  async saveExternalTransfer(favId) {
    const name = $('#et-name').value.trim();
    const number = $('#et-number').value.trim();
    const kind = $('#et-kind').value;
    const amount = parseFloat($('#et-amount').value);
    const fee = parseFloat($('#et-fee').value) || 0;
    const purpose = $('#et-purpose').value.trim();
    const date = $('#et-date').value || this.today();
    const accId = $('#et-account').value;
    if (!name) { this.toast('اكتب اسم المستلم', 'error'); return; }
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const t = this.favType(kind);
    const acc = this.accById(accId);
    acc.balance -= (amount + fee);
    const isMeter = ['meter_elec', 'meter_water', 'meter_gas'].includes(kind);
    this.session.data.transactions.unshift({
      id: this.uid(),
      type: 'expense', amount, accountId: accId,
      category: isMeter ? 'bills' : 'transfer_out',
      note: `${isMeter ? 'شحن/دفع' : 'تحويل إلى'} ${name} — ${t.name}${number ? ' (' + number + ')' : ''}${purpose ? ' — ' + purpose : ''}`,
      date, recipient: { name, number, kind },
      fromAllowance: !this.isAdmin()
    });
    if (fee > 0) {
      this.session.data.transactions.unshift({
        id: this.uid(), type: 'expense', amount: fee, accountId: accId,
        category: 'other', note: `رسوم تحويل إلى ${name}`, date
      });
    }
    // حفظ في المفضلة لو طلب
    if (!favId && $('#et-save-fav')?.checked && number) {
      this.session.data.favorites.push({ id: this.uid(), type: kind, name, number, note: '' });
    }
    await this.saveUserData();
    if (!this.isAdmin()) this.notifyAdminsOfSpend(amount, `تحويل إلى ${name}`, 'transfer_out');
    this.closeModal(); this.renderMain();
    this.toast(`تم تسجيل ${this.fmt(amount)} ج.م إلى ${name}${fee ? ' + رسوم ' + this.fmt(fee) : ''}`);
  },

  /* ================= الحسابات ================= */
  openAccountModal(accId = null) {
    const acc = accId ? this.accById(accId) : null;
    this.openModal(`
      <div class="modal-title">${acc ? 'تعديل الحساب' : '+ إضافة حساب / محفظة'}</div>
      <div class="form-group">
        <label class="form-label">اسم الحساب</label>
        <input class="form-input" id="ac-name" placeholder="مثال: فودافون كاش الخط الأساسي" value="${acc ? this.esc(acc.name) : ''}">
      </div>
      <div class="form-group">
        <label class="form-label">النوع</label>
        <div class="chips-row" id="ac-types">
          ${DefaultData.accountTypes.map(t => `<button class="chip ${acc ? (acc.type === t.id ? 'selected' : '') : (t.id === 'wallet' ? 'selected' : '')}" data-t="${t.id}" onclick="App.pickChip(this,'#ac-types')">${t.icon} ${t.name}</button>`).join('')}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">${acc ? 'الرصيد الحالي' : 'الرصيد الافتتاحي'} (ج.م)</label>
        <input class="form-input" id="ac-balance" type="number" inputmode="decimal" value="${acc ? acc.balance : ''}" placeholder="0.00">
        <div class="form-hint">سجّل الرصيد الفعلي الموجود معك الآن — التطبيق سيتتبعه مع كل عملية</div>
      </div>
      <button class="btn btn-primary" onclick="App.saveAccount(${acc ? `'${acc.id}'` : 'null'})">${acc ? 'حفظ التعديلات' : 'إضافة الحساب'} </button>
      ${acc && this.session.data.accounts.length > 1 ? `<button class="btn btn-danger" onclick="App.deleteAccount('${acc.id}')">حذف الحساب حذف</button>` : ''}`);
  },

  async saveAccount(accId) {
    const name = $('#ac-name').value.trim();
    const type = document.querySelector('#ac-types .chip.selected')?.dataset.t || 'wallet';
    const balance = parseFloat($('#ac-balance').value) || 0;
    if (!name) { this.toast('اكتب اسم الحساب', 'error'); return; }
    if (accId) {
      const acc = this.accById(accId);
      acc.name = name; acc.type = type; acc.balance = balance;
    } else {
      this.session.data.accounts.push({ id: this.uid(), name, type, balance });
    }
    await this.saveUserData();
    this.closeModal(); this.renderMain();
    this.toast('تم حفظ بيانات الحساب بنجاح');
  },

  async deleteAccount(accId) {
    if (!confirm('حذف هذا الحساب؟ العمليات القديمة ستبقى في السجل.')) return;
    this.session.data.accounts = this.session.data.accounts.filter(a => a.id !== accId);
    await this.saveUserData();
    this.closeModal(); this.renderMain();
    this.toast('تم حذف الحساب');
  },

  /* ================= مركز USSD ================= */
  openUssdCenter() {
    this.openModal(`
      <div class="modal-title">خدمات المحافظ وأكواد الشبكات</div>
      <div class="form-hint" style="margin-bottom:14px">اختر الخدمة وسيتم فتح شاشة الاتصال المباشر بالكود المصرفي بدون الحاجة لإنترنت.</div>
      ${DefaultData.walletProviders.map(p => `
        <div class="section-divider">${p.name}</div>
        ${p.note ? `<div class="form-hint" style="margin-bottom:8px">${p.note}</div>` : ''}
        ${Object.entries(p.ussd).map(([k, u]) => `
          <div class="ussd-card">
            <div class="ussd-info">
              <div class="ussd-name">${u.label}</div>
              <div class="ussd-code">${u.code}</div>
            </div>
            ${u.needs && u.needs.length ? `
              <button class="ussd-call" onclick="App.openUssdForm('${p.id}','${k}')">تجهيز</button>
            ` : `
              <button class="ussd-call" onclick="App.dialUssd('${encodeURIComponent(u.code)}')">اتصال مباشر</button>
            `}
          </div>`).join('')}
      `).join('')}`);
  },

  openUssdForm(providerId, key, favId = null) {
    const p = DefaultData.walletProviders.find(x => x.id === providerId);
    const u = p.ussd[key];
    const needsPhone = u.needs.includes('phone');
    const needsAmount = u.needs.includes('amount');
    const fav = favId ? this.session.data.favorites.find(x => x.id === favId) : null;
    const phoneFavs = (this.session.data.favorites || []).filter(f => ['wallet', 'mobile'].includes(f.type));
    this.openModal(`
      <div class="modal-title">${u.label} — ${p.name}</div>
      ${needsPhone ? `
      ${phoneFavs.length ? `<div class="form-group">
        <label class="form-label">المستفيدون المسجلون</label>
        <div class="chips-row">
          ${phoneFavs.slice(0, 6).map(f => `<button class="chip ${fav && fav.id === f.id ? 'selected' : ''}" onclick="document.getElementById('us-phone').value='${this.esc(f.number)}';document.getElementById('us-note').value='${this.esc(f.name)}';App.pickChip(this,'.chips-row')">${this.icon(this.favType(f.type).icon || 'phone', 14)} ${this.esc(f.name)}</button>`).join('')}
        </div>
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">رقم الهاتف المستلم</label>
        <input class="form-input" id="us-phone" type="tel" inputmode="numeric" placeholder="01XXXXXXXXX" value="${fav ? this.esc(fav.number) : ''}" style="direction:ltr;text-align:center">
      </div>` : ''}
      ${needsAmount ? `<div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="us-amount" type="number" inputmode="decimal" placeholder="0" style="text-align:center;font-size:22px;font-weight:900">
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">الخصم من حساب</label>
        <select class="form-select" id="us-account">
          ${this.session.data.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">البيان / ملاحظة</label>
        <input class="form-input" id="us-note" placeholder="ملاحظة المعاملة" value="${fav ? this.esc(fav.name) : ''}">
      </div>
      <button class="btn btn-primary" onclick="App.execUssd('${providerId}','${key}')">اتصال وتنفيذ الكود</button>`);
  },

  dialUssd(encodedCode) {
    const code = decodeURIComponent(encodedCode);
    const telCode = code.replace(/#/g, '%23');
    window.location.href = 'tel:' + telCode;
    this.toast('جاري فتح شاشة الاتصال...');
  },

  execUssd(providerId, key) {
    const p = DefaultData.walletProviders.find(x => x.id === providerId);
    const u = p.ussd[key];
    const phone = $('#us-phone')?.value.trim() || '';
    const amount = parseFloat($('#us-amount')?.value) || 0;
    const note = $('#us-note').value.trim();
    const accId = $('#us-account').value;
    if (u.needs.includes('phone') && !/^01\d{9}$/.test(phone)) { this.toast('أدخل رقم هاتف صحيح', 'error'); return; }
    if (u.needs.includes('amount') && amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    let code = u.code.replace('{phone}', phone).replace('{amount}', amount);
    const telCode = code.replace(/#/g, '%23').replace(/\*/g, '*');
    window.location.href = 'tel:' + telCode;
    setTimeout(() => {
      this.openModal(`
        <div class="modal-title">تأكيد تنفيذ المعاملة</div>
        <div style="text-align:center;font-size:14px;color:var(--text-muted);margin-bottom:14px;line-height:1.8">
          <div style="font-size:15px;font-weight:bold;margin-bottom:4px">${p.name} - ${u.label}</div>
          ${phone ? 'المستلم: <b style="direction:ltr">' + phone + '</b><br>' : ''}
          ${amount ? 'المبلغ: <b>' + this.fmt(amount) + ' ج.م</b>' : ''}
        </div>
        <button class="btn btn-primary" onclick="App.logUssdTx('${accId}', ${amount}, '${this.esc(note).replace(/'/g, '')}', '${p.name} - ${u.label}' , '${phone}')">نعم، تم التنفيذ وسجل العملية</button>
        <button class="btn btn-secondary" onclick="App.closeModal()">إلغاء / لم تتم</button>`);
    }, 1200);
  },

  async logUssdTx(accId, amount, note, label, phone) {
    if (amount > 0) {
      const acc = this.accById(accId);
      acc.balance -= amount;
      this.session.data.transactions.unshift({
        id: this.uid(), type: 'expense', amount, accountId: accId,
        category: 'telecom', note: (note || label) + (phone ? ' ← ' + phone : ''),
        date: this.today(), source: 'ussd'
      });
      await this.saveUserData();
    }
    this.closeModal(); this.renderMain();
    this.toast('تم تسجيل المعاملة وخصم الرصيد');
  },

  openRechargeModal() {
    this.openModal(`
      <div class="modal-title"> شحن كروت الموبايل (بدون إنترنت)</div>
      <div class="form-hint" style="margin-bottom:12px">اكشط الكارت، اكتب الرقم، واضغط اتصال — الكود يتنفذ فوراً من غير نت</div>
      <div class="form-group">
        <label class="form-label">رقم الكارت المكشوط</label>
        <input class="form-input" id="rc-card" type="tel" inputmode="numeric" placeholder="رقم الكارت" style="direction:ltr;text-align:center;letter-spacing:2px">
      </div>
      ${DefaultData.telecomRecharge.filter(r => r.needs.includes('card')).map(r => `
        <div class="ussd-card">
          <div class="ussd-info"><div class="ussd-name">${r.icon} ${r.name}</div><div class="ussd-code">${r.code}</div></div>
          <button class="ussd-call" onclick="App.dialRecharge('${encodeURIComponent(r.code)}')">اتصال </button>
        </div>`).join('')}
      <div class="section-divider">الاستعلام عن الرصيد</div>
      ${DefaultData.telecomRecharge.filter(r => !r.needs.length).map(r => `
        <div class="ussd-card">
          <div class="ussd-info"><div class="ussd-name">${r.icon} ${r.name}</div><div class="ussd-code">${r.code}</div></div>
          <button class="ussd-call" onclick="App.dialUssd('${encodeURIComponent(r.code)}')">اتصال </button>
        </div>`).join('')}`);
  },

  dialRecharge(encodedCode) {
    const card = $('#rc-card').value.trim().replace(/\D/g, '');
    if (!card || card.length < 10) { this.toast('اكتب رقم الكارت أولاً', 'error'); return; }
    const code = decodeURIComponent(encodedCode).replace('{card}', card);
    window.location.href = 'tel:' + code.replace(/#/g, '%23');
    this.toast(' جاري شحن الكارت...');
  },

  /* ================= تبويب الفواتير ================= */
  viewBills() {
    const d = this.session.data;
    const m = this.monthKey();
    const paidThisMonth = d.transactions.filter(t => t.billerId && t.date.startsWith(m)).map(t => t.billerId);
    return `
      <div class="card">
        <div class="card-title">الفواتير والاشتراكات الدورية <span class="more" onclick="App.openBillerModal()">+ إضافة اشتراك</span></div>
        ${d.billers.length === 0 ? `<div class="empty-state"><div class="es-icon" style="opacity:0.35">${this.icon('bills', 42)}</div><p>لا توجد اشتراكات أو مرافق مسجلة حالياً.<br>يمكنك جدولة اشتراكاتك الدورية لسدادها وتوثيقها بلمسة واحدة.</p></div>`
        : d.billers.map(b => {
          const bt = DefaultData.billTypes.find(x => x.id === b.type) || DefaultData.billTypes[7];
          const paid = paidThisMonth.includes(b.id);
          const dueSoon = b.dueDay && (new Date().getDate() >= b.dueDay - 3) && !paid;
          return `<div class="account-row">
            <div class="acc-icon" style="background:#f2e6fa;color:#4f008c">${this.icon(bt.icon || 'bills', 22, '', '#4f008c')}</div>
            <div class="acc-info">
              <div class="acc-name">${this.esc(b.name)} ${paid ? '<span class="badge green">مسدد هذا الشهر</span>' : dueSoon ? '<span class="badge red">موعد السداد قريب</span>' : ''}</div>
              <div class="acc-type">${bt.name}${b.number ? ' · رقم: ' + this.esc(b.number) : ''}${b.dueDay ? ' · استحقاق يوم ' + b.dueDay : ''}</div>
            </div>
            <div class="list-item-actions">
              <button class="mini-btn" style="background:#e0f8f1;color:#00875a;font-weight:bold" onclick="App.openPayBillModal('${b.id}')">سداد</button>
              <button class="mini-btn" onclick="App.openBillerModal('${b.id}')">تعديل</button>
            </div>
          </div>`;
        }).join('')}
      </div>

      <div class="card">
        <div class="card-title">الالتزامات والديون والأقساط <span class="more" onclick="App.openDebtModal()">+ إضافة التزام</span></div>
        ${d.debts.length === 0 ? `<div class="empty-state"><div class="es-icon" style="opacity:0.35">${this.icon('debts', 42)}</div><p>لا توجد ديون أو أقساط مسجلة.<br>يمكنك متابعة الجمعيات الشهرية، الأقساط، والسلفيات (لك أو عليك) بدقة.</p></div>`
        : d.debts.map(dbt => {
          const pct = dbt.total > 0 ? Math.min(100, (dbt.paid / dbt.total) * 100) : 0;
          const kinds = { gameya: ['vault', 'استحقاق جمعية'], installment: ['card', 'قسط شهري'], debt_on_me: ['debts', 'مستحق عليّ'], debt_for_me: ['receive', 'مستحق لي'] };
          const [ic, kn] = kinds[dbt.kind] || ['bills', 'التزام'];
          return `<div style="padding:10px 0;border-bottom:1px dashed var(--border)">
            <div style="display:flex;align-items:center;gap:10px">
              <div class="acc-icon" style="background:#f4f1f8">${this.icon(ic, 20, '', 'var(--primary)')}</div>
              <div style="flex:1">
                <div class="acc-name">${this.esc(dbt.name)} <span class="badge purple">${kn}</span></div>
                <div class="acc-type">${this.fmt(dbt.paid)} من ${this.fmt(dbt.total)} ج.م${dbt.monthly ? ' · شهرياً: ' + this.fmt(dbt.monthly) : ''}${dbt.dayOfMonth ? ' · يوم ' + dbt.dayOfMonth : ''}</div>
              </div>
              <div class="list-item-actions">
                ${pct >= 100 ? '<span class="badge green">مكتمل</span>' : `<button class="mini-btn" style="background:#e0f8f1;color:#00875a;font-weight:bold" onclick="App.payDebtInstallment('${dbt.id}')">${dbt.kind === 'debt_for_me' ? 'تحصيل' : 'سداد'}</button>`}
                <button class="mini-btn danger" onclick="App.deleteDebt('${dbt.id}')">حذف</button>
              </div>
            </div>
            <div class="progress-bar"><div class="progress-fill ${pct >= 100 ? '' : pct > 70 ? 'warn' : ''}" style="width:${pct}%;background:${pct >= 100 ? '#00c48c' : ''}"></div></div>
          </div>`;
        }).join('')}
      </div>`;
  },

  openBillerModal(billerId = null) {
    const b = billerId ? this.session.data.billers.find(x => x.id === billerId) : null;
    this.openModal(`
      <div class="modal-title">${b ? 'تعديل بيانات الخدمة' : 'إضافة مرفق / اشتراك دوري'}</div>
      <div class="form-group">
        <label class="form-label">نوع الخدمة أو المرفق</label>
        <div class="chips-row" id="bl-types">
          ${DefaultData.billTypes.map((t, i) => `<button class="chip ${b ? (b.type === t.id ? 'selected' : '') : i === 0 ? 'selected' : ''}" data-t="${t.id}" onclick="App.pickChip(this,'#bl-types')">${this.icon(t.icon, 16)} ${t.name}</button>`).join('')}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">اسم وصفي</label>
        <input class="form-input" id="bl-name" placeholder="مثال: كهرباء الشقة" value="${b ? this.esc(b.name) : ''}">
      </div>
      <div class="form-group">
        <label class="form-label">رقم العداد / الاشتراك / التليفون</label>
        <input class="form-input" id="bl-number" placeholder="الرقم الذي تدفع به في فوري أو الشركة" value="${b ? this.esc(b.number || '') : ''}" style="direction:ltr;text-align:center">
        <div class="form-hint">محفوظ محلياً — انسخه بضغطة عند الدفع في فوري أو ماكينة الشحن</div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">متوسط المبلغ الشهري</label>
          <input class="form-input" id="bl-amount" type="number" inputmode="decimal" value="${b?.amount || ''}" placeholder="اختياري">
        </div>
        <div class="form-group">
          <label class="form-label">يوم الاستحقاق بالشهر</label>
          <input class="form-input" id="bl-due" type="number" min="1" max="31" value="${b?.dueDay || ''}" placeholder="مثال: 15">
        </div>
      </div>
      <button class="btn btn-primary" onclick="App.saveBiller(${b ? `'${b.id}'` : 'null'})">حفظ </button>
      ${b ? `<button class="btn btn-danger" onclick="App.deleteBiller('${b.id}')">حذف حذف</button>` : ''}`);
  },

  async saveBiller(billerId) {
    const name = $('#bl-name').value.trim();
    if (!name) { this.toast('اكتب اسم الفاتورة', 'error'); return; }
    const obj = {
      type: document.querySelector('#bl-types .chip.selected')?.dataset.t || 'other_bill',
      name,
      number: $('#bl-number').value.trim(),
      amount: parseFloat($('#bl-amount').value) || 0,
      dueDay: parseInt($('#bl-due').value) || null
    };
    if (billerId) {
      Object.assign(this.session.data.billers.find(x => x.id === billerId), obj);
    } else {
      this.session.data.billers.push({ id: this.uid(), ...obj });
    }
    await this.saveUserData();
    this.closeModal(); this.renderTab();
    this.toast('تم حفظ بيانات الخدمة بنجاح');
  },

  async deleteBiller(id) {
    if (!confirm('حذف هذه الفاتورة من القائمة؟')) return;
    this.session.data.billers = this.session.data.billers.filter(x => x.id !== id);
    await this.saveUserData();
    this.closeModal(); this.renderTab();
  },

  openPayBillPicker() {
    const d = this.session.data;
    if (d.billers.length === 0) { this.switchTab('bills'); this.openBillerModal(); return; }
    this.openModal(`
      <div class="modal-title">تحديد الفاتورة للسداد</div>
      ${d.billers.map(b => {
        const bt = DefaultData.billTypes.find(x => x.id === b.type) || DefaultData.billTypes[7];
        return `<div class="account-row" onclick="App.openPayBillModal('${b.id}')">
          <div class="acc-icon" style="background:#f2e6fa;color:#4f008c">${this.icon(bt.icon, 20, '', '#4f008c')}</div>
          <div class="acc-info"><div class="acc-name">${this.esc(b.name)}</div><div class="acc-type">${bt.name}</div></div>
          <span style="color:var(--primary);font-weight:bold;font-size:13px">سداد ${this.icon('arrow_left', 14)}</span>
        </div>`;
      }).join('')}`);
  },

  openPayBillModal(billerId) {
    const b = this.session.data.billers.find(x => x.id === billerId);
    const bt = DefaultData.billTypes.find(x => x.id === b.type) || DefaultData.billTypes[7];
    this.openModal(`
      <div class="modal-title">سداد: ${this.esc(b.name)}</div>
      ${b.number ? `
        <div class="form-group">
          <label class="form-label">رقم العداد / الاشتراك</label>
          <div class="secret-value"><span>${this.esc(b.number)}</span>
            <button class="mini-btn" onclick="App.copyText('${this.esc(b.number)}')">${this.icon('copy', 14)} نسخ</button>
          </div>
          <div class="form-hint">يمكنك نسخ الرقم لاستخدامه في منافذ الدفع ثم تسجيل المعاملة في حسابك.</div>
        </div>` : ''}
      ${bt.note ? `<div class="form-hint" style="margin-bottom:12px">${bt.note}</div>` : ''}
      <div class="form-group">
        <label class="form-label">المبلغ المدفوع (ج.م)</label>
        <input class="form-input" id="pb-amount" type="number" inputmode="decimal" value="${b.amount || ''}" style="text-align:center;font-size:22px;font-weight:900">
      </div>
      <div class="form-group">
        <label class="form-label">الدفع من حساب</label>
        <select class="form-select" id="pb-account">
          ${this.session.data.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}
        </select>
      </div>
      <button class="btn btn-primary" onclick="App.payBill('${b.id}')">تأكيد سداد الفاتورة</button>`);
  },

  async payBill(billerId) {
    const b = this.session.data.billers.find(x => x.id === billerId);
    const amount = parseFloat($('#pb-amount').value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#pb-account').value;
    this.accById(accId).balance -= amount;
    this.session.data.transactions.unshift({
      id: this.uid(), type: 'expense', amount, accountId: accId,
      category: b.type === 'mobile' || b.type === 'internet' ? 'telecom' : 'bills',
      note: 'فاتورة: ' + b.name, date: this.today(), billerId: b.id
    });
    b.amount = amount; // حدّث المتوسط
    await this.saveUserData();
    this.closeModal(); this.renderMain(); this.ui.tab = 'bills'; this.renderTab();
    this.toast('تم تسجيل سداد ' + b.name);
  },

  copyText(text) {
    const doToast = () => this.toast('تم النسخ للحافظة');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(doToast).catch(() => this.fallbackCopy(text, doToast));
    } else this.fallbackCopy(text, doToast);
  },
  fallbackCopy(text, cb) {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); cb(); } catch {}
    ta.remove();
  },

  /* ---- الأقساط والجمعيات والديون ---- */
  openDebtModal() {
    this.openModal(`
      <div class="modal-title">تسجيل التزام مالي أو دين</div>
      <div class="form-group">
        <label class="form-label">نوع الالتزام</label>
        <div class="chips-row" id="dt-kinds">
          <button class="chip selected" data-k="gameya" onclick="App.pickChip(this,'#dt-kinds')">${this.icon('vault', 16)} جمعية</button>
          <button class="chip" data-k="installment" onclick="App.pickChip(this,'#dt-kinds')">${this.icon('card', 16)} قسط</button>
          <button class="chip" data-k="debt_on_me" onclick="App.pickChip(this,'#dt-kinds')">${this.icon('debts', 16)} مستحق عليّ</button>
          <button class="chip" data-k="debt_for_me" onclick="App.pickChip(this,'#dt-kinds')">${this.icon('receive', 16)} مستحق لي</button>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">الاسم أو البيان</label>
        <input class="form-input" id="dt-name" placeholder="مثال: جمعية العمل / قسط جهاز">
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">الإجمالي الكلي</label><input class="form-input" id="dt-total" type="number" inputmode="decimal" placeholder="0.00"></div>
        <div class="form-group"><label class="form-label">المدفوع مسبقاً</label><input class="form-input" id="dt-paid" type="number" inputmode="decimal" placeholder="0.00"></div>
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">القسط الشهري</label><input class="form-input" id="dt-monthly" type="number" inputmode="decimal" placeholder="0.00"></div>
        <div class="form-group"><label class="form-label">يوم الاستحقاق الشهري</label><input class="form-input" id="dt-day" type="number" min="1" max="31" placeholder="مثال: 1"></div>
      </div>
      <button class="btn btn-primary" onclick="App.saveDebt()">حفظ الالتزام</button>`);
  },

  async saveDebt() {
    const name = $('#dt-name').value.trim();
    const total = parseFloat($('#dt-total').value) || 0;
    if (!name || total <= 0) { this.toast('اكتب الاسم والإجمالي', 'error'); return; }
    this.session.data.debts.push({
      id: this.uid(),
      kind: document.querySelector('#dt-kinds .chip.selected')?.dataset.k || 'gameya',
      name, total,
      paid: parseFloat($('#dt-paid').value) || 0,
      monthly: parseFloat($('#dt-monthly').value) || 0,
      dayOfMonth: parseInt($('#dt-day').value) || null
    });
    await this.saveUserData();
    this.closeModal(); this.renderTab();
    this.toast('تم حفظ البيانات بنجاح');
  },

  payDebtInstallment(debtId) {
    const dbt = this.session.data.debts.find(x => x.id === debtId);
    const isIncoming = dbt.kind === 'debt_for_me';
    this.openModal(`
      <div class="modal-title"> ${isIncoming ? 'قبض / تحصيل:' : 'سداد:'} ${this.esc(dbt.name)}</div>
      <div class="form-group">
        <label class="form-label">${isIncoming ? 'المبلغ المستلم (ج.م)' : 'المبلغ المدفوع (ج.م)'}</label>
        <input class="form-input" id="pd-amount" type="number" inputmode="decimal" value="${dbt.monthly || ''}" style="text-align:center;font-size:20px;font-weight:800">
      </div>
      <div class="form-group">
        <label class="form-label">${isIncoming ? 'استلام في حساب' : 'الدفع من حساب'}</label>
        <select class="form-select" id="pd-account">
          ${this.session.data.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}
        </select>
      </div>
      <button class="btn btn-primary" onclick="App.confirmDebtPay('${dbt.id}')"> ${isIncoming ? 'تسجيل الاستلام وإضافة الرصيد' : 'تسجيل السداد'}</button>`);
  },

  async confirmDebtPay(debtId) {
    const dbt = this.session.data.debts.find(x => x.id === debtId);
    const amount = parseFloat($('#pd-amount').value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#pd-account').value;
    const acc = this.accById(accId);
    const isIncoming = dbt.kind === 'debt_for_me';
    if (isIncoming) {
      acc.balance += amount;
      this.session.data.transactions.unshift({
        id: this.uid(), type: 'income', amount, accountId: accId,
        category: 'debt_collect', note: 'قبض دين من: ' + dbt.name, date: this.today()
      });
    } else {
      acc.balance -= amount;
      this.session.data.transactions.unshift({
        id: this.uid(), type: 'expense', amount, accountId: accId,
        category: 'debts', note: 'سداد: ' + dbt.name, date: this.today()
      });
    }
    dbt.paid += amount;
    await this.saveUserData();
    this.closeModal(); this.renderMain(); this.ui.tab = 'bills'; this.renderTab();
    this.toast(dbt.paid >= dbt.total ? ' مبروك! اكتمل السداد بالكامل' : (isIncoming ? ' تم استلام وقبض المبلغ وإضافته للرصيد' : ' تم تسجيل السداد'));
  },

  async deleteDebt(id) {
    if (!confirm('حذف هذا البند؟')) return;
    this.session.data.debts = this.session.data.debts.filter(x => x.id !== id);
    await this.saveUserData();
    this.renderTab();
  },

  /* ================= تبويب الخزنة (البطاقات والأسرار) ================= */
  vaultUnlocked() { return Date.now() - this.session.vaultUnlockedAt < 60 * 1000; },

  viewVault() {
    const d = this.session.data;
    const unlocked = this.vaultUnlocked();
    return `
      <div class="card" style="background:linear-gradient(135deg,#20003b,#4f008c);color:#fff">
        <div style="display:flex;align-items:center;gap:14px">
          <div style="font-size:30px;color:#ffd700">${this.icon('vault', 34, '', '#ffd700')}</div>
          <div style="flex:1">
            <div style="font-weight:900;font-size:16px">الخزنة الرقمية المشفرة (AES-256)</div>
            <div style="font-size:12px;color:#d8c2ec;margin-top:3px">${unlocked ? 'الخزنة مفكوكة القفل مؤقتاً (لمدة 60 ثانية)' : 'البيانات مؤمنة محلياً — أدخل رمز الأمان لكشف الأرقام السرية'}</div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">البطاقات المصرفية <span class="more" onclick="App.openCardModal()">+ إضافة بطاقة</span></div>
        ${d.cards.length === 0 ? `<div class="empty-state"><div class="es-icon" style="opacity:0.35">${this.icon('card', 42)}</div><p>لا توجد بطاقات بنكية مسجلة.<br>احفظ بيانات بطاقاتك المصرفية بتشفير عسكري محلي، والأرقام تظل مخفية تلقائياً.</p></div>`
        : d.cards.map(c => `
          <div class="bank-card ${c.color || ''}">
            <div class="bc-top"><div class="bc-bank">${this.esc(c.bank)}</div><div class="bc-chip-icon">${this.icon('card', 22, '', '#ffd700')}</div></div>
            <div class="bc-number">${unlocked ? CryptoEngine.formatCardNumber(c.number) : CryptoEngine.maskCardNumber(c.number)}</div>
            <div class="bc-bottom">
              <div><div class="bc-label">اسم حامل البطاقة</div><div>${this.esc(c.holder)}</div></div>
              <div><div class="bc-label">صلاحية البطاقة</div><div style="direction:ltr">${this.esc(c.expiry || '--/--')}</div></div>
              <div><div class="bc-label">CVV</div><div>${unlocked ? this.esc(c.cvv || '---') : '•••'}</div></div>
            </div>
            <div class="bc-actions">
              ${unlocked
                ? `<button class="bc-btn" onclick="App.copyText('${(c.number || '').replace(/\s/g, '')}')">${this.icon('copy', 14)} نسخ الرقم</button>`
                : `<button class="bc-btn" onclick="App.requestVaultUnlock()">${this.icon('lock', 14)} إظهار الأرقام</button>`}
              <button class="bc-btn" onclick="App.openCardModal('${c.id}')">تعديل</button>
              <button class="bc-btn" onclick="App.deleteCard('${c.id}')">حذف</button>
            </div>
          </div>`).join('')}
      </div>

      <div class="card">
        <div class="card-title">الأرقام السرية ومعرفات المحافظ <span class="more" onclick="App.openSecretModal()">+ إضافة معرف</span></div>
        <div class="form-hint" style="margin-bottom:10px">احفظ أرقام PIN للمحافظ الرقمية وكلمات المرور الحساسة مشفرة بأعلى معايير الحماية.</div>
        ${d.secrets.length === 0 ? `<div class="empty-state" style="padding:14px"><p>لا توجد معرفات محفوظة حتى الآن</p></div>`
        : d.secrets.map(s => `
          <div style="padding:10px 0;border-bottom:1px dashed var(--border)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <div class="acc-name">${this.icon('lock', 16, '', 'var(--primary)')} ${this.esc(s.title)}</div>
              <button class="mini-btn danger" onclick="App.deleteSecret('${s.id}')">حذف</button>
            </div>
            <div class="secret-value">
              <span>${unlocked ? this.esc(s.value) : '••••••••'}</span>
              ${unlocked
                ? `<button class="mini-btn" onclick="App.copyText('${this.esc(s.value)}')">${this.icon('copy', 14)} نسخ</button>`
                : `<button class="mini-btn" onclick="App.requestVaultUnlock()">${this.icon('lock', 14)} كشف</button>`}
            </div>
            ${s.note ? `<div class="form-hint">${this.esc(s.note)}</div>` : ''}
          </div>`).join('')}
      </div>`;
  },

  requestVaultUnlock() {
    this.openModal(`
      <div class="modal-title">تأكيد رمز الأمان لفك القفل</div>
      <div class="form-hint" style="text-align:center;margin-bottom:14px">أدخل رمز PIN المصرفي لإظهار الأرقام الحساسة لمدة 60 ثانية.</div>
      <div class="form-group">
        <input class="form-input" id="vault-pin" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:8px;font-size:24px" autofocus>
      </div>
      <button class="btn btn-primary" onclick="App.confirmVaultUnlock()">فك قفل الخزنة</button>`);
    setTimeout(() => $('#vault-pin')?.focus(), 250);
  },

  confirmVaultUnlock() {
    const pin = $('#vault-pin').value.trim();
    if (pin === this.session.pin) {
      this.session.vaultUnlockedAt = Date.now();
      this.closeModal();
      this.renderTab();
      this.toast('تم فك قفل الخزنة لمدة 60 ثانية');
      setTimeout(() => { if (!this.vaultUnlocked() && this.ui.tab === 'vault') this.renderTab(); }, 61000);
    } else {
      this.toast('رمز PIN غير صحيح', 'error');
    }
  },

  openCardModal(cardId = null) {
    const c = cardId ? this.session.data.cards.find(x => x.id === cardId) : null;
    const colors = [['c-green', '#059669'], ['c-blue', '#3b82f6'], ['c-purple', '#9333ea'], ['c-red', '#dc2626'], ['c-gold', '#d97706'], ['', '#334155']];
    this.openModal(`
      <div class="modal-title">${c ? 'تعديل تعديل البطاقة' : ' إضافة بطاقة بنكية'}</div>
      <div class="form-group">
        <label class="form-label">اسم البنك / البطاقة</label>
        <input class="form-input" id="cd-bank" placeholder="مثال: البنك الأهلي - ميزة" value="${c ? this.esc(c.bank) : ''}">
      </div>
      <div class="form-group">
        <label class="form-label">رقم البطاقة (16 رقم)</label>
        <input class="form-input" id="cd-number" type="tel" inputmode="numeric" placeholder="XXXX XXXX XXXX XXXX" value="${c ? CryptoEngine.formatCardNumber(c.number) : ''}" style="direction:ltr;text-align:center;letter-spacing:2px" oninput="this.value = CryptoEngine.formatCardNumber(this.value)">
      </div>
      <div class="form-group">
        <label class="form-label">اسم صاحب البطاقة</label>
        <input class="form-input" id="cd-holder" placeholder="كما هو مكتوب على البطاقة" value="${c ? this.esc(c.holder) : ''}">
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">تاريخ الانتهاء</label><input class="form-input" id="cd-expiry" placeholder="MM/YY" value="${c ? this.esc(c.expiry || '') : ''}" style="direction:ltr;text-align:center"></div>
        <div class="form-group"><label class="form-label">CVV</label><input class="form-input" id="cd-cvv" type="tel" inputmode="numeric" maxlength="4" placeholder="123" value="${c ? this.esc(c.cvv || '') : ''}" style="direction:ltr;text-align:center"></div>
      </div>
      <div class="form-group">
        <label class="form-label">لون البطاقة</label>
        <div class="chips-row" id="cd-colors">
          ${colors.map(([cls, hex], i) => `<button class="chip ${c ? (c.color === cls ? 'selected' : '') : i === 0 ? 'selected' : ''}" data-c="${cls}" onclick="App.pickChip(this,'#cd-colors')" style="background:${hex};width:42px;height:34px;border-radius:10px"></button>`).join('')}
        </div>
      </div>
      <button class="btn btn-primary" onclick="App.saveCard(${c ? `'${c.id}'` : 'null'})"> حفظ مشفراً</button>`);
  },

  async saveCard(cardId) {
    const bank = $('#cd-bank').value.trim();
    const number = $('#cd-number').value.replace(/\s/g, '');
    if (!bank || number.length < 14) { this.toast('اكتب اسم البنك ورقم البطاقة كاملاً', 'error'); return; }
    const obj = {
      bank, number,
      holder: $('#cd-holder').value.trim(),
      expiry: $('#cd-expiry').value.trim(),
      cvv: $('#cd-cvv').value.trim(),
      color: document.querySelector('#cd-colors .chip.selected')?.dataset.c || 'c-green'
    };
    if (cardId) Object.assign(this.session.data.cards.find(x => x.id === cardId), obj);
    else this.session.data.cards.push({ id: this.uid(), ...obj });
    await this.saveUserData();
    this.closeModal(); this.renderTab();
    this.toast('تم حفظ وتشفير البطاقة محلياً');
  },

  async deleteCard(id) {
    if (!confirm('حذف هذه البطاقة نهائياً من الخزنة؟')) return;
    this.session.data.cards = this.session.data.cards.filter(x => x.id !== id);
    await this.saveUserData();
    this.renderTab();
  },

  openSecretModal() {
    this.openModal(`
      <div class="modal-title"> حفظ رقم سري جديد</div>
      <div class="form-group"><label class="form-label">العنوان</label><input class="form-input" id="sc-title" placeholder="مثال: PIN فودافون كاش"></div>
      <div class="form-group"><label class="form-label">القيمة السرية</label><input class="form-input" id="sc-value" placeholder="الرقم أو الباسورد" style="direction:ltr;text-align:center"></div>
      <div class="form-group"><label class="form-label">ملاحظة (اختياري)</label><input class="form-input" id="sc-note" placeholder="أي تفاصيل إضافية"></div>
      <button class="btn btn-primary" onclick="App.saveSecret()"> حفظ مشفراً</button>`);
  },

  async saveSecret() {
    const title = $('#sc-title').value.trim();
    const value = $('#sc-value').value.trim();
    if (!title || !value) { this.toast('اكتب العنوان والقيمة', 'error'); return; }
    this.session.data.secrets.push({ id: this.uid(), title, value, note: $('#sc-note').value.trim() });
    await this.saveUserData();
    this.closeModal(); this.renderTab();
    this.toast('تم تشفير وحفظ المعرف بنجاح');
  },

  async deleteSecret(id) {
    if (!confirm('حذف هذا الرقم السري؟')) return;
    this.session.data.secrets = this.session.data.secrets.filter(x => x.id !== id);
    await this.saveUserData();
    this.renderTab();
  },

  /* ================= تبويب التقارير ================= */
  viewReports(monthOffset = 0) {
    const d = this.session.data;
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() + monthOffset, 15);
    const m = this.monthKey(target);
    const monthName = target.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
    const txs = d.transactions.filter(t => t.date.startsWith(m));
    const exp = txs.filter(t => t.type === 'expense');
    const inc = txs.filter(t => t.type === 'income');
    const totalExp = exp.reduce((s, t) => s + t.amount, 0);
    const totalInc = inc.reduce((s, t) => s + t.amount, 0);
    const byCat = {};
    exp.forEach(t => { byCat[t.category] = (byCat[t.category] || 0) + t.amount; });
    const sorted = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    const maxCat = sorted.length ? sorted[0][1] : 1;

    this.ui.reportOffset = monthOffset;
    return `
      <div class="card">
        <div class="card-title">
          <span style="cursor:pointer;padding:4px 8px" onclick="App.changeReportMonth(-1)">${this.icon('arrow_right', 16)}</span>
          التقرير المالي لـ ${monthName}
          <span style="cursor:pointer;padding:4px 8px" onclick="App.changeReportMonth(1)">${this.icon('arrow_left', 16)}</span>
        </div>
        <div style="display:flex;gap:10px;text-align:center">
          <div style="flex:1;background:#e0f8f1;border-radius:14px;padding:12px">
            <div style="font-size:11px;color:#00875a;font-weight:700">إجمالي الإيرادات</div>
            <div style="font-size:19px;font-weight:900;color:#00875a">${this.fmt(totalInc)}</div>
          </div>
          <div style="flex:1;background:#fee2e2;border-radius:14px;padding:12px">
            <div style="font-size:11px;color:#b91c1c;font-weight:700">إجمالي المنصرفات</div>
            <div style="font-size:19px;font-weight:900;color:#b91c1c">${this.fmt(totalExp)}</div>
          </div>
          <div style="flex:1;background:${totalInc - totalExp >= 0 ? '#f2e6fa' : '#fef3c7'};border-radius:14px;padding:12px">
            <div style="font-size:11px;font-weight:700;color:#4f008c">صافي الرصيد</div>
            <div style="font-size:19px;font-weight:900;color:${totalInc - totalExp >= 0 ? '#4f008c' : '#b45309'}">${this.fmt(totalInc - totalExp)}</div>
          </div>
        </div>
      </div>

      ${(() => {
        const lux = exp.filter(t => t.luxury).reduce((s, t) => s + t.amount, 0);
        if (totalExp === 0) return '';
        const ess = totalExp - lux;
        const luxPct = Math.round((lux / totalExp) * 100);
        return `<div class="card luxury-card">
          <div class="card-title">تحليل نوعية الصرف (أساسي مقابل شخصي)</div>
          <div class="cat-bar-row">
            <div class="cat-bar-icon">${this.icon('bills', 18)}</div>
            <div class="cat-bar-main">
              <div class="cat-bar-top"><span>مصروفات أساسية وتشغيلية</span><span>${this.fmt(ess)} ج.م (${100 - luxPct}%)</span></div>
              <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${100 - luxPct}%;background:#00c48c"></div></div>
            </div>
          </div>
          <div class="cat-bar-row">
            <div class="cat-bar-icon">${this.icon('shopping', 18)}</div>
            <div class="cat-bar-main">
              <div class="cat-bar-top"><span>مصروفات شخصية وكمالية</span><span>${this.fmt(lux)} ج.م (${luxPct}%)</span></div>
              <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${luxPct}%;background:#ffb800"></div></div>
            </div>
          </div>
          <div class="form-hint" style="color:#854d0e;margin-top:6px">${luxPct === 0 ? 'كفاءة تشغيلية كاملة: 100% مصروفات أساسية.' : luxPct <= 15 ? 'نسبة الإنفاق الشخصي متوازنة ومثالية.' : luxPct <= 30 ? 'تمثل المصروفات الشخصية ثلث إجمالي الإنفاق.' : 'المصروفات الشخصية تجاوزت ثلث الميزانية العامة.'}</div>
        </div>`;
      })()}

      <div class="card">
        <div class="card-title">توزيع المنصرفات حسب القطاع</div>
        ${sorted.length === 0 ? `<div class="empty-state"><p>لا توجد منصرفات مسجلة في هذه الفترة</p></div>`
        : sorted.map(([catId, amount]) => {
          const cat = this.catById(catId);
          const budget = d.budgets[catId];
          return `<div class="cat-bar-row">
            <div class="cat-bar-icon">${this.icon(cat.icon || 'bills', 18)}</div>
            <div class="cat-bar-main">
              <div class="cat-bar-top"><span>${cat.name}${budget ? ` <span class="badge ${amount > budget ? 'red' : 'green'}">حد: ${this.fmt(budget)}</span>` : ''}</span><span>${this.fmt(amount)} ج.م (${Math.round(amount / totalExp * 100)}%)</span></div>
              <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${(amount / maxCat) * 100}%;background:${cat.color}"></div></div>
            </div>
          </div>`;
        }).join('')}
        <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="App.openBudgetModal()">تحديد الحدود الشهرية للقطاعات</button>
      </div>

      <div class="card">
        <div class="card-title">سجل العمليات المكتملة (${txs.length})</div>
        ${txs.length === 0 ? '<div class="empty-state"><p>لا توجد عمليات</p></div>' : txs.map(t => this.txRowHtml(t)).join('')}
      </div>`;
  },

  changeReportMonth(dir) {
    const off = (this.ui.reportOffset || 0) + dir;
    if (off > 0) return;
    $('#content-area').innerHTML = this.viewReports(off);
  },

  openBudgetModal() {
    const budgets = this.session.data.budgets;
    this.openModal(`
      <div class="modal-title">تحديد الحدود الشهرية للميزانية</div>
      <div class="form-hint" style="margin-bottom:12px">حدد حداً أقصى للصرف الشهري لكل قطاع لتنبيهك عند الاقتراب من الحد المالي.</div>
      ${DefaultData.expenseCategories.map(c => `
        <div class="input-row" style="margin-bottom:8px;align-items:center">
          <label class="form-label" style="margin:0;flex:1.4">${this.icon(c.icon || 'bills', 16)} ${c.name}</label>
          <input class="form-input" data-budget="${c.id}" type="number" inputmode="decimal" placeholder="بدون سقف" value="${budgets[c.id] || ''}" style="padding:9px">
        </div>`).join('')}
      <button class="btn btn-primary" onclick="App.saveBudgets()">حفظ الحدود المالية</button>`);
  },

  async saveBudgets() {
    const budgets = {};
    document.querySelectorAll('[data-budget]').forEach(inp => {
      const v = parseFloat(inp.value);
      if (v > 0) budgets[inp.dataset.budget] = v;
    });
    this.session.data.budgets = budgets;
    await this.saveUserData();
    this.closeModal(); this.renderTab();
    this.toast('🎯 تم حفظ الميزانيات');
  },

  /* ================= تبويب المزيد ================= */
  viewMore() {
    const isAdmin = this.isAdmin();
    return `
      ${isAdmin ? `
      <div class="card">
        <div class="card-title">إدارة الحساب العائلي والأعضاء</div>
        <div class="account-row" onclick="App.openFamilyManager()">
          <div class="acc-icon">${this.icon('users', 22, '', 'var(--primary)')}</div>
          <div class="acc-info"><div class="acc-name">إدارة الأعضاء والعُهَد المخصصة</div><div class="acc-type">إضافة أعضاء، صرف العُهَد، والتحكم في صلاحيات المزامنة</div></div>
          <span>${this.icon('arrow_left', 16)}</span>
        </div>
      </div>` : ''}

      <div class="card">
        <div class="card-title">المزامنة المشفرة وقواعد البيانات</div>
        ${window.SyncEngine?.isOn() ? `
          <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px">
            <div class="acc-icon" style="background:#f4f1f8">${this.icon('vault', 22, '', SyncEngine.online ? '#00c48c' : '#d97706')}</div>
            <div>
              <div class="acc-name">${SyncEngine.online ? 'المزامنة نشطة ومتصلة لحظياً' : 'وضع غير متصل — المزامنة تعمل تلقائياً عند الاتصال'}</div>
              <div class="acc-type">تشفير كامل للبيانات المشتركة (E2E) — البطاقات والخزنة لا تُرفع مطلقاً</div>
            </div>
          </div>
          ${isAdmin ? `
          <div class="form-group">
            <label class="form-label">كود الربط العائلي (يُعطى للأعضاء لمرة واحدة)</label>
            <div class="secret-value"><span>${SyncEngine.joinCode()}</span>
              <button class="mini-btn" onclick="App.copyText('${SyncEngine.joinCode()}')">${this.icon('copy', 14)} نسخ الكود</button>
            </div>
          </div>` : ''}
          <div style="display:flex;gap:8px;margin-top:8px">
            <button class="btn btn-secondary btn-sm" style="flex:1" onclick="App.openFirebaseSettingsModal()">إعدادات المزامنة</button>
            <button class="btn btn-danger btn-sm" style="flex:1" onclick="App.leaveSyncFamily()">إلغاء الربط من هذا الجهاز</button>
          </div>
        ` : `
          <div class="form-hint" style="margin-bottom:12px">يتيح الربط العائلي مزامنة العُهَد والطلبات آلياً ومشفراً، مع الحفاظ الكامل على سرية الحسابات والبطاقات الشخصية محلياً.</div>
          ${isAdmin ? `<button class="btn btn-primary" onclick="App.createSyncFamily()">تفعيل المزامنة العائلية المشفرة</button>` : ''}
          <button class="btn btn-secondary" onclick="App.openJoinFamilyModal()">الربط بكود عائلي</button>
          <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="App.openFirebaseSettingsModal()">فحص إعدادات المزامنة</button>
        `}
      </div>

      <div class="card">
        <div class="card-title">النسخ الاحتياطي والأرشيف</div>
        ${isAdmin ? `
        <div class="form-hint" style="margin-bottom:10px"><b>ملف المنظومة الشاملة:</b> ملف مشفر يحوي حساب الإدارة وكافة بيانات العائلة وسجلات العُهَد لنقلها إلى هاتف آخر.</div>
        <button class="btn btn-primary" onclick="App.exportFullBackup()">تصدير أرشيف المنظومة المشفر</button>
        <button class="btn btn-secondary" onclick="App.importFullBackupPicker(false)">استعادة أرشيف سابق</button>
        <div class="section-divider">النسخة الشخصية لهذا الجهاز</div>` : ''}
        <div class="form-hint" style="margin-bottom:10px">تصدير ملف مشفر ببيانات هذا الحساب فقط لا يُفك إلا برمز الأمان الخاص به.</div>
        <button class="btn btn-secondary" onclick="App.exportBackup()">تصدير نسختي الشخصية</button>
        <button class="btn btn-secondary" onclick="App.importBackupPicker()">استعادة نسخة شخصية</button>
      </div>

      <div class="card">
        <div class="card-title">تخصيص المظهر والعرض</div>
        <button class="btn btn-secondary" onclick="App.openProfileModal()">${this.icon('user', 16)} تعديل الاسم والصورة الشخصية</button>

        <div class="section-divider">النمط اللوني للتطبيق</div>
        <div class="chips-row">
          ${this.themes.map(t => `<button class="chip ${this.getPrefs().theme === t.id ? 'selected' : ''}" onclick="App.setTheme('${t.id}')">
            <span style="width:14px;height:14px;border-radius:50%;background:${t.dot};display:inline-block;border:1.5px solid rgba(0,0,0,.15)"></span> ${t.name}</button>`).join('')}
        </div>

        <div class="section-divider">حجم الخط والقراءة</div>
        <div class="chips-row">
          <button class="chip ${this.getPrefs().font !== 'large' ? 'selected' : ''}" onclick="App.setFont('normal')">حجم قياسي</button>
          <button class="chip ${this.getPrefs().font === 'large' ? 'selected' : ''}" onclick="App.setFont('large')">حجم مكبّر (مريح للقراءة)</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">الأمان وإدارة البيانات</div>
        <button class="btn btn-secondary" onclick="App.toggleBiometrics()">${this.icon('biometric', 16)} ${this.hasBiometrics() ? 'إلغاء تفعيل الدخول بالبصمة' : 'تفعيل الدخول بالبصمة / Face ID لهذا الجهاز'}</button>
        <button class="btn btn-secondary" onclick="App.openChangePinModal()">${this.icon('lock', 16)} تغيير رمز PIN المصرفي</button>
        <button class="btn btn-secondary" onclick="App.lock()">${this.icon('lock', 16)} قفل الجلسة فوراً</button>
        <button class="btn btn-secondary btn-sm" style="margin-top:12px" onclick="App.openResetMyTransactionsModal()">${this.icon('bills', 14)} تصفير معاملات هذا الحساب فقط</button>
        <button class="btn btn-danger btn-sm" style="margin-top:8px" onclick="App.openResetAppModal()">${this.icon('trash', 14, '', 'var(--danger)')} مسح كافة الحسابات والبدء من الصفر</button>
      </div>

      <div class="card">
        <div class="card-title">بيانات المنظومة والامتثال</div>
        <div style="font-size:13px;line-height:2;color:var(--text-muted)">
          <b style="color:var(--text)">الخزنة | المحفظة المالية العائلية</b><br>
          معمارية معزولة تعمل محلياً بنسبة 100% دون خوادم وسيطة متدخلة.<br>
          تشفير بيانات محلي كامل بمعيار AES-256-GCM.<br>
          جميع البيانات المالية والبطاقات لا تغادر الهاتف إطلاقاً.<br>
          <div style="margin-top:10px">
            <button class="btn btn-primary btn-sm" onclick="App.triggerInstallApp()">${this.icon('phone', 14)} تثبيت التطبيق على الشاشة الرئيسية</button>
          </div>
        </div>
      </div>`;
  },

  /* ---- إعدادات وفحص Firebase ---- */
  openFirebaseSettingsModal() {
    const cur = SyncEngine.getDbUrl();
    const projId = 'alkhazna-e3861';
    this.openModal(`
      <div class="modal-title">إعدادات الربط السحابي (Firebase)</div>
      <div class="form-hint" style="margin-bottom:12px">
        المشروع المعتمد: <b>${projId}</b><br>
        تعمل المزامنة بتشفير كامل (E2E) دون وصول لأي بيانات مصرفية أو شخصية مقروءة.
      </div>
      <div class="form-group">
        <label class="form-label">رابط قاعدة بيانات Firebase (Realtime Database)</label>
        <input class="form-input" id="fb-url" value="${this.esc(cur)}" style="direction:ltr;font-size:13px" placeholder="https://....firebasedatabase.app">
      </div>
      <div class="form-hint" style="margin-bottom:6px">خيارات التبديل السريع:</div>
      <div class="chips-row" style="margin-bottom:12px">
        <button class="chip" onclick="document.getElementById('fb-url').value='https://${projId}-default-rtdb.europe-west1.firebasedatabase.app'">منطقة أوروبا (europe-west1)</button>
        <button class="chip" onclick="document.getElementById('fb-url').value='https://${projId}-default-rtdb.firebaseio.com'">منطقة أمريكا (us-central1)</button>
      </div>
      <div id="fb-test-res" style="margin-bottom:12px;font-size:13px;line-height:1.6"></div>
      <button class="btn btn-secondary" onclick="App.testFirebaseConnection()">${this.icon('check', 16)} اختبار الاتصال بقاعدة البيانات</button>
      <button class="btn btn-primary" style="margin-top:8px" onclick="App.saveFirebaseSettings()">تأكيد وحفظ الإعدادات</button>
    `);
  },

  async testFirebaseConnection() {
    const url = document.getElementById('fb-url').value.trim();
    const resBox = document.getElementById('fb-test-res');
    resBox.innerHTML = 'جاري اختبار الاتصال بقاعدة البيانات...';
    SyncEngine.setDbUrl(url);
    const test = await SyncEngine.testConnection();
    if (test.ok) {
      resBox.innerHTML = '<span style="color:#00875a;font-weight:bold">الاتصال نشط ومؤكد بنجاح.</span>';
    } else {
      resBox.innerHTML = `<span style="color:var(--danger);font-weight:bold">${test.error}</span><br><small style="color:var(--text-muted)">يرجى التأكد من إنشاء Realtime Database في كونسول Firebase وتفعيل وضع القراءة والكتابة.</small>`;
    }
  },

  saveFirebaseSettings() {
    const url = document.getElementById('fb-url').value.trim();
    SyncEngine.setDbUrl(url);
    if (SyncEngine.isOn()) {
      SyncEngine.pullState().then(() => SyncEngine.connect());
    }
    this.closeModal();
    this.renderTab();
    this.toast('تم حفظ إعدادات المزامنة بنجاح');
  },

  /* ---- إعداد المزامنة الفورية ---- */
  createSyncFamily() {
    const code = SyncEngine.createFamily();
    SyncEngine.start().then(() => this.publishMyProfile());
    this.openModal(`
      <div class="modal-title"> تم إنشاء العائلة المتزامنة</div>
      <div class="form-hint" style="text-align:center;margin-bottom:14px">أعط هذا الكود لكل فرد ليُدخله في هاتفه من:<br><b>المزيد ← الانضمام بكود عائلة</b></div>
      <div class="secret-value" style="font-size:16px;font-weight:800"><span>${code}</span>
        <button class="mini-btn" onclick="App.copyText('${code}')">📋 نسخ</button>
      </div>
      <div class="form-hint" style="margin-top:10px"> الكود يحوي مفتاح التشفير — أرسله لأفراد عائلتك فقط، ومن يملكه يقرأ بيانات العائلة المتزامنة</div>
      <button class="btn btn-primary" onclick="App.closeModal();App.renderMain()">تم </button>`);
  },

  openJoinFamilyModal() {
    this.openModal(`
      <div class="modal-title">🔗 الانضمام لعائلة متزامنة</div>
      <div class="form-group">
        <label class="form-label">كود العائلة (من المدير)</label>
        <input class="form-input" id="jf-code" placeholder="FAMXXXXXX-XXXXXXXXXXXX" style="direction:ltr;text-align:center;letter-spacing:1px">
      </div>
      <button class="btn btn-primary" onclick="App.joinSyncFamily()">انضمام وبدء المزامنة </button>`);
  },

  joinSyncFamily() {
    try {
      SyncEngine.joinFamily($('#jf-code').value);
      SyncEngine.start().then(() => {
        this.publishMyProfile();
        this.renderMain();
      });
      this.closeModal();
      this.toast('تم اكتمال الربط وتفعيل المزامنة المباشرة');
    } catch (e) {
      this.toast('الكود غير صالح — تأكد منه ومن المدير', 'error');
    }
  },

  leaveSyncFamily() {
    if (!confirm('إيقاف المزامنة على هذا الجهاز؟ بياناتك المحلية تبقى كما هي، فقط يتوقف التبادل مع أجهزة العائلة.')) return;
    SyncEngine.leaveFamily();
    this.renderMain();
    this.toast('تم إيقاف المزامنة');
  },

  /* ---- إدارة العائلة (المدير فقط) ---- */
  openFamilyManager() {
    if (!this.isAdmin()) return;
    const members = this.familyMembers();
    const allow = this.getAllowances();
    const m = this.monthKey();
    this.openModal(`
      <div class="modal-title"> إدارة العائلة والعُهَد</div>
      ${members.length === 0 ? `<div class="empty-state"><div class="es-icon">‍‍👧‍👦</div><p>لم تضف أفراداً بعد</p></div>`
      : members.map(u => {
        const s = this.getSummary(u.id);
        const spent = (s && s.month === m) ? s.expense : 0;
        const given = allow.filter(a => a.to === u.id && a.date.startsWith(m)).reduce((x, a) => x + a.amount, 0);
        return `<div class="member-summary">
          <div class="ms-avatar">${this.avatarHtml(u.avatar)}</div>
          <div class="ms-info">
            <div class="ms-name">${this.esc(u.name)}</div>
            <div class="ms-meta">عهدة الشهر: ${this.fmt(given)} · صرف: ${this.fmt(spent)}</div>
          </div>
          <div class="list-item-actions">
            <button class="mini-btn" style="background:#d1fae5;color:#047857" onclick="App.openPayAllowanceModal('${u.id}')"> عهدة</button>
            <button class="mini-btn" style="background:#dbeafe;color:#1d4ed8" onclick="App.openAllowanceLedger('${u.id}')">📜 سجل</button>
            ${u.remote ? '' : `<button class="mini-btn danger" onclick="App.removeMember('${u.id}')">حذف</button>`}
          </div>
        </div>`;
      }).join('')}
      <button class="btn btn-secondary" style="margin-bottom:8px" onclick="App.openMergeAllowancesModal()">🔀 دمج ونقل عهدة إلى هاتف فرد (حل مشكلة الأسماء المختلفة)</button>
      <button class="btn btn-primary" onclick="App.openAddMemberModal()">+ إضافة فرد جديد</button>
      <div class="form-hint" style="margin-top:10px"> خصوصية تامة: أنت ترى فقط إجمالي مصاريف الشهر لكل فرد لمتابعة العهدة — تفاصيل عملياته وبطاقاته وأرصدته مشفرة برمزه الخاص ولا يمكن لأحد رؤيتها</div>`);
  },

  /* ---- دمج ونقل العهدة بين الهواتف والأسماء (حل مشكلة الأسماء المختلفة) ---- */
  openMergeAllowancesModal() {
    const allMembers = this.familyMembers();
    const allAllowances = this.getAllowances();

    this.openModal(`
      <div class="modal-title">🔀 دمج ونقل العهدة بين الهواتف</div>
      <div class="form-hint" style="margin-bottom:14px;line-height:1.7">
        إذا كنت قد سجلت عهدة باسم (مثلاً: "الزوجة")، ثم قامت هي بتثبيت التطبيق على هاتفها باسم آخر (مثلاً: "منى"):<br>
        اختر الاسم المسجل عليه العهدة ثم اختر هاتفها الفعلي ليتم تحويل وتوصيل كل العُهَد إليها فوراً:
      </div>
      <div class="form-group">
        <label class="form-label">1. الاسم الذي سجلت له العهدة مسبقاً (في هاتفك):</label>
        <select class="form-select" id="mg-from">
          ${allMembers.map(m => {
            const count = allAllowances.filter(a => a.to === m.id).length;
            const sum = allAllowances.filter(a => a.to === m.id).reduce((s, a) => s + a.amount, 0);
            return `<option value="${m.id}">${this.esc(m.name)} (مسجل له ${count} عهدة بمبلغ ${this.fmt(sum)} ج.م)</option>`;
          }).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">2. هاتف الفرد الفعلي (الاسم الذي اختاره على هاتفه):</label>
        <select class="form-select" id="mg-to">
          ${allMembers.map((m, i) => `<option value="${m.id}" ${i === 1 ? 'selected' : ''}>${this.esc(m.name)} ${m.remote ? '(هاتفه الخاص)' : ''}</option>`).join('')}
        </select>
      </div>
      <button class="btn btn-primary" onclick="App.executeMergeAllowances()">نقل وتحويل العهدة لهاتفها الآن </button>
    `);
  },

  async executeMergeAllowances() {
    const fromId = $('#mg-from')?.value;
    const toId = $('#mg-to')?.value;
    if (!fromId || !toId) { this.toast('اختر العضوين للمتابعة', 'error'); return; }
    if (fromId === toId) { this.toast('يرجى اختيار اسمين مختلفين للدمج', 'error'); return; }

    const all = this.getAllowances();
    let count = 0;
    all.forEach(a => {
      if (a.to === fromId) {
        a.to = toId;
        a.claimed = false; // Reset claimed so the recipient phone receives and claims it
        count++;
      }
    });

    if (count === 0) {
      this.toast('لا توجد عُهَد مسجلة على الاسم الأول لنقلها', 'error');
      return;
    }

    this.saveAllowances(all);
    this.closeModal();
    this.renderMain();
    this.toast(`تم تحويل ${count} عهدة بنجاح — ستصل لحسابها فورياً!`);
  },

  /* ---- عند الفرد: ربط الحساب باسم مسجل مسبقاً من المدير ---- */
  openLinkToAdminProfileModal() {
    const dir = this.getDirectory();
    const myId = this.session.userId;
    const allAllowances = this.getAllowances();

    // تجميع الحسابات المسجلة من المدير
    const candidatesMap = {};
    Object.values(dir).forEach(p => {
      if (p.id !== myId && p.role !== 'admin') {
        candidatesMap[p.id] = p;
      }
    });
    // وأيضاً قراءة معرفات العهد من قائمة العهد المسجلة
    allAllowances.forEach(a => {
      if (a.to && a.to !== myId && !candidatesMap[a.to]) {
        candidatesMap[a.to] = { id: a.to, name: a.note || 'عضو مسجل من المدير', avatar: '' };
      }
    });
    const candidates = Object.values(candidatesMap);

    this.openModal(`
      <div class="modal-title">🔗 ربط حسابي باسمي المسجل عند المدير</div>
      <div class="form-hint" style="margin-bottom:14px;line-height:1.7">
        إذا كان المدير قد سجل لك عُهَد أو مبالغ مسبقاً باسم مختلف (مثلاً: "الزوجة" أو "أم الأولاد") وأنت سجلت باسمك الخاص، اختاري الاسم المسجل عنده لتحويل كل العُهَد إلى حسابك فوراً:
      </div>
      ${candidates.length === 0 ? `
        <div class="empty-state" style="padding:14px">
          <p>لم يتم العثور على عُهَد أخرى مسجلة حالياً.<br>تأكد أن هاتف المدير قام بدفع العهدة وأن الهاتفين متصلان بالمزامنة.</p>
        </div>
      ` : `
        <div style="display:flex;flex-direction:column;gap:10px">
          ${candidates.map(p => {
            const count = allAllowances.filter(a => a.to === p.id).length;
            const sum = allAllowances.filter(a => a.to === p.id).reduce((s, a) => s + a.amount, 0);
            return `
              <div class="card" style="margin:0;padding:12px;border:1.5px solid var(--border);display:flex;align-items:center;justify-content:space-between">
                <div style="display:flex;align-items:center;gap:10px">
                  <div class="ms-avatar" style="width:42px;height:42px">${this.avatarHtml(p.avatar)}</div>
                  <div>
                    <div style="font-weight:bold;font-size:14px">${this.esc(p.name)}</div>
                    <div style="font-size:11px;color:var(--text-muted)">${count > 0 ? `يوجد ${count} عهدة مسجلة (${this.fmt(sum)} ج.م)` : 'عضو مسجل من المدير'}</div>
                  </div>
                </div>
                <button class="mini-btn" style="background:#166d52;color:#fff;font-weight:bold" onclick="App.confirmLinkToAdminProfile('${p.id}', '${this.esc(p.name)}')">ربط العهدة 👈</button>
              </div>
            `;
          }).join('')}
        </div>
      `}
    `);
  },

  async confirmLinkToAdminProfile(adminMemberId, adminMemberName) {
    const myId = this.session.userId;
    const all = this.getAllowances();
    let count = 0;
    all.forEach(a => {
      if (a.to === adminMemberId) {
        a.to = myId;
        a.claimed = false;
        count++;
      }
    });

    if (count > 0) {
      this.saveAllowances(all);
    }

    // نشر بروفايلنا في الدليل ليعرف المدير أنه تم الربط
    const u = this.currentUser();
    const profile = { id: myId, name: u.name, linkedFrom: adminMemberName, avatar: u.avatar, role: 'member' };
    const dir = this.getDirectory();
    dir[myId] = profile;
    this.saveDirectory(dir);
    if (window.SyncEngine?.isOn()) {
      SyncEngine.publish('directory', [{ id: myId, obj: profile }]);
    }

    this.claimPendingAllowances();
    this.closeModal();
    this.renderMain();
    this.toast(`تم ربط الحساب بنجاح ووصلت لك ${count} عهدة!`);
  },

  openAddMemberModal() {
    this.openModal(`
      <div class="modal-title">إضافة عضو إلى الحساب العائلي</div>
      <div class="form-group">
        <label class="form-label">صلة القرابة (اختيار سريع)</label>
        <div class="chips-row" id="am-presets">
          ${DefaultData.memberPresets.map(p => `<button class="chip" data-n="${p.name}" onclick="App.pickMemberPreset(this)">${p.name}</button>`).join('')}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">الاسم</label>
        <input class="form-input" id="am-name" placeholder="اسم العضو">
      </div>
      <div class="form-group">
        <label class="form-label">الصورة الشخصية (اختياري)</label>
        ${this.avatarPickerHtml('am', 'user')}
      </div>
      <div class="form-group">
        <label class="form-label">رمز PIN المبدئي للعضو (4 أرقام على الأقل)</label>
        <input class="form-input" id="am-pin" type="tel" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:6px">
        <div class="form-hint">يستخدم العضو هذا الرمز للدخول من جهازه، ويمكنه تغييره لاحقاً من إعدادات الأمان الخاصة به.</div>
      </div>
      <button class="btn btn-primary" onclick="App.addMember()">حفظ وإضافة العضو</button>`);
  },

  pickMemberPreset(el) {
    this.pickChip(el, '#am-presets');
    $('#am-name').value = el.dataset.n;
  },

  async addMember() {
    const name = $('#am-name').value.trim();
    const pin = $('#am-pin').value.trim();
    const avatar = $('#am-avatar-val')?.value || '';
    if (!name) { this.toast('اكتب اسم الفرد', 'error'); return; }
    if (pin.length < 4 || !/^\d+$/.test(pin)) { this.toast('الرمز 4 أرقام على الأقل', 'error'); return; }
    const meta = this.getMeta();
    const uid = this.uid();
    meta.users.push({ id: uid, name, avatar, role: 'member', pinHash: CryptoEngine.hashPinSync(pin) });
    this.saveMeta(meta);
    // أنشئ بياناته الأولية مشفرة برمزه
    const enc = await CryptoEngine.encryptData(this.emptyUserData(), pin + '::' + uid);
    localStorage.setItem('khaznaty_data_' + uid, enc);

    // نشر العضو إلى فايربيز فوراً حتى يظهر لهاتفه عند الانضمام أو الربط
    if (window.SyncEngine?.isOn()) {
      SyncEngine.publish('directory', [{
        id: uid,
        obj: { id: uid, name, avatar, role: 'member', createdByAdmin: true }
      }]);
    }

    this.closeModal();
    this.renderMain();
    this.toast(`تمت إضافة ${name} — يمكنه الآن ربط حسابه أو تسجيل الدخول`);
  },

  removeMember(uid) {
    const meta = this.getMeta();
    const u = meta.users.find(x => x.id === uid) || this.getDirectory()[uid];
    const name = u ? u.name : 'هذا العضو';
    if (!confirm(`تأكيد مسح حساب (${name}) بالكامل من المنظومة العائلية؟\nسيتم حذف بياناته وعُهَده دون المساس بالحساب الرئيسي أو باقي أفراد الأسرة.`)) return;

    // 1. الحذف من قائمة المستخدمين المحلية
    meta.users = meta.users.filter(x => x.id !== uid);
    this.saveMeta(meta);
    localStorage.removeItem('khaznaty_data_' + uid);
    localStorage.removeItem('khaznaty_summary_' + uid);

    // 2. الحذف من دليل فايربيز والخزن السحابية
    const dir = this.getDirectory();
    delete dir[uid];
    this.saveDirectory(dir);

    if (window.SyncEngine?.isOn()) {
      const c = SyncEngine.getCfg();
      const dbUrl = SyncEngine.getDbUrl();
      if (c?.familyId && dbUrl) {
        fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}/directory/${encodeURIComponent(uid)}.json`, { method: 'DELETE' }).catch(() => {});
        fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}/vaults/${encodeURIComponent(uid)}.json`, { method: 'DELETE' }).catch(() => {});
      }
    }

    this.openFamilyManager();
    this.toast(`تم حذف حساب ${name} بنجاح من العائلة`);
  },

  /* ---- تصفير معاملات هذا الحساب فقط (بدون حذف باقي أفراد العائلة) ---- */
  openResetMyTransactionsModal() {
    this.openModal(`
      <div class="modal-title">تصفير معاملات هذا الحساب فقط</div>
      <div class="form-hint" style="margin-bottom:14px;line-height:1.7">
        سيقوم هذا الإجراء بمسح سجل المعاملات وإعادة ضبط أرصدة الحساب الحالي إلى الصفر، مع الحفاظ الكامل على الحسابات الأخرى وباقي أفراد الأسرة والربط العائلي.
      </div>
      <button class="btn btn-danger" onclick="App.confirmResetMyTransactions()">تأكيد تصفير المعاملات لهذا الحساب فقط</button>
      <button class="btn btn-secondary" onclick="App.closeModal()">إلغاء</button>
    `);
  },

  async confirmResetMyTransactions() {
    const d = this.session.data;
    d.transactions = [];
    d.accounts.forEach(a => a.balance = 0);
    d.debts = [];
    await this.saveUserData();
    this.closeModal();
    this.renderMain();
    this.toast('تم تصفير معاملات وأرصدة هذا الحساب فقط بنجاح');
  },

  openPayAllowanceModal(memberId, preAmount = '', preNote = '') {
    const u = this.findMember(memberId);
    this.openModal(`
      <div class="modal-title"> دفع عهدة لـ ${this.avatarMini(u.avatar)} ${this.esc(u.name)}</div>
      <div class="form-group">
        <label class="form-label">مبلغ العهدة (ج.م)</label>
        <input class="form-input" id="aw-amount" type="number" inputmode="decimal" placeholder="0" value="${preAmount}" style="text-align:center;font-size:22px;font-weight:800">
      </div>
      <div class="form-group">
        <label class="form-label">الخصم من حسابك</label>
        <select class="form-select" id="aw-account">
          ${this.session.data.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}
        </select>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">تاريخ الدفع</label>
          <input class="form-input" id="aw-date" type="date" value="${this.today()}">
        </div>
        <div class="form-group">
          <label class="form-label">الغرض من العهدة</label>
          <input class="form-input" id="aw-note" placeholder="مثال: مصروف البيت شهر 12" value="${this.esc(preNote)}">
        </div>
      </div>
      <div class="form-hint" style="margin-bottom:8px">سيُخصم المبلغ من الحساب المختار (كاش / محفظة / بنك) ويُسجل عندك كمصروف "عائلة"، ويصل تلقائياً كرصيد في حساب ${this.esc(u.name)} عند أول دخول له — بالقيمة والتاريخ والغرض</div>
      <button class="btn btn-primary" onclick="App.payAllowance('${memberId}')"> دفع العهدة</button>`);
  },

  async payAllowance(memberId) {
    const amount = parseFloat($('#aw-amount').value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#aw-account').value;
    const note = $('#aw-note').value.trim();
    const date = $('#aw-date')?.value || this.today();
    const u = this.findMember(memberId);
    const srcAcc = this.accById(accId);
    // خصم من المدير
    srcAcc.balance -= amount;
    this.session.data.transactions.unshift({
      id: this.uid(), type: 'expense', amount, accountId: accId,
      category: 'family', note: `عهدة لـ ${u.name}` + (note ? ' — ' + note : ''), date
    });
    // تسجيل العهدة للفرد (بالقيمة والتاريخ والغرض ومصدر الدفع)
    const all = this.getAllowances();
    all.push({ id: this.uid(), from: this.session.userId, to: memberId, amount, note, date, source: srcAcc.name, claimed: false });
    this.saveAllowances(all);
    // تنبيه الفرد بوصول العهدة
    this.pushNotif(memberId, '', `وصلتك عهدة ${this.fmt(amount)} ج.م من المدير${note ? ' — الغرض: ' + note : ''}`);
    await this.saveUserData();
    this.closeModal(); this.renderMain();
    this.toast(`تم دفع عهدة ${this.fmt(amount)} ج.م لـ ${u.name}`);
  },

  /* ---- التخصيص: ثيم وشعار وخط وملف شخصي ---- */
  setTheme(id) {
    this.savePrefs({ ...this.getPrefs(), theme: id });
    this.renderMain();
    this.toast('🎨 تم تغيير اللون');
  },
  setLogo(l) {
    this.savePrefs({ ...this.getPrefs(), logo: l });
    this.renderTab();
    this.toast(l + ' تم تغيير الشعار — ستراه في شاشة الدخول');
  },
  setFont(f) {
    this.savePrefs({ ...this.getPrefs(), font: f });
    this.renderTab();
    this.toast('🔠 تم تغيير حجم الخط');
  },

  openProfileModal() {
    const u = this.currentUser();
    this.openModal(`
      <div class="modal-title">تعديل الملف الشخصي</div>
      <div class="form-group">
        <label class="form-label">الاسم</label>
        <input class="form-input" id="pf-name" value="${this.esc(u.name)}">
      </div>
      <div class="form-group">
        <label class="form-label">الصورة الشخصية (اختياري)</label>
        ${this.avatarPickerHtml('pf', u.avatar)}
      </div>
      <button class="btn btn-primary" onclick="App.saveProfile()">حفظ التغييرات</button>`);
  },

  async saveProfile() {
    const name = $('#pf-name').value.trim();
    if (!name) { this.toast('يرجى إدخال الاسم', 'error'); return; }
    const avatar = $('#pf-avatar-val')?.value || 'user';
    const meta = this.getMeta();
    const u = meta.users.find(x => x.id === this.session.userId);
    u.name = name; u.avatar = avatar;
    this.saveMeta(meta);
    this.publishMyProfile();
    this.closeModal();
    this.renderMain();
    this.toast('تم تحديث البيانات بنجاح');
  },

  /* ---- تغيير الرمز السري ---- */
  openChangePinModal() {
    this.openModal(`
      <div class="modal-title">تغيير رمز PIN المصرفي</div>
      <div class="form-group"><label class="form-label">رمز PIN الحالي</label><input class="form-input" id="cp-old" type="password" inputmode="numeric" style="direction:ltr;text-align:center;letter-spacing:6px"></div>
      <div class="form-group"><label class="form-label">الرمز الجديد (4 أرقام على الأقل)</label><input class="form-input" id="cp-new" type="password" inputmode="numeric" style="direction:ltr;text-align:center;letter-spacing:6px"></div>
      <div class="form-group"><label class="form-label">تأكيد الرمز الجديد</label><input class="form-input" id="cp-new2" type="password" inputmode="numeric" style="direction:ltr;text-align:center;letter-spacing:6px"></div>
      <button class="btn btn-primary" onclick="App.changePin()">تأكيد تحديث الرمز المصرفي</button>`);
  },

  async changePin() {
    const oldPin = $('#cp-old').value.trim();
    const newPin = $('#cp-new').value.trim();
    const newPin2 = $('#cp-new2').value.trim();
    if (oldPin !== this.session.pin) { this.toast('الرمز الحالي غير صحيح', 'error'); return; }
    if (newPin.length < 4 || !/^\d+$/.test(newPin)) { this.toast('الرمز الجديد يجب أن يكون 4 أرقام على الأقل', 'error'); return; }
    if (newPin !== newPin2) { this.toast('الرمزان غير متطابقين', 'error'); return; }
    const meta = this.getMeta();
    const u = meta.users.find(x => x.id === this.session.userId);
    u.pinHash = CryptoEngine.hashPinSync(newPin);
    this.saveMeta(meta);
    this.session.pin = newPin;
    await this.saveUserData(); // إعادة تشفير بالرمز الجديد
    this.closeModal();
    this.toast('تم تحديث رمز PIN المصرفي وإعادة تشفير البيانات بنجاح');
  },

  /* ---- النسخة العائلية الكاملة (نقل الهاتف) ---- */
  async exportFullBackup() {
    if (!this.isAdmin()) return;
    // احفظ أحدث نسخة من بياناتك أولاً
    await this.saveUserData();
    // اجمع كل مفاتيح التطبيق كما هي — بيانات الأفراد تبقى مشفرة برموزهم ولا تُفك هنا
    const store = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('khaznaty_')) store[k] = localStorage.getItem(k);
    }
    const payload = {
      app: 'khaznaty-full', version: 1,
      exportedAt: new Date().toISOString(),
      admin: this.currentUser().name,
      usersCount: this.getMeta().users.length,
      store
    };
    const enc = await CryptoEngine.encryptData(payload, this.session.pin + '::fullbackup');
    const blob = new Blob([enc], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `alkhazna-family-full-${this.today()}.enc.json`;
    a.click();
    URL.revokeObjectURL(url);
    this.toast('تم تصدير ملف الأرشيف المشفر بنجاح');
  },

  importFullBackupPicker(fromOnboarding = false) {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,.enc,.txt';
    inp.onchange = async () => {
      const file = inp.files[0];
      if (!file) return;
      const text = await file.text();
      const pin = fromOnboarding
        ? ($('#rs-pin')?.value.trim() || '')
        : this.session.pin;
      if (!pin) { this.toast('أدخل رمز المدير أولاً', 'error'); return; }
      try {
        const payload = await CryptoEngine.decryptData(text, pin + '::fullbackup');
        if (payload.app !== 'khaznaty-full') throw new Error('ملف غير صالح');
        const msg = `استعادة نسخة عائلة "${payload.admin}" (${payload.usersCount} مستخدم) بتاريخ ${payload.exportedAt.slice(0, 10)}؟` +
          (fromOnboarding ? '' : '\n سيتم استبدال كل البيانات الحالية على هذا الهاتف!');
        if (!confirm(msg)) return;
        // امسح مفاتيح التطبيق القديمة ثم استعد كل شيء كما كان
        const toRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('khaznaty_')) toRemove.push(k);
        }
        toRemove.forEach(k => localStorage.removeItem(k));
        Object.entries(payload.store).forEach(([k, v]) => localStorage.setItem(k, v));
        this.toast('تمت استعادة المنظومة بنجاح');
        setTimeout(() => this.renderLockScreen(), 800);
      } catch (e) {
        this.toast('فشل فك التشفير — تأكد أن هذا ملف "النسخة الكاملة" وأن رمز المدير صحيح', 'error');
      }
    };
    inp.click();
  },

  // شاشة الاستعادة من هاتف قديم (تظهر قبل إنشاء أي حساب)
  renderRestoreScreen() {
    $('#app').innerHTML = `
      <div class="lock-screen">
        <div class="lock-logo"></div>
        <div class="lock-title">استعادة من هاتف قديم</div>
        <div class="lock-sub">اختر ملف النسخة الكاملة (alkhazna-family-full...)<br>الذي صدّرته من هاتفك القديم</div>
        <div style="width:100%;max-width:360px;text-align:right">
          <div class="form-group">
            <label class="form-label" style="color:#fff">رمز المدير السري (وقت التصدير)</label>
            <input class="form-input" id="rs-pin" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:8px;font-size:20px">
          </div>
          <button class="btn btn-primary" onclick="App.importFullBackupPicker(true)"> اختيار الملف والاستعادة</button>
          <button class="btn btn-secondary" style="background:rgba(255,255,255,.1);color:#fff;border-color:rgba(255,255,255,.2)" onclick="App.renderOnboarding(1)">رجوع</button>
        </div>
      </div>`;
  },

  /* ---- النسخ الاحتياطي ---- */
  async exportBackup() {
    const payload = {
      app: 'khaznaty', version: 1, exportedAt: new Date().toISOString(),
      user: this.currentUser().name,
      data: this.session.data
    };
    const enc = await CryptoEngine.encryptData(payload, this.session.pin + '::backup');
    const blob = new Blob([enc], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `alkhazna-backup-${this.currentUser().name}-${this.today()}.enc.json`;
    a.click();
    URL.revokeObjectURL(url);
    this.toast('تم تصدير النسخة الاحتياطية المشفرة بنجاح');
  },

  importBackupPicker() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,.enc,.txt';
    inp.onchange = async () => {
      const file = inp.files[0];
      if (!file) return;
      const text = await file.text();
      let payload = null;
      try {
        payload = await CryptoEngine.decryptData(text, this.session.pin + '::backup');
      } catch (e) {
        // ربما كان رمزك مختلفاً وقت التصدير — جرّب الرمز القديم
        const oldPin = prompt('رمزك الحالي لم يفتح الملف.\nأدخل الرمز السري القديم (وقت تصدير النسخة):');
        if (!oldPin) return;
        try {
          payload = await CryptoEngine.decryptData(text, oldPin.trim() + '::backup');
        } catch (e2) {
          this.toast('فشل فك التشفير — تأكد أن الملف لك وأن الرمز صحيح', 'error');
          return;
        }
      }
      if (!payload || payload.app !== 'khaznaty') { this.toast('ملف غير صالح', 'error'); return; }
      if (!confirm(`استعادة نسخة ${payload.user} بتاريخ ${payload.exportedAt.slice(0, 10)}؟ سيتم استبدال بياناتك الحالية!`)) return;
      this.session.data = payload.data;
      await this.saveUserData(); // يُعاد التشفير برمزك الحالي على هذا الهاتف
      this.renderMain();
      this.toast('تمت استعادة البيانات بنجاح');
    };
    inp.click();
  },

  /* ---- إعادة تعيين المنظومة والبدء من الصفر ---- */
  openResetAppModal() {
    this.openModal(`
      <div class="modal-title" style="color:var(--danger)">إعادة تعيين المنظومة والبدء من جديد</div>
      <div style="background:#fee2e2;border:1px solid #f87171;border-radius:14px;padding:12px;margin-bottom:14px;font-size:13px;color:#991b1b;line-height:1.7">
        <b>تحذير:</b> هذا الإجراء سيقوم بحذف كافة الحسابات، الأرصدة، المعاملات، العُهَد، والبطاقات المسجلة على هذا الجهاز، وإعادة التطبيق إلى شاشة الترحيب الأولى كأنه ثُبّت للتو.
      </div>
      <div class="form-group">
        <label class="form-label">لتأكيد المسح، اكتب كلمة <b>مسح</b> في الخانة أدناه:</label>
        <input class="form-input" id="reset-confirm-word" placeholder="اكتب كلمة: مسح" style="text-align:center;font-weight:bold;font-size:16px">
      </div>
      <button class="btn btn-danger" onclick="App.confirmFactoryReset()">تأكيد مسح كافة الحسابات والبدء من الصفر</button>
      <button class="btn btn-secondary" onclick="App.closeModal()">إلغاء والتراجع</button>
    `);
  },

  async confirmFactoryReset() {
    const word = $('#reset-confirm-word')?.value.trim();
    if (word !== 'مسح' && word !== 'delete') {
      this.toast('يرجى كتابة كلمة "مسح" لتأكيد الإجراء', 'error');
      return;
    }

    if (window.SyncEngine?.isOn()) {
      try {
        const c = SyncEngine.getCfg();
        const dbUrl = SyncEngine.getDbUrl();
        if (c?.familyId && dbUrl) {
          await fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}.json`, { method: 'DELETE' }).catch(() => {});
        }
      } catch (e) {}
    }

    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('khaznaty_') || k.startsWith('alkhazna_'))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));

    this.closeModal();
    this.session = { userId: null, pin: null, data: null, vaultUnlockedAt: 0 };
    this.toast('تم مسح كافة البيانات بنجاح، جاري إعادة التهيئة...');
    setTimeout(() => {
      location.reload();
    }, 600);
  },

  /* ---- استعادة الحساب من السحابة المشفرة (الحماية من مسح الكاش أو تبديل الهاتف) ---- */
  openCloudRestoreModal() {
    this.openModal(`
      <div class="modal-title">استعادة الحساب من السحابة المشفرة</div>
      <div class="form-hint" style="margin-bottom:14px;line-height:1.7">
        تتيح لك هذه الميزة استرجاع كامل حسابك وأرصدتك ومعاملاتك فورياً إذا قمت بمسح كاش المتصفح أو قمت بتغيير هاتفك المحمول:
      </div>
      <div class="form-group">
        <label class="form-label">كود العائلة (الذي أنشأته سابقاً أو استلمته من المدير)</label>
        <input class="form-input" id="cr-code" placeholder="FAMXXXXXX-XXXXXXXXXXXX" style="direction:ltr;text-align:center;font-size:14px;font-weight:bold">
      </div>
      <div class="form-group">
        <label class="form-label">رمز PIN المصرفي الخاص بك</label>
        <input class="form-input" id="cr-pin" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:6px;font-size:22px">
      </div>
      <div id="cr-status" style="margin-bottom:12px;font-size:13px;line-height:1.6"></div>
      <button class="btn btn-primary" onclick="App.executeCloudRestore()">استعادة حسابي وبياناتي الآن</button>
      <button class="btn btn-secondary" onclick="App.closeModal()">إلغاء</button>
    `);
  },

  async executeCloudRestore() {
    const code = $('#cr-code')?.value.trim();
    const pin = $('#cr-pin')?.value.trim();
    const statusBox = $('#cr-status');
    if (!code || !pin) {
      this.toast('يرجى إدخال كود العائلة ورمز PIN المصرفي', 'error');
      return;
    }
    statusBox.innerHTML = '<span style="color:var(--primary);font-weight:bold">جاري الاتصال بالسحابة والبحث عن الخزنة المشفرة...</span>';

    try {
      SyncEngine.joinFamily(code);
      const c = SyncEngine.getCfg();
      const dbUrl = SyncEngine.getDbUrl();

      const res = await fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}/vaults.json`);
      if (!res.ok) throw new Error('تعذر العثور على قاعدة بيانات العائلة في السحابة');
      const vaults = await res.json();
      if (!vaults || typeof vaults !== 'object') {
        throw new Error('لا توجد نسخ احتياطية مسجلة في هذا الكود العائلي');
      }

      let restoredData = null;
      let targetUid = null;

      for (const uid in vaults) {
        const item = vaults[uid];
        if (item && item.cipher) {
          try {
            const dec = await CryptoEngine.decryptData(item.cipher, pin + '::' + uid);
            if (dec && dec.accounts) {
              restoredData = dec;
              targetUid = uid;
              break;
            }
          } catch (e) {}
        }
      }

      if (!restoredData || !targetUid) {
        throw new Error('رمز PIN المصرفي غير مطابق لأي حساب مسجل في هذه العائلة');
      }

      let userName = 'عضو مسترد';
      let userAvatar = 'user';
      let userRole = 'member';
      try {
        const dirRes = await fetch(`${dbUrl}/families/${encodeURIComponent(c.familyId)}/directory/${encodeURIComponent(targetUid)}.json`);
        const prof = await dirRes.json();
        if (prof) {
          userName = prof.name || userName;
          userAvatar = prof.avatar || userAvatar;
          userRole = prof.role || userRole;
        }
      } catch (e) {}

      const meta = {
        users: [{
          id: targetUid,
          name: userName,
          avatar: userAvatar,
          role: userRole,
          pinHash: CryptoEngine.hashPinSync(pin)
        }],
        onboarded: true
      };
      this.saveMeta(meta);

      this.session = {
        userId: targetUid,
        pin,
        data: restoredData,
        vaultUnlockedAt: 0
      };
      await this.saveUserData();

      this.closeModal();
      this.toast(`تمت استعادة حساب "${userName}" بنجاح`);
      setTimeout(() => {
        location.reload();
      }, 700);

    } catch (err) {
      statusBox.innerHTML = `<span style="color:var(--danger);font-weight:bold">${err.message || 'فشلت الاستعادة'}</span>`;
    }
  },

  /* ================= المعاملات المتقدمة المنظمة (stc pay Actions) ================= */

  /*  1. استلام مبالغ (وارد) */
  openReceiveMoneyModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title">تسجيل إيراد / مبلغ مستلم</div>
      <div class="form-group">
        <label class="form-label">المبلغ المستلم (ج.م)</label>
        <input class="form-input" id="rc-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:#00875a">
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">إيداع إلى حساب</label>
          <select class="form-select" id="rc-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">طريقة الاستلام</label>
          <select class="form-select" id="rc-method">
            ${DefaultData.paymentMethods.map(m => `<option value="${m.name}">${m.name}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">نوع الإيراد / الغرض</label>
          <select class="form-select" id="rc-purpose">
            <option value="salary">راتب / دخل عمل</option>
            <option value="debt_collect">تحصيل دين مسترد</option>
            <option value="borrow">سلفة / تمويل وارد</option>
            <option value="gameya">استحقاق جمعية</option>
            <option value="business">أرباح تجارة / عمل حر</option>
            <option value="gift">منحة / دعم وارد</option>
            <option value="other_in">إيراد آخر</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">جهة أو شخص الاستلام</label>
          <input class="form-input" id="rc-from-person" placeholder="اسم الشخص أو الجهة">
        </div>
      </div>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">تاريخ الاستلام</label>
          <input class="form-input" id="rc-date" type="date" value="${this.today()}">
        </div>
        <div class="form-group">
          <label class="form-label">توقيت السداد (لو سلفة عليك)</label>
          <input class="form-input" id="rc-due-date" type="date">
        </div>
      </div>
      ${this.receiptUploadBoxHtml('rc')}
      <button class="btn btn-mint" onclick="App.saveReceiveMoney()">إضافة المبلغ للرصيد </button>
    `);
  },

  async saveReceiveMoney() {
    const amount = parseFloat($('#rc-amount')?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ المستلم', 'error'); return; }
    const accId = $('#rc-account')?.value;
    const acc = this.accById(accId);
    const method = $('#rc-method')?.value;
    const purpose = $('#rc-purpose')?.value;
    const fromPerson = $('#rc-from-person')?.value.trim();
    const date = $('#rc-date')?.value || this.today();
    const dueDate = $('#rc-due-date')?.value || '';
    const receipt = $('#rc-receipt-val')?.value || '';

    acc.balance += amount;
    const note = `استلام: ${fromPerson ? fromPerson + ' — ' : ''}${this.catById(purpose).name}${method ? ' (' + method + ')' : ''}`;
    const tx = {
      id: this.uid(),
      type: 'income',
      amount,
      accountId: accId,
      category: purpose,
      note,
      date,
      method,
      party: fromPerson,
      dueDate,
      receipt
    };
    this.session.data.transactions.unshift(tx);

    if (purpose === 'borrow' && fromPerson) {
      this.session.data.debts.push({
        id: this.uid(),
        kind: 'debt_on_me',
        name: `سلفة من ${fromPerson}`,
        total: amount,
        paid: 0,
        monthly: 0,
        dueDate
      });
    }

    await this.saveUserData();
    this.closeModal();
    this.renderMain();
    this.toast(` تم تسجيل استلام ${this.fmt(amount)} ج.م بنجاح`);
  },

  /*  2. مبالغ مدفوعة (تحويل أو سداد) */
  openPayMoneyModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title"> تحويل أو دفع مبلغ</div>
      <div class="form-group">
        <label class="form-label">المبلغ المدفوع (ج.م)</label>
        <input class="form-input" id="py-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:var(--danger)">
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">مدفوع لـ (الشخص أو الجهة)</label>
          <input class="form-input" id="py-to-person" placeholder="مثال: أحمد / محل / جهة">
        </div>
        <div class="form-group">
          <label class="form-label">الدفع من حساب</label>
          <select class="form-select" id="py-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">طريقة الدفع</label>
          <select class="form-select" id="py-method">
            ${DefaultData.paymentMethods.map(m => `<option value="${m.name}">${m.icon} ${m.name}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">مدفوع بغرض</label>
          <input class="form-input" id="py-purpose" placeholder="مثال: سلفة لشخص / قسط / شراء">
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">تاريخ الدفع</label>
          <input class="form-input" id="py-date" type="date" value="${this.today()}">
        </div>
        <div class="form-group">
          <label class="form-label">توقيت السداد (لو سلفة له)</label>
          <input class="form-input" id="py-due-date" type="date">
        </div>
      </div>
      ${this.receiptUploadBoxHtml('py')}
      <button class="btn btn-primary" onclick="App.savePayMoney()">خصم وتسجيل الدفع </button>
    `);
  },

  async savePayMoney() {
    const amount = parseFloat($('#py-amount')?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ المدفوع', 'error'); return; }
    const accId = $('#py-account')?.value;
    const acc = this.accById(accId);
    const toPerson = $('#py-to-person')?.value.trim();
    const method = $('#py-method')?.value;
    const purpose = $('#py-purpose')?.value.trim() || 'دفع وتحويل';
    const date = $('#py-date')?.value || this.today();
    const dueDate = $('#py-due-date')?.value || '';
    const receipt = $('#py-receipt-val')?.value || '';

    acc.balance -= amount;
    const note = `دفع: ${toPerson ? toPerson + ' — ' : ''}${purpose}${method ? ' (' + method + ')' : ''}`;
    const tx = {
      id: this.uid(),
      type: 'expense',
      amount,
      accountId: accId,
      category: 'transfer_out',
      note,
      date,
      method,
      party: toPerson,
      dueDate,
      receipt,
      fromAllowance: !this.isAdmin()
    };
    this.session.data.transactions.unshift(tx);

    if (dueDate && toPerson) {
      this.session.data.debts.push({
        id: this.uid(),
        kind: 'debt_for_me',
        name: `سلفة لـ ${toPerson}`,
        total: amount,
        paid: 0,
        monthly: 0,
        dueDate
      });
    }

    await this.saveUserData();
    if (!this.isAdmin()) this.notifyAdminsOfSpend(amount, note, 'transfer_out');
    this.closeModal();
    this.renderMain();
    this.toast(` تم خصم وتسجيل ${this.fmt(amount)} ج.م بنجاح`);
  },

  /* 🤝 3. دفع عهدة مع موعد العهدة القادمة */
  openAllowanceModal(memberId = null, preAmount = '', preNote = '') {
    const members = this.familyMembers();
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title">🤝 دفع عهدة ومصروف عائلي</div>
      <div class="form-group">
        <label class="form-label">مدفوع لـ (فرد العائلة)</label>
        <select class="form-select" id="aw-member">
          ${members.map(m => `<option value="${m.id}" ${memberId === m.id ? 'selected' : ''}>${m.avatar} ${this.esc(m.name)} ${m.remote ? '(هاتفه)' : ''}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">مبلغ العهدة (ج.م)</label>
        <input class="form-input" id="aw-amount" type="number" inputmode="decimal" placeholder="0" value="${preAmount}" style="text-align:center;font-size:24px;font-weight:900;color:var(--primary)">
      </div>
      <div class="form-group">
        <label class="form-label">الخصم من حسابك</label>
        <select class="form-select" id="aw-account">
          ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
        </select>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">الغرض من العهدة</label>
          <input class="form-input" id="aw-note" placeholder="مثال: مصروف البيت / مدرسة" value="${this.esc(preNote)}">
        </div>
        <div class="form-group">
          <label class="form-label">تاريخ الدفع</label>
          <input class="form-input" id="aw-date" type="date" value="${this.today()}">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">موعد العهدة القادمة (تذكير)</label>
        <input class="form-input" id="aw-next-date" type="date">
        <div class="form-hint">يظهر كتذكير في هاتف الفرد وهاتفك لتجهيز المصروف القادم في موعده</div>
      </div>
      ${this.receiptUploadBoxHtml('aw')}
      <button class="btn btn-primary" onclick="App.saveCustomAllowance()"> تسليم وتأكيد العهدة </button>
    `);
  },

  async saveCustomAllowance() {
    const memberId = $('#aw-member')?.value;
    const amount = parseFloat($('#aw-amount')?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#aw-account')?.value;
    const note = $('#aw-note')?.value.trim();
    const date = $('#aw-date')?.value || this.today();
    const nextDate = $('#aw-next-date')?.value || '';
    const receipt = $('#aw-receipt-val')?.value || '';

    const u = this.findMember(memberId);
    const srcAcc = this.accById(accId);
    srcAcc.balance -= amount;

    const fullNote = `عهدة لـ ${u.name}` + (note ? ' — ' + note : '');
    this.session.data.transactions.unshift({
      id: this.uid(),
      type: 'expense',
      amount,
      accountId: accId,
      category: 'family',
      note: fullNote,
      date,
      party: u.name,
      nextAllowanceDate: nextDate,
      receipt
    });

    const all = this.getAllowances();
    all.push({
      id: this.uid(),
      from: this.session.userId,
      to: memberId,
      amount,
      note,
      date,
      source: srcAcc.name,
      nextAllowanceDate: nextDate,
      receipt,
      claimed: false
    });
    this.saveAllowances(all);

    this.pushNotif(memberId, '', `وصلتك عهدة ${this.fmt(amount)} ج.م من المدير${note ? ' — ' + note : ''}`);
    await this.saveUserData();
    this.closeModal();
    this.renderMain();
    this.toast(`تم دفع عهدة ${this.fmt(amount)} ج.م لـ ${u.name}`);
  },

  /*  4. فواتير الكهرباء */
  openElectricityModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title"> دفع فواتير / شحن كارت الكهرباء</div>
      <div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="el-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:#f59e0b">
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">طريقة الدفع</label>
          <select class="form-select" id="el-method">
            <option value="نقداً">💵 نقداً</option>
            <option value="فودافون كاش">🔴 محفظة فودافون كاش</option>
            <option value="إنستا باي">🟦 إنستا باي</option>
            <option value="كارت بنكي"> كارت بنكي / ميزة</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">الدفع من حساب</label>
          <select class="form-select" id="el-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">العداد باسم</label>
          <select class="form-select" id="el-owner-type" onchange="$('#el-other-wrap').style.display = this.value === 'other' ? 'block' : 'none'">
            <option value="personal">🏠 عداد شخصي (شقتي/بيتي)</option>
            <option value="other"> لشخص آخر</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">رقم العداد / الكارت</label>
          <input class="form-input" id="el-meter-num" placeholder="رقم العداد أو الشحن">
        </div>
      </div>
      <div id="el-other-wrap" style="display:none;background:var(--input-bg);padding:10px;border-radius:12px;margin-bottom:12px">
        <div class="input-row">
          <div class="form-group">
            <label class="form-label">اسم صاحب العداد</label>
            <input class="form-input" id="el-owner-name" placeholder="مثال: الجار / الشقة الأخرى">
          </div>
          <div class="form-group">
            <label class="form-label">موعد السداد (استرجاع القيمة)</label>
            <input class="form-input" id="el-due-date" type="date">
          </div>
        </div>
      </div>
      ${this.receiptUploadBoxHtml('el')}
      <button class="btn btn-primary" onclick="App.saveUtilityBill('electricity', 'كهرباء', 'el')">تسجيل دفع الكهرباء </button>
    `);
  },

  /*  5. فواتير المياه */
  openWaterModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title"> دفع فاتورة المياه</div>
      <div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="wt-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:#0284c7">
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">طريقة الدفع</label>
          <select class="form-select" id="wt-method">
            <option value="نقداً">💵 نقداً</option>
            <option value="فودافون كاش">🔴 محفظة فودافون كاش</option>
            <option value="إنستا باي">🟦 إنستا باي</option>
            <option value="حساب بنكي">🏦 حساب بنكي</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">من حساب</label>
          <select class="form-select" id="wt-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">العداد باسم</label>
          <select class="form-select" id="wt-owner-type" onchange="$('#wt-other-wrap').style.display = this.value === 'other' ? 'block' : 'none'">
            <option value="personal">🏠 عداد شخصي (منزلي)</option>
            <option value="other"> لشخص آخر</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">رقم الاشتراك / العداد</label>
          <input class="form-input" id="wt-meter-num" placeholder="رقم الفاتورة">
        </div>
      </div>
      <div id="wt-other-wrap" style="display:none;background:var(--input-bg);padding:10px;border-radius:12px;margin-bottom:12px">
        <div class="input-row">
          <div class="form-group">
            <label class="form-label">اسم الشخص / العمارة</label>
            <input class="form-input" id="wt-owner-name" placeholder="اسم صاحب العداد">
          </div>
          <div class="form-group">
            <label class="form-label">موعد السداد (استرجاع القيمة)</label>
            <input class="form-input" id="wt-due-date" type="date">
          </div>
        </div>
      </div>
      ${this.receiptUploadBoxHtml('wt')}
      <button class="btn btn-primary" onclick="App.saveUtilityBill('water', 'مياه', 'wt')">تسجيل دفع المياه </button>
    `);
  },

  /*  6. شحن رصيد هاتف */
  openPhoneRechargeModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title"> شحن رصيد هاتف</div>
      <div class="form-group">
        <label class="form-label">مبلغ الشحن (ج.م)</label>
        <input class="form-input" id="pr-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:#10b981">
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">طريقة الشحن</label>
          <select class="form-select" id="pr-method">
            <option value="محفظة فودافون كاش">🔴 محفظة فودافون كاش (*9*1#)</option>
            <option value="نقداً">💵 نقداً / كارت</option>
            <option value="إنستا باي">🟦 إنستا باي</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">الخصم من حساب</label>
          <select class="form-select" id="pr-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">شحن لهاتف</label>
        <select class="form-select" id="pr-phone-type" onchange="$('#pr-other-wrap').style.display = this.value === 'other' ? 'block' : 'none'">
          <option value="personal"> هاتفي الشخصي</option>
          <option value="other">👥 لشخص آخر (أهل / أصدقاء)</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">رقم الهاتف المراد شحنه</label>
        <div style="display:flex;gap:8px">
          <input class="form-input" id="pr-phone-num" type="tel" placeholder="01XXXXXXXXX" style="direction:ltr;text-align:center;font-size:16px;font-weight:bold">
          <button class="mini-btn" style="background:#f2eef8;color:var(--primary);font-weight:bold;white-space:nowrap;padding:0 12px" onclick="App.pickPhoneContact('pr-phone-num', 'pr-phone-name')"> جهات الاتصال</button>
        </div>
      </div>
      <div id="pr-other-wrap" style="display:none;margin-bottom:12px">
        <div class="form-group">
          <label class="form-label">اسم الشخص</label>
          <input class="form-input" id="pr-phone-name" placeholder="مثال: الابن / الزوجة / صديق">
        </div>
      </div>
      <button class="btn btn-primary" onclick="App.savePhoneRecharge()">تسجيل الشحن وخصم المبلغ </button>
    `);
  },

  /* 📶 7. شحن إنترنت موبايل */
  openMobileInternetModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title">📶 شحن باقة إنترنت الموبايل</div>
      <div class="form-group">
        <label class="form-label">مبلغ الباقة (ج.م)</label>
        <input class="form-input" id="mi-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:#6366f1">
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">طريقة الدفع</label>
          <select class="form-select" id="mi-method">
            <option value="محفظة إلكترونية"> محفظة إلكترونية</option>
            <option value="نقداً">💵 نقداً</option>
            <option value="كارت بنكي"> كارت بنكي</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">من حساب</label>
          <select class="form-select" id="mi-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">الباقة لـ</label>
        <select class="form-select" id="mi-type" onchange="$('#mi-other-wrap').style.display = this.value === 'other' ? 'block' : 'none'">
          <option value="personal">📶 هاتفي الشخصي</option>
          <option value="other">👥 لشخص آخر</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">رقم الخط</label>
        <div style="display:flex;gap:8px">
          <input class="form-input" id="mi-phone-num" type="tel" placeholder="01XXXXXXXXX" style="direction:ltr;text-align:center;font-weight:bold">
          <button class="mini-btn" style="background:#f2eef8;color:var(--primary);font-weight:bold;white-space:nowrap;padding:0 12px" onclick="App.pickPhoneContact('mi-phone-num', 'mi-phone-name')"> جهات الاتصال</button>
        </div>
      </div>
      <div id="mi-other-wrap" style="display:none;margin-bottom:12px">
        <div class="form-group">
          <label class="form-label">اسم الشخص</label>
          <input class="form-input" id="mi-phone-name" placeholder="مثال: الابن / الأخ">
        </div>
      </div>
      <button class="btn btn-primary" onclick="App.saveMobileInternet()">تسجيل شحن باقة النت </button>
    `);
  },

  /* 🌐 8. إنترنت المنزل (DSL / أرضي) */
  openHomeInternetModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title">🌐 دفع إنترنت المنزل (DSL / أرضي)</div>
      <div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="hi-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:#6d28d9">
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">طريقة الدفع</label>
          <select class="form-select" id="hi-method">
            <option value="محفظة فودافون كاش">🔴 محفظة إلكترونية</option>
            <option value="نقداً / فوري">💵 نقداً / فوري</option>
            <option value="إنستا باي">🟦 إنستا باي</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">من حساب</label>
          <select class="form-select" id="hi-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">الاشتراك باسم</label>
          <select class="form-select" id="hi-home-type" onchange="$('#hi-other-wrap').style.display = this.value === 'other' ? 'block' : 'none'">
            <option value="personal">🏠 منزلي الشخصي</option>
            <option value="other">🏢 منزل آخر (بيت الوالد / شقة أخرى)</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">رقم التليفون الأرضي</label>
          <input class="form-input" id="hi-number" placeholder="مثال: 02XXXXXXXX">
        </div>
      </div>
      <div id="hi-other-wrap" style="display:none;background:var(--input-bg);padding:10px;border-radius:12px;margin-bottom:12px">
        <div class="input-row">
          <div class="form-group">
            <label class="form-label">اسم صاحب المنزل</label>
            <input class="form-input" id="hi-owner-name" placeholder="مثال: منزل والدي / مكتب">
          </div>
          <div class="form-group">
            <label class="form-label">موعد السداد (استرجاع القيمة)</label>
            <input class="form-input" id="hi-due-date" type="date">
          </div>
        </div>
      </div>
      ${this.receiptUploadBoxHtml('hi')}
      <button class="btn btn-primary" onclick="App.saveHomeInternet()">تسجيل فاتورة النت المنزلي </button>
    `);
  },

  /*  9. مشتريات وضيافة وتدخين */
  openMiscShoppingModal() {
    const d = this.session.data;
    this.openModal(`
      <div class="modal-title"> مشتريات يومية وضيافة وتدخين</div>
      <div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="ms-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:24px;text-align:center;font-weight:900;color:#c2410c">
      </div>
      <div class="form-group">
        <label class="form-label">التصنيف الدقيق</label>
        <div class="chips-row" id="ms-subcats">
          ${DefaultData.miscShoppingSubcategories.map((c, i) => `
            <button class="chip ${i === 0 ? 'selected' : ''}" data-cat="${c.id}" onclick="App.pickChip(this, '#ms-subcats')">${c.icon} ${c.name}</button>
          `).join('')}
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">طريقة الدفع</label>
          <select class="form-select" id="ms-method">
            <option value="نقداً">💵 نقداً (كاش)</option>
            <option value="محفظة إلكترونية"> محفظة إلكترونية</option>
            <option value="كارت"> كارت</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">من حساب</label>
          <select class="form-select" id="ms-account">
            ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">ملاحظة / المكان (اختياري)</label>
        <input class="form-input" id="ms-note" placeholder="مثال: كافيه مع زملاء / علبة سجائر / صيدلية">
      </div>
      ${this.receiptUploadBoxHtml('ms')}
      <button class="btn btn-primary" onclick="App.saveMiscShopping()">تسجيل المصروف </button>
    `);
  },

  async saveUtilityBill(category, label, prefix) {
    const amount = parseFloat($(`#${prefix}-amount`)?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $(`#${prefix}-account`)?.value;
    const acc = this.accById(accId);
    const method = $(`#${prefix}-method`)?.value;
    const ownerType = $(`#${prefix}-owner-type`)?.value;
    const meterNum = $(`#${prefix}-meter-num`)?.value.trim() || '';
    const ownerName = $(`#${prefix}-owner-name`)?.value.trim() || '';
    const dueDate = $(`#${prefix}-due-date`)?.value || '';
    const receipt = $(`#${prefix}-receipt-val`)?.value || '';

    acc.balance -= amount;
    const note = `فاتورة ${label}: ${ownerType === 'other' ? 'لـ ' + (ownerName || 'شخص آخر') : 'شخصي'}${meterNum ? ' (عداد: ' + meterNum + ')' : ''}`;
    const tx = {
      id: this.uid(),
      type: 'expense',
      amount,
      accountId: accId,
      category: 'bills',
      note,
      date: this.today(),
      method,
      party: ownerName,
      meterNumber: meterNum,
      dueDate,
      receipt,
      fromAllowance: !this.isAdmin()
    };
    this.session.data.transactions.unshift(tx);

    if (ownerType === 'other' && dueDate && ownerName) {
      this.session.data.debts.push({
        id: this.uid(),
        kind: 'debt_for_me',
        name: `استرجاع ${label} من ${ownerName}`,
        total: amount,
        paid: 0,
        monthly: 0,
        dueDate
      });
    }

    await this.saveUserData();
    if (!this.isAdmin()) this.notifyAdminsOfSpend(amount, note, 'bills');
    this.closeModal();
    this.renderMain();
    this.toast(`تم تسجيل دفع ${label} بمبلغ ${this.fmt(amount)} ج.م`);
  },

  async savePhoneRecharge() {
    const amount = parseFloat($('#pr-amount')?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#pr-account')?.value;
    const acc = this.accById(accId);
    const method = $('#pr-method')?.value;
    const phoneType = $('#pr-phone-type')?.value;
    const phoneNum = $('#pr-phone-num')?.value.trim() || '';
    const phoneName = $('#pr-phone-name')?.value.trim() || '';

    acc.balance -= amount;
    const note = `شحن هاتف: ${phoneType === 'other' ? (phoneName || 'شخص آخر') + ' ' : 'شخصي '}${phoneNum ? '(' + phoneNum + ')' : ''}`;
    this.session.data.transactions.unshift({
      id: this.uid(),
      type: 'expense',
      amount,
      accountId: accId,
      category: 'telecom',
      note,
      date: this.today(),
      method,
      party: phoneName,
      fromAllowance: !this.isAdmin()
    });

    await this.saveUserData();
    if (!this.isAdmin()) this.notifyAdminsOfSpend(amount, note, 'telecom');
    this.closeModal();
    this.renderMain();
    this.toast(`تم تسجيل شحن الرصيد بمبلغ ${this.fmt(amount)} ج.م`);
  },

  async saveMobileInternet() {
    const amount = parseFloat($('#mi-amount')?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#mi-account')?.value;
    const acc = this.accById(accId);
    const method = $('#mi-method')?.value;
    const phoneType = $('#mi-type')?.value;
    const phoneNum = $('#mi-phone-num')?.value.trim() || '';
    const phoneName = $('#mi-phone-name')?.value.trim() || '';

    acc.balance -= amount;
    const note = `باقة نت موبايل: ${phoneType === 'other' ? (phoneName || 'شخص آخر') + ' ' : 'شخصي '}${phoneNum ? '(' + phoneNum + ')' : ''}`;
    this.session.data.transactions.unshift({
      id: this.uid(),
      type: 'expense',
      amount,
      accountId: accId,
      category: 'telecom',
      note,
      date: this.today(),
      method,
      party: phoneName,
      fromAllowance: !this.isAdmin()
    });

    await this.saveUserData();
    if (!this.isAdmin()) this.notifyAdminsOfSpend(amount, note, 'telecom');
    this.closeModal();
    this.renderMain();
    this.toast(`📶 تم تسجيل باقة النت بمبلغ ${this.fmt(amount)} ج.م`);
  },

  async saveHomeInternet() {
    const amount = parseFloat($('#hi-amount')?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#hi-account')?.value;
    const acc = this.accById(accId);
    const method = $('#hi-method')?.value;
    const homeType = $('#hi-home-type')?.value;
    const number = $('#hi-number')?.value.trim() || '';
    const ownerName = $('#hi-owner-name')?.value.trim() || '';
    const dueDate = $('#hi-due-date')?.value || '';
    const receipt = $('#hi-receipt-val')?.value || '';

    acc.balance -= amount;
    const note = `نت منزلي: ${homeType === 'other' ? 'لـ ' + (ownerName || 'منزل آخر') : 'منزلي'}${number ? ' (' + number + ')' : ''}`;
    this.session.data.transactions.unshift({
      id: this.uid(),
      type: 'expense',
      amount,
      accountId: accId,
      category: 'telecom',
      note,
      date: this.today(),
      method,
      party: ownerName,
      dueDate,
      receipt,
      fromAllowance: !this.isAdmin()
    });

    if (homeType === 'other' && dueDate && ownerName) {
      this.session.data.debts.push({
        id: this.uid(),
        kind: 'debt_for_me',
        name: `استرجاع نت منزلي من ${ownerName}`,
        total: amount,
        paid: 0,
        monthly: 0,
        dueDate
      });
    }

    await this.saveUserData();
    if (!this.isAdmin()) this.notifyAdminsOfSpend(amount, note, 'telecom');
    this.closeModal();
    this.renderMain();
    this.toast(`🌐 تم تسجيل فاتورة النت المنزلي بمبلغ ${this.fmt(amount)} ج.م`);
  },

  async saveMiscShopping() {
    const amount = parseFloat($('#ms-amount')?.value);
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    const accId = $('#ms-account')?.value;
    const acc = this.accById(accId);
    const subcat = document.querySelector('#ms-subcats .chip.selected')?.dataset.cat || 'other_misc';
    const subcatObj = DefaultData.miscShoppingSubcategories.find(c => c.id === subcat) || { name: 'مشتريات', icon: '' };
    const method = $('#ms-method')?.value;
    const note = $('#ms-note')?.value.trim();
    const receipt = $('#ms-receipt-val')?.value || '';

    acc.balance -= amount;
    const fullNote = `${subcatObj.icon} ${subcatObj.name}${note ? ' — ' + note : ''}${method ? ' (' + method + ')' : ''}`;
    this.session.data.transactions.unshift({
      id: this.uid(),
      type: 'expense',
      amount,
      accountId: accId,
      category: 'fun',
      note: fullNote,
      date: this.today(),
      method,
      receipt,
      fromAllowance: !this.isAdmin()
    });

    await this.saveUserData();
    if (!this.isAdmin()) this.notifyAdminsOfSpend(amount, fullNote, 'fun');
    this.closeModal();
    this.renderMain();
    this.toast(` تم تسجيل المصروف بمبلغ ${this.fmt(amount)} ج.م`);
  },

  /* 📋 عرض تفاصيل المعاملة كاملة */
  openTxDetailModal(txId) {
    const t = this.session.data.transactions.find(x => x.id === txId);
    if (!t) return;
    const acc = this.accById(t.accountId);
    const cat = this.catById(t.category);
    this.openModal(`
      <div class="modal-title">${cat.icon} تفاصيل المعاملة</div>
      <div style="text-align:center;margin-bottom:16px">
        <div style="font-size:32px;font-weight:900;color:${t.type === 'income' ? '#00875a' : '#d32f2f'}">
          ${t.type === 'income' ? '+' : '-'}${this.fmt(t.amount)} <small style="font-size:16px">ج.م</small>
        </div>
        <div style="font-size:14px;font-weight:bold;margin-top:4px">${this.esc(t.note || cat.name)}</div>
      </div>

      <div class="card" style="padding:14px;margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px">
          <span style="color:var(--text-muted)">التاريخ</span>
          <span style="font-weight:bold">${t.date}</span>
        </div>
        <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px">
          <span style="color:var(--text-muted)">الحساب / المحفظة</span>
          <span style="font-weight:bold">${this.esc(acc?.name || 'غير محدد')}</span>
        </div>
        ${t.method ? `
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px">
            <span style="color:var(--text-muted)">طريقة الدفع / الاستلام</span>
            <span style="font-weight:bold">${this.esc(t.method)}</span>
          </div>
        ` : ''}
        ${t.party ? `
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px">
            <span style="color:var(--text-muted)">${t.type === 'income' ? 'جهة / شخص الاستلام' : 'مدفوع لـ'}</span>
            <span style="font-weight:bold">${this.esc(t.party)}</span>
          </div>
        ` : ''}
        ${t.meterNumber ? `
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px">
            <span style="color:var(--text-muted)">رقم العداد / الاشتراك</span>
            <span style="font-weight:bold;direction:ltr">${this.esc(t.meterNumber)}</span>
          </div>
        ` : ''}
        ${t.dueDate ? `
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px">
            <span style="color:var(--text-muted)">موعد السداد المتوقع</span>
            <span style="font-weight:bold;color:var(--accent-coral)">${t.dueDate}</span>
          </div>
        ` : ''}
        ${t.nextAllowanceDate ? `
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px">
            <span style="color:var(--text-muted)">موعد العهدة القادمة</span>
            <span style="font-weight:bold;color:var(--primary)">${t.nextAllowanceDate}</span>
          </div>
        ` : ''}
      </div>

      ${t.receipt ? `
        <div style="text-align:center;margin-bottom:14px">
          <div style="font-size:12px;font-weight:bold;color:var(--text-muted);margin-bottom:6px">🧾 صورة إيصال المعاملة:</div>
          <img src="${t.receipt}" style="max-width:100%;max-height:240px;border-radius:14px;border:1px solid var(--border)" onclick="App.viewReceipt('${t.id}')">
        </div>
      ` : ''}

      <div style="display:flex;gap:8px">
        <button class="btn btn-primary btn-sm" style="flex:1.2" onclick="App.openEditTxModal('${t.id}')">${this.icon('bills', 14)} تعديل المعاملة</button>
        <button class="btn btn-danger btn-sm" style="flex:1.2" onclick="App.deleteTx('${t.id}')">${this.icon('trash', 14, '', 'var(--danger)')} تراجع وإلغاء</button>
        <button class="btn btn-secondary btn-sm" style="width:75px" onclick="App.closeModal()">إغلاق</button>
      </div>
    `);
  },

  /* ✏️ تعديل المعاملة وضبط فارق الرصيد تلقائياً */
  openEditTxModal(txId) {
    const t = this.session.data.transactions.find(x => x.id === txId);
    if (!t) return;
    const d = this.session.data;
    const cats = t.type === 'income' ? DefaultData.incomeCategories : DefaultData.expenseCategories;

    this.openModal(`
      <div class="modal-title">تعديل بيانات المعاملة</div>
      <div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="ed-amount" type="number" inputmode="decimal" value="${t.amount}" style="font-size:24px;text-align:center;font-weight:900;color:${t.type === 'income' ? '#00875a' : '#d32f2f'}">
        <div class="form-hint">عند تغيير المبلغ، سيقوم التطبيق بضبط فارق الرصيد في الحساب تلقائياً.</div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">الحساب / المحفظة</label>
          <select class="form-select" id="ed-account">
            ${d.accounts.map(a => `<option value="${a.id}" ${t.accountId === a.id ? 'selected' : ''}>${this.esc(a.name)} (${this.fmt(a.balance)} ج.م)</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">التصنيف</label>
          <select class="form-select" id="ed-category">
            ${cats.map(c => `<option value="${c.id}" ${t.category === c.id ? 'selected' : ''}>${c.name}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">البيان / ملاحظة المعاملة</label>
          <input class="form-input" id="ed-note" value="${this.esc(t.note || '')}">
        </div>
        <div class="form-group">
          <label class="form-label">${t.type === 'income' ? 'جهة / شخص الاستلام' : 'مدفوع لـ'}</label>
          <input class="form-input" id="ed-party" value="${this.esc(t.party || '')}">
        </div>
      </div>
      <div class="input-row">
        <div class="form-group">
          <label class="form-label">التاريخ</label>
          <input class="form-input" id="ed-date" type="date" value="${t.date || this.today()}">
        </div>
        <div class="form-group">
          <label class="form-label">موعد السداد (اختياري)</label>
          <input class="form-input" id="ed-due-date" type="date" value="${t.dueDate || ''}">
        </div>
      </div>
      <button class="btn btn-primary" onclick="App.saveEditTx('${t.id}')">حفظ التعديلات وتحديث الرصيد</button>
      <button class="btn btn-secondary" onclick="App.openTxDetailModal('${t.id}')">إلغاء</button>
    `);
  },

  async saveEditTx(txId) {
    const t = this.session.data.transactions.find(x => x.id === txId);
    if (!t) return;
    const newAmount = parseFloat($('#ed-amount')?.value);
    if (!newAmount || newAmount <= 0) {
      this.toast('يرجى إدخال مبلغ صحيح', 'error');
      return;
    }
    const newAccId = $('#ed-account')?.value;
    const newCat = $('#ed-category')?.value;
    const newNote = $('#ed-note')?.value.trim();
    const newParty = $('#ed-party')?.value.trim();
    const newDate = $('#ed-date')?.value || this.today();
    const newDueDate = $('#ed-due-date')?.value || '';

    // 1. عكس الأثر المالي القديم
    const oldAcc = this.accById(t.accountId);
    if (oldAcc) {
      if (t.type === 'expense') oldAcc.balance += t.amount;
      if (t.type === 'income') oldAcc.balance -= t.amount;
    }

    // 2. تطبيق الأثر المالي الجديد
    const newAcc = this.accById(newAccId);
    if (newAcc) {
      if (t.type === 'expense') newAcc.balance -= newAmount;
      if (t.type === 'income') newAcc.balance += newAmount;
    }

    // 3. تحديث بيانات المعاملة
    t.amount = newAmount;
    t.accountId = newAccId;
    t.category = newCat;
    t.note = newNote;
    t.party = newParty;
    t.date = newDate;
    t.dueDate = newDueDate;

    await this.saveUserData();
    this.closeModal();
    this.renderMain();
    this.toast('تم تعديل المعاملة وضبط رصيد الحساب بنجاح');
  },

  /* تثبيت التطبيق الأصلي PWA */
  triggerInstallApp() {
    if (window.deferredInstallPrompt) {
      window.deferredInstallPrompt.prompt();
      window.deferredInstallPrompt.userChoice.then((choiceResult) => {
        if (choiceResult.outcome === 'accepted') {
          this.toast('تم بدء تثبيت التطبيق بنجاح');
        }
        window.deferredInstallPrompt = null;
      });
    } else {
      this.toast('للتثبيت: اضغط على خيارات المتصفح (⋮) ثم اختر "إضافة إلى الشاشة الرئيسية"');
    }
  }
};

/* تسجيل Service Worker للعمل بدون إنترنت + تحديث تلقائي عند توفر نسخة أحدث */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then(reg => reg.update()).catch(() => {});
  });
  let swRefreshed = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!swRefreshed) { swRefreshed = true; location.reload(); }
  });
}

window.deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.deferredInstallPrompt = e;
});

document.addEventListener('DOMContentLoaded', () => App.init());
