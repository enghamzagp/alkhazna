// ============================================================
// نظام الأيقونات المتجهة المصرفية (Bank-Grade SVG Vector Icons)
// بدون أي إيموجيز كرتونية — أيقونات هندسية نقية وخفيفة 100% بدون إنترنت
// ============================================================

const BankIcons = {
  get(name, size = 20, className = '', color = 'currentColor') {
    const s = size;
    const c = className;
    const stroke = color;
    const p = (d) => `<path d="${d}" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
    const c_svg = (inner) => `<svg class="bank-icon ${c}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="vertical-align:middle;display:inline-block">${inner}</svg>`;

    switch (name) {
      case 'receive':
      case 'income':
        return c_svg(`<circle cx="12" cy="12" r="9" stroke="${stroke}" stroke-width="1.6" opacity="0.25" fill="${stroke}" fill-opacity="0.1"/>${p('M12 7v10M8 13l4 4 4-4')}`);
      case 'send':
      case 'expense':
        return c_svg(`<circle cx="12" cy="12" r="9" stroke="${stroke}" stroke-width="1.6" opacity="0.25" fill="${stroke}" fill-opacity="0.1"/>${p('M12 17V7M8 11l4-4 4 4')}`);
      case 'transfer':
        return c_svg(`${p('M17 4v6m0 0l-3-3m3 3l3-3M7 20v-6m0 0l3 3m-3-3l-3 3M17 10H9a4 4 0 0 0-4 4M7 14h8a4 4 0 0 0 4-4')}`);
      case 'wallet':
        return c_svg(`${p('M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z')}${p('M16 3H4a2 2 0 0 0-2 2v2')}<circle cx="17.5" cy="14.5" r="1.5" fill="${stroke}"/>`);
      case 'card':
        return c_svg(`${p('M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7z')}${p('M2 10h20')}${p('M6 15h4')}`);
      case 'bank':
        return c_svg(`${p('M3 21h18M3 10h18M5 10v7M9 10v7M15 10v7M19 10v7M12 3l9 5H3l9-5z')}`);
      case 'cash':
        return c_svg(`${p('M2 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6z')}<circle cx="12" cy="12" r="3" stroke="${stroke}" stroke-width="1.8"/>${p('M6 12h.01M18 12h.01')}`);
      case 'allowance':
      case 'family_fund':
        return c_svg(`${p('M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6')}`);
      case 'electricity':
        return c_svg(`${p('M13 2L3 14h8l-1 8 11-12h-8l1-8z')}`);
      case 'water':
        return c_svg(`${p('M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z')}`);
      case 'phone':
      case 'recharge':
        return c_svg(`${p('M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z')}${p('M11 18h2')}`);
      case 'mobile_net':
        return c_svg(`${p('M2 20h2M7 20v-4M12 20v-8M17 20V8M22 20V4')}`);
      case 'home_net':
        return c_svg(`${p('M5 12.55a11 11 0 0 1 14.08 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0')}<circle cx="12" cy="20" r="1.2" fill="${stroke}"/>`);
      case 'bills':
      case 'receipt':
        return c_svg(`${p('M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z')}${p('M14 2v6h6M8 13h8M8 17h5')}`);
      case 'debts':
        return c_svg(`${p('M12 8v4l3 3')}<circle cx="12" cy="12" r="9" stroke="${stroke}" stroke-width="1.8"/>`);
      case 'shopping':
        return c_svg(`${p('M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18')}${p('M16 10a4 4 0 0 1-8 0')}`);
      case 'coffee':
        return c_svg(`${p('M18 8h1a4 4 0 0 1 0 8h-1M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8zM6 1v3M10 1v3M14 1v3')}`);
      case 'smoke':
        return c_svg(`${p('M18 12h4M18 8h4M2 16h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H2v12zM7 4v12')}`);
      case 'hospitality':
        return c_svg(`${p('M8 22h8M12 15v7M19 3H5l2 10a5 5 0 0 0 5 4 5 5 0 0 0 5-4l2-10z')}`);
      case 'pharmacy':
        return c_svg(`${p('M10.5 20.5l10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7zM8.5 8.5l7 7')}`);
      case 'groceries':
        return c_svg(`${p('M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6')}<circle cx="10" cy="21" r="1" fill="${stroke}"/><circle cx="18" cy="21" r="1" fill="${stroke}"/>`);
      case 'vault':
      case 'security':
        return c_svg(`${p('M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z')}${p('M9 12l2 2 4-4')}`);
      case 'lock':
        return c_svg(`${p('M7 11V7a5 5 0 0 1 10 0v4')}<rect x="4" y="11" width="16" height="11" rx="3" stroke="${stroke}" stroke-width="1.8"/>`);
      case 'user':
        return c_svg(`${p('M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2')}<circle cx="12" cy="7" r="4" stroke="${stroke}" stroke-width="1.8"/>`);
      case 'users':
      case 'family':
        return c_svg(`${p('M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2')}<circle cx="9" cy="7" r="4" stroke="${stroke}" stroke-width="1.8"/>${p('M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75')}`);
      case 'biometric':
      case 'fingerprint':
        return c_svg(`${p('M12 11c0-1.66-1.34-3-3-3s-3 1.34-3 3c0 3.31 2.69 6 6 6s6-2.69 6-6c0-3.31-2.69-6-6-6-2.76 0-5.11 1.87-5.82 4.41')}${p('M12 15c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2M15 19.34A9.97 9.97 0 0 1 12 20c-4.42 0-8-3.58-8-8 0-4.08 3.05-7.44 7-7.93')}`);
      case 'chart':
      case 'reports':
        return c_svg(`${p('M18 20V10M12 20V4M6 20v-6')}`);
      case 'settings':
      case 'more':
        return c_svg(`${p('M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6')}`);
      case 'home':
        return c_svg(`${p('M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')}${p('M9 22V12h6v10')}`);
      case 'bell':
        return c_svg(`${p('M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0')}`);
      case 'camera':
        return c_svg(`${p('M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z')}<circle cx="12" cy="13" r="4" stroke="${stroke}" stroke-width="1.8"/>`);
      case 'star':
        return c_svg(`${p('M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z')}`);
      case 'check':
        return c_svg(`${p('M20 6L9 17l-5-5')}`);
      case 'close':
        return c_svg(`${p('M18 6L6 18M6 6l12 12')}`);
      case 'copy':
        return c_svg(`${p('M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2')}<rect x="8" y="2" width="8" height="4" rx="1" stroke="${stroke}" stroke-width="1.8"/>`);
      case 'trash':
        return c_svg(`${p('M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6')}`);
      case 'arrow_left':
        return c_svg(`${p('M19 12H5M12 19l-7-7 7-7')}`);
      case 'arrow_right':
        return c_svg(`${p('M5 12h14M12 5l7 7-7 7')}`);
      case 'clock':
        return c_svg(`${p('M12 6v6l4 2')}<circle cx="12" cy="12" r="9" stroke="${stroke}" stroke-width="1.8"/>`);
      case 'gift':
        return c_svg(`${p('M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z')}`);
      case 'business':
        return c_svg(`${p('M2 7h20v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7zM16 7V5a4 4 0 0 0-8 0v2')}`);
      case 'salary':
        return c_svg(`${p('M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6')}`);
      case 'education':
        return c_svg(`${p('M22 10v6M2 10l10-5 10 5-10 5zM6 12v5c0 2 3 3 6 3s6-1 6-3v-5')}`);
      case 'health':
        return c_svg(`${p('M22 12h-4l-3 9L9 3l-3 9H2')}`);
      case 'transport':
        return c_svg(`${p('M5 17h14M5 17a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2M7 17v2M17 17v2M7 11h.01M17 11h.01')}`);
      case 'home_category':
        return c_svg(`${p('M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')}`);
      case 'clothes':
        return c_svg(`${p('M20.38 3.46L16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z')}`);
      default:
        return c_svg(`<circle cx="12" cy="12" r="8" stroke="${stroke}" stroke-width="1.6"/>`);
    }
  }
};

window.BankIcons = BankIcons;
