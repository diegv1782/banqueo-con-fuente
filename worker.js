const ALLOWED_COLS = new Set(['sources', 'banks', 'stats', 'chunks']);

function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' }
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

async function handleDb(request, env, url) {
  if (!env.DB) {
    return jsonResponse({ error: { message: 'Base de datos D1 no configurada.' } }, 503);
  }

  const col = resolveCol(url.searchParams.get('col'));
  if (!col) return jsonResponse({ error: { message: 'Colección inválida.' } }, 400);

  if (request.method === 'GET' && url.pathname === '/api/db/list') {
    const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get('limit')) || 1000));
    const { results } = await env.DB.prepare('SELECT id, data FROM docs WHERE col = ? LIMIT ?')
      .bind(col, limit)
      .all();
    const docs = [];
    for (const row of results || []) {
      try {
        docs.push({ id: row.id, data: JSON.parse(row.data) });
      } catch {}
    }
    return jsonResponse({ docs });
  }

  const id = safeId(url.searchParams.get('id'));
  if (!id) return jsonResponse({ error: { message: 'ID inválido.' } }, 400);

  if (request.method === 'GET' && url.pathname === '/api/db/doc') {
    const row = await env.DB.prepare('SELECT data FROM docs WHERE col = ? AND id = ?')
      .bind(col, id)
      .first();
    if (!row) return jsonResponse({ exists: false });
    return jsonResponse({ exists: true, data: JSON.parse(row.data) });
  }

  if (request.method === 'PUT' && url.pathname === '/api/db/doc') {
    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse({ error: { message: 'JSON inválido.' } }, 400);
    }
    await env.DB.prepare(
      'INSERT OR REPLACE INTO docs (col, id, data, updated_at) VALUES (?, ?, ?, ?)'
    )
      .bind(col, id, JSON.stringify(payload), Date.now())
      .run();
    return jsonResponse({ ok: true });
  }

  if (request.method === 'DELETE' && url.pathname === '/api/db/doc') {
    await env.DB.prepare('DELETE FROM docs WHERE col = ? AND id = ?')
      .bind(col, id)
      .run();
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: { message: 'Método no permitido.' } }, 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/api/gemini/status') {
      return jsonResponse({
        configured: Boolean(env.GEMINI_API_KEY),
        storage: Boolean(env.DB)
      });
    }

    if (url.pathname.startsWith('/api/db/')) {
      return handleDb(request, env, url);
    }

    if (request.method === 'POST' && url.pathname === '/api/gemini/generate') {
      if (!env.GEMINI_API_KEY) {
        return jsonResponse({ error: { message: 'GEMINI_API_KEY no configurada en Cloudflare.' } }, 503);
      }

      let payload;
      try {
        payload = await request.json();
      } catch {
        return jsonResponse({ error: { message: 'JSON inválido.' } }, 400);
      }

      const upstream = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
        method: 'POST',
        signal: request.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': env.GEMINI_API_KEY,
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
      return new Response(text, {
        status: upstream.status,
        headers: {
          'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      });
    }

    return env.ASSETS.fetch(request);
  }
};
