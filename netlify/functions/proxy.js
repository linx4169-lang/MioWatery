/**
 * Netlify Function：通用代理（云同步 / MCP / 网易云共用）
 *
 * 路由：
 *   1) ?path=/rest/v1/xxx        → 转发到 Supabase（服务端环境变量提供 URL/KEY）
 *   2) ?url=https%3A%2F%2F…      → 任意 HTTP 转发，POST body: {method,headers,body}
 *   3) 直接访问                   → {"ok":true,"service":"mw-proxy"}
 *
 * 环境变量（Netlify → Site settings → Environment variables）：
 *   SUPABASE_URL   https://<ref>.supabase.co
 *   SUPABASE_KEY   anon public key
 * 可选：
 *   PROXY_TOKEN    设了之后要求请求头 x-proxy-token 一致
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-max-age': '86400',
};

function reply(statusCode, body, extra) {
  return { statusCode, headers: Object.assign({ ...CORS }, extra || {}), body };
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return reply(204, '');

  const q = event.queryStringParameters || {};
  const SB = process.env.SUPABASE_URL || '';
  const KEY = process.env.SUPABASE_KEY || '';
  const need = process.env.PROXY_TOKEN;
  if (need) {
    const got = (event.headers && (event.headers['x-proxy-token'] || event.headers['X-Proxy-Token'])) || '';
    if (got !== need) return reply(401, JSON.stringify({ ok: false, error: '代理令牌不正确' }));
  }

  try {
    /* 1) Supabase */
    if (q.path) {
      if (!SB || !KEY) return reply(500, JSON.stringify({ ok: false, error: '未配置 SUPABASE_URL / SUPABASE_KEY' }));
      const params = new URLSearchParams();
      Object.entries(q).forEach(([k, v]) => { if (k !== 'path') params.append(k, v) });
      let target = SB.replace(/\/+$/, '') + (q.path.startsWith('/') ? q.path : '/' + q.path);
      const qs = params.toString();
      if (qs) target += (target.includes('?') ? '&' : '?') + qs;

      const h = {};
      for (const [k, v] of Object.entries(event.headers || {})) {
        const kk = k.toLowerCase();
        if (['host', 'connection', 'content-length', 'origin', 'referer', 'accept-encoding'].includes(kk)) continue;
        h[kk] = v;
      }
      h.apikey = KEY;
      if (!h.authorization) h.authorization = 'Bearer ' + KEY;
      if (!h['content-type']) h['content-type'] = 'application/json';

      const body = event.httpMethod === 'GET' || event.httpMethod === 'HEAD' ? undefined : (event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body);
      const r = await fetch(target, { method: event.httpMethod, headers: h, body });
      const text = await r.text();
      return reply(r.status, text, { 'content-type': r.headers.get('content-type') || 'application/json; charset=utf-8' });
    }

    /* 2) 任意 URL（支持 ?url= 或 body 里的 url，兼容旧的 /api/mcp 调用方式） */
    let payload = {};
    try { payload = JSON.parse(event.body || '{}') } catch (e) { payload = {} }
    const targetUrl = q.url || payload.url;
    if (targetUrl) {
      const h = {};
      Object.entries(payload.headers || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') h[k] = String(v) });
      const b = payload.body === undefined ? undefined : (typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body));
      if (b && !Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) h['content-type'] = 'application/json';
      const r = await fetch(targetUrl, { method: (payload.method || 'POST').toUpperCase(), headers: h, body: b });
      const text = await r.text();
      return reply(r.status, text, { 'content-type': r.headers.get('content-type') || 'application/json; charset=utf-8' });
    }

    return reply(200, JSON.stringify({ ok: true, service: 'mw-proxy' }), { 'content-type': 'application/json' });
  } catch (e) {
    return reply(502, JSON.stringify({ ok: false, error: String((e && e.message) || e) }), { 'content-type': 'application/json' });
  }
};
