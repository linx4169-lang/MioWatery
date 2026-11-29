/**
 * 通用 MCP / HTTP 代理（Vercel Serverless Function）
 * 作用：把浏览器发来的请求转发到目标 MCP 服务，附带 Cookie / Authorization，
 *      并在响应上补 CORS —— 这样手机端不用任何授权弹窗就能连自己的 MCP。
 *
 * 部署：把本文件放到 Vercel 项目的 api/mcp.js，然后访问
 *       https://<你的项目>.vercel.app/api/mcp
 *
 * 请求体：
 *   {
 *     "url": "https://目标-mcp地址/rpc",
 *     "method": "POST",
 *     "headers": { "Cookie": "...", "Authorization": "Bearer ..." },
 *     "body": { "jsonrpc": "2.0", "id": 1, "method": "tools/list" },
 *     "timeoutMs": 20000
 *   }
 *
 * 环境变量（可选）：
 *   PROXY_TOKEN    设置后，请求必须带 x-proxy-token 头才允许转发
 *   ALLOW_PRIVATE  设为 1 时允许转发到内网地址（自建时用）
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-max-age': '86400',
};

function send(res, code, obj, extra = {}) {
  res.statusCode = code;
  Object.entries({ ...CORS, 'content-type': 'application/json; charset=utf-8', ...extra }).forEach(([k, v]) => res.setHeader(k, v));
  res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || h === '::1' || h === '[::1]') return true;
  const m = h.match(/^172\.(\d+)\./);
  if (m && +m[1] >= 16 && +m[1] <= 31) return true;
  if (/^169\.254\./.test(h)) return true;
  return false;
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));
    res.end();
    return;
  }
  if (req.method === 'GET') {
    send(res, 200, { ok: true, service: 'mcp-proxy', hint: 'POST {url,method,headers,body} 到这个地址' });
    return;
  }
  if (req.method !== 'POST') {
    send(res, 405, { ok: false, error: '只支持 POST' });
    return;
  }

  const need = process.env.PROXY_TOKEN;
  if (need && String(req.headers['x-proxy-token'] || '') !== need) {
    send(res, 401, { ok: false, error: '代理令牌不正确（x-proxy-token）' });
    return;
  }

  let payload = req.body;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch (e) { payload = null; }
  }
  if (!payload || typeof payload !== 'object') {
    send(res, 400, { ok: false, error: '请求体必须是 JSON：{url,method,headers,body}' });
    return;
  }

  let target;
  try {
    target = new URL(String(payload.url || ''));
  } catch (e) {
    send(res, 400, { ok: false, error: 'url 不合法' });
    return;
  }
  if (!/^https?:$/.test(target.protocol)) {
    send(res, 400, { ok: false, error: '只支持 http/https' });
    return;
  }
  if (process.env.ALLOW_PRIVATE !== '1' && isPrivateHost(target.hostname)) {
    send(res, 400, { ok: false, error: '出于安全考虑，默认不允许代理到内网地址（可用 ALLOW_PRIVATE=1 打开）' });
    return;
  }

  const method = String(payload.method || 'POST').toUpperCase();
  const headers = { 'user-agent': 'miowatery-mcp-proxy/1.0' };
  const src = payload.headers && typeof payload.headers === 'object' ? payload.headers : {};
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined || v === null || v === '') continue;
    const key = String(k).toLowerCase();
    if (['host', 'content-length', 'connection', 'origin', 'referer'].includes(key)) continue;
    headers[key] = String(v);
  }

  let bodyText = null;
  if (method !== 'GET' && method !== 'HEAD' && payload.body !== undefined) {
    bodyText = typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body);
    if (!headers['content-type']) headers['content-type'] = 'application/json';
  }

  const timeoutMs = Math.max(1000, Math.min(60000, Number(payload.timeoutMs) || 20000));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);

  try {
    const r = await fetch(target.toString(), { method, headers, body: bodyText, signal: ctl.signal, redirect: 'follow' });
    const text = await r.text();
    const ct = r.headers.get('content-type') || 'text/plain; charset=utf-8';
    res.statusCode = r.status;
    Object.entries({ ...CORS, 'content-type': ct }).forEach(([k, v]) => res.setHeader(k, v));
    res.end(text);
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /aborted/i.test(String(e.message)));
    send(res, aborted ? 504 : 502, { ok: false, error: aborted ? '目标服务超时（' + timeoutMs + 'ms）' : '转发失败：' + ((e && e.message) || e) });
  } finally {
    clearTimeout(timer);
  }
}
