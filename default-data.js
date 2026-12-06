// ============================================================
// البيانات المصرفية الافتراضية (Bank Default Data)
// بنية مهيكلة احترافية بدون إيموجيز كرتونية — تعتمد على أيقونات BankIcons
// ============================================================

const DefaultData = {

  // ======== مزودو المحافظ الرقمية وأكواد USSD السريعة ========
  walletProviders: [
    {
      id: 'vf_cash',
      name: 'فودافون كاش (Vodafone Cash)',
      icon: 'phone',
      color: '#e60000',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '*9#' },
        balance:     { label: 'استعلام عن الرصيد', code: '*9*200#' },
        send:        { label: 'تحويل أموال لرقم محفظة', code: '*9*7*{phone}*{amount}#', needs: ['phone', 'amount'] },
        billMobile:  { label: 'شحن رصيد الهاتف', code: '*9*1*{phone}*{amount}#', needs: ['phone', 'amount'] }
      }
    },
    {
      id: 'instapay',
      name: 'شبكة المدفوعات اللحظية (InstaPay)',
      icon: 'transfer',
      color: '#4f008c',
      note: 'تحويل بنكي لحظي عبر المعرف البنكي IPA أو رقم الحساب أو المحفظة',
      ussd: {}
    },
    {
      id: 'et_cash',
      name: 'اتصالات كاش (e& Cash)',
      icon: 'phone',
      color: '#5cb531',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '*777#' },
        balance:     { label: 'استعلام عن الرصيد', code: '*777#' },
        send:        { label: 'تحويل أموال لمحفظة', code: '*777#', needs: [] }
      }
    },
    {
      id: 'or_cash',
      name: 'أورنج كاش (Orange Cash)',
      icon: 'phone',
      color: '#ff7900',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '#100#' },
        balance:     { label: 'استعلام عن الرصيد', code: '#100#' },
        send:        { label: 'تحويل أموال لمحفظة', code: '#100#', needs: [] }
      }
    },
    {
      id: 'we_pay',
      name: 'وي باي (WE Pay)',
      icon: 'phone',
      color: '#5f2d8c',
      ussd: {
        menu:        { label: 'القائمة الرئيسية', code: '*555#' },
        balance:     { label: 'استعلام عن الرصيد', code: '*555#' },
        send:        { label: 'تحويل أموال لمحفظة', code: '*555#', needs: [] }
      }
    },
    {
      id: 'fawry',
      name: 'منافذ المدفوعات (فوري / أمان)',
      icon: 'bills',
      color: '#e5a500',
      note: 'سداد عبر الكود المرجعي للخدمة في أي منفذ دفع',
      ussd: {}
    }
  ],

  // ======== أكواد شحن الرصيد المباشرة ========
  telecomRecharge: [
    { name: 'فودافون - شحن كارت', code: '*858*{card}#', needs: ['card'], icon: 'recharge' },
    { name: 'فودافون - معرفة الرصيد', code: '*868#', needs: [], icon: 'recharge' },
    { name: 'اتصالات - شحن كارت', code: '*556*{card}#', needs: ['card'], icon: 'recharge' },
    { name: 'اتصالات - معرفة الرصيد', code: '*888#', needs: [], icon: 'recharge' },
    { name: 'أورنج - شحن كارت', code: '#102*{card}#', needs: ['card'], icon: 'recharge' },
    { name: 'أورنج - معرفة الرصيد', code: '#100#', needs: [], icon: 'recharge' },
    { name: 'WE - شحن كارت', code: '*555*{card}#', needs: ['card'], icon: 'recharge' },
    { name: 'WE - معرفة الرصيد', code: '*550#', needs: [], icon: 'recharge' }
  ],

  // ======== أنواع الحسابات المالية ========
  accountTypes: [
    { id: 'cash',   name: 'نقد / كاش محلي',     icon: 'cash' },
    { id: 'wallet', name: 'محفظة رقمية',        icon: 'wallet' },
    { id: 'bank',   name: 'حساب بنكي جاري/توفير', icon: 'bank' },
    { id: 'card',   name: 'بطاقة دفع / ميزة',    icon: 'card' },
    { id: 'saving', name: 'وعاء ادخاري / جمعية', icon: 'vault' }
  ],

  // ======== تصنيفات المصروفات ========
  expenseCategories: [
    { id: 'food',         name: 'أغذية وتموين',      icon: 'groceries',   color: '#e67e22' },
    { id: 'bills',        name: 'فواتير ومرافق',     icon: 'bills',       color: '#2980b9' },
    { id: 'transport',    name: 'مواصلات ووقود',     icon: 'transport',   color: '#8e44ad' },
    { id: 'health',       name: 'رعاية صحية وأدوية', icon: 'health',      color: '#c0392b' },
    { id: 'education',    name: 'تعليم وتطوير',      icon: 'education',   color: '#16a085' },
    { id: 'home',         name: 'صيانة ومستلزمات منزل', icon: 'home_category', color: '#27ae60' },
    { id: 'clothes',      name: 'ملابس وأناقة',      icon: 'clothes',     color: '#d81b60' },
    { id: 'family',       name: 'مخصصات عائلية',     icon: 'family',      color: '#d35400' },
    { id: 'telecom',      name: 'اتصالات وشبكات',    icon: 'phone',       color: '#3949ab' },
    { id: 'fun',          name: 'أنشطة ومصروفات شخصية', icon: 'coffee',   color: '#00897b' },
    { id: 'debts',        name: 'سداد ديون والتزامات', icon: 'debts',     color: '#c53030' },
    { id: 'transfer_out', name: 'حوالات ومدفوعات خارجية', icon: 'send',   color: '#0284c7' },
    { id: 'other',        name: 'مصروفات أخرى',      icon: 'bills',       color: '#546e7a' }
  ],

  // ======== أنواع المفضلة السريعة ========
  favoriteTypes: [
    { id: 'wallet',      name: 'محفظة رقمية',      icon: 'wallet',    action: 'تحويل' },
    { id: 'bank',        name: 'حساب بنكي',         icon: 'bank',      action: 'تحويل' },
    { id: 'instapay',    name: 'إنستا باي',         icon: 'transfer',  action: 'تحويل' },
    { id: 'mobile',      name: 'رقم هاتف',          icon: 'phone',     action: 'شحن' },
    { id: 'meter_elec',  name: 'عداد كهرباء',       icon: 'electricity', action: 'سداد' },
    { id: 'meter_water', name: 'عداد مياه',          icon: 'water',     action: 'سداد' },
    { id: 'meter_gas',   name: 'عداد غاز',           icon: 'bills',     action: 'سداد' },
    { id: 'other_fav',   name: 'جهة مسجلة',         icon: 'star',      action: 'تنفيذ' }
  ],

  // ======== تصنيفات الدخل الوارد ========
  incomeCategories: [
    { id: 'salary',       name: 'راتب / دخل عمل',     icon: 'salary',       color: '#00875a' },
    { id: 'debt_collect', name: 'تحصيل دين مسترد',    icon: 'receive',      color: '#0284c7' },
    { id: 'borrow',       name: 'سلفة / تمويل وارد',  icon: 'debts',        color: '#d97706' },
    { id: 'gameya',       name: 'استحقاق جمعية',     icon: 'vault',        color: '#854d0e' },
    { id: 'business',     name: 'أرباح تجارة / عمل حر', icon: 'business',   color: '#0891b2' },
    { id: 'gift',         name: 'منحة / دعم وارد',    icon: 'gift',         color: '#be185d' },
    { id: 'sell',         name: 'عائد بيع أصول',      icon: 'card',         color: '#4f46e5' },
    { id: 'allowance',    name: 'عهدة ومخصص مالي',    icon: 'allowance',    color: '#4f008c' },
    { id: 'other_in',     name: 'إيراد آخر',          icon: 'receive',      color: '#475569' }
  ],

  // ======== خدمات الفواتير والمرافق ========
  billTypes: [
    { id: 'electricity', name: 'خدمات الكهرباء',     icon: 'electricity', color: '#d97706' },
    { id: 'water',       name: 'خدمات المياه',       icon: 'water',       color: '#0284c7' },
    { id: 'gas',         name: 'خدمات الغاز الطبيعي', icon: 'bills',       color: '#ea580c' },
    { id: 'internet',    name: 'إنترنت منزلي (DSL)',  icon: 'home_net',    color: '#4f46e5' },
    { id: 'landline',    name: 'هاتف أرضي ثابت',     icon: 'phone',       color: '#7c3aed' },
    { id: 'mobile',      name: 'فواتير واشتراكات هاتف', icon: 'phone',    color: '#059669' },
    { id: 'tv',          name: 'اشتراكات بث ومرئيات', icon: 'bills',       color: '#db2777' },
    { id: 'other_bill',  name: 'مرفق أو فاتورة أخرى', icon: 'bills',       color: '#475569' }
  ],

  // ======== طرق الدفع والاستلام ========
  paymentMethods: [
    { id: 'cash',         name: 'نقداً (كاش)',          icon: 'cash' },
    { id: 'vf_cash',      name: 'فودافون كاش',          icon: 'phone' },
    { id: 'instapay',     name: 'إنستا باي (InstaPay)', icon: 'transfer' },
    { id: 'bank',         name: 'تحويل / حساب بنكي',    icon: 'bank' },
    { id: 'other_wallet', name: 'محفظة إلكترونية أخرى', icon: 'wallet' }
  ],

  // ======== بنود المشتريات اليومية ========
  miscShoppingSubcategories: [
    { id: 'coffee',      name: 'قهوة ومشروبات خارجية', icon: 'coffee' },
    { id: 'smoke',       name: 'مشتريات تدخين',       icon: 'smoke' },
    { id: 'hospitality', name: 'ضيافة واستقبال',      icon: 'hospitality' },
    { id: 'snacks',      name: 'وجبات ومستلزمات خفيفة', icon: 'shopping' },
    { id: 'pharmacy',    name: 'أدوية ومستلزمات علاج', icon: 'pharmacy' },
    { id: 'groceries',   name: 'مستلزمات طارئة',      icon: 'groceries' },
    { id: 'other_misc',  name: 'أخرى',                icon: 'bills' }
  ],

  // ======== الأدوار في إدارة الحساب العائلي ========
  roles: [
    { id: 'admin',  name: 'الحساب الرئيسي (إدارة العائلة)', icon: 'users',
      desc: 'يمتلك الرقابة الكاملة على ميزانية العائلة، تحويل العُهَد، وإدارة الأعضاء وتفاصيلهم' },
    { id: 'member', name: 'حساب فرعي (عضو عائلة)', icon: 'user',
      desc: 'حساب خاص ومستقل؛ تظهر له عُهَدُه ومصروفاته فقط وتتزامن عملياته مع الحساب الرئيسي' }
  ],

  // ======== شرائح الأفراد الجاهزة ========
  memberPresets: [
    { name: 'الزوجة', roleLabel: 'شريك الحساب' },
    { name: 'الابن',  roleLabel: 'عضو عائلي' },
    { name: 'البنت',  roleLabel: 'عضو عائلي' },
    { name: 'الأخ',   roleLabel: 'عضو عائلي' },
    { name: 'الأخت',  roleLabel: 'عضو عائلي' },
    { name: 'الوالد', roleLabel: 'عضو عائلي' },
    { name: 'الوالدة', roleLabel: 'عضو عائلي' }
  ]
};

window.DefaultData = DefaultData;
