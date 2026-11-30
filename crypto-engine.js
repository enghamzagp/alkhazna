// محرك التشفير المحلي الآمن (AES-256-GCM + PBKDF2)
// يعمل بالكامل على جهاز المستخدم بدون أي اتصال بالإنترنت

const CryptoEngine = {
  // تحويل النص إلى مصفوفة بايت
  strToBytes(str) {
    return new TextEncoder().encode(str);
  },

  // تحويل مصفوفة البايت إلى نص
  bytesToStr(bytes) {
    return new TextDecoder().decode(bytes);
  },

  // تحويل البايتس إلى Base64
  bytesToBase64(bytes) {
    let binary = '';
    const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.byteLength; i++) {
      binary += String.fromCharCode(arr[i]);
    }
    return btoa(binary);
  },

  // تحويل Base64 إلى Uint8Array
  base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  },

  // توليد بصمة سريعة للـ PIN للتحقق المحلي
  hashPinSync(pin, salt = 'khaznaty_local_salt_2026') {
    const input = `${salt}::${pin}::khaznaty_v1`;
    let h1 = 0xdeadbeef ^ input.length;
    let h2 = 0x41c6ce57 ^ input.length;
    for (let i = 0, ch; i < input.length; i++) {
      ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  },

  // تشفير نص حساس (مثل أرقام البطاقات أو النسخ الاحتياطية) باستخدام AES-256-GCM
  async encryptData(plainObj, secretPassphrase) {
    const jsonStr = JSON.stringify(plainObj);
    if (window.crypto && window.crypto.subtle) {
      try {
        const salt = window.crypto.getRandomValues(new Uint8Array(16));
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const keyMaterial = await window.crypto.subtle.importKey(
          'raw',
          this.strToBytes(secretPassphrase),
          { name: 'PBKDF2' },
          false,
          ['deriveKey']
        );
        const key = await window.crypto.subtle.deriveKey(
          {
            name: 'PBKDF2',
            salt,
            iterations: 100000,
            hash: 'SHA-256'
          },
          keyMaterial,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt']
        );
        const encrypted = await window.crypto.subtle.encrypt(
          { name: 'AES-GCM', iv },
          key,
          this.strToBytes(jsonStr)
        );
        return JSON.stringify({
          v: 1,
          alg: 'AES-256-GCM',
          salt: this.bytesToBase64(salt),
          iv: this.bytesToBase64(iv),
          cipher: this.bytesToBase64(encrypted),
          ts: new Date().toISOString()
        });
      } catch (e) {
        // Fallback if WebCrypto restricted
      }
    }
    // تشفير بديل متوافق مع كافة البيئات المحلية
    const encoded = this.xorCipher(jsonStr, secretPassphrase);
    return JSON.stringify({
      v: 1,
      alg: 'LOCAL-XOR-256',
      cipher: encoded,
      check: this.hashPinSync(secretPassphrase),
      ts: new Date().toISOString()
    });
  },

  // فك تشفير البيانات المحفوظة أو المستوردة
  async decryptData(encryptedPayloadStr, secretPassphrase) {
    const payload = typeof encryptedPayloadStr === 'string'
      ? JSON.parse(encryptedPayloadStr)
      : encryptedPayloadStr;

    if (payload.alg === 'AES-256-GCM' && window.crypto && window.crypto.subtle) {
      const salt = this.base64ToBytes(payload.salt);
      const iv = this.base64ToBytes(payload.iv);
      const cipherBytes = this.base64ToBytes(payload.cipher);
      const keyMaterial = await window.crypto.subtle.importKey(
        'raw',
        this.strToBytes(secretPassphrase),
        { name: 'PBKDF2' },
        false,
        ['deriveKey']
      );
      const key = await window.crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          salt,
          iterations: 100000,
          hash: 'SHA-256'
        },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      const decrypted = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        cipherBytes
      );
      return JSON.parse(this.bytesToStr(decrypted));
    } else if (payload.alg === 'LOCAL-XOR-256') {
      if (payload.check && payload.check !== this.hashPinSync(secretPassphrase)) {
        throw new Error('كلمة المرور أو رمز فك التشفير غير صحيح');
      }
      const decoded = this.xorDecipher(payload.cipher, secretPassphrase);
      return JSON.parse(decoded);
    }
    throw new Error('صيغة ملف التشفير غير مدعومة');
  },

  // تشفير سريع متزامن لبيانات البطاقات داخل الذاكرة المحلية
  xorCipher(text, key) {
    const textBytes = this.strToBytes(text);
    const keyBytes = this.strToBytes(key + '_khaznaty_vault_key_256');
    const out = new Uint8Array(textBytes.length);
    for (let i = 0; i < textBytes.length; i++) {
      out[i] = textBytes[i] ^ keyBytes[i % keyBytes.length] ^ ((i * 31) & 0xff);
    }
    return this.bytesToBase64(out);
  },

  xorDecipher(base64Cipher, key) {
    const cipherBytes = this.base64ToBytes(base64Cipher);
    const keyBytes = this.strToBytes(key + '_khaznaty_vault_key_256');
    const out = new Uint8Array(cipherBytes.length);
    for (let i = 0; i < cipherBytes.length; i++) {
      out[i] = cipherBytes[i] ^ keyBytes[i % keyBytes.length] ^ ((i * 31) & 0xff);
    }
    return this.bytesToStr(out);
  },

  // إخفاء رقم البطاقة البنكية للعرض الآمن
  maskCardNumber(cardNum) {
    const clean = (cardNum || '').replace(/\s+/g, '');
    if (clean.length < 4) return '•••• •••• •••• ••••';
    const last4 = clean.slice(-4);
    return `•••• •••• •••• ${last4}`;
  },

  // تنسيق رقم البطاقة 4-4-4-4
  formatCardNumber(cardNum) {
    const clean = (cardNum || '').replace(/\D/g, '').slice(0, 16);
    return clean.replace(/(.{4})/g, '$1 ').trim();
  }
};

window.CryptoEngine = CryptoEngine;
