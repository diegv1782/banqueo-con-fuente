const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 8080;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, '.banqueo-data');
const ALLOWED_COLS = new Set(['sources', 'banks', 'stats', 'chunks']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function resolveCol(rawCol) {
  const name = String(rawCol || '').split('/').pop();
  return ALLOWED_COLS.has(name) ? name : null;
}

function safeId(rawId) {
  const s = String(rawId || '');
  return /^[a-zA-Z0-9_-]{1,120}$/.test(s) ? s : null;
}

async function handleDb(req, res, urlObj) {
  const col = resolveCol(urlObj.searchParams.get('col'));
  if (!col) return sendJson(res, 400, { error: { message: 'Colección inválida.' } });
  const colDir = path.join(DATA_DIR, col);

  if (req.method === 'GET' && urlObj.pathname === '/api/db/list') {
    const limit = Math.max(1, Math.min(5000, Number(urlObj.searchParams.get('limit')) || 1000));
    try {
      await fsp.mkdir(colDir, { recursive: true });
      const files = (await fsp.readdir(colDir)).filter(f => f.endsWith('.json')).slice(0, limit);
      const docs = [];
      for (const file of files) {
        try {
          const raw = await fsp.readFile(path.join(colDir, file), 'utf8');
          docs.push({ id: file.slice(0, -5), data: JSON.parse(raw) });
        } catch {}
      }
      return sendJson(res, 200, { docs });
    } catch {
      return sendJson(res, 500, { error: { message: 'No se pudo leer el almacenamiento local.' } });
    }
  }

  const id = safeId(urlObj.searchParams.get('id'));
  if (!id) return sendJson(res, 400, { error: { message: 'ID inválido.' } });
  const filePath = path.join(colDir, id + '.json');

  if (req.method === 'GET' && urlObj.pathname === '/api/db/doc') {
    try {
      const raw = await fsp.readFile(filePath, 'utf8');
      return sendJson(res, 200, { exists: true, data: JSON.parse(raw) });
    } catch (err) {
      if (err && err.code === 'ENOENT') return sendJson(res, 200, { exists: false });
      return sendJson(res, 500, { error: { message: 'No se pudo leer el documento.' } });
    }
  }

  if (req.method === 'PUT' && urlObj.pathname === '/api/db/doc') {
    try {
      const data = await readJsonBody(req);
      await fsp.mkdir(colDir, { recursive: true });
      const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now();
      await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
      await fsp.rename(tmp, filePath);
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 500, { error: { message: err.message || 'No se pudo guardar.' } });
    }
  }

  if (req.method === 'DELETE' && urlObj.pathname === '/api/db/doc') {
    try {
      await fsp.unlink(filePath);
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      if (err && err.code === 'ENOENT') return sendJson(res, 200, { ok: true });
      return sendJson(res, 500, { error: { message: 'No se pudo borrar.' } });
    }
  }

  return sendJson(res, 405, { error: { message: 'Método no permitido.' } });
}

async function handleGeminiGenerate(req, res) {
  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey) {
    return sendJson(res, 503, { error: { message: 'GEMINI_API_KEY no configurada en el servidor.' } });
  }

  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: { message: err.message } });
  }

  const ctl = new AbortController();
  req.on('close', () => {
    if (!res.writableEnded) ctl.abort();
  });

  try {
    const upstream = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Api-Revision': '2026-05-20'
      },
      body: JSON.stringify({
        model: payload.model,
        input: payload.input,
        store: false,
        generation_config: payload.generation_config,
        response_format: payload.response_format
      })
    });
    const text = await upstream.text();
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(text);
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    sendJson(res, 502, { error: { message: 'No se pudo conectar con Gemini API.' } });
  }
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const reqPath = decodeURIComponent(urlObj.pathname);

  if (req.method === 'GET' && reqPath === '/api/gemini/status') {
    return sendJson(res, 200, { configured: Boolean(process.env.GEMINI_API_KEY), storage: true });
  }
  if (req.method === 'POST' && reqPath === '/api/gemini/generate') {
    return handleGeminiGenerate(req, res);
  }
  if (reqPath.startsWith('/api/db/')) {
    return handleDb(req, res, urlObj);
  }

  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  if (rel.startsWith('.banqueo-data')) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  const fp = path.resolve(ROOT, rel);
  if (!fp.startsWith(ROOT + path.sep) && fp !== path.join(ROOT, 'index.html')) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(fp, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log('Listening on http://localhost:' + PORT);
});
