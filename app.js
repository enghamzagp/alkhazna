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
    return meta.users.find(u => u.id === id) || this.getDirectory()[id] || { id, name: 'فرد العائلة', avatar: '👤' };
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
      ${mine.some(n => !n.read) ? `<button class="btn btn-secondary" onclick="App.markNotifsRead()">✔ تمييز الكل كمقروء</button>` : ''}`);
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
      this.pushNotif(admin.id, '💸',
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

  catById(id) {
    return DefaultData.expenseCategories.find(c => c.id === id)
        || DefaultData.incomeCategories.find(c => c.id === id)
        || { name: 'أخرى', icon: '📦', color: '#64748b' };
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

  /* ---------------- التعامل مع الصور والرموز التعبيرية ---------------- */
  avatarHtml(avatar, extraStyle = '') {
    if (!avatar) return '👤';
    if (typeof avatar === 'string' && (avatar.startsWith('data:image/') || avatar.startsWith('http://') || avatar.startsWith('https://') || avatar.startsWith('blob:'))) {
      return `<img src="${avatar}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block;${extraStyle}">`;
    }
    return avatar;
  },

  avatarMini(avatar) {
    if (!avatar) return '👤';
    if (typeof avatar === 'string' && avatar.startsWith('data:image/')) {
      return `<img src="${avatar}" alt="" style="width:22px;height:22px;border-radius:50%;object-fit:cover;vertical-align:middle;display:inline-block;margin-left:4px;border:1px solid rgba(0,0,0,.15)">`;
    }
    return avatar;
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
  avatarPickerHtml(prefix, initialAvatar = '👨') {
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
            📸 التقاط بالكاميرا
          </button>
          <button type="button" class="avatar-btn" onclick="document.getElementById('${prefix}-file-gallery').click()">
            🖼️ اختيار صورة من الجهاز
          </button>
          <button type="button" class="avatar-btn" id="${prefix}-reset-btn" style="color:var(--danger);font-size:11px;${isImg ? '' : 'display:none'}" onclick="App.resetAvatarToEmoji('${prefix}')">
            ❌ إزالة الصورة واستخدام رمز
          </button>
        </div>
      </div>
      <div style="font-size:11px;color:var(--text-muted);margin-bottom:6px">أو اختر رمزاً تعبيرياً سريعاً:</div>
      <div class="chips-row" id="${prefix}-avatars">
        ${DefaultData.avatars.map(a => `
          <button type="button" class="chip ${(!isImg && initialAvatar === a) ? 'selected' : ''}" data-av="${a}" onclick="App.pickEmojiAvatar(this, '${prefix}')" style="font-size:20px;padding:6px 10px">${a}</button>
        `).join('')}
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
      document.querySelectorAll(`#${prefix}-avatars .chip`).forEach(c => c.classList.remove('selected'));
      this.toast('📸 تم ضبط الصورة بنجاح');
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
    document.querySelectorAll(`#${prefix}-avatars .chip`).forEach(c => c.classList.remove('selected'));
    chipEl.classList.add('selected');
  },

  resetAvatarToEmoji(prefix) {
    const def = '👤';
    document.getElementById(`${prefix}-avatar-val`).value = def;
    document.getElementById(`${prefix}-preview`).innerHTML = def;
    const resetBtn = document.getElementById(`${prefix}-reset-btn`);
    if (resetBtn) resetBtn.style.display = 'none';
    document.querySelectorAll(`#${prefix}-avatars .chip`).forEach(c => c.classList.toggle('selected', c.dataset.av === def));
    this.toast('تمت العودة للرمز التعبيري');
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
  logos: ['🔐', '💰', '🏦', '🛡️', '💎', '🪙', '👛', '🗝️'],

  /* ---------------- نقطة البداية ---------------- */
  init() {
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
          <div class="lock-logo">${this.getPrefs().logo}</div>
          <div class="lock-title">الخزنة</div>
          <div class="lock-sub">مديرك المالي الشخصي والعائلي<br>يعمل 100% على جهازك — بدون إنترنت نهائياً</div>
          <div style="width:100%;max-width:380px">
            <div class="onboard-feature"><div class="of-icon">👨‍👩‍👧‍👦</div><div><div class="of-title">حسابات منفصلة لكل فرد</div><div class="of-desc">أنت المدير: تدفع العُهَد وتتابع مصاريف العائلة، وكل فرد بياناته وبطاقاته سرية تماماً برمزه الخاص</div></div></div>
            <div class="onboard-feature"><div class="of-icon">📞</div><div><div class="of-title">تحويل وشحن بدون إنترنت</div><div class="of-desc">أكواد USSD جاهزة لفودافون كاش وغيرها: حوّل واشحن كروت بضغطة، والتطبيق يسجل العملية تلقائياً</div></div></div>
            <div class="onboard-feature"><div class="of-icon">🛡️</div><div><div class="of-title">خزنة مشفرة AES-256</div><div class="of-desc">بطاقاتك البنكية وأرقام محافظك السرية مشفرة على الجهاز ولا تخرج منه أبداً</div></div></div>
            <div class="onboard-feature"><div class="of-icon">📊</div><div><div class="of-title">فواتير وأقساط وجمعيات وتقارير</div><div class="of-desc">كهرباء، مياه، غاز، إنترنت، أقساط وجمعيات — مع تقارير شهرية ونسخ احتياطي مشفر</div></div></div>
          </div>
          <button class="btn btn-primary" style="max-width:380px;margin-top:14px" onclick="App.renderOnboarding(2)">ابدأ الإعداد 🚀</button>
          <button class="btn btn-secondary" style="max-width:380px;background:rgba(255,255,255,.1);color:#fff;border-color:rgba(255,255,255,.2)" onclick="App.renderRestoreScreen()">📂 لدي نسخة من هاتف قديم — استعادة</button>
        </div>`;
      return;
    }
    root.innerHTML = `
      <div class="lock-screen">
        <div class="lock-logo">📝</div>
        <div class="lock-title">إنشاء حسابك</div>
        <div class="lock-sub">اختر دورك: المدير يدير العُهَد ويتابع العائلة، والفرد ينضم لعائلة المدير بكود</div>
        <div style="width:100%;max-width:360px;text-align:right">
          <div class="form-group">
            <label class="form-label" style="color:#fff">دوري في العائلة</label>
            <div class="chips-row" id="ob-role">
              <button class="chip selected" data-r="admin" onclick="App.pickChip(this,'#ob-role');document.getElementById('ob-join-wrap').style.display='none'">👑 المدير (رب الأسرة)</button>
              <button class="chip" data-r="member" onclick="App.pickChip(this,'#ob-role');document.getElementById('ob-join-wrap').style.display='block'">👤 فرد — سأنضم لعائلة</button>
            </div>
          </div>
          <div class="form-group" id="ob-join-wrap" style="display:none">
            <label class="form-label" style="color:#fff">كود العائلة من المدير (اختياري — يمكن لاحقاً)</label>
            <input class="form-input" id="ob-famcode" placeholder="FAMXXXXXX-XXXXXXXXXXXX" style="direction:ltr;text-align:center">
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">الاسم</label>
            <input class="form-input" id="ob-name" placeholder="مثال: محمد" value="">
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">صورتك الشخصية أو رمزك</label>
            ${this.avatarPickerHtml('ob', '👨')}
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">رمز PIN سري (4 أرقام أو أكثر)</label>
            <input class="form-input" id="ob-pin" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:6px">
          </div>
          <div class="form-group">
            <label class="form-label" style="color:#fff">تأكيد الرمز</label>
            <input class="form-input" id="ob-pin2" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:6px">
          </div>
          <div class="pin-error" id="ob-err"></div>
          <button class="btn btn-primary" onclick="App.createAdmin()">إنشاء الحساب والدخول 🔓</button>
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
    const avatar = $('#ob-avatar-val')?.value || '👨';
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
        this.toast('🎉 تم إنشاء حسابك والانضمام للعائلة — المزامنة تعمل');
      } catch (e) {
        this.toast('حسابك جاهز، لكن كود العائلة غير صالح — انضم لاحقاً من "المزيد"', 'error');
      }
    } else {
      this.toast('تم إنشاء حسابك بنجاح يا ' + name + ' 🎉');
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
      <div class="lock-screen">
        <div class="lock-logo">${this.getPrefs().logo}</div>
        <div class="lock-title">الخزنة</div>
        <div class="lock-sub">${sel ? 'أدخل رمزك السري' : 'اختر المستخدم ثم أدخل الرمز السري'}</div>
        <div class="users-grid">
          ${meta.users.map(u => `
            <div class="user-chip ${u.id === sel ? 'selected' : ''}" onclick="App.renderLockScreen('${u.id}')">
              <span class="avatar">${this.avatarHtml(u.avatar)}</span>
              <div class="uname">${this.esc(u.name)}</div>
              <div class="urole">${u.role === 'admin' ? '👑 المدير' : 'فرد العائلة'}</div>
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
    this.toast(`💰 استلمت ${mine.length > 1 ? mine.length + ' عُهَد' : 'عهدة'} جديدة بإجمالي ${this.fmt(mine.reduce((s, a) => s + a.amount, 0))} ج.م`);
  },

  /* ---------------- الهيكل الرئيسي ---------------- */
  renderMain() {
    const root = $('#app');
    root.innerHTML = `
      <div id="header-area"></div>
      <div class="content" id="content-area"></div>
      <button class="fab" onclick="App.openTxModal()">＋</button>
      <nav class="bottom-nav">
        ${[
          ['home', '🏠', 'الرئيسية'],
          ['reports', '📊', 'التقارير'],
          ['bills', '🧾', 'الفواتير'],
          ['vault', '🛡️', 'الخزنة'],
          ['more', '⚙️', 'المزيد']
        ].map(([id, icon, label]) => `
          <button class="nav-item ${this.ui.tab === id ? 'active' : ''}" onclick="App.switchTab('${id}')">
            <span class="ni">${icon}</span><span class="nl">${label}</span>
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
              <div class="header-name">أهلاً، ${this.esc(u.name)}</div>
              <div class="header-role">${u.role === 'admin' ? '👑 مدير العائلة' : 'حساب شخصي خاص'} · ${window.SyncEngine?.isOn() ? (SyncEngine.online ? '🟢 مزامنة فورية' : '🟡 أوفلاين — سيُزامن تلقائياً') : '📴 يعمل بدون إنترنت'}</div>
            </div>
          </div>
          <div class="header-actions">
            <button class="icon-btn" title="التنبيهات" onclick="App.openNotifsModal()" style="position:relative">🔔${this.unreadCount() > 0 ? `<span style="position:absolute;top:-4px;left:-4px;background:#ef4444;color:#fff;font-size:10px;font-weight:800;min-width:18px;height:18px;border-radius:9px;display:flex;align-items:center;justify-content:center;padding:0 4px">${this.unreadCount()}</span>` : ''}</button>
            <button class="icon-btn" title="قفل" onclick="App.lock()">🔒</button>
          </div>
        </div>
        <div class="total-balance">
          <div class="tb-label">إجمالي أموالك في كل الحسابات</div>
          <div class="tb-value">${this.fmt(total)} <small>ج.م</small></div>
          <div class="tb-row">
            <span class="in">▲ دخل الشهر: ${this.fmt(inc)}</span>
            <span class="out">▼ مصاريف الشهر: ${this.fmt(exp)}</span>
          </div>
        </div>
        ${this.savingsMeterHtml(inc, exp)}
      </header>`;
  },

  /* مؤشر الترشيد: كم صرفت من دخل الشهر + حكمة اليوم */
  frugalQuotes: [
    'القرش الأبيض ينفع في اليوم الأسود',
    'اشترِ ما تحتاجه... لا ما تشتهيه',
    'التوفير نصف المعيشة',
    'اللي يصرف بلا حساب، يعيش بلا حساب',
    'جنيه توفره اليوم، راحة بال بكرة',
    'الغنى الحقيقي: قناعة ودخل أكبر من المصروف',
    'قبل ما تدفع اسأل: هل أحتاجه فعلاً؟',
    'عُسر الحساب من سوء التدبير'
  ],

  savingsMeterHtml(inc, exp) {
    const quote = this.frugalQuotes[new Date().getDate() % this.frugalQuotes.length];
    if (inc <= 0 && exp <= 0) {
      return `<div class="savings-meter"><div class="sm-quote">💡 ${quote}</div></div>`;
    }
    const base = inc > 0 ? inc : exp;
    const pct = Math.min(100, Math.round((exp / base) * 100));
    const saved = inc - exp;
    const cls = pct >= 100 ? 'over' : pct >= 75 ? 'warn' : '';
    const msg = inc <= 0 ? `صرفت ${this.fmt(exp)} ج.م بلا دخل مسجل هذا الشهر`
      : saved >= 0 ? `وفّرت حتى الآن <b>${this.fmt(saved)} ج.م</b> من دخل الشهر`
      : `⚠️ تجاوزت دخل الشهر بـ <b>${this.fmt(-saved)} ج.م</b>`;
    return `<div class="savings-meter">
      <div class="sm-top"><span>صرفت ${pct}% من الدخل</span><span>${msg}</span></div>
      <div class="sm-track"><div class="sm-fill ${cls}" style="width:${pct}%"></div></div>
      <div class="sm-quote">💡 ${quote}</div>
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
      <!-- الأزرار الرئيسية الكبيرة لتسجيل المصروف أو الدخل فوراً -->
      <div class="hero-action-buttons">
        <button class="hero-btn expense" onclick="App.openTxModal('expense')">
          <span class="hb-icon">💸</span>
          <span>تسجيل مصروف</span>
        </button>
        <button class="hero-btn income" onclick="App.openTxModal('income')">
          <span class="hb-icon">💰</span>
          <span>تسجيل دخل / قبض</span>
        </button>
      </div>

      <!-- بطاقة العهدة والمتابعة العائلية في الصدارة -->
      ${this.isAdmin() ? this.adminRequestsCard() + this.familySummaryCard() : this.myAllowanceCard() + this.memberRequestsCard()}

      <!-- شبكة الخدمات العملية السريعة -->
      <div class="card" style="padding:14px">
        <div class="card-title" style="margin-bottom:10px">⚡ خدمات سريعة</div>
        <div class="services-grid-6">
          <div class="service-tile" onclick="App.switchTab('bills')">
            <div class="st-icon" style="background:#fee2e2">🤝</div>
            <div class="st-label">ديون وسلفيات</div>
          </div>
          <div class="service-tile" onclick="App.openPayBillPicker()">
            <div class="st-icon" style="background:#fef3c7">🧾</div>
            <div class="st-label">فواتير ومرافق</div>
          </div>
          <div class="service-tile" onclick="App.openUssdCenter()">
            <div class="st-icon" style="background:#dbeafe">📞</div>
            <div class="st-label">فودافون كاش وUSSD</div>
          </div>
          <div class="service-tile" onclick="App.openRechargeModal()">
            <div class="st-icon" style="background:#f3e8ff">📱</div>
            <div class="st-label">شحن كروت</div>
          </div>
          <div class="service-tile" onclick="App.openExternalTransferModal()">
            <div class="st-icon" style="background:#e0f2fe">📤</div>
            <div class="st-label">تحويل خارجي</div>
          </div>
          <div class="service-tile" onclick="App.openTransferModal()">
            <div class="st-icon" style="background:#f1f5f9">🔁</div>
            <div class="st-label">بين حساباتي</div>
          </div>
        </div>
      </div>

      ${this.favoritesCard()}

      <div class="card">
        <div class="card-title">💼 حساباتي ومحافظي <span class="more" onclick="App.openAccountModal()">+ إضافة حساب</span></div>
        ${d.accounts.map(a => {
          const t = DefaultData.accountTypes.find(x => x.id === a.type) || DefaultData.accountTypes[0];
          return `<div class="account-row" onclick="App.openAccountModal('${a.id}')">
            <div class="acc-icon">${t.icon}</div>
            <div class="acc-info"><div class="acc-name">${this.esc(a.name)}</div><div class="acc-type">${t.name}</div></div>
            <div class="acc-balance ${a.balance < 0 ? 'neg' : ''}">${this.fmt(a.balance)} ج.م</div>
          </div>`;
        }).join('')}
      </div>

      <div class="card">
        <div class="card-title">🕐 آخر العمليات <span class="more" onclick="App.switchTab('reports')">عرض الكل</span></div>
        ${recent.length === 0 ? `<div class="empty-state"><div class="es-icon">📝</div><p>لا توجد عمليات بعد<br>اضغط أحد الزرين بالأعلى لتسجيل أول مصروف أو دخل</p></div>`
          : recent.map(t => this.txRowHtml(t)).join('')}
      </div>`;
  },

  txRowHtml(t) {
    const acc = this.accById(t.accountId);
    let icon, title, cls, sign;
    if (t.type === 'transfer') {
      const to = this.accById(t.toAccountId);
      icon = '🔁'; title = `تحويل: ${acc?.name || '؟'} ← ${to?.name || '؟'}`; cls = ''; sign = '';
    } else {
      const cat = this.catById(t.category);
      icon = cat.icon;
      title = t.note || cat.name;
      cls = t.type; sign = t.type === 'income' ? '+' : '-';
    }
    return `<div class="tx-row">
      <div class="tx-icon" style="background:${t.type === 'income' ? '#d1fae5' : t.type === 'transfer' ? '#dbeafe' : '#fee2e2'}">${icon}</div>
      <div class="tx-info"><div class="tx-title">${this.esc(title)}</div>
      <div class="tx-meta">${t.date} · ${this.esc(acc?.name || '')}</div></div>
      <div class="tx-amount ${cls}">${sign}${this.fmt(t.amount)}</div>
      <button class="mini-btn danger" onclick="App.deleteTx('${t.id}')">🗑</button>
    </div>`;
  },

  async deleteTx(id) {
    const d = this.session.data;
    const t = d.transactions.find(x => x.id === id);
    if (!t) return;
    if (!confirm('حذف هذه العملية وإرجاع المبلغ للحساب؟')) return;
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
    this.renderMain();
    this.toast('تم حذف العملية');
  },

  /* ---- بطاقة ملخص العائلة (للمدير) ---- */
  familySummaryCard() {
    const members = this.familyMembers();
    if (members.length === 0) {
      return `<div class="card">
        <div class="card-title">👨‍👩‍👧‍👦 عائلتي</div>
        <div class="empty-state"><div class="es-icon">👨‍👩‍👧‍👦</div>
        <p>أضف أفراد العائلة (الزوجة، الأبناء...)<br>لكل فرد حساب سري خاص، وأنت تدفع العهدة وتتابع الملخص</p>
        <button class="btn btn-primary btn-sm" style="margin-top:10px" onclick="App.openAddMemberModal()">+ إضافة فرد</button></div>
      </div>`;
    }
    const allow = this.getAllowances();
    const m = this.monthKey();
    return `<div class="card">
      <div class="card-title">👨‍👩‍👧‍👦 متابعة العائلة (هذا الشهر) <span class="more" onclick="App.openFamilyManager()">إدارة</span></div>
      ${members.map(u => {
        const s = this.getSummary(u.id);
        const spent = (s && s.month === m) ? s.expense : 0;
        const given = allow.filter(a => a.to === u.id && a.date.startsWith(m)).reduce((x, a) => x + a.amount, 0);
        return `<div class="member-summary">
          <div class="ms-avatar">${this.avatarHtml(u.avatar)}</div>
          <div class="ms-info"><div class="ms-name">${this.esc(u.name)} ${u.remote ? '<span class="badge blue">📱 هاتفه الخاص</span>' : ''}</div>
          <div class="ms-meta">عهدة الشهر: ${this.fmt(given)} ج.م</div></div>
          <div class="ms-amounts">
            <div class="ms-spent">صرف ${this.fmt(spent)}</div>
            ${given > 0 ? `<div class="ms-left">${spent <= given ? 'متبقي ' + this.fmt(given - spent) : 'تجاوز بـ ' + this.fmt(spent - given)}</div>` : ''}
          </div>
          <button class="mini-btn" style="background:#d1fae5;color:#047857" onclick="App.openPayAllowanceModal('${u.id}')">💰 عهدة</button>
          <button class="mini-btn" style="background:#dbeafe;color:#1d4ed8" onclick="App.openAllowanceLedger('${u.id}')">📜 سجل</button>
        </div>`;
      }).join('')}
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="mini-btn" style="flex:1;background:var(--primary-light);color:var(--primary-dark);font-weight:bold;padding:9px" onclick="App.openMergeAllowancesModal()">🔀 دمج ونقل العهدة بين الهواتف</button>
        <button class="mini-btn" style="flex:1;background:#f1ece0;font-weight:bold;padding:9px" onclick="App.openAddMemberModal()">+ إضافة فرد جديد</button>
      </div>
    </div>`;
  },

  /* ---- سجل العهدة التفصيلي (للمدير): كل الدفعات + مصروفات الفرد منها ---- */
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
      <div class="modal-title">📜 سجل عهدة ${this.avatarMini(u.avatar)} ${this.esc(u.name)}</div>
      <div style="display:flex;gap:8px;text-align:center;margin-bottom:14px">
        <div style="flex:1;background:#d1fae5;border-radius:12px;padding:10px">
          <div style="font-size:10px;color:#047857;font-weight:700">إجمالي العُهَد</div>
          <div style="font-size:16px;font-weight:900;color:#047857">${this.fmt(totalGiven)}</div>
        </div>
        <div style="flex:1;background:#fee2e2;border-radius:12px;padding:10px">
          <div style="font-size:10px;color:#b91c1c;font-weight:700">المصروف منها</div>
          <div style="font-size:16px;font-weight:900;color:#b91c1c">${this.fmt(totalSpent)}</div>
        </div>
        <div style="flex:1;background:${remaining >= 0 ? '#dbeafe' : '#fef3c7'};border-radius:12px;padding:10px">
          <div style="font-size:10px;font-weight:700;color:#1d4ed8">المتبقي</div>
          <div style="font-size:16px;font-weight:900;color:${remaining >= 0 ? '#1d4ed8' : '#b45309'}">${this.fmt(remaining)}</div>
        </div>
      </div>

      <div class="section-divider">💰 دفعات العهدة (${payments.length})</div>
      ${payments.length === 0 ? '<div class="empty-state" style="padding:10px"><p>لم تدفع عُهَداً بعد</p></div>'
      : payments.map(a => `
        <div class="tx-row">
          <div class="tx-icon" style="background:#d1fae5">💰</div>
          <div class="tx-info">
            <div class="tx-title">${a.note ? this.esc(a.note) : 'عهدة'}</div>
            <div class="tx-meta">${a.date} · من: ${this.esc(a.source || 'حسابي')} · ${a.claimed ? '<span class="badge green">✔ استلمها</span>' : '<span class="badge amber">⏳ تصله عند أول دخول</span>'}</div>
          </div>
          <div class="tx-amount income">+${this.fmt(a.amount)}</div>
        </div>`).join('')}

      <div class="section-divider">💸 مصروفات ${this.esc(u.name)} من العهدة (${spends.length})</div>
      ${spends.length === 0 ? '<div class="empty-state" style="padding:10px"><p>لا توجد مصروفات موسومة "من العهدة" بعد<br>تظهر هنا تلقائياً عندما يسجل مصاريفه</p></div>'
      : spends.map(t => {
        const cat = this.catById(t.category);
        return `<div class="tx-row">
          <div class="tx-icon" style="background:#fee2e2">${cat.icon}</div>
          <div class="tx-info">
            <div class="tx-title">${this.esc(t.note || cat.name)}</div>
            <div class="tx-meta">${t.date} · ${cat.name}</div>
          </div>
          <div class="tx-amount expense">-${this.fmt(t.amount)}</div>
        </div>`;
      }).join('')}
      <div class="form-hint" style="margin-top:10px">🔒 ترى هنا فقط ما وسمه ${this.esc(u.name)} كمصروف "من العهدة" — مصاريفه الخاصة وبطاقاته وأرصدته تظل مشفرة وسرية تماماً</div>
      <button class="btn btn-primary" onclick="App.openPayAllowanceModal('${memberId}')">💰 دفع عهدة جديدة</button>`);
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
      return `<div class="card" style="background:var(--gold-light);border:1.5px solid #e4d3a8">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div>
            <div style="font-weight:bold;font-size:13.5px;color:#8a6420">🤝 لم تظهر عهدتك بعد؟</div>
            <div style="font-size:11.5px;color:#8a6420;margin-top:3px">لو كان المدير قد سجل لك العهدة باسم آخر (مثل: الزوجة)، اضغطي لربطها فوراً:</div>
          </div>
          <button class="mini-btn" style="background:#166d52;color:#fff;font-weight:bold;white-space:nowrap;padding:9px 14px" onclick="App.openLinkToAdminProfileModal()">🔗 ربط العهدة</button>
        </div>
      </div>`;
    }

    return `<div class="card">
      <div class="card-title">
        <span>🤝 عهدة الشهر من المدير</span>
        <span class="more" style="font-size:11px" onclick="App.openLinkToAdminProfileModal()">🔗 ربط باسم آخر</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700">
        <span>استلمت: ${this.fmt(given)} ج.م</span>
        <span style="color:${spent > given ? 'var(--danger)' : 'var(--primary)'}">صرفت: ${this.fmt(spent)} ج.م</span>
      </div>
      <div class="progress-bar"><div class="progress-fill ${pct > 85 ? (pct >= 100 ? 'over' : 'warn') : ''}" style="width:${pct}%"></div></div>
      <div class="form-hint">${spent <= given ? 'متبقي معك من العهدة: ' + this.fmt(given - spent) + ' ج.م' : '⚠️ تجاوزت العهدة بمقدار ' + this.fmt(spent - given) + ' ج.م'}</div>
    </div>`;
  },

  /* ================= طلبات التصريح بصرف خارج العهدة ================= */

  // بطاقة المدير: الطلبات المعلقة للموافقة أو الرفض
  adminRequestsCard() {
    const pending = this.getRequests().filter(r => r.status === 'pending');
    if (pending.length === 0) return '';
    return `<div class="card" style="border:2px solid #fbbf24">
      <div class="card-title">📨 طلبات تصريح بانتظارك (${pending.length})</div>
      ${pending.map(r => `
        <div style="padding:10px 0;border-bottom:1px solid var(--border)">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
            <div class="ms-avatar" style="width:40px;height:40px;font-size:20px">${this.avatarHtml(r.fromAvatar || '👤')}</div>
            <div style="flex:1">
              <div class="acc-name">${this.esc(r.fromName)} يطلب <b style="color:var(--danger)">${this.fmt(r.amount)} ج.م</b> خارج العهدة</div>
              <div class="acc-type">السبب: ${this.esc(r.reason)} · ${r.date}</div>
            </div>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-primary btn-sm" style="flex:1" onclick="App.approveRequest('${r.id}')">✅ موافقة</button>
            <button class="btn btn-danger btn-sm" style="flex:1" onclick="App.rejectRequest('${r.id}')">❌ رفض</button>
          </div>
        </div>`).join('')}
    </div>`;
  },

  // بطاقة الفرد: طلباتي وحالتها + زر طلب جديد
  memberRequestsCard() {
    const mine = this.getRequests().filter(r => r.from === this.session.userId).slice(0, 5);
    const statusBadge = (r) => r.status === 'pending' ? '<span class="badge amber">⏳ بانتظار الموافقة</span>'
      : r.status === 'approved' ? '<span class="badge green">✅ تمت الموافقة</span>'
      : '<span class="badge red">❌ مرفوض</span>';
    return `<div class="card">
      <div class="card-title">📨 طلبات الصرف الإضافي <span class="more" onclick="App.openRequestModal()">+ طلب جديد</span></div>
      ${mine.length === 0 ? `<div class="empty-state" style="padding:12px"><p>محتاج مبلغ ضروري خارج العهدة؟<br>اطلب تصريحاً من المدير ويصله فوراً</p>
        <button class="btn btn-primary btn-sm" style="margin-top:8px" onclick="App.openRequestModal()">📨 طلب تصريح صرف</button></div>`
      : mine.map(r => `
        <div style="padding:9px 0;border-bottom:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <div>
              <div class="acc-name">${this.fmt(r.amount)} ج.م — ${this.esc(r.reason)}</div>
              <div class="acc-type">${r.date}${r.decideNote ? ' · رد المدير: ' + this.esc(r.decideNote) : ''}</div>
            </div>
            ${statusBadge(r)}
          </div>
        </div>`).join('')}
    </div>`;
  },

  openRequestModal() {
    this.openModal(`
      <div class="modal-title">📨 طلب تصريح صرف خارج العهدة</div>
      <div class="form-hint" style="margin-bottom:12px">للضروريات — يصل طلبك للمدير فوراً (مع المزامنة) أو عند فتحه التطبيق، وستصلك الموافقة أو الرفض بتنبيه</div>
      <div class="form-group">
        <label class="form-label">المبلغ المطلوب (ج.م)</label>
        <input class="form-input" id="rq-amount" type="number" inputmode="decimal" placeholder="0" style="text-align:center;font-size:22px;font-weight:800">
      </div>
      <div class="form-group">
        <label class="form-label">سبب الطلب (مهم للموافقة)</label>
        <input class="form-input" id="rq-reason" placeholder="مثال: دكتور أسنان ضروري">
      </div>
      <button class="btn btn-primary" onclick="App.sendRequest()">📤 إرسال الطلب للمدير</button>`);
  },

  sendRequest() {
    const amount = parseFloat($('#rq-amount').value);
    const reason = $('#rq-reason').value.trim();
    if (!amount || amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    if (!reason) { this.toast('اكتب سبب الطلب', 'error'); return; }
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
    adminIds.forEach(aid => this.pushNotif(aid, '📨', `${this.avatarMini(me.avatar)} ${me.name} يطلب تصريح صرف ${this.fmt(amount)} ج.م — ${reason}`));
    this.closeModal(); this.renderTab();
    this.toast('📤 تم إرسال طلبك للمدير');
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
      <div class="modal-title">✅ تمت الموافقة</div>
      <div style="text-align:center;font-size:14px;color:var(--text-muted);margin-bottom:14px;line-height:1.8">
        وافقت على صرف <b>${this.fmt(r.amount)} ج.م</b> لـ ${r.fromAvatar} ${this.esc(r.fromName)}<br>هل تريد دفع المبلغ الآن كعهدة إضافية ليصله في حسابه؟
      </div>
      <button class="btn btn-primary" onclick="App.openPayAllowanceModal('${r.from}', ${r.amount}, 'تصريح معتمد: ${this.esc(r.reason).replace(/'/g, '')}')">💰 دفع المبلغ الآن كعهدة</button>
      <button class="btn btn-secondary" onclick="App.closeModal()">لاحقاً / سأعطيه كاش يدوياً</button>`);
  },

  rejectRequest(reqId) {
    const note = prompt('سبب الرفض (اختياري — سيصل للفرد):') || '';
    const list = this.getRequests();
    const r = list.find(x => x.id === reqId);
    if (!r) return;
    r.status = 'rejected';
    r.decidedAt = this.today();
    r.decideNote = note.trim();
    this.saveRequests(list, [r.id]);
    this.pushNotif(r.from, '❌', `تم رفض طلبك (${this.fmt(r.amount)} ج.م — ${r.reason})${note ? ' — السبب: ' + note : ''}`);
    this.renderMain();
    this.toast('تم رفض الطلب وإخطار ' + r.fromName);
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
      <div class="modal-title">تسجيل عملية جديدة</div>
      <div class="seg-tabs">
        <button class="seg-tab ${type === 'expense' ? 'active' : ''}" onclick="App.openTxModal('expense')">💸 مصروف</button>
        <button class="seg-tab ${type === 'income' ? 'active' : ''}" onclick="App.openTxModal('income')">💰 دخل</button>
        <button class="seg-tab" onclick="App.openTransferModal()">🔁 تحويل</button>
      </div>
      <div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="tx-amount" type="number" inputmode="decimal" placeholder="0.00" style="font-size:22px;text-align:center;font-weight:800">
      </div>
      <div class="form-group">
        <label class="form-label">التصنيف</label>
        <div class="chips-row" id="tx-cats">
          ${cats.map((c, i) => `<button class="chip ${i === 0 ? 'selected' : ''}" data-cat="${c.id}" onclick="App.pickChip(this,'#tx-cats')">${c.icon} ${c.name}</button>`).join('')}
        </div>
      </div>
      ${type === 'expense' ? `
      <div class="form-group">
        <label class="form-label">طبيعة المصروف</label>
        <div class="chips-row" id="tx-necessity">
          <button class="chip selected" data-n="essential" onclick="App.pickNecessity(this)">🧺 ضروري</button>
          <button class="chip luxury-warn" data-n="luxury" onclick="App.pickNecessity(this)">🎈 كمالي / رفاهية</button>
        </div>
        <div class="form-hint" id="tx-necessity-hint">المصاريف الضرورية: أكل، فواتير، علاج، تعليم، مواصلات...</div>
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">${type === 'income' ? 'إلى حساب' : 'من حساب'}</label>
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
          <label class="form-label">${type === 'income' ? 'المصدر أو البيان (من أين ورد؟)' : 'ملاحظة (اختياري)'}</label>
          <input class="form-input" id="tx-note" placeholder="${type === 'income' ? 'مثال: من صديقي محمد / سلفة / أرباح' : 'مثال: سوبر ماركت'}">
        </div>
      </div>
      ${type === 'expense' && !this.isAdmin() ? `
      <div class="form-group">
        <label class="form-label" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="tx-from-allowance" checked style="width:18px;height:18px;accent-color:var(--primary)">
          🤝 هذا المصروف من العهدة (سيظهر في سجل العهدة عند المدير)
        </label>
        <div class="form-hint">ألغِ العلامة لو المصروف من فلوسك الخاصة — ساعتها يظل خاصاً تماماً ولا يراه أحد</div>
      </div>` : ''}
      <button class="btn btn-primary" onclick="App.saveTx('${type}')">حفظ العملية ✔</button>`);
  },

  // اختيار طبيعة المصروف مع رسالة ترشيد لطيفة عند "كمالي"
  pickNecessity(el) {
    this.pickChip(el, '#tx-necessity');
    const hint = $('#tx-necessity-hint');
    if (el.dataset.n === 'luxury') {
      hint.innerHTML = '🤔 <b>لحظة تفكير:</b> هل تحتاجه فعلاً؟ هل يقربك من أهدافك؟ لو نعم — سجّله براحتك، الوعي هو المطلوب';
      hint.style.color = '#8a6420';
    } else {
      hint.textContent = 'المصاريف الضرورية: أكل، فواتير، علاج، تعليم، مواصلات...';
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
      this.toast(type === 'expense' ? '💸 تم تسجيل المصروف' : '💰 تم تسجيل الدخل');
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
    if (spent > b) this.toast(`⚠️ تجاوزت ميزانية "${this.catById(catId).name}" (${this.fmt(b)} ج.م)`, 'error');
    else if (spent > b * 0.85) this.toast(`⚠️ اقتربت من حد ميزانية "${this.catById(catId).name}"`);
  },

  openTransferModal() {
    const d = this.session.data;
    if (d.accounts.length < 2) {
      this.closeModal();
      this.toast('أضف حساباً آخر أولاً لتحوّل بينهما', 'error');
      return;
    }
    this.openModal(`
      <div class="modal-title">🔁 تحويل بين حساباتي</div>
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
      <button class="btn btn-primary" onclick="App.saveTransfer()">تنفيذ التحويل ✔</button>
      <button class="btn btn-secondary" onclick="App.openExternalTransferModal()">📤 أريد التحويل لجهة خارجية (بنك / محفظة شخص آخر)</button>`);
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
    this.toast('✔ تم التحويل بين الحسابين');
  },

  /* ================= المفضلة ⭐ (جهات التحويل والدفع السريع) ================= */
  favType(id) { return DefaultData.favoriteTypes.find(t => t.id === id) || DefaultData.favoriteTypes[7]; },

  favoritesCard() {
    const favs = this.session.data.favorites || [];
    return `<div class="card">
      <div class="card-title">⭐ المفضلة — تحويل ودفع سريع <span class="more" onclick="App.openFavoriteModal()">+ إضافة</span></div>
      ${favs.length === 0 ? `<div class="empty-state" style="padding:12px"><p>احفظ الأرقام المتكررة (محفظة أختك، عداد كهرباء بيت والدتك، موبايل...)<br>ونفّذ التحويل أو الدفع بضغطة واحدة</p></div>`
      : favs.map(f => {
        const t = this.favType(f.type);
        return `<div class="account-row" onclick="App.openFavoriteActions('${f.id}')">
          <div class="acc-icon">${t.icon}</div>
          <div class="acc-info">
            <div class="acc-name">${this.esc(f.name)}</div>
            <div class="acc-type" style="direction:ltr;text-align:right">${this.esc(f.number)} · ${t.name}</div>
          </div>
          <span style="color:var(--primary);font-weight:800;font-size:13px">${t.action} ←</span>
        </div>`;
      }).join('')}
    </div>`;
  },

  openFavoriteModal(favId = null) {
    const f = favId ? this.session.data.favorites.find(x => x.id === favId) : null;
    this.openModal(`
      <div class="modal-title">${f ? '✏️ تعديل جهة مفضلة' : '⭐ إضافة جهة مفضلة'}</div>
      <div class="form-group">
        <label class="form-label">النوع</label>
        <div class="chips-row" id="fv-types">
          ${DefaultData.favoriteTypes.map((t, i) => `<button class="chip ${f ? (f.type === t.id ? 'selected' : '') : i === 0 ? 'selected' : ''}" data-t="${t.id}" onclick="App.pickChip(this,'#fv-types')">${t.icon} ${t.name}</button>`).join('')}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">الاسم</label>
        <input class="form-input" id="fv-name" placeholder="مثال: محفظة أختي منى / عداد كهرباء بيت والدتي" value="${f ? this.esc(f.name) : ''}">
      </div>
      <div class="form-group">
        <label class="form-label">الرقم (محفظة / حساب / عداد / موبايل)</label>
        <input class="form-input" id="fv-number" placeholder="الرقم" value="${f ? this.esc(f.number) : ''}" style="direction:ltr;text-align:center">
      </div>
      <div class="form-group">
        <label class="form-label">ملاحظة (اختياري)</label>
        <input class="form-input" id="fv-note" placeholder="مثال: بنك مصر - فرع المعادي" value="${f ? this.esc(f.note || '') : ''}">
      </div>
      <button class="btn btn-primary" onclick="App.saveFavorite(${f ? `'${f.id}'` : 'null'})">حفظ ✔</button>
      ${f ? `<button class="btn btn-danger" onclick="App.deleteFavorite('${f.id}')">حذف من المفضلة 🗑</button>` : ''}`);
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
    this.toast('⭐ تم الحفظ في المفضلة');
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
      <div class="modal-title">${t.icon} ${this.esc(f.name)}</div>
      <div class="secret-value" style="margin-bottom:14px"><span>${this.esc(f.number)}</span>
        <button class="mini-btn" onclick="App.copyText('${this.esc(f.number)}')">📋 نسخ الرقم</button>
      </div>
      ${f.note ? `<div class="form-hint" style="margin-bottom:12px">📝 ${this.esc(f.note)}</div>` : ''}

      ${isWalletish ? `
        <button class="btn btn-primary" onclick="App.openUssdForm('vf_cash','${f.type === 'mobile' ? 'billMobile' : 'send'}','${f.id}')">📞 ${f.type === 'mobile' ? 'شحن رصيده' : 'تحويل فلوس'} بكود فودافون كاش (بدون نت)</button>
        <button class="btn btn-secondary" onclick="App.openExternalTransferModal('${f.id}')">💾 تسجيل تحويل يدوي كمصروف</button>
      ` : isMeter ? `
        <button class="btn btn-primary" onclick="App.openExternalTransferModal('${f.id}')">💾 تسجيل ${t.action} العداد كمصروف</button>
        <div class="form-hint" style="margin-top:8px">💡 انسخ رقم العداد واستخدمه في ماكينة فوري أو منفذ الشركة، ثم سجّل المبلغ هنا</div>
      ` : `
        <button class="btn btn-primary" onclick="App.openExternalTransferModal('${f.id}')">📤 تسجيل تحويل لهذه الجهة كمصروف</button>
      `}
      <div style="display:flex;gap:8px;margin-top:6px">
        <button class="btn btn-secondary btn-sm" style="flex:1" onclick="App.openFavoriteModal('${f.id}')">✏️ تعديل</button>
        <button class="btn btn-danger btn-sm" style="flex:1" onclick="App.deleteFavorite('${f.id}')">🗑 حذف</button>
      </div>`);
  },

  /* ================= التحويل الخارجي (خارج الأسرة) ================= */
  openExternalTransferModal(favId = null) {
    const d = this.session.data;
    const fav = favId ? d.favorites.find(x => x.id === favId) : null;
    const favs = d.favorites || [];
    this.openModal(`
      <div class="modal-title">📤 تحويل / دفع لجهة خارجية</div>
      ${favs.length && !fav ? `
      <div class="form-group">
        <label class="form-label">اختيار سريع من المفضلة</label>
        <div class="chips-row">
          ${favs.slice(0, 8).map(f => `<button class="chip" onclick="App.openExternalTransferModal('${f.id}')">${this.favType(f.type).icon} ${this.esc(f.name)}</button>`).join('')}
        </div>
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">اسم المستلم / الجهة</label>
        <input class="form-input" id="et-name" placeholder="مثال: أختي منى / عداد كهرباء والدتي" value="${fav ? this.esc(fav.name) : ''}">
      </div>
      <div class="input-row">
        <div class="form-group" style="flex:1.4">
          <label class="form-label">رقم المحفظة / الحساب / العداد</label>
          <input class="form-input" id="et-number" placeholder="الرقم" value="${fav ? this.esc(fav.number) : ''}" style="direction:ltr;text-align:center">
        </div>
        <div class="form-group">
          <label class="form-label">نوع الجهة</label>
          <select class="form-select" id="et-kind">
            ${DefaultData.favoriteTypes.map(t => `<option value="${t.id}" ${fav && fav.type === t.id ? 'selected' : ''}>${t.icon} ${t.name}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">المبلغ (ج.م)</label><input class="form-input" id="et-amount" type="number" inputmode="decimal" placeholder="0" style="font-weight:800;text-align:center;font-size:18px"></div>
        <div class="form-group"><label class="form-label">الرسوم (اختياري)</label><input class="form-input" id="et-fee" type="number" inputmode="decimal" placeholder="0"></div>
      </div>
      <div class="form-group">
        <label class="form-label">الخصم من حساب</label>
        <select class="form-select" id="et-account">
          ${d.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}
        </select>
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">التاريخ</label><input class="form-input" id="et-date" type="date" value="${this.today()}"></div>
        <div class="form-group"><label class="form-label">الغرض</label><input class="form-input" id="et-purpose" placeholder="مثال: مساعدة / هدية / شحن عداد"></div>
      </div>
      ${!fav ? `
      <div class="form-group">
        <label class="form-label" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="et-save-fav" checked style="width:18px;height:18px;accent-color:var(--primary)">
          ⭐ حفظ هذه الجهة في المفضلة للمرات القادمة
        </label>
      </div>` : ''}
      <button class="btn btn-primary" onclick="App.saveExternalTransfer(${fav ? `'${fav.id}'` : 'null'})">💾 تسجيل التحويل وخصم المبلغ ✔</button>`);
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
    this.toast(`✔ تم تسجيل ${this.fmt(amount)} ج.م إلى ${name}${fee ? ' + رسوم ' + this.fmt(fee) : ''}`);
  },

  /* ================= الحسابات ================= */
  openAccountModal(accId = null) {
    const acc = accId ? this.accById(accId) : null;
    this.openModal(`
      <div class="modal-title">${acc ? 'تعديل الحساب' : '➕ إضافة حساب / محفظة'}</div>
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
      <button class="btn btn-primary" onclick="App.saveAccount(${acc ? `'${acc.id}'` : 'null'})">${acc ? 'حفظ التعديلات' : 'إضافة الحساب'} ✔</button>
      ${acc && this.session.data.accounts.length > 1 ? `<button class="btn btn-danger" onclick="App.deleteAccount('${acc.id}')">حذف الحساب 🗑</button>` : ''}`);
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
    this.toast('✔ تم حفظ الحساب');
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
      <div class="modal-title">📞 مركز التحويل والشحن (بدون إنترنت)</div>
      <div class="form-hint" style="margin-bottom:14px">اختر الخدمة وسيفتح التطبيق شاشة الاتصال بالكود جاهزاً — بعد إتمام العملية سيسألك التطبيق لتسجيلها تلقائياً في حساباتك</div>
      ${DefaultData.walletProviders.map(p => `
        <div class="section-divider">${p.icon} ${p.name}</div>
        ${p.note ? `<div class="form-hint" style="margin-bottom:8px">${p.note}</div>` : ''}
        ${Object.entries(p.ussd).map(([k, u]) => `
          <div class="ussd-card">
            <div class="ussd-info">
              <div class="ussd-name">${u.label}</div>
              <div class="ussd-code">${u.code}</div>
            </div>
            ${u.needs && u.needs.length ? `
              <button class="ussd-call" onclick="App.openUssdForm('${p.id}','${k}')">تجهيز 📝</button>
            ` : `
              <button class="ussd-call" onclick="App.dialUssd('${encodeURIComponent(u.code)}')">اتصال 📞</button>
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
      <div class="modal-title">${p.icon} ${u.label} — ${p.name}</div>
      ${needsPhone ? `
      ${phoneFavs.length ? `<div class="form-group">
        <label class="form-label">⭐ من المفضلة</label>
        <div class="chips-row">
          ${phoneFavs.slice(0, 6).map(f => `<button class="chip ${fav && fav.id === f.id ? 'selected' : ''}" onclick="document.getElementById('us-phone').value='${this.esc(f.number)}';document.getElementById('us-note').value='${this.esc(f.name)}';App.pickChip(this,'.chips-row')">${this.favType(f.type).icon} ${this.esc(f.name)}</button>`).join('')}
        </div>
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">رقم الموبايل / المحفظة المستلمة</label>
        <input class="form-input" id="us-phone" type="tel" inputmode="numeric" placeholder="01XXXXXXXXX" value="${fav ? this.esc(fav.number) : ''}" style="direction:ltr;text-align:center">
      </div>` : ''}
      ${needsAmount ? `<div class="form-group">
        <label class="form-label">المبلغ (ج.م)</label>
        <input class="form-input" id="us-amount" type="number" inputmode="decimal" placeholder="0" style="text-align:center;font-size:20px;font-weight:800">
      </div>` : ''}
      <div class="form-group">
        <label class="form-label">تسجيل العملية من حساب</label>
        <select class="form-select" id="us-account">
          ${this.session.data.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}
        </select>
        <div class="form-hint">بعد نجاح الاتصال سيسجل التطبيق المبلغ كمصروف/تحويل من هذا الحساب</div>
      </div>
      <div class="form-group">
        <label class="form-label">ملاحظة (مثال: تحويل لوالدتي)</label>
        <input class="form-input" id="us-note" placeholder="اختياري" value="${fav ? this.esc(fav.name) : ''}">
      </div>
      <button class="btn btn-primary" onclick="App.execUssd('${providerId}','${key}')">📞 اتصال وتنفيذ الكود</button>`);
  },

  dialUssd(encodedCode) {
    const code = decodeURIComponent(encodedCode);
    // ترميز # لتعمل في روابط tel:
    const telCode = code.replace(/#/g, '%23');
    window.location.href = 'tel:' + telCode;
    this.toast('📞 جاري فتح شاشة الاتصال بالكود...');
  },

  execUssd(providerId, key) {
    const p = DefaultData.walletProviders.find(x => x.id === providerId);
    const u = p.ussd[key];
    const phone = $('#us-phone')?.value.trim() || '';
    const amount = parseFloat($('#us-amount')?.value) || 0;
    const note = $('#us-note').value.trim();
    const accId = $('#us-account').value;
    if (u.needs.includes('phone') && !/^01\d{9}$/.test(phone)) { this.toast('أدخل رقم موبايل صحيح (11 رقم يبدأ بـ 01)', 'error'); return; }
    if (u.needs.includes('amount') && amount <= 0) { this.toast('أدخل المبلغ', 'error'); return; }
    let code = u.code.replace('{phone}', phone).replace('{amount}', amount);
    const telCode = code.replace(/#/g, '%23').replace(/\*/g, '*');
    window.location.href = 'tel:' + telCode;
    // اعرض نافذة تأكيد التسجيل بعد العودة
    setTimeout(() => {
      this.openModal(`
        <div class="modal-title">هل تمت العملية بنجاح؟</div>
        <div style="text-align:center;font-size:14px;color:var(--text-muted);margin-bottom:14px;line-height:1.8">
          ${p.icon} ${u.label}<br>
          ${phone ? 'إلى: <b style="direction:ltr">' + phone + '</b><br>' : ''}
          ${amount ? 'المبلغ: <b>' + this.fmt(amount) + ' ج.م</b>' : ''}
        </div>
        <button class="btn btn-primary" onclick="App.logUssdTx('${accId}', ${amount}, '${this.esc(note).replace(/'/g, '')}', '${p.name} - ${u.label}' , '${phone}')">✔ نعم، سجّل العملية وخصم المبلغ</button>
        <button class="btn btn-secondary" onclick="App.closeModal()">لا، لم تتم / إلغاء</button>`);
    }, 1200);
  },

  async logUssdTx(accId, amount, note, label, phone) {
    if (amount > 0) {
      const acc = this.accById(accId);
      acc.balance -= amount;
      this.session.data.transactions.unshift({
        id: this.uid(), type: 'expense', amount, accountId: accId,
        category: 'family', note: (note || label) + (phone ? ' ← ' + phone : ''),
        date: this.today(), source: 'ussd'
      });
      await this.saveUserData();
    }
    this.closeModal(); this.renderMain();
    this.toast('✔ تم تسجيل العملية وخصمها من حسابك');
  },

  openRechargeModal() {
    this.openModal(`
      <div class="modal-title">📱 شحن كروت الموبايل (بدون إنترنت)</div>
      <div class="form-hint" style="margin-bottom:12px">اكشط الكارت، اكتب الرقم، واضغط اتصال — الكود يتنفذ فوراً من غير نت</div>
      <div class="form-group">
        <label class="form-label">رقم الكارت المكشوط</label>
        <input class="form-input" id="rc-card" type="tel" inputmode="numeric" placeholder="رقم الكارت" style="direction:ltr;text-align:center;letter-spacing:2px">
      </div>
      ${DefaultData.telecomRecharge.filter(r => r.needs.includes('card')).map(r => `
        <div class="ussd-card">
          <div class="ussd-info"><div class="ussd-name">${r.icon} ${r.name}</div><div class="ussd-code">${r.code}</div></div>
          <button class="ussd-call" onclick="App.dialRecharge('${encodeURIComponent(r.code)}')">اتصال 📞</button>
        </div>`).join('')}
      <div class="section-divider">الاستعلام عن الرصيد</div>
      ${DefaultData.telecomRecharge.filter(r => !r.needs.length).map(r => `
        <div class="ussd-card">
          <div class="ussd-info"><div class="ussd-name">${r.icon} ${r.name}</div><div class="ussd-code">${r.code}</div></div>
          <button class="ussd-call" onclick="App.dialUssd('${encodeURIComponent(r.code)}')">اتصال 📞</button>
        </div>`).join('')}`);
  },

  dialRecharge(encodedCode) {
    const card = $('#rc-card').value.trim().replace(/\D/g, '');
    if (!card || card.length < 10) { this.toast('اكتب رقم الكارت أولاً', 'error'); return; }
    const code = decodeURIComponent(encodedCode).replace('{card}', card);
    window.location.href = 'tel:' + code.replace(/#/g, '%23');
    this.toast('📞 جاري شحن الكارت...');
  },

  /* ================= تبويب الفواتير ================= */
  viewBills() {
    const d = this.session.data;
    const m = this.monthKey();
    const paidThisMonth = d.transactions.filter(t => t.billerId && t.date.startsWith(m)).map(t => t.billerId);
    return `
      <div class="card">
        <div class="card-title">🧾 فواتيري وخدماتي الشهرية <span class="more" onclick="App.openBillerModal()">+ إضافة</span></div>
        ${d.billers.length === 0 ? `<div class="empty-state"><div class="es-icon">🧾</div><p>سجّل فواتيرك الثابتة مرة واحدة<br>(كهرباء، مياه، غاز، إنترنت، موبايل...)<br>وبعدها ادفع وسجّل بضغطة واحدة كل شهر</p></div>`
        : d.billers.map(b => {
          const bt = DefaultData.billTypes.find(x => x.id === b.type) || DefaultData.billTypes[7];
          const paid = paidThisMonth.includes(b.id);
          const dueSoon = b.dueDay && (new Date().getDate() >= b.dueDay - 3) && !paid;
          return `<div class="account-row">
            <div class="acc-icon" style="background:${bt.color}22">${bt.icon}</div>
            <div class="acc-info">
              <div class="acc-name">${this.esc(b.name)} ${paid ? '<span class="badge green">✔ مدفوعة هذا الشهر</span>' : dueSoon ? '<span class="badge red">⏰ موعد الدفع قريب</span>' : ''}</div>
              <div class="acc-type">${bt.name}${b.number ? ' · رقم: ' + this.esc(b.number) : ''}${b.dueDay ? ' · استحقاق يوم ' + b.dueDay : ''}</div>
            </div>
            <div class="list-item-actions">
              <button class="mini-btn" style="background:#d1fae5;color:#047857" onclick="App.openPayBillModal('${b.id}')">💳 دفع</button>
              <button class="mini-btn" onclick="App.openBillerModal('${b.id}')">✏️</button>
            </div>
          </div>`;
        }).join('')}
      </div>

      <div class="card">
        <div class="card-title">📉 الأقساط والجمعيات والديون <span class="more" onclick="App.openDebtModal()">+ إضافة</span></div>
        ${d.debts.length === 0 ? `<div class="empty-state"><div class="es-icon">🏺</div><p>تابع الجمعيات الشهرية والأقساط والديون<br>(ليك أو عليك) في مكان واحد</p></div>`
        : d.debts.map(dbt => {
          const pct = dbt.total > 0 ? Math.min(100, (dbt.paid / dbt.total) * 100) : 0;
          const kinds = { gameya: ['🏺', 'جمعية'], installment: ['📉', 'قسط'], debt_on_me: ['🔻', 'دين عليّ'], debt_for_me: ['🔺', 'دين ليّ'] };
          const [ic, kn] = kinds[dbt.kind] || ['📦', ''];
          return `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
            <div style="display:flex;align-items:center;gap:10px">
              <div class="acc-icon" style="font-size:19px">${ic}</div>
              <div style="flex:1">
                <div class="acc-name">${this.esc(dbt.name)} <span class="badge blue">${kn}</span></div>
                <div class="acc-type">${this.fmt(dbt.paid)} من ${this.fmt(dbt.total)} ج.م${dbt.monthly ? ' · شهرياً: ' + this.fmt(dbt.monthly) : ''}${dbt.dayOfMonth ? ' · يوم ' + dbt.dayOfMonth : ''}</div>
              </div>
              <div class="list-item-actions">
                ${pct >= 100 ? '<span class="badge green">✔ اكتمل</span>' : `<button class="mini-btn" style="background:#d1fae5;color:#047857" onclick="App.payDebtInstallment('${dbt.id}')">💰 ${dbt.kind === 'debt_for_me' ? 'قبض / تحصيل' : 'سداد'}</button>`}
                <button class="mini-btn danger" onclick="App.deleteDebt('${dbt.id}')">🗑</button>
              </div>
            </div>
            <div class="progress-bar"><div class="progress-fill ${pct >= 100 ? '' : pct > 70 ? 'warn' : ''}" style="width:${pct}%;background:${pct >= 100 ? 'var(--primary)' : ''}"></div></div>
          </div>`;
        }).join('')}
      </div>`;
  },

  openBillerModal(billerId = null) {
    const b = billerId ? this.session.data.billers.find(x => x.id === billerId) : null;
    this.openModal(`
      <div class="modal-title">${b ? 'تعديل الفاتورة' : '➕ إضافة فاتورة / خدمة ثابتة'}</div>
      <div class="form-group">
        <label class="form-label">نوع الخدمة</label>
        <div class="chips-row" id="bl-types">
          ${DefaultData.billTypes.map((t, i) => `<button class="chip ${b ? (b.type === t.id ? 'selected' : '') : i === 0 ? 'selected' : ''}" data-t="${t.id}" onclick="App.pickChip(this,'#bl-types')">${t.icon} ${t.name}</button>`).join('')}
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
      <button class="btn btn-primary" onclick="App.saveBiller(${b ? `'${b.id}'` : 'null'})">حفظ ✔</button>
      ${b ? `<button class="btn btn-danger" onclick="App.deleteBiller('${b.id}')">حذف 🗑</button>` : ''}`);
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
    this.toast('✔ تم حفظ الفاتورة');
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
      <div class="modal-title">🧾 اختر الفاتورة للدفع</div>
      ${d.billers.map(b => {
        const bt = DefaultData.billTypes.find(x => x.id === b.type) || DefaultData.billTypes[7];
        return `<div class="account-row" onclick="App.openPayBillModal('${b.id}')">
          <div class="acc-icon" style="background:${bt.color}22">${bt.icon}</div>
          <div class="acc-info"><div class="acc-name">${this.esc(b.name)}</div><div class="acc-type">${bt.name}</div></div>
          <span style="color:var(--primary);font-weight:800">دفع ←</span>
        </div>`;
      }).join('')}`);
  },

  openPayBillModal(billerId) {
    const b = this.session.data.billers.find(x => x.id === billerId);
    const bt = DefaultData.billTypes.find(x => x.id === b.type) || DefaultData.billTypes[7];
    this.openModal(`
      <div class="modal-title">${bt.icon} دفع: ${this.esc(b.name)}</div>
      ${b.number ? `
        <div class="form-group">
          <label class="form-label">رقم العداد / الاشتراك</label>
          <div class="secret-value"><span>${this.esc(b.number)}</span>
            <button class="mini-btn" onclick="App.copyText('${this.esc(b.number)}')">📋 نسخ</button>
          </div>
          <div class="form-hint">انسخه واستخدمه في ماكينة فوري أو منفذ الدفع، ثم سجّل العملية هنا</div>
        </div>` : ''}
      ${bt.note ? `<div class="form-hint" style="margin-bottom:12px">💡 ${bt.note}</div>` : ''}
      <div class="form-group">
        <label class="form-label">المبلغ المدفوع (ج.م)</label>
        <input class="form-input" id="pb-amount" type="number" inputmode="decimal" value="${b.amount || ''}" style="text-align:center;font-size:20px;font-weight:800">
      </div>
      <div class="form-group">
        <label class="form-label">الدفع من حساب</label>
        <select class="form-select" id="pb-account">
          ${this.session.data.accounts.map(a => `<option value="${a.id}">${this.esc(a.name)} (${this.fmt(a.balance)})</option>`).join('')}
        </select>
      </div>
      <button class="btn btn-primary" onclick="App.payBill('${b.id}')">✔ تسجيل الدفع وخصم المبلغ</button>`);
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
    this.toast('✔ تم تسجيل دفع ' + b.name);
  },

  copyText(text) {
    const doToast = () => this.toast('📋 تم النسخ');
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
      <div class="modal-title">➕ جمعية / قسط / دين</div>
      <div class="form-group">
        <label class="form-label">النوع</label>
        <div class="chips-row" id="dt-kinds">
          <button class="chip selected" data-k="gameya" onclick="App.pickChip(this,'#dt-kinds')">🏺 جمعية</button>
          <button class="chip" data-k="installment" onclick="App.pickChip(this,'#dt-kinds')">📉 قسط</button>
          <button class="chip" data-k="debt_on_me" onclick="App.pickChip(this,'#dt-kinds')">🔻 دين عليّ</button>
          <button class="chip" data-k="debt_for_me" onclick="App.pickChip(this,'#dt-kinds')">🔺 دين ليّ</button>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">الاسم</label>
        <input class="form-input" id="dt-name" placeholder="مثال: جمعية الشغل - 10 شهور">
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">الإجمالي الكلي</label><input class="form-input" id="dt-total" type="number" inputmode="decimal" placeholder="0"></div>
        <div class="form-group"><label class="form-label">المدفوع حتى الآن</label><input class="form-input" id="dt-paid" type="number" inputmode="decimal" placeholder="0"></div>
      </div>
      <div class="input-row">
        <div class="form-group"><label class="form-label">القسط الشهري</label><input class="form-input" id="dt-monthly" type="number" inputmode="decimal" placeholder="0"></div>
        <div class="form-group"><label class="form-label">يوم السداد بالشهر</label><input class="form-input" id="dt-day" type="number" min="1" max="31" placeholder="مثال: 1"></div>
      </div>
      <button class="btn btn-primary" onclick="App.saveDebt()">حفظ ✔</button>`);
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
    this.toast('✔ تم الحفظ');
  },

  payDebtInstallment(debtId) {
    const dbt = this.session.data.debts.find(x => x.id === debtId);
    const isIncoming = dbt.kind === 'debt_for_me';
    this.openModal(`
      <div class="modal-title">💰 ${isIncoming ? 'قبض / تحصيل:' : 'سداد:'} ${this.esc(dbt.name)}</div>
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
      <button class="btn btn-primary" onclick="App.confirmDebtPay('${dbt.id}')">✔ ${isIncoming ? 'تسجيل الاستلام وإضافة الرصيد' : 'تسجيل السداد'}</button>`);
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
    this.toast(dbt.paid >= dbt.total ? '🎉 مبروك! اكتمل السداد بالكامل' : (isIncoming ? '✔ تم استلام وقبض المبلغ وإضافته للرصيد' : '✔ تم تسجيل السداد'));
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
      <div class="card" style="background:linear-gradient(135deg,#0f172a,#1e293b);color:#fff">
        <div style="display:flex;align-items:center;gap:12px">
          <div style="font-size:34px">🛡️</div>
          <div style="flex:1">
            <div style="font-weight:800;font-size:15px">الخزنة المشفرة</div>
            <div style="font-size:12px;color:#94a3b8;margin-top:3px">بطاقاتك وأرقامك السرية مشفرة AES-256 على جهازك فقط · ${unlocked ? '🔓 مفتوحة مؤقتاً (دقيقة واحدة)' : '🔒 مقفلة — أدخل رمزك لإظهار الأرقام'}</div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">💳 البطاقات البنكية <span class="more" onclick="App.openCardModal()">+ إضافة بطاقة</span></div>
        ${d.cards.length === 0 ? `<div class="empty-state"><div class="es-icon">💳</div><p>احفظ بطاقاتك البنكية بأمان تام<br>الأرقام تظهر فقط بعد إدخال رمزك السري</p></div>`
        : d.cards.map(c => `
          <div class="bank-card ${c.color || ''}">
            <div class="bc-top"><div class="bc-bank">${this.esc(c.bank)}</div><div class="bc-chip-icon">💳</div></div>
            <div class="bc-number">${unlocked ? CryptoEngine.formatCardNumber(c.number) : CryptoEngine.maskCardNumber(c.number)}</div>
            <div class="bc-bottom">
              <div><div class="bc-label">صاحب البطاقة</div><div>${this.esc(c.holder)}</div></div>
              <div><div class="bc-label">الانتهاء</div><div style="direction:ltr">${this.esc(c.expiry || '--/--')}</div></div>
              <div><div class="bc-label">CVV</div><div>${unlocked ? this.esc(c.cvv || '---') : '•••'}</div></div>
            </div>
            <div class="bc-actions">
              ${unlocked
                ? `<button class="bc-btn" onclick="App.copyText('${(c.number || '').replace(/\s/g, '')}')">📋 نسخ الرقم</button>`
                : `<button class="bc-btn" onclick="App.requestVaultUnlock()">🔓 إظهار الأرقام</button>`}
              <button class="bc-btn" onclick="App.openCardModal('${c.id}')">✏️ تعديل</button>
              <button class="bc-btn" onclick="App.deleteCard('${c.id}')">🗑 حذف</button>
            </div>
          </div>`).join('')}
      </div>

      <div class="card">
        <div class="card-title">🔑 أرقام سرية ومحافظ <span class="more" onclick="App.openSecretModal()">+ إضافة</span></div>
        <div class="form-hint" style="margin-bottom:10px">احفظ هنا أرقام محافظك السرية (PIN فودافون كاش، باسورد إنستا باي...) — مشفرة بالكامل</div>
        ${d.secrets.length === 0 ? `<div class="empty-state" style="padding:14px"><p>لا توجد أرقام محفوظة بعد</p></div>`
        : d.secrets.map(s => `
          <div style="padding:10px 0;border-bottom:1px solid var(--border)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <div class="acc-name">🔑 ${this.esc(s.title)}</div>
              <button class="mini-btn danger" onclick="App.deleteSecret('${s.id}')">🗑</button>
            </div>
            <div class="secret-value">
              <span>${unlocked ? this.esc(s.value) : '••••••••'}</span>
              ${unlocked
                ? `<button class="mini-btn" onclick="App.copyText('${this.esc(s.value)}')">📋 نسخ</button>`
                : `<button class="mini-btn" onclick="App.requestVaultUnlock()">🔓 إظهار</button>`}
            </div>
            ${s.note ? `<div class="form-hint">${this.esc(s.note)}</div>` : ''}
          </div>`).join('')}
      </div>`;
  },

  requestVaultUnlock() {
    this.openModal(`
      <div class="modal-title">🔓 فتح الخزنة</div>
      <div class="form-hint" style="text-align:center;margin-bottom:14px">أدخل رمزك السري لإظهار الأرقام الكاملة لمدة دقيقة واحدة</div>
      <div class="form-group">
        <input class="form-input" id="vault-pin" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:8px;font-size:22px" autofocus>
      </div>
      <button class="btn btn-primary" onclick="App.confirmVaultUnlock()">فتح الخزنة 🔓</button>`);
    setTimeout(() => $('#vault-pin')?.focus(), 250);
  },

  confirmVaultUnlock() {
    const pin = $('#vault-pin').value.trim();
    if (pin === this.session.pin) {
      this.session.vaultUnlockedAt = Date.now();
      this.closeModal();
      this.renderTab();
      this.toast('🔓 الخزنة مفتوحة لمدة دقيقة');
      setTimeout(() => { if (!this.vaultUnlocked() && this.ui.tab === 'vault') this.renderTab(); }, 61000);
    } else {
      this.toast('الرمز غير صحيح', 'error');
    }
  },

  openCardModal(cardId = null) {
    const c = cardId ? this.session.data.cards.find(x => x.id === cardId) : null;
    const colors = [['c-green', '#059669'], ['c-blue', '#3b82f6'], ['c-purple', '#9333ea'], ['c-red', '#dc2626'], ['c-gold', '#d97706'], ['', '#334155']];
    this.openModal(`
      <div class="modal-title">${c ? '✏️ تعديل البطاقة' : '💳 إضافة بطاقة بنكية'}</div>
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
      <button class="btn btn-primary" onclick="App.saveCard(${c ? `'${c.id}'` : 'null'})">💾 حفظ مشفراً</button>`);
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
    this.toast('🛡️ تم حفظ البطاقة مشفرة بالكامل');
  },

  async deleteCard(id) {
    if (!confirm('حذف هذه البطاقة نهائياً من الخزنة؟')) return;
    this.session.data.cards = this.session.data.cards.filter(x => x.id !== id);
    await this.saveUserData();
    this.renderTab();
  },

  openSecretModal() {
    this.openModal(`
      <div class="modal-title">🔑 حفظ رقم سري جديد</div>
      <div class="form-group"><label class="form-label">العنوان</label><input class="form-input" id="sc-title" placeholder="مثال: PIN فودافون كاش"></div>
      <div class="form-group"><label class="form-label">القيمة السرية</label><input class="form-input" id="sc-value" placeholder="الرقم أو الباسورد" style="direction:ltr;text-align:center"></div>
      <div class="form-group"><label class="form-label">ملاحظة (اختياري)</label><input class="form-input" id="sc-note" placeholder="أي تفاصيل إضافية"></div>
      <button class="btn btn-primary" onclick="App.saveSecret()">💾 حفظ مشفراً</button>`);
  },

  async saveSecret() {
    const title = $('#sc-title').value.trim();
    const value = $('#sc-value').value.trim();
    if (!title || !value) { this.toast('اكتب العنوان والقيمة', 'error'); return; }
    this.session.data.secrets.push({ id: this.uid(), title, value, note: $('#sc-note').value.trim() });
    await this.saveUserData();
    this.closeModal(); this.renderTab();
    this.toast('🛡️ تم الحفظ مشفراً');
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
          <span style="cursor:pointer" onclick="App.changeReportMonth(-1)">◀</span>
          📊 تقرير ${monthName}
          <span style="cursor:pointer" onclick="App.changeReportMonth(1)">▶</span>
        </div>
        <div style="display:flex;gap:10px;text-align:center">
          <div style="flex:1;background:#d1fae5;border-radius:14px;padding:12px">
            <div style="font-size:11px;color:#047857;font-weight:700">إجمالي الدخل</div>
            <div style="font-size:19px;font-weight:900;color:#047857">${this.fmt(totalInc)}</div>
          </div>
          <div style="flex:1;background:#fee2e2;border-radius:14px;padding:12px">
            <div style="font-size:11px;color:#b91c1c;font-weight:700">إجمالي المصاريف</div>
            <div style="font-size:19px;font-weight:900;color:#b91c1c">${this.fmt(totalExp)}</div>
          </div>
          <div style="flex:1;background:${totalInc - totalExp >= 0 ? '#dbeafe' : '#fef3c7'};border-radius:14px;padding:12px">
            <div style="font-size:11px;font-weight:700;color:#1d4ed8">صافي الشهر</div>
            <div style="font-size:19px;font-weight:900;color:${totalInc - totalExp >= 0 ? '#1d4ed8' : '#b45309'}">${this.fmt(totalInc - totalExp)}</div>
          </div>
        </div>
      </div>

      ${(() => {
        const lux = exp.filter(t => t.luxury).reduce((s, t) => s + t.amount, 0);
        if (totalExp === 0) return '';
        const ess = totalExp - lux;
        const luxPct = Math.round((lux / totalExp) * 100);
        return `<div class="card luxury-card">
          <div class="card-title">⚖️ الضروري مقابل الكمالي</div>
          <div class="cat-bar-row">
            <div class="cat-bar-icon">🧺</div>
            <div class="cat-bar-main">
              <div class="cat-bar-top"><span>ضروري</span><span>${this.fmt(ess)} ج.م (${100 - luxPct}%)</span></div>
              <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${100 - luxPct}%;background:#166d52"></div></div>
            </div>
          </div>
          <div class="cat-bar-row">
            <div class="cat-bar-icon">🎈</div>
            <div class="cat-bar-main">
              <div class="cat-bar-top"><span>كمالي / رفاهية</span><span>${this.fmt(lux)} ج.م (${luxPct}%)</span></div>
              <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${luxPct}%;background:#b9862f"></div></div>
            </div>
          </div>
          <div class="form-hint" style="color:#8a6420">${luxPct === 0 ? '🏆 ممتاز! صفر إسراف هذا الشهر' : luxPct <= 15 ? '👏 انضباط رائع — الكماليات تحت السيطرة' : luxPct <= 30 ? '💡 جرّب تقليل الكماليات الشهر القادم — كل جنيه يُحسب' : '⚠️ ثلث مصاريفك أو أكثر كماليات — فرصة توفير كبيرة أمامك!'}</div>
        </div>`;
      })()}

      <div class="card">
        <div class="card-title">💸 توزيع المصاريف حسب التصنيف</div>
        ${sorted.length === 0 ? `<div class="empty-state"><p>لا توجد مصاريف مسجلة في هذا الشهر</p></div>`
        : sorted.map(([catId, amount]) => {
          const cat = this.catById(catId);
          const budget = d.budgets[catId];
          return `<div class="cat-bar-row">
            <div class="cat-bar-icon">${cat.icon}</div>
            <div class="cat-bar-main">
              <div class="cat-bar-top"><span>${cat.name}${budget ? ` <span class="badge ${amount > budget ? 'red' : 'green'}">حد: ${this.fmt(budget)}</span>` : ''}</span><span>${this.fmt(amount)} ج.م (${Math.round(amount / totalExp * 100)}%)</span></div>
              <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${(amount / maxCat) * 100}%;background:${cat.color}"></div></div>
            </div>
          </div>`;
        }).join('')}
        <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="App.openBudgetModal()">🎯 ضبط ميزانية لكل تصنيف</button>
      </div>

      <div class="card">
        <div class="card-title">🧾 كل عمليات الشهر (${txs.length})</div>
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
      <div class="modal-title">🎯 ميزانية شهرية لكل تصنيف</div>
      <div class="form-hint" style="margin-bottom:12px">حدد حداً أقصى للصرف الشهري — سينبهك التطبيق عند الاقتراب منه أو تجاوزه</div>
      ${DefaultData.expenseCategories.map(c => `
        <div class="input-row" style="margin-bottom:8px;align-items:center">
          <label class="form-label" style="margin:0;flex:1.4">${c.icon} ${c.name}</label>
          <input class="form-input" data-budget="${c.id}" type="number" inputmode="decimal" placeholder="بدون حد" value="${budgets[c.id] || ''}" style="padding:9px">
        </div>`).join('')}
      <button class="btn btn-primary" onclick="App.saveBudgets()">حفظ الميزانيات ✔</button>`);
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
        <div class="card-title">👑 إدارة العائلة</div>
        <div class="account-row" onclick="App.openFamilyManager()">
          <div class="acc-icon">👨‍👩‍👧‍👦</div>
          <div class="acc-info"><div class="acc-name">المستخدمون والعُهَد</div><div class="acc-type">إضافة أفراد، دفع عُهَد، متابعة المصاريف</div></div>
          <span>←</span>
        </div>
      </div>` : ''}

      <div class="card">
        <div class="card-title">🌐 المزامنة الفورية للعائلة</div>
        ${window.SyncEngine?.isOn() ? `
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
            <span style="font-size:26px">${SyncEngine.online ? '🟢' : '🟡'}</span>
            <div>
              <div class="acc-name">${SyncEngine.online ? 'متصل — المزامنة تعمل لحظياً' : 'أوفلاين — التغييرات ستُزامن تلقائياً عند عودة النت'}</div>
              <div class="acc-type">تتم مزامنة: العُهَد · ملخصات الصرف · التنبيهات · طلبات التصريح — مشفرة E2E</div>
            </div>
          </div>
          ${isAdmin ? `
          <div class="form-group">
            <label class="form-label">كود انضمام العائلة (أعطه لكل فرد ليدخله في هاتفه)</label>
            <div class="secret-value"><span>${SyncEngine.joinCode()}</span>
              <button class="mini-btn" onclick="App.copyText('${SyncEngine.joinCode()}')">📋 نسخ</button>
            </div>
          </div>` : ''}
          <div style="display:flex;gap:8px;margin-top:8px">
            <button class="btn btn-secondary btn-sm" style="flex:1" onclick="App.openFirebaseSettingsModal()">🔥 إعدادات Firebase</button>
            <button class="btn btn-danger btn-sm" style="flex:1" onclick="App.leaveSyncFamily()">⏹ إيقاف المزامنة</button>
          </div>
        ` : `
          <div class="form-hint" style="margin-bottom:12px">كل فرد على هاتفه، والبيانات العائلية (العُهَد والملخصات والتنبيهات والطلبات) تتزامن فورياً عند توفر الإنترنت — مشفرة على الجهاز قبل الإرسال، والبطاقات والأرقام السرية <b>لا تُرفع أبداً</b></div>
          ${isAdmin ? `<button class="btn btn-primary" onclick="App.createSyncFamily()">🚀 إنشاء عائلة متزامنة (أنت المدير)</button>` : ''}
          <button class="btn btn-secondary" onclick="App.openJoinFamilyModal()">🔗 الانضمام بكود عائلة</button>
          <button class="btn btn-secondary btn-sm" style="margin-top:8px" onclick="App.openFirebaseSettingsModal()">🔥 فحص / إعدادات Firebase</button>
        `}
      </div>

      <div class="card">
        <div class="card-title">💾 النسخ الاحتياطي المشفر</div>
        ${isAdmin ? `
        <div class="form-hint" style="margin-bottom:10px">📦 <b>النسخة الكاملة للعائلة</b>: ملف واحد يحوي حسابك + كل أفراد العائلة (تبقى بياناتهم مشفرة برموزهم) + سجل العُهَد — الأنسب عند <b>تغيير الهاتف</b></div>
        <button class="btn btn-primary" onclick="App.exportFullBackup()">📦 تصدير النسخة الكاملة للعائلة</button>
        <button class="btn btn-secondary" onclick="App.importFullBackupPicker(false)">📂 استعادة نسخة كاملة (تستبدل كل شيء)</button>
        <div class="section-divider">نسختي الشخصية فقط</div>` : ''}
        <div class="form-hint" style="margin-bottom:10px">ملف مشفر ببياناتك أنت فقط — لا يمكن فتحه بدون رمزك السري</div>
        <button class="btn btn-secondary" onclick="App.exportBackup()">⬇️ تصدير نسختي الشخصية</button>
        <button class="btn btn-secondary" onclick="App.importBackupPicker()">⬆️ استيراد نسختي الشخصية</button>
      </div>

      <div class="card">
        <div class="card-title">🎨 لوحة التخصيص</div>
        <div class="form-hint" style="margin-bottom:12px">غيّر الشكل براحتك — كل الخيارات هنا آمنة 100% ولا تؤثر على بياناتك أو عمل التطبيق إطلاقاً</div>

        <button class="btn btn-secondary" onclick="App.openProfileModal()">👤 تغيير اسمي وصورتي (الرمز التعبيري)</button>

        <div class="section-divider">🎨 لون التطبيق</div>
        <div class="chips-row">
          ${this.themes.map(t => `<button class="chip ${this.getPrefs().theme === t.id ? 'selected' : ''}" onclick="App.setTheme('${t.id}')">
            <span style="width:14px;height:14px;border-radius:50%;background:${t.dot};display:inline-block;border:1.5px solid rgba(0,0,0,.15)"></span> ${t.name}</button>`).join('')}
        </div>

        <div class="section-divider">🔰 شعار شاشة الدخول</div>
        <div class="chips-row">
          ${this.logos.map(l => `<button class="chip ${this.getPrefs().logo === l ? 'selected' : ''}" onclick="App.setLogo('${l}')" style="font-size:19px">${l}</button>`).join('')}
        </div>

        <div class="section-divider">🔠 حجم الخط</div>
        <div class="chips-row">
          <button class="chip ${this.getPrefs().font !== 'large' ? 'selected' : ''}" onclick="App.setFont('normal')">عادي</button>
          <button class="chip ${this.getPrefs().font === 'large' ? 'selected' : ''}" onclick="App.setFont('large')">كبير (مريح لكبار السن)</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title">🔐 الأمان</div>
        <button class="btn btn-secondary" onclick="App.openChangePinModal()">🔑 تغيير الرمز السري (PIN)</button>
        <button class="btn btn-secondary" onclick="App.lock()">🔒 قفل التطبيق الآن</button>
      </div>

      <div class="card">
        <div class="card-title">ℹ️ عن التطبيق</div>
        <div style="font-size:13px;line-height:2;color:var(--text-muted)">
          <b style="color:var(--text)">الخزنة</b> — مديرك المالي العائلي<br>
          📴 يعمل 100% بدون إنترنت على جهازك<br>
          🛡️ تشفير محلي AES-256 — لا تُرسل أي بيانات لأي خادم<br>
          👨‍👩‍👧‍👦 بيانات كل مستخدم معزولة ومشفرة برمزه الخاص<br>
          💡 ثبّته على الشاشة الرئيسية: من المتصفح اختر "إضافة إلى الشاشة الرئيسية"
        </div>
      </div>`;
  },

  /* ---- إعدادات وفحص Firebase ---- */
  openFirebaseSettingsModal() {
    const cur = SyncEngine.getDbUrl();
    const projId = 'alkhazna-e3861';
    this.openModal(`
      <div class="modal-title">🔥 إعدادات مزامنة Firebase</div>
      <div class="form-hint" style="margin-bottom:12px">
        مشروعك: <b>${projId}</b><br>
        المزامنة مجانية 100% وبدون بطاقة. البيانات مشفرة محلياً (E2E) ولا يمكن لأحد قراءتها.
      </div>
      <div class="form-group">
        <label class="form-label">رابط قاعدة بيانات Firebase (Realtime Database)</label>
        <input class="form-input" id="fb-url" value="${this.esc(cur)}" style="direction:ltr;font-size:13px" placeholder="https://....firebasedatabase.app">
      </div>
      <div class="form-hint" style="margin-bottom:6px">خيارات سريعة حسب المنطقة التي اخترتها في Firebase:</div>
      <div class="chips-row" style="margin-bottom:12px">
        <button class="chip" onclick="document.getElementById('fb-url').value='https://${projId}-default-rtdb.europe-west1.firebasedatabase.app'">🇪🇺 أوروبا (europe-west1)</button>
        <button class="chip" onclick="document.getElementById('fb-url').value='https://${projId}-default-rtdb.firebaseio.com'">🇺🇸 أمريكا (us-central1)</button>
      </div>
      <div id="fb-test-res" style="margin-bottom:12px;font-size:13px;line-height:1.6"></div>
      <button class="btn btn-secondary" onclick="App.testFirebaseConnection()">⚡ اختبار الاتصال بقاعدة البيانات</button>
      <button class="btn btn-primary" style="margin-top:8px" onclick="App.saveFirebaseSettings()">💾 حفظ وتطبيق الرابط ✔</button>
    `);
  },

  async testFirebaseConnection() {
    const url = document.getElementById('fb-url').value.trim();
    const resBox = document.getElementById('fb-test-res');
    resBox.innerHTML = '⏳ جاري فحص الاتصال...';
    SyncEngine.setDbUrl(url);
    const test = await SyncEngine.testConnection();
    if (test.ok) {
      resBox.innerHTML = '<span style="color:var(--primary);font-weight:bold">🟢 متصل بنجاح! قاعدة البيانات جاهزة ونشطة على Firebase.</span>';
    } else {
      resBox.innerHTML = `<span style="color:var(--danger);font-weight:bold">⚠️ ${test.error}</span><br><small style="color:var(--text-muted)">تأكد أنك أنشأت Realtime Database في كونسول Firebase بالضغط على Build ثم Realtime Database ثم Create database.</small>`;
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
    this.toast('✔ تم حفظ إعدادات Firebase');
  },

  /* ---- إعداد المزامنة الفورية ---- */
  createSyncFamily() {
    const code = SyncEngine.createFamily();
    SyncEngine.start().then(() => this.publishMyProfile());
    this.openModal(`
      <div class="modal-title">🎉 تم إنشاء العائلة المتزامنة</div>
      <div class="form-hint" style="text-align:center;margin-bottom:14px">أعط هذا الكود لكل فرد ليُدخله في هاتفه من:<br><b>المزيد ← الانضمام بكود عائلة</b></div>
      <div class="secret-value" style="font-size:16px;font-weight:800"><span>${code}</span>
        <button class="mini-btn" onclick="App.copyText('${code}')">📋 نسخ</button>
      </div>
      <div class="form-hint" style="margin-top:10px">⚠️ الكود يحوي مفتاح التشفير — أرسله لأفراد عائلتك فقط، ومن يملكه يقرأ بيانات العائلة المتزامنة</div>
      <button class="btn btn-primary" onclick="App.closeModal();App.renderMain()">تم ✔</button>`);
  },

  openJoinFamilyModal() {
    this.openModal(`
      <div class="modal-title">🔗 الانضمام لعائلة متزامنة</div>
      <div class="form-group">
        <label class="form-label">كود العائلة (من المدير)</label>
        <input class="form-input" id="jf-code" placeholder="FAMXXXXXX-XXXXXXXXXXXX" style="direction:ltr;text-align:center;letter-spacing:1px">
      </div>
      <button class="btn btn-primary" onclick="App.joinSyncFamily()">انضمام وبدء المزامنة 🚀</button>`);
  },

  joinSyncFamily() {
    try {
      SyncEngine.joinFamily($('#jf-code').value);
      SyncEngine.start().then(() => {
        this.publishMyProfile();
        this.renderMain();
      });
      this.closeModal();
      this.toast('🎉 انضممت للعائلة — المزامنة الفورية تعمل الآن');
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
      <div class="modal-title">👑 إدارة العائلة والعُهَد</div>
      ${members.length === 0 ? `<div class="empty-state"><div class="es-icon">👨‍👩‍👧‍👦</div><p>لم تضف أفراداً بعد</p></div>`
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
            <button class="mini-btn" style="background:#d1fae5;color:#047857" onclick="App.openPayAllowanceModal('${u.id}')">💰 عهدة</button>
            <button class="mini-btn" style="background:#dbeafe;color:#1d4ed8" onclick="App.openAllowanceLedger('${u.id}')">📜 سجل</button>
            ${u.remote ? '' : `<button class="mini-btn danger" onclick="App.removeMember('${u.id}')">🗑</button>`}
          </div>
        </div>`;
      }).join('')}
      <button class="btn btn-secondary" style="margin-bottom:8px" onclick="App.openMergeAllowancesModal()">🔀 دمج ونقل عهدة إلى هاتف فرد (حل مشكلة الأسماء المختلفة)</button>
      <button class="btn btn-primary" onclick="App.openAddMemberModal()">+ إضافة فرد جديد</button>
      <div class="form-hint" style="margin-top:10px">🔒 خصوصية تامة: أنت ترى فقط إجمالي مصاريف الشهر لكل فرد لمتابعة العهدة — تفاصيل عملياته وبطاقاته وأرصدته مشفرة برمزه الخاص ولا يمكن لأحد رؤيتها</div>`);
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
      <button class="btn btn-primary" onclick="App.executeMergeAllowances()">نقل وتحويل العهدة لهاتفها الآن ✔</button>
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
    this.toast(`🎉 تم تحويل ${count} عهدة بنجاح — ستصل لحسابها فورياً!`);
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
        candidatesMap[a.to] = { id: a.to, name: a.note || 'عضو مسجل من المدير', avatar: '👤' };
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
    this.toast(`🎉 تم ربط الحساب بنجاح ووصلت لك ${count} عهدة!`);
  },

  openAddMemberModal() {
    this.openModal(`
      <div class="modal-title">➕ إضافة فرد من العائلة</div>
      <div class="form-group">
        <label class="form-label">صلة القرابة (اختيار سريع)</label>
        <div class="chips-row" id="am-presets">
          ${DefaultData.memberPresets.map(p => `<button class="chip" data-n="${p.name}" data-a="${p.icon}" onclick="App.pickMemberPreset(this)">${p.icon} ${p.name}</button>`).join('')}
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">الاسم</label>
        <input class="form-input" id="am-name" placeholder="اسم الفرد">
      </div>
      <div class="form-group">
        <label class="form-label">صورة أو رمز الفرد</label>
        ${this.avatarPickerHtml('am', '👤')}
      </div>
      <div class="form-group">
        <label class="form-label">رمز PIN مبدئي للفرد (4 أرقام+)</label>
        <input class="form-input" id="am-pin" type="tel" inputmode="numeric" placeholder="مثال: 1234" style="direction:ltr;text-align:center;letter-spacing:6px">
        <div class="form-hint">أعطه هذا الرمز ويمكنه تغييره لاحقاً من "المزيد ← تغيير الرمز" — بعدها لن يستطيع أحد (حتى أنت) رؤية تفاصيل بياناته</div>
      </div>
      <button class="btn btn-primary" onclick="App.addMember()">إضافة الفرد ✔</button>`);
  },

  pickMemberPreset(el) {
    this.pickChip(el, '#am-presets');
    $('#am-name').value = el.dataset.n;
    const av = el.dataset.a;
    this.resetAvatarToEmoji('am');
    const valEl = document.getElementById('am-avatar-val');
    if (valEl) valEl.value = av;
    const prevEl = document.getElementById('am-preview');
    if (prevEl) prevEl.innerHTML = av;
    document.querySelectorAll('#am-avatars .chip').forEach(c => c.classList.toggle('selected', c.dataset.av === av));
  },

  async addMember() {
    const name = $('#am-name').value.trim();
    const pin = $('#am-pin').value.trim();
    const avatar = $('#am-avatar-val')?.value || '👤';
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
    this.toast(`✔ تمت إضافة ${name} — يمكنه الآن ربط حسابه أو تسجيل الدخول`);
  },

  removeMember(uid) {
    const meta = this.getMeta();
    const u = meta.users.find(x => x.id === uid);
    if (!confirm(`حذف ${u.name} نهائياً مع كل بياناته؟ لا يمكن التراجع!`)) return;
    meta.users = meta.users.filter(x => x.id !== uid);
    this.saveMeta(meta);
    localStorage.removeItem('khaznaty_data_' + uid);
    localStorage.removeItem('khaznaty_summary_' + uid);
    this.openFamilyManager();
    this.toast('تم حذف الفرد وبياناته');
  },

  openPayAllowanceModal(memberId, preAmount = '', preNote = '') {
    const u = this.findMember(memberId);
    this.openModal(`
      <div class="modal-title">💰 دفع عهدة لـ ${this.avatarMini(u.avatar)} ${this.esc(u.name)}</div>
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
      <button class="btn btn-primary" onclick="App.payAllowance('${memberId}')">💸 دفع العهدة</button>`);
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
    this.pushNotif(memberId, '💰', `وصلتك عهدة ${this.fmt(amount)} ج.م من المدير${note ? ' — الغرض: ' + note : ''}`);
    await this.saveUserData();
    this.closeModal(); this.renderMain();
    this.toast(`✔ تم دفع عهدة ${this.fmt(amount)} ج.م لـ ${u.name}`);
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
      <div class="modal-title">👤 اسمي وصورتي</div>
      <div class="form-group">
        <label class="form-label">الاسم</label>
        <input class="form-input" id="pf-name" value="${this.esc(u.name)}">
      </div>
      <div class="form-group">
        <label class="form-label">الصورة الشخصية أو الرمز</label>
        ${this.avatarPickerHtml('pf', u.avatar)}
      </div>
      <button class="btn btn-primary" onclick="App.saveProfile()">حفظ التعديلات ✔</button>`);
  },

  async saveProfile() {
    const name = $('#pf-name').value.trim();
    if (!name) { this.toast('اكتب الاسم', 'error'); return; }
    const avatar = $('#pf-avatar-val')?.value || '👤';
    const meta = this.getMeta();
    const u = meta.users.find(x => x.id === this.session.userId);
    u.name = name; u.avatar = avatar;
    this.saveMeta(meta);
    this.publishMyProfile(); // حدّث اسمك عند العائلة لو المزامنة شغالة
    this.closeModal();
    this.renderMain();
    this.toast('✔ تم تحديث اسمك وصورتك');
  },

  /* ---- تغيير الرمز السري ---- */
  openChangePinModal() {
    this.openModal(`
      <div class="modal-title">🔑 تغيير الرمز السري</div>
      <div class="form-group"><label class="form-label">الرمز الحالي</label><input class="form-input" id="cp-old" type="password" inputmode="numeric" style="direction:ltr;text-align:center;letter-spacing:6px"></div>
      <div class="form-group"><label class="form-label">الرمز الجديد (4 أرقام+)</label><input class="form-input" id="cp-new" type="password" inputmode="numeric" style="direction:ltr;text-align:center;letter-spacing:6px"></div>
      <div class="form-group"><label class="form-label">تأكيد الرمز الجديد</label><input class="form-input" id="cp-new2" type="password" inputmode="numeric" style="direction:ltr;text-align:center;letter-spacing:6px"></div>
      <button class="btn btn-primary" onclick="App.changePin()">تغيير الرمز وإعادة التشفير 🔐</button>`);
  },

  async changePin() {
    const oldPin = $('#cp-old').value.trim();
    const newPin = $('#cp-new').value.trim();
    const newPin2 = $('#cp-new2').value.trim();
    if (oldPin !== this.session.pin) { this.toast('الرمز الحالي غير صحيح', 'error'); return; }
    if (newPin.length < 4 || !/^\d+$/.test(newPin)) { this.toast('الرمز الجديد 4 أرقام على الأقل', 'error'); return; }
    if (newPin !== newPin2) { this.toast('الرمزان غير متطابقين', 'error'); return; }
    const meta = this.getMeta();
    const u = meta.users.find(x => x.id === this.session.userId);
    u.pinHash = CryptoEngine.hashPinSync(newPin);
    this.saveMeta(meta);
    this.session.pin = newPin;
    await this.saveUserData(); // إعادة تشفير بالرمز الجديد
    this.closeModal();
    this.toast('🔐 تم تغيير الرمز وإعادة تشفير بياناتك');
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
    this.toast('⬇️ تم تصدير النسخة الكاملة للعائلة — احفظها وانقلها للهاتف الجديد');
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
          (fromOnboarding ? '' : '\n⚠️ سيتم استبدال كل البيانات الحالية على هذا الهاتف!');
        if (!confirm(msg)) return;
        // امسح مفاتيح التطبيق القديمة ثم استعد كل شيء كما كان
        const toRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('khaznaty_')) toRemove.push(k);
        }
        toRemove.forEach(k => localStorage.removeItem(k));
        Object.entries(payload.store).forEach(([k, v]) => localStorage.setItem(k, v));
        this.toast('🎉 تمت الاستعادة بنجاح — كل أفراد العائلة يدخلون برموزهم المعتادة');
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
        <div class="lock-logo">📂</div>
        <div class="lock-title">استعادة من هاتف قديم</div>
        <div class="lock-sub">اختر ملف النسخة الكاملة (alkhazna-family-full...)<br>الذي صدّرته من هاتفك القديم</div>
        <div style="width:100%;max-width:360px;text-align:right">
          <div class="form-group">
            <label class="form-label" style="color:#fff">رمز المدير السري (وقت التصدير)</label>
            <input class="form-input" id="rs-pin" type="password" inputmode="numeric" placeholder="••••" style="direction:ltr;text-align:center;letter-spacing:8px;font-size:20px">
          </div>
          <button class="btn btn-primary" onclick="App.importFullBackupPicker(true)">📁 اختيار الملف والاستعادة</button>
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
    this.toast('⬇️ تم تصدير النسخة الاحتياطية المشفرة');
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
      this.toast('✔ تمت استعادة النسخة الاحتياطية بنجاح');
    };
    inp.click();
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

document.addEventListener('DOMContentLoaded', () => App.init());
