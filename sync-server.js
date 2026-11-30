/* ============================================================
   خادم المزامنة الفورية لعائلة "خزنتي وبيتي"
   - يخزن ويبث سجلات مشفرة E2E فقط (لا يستطيع قراءة أي بيانات)
   - بث لحظي عبر Server-Sent Events (SSE)
   - يقدم أيضاً ملفات التطبيق الثابتة
   ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8080;
const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, 'sync-data.json');

/* قاعدة بيانات بسيطة على ملف: سجلات مشفرة لكل عائلة */
let db = { families: {} };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(db), () => {}), 400);
}
function fam(id) {
  if (!db.families[id]) db.families[id] = { token: null, records: {} };
  return db.families[id];
}

/* المشتركون في البث اللحظي: familyId -> Set(res) */
const subs = {};
function broadcast(familyId, payload, exceptSender) {
  const set = subs[familyId];
  if (!set) return;
  const msg = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    if (exceptSender && res._senderId === exceptSender) continue;
    try { res.write(msg); } catch {}
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 5e6) req.destroy(); });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/* التحقق من توكن العائلة: بصمة مشتقة من مفتاح العائلة — المفتاح نفسه لا يصل للخادم أبداً */
function checkToken(f, token) {
  if (!token) return false;
  if (!f.token) { f.token = token; persist(); return true; } // أول جهاز يسجل البصمة
  return f.token === token;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  /* ---- نشر سجلات مشفرة ---- */
  if (req.method === 'POST' && url.pathname === '/sync/publish') {
    try {
      const body = JSON.parse(await readBody(req));
      const { familyId, token, senderId, records } = body;
      if (!familyId || !Array.isArray(records)) throw new Error('bad request');
      const f = fam(familyId);
      if (!checkToken(f, token)) { res.writeHead(403); return res.end('{"error":"forbidden"}'); }
      const accepted = [];
      for (const r of records) {
        if (!r.collection || !r.id || typeof r.data !== 'string') continue;
        const key = r.collection + '::' + r.id;
        const existing = f.records[key];
        if (!existing || (r.updatedAt || 0) >= (existing.updatedAt || 0)) {
          f.records[key] = { collection: r.collection, id: r.id, data: r.data, updatedAt: r.updatedAt || Date.now() };
          accepted.push(f.records[key]);
        }
      }
      persist();
      if (accepted.length) broadcast(familyId, { type: 'records', records: accepted }, senderId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, accepted: accepted.length }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  /* ---- جلب كل سجلات العائلة (عند فتح التطبيق) ---- */
  if (req.method === 'GET' && url.pathname === '/sync/state') {
    const familyId = url.searchParams.get('familyId');
    const token = url.searchParams.get('token');
    const f = fam(familyId || '_');
    if (!familyId || !checkToken(f, token)) { res.writeHead(403); return res.end('{"error":"forbidden"}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ records: Object.values(f.records) }));
    return;
  }

  /* ---- البث اللحظي SSE ---- */
  if (req.method === 'GET' && url.pathname === '/sync/events') {
    const familyId = url.searchParams.get('familyId');
    const token = url.searchParams.get('token');
    const senderId = url.searchParams.get('sender');
    const f = fam(familyId || '_');
    if (!familyId || !checkToken(f, token)) { res.writeHead(403); return res.end(); }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('data: {"type":"hello"}\n\n');
    res._senderId = senderId;
    (subs[familyId] = subs[familyId] || new Set()).add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
    req.on('close', () => { clearInterval(ping); subs[familyId]?.delete(res); });
    return;
  }

  /* ---- الملفات الثابتة ---- */
  let filePath = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  filePath = path.join(ROOT, path.normalize(filePath).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      // SPA fallback
      fs.readFile(path.join(ROOT, 'index.html'), (e2, idx) => {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(idx);
      });
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('خزنتي وبيتي — الخادم + المزامنة الفورية يعمل على المنفذ ' + PORT);
});
