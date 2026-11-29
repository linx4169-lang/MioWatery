/**
 * Cloudflare Worker：统一代理（云同步 / MCP / 网易云 共用）
 *
 * 两种用法：
 *   1) Supabase 转发：  https://<worker>/api?path=/rest/v1/xsj_state&device=eq.xxx
 *      需要环境变量 SUPABASE_URL、SUPABASE_KEY（在 Worker → Settings → Variables 里加）
 *   2) 任意 URL 转发：  https://<worker>/api?url=https%3A%2F%2F目标
 *      POST body: {"method":"POST","headers":{...},"body":{...}}
 *      也兼容 body 里带 url 的写法（我们前端就是这样发的）
 *
 * 可选环境变量 PROXY_TOKEN：设了之后请求头必须带 x-proxy-token 且一致。
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-max-age': '86400',
};

function json(status, obj) {
  return new Response(typeof obj === 'string' ? obj : JSON.stringify(obj), {
    status,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const q = url.searchParams;

    try {
      if (env.PROXY_TOKEN && request.headers.get('x-proxy-token') !== env.PROXY_TOKEN) {
        return json(401, { ok: false, error: '代理令牌不正确' });
      }

      /* ---- 1) Supabase ---- */
      const path = q.get('path');
      if (path) {
        const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
        const key = String(env.SUPABASE_KEY || '');
        if (!base || !key) return json(500, { ok: false, error: 'Worker 未配置 SUPABASE_URL / SUPABASE_KEY' });
        let target = base + (path.startsWith('/') ? path : '/' + path);
        for (const [k, v] of q) {
          if (k === 'path' || k === 'url') continue;
          target += (target.includes('?') ? '&' : '?') + encodeURIComponent(k) + '=' + encodeURIComponent(v);
        }
        const headers = new Headers(request.headers);
        headers.delete('host');
        headers.delete('origin');
        headers.delete('referer');
        headers.set('apikey', key);
        if (!headers.get('authorization')) headers.set('authorization', 'Bearer ' + key);
        const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text();
        const r = await fetch(target, { method: request.method, headers, body, redirect: 'follow' });
        return new Response(await r.text(), {
          status: r.status,
          headers: { ...CORS, 'content-type': r.headers.get('content-type') || 'application/json; charset=utf-8' },
        });
      }

      /* ---- 2) 任意 URL（MCP / 网易云） ---- */
      let payload = {};
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        try { payload = await request.json() } catch (e) { payload = {} }
      }
      const targetUrl = q.get('url') || payload.url;
      if (targetUrl) {
        const headers = new Headers();
        Object.entries(payload.headers || {}).forEach(([k, v]) => {
          if (v !== undefined && v !== null && v !== '') headers.set(k, String(v));
        });
        const body = payload.body === undefined ? undefined : (typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body));
        if (body && !headers.get('content-type')) headers.set('content-type', 'application/json');
        const r = await fetch(targetUrl, { method: (payload.method || 'POST').toUpperCase(), headers, body, redirect: 'follow' });
        return new Response(await r.text(), {
          status: r.status,
          headers: { ...CORS, 'content-type': r.headers.get('content-type') || 'application/json; charset=utf-8' },
        });
      }

      return json(200, { ok: true, service: 'mw-proxy-worker' });
    } catch (e) {
      return json(502, { ok: false, error: String((e && e.message) || e) });
    }
  },
};
