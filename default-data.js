// البيانات الافتراضية للتطبيق: أكواد USSD المصرية، التصنيفات، مزودي الخدمات
// كل الأكواد تعمل بالاتصال المباشر من الموبايل بدون إنترنت

const DefaultData = {

  // ======== أكواد USSD للمحافظ الإلكترونية المصرية ========
  walletProviders: [
    {
      id: 'vf_cash',
      name: 'فودافون كاش',
      icon: '🔴',
      color: '#e60000',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '*9#' },
        balance:     { label: 'استعلام عن الرصيد', code: '*9*200#' },
        send:        { label: 'تحويل فلوس لمحفظة', code: '*9*7*{phone}*{amount}#', needs: ['phone', 'amount'] },
        billMobile:  { label: 'شحن رصيد موبايل', code: '*9*1*{phone}*{amount}#', needs: ['phone', 'amount'] }
      }
    },
    {
      id: 'et_cash',
      name: 'اتصالات كاش',
      icon: '🟢',
      color: '#5cb531',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '*777#' },
        balance:     { label: 'استعلام عن الرصيد', code: '*777#' },
        send:        { label: 'تحويل فلوس لمحفظة', code: '*777#', needs: [] }
      }
    },
    {
      id: 'or_cash',
      name: 'أورنج كاش',
      icon: '🟠',
      color: '#ff7900',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '#100#' },
        balance:     { label: 'استعلام عن الرصيد', code: '#100#' },
        send:        { label: 'تحويل فلوس لمحفظة', code: '#100#', needs: [] }
      }
    },
    {
      id: 'we_pay',
      name: 'WE Pay (المصرية للاتصالات)',
      icon: '🟣',
      color: '#5f2d8c',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '*555#' },
        balance:     { label: 'استعلام عن الرصيد', code: '*555#' },
        send:        { label: 'تحويل فلوس لمحفظة', code: '*555#', needs: [] }
      }
    },
    {
      id: 'instapay',
      name: 'إنستا باي InstaPay',
      icon: '🟦',
      color: '#6b21a8',
      note: 'إنستا باي يحتاج إنترنت للتحويل الفعلي — التطبيق يسجل العملية ويجهز بيانات المستلم للنسخ',
      ussd: {}
    },
    {
      id: 'fawry',
      name: 'فوري Fawry / ماي فوري',
      icon: '🟡',
      color: '#ffc20e',
      note: 'يُستخدم عبر ماكينات فوري أو التطبيق — هنا تسجل العملية وتحفظ أرقام الفواتير',
      ussd: {}
    }
  ],

  // ======== أكواد شحن الرصيد وكروت الشحن ========
  telecomRecharge: [
    { name: 'فودافون - شحن كارت', code: '*858*{card}#', needs: ['card'], icon: '🔴' },
    { name: 'فودافون - معرفة الرصيد', code: '*868#', needs: [], icon: '🔴' },
    { name: 'اتصالات - شحن كارت', code: '*556*{card}#', needs: ['card'], icon: '🟢' },
    { name: 'اتصالات - معرفة الرصيد', code: '*888#', needs: [], icon: '🟢' },
    { name: 'أورنج - شحن كارت', code: '#102*{card}#', needs: ['card'], icon: '🟠' },
    { name: 'أورنج - معرفة الرصيد', code: '#100#', needs: [], icon: '🟠' },
    { name: 'WE - شحن كارت', code: '*555*{card}#', needs: ['card'], icon: '🟣' },
    { name: 'WE - معرفة الرصيد', code: '*550#', needs: [], icon: '🟣' }
  ],

  // ======== أنواع حسابات الأموال ========
  accountTypes: [
    { id: 'cash',   name: 'كاش / نقدي',        icon: '💵' },
    { id: 'wallet', name: 'محفظة إلكترونية',   icon: '📱' },
    { id: 'bank',   name: 'حساب بنكي',          icon: '🏦' },
    { id: 'card',   name: 'بطاقة بنكية',        icon: '💳' },
    { id: 'saving', name: 'ادخار / جمعية',      icon: '🏺' }
  ],

  // ======== تصنيفات المصاريف ========
  expenseCategories: [
    { id: 'food',      name: 'أكل وسوبر ماركت', icon: '🛒', color: '#f59e0b' },
    { id: 'bills',     name: 'فواتير ومرافق',    icon: '🧾', color: '#3b82f6' },
    { id: 'transport', name: 'مواصلات وبنزين',   icon: '🚗', color: '#8b5cf6' },
    { id: 'health',    name: 'صحة وعلاج',        icon: '💊', color: '#ef4444' },
    { id: 'education', name: 'تعليم ودروس',      icon: '📚', color: '#06b6d4' },
    { id: 'home',      name: 'البيت وصيانة',     icon: '🏠', color: '#10b981' },
    { id: 'clothes',   name: 'ملابس',            icon: '👕', color: '#ec4899' },
    { id: 'family',    name: 'عائلة وأطفال',     icon: '👨‍👩‍👧‍👦', color: '#f97316' },
    { id: 'telecom',   name: 'موبايل وإنترنت',   icon: '📶', color: '#6366f1' },
    { id: 'fun',       name: 'ترفيه وخروجات',    icon: '🎉', color: '#14b8a6' },
    { id: 'debts',     name: 'أقساط وديون',      icon: '📉', color: '#dc2626' },
    { id: 'transfer_out', name: 'تحويلات خارجية', icon: '📤', color: '#0ea5e9' },
    { id: 'other',     name: 'أخرى',             icon: '📦', color: '#64748b' }
  ],

  // ======== أنواع جهات المفضلة (للتحويل والدفع السريع) ========
  favoriteTypes: [
    { id: 'wallet',      name: 'محفظة إلكترونية', icon: '📱', action: 'تحويل' },
    { id: 'bank',        name: 'حساب بنكي',       icon: '🏦', action: 'تحويل' },
    { id: 'instapay',    name: 'إنستا باي',       icon: '🟦', action: 'تحويل' },
    { id: 'mobile',      name: 'رقم موبايل (شحن)', icon: '📶', action: 'شحن' },
    { id: 'meter_elec',  name: 'عداد كهرباء',     icon: '⚡', action: 'شحن كارت' },
    { id: 'meter_water', name: 'عداد مياه',        icon: '💧', action: 'دفع' },
    { id: 'meter_gas',   name: 'عداد غاز',         icon: '🔥', action: 'دفع' },
    { id: 'other_fav',   name: 'جهة أخرى',         icon: '⭐', action: 'دفع' }
  ],

  // ======== تصنيفات الدخل ========
  incomeCategories: [
    { id: 'salary',       name: 'مرتب / عمل',         icon: '💰', color: '#059669' },
    { id: 'debt_collect', name: 'قبض دين لي',          icon: '🤝', color: '#0284c7' },
    { id: 'borrow',       name: 'سلفة / اقتراض',       icon: '📥', color: '#ea580c' },
    { id: 'gameya',       name: 'قبض جمعية',          icon: '🏺', color: '#b45309' },
    { id: 'business',     name: 'تجارة / عمل حر',     icon: '🏪', color: '#0891b2' },
    { id: 'gift',         name: 'هدية / عيدية',       icon: '🎁', color: '#db2777' },
    { id: 'sell',         name: 'بيع أغراض / أصول',   icon: '📦', color: '#4f46e5' },
    { id: 'allowance',    name: 'عهدة / مصروف',       icon: '🤝', color: '#7c3aed' },
    { id: 'other_in',     name: 'دخل آخر',            icon: '➕', color: '#64748b' }
  ],

  // ======== أنواع الفواتير والخدمات ========
  billTypes: [
    { id: 'electricity', name: 'كهرباء',         icon: '⚡', color: '#f59e0b', hasCode: true,
      note: 'كروت الكهرباء (العداد الكودي) تُشحن من ماكينة فوري أو منفذ الشركة — سجل هنا رقم العداد والمبلغ' },
    { id: 'water',       name: 'مياه',            icon: '💧', color: '#0ea5e9', hasCode: true },
    { id: 'gas',         name: 'غاز',             icon: '🔥', color: '#f97316', hasCode: true },
    { id: 'internet',    name: 'إنترنت منزلي',    icon: '🌐', color: '#6366f1', hasCode: true },
    { id: 'landline',    name: 'تليفون أرضي',     icon: '☎️', color: '#8b5cf6', hasCode: true },
    { id: 'mobile',      name: 'فاتورة/شحن موبايل', icon: '📱', color: '#10b981', hasCode: true },
    { id: 'tv',          name: 'اشتراك قنوات/تلفزيون', icon: '📺', color: '#ec4899', hasCode: false },
    { id: 'other_bill',  name: 'فاتورة أخرى',     icon: '🧾', color: '#64748b', hasCode: false }
  ],

  // ======== أدوار المستخدمين في النظام العائلي ========
  roles: [
    { id: 'admin',  name: 'المدير (رب الأسرة)', icon: '👑',
      desc: 'يرى ملخص عُهَد ومصاريف كل أفراد العائلة، يدفع العُهَد، ويدير المستخدمين' },
    { id: 'member', name: 'فرد من العائلة', icon: '👤',
      desc: 'بياناته ومحافظه وبطاقاته خاصة به تماماً — المدير يرى فقط ملخص العهدة ومصاريفها' }
  ],

  // ======== شرائح الأفراد الجاهزة عند الإضافة ========
  memberPresets: [
    { name: 'الزوجة', icon: '👩' },
    { name: 'الابن',  icon: '👦' },
    { name: 'البنت',  icon: '👧' },
    { name: 'الأخ',   icon: '🧔' },
    { name: 'الأخت',  icon: '👩‍🦱' },
    { name: 'الوالد', icon: '👴' },
    { name: 'الوالدة', icon: '👵' }
  ],

  avatars: ['👨', '👩', '👦', '👧', '🧔', '👩‍🦱', '👴', '👵', '🧑', '👱', '👨‍🦰', '👩‍🦰']
};

window.DefaultData = DefaultData;
