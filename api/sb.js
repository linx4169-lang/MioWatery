/**
 * Supabase 转发代理（Vercel Serverless）
 * 目的：浏览器只连 vercel.app，绕开 supabase.co 的 CORS 限制（自定义头 x-device 会被拦）。
 *
 * 需要环境变量（Vercel → Settings → Environment Variables）：
 *   SUPABASE_URL   https://<你的ref>.supabase.co
 *   SUPABASE_KEY   anon public key
 * 可选：
 *   PROXY_TOKEN    设了就要带 x-proxy-token
 *
 * 用法：把原来发往 https://xxx.supabase.co/rest/v1/<table> 的请求，
 *      改成 https://<你的项目>.vercel.app/api/sb?path=/rest/v1/<table>
 *      请求头、方法、请求体原样转发（包括 x-device）。
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-max-age': '86400',
};

function send(res, code, text, ct) {
  res.statusCode = code;
  Object.entries({ ...CORS, 'content-type': ct || 'application/json; charset=utf-8' }).forEach(([k, v]) => res.setHeader(k, v));
  res.end(text);
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));
    res.end();
    return;
  }

  const base = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_KEY || '');
  if (!base || !key) {
    send(res, 500, JSON.stringify({ ok: false, error: '服务端缺少 SUPABASE_URL / SUPABASE_KEY 环境变量' }));
    return;
  }

  const need = process.env.PROXY_TOKEN;
  if (need && String(req.headers['x-proxy-token'] || '') !== need) {
    send(res, 401, JSON.stringify({ ok: false, error: '代理令牌不正确' }));
    return;
  }

  const u = new URL(req.url, 'http://x');
  let p = u.searchParams.get('path') || '/rest/v1/';
  if (!p.startsWith('/')) p = '/' + p;
  // 只允许 rest / auth 两个前缀，避免变成任意代理
  if (!/^\/(rest|auth)\//.test(p)) {
    send(res, 400, JSON.stringify({ ok: false, error: '只支持 /rest/ 和 /auth/ 前缀' }));
    return;
  }
  const target = base + p + (() => {
    const rest = new URLSearchParams(u.searchParams);
    rest.delete('path');
    const s = rest.toString();
    return s ? (p.includes('?') ? '&' : '?') + s : '';
  })();

  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const kk = k.toLowerCase();
    if (['host', 'connection', 'content-length', 'origin', 'referer', 'accept-encoding'].includes(kk)) continue;
    headers[kk] = v;
  }
  headers['apikey'] = key;
  if (!headers['authorization']) headers['authorization'] = 'Bearer ' + key;

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    body = req.body;
    if (body && typeof body === 'object' && !Buffer.isBuffer(body)) body = JSON.stringify(body);
  }

  try {
    const r = await fetch(target, { method: req.method, headers, body, signal: AbortSignal.timeout(25000) });
    const text = await r.text();
    send(res, r.status, text, r.headers.get('content-type') || 'application/json; charset=utf-8');
  } catch (e) {
    send(res, 502, JSON.stringify({ ok: false, error: '转发失败：' + ((e && e.message) || e) }));
  }
}
