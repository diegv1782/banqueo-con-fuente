export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/api/gemini/status') {
      return Response.json(
        { configured: Boolean(env.GEMINI_API_KEY), storage: false },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/gemini/generate') {
      if (!env.GEMINI_API_KEY) {
        return Response.json(
          { error: { message: 'GEMINI_API_KEY no configurada en Cloudflare.' } },
          { status: 503, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      let payload;
      try {
        payload = await request.json();
      } catch {
        return Response.json(
          { error: { message: 'JSON inválido.' } },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        );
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
