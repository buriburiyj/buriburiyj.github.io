/**
 * passkey-admin.js — reusable WebAuthn Passkey Admin + passwordless VIP invite link module
 * for Cloudflare Pages Workers (advanced mode `_worker.js`). Zero dependencies, Web Crypto only.
 *
 *   import { createAdminSuite } from "./_lib/passkey-admin.js";
 *   const suite = createAdminSuite({
 *     siteName: "Yjun Play",
 *     rpId: "yjun-play.pages.dev",
 *     origin: "https://yjun-play.pages.dev",
 *     kvBinding: "PLAY_KV",      // KV namespace that stores adm:* and vip:inv:*
 *     cookiePrefix: "yp",        // cookies: yp_admin, yp_vip
 *   });
 *   // in fetch(): const r = await suite.handleApi(request, env, url); if (r) return r;
 *   //             const d = await suite.handleDocument(request, env, url); if (d) return d;
 *
 * Secrets used: env.ADMIN_SETUP_TOKEN (one-time first passkey setup), env.AUTH_SECRET (or
 * env.ADMIN_SESSION_SECRET) for HMAC session/device cookies.
 *
 * KV keys (namespace scoped per site):
 *   adm:cred:<credId>   registered admin passkey (public key JWK x/y, signCount, label, dates)
 *   adm:chal:<chal>     single-use WebAuthn challenge (TTL 300s, deleted on use)
 *   adm:sess:<sid>      admin session (TTL 7d)
 *   adm:cfg             setup completion marker
 *   vip:inv:<token>     VIP invite {token,label,expiresAt,maxDevices,devices[],revoked,lastUsedAt}
 *
 * API (all JSON, same-origin):
 *   GET  /api/vip/status                    → { ok, vip:true, label } | { ok, vip:false }
 *   GET  /api/admin/setup/status            → { ok, setupOpen, adminConfigured }
 *   POST /api/admin/register/options        → creation options (setup: {setupToken}; add device: admin session)
 *   POST /api/admin/register/verify         → verify attestation, store credential, issue session
 *   GET|POST /api/admin/login/options       → { challenge, rpId, timeout, userVerification, allowCredentials }
 *   POST /api/admin/login/verify            → verify ES256 assertion, issue session cookie
 *   POST /api/admin/logout                  → end session (401 without session)
 *   GET  /api/admin/me                      → session check (401 without session)
 *   GET  /api/admin/overview                → stats + passkeys + invites (401 without session)
 *   GET  /api/admin/passkeys                → list passkeys
 *   POST /api/admin/passkeys/delete {id}    → remove passkey (never the last one)
 *   GET  /api/admin/invites                 → list VIP invites with computed status
 *   POST /api/admin/invites {label,expiresIn,maxDevices} → create invite + link
 *   POST /api/admin/invites/revoke {token}  → revoke immediately
 *
 * Document flow (`handleDocument`):
 *   /?vip=<token>      validate KV invite → bind device cookie → 302 to clean URL (vip param stripped)
 *                      invalid/expired/revoked/used → 302 to clean URL + ?vip_msg=<reason>
 *   VIP cookie active  → HTML gets early `html.vip-clean` class script + `<!--vip:promo-->` blocks
 *                        stripped server-side; CSS `.vip-clean [data-promo]{display:none!important}`
 *                        hides any remaining promo nodes.
 */

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

/* ------------------------------------------------------------------ encoding helpers */
export function b64urlEncode(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function b64urlDecode(str) {
  let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  s += "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function randomB64url(nBytes) {
  return b64urlEncode(randomBytes(nBytes));
}

function randomHex(nBytes) {
  const b = randomBytes(nBytes);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

function bytesToHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export function constantTimeEqual(a, b) {
  const x = String(a == null ? "" : a);
  const y = String(b == null ? "" : b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

async function hmacSign(secret, data) {
  const key = await crypto.subtle.importKey(
    "raw",
    textEnc.encode("passkey-admin-v1|" + secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, textEnc.encode(data));
  return b64urlEncode(new Uint8Array(sig));
}

/* ------------------------------------------------------------------ minimal CBOR (attestationObject + COSE key) */
function cborHead(buf, pos) {
  const ib = buf[pos++];
  const major = ib >> 5;
  const ai = ib & 31;
  let val;
  if (ai < 24) val = ai;
  else if (ai === 24) { val = buf[pos]; pos += 1; }
  else if (ai === 25) { val = (buf[pos] << 8) | buf[pos + 1]; pos += 2; }
  else if (ai === 26) { val = ((buf[pos] << 24) >>> 0) + (buf[pos + 1] << 16) + (buf[pos + 2] << 8) + buf[pos + 3]; pos += 4; }
  else if (ai === 27) {
    let v = 0;
    for (let i = 0; i < 8; i++) v = v * 256 + buf[pos + i];
    val = v;
    pos += 8;
  } else throw new Error("cbor_indefinite_unsupported");
  return { major, ai, val, pos };
}

export function cborDecode(buf, offset) {
  const off = offset || 0;
  const h = cborHead(buf, off);
  const major = h.major;
  let p = h.pos;
  const val = h.val;
  if (major === 0) return { value: val, offset: p };
  if (major === 1) return { value: -1 - val, offset: p };
  if (major === 2) {
    if (p + val > buf.length) throw new Error("cbor_eof");
    const out = buf.slice(p, p + val);
    return { value: out, offset: p + val };
  }
  if (major === 3) {
    if (p + val > buf.length) throw new Error("cbor_eof");
    return { value: textDec.decode(buf.slice(p, p + val)), offset: p + val };
  }
  if (major === 4) {
    const arr = [];
    for (let i = 0; i < val; i++) {
      const r = cborDecode(buf, p);
      arr.push(r.value);
      p = r.offset;
    }
    return { value: arr, offset: p };
  }
  if (major === 5) {
    const map = new Map();
    for (let i = 0; i < val; i++) {
      const k = cborDecode(buf, p);
      p = k.offset;
      const v = cborDecode(buf, p);
      p = v.offset;
      map.set(k.value, v.value);
    }
    return { value: map, offset: p };
  }
  if (major === 6) {
    return cborDecode(buf, p);
  }
  if (major === 7) {
    if (h.ai === 20) return { value: false, offset: p };
    if (h.ai === 21) return { value: true, offset: p };
    return { value: val, offset: p };
  }
  throw new Error("cbor_bad_major");
}

export function parseAttestationObject(att) {
  const r = cborDecode(att, 0);
  const map = r.value;
  if (!(map instanceof Map)) throw new Error("attestation_not_map");
  const authData = map.get("authData");
  if (!(authData instanceof Uint8Array)) throw new Error("attestation_no_authdata");
  return { fmt: map.get("fmt") || "", authData };
}

export function parseAuthenticatorData(authData) {
  if (!(authData instanceof Uint8Array) || authData.length < 37) throw new Error("authdata_short");
  const flags = authData[32];
  const out = {
    rpIdHash: authData.slice(0, 32),
    flags,
    up: !!(flags & 0x01),
    uv: !!(flags & 0x04),
    at: !!(flags & 0x40),
    signCount: ((authData[33] << 24) >>> 0) + (authData[34] << 16) + (authData[35] << 8) + authData[36]
  };
  if (out.at) {
    let p = 37;
    if (authData.length < p + 18) throw new Error("authdata_short_att");
    out.aaguid = authData.slice(p, p + 16);
    p += 16;
    const credIdLen = (authData[p] << 8) | authData[p + 1];
    p += 2;
    if (authData.length < p + credIdLen) throw new Error("authdata_short_credid");
    out.credId = authData.slice(p, p + credIdLen);
    p += credIdLen;
    out.credentialPublicKey = authData.slice(p);
  }
  return out;
}

export function parseCoseKey(bytes) {
  const r = cborDecode(bytes, 0);
  const m = r.value;
  if (!(m instanceof Map)) throw new Error("cose_not_map");
  const kty = m.get(1);
  const alg = m.get(3);
  const crv = m.get(-1);
  const x = m.get(-2);
  const y = m.get(-3);
  if (kty !== 2 || alg !== -7 || crv !== 1) throw new Error("cose_unsupported_alg");
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
    throw new Error("cose_bad_point");
  }
  return { alg: -7, x, y };
}

/* WebAuthn ECDSA signatures are DER (SEQUENCE { INTEGER r, INTEGER s }); Web Crypto
 * verify() expects IEEE P1363 raw r||s (64 bytes for P-256). Accept raw too. */
export function derToRawSignature(sig) {
  if (sig.length === 64) return sig;
  let o = 0;
  if (sig[o++] !== 0x30) throw new Error("sig_not_seq");
  let len = sig[o++];
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | sig[o++];
  }
  if (sig[o++] !== 0x02) throw new Error("sig_no_r");
  let rLen = sig[o++];
  let r = sig.slice(o, o + rLen);
  o += rLen;
  if (sig[o++] !== 0x02) throw new Error("sig_no_s");
  let sLen = sig[o++];
  let s = sig.slice(o, o + sLen);
  while (r.length > 32 && r[0] === 0) r = r.slice(1);
  while (s.length > 32 && s[0] === 0) s = s.slice(1);
  if (r.length > 32 || s.length > 32) throw new Error("sig_too_long");
  const out = new Uint8Array(64);
  out.set(r, 32 - r.length);
  out.set(s, 64 - s.length);
  return out;
}

async function verifyEs256Assertion(rec, signature, signedData) {
  const jwk = { kty: "EC", crv: "P-256", x: rec.x, y: rec.y, ext: true };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const raw = derToRawSignature(signature);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, signedData);
}

/* ------------------------------------------------------------------ tiny HTTP helpers */
const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff"
};

function json(obj, status, extra) {
  const h = new Headers(JSON_HEADERS);
  if (extra) {
    for (const k of Object.keys(extra)) {
      if (extra[k] != null) h.set(k, extra[k]);
    }
  }
  return new Response(JSON.stringify(obj), { status: status || 200, headers: h });
}

async function readJsonBody(request, maxBytes) {
  const len = Number(request.headers.get("Content-Length") || "0");
  if (len && len > maxBytes) return { error: "payload_too_large" };
  let text = "";
  try { text = await request.text(); } catch (_) { return { error: "invalid_body" }; }
  if (text.length > maxBytes) return { error: "payload_too_large" };
  try {
    const body = JSON.parse(text || "{}");
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid_body" };
    return { body };
  } catch (_) {
    return { error: "invalid_json" };
  }
}

function cleanText(value, maxLen) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function parseCookies(header) {
  const out = {};
  const parts = String(header || "").split(";");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    if (!p) continue;
    const eq = p.indexOf("=");
    if (eq === -1) continue;
    out[p.slice(0, eq).trim()] = p.slice(eq + 1).trim();
  }
  return out;
}

function cookieHeader(name, value, maxAge, isLocal) {
  return name + "=" + value + "; Path=/; Max-Age=" + maxAge + "; HttpOnly; SameSite=Lax" + (isLocal ? "" : "; Secure");
}

function clearCookieHeader(name, isLocal) {
  return name + "=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax" + (isLocal ? "" : "; Secure");
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "anon";
}

function rateLimit(bucket, ip, limit) {
  const map = (rateLimit.maps[bucket] = rateLimit.maps[bucket] || new Map());
  const now = Date.now();
  const WIN = 60000;
  let arr = (map.get(ip) || []).filter((t) => now - t < WIN);
  if (arr.length >= limit) {
    map.set(ip, arr);
    return false;
  }
  arr.push(now);
  map.set(ip, arr);
  if (map.size > 500) {
    for (const [k, v] of map) {
      if (!v.length || now - v[v.length - 1] > WIN) map.delete(k);
    }
  }
  return true;
}
rateLimit.maps = {};

function normalizeCredential(body) {
  if (!body || typeof body !== "object") return {};
  const c = body.credential && typeof body.credential === "object" ? body.credential : body;
  const resp = c.response && typeof c.response === "object" ? c.response : c;
  return {
    id: String(c.id != null ? c.id : (c.rawId != null ? c.rawId : "")),
    clientDataJSON: resp.clientDataJSON || c.clientDataJSON || "",
    attestationObject: resp.attestationObject || c.attestationObject || "",
    authenticatorData: resp.authenticatorData || c.authenticatorData || "",
    signature: resp.signature || c.signature || ""
  };
}

/* ------------------------------------------------------------------ suite factory */
export function createAdminSuite(config) {
  const cfg = Object.assign({
    siteName: "Admin",
    rpId: "",
    origin: "",
    kvBinding: "PLAY_KV",
    cookiePrefix: "site",
    setupTokenEnv: "ADMIN_SETUP_TOKEN",
    secretEnvs: ["ADMIN_SESSION_SECRET", "AUTH_SECRET"],
    vipPages: ["/", "/index.html", "/split", "/split/", "/split/index.html"],
    sessionTtlSec: 60 * 60 * 24 * 7,
    challengeTtlSec: 300,
    maxDevicesCap: 20,
    allowLocalhost: true
  }, config || {});

  const ADMIN_COOKIE = cfg.cookiePrefix + "_admin";
  const VIP_COOKIE = cfg.cookiePrefix + "_vip";
  const KV_ADMIN_CFG = "adm:cfg";
  const KV_CRED = "adm:cred:";
  const KV_CHAL = "adm:chal:";
  const KV_SESS = "adm:sess:";
  const KV_VIP = "vip:inv:";

  function kvOf(env) { return env && env[cfg.kvBinding]; }

  function secretOf(env) {
    if (!env) return "";
    for (let i = 0; i < cfg.secretEnvs.length; i++) {
      const v = env[cfg.secretEnvs[i]];
      if (v) return String(v);
    }
    return "";
  }

  function setupTokenOf(env) {
    return env && env[cfg.setupTokenEnv] ? String(env[cfg.setupTokenEnv]) : "";
  }

  function baseUrlOf(url, local) {
    const base = local ? url.origin : cfg.origin;
    return String(base).replace(/\/+$/, "") + "/";
  }

  function siteContext(url) {
    const host = url.hostname;
    const isLocal = !!cfg.allowLocalhost && (host === "localhost" || host === "127.0.0.1");
    if (isLocal) return { origin: url.origin, rpId: host, local: true };
    return { origin: cfg.origin, rpId: cfg.rpId, local: false };
  }

  /* ---------------- credential + session helpers ---------------- */
  async function listCreds(kv) {
    const ids = [];
    let cursor;
    for (let i = 0; i < 10; i++) {
      const res = await kv.list({ prefix: KV_CRED, cursor });
      const keys = (res && res.keys) || [];
      for (let j = 0; j < keys.length; j++) ids.push(keys[j].name.slice(KV_CRED.length));
      if (!res || res.list_complete || !res.cursor) break;
      cursor = res.cursor;
    }
    const creds = [];
    for (let i = 0; i < ids.length; i++) {
      const c = await kv.get(KV_CRED + ids[i], "json");
      if (c && c.id) creds.push(c);
    }
    creds.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
    return creds;
  }

  async function issueSession(env, credId, local) {
    const kv = kvOf(env);
    const sid = randomHex(16);
    const exp = Math.floor(Date.now() / 1000) + cfg.sessionTtlSec;
    await kv.put(
      KV_SESS + sid,
      JSON.stringify({ sid, credId, exp, createdAt: new Date().toISOString() }),
      { expirationTtl: cfg.sessionTtlSec }
    );
    const sig = await hmacSign(secretOf(env), "sess|" + sid + "|" + exp);
    const value = "v1." + sid + "." + exp + "." + sig;
    return cookieHeader(ADMIN_COOKIE, value, cfg.sessionTtlSec, local);
  }

  async function getAdminSession(request, env) {
    const secret = secretOf(env);
    const kv = kvOf(env);
    if (!secret || !kv) return null;
    const cookies = parseCookies(request.headers.get("Cookie") || "");
    const raw = cookies[ADMIN_COOKIE];
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    const sid = parts[1];
    const exp = Number(parts[2]);
    const sig = parts[3];
    if (!sid || !Number.isFinite(exp)) return null;
    const now = Math.floor(Date.now() / 1000);
    if (exp < now) return null;
    const expect = await hmacSign(secret, "sess|" + sid + "|" + exp);
    if (!constantTimeEqual(sig, expect)) return null;
    let rec = null;
    try { rec = await kv.get(KV_SESS + sid, "json"); } catch (_) {}
    if (!rec || rec.exp < now) return null;
    return { sid, credId: rec.credId, exp };
  }

  async function requireAdmin(request, env, url) {
    const kv = kvOf(env);
    const secret = secretOf(env);
    if (!kv || !secret) return { res: json({ ok: false, error: "admin_not_configured" }, 503) };
    const session = await getAdminSession(request, env);
    if (!session) return { res: json({ ok: false, error: "unauthorized" }, 401) };
    return { session };
  }

  async function deleteSessionsForCred(kv, credId) {
    let cursor;
    for (let i = 0; i < 10; i++) {
      const res = await kv.list({ prefix: KV_SESS, cursor });
      const keys = (res && res.keys) || [];
      for (let j = 0; j < keys.length; j++) {
        const k = keys[j].name;
        let rec = null;
        try { rec = await kv.get(k, "json"); } catch (_) {}
        if (rec && rec.credId === credId) {
          try { await kv.delete(k); } catch (_) {}
        }
      }
      if (!res || res.list_complete || !res.cursor) break;
      cursor = res.cursor;
    }
  }

  /* ---------------- VIP invite helpers ---------------- */
  function publicInvite(inv, url, local) {
    const now = Date.now();
    const expired = !!(inv.expiresAt && Date.parse(inv.expiresAt) <= now);
    const status = inv.revoked ? "revoked" : expired ? "expired" : "active";
    const devices = Array.isArray(inv.devices) ? inv.devices : [];
    let lastUsed = inv.lastUsedAt || null;
    for (let i = 0; i < devices.length; i++) {
      if (devices[i].lastUsedAt && (!lastUsed || devices[i].lastUsedAt > lastUsed)) lastUsed = devices[i].lastUsedAt;
    }
    const base = baseUrlOf(url, local);
    const token = inv.token || "";
    return {
      token,
      label: inv.label || "",
      status,
      createdAt: inv.createdAt || null,
      expiresAt: inv.expiresAt || null,
      maxDevices: inv.maxDevices || 1,
      claimed: devices.length,
      lastUsedAt: lastUsed,
      revokedAt: inv.revokedAt || null,
      url: base + "?vip=" + token,
      splitUrl: base + "split/?vip=" + token
    };
  }

  async function listInvites(kv) {
    const tokens = [];
    let cursor;
    for (let i = 0; i < 10; i++) {
      const res = await kv.list({ prefix: KV_VIP, cursor });
      const keys = (res && res.keys) || [];
      for (let j = 0; j < keys.length; j++) tokens.push(keys[j].name.slice(KV_VIP.length));
      if (!res || res.list_complete || !res.cursor) break;
      cursor = res.cursor;
    }
    const invites = [];
    for (let i = 0; i < tokens.length; i++) {
      const inv = await kv.get(KV_VIP + tokens[i], "json");
      if (inv) {
        if (!inv.token) inv.token = tokens[i];
        invites.push(inv);
      }
    }
    invites.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return invites;
  }

  async function makeVipCookie(env, token, devId, expiresAt, local) {
    const sig = await hmacSign(secretOf(env), "vip|" + token + "|" + devId);
    const value = "v1." + token + "." + devId + "." + sig;
    let maxAge = 34560000; // 400 days (browser cap) for unlimited invites
    if (expiresAt) {
      maxAge = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);
      if (!Number.isFinite(maxAge) || maxAge < 60) maxAge = 60;
      if (maxAge > 34560000) maxAge = 34560000;
    }
    return cookieHeader(VIP_COOKIE, value, maxAge, local);
  }

  async function readVipCookie(request, env) {
    const secret = secretOf(env);
    if (!secret) return null;
    const cookies = parseCookies(request.headers.get("Cookie") || "");
    const raw = cookies[VIP_COOKIE];
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    const token = parts[1];
    const devId = parts[2];
    const sig = parts[3];
    if (!token || !devId) return null;
    const expect = await hmacSign(secret, "vip|" + token + "|" + devId);
    if (!constantTimeEqual(sig, expect)) return null;
    return { token, devId };
  }

  async function resolveVip(request, env) {
    const kv = kvOf(env);
    if (!kv || !secretOf(env)) return { active: false };
    const c = await readVipCookie(request, env);
    if (!c) return { active: false };
    let inv = null;
    try { inv = await kv.get(KV_VIP + c.token, "json"); } catch (_) {}
    if (!inv) return { active: false, reason: "invalid" };
    if (inv.revoked) return { active: false, reason: "revoked" };
    if (inv.expiresAt && Date.parse(inv.expiresAt) <= Date.now()) return { active: false, reason: "expired" };
    const devices = Array.isArray(inv.devices) ? inv.devices : [];
    let dev = null;
    for (let i = 0; i < devices.length; i++) if (devices[i].id === c.devId) { dev = devices[i]; break; }
    if (!dev) return { active: false, reason: "invalid" };
    if (!inv.token) inv.token = c.token;
    return { active: true, label: inv.label || "VIP", invite: inv, dev, token: c.token };
  }

  async function touchVipDaily(env, token, inv, dev) {
    const now = Date.now();
    const last = dev.lastUsedAt ? Date.parse(dev.lastUsedAt) : 0;
    if (last && now - last < 24 * 60 * 60 * 1000) return;
    const iso = new Date(now).toISOString();
    dev.lastUsedAt = iso;
    inv.lastUsedAt = iso;
    try { await kvOf(env).put(KV_VIP + token, JSON.stringify(inv)); } catch (_) {}
  }

  /* ---------------- WebAuthn endpoints ---------------- */
  async function handleSetupStatus(request, env) {
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    const kv = kvOf(env);
    const adminConfigured = !!(kv && secretOf(env) && setupTokenOf(env));
    if (!kv) return json({ ok: true, setupOpen: false, adminConfigured: false, authenticated: false });
    let creds = [];
    try { creds = await listCreds(kv); } catch (_) {}
    const session = await getAdminSession(request, env);
    let adminLabel = "";
    if (session) {
      try {
        const rec = await kv.get(KV_CRED + session.credId, "json");
        adminLabel = (rec && rec.label) || "";
      } catch (_) {}
    }
    return json({
      ok: true,
      setupOpen: creds.length === 0,
      adminConfigured,
      authenticated: !!session,
      adminLabel,
      credId: session ? session.credId : ""
    });
  }

  async function handleRegisterOptions(request, env, url) {
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    const kv = kvOf(env);
    if (!kv) return json({ ok: false, error: "kv_not_bound" }, 500);
    if (!secretOf(env)) return json({ ok: false, error: "admin_not_configured" }, 503);
    if (!rateLimit("adm-reg-opt", clientIp(request), 20)) return json({ ok: false, error: "rate_limited" }, 429);
    const parsed = await readJsonBody(request, 4096);
    if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400);
    const body = parsed.body;
    const creds = await listCreds(kv);
    const setupOpen = creds.length === 0;
    if (setupOpen) {
      const expected = setupTokenOf(env);
      if (!expected) return json({ ok: false, error: "setup_not_configured" }, 503);
      if (!body.setupToken || !constantTimeEqual(String(body.setupToken), expected)) {
        return json({ ok: false, error: "invalid_setup_token" }, 403);
      }
    } else {
      const session = await getAdminSession(request, env);
      if (!session) return json({ ok: false, error: "unauthorized" }, 401);
    }
    const sc = siteContext(url);
    const challenge = randomB64url(32);
    const label = cleanText(body.label, 40) || (setupOpen ? "관리자 기기" : "추가 기기");
    await kv.put(
      KV_CHAL + challenge,
      JSON.stringify({ type: "reg", label, setupOpen, exp: Date.now() + cfg.challengeTtlSec * 1000 }),
      { expirationTtl: cfg.challengeTtlSec }
    );
    return json({
      ok: true,
      setupOpen,
      challenge,
      rp: { name: cfg.siteName, id: sc.rpId },
      user: { id: randomB64url(16), name: "admin@" + sc.rpId, displayName: cfg.siteName + " Admin" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      timeout: 300000,
      attestation: "none",
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      excludeCredentials: creds.map((c) => ({ type: "public-key", id: c.id }))
    });
  }

  async function handleRegisterVerify(request, env, url) {
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    const kv = kvOf(env);
    if (!kv) return json({ ok: false, error: "kv_not_bound" }, 500);
    if (!secretOf(env)) return json({ ok: false, error: "admin_not_configured" }, 503);
    if (!rateLimit("adm-reg-ver", clientIp(request), 20)) return json({ ok: false, error: "rate_limited" }, 429);
    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400);
    const body = parsed.body;
    const cred = normalizeCredential(body);

    const creds = await listCreds(kv);
    const setupOpen = creds.length === 0;
    if (setupOpen) {
      const expected = setupTokenOf(env);
      if (!expected) return json({ ok: false, error: "setup_not_configured" }, 503);
      if (!body.setupToken || !constantTimeEqual(String(body.setupToken), expected)) {
        return json({ ok: false, error: "invalid_setup_token" }, 403);
      }
    } else {
      const session = await getAdminSession(request, env);
      if (!session) return json({ ok: false, error: "unauthorized" }, 401);
    }

    if (!cred.id || !cred.clientDataJSON || !cred.attestationObject) {
      return json({ ok: false, error: "invalid_credential" }, 400);
    }
    const sc = siteContext(url);
    let clientData;
    try { clientData = JSON.parse(textDec.decode(b64urlDecode(cred.clientDataJSON))); } catch (_) {
      return json({ ok: false, error: "invalid_client_data" }, 400);
    }
    if (!clientData || clientData.type !== "webauthn.create") return json({ ok: false, error: "invalid_client_data" }, 400);
    if (clientData.crossOrigin === true) return json({ ok: false, error: "origin_mismatch" }, 400);
    if (clientData.origin !== sc.origin) return json({ ok: false, error: "origin_mismatch" }, 400);

    const challengeKey = KV_CHAL + String(clientData.challenge || "");
    let chal = null;
    try { chal = await kv.get(challengeKey, "json"); } catch (_) {}
    if (chal) { try { await kv.delete(challengeKey); } catch (_) {} } // single-use, always consumed
    if (!chal || chal.type !== "reg" || (chal.exp && chal.exp < Date.now())) {
      return json({ ok: false, error: "challenge_invalid" }, 400);
    }

    let auth = null;
    let cose = null;
    try {
      const att = parseAttestationObject(b64urlDecode(cred.attestationObject));
      auth = parseAuthenticatorData(att.authData);
      if (!auth.at) throw new Error("no_attested_credential");
      cose = parseCoseKey(auth.credentialPublicKey);
    } catch (err) {
      return json({ ok: false, error: "invalid_attestation", detail: String(err && err.message || err) }, 400);
    }
    const rpHash = await sha256(textEnc.encode(sc.rpId));
    if (!bytesEqual(auth.rpIdHash, rpHash)) return json({ ok: false, error: "rp_mismatch" }, 400);
    if (!auth.up || !auth.uv) return json({ ok: false, error: "user_verification_required" }, 400);

    const credId = b64urlEncode(auth.credId);
    if (cred.id !== credId) return json({ ok: false, error: "credential_id_mismatch" }, 400);
    if (creds.some((c) => c.id === credId)) return json({ ok: false, error: "credential_exists" }, 409);

    const label = cleanText(body.label, 40) || cleanText(chal.label, 40) || "관리자 기기";
    const nowIso = new Date().toISOString();
    const rec = {
      id: credId,
      x: b64urlEncode(cose.x),
      y: b64urlEncode(cose.y),
      alg: -7,
      signCount: auth.signCount || 0,
      label,
      createdAt: nowIso,
      lastUsedAt: null,
      aaguid: auth.aaguid ? bytesToHex(auth.aaguid) : ""
    };
    await kv.put(KV_CRED + credId, JSON.stringify(rec));
    if (setupOpen) {
      await kv.put(KV_ADMIN_CFG, JSON.stringify({ setupCompletedAt: nowIso, setupCredId: credId }));
    }
    const setCookie = await issueSession(env, credId, sc.local);
    return json(
      { ok: true, id: credId, label, admin: true, setupOpen: false },
      200,
      { "Set-Cookie": setCookie }
    );
  }

  async function handleLoginOptions(request, env, url) {
    if (request.method !== "GET" && request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    const kv = kvOf(env);
    if (!kv) return json({ ok: false, error: "kv_not_bound" }, 500);
    if (!secretOf(env)) return json({ ok: false, error: "admin_not_configured" }, 503);
    if (!rateLimit("adm-login-opt", clientIp(request), 30)) return json({ ok: false, error: "rate_limited" }, 429);
    let creds = [];
    try { creds = await listCreds(kv); } catch (_) {}
    const sc = siteContext(url);
    const challenge = randomB64url(32);
    await kv.put(
      KV_CHAL + challenge,
      JSON.stringify({ type: "auth", exp: Date.now() + cfg.challengeTtlSec * 1000 }),
      { expirationTtl: cfg.challengeTtlSec }
    );
    return json({
      ok: true,
      challenge,
      rpId: sc.rpId,
      timeout: 300000,
      userVerification: "required",
      allowCredentials: creds.map((c) => ({ type: "public-key", id: c.id })),
      hasPasskeys: creds.length > 0
    });
  }

  async function handleLoginVerify(request, env, url) {
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    const kv = kvOf(env);
    if (!kv) return json({ ok: false, error: "kv_not_bound" }, 500);
    if (!secretOf(env)) return json({ ok: false, error: "admin_not_configured" }, 503);
    if (!rateLimit("adm-login-ver", clientIp(request), 30)) return json({ ok: false, error: "rate_limited" }, 429);
    const parsed = await readJsonBody(request, 16384);
    if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400);
    const cred = normalizeCredential(parsed.body);
    if (!cred.id || !cred.clientDataJSON || !cred.authenticatorData || !cred.signature) {
      return json({ ok: false, error: "invalid_credential" }, 400);
    }
    const sc = siteContext(url);
    let clientData;
    try { clientData = JSON.parse(textDec.decode(b64urlDecode(cred.clientDataJSON))); } catch (_) {
      return json({ ok: false, error: "invalid_client_data" }, 400);
    }
    if (!clientData || clientData.type !== "webauthn.get") return json({ ok: false, error: "invalid_client_data" }, 400);
    if (clientData.crossOrigin === true) return json({ ok: false, error: "origin_mismatch" }, 400);
    if (clientData.origin !== sc.origin) return json({ ok: false, error: "origin_mismatch" }, 400);

    const challengeKey = KV_CHAL + String(clientData.challenge || "");
    let chal = null;
    try { chal = await kv.get(challengeKey, "json"); } catch (_) {}
    if (chal) { try { await kv.delete(challengeKey); } catch (_) {} } // single-use
    if (!chal || chal.type !== "auth" || (chal.exp && chal.exp < Date.now())) {
      return json({ ok: false, error: "challenge_invalid" }, 400);
    }

    let rec = null;
    try { rec = await kv.get(KV_CRED + cred.id, "json"); } catch (_) {}
    if (!rec) return json({ ok: false, error: "unknown_credential" }, 401);

    let authData, sig, clientHash;
    try {
      authData = b64urlDecode(cred.authenticatorData);
      sig = b64urlDecode(cred.signature);
      clientHash = await sha256(b64urlDecode(cred.clientDataJSON));
    } catch (_) {
      return json({ ok: false, error: "invalid_credential" }, 400);
    }
    if (authData.length < 37) return json({ ok: false, error: "invalid_authenticator_data" }, 400);
    const rpHash = await sha256(textEnc.encode(sc.rpId));
    if (!bytesEqual(authData.slice(0, 32), rpHash)) return json({ ok: false, error: "rp_mismatch" }, 401);
    const flags = authData[32];
    if (!(flags & 0x01) || !(flags & 0x04)) return json({ ok: false, error: "user_verification_required" }, 401);
    const newCount = ((authData[33] << 24) >>> 0) + (authData[34] << 16) + (authData[35] << 8) + authData[36];
    const storedCount = Number(rec.signCount) || 0;
    if ((storedCount !== 0 || newCount !== 0) && newCount <= storedCount) {
      return json({ ok: false, error: "counter_regression" }, 401);
    }
    const signed = new Uint8Array(authData.length + clientHash.length);
    signed.set(authData, 0);
    signed.set(clientHash, authData.length);
    let ok = false;
    try { ok = await verifyEs256Assertion(rec, sig, signed); } catch (_) { ok = false; }
    if (!ok) return json({ ok: false, error: "invalid_signature" }, 401);

    const nowIso = new Date().toISOString();
    rec.signCount = Math.max(storedCount, newCount);
    rec.lastUsedAt = nowIso;
    await kv.put(KV_CRED + rec.id, JSON.stringify(rec));
    const setCookie = await issueSession(env, rec.id, sc.local);
    return json(
      { ok: true, admin: true, id: rec.id, label: rec.label || "" },
      200,
      { "Set-Cookie": setCookie }
    );
  }

  async function handleLogout(request, env) {
    if (!kvOf(env) || !secretOf(env)) return json({ ok: false, error: "admin_not_configured" }, 503);
    const session = await getAdminSession(request, env);
    if (!session) return json({ ok: false, error: "unauthorized" }, 401);
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    try { await kvOf(env).delete(KV_SESS + session.sid); } catch (_) {}
    return json({ ok: true }, 200, { "Set-Cookie": clearCookieHeader(ADMIN_COOKIE, siteContext(new URL(request.url)).local) });
  }

  async function handleMe(request, env) {
    const auth = await requireAdmin(request, env);
    if (auth.res) return auth.res;
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    let label = "";
    try {
      const rec = await kvOf(env).get(KV_CRED + auth.session.credId, "json");
      label = (rec && rec.label) || "";
    } catch (_) {}
    return json({ ok: true, admin: true, credId: auth.session.credId, label });
  }

  async function handleOverview(request, env, url) {
    const auth = await requireAdmin(request, env);
    if (auth.res) return auth.res;
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    const kv = kvOf(env);
    const creds = await listCreds(kv);
    const invites = await listInvites(kv);
    const sc = siteContext(url);
    const pubs = invites.map((i) => publicInvite(i, url, sc.local));
    const active = pubs.filter((i) => i.status === "active");
    return json({
      ok: true,
      stats: {
        activeVip: active.length,
        totalVip: pubs.length,
        claimedVip: active.filter((i) => i.claimed > 0).length,
        passkeys: creds.length
      },
      setupOpen: creds.length === 0,
      passkeys: creds.map((c) => ({
        id: c.id, label: c.label || "", createdAt: c.createdAt || null, lastUsedAt: c.lastUsedAt || null,
        signCount: c.signCount || 0, current: c.id === auth.session.credId
      })),
      invites: pubs
    });
  }

  async function handlePasskeys(request, env, url) {
    const auth = await requireAdmin(request, env);
    if (auth.res) return auth.res;
    if (request.method === "GET") {
      const creds = await listCreds(kvOf(env));
      return json({
        ok: true,
        passkeys: creds.map((c) => ({
          id: c.id, label: c.label || "", createdAt: c.createdAt || null, lastUsedAt: c.lastUsedAt || null,
          signCount: c.signCount || 0, current: c.id === auth.session.credId
        }))
      });
    }
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  async function handlePasskeyDelete(request, env, url) {
    const auth = await requireAdmin(request, env);
    if (auth.res) return auth.res;
    if (request.method !== "POST" && request.method !== "DELETE") return json({ ok: false, error: "method_not_allowed" }, 405);
    const parsed = await readJsonBody(request, 2048);
    if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
    const id = String(parsed.body.id || "");
    if (!id) return json({ ok: false, error: "id_required" }, 400);
    const kv = kvOf(env);
    const creds = await listCreds(kv);
    if (!creds.some((c) => c.id === id)) return json({ ok: false, error: "not_found" }, 404);
    if (creds.length <= 1) return json({ ok: false, error: "last_passkey" }, 400);
    await kv.delete(KV_CRED + id);
    await deleteSessionsForCred(kv, id);
    const extra = {};
    if (id === auth.session.credId) {
      extra["Set-Cookie"] = clearCookieHeader(ADMIN_COOKIE, siteContext(url).local);
    }
    return json({ ok: true, removed: id, remaining: creds.length - 1 }, 200, extra);
  }

  async function handleInvites(request, env, url) {
    const auth = await requireAdmin(request, env);
    if (auth.res) return auth.res;
    const kv = kvOf(env);
    const sc = siteContext(url);
    if (request.method === "GET") {
      const invites = await listInvites(kv);
      return json({ ok: true, invites: invites.map((i) => publicInvite(i, url, sc.local)) });
    }
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    const parsed = await readJsonBody(request, 2048);
    if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
    const body = parsed.body;
    const label = cleanText(body.label, 40) || "VIP";
    const exp = String(body.expiresIn || "7d");
    let expiresAt = null;
    const now = new Date();
    if (exp === "7d") expiresAt = new Date(now.getTime() + 7 * 86400000).toISOString();
    else if (exp === "30d") expiresAt = new Date(now.getTime() + 30 * 86400000).toISOString();
    else if (exp === "never" || exp === "unlimited") expiresAt = null;
    else return json({ ok: false, error: "invalid_expires" }, 400);
    let maxDevices = parseInt(body.maxDevices, 10);
    if (!Number.isFinite(maxDevices)) maxDevices = 1;
    maxDevices = Math.max(1, Math.min(cfg.maxDevicesCap, maxDevices));

    const token = randomB64url(24);
    const rec = {
      token,
      label,
      createdAt: now.toISOString(),
      expiresAt,
      maxDevices,
      devices: [],
      revoked: false,
      revokedAt: null,
      lastUsedAt: null
    };
    await kv.put(KV_VIP + token, JSON.stringify(rec));
    return json({ ok: true, invite: publicInvite(rec, url, sc.local), url: rec.token ? baseUrlOf(url, sc.local) + "?vip=" + token : "", splitUrl: baseUrlOf(url, sc.local) + "split/?vip=" + token });
  }

  async function handleInviteRevoke(request, env, url) {
    const auth = await requireAdmin(request, env);
    if (auth.res) return auth.res;
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    const parsed = await readJsonBody(request, 2048);
    if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
    const token = String(parsed.body.token || "");
    if (!token) return json({ ok: false, error: "token_required" }, 400);
    const kv = kvOf(env);
    let inv = null;
    try { inv = await kv.get(KV_VIP + token, "json"); } catch (_) {}
    if (!inv) return json({ ok: false, error: "not_found" }, 404);
    if (!inv.revoked) {
      inv.revoked = true;
      inv.revokedAt = new Date().toISOString();
      if (!inv.token) inv.token = token;
      await kv.put(KV_VIP + token, JSON.stringify(inv));
    }
    return json({ ok: true, invite: publicInvite(inv, url, siteContext(url).local) });
  }

  /* ---------------- API router ---------------- */
  async function handleApi(request, env, url) {
    const path = url.pathname;
    if (path === "/api/vip/status") {
      if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
      const v = await resolveVip(request, env);
      return json(v.active ? { ok: true, vip: true, label: v.label } : { ok: true, vip: false });
    }
    if (path.indexOf("/api/admin/") !== 0) return null;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

    switch (path) {
      case "/api/admin/setup/status": return handleSetupStatus(request, env);
      case "/api/admin/register/options": return handleRegisterOptions(request, env, url);
      case "/api/admin/register/verify": return handleRegisterVerify(request, env, url);
      case "/api/admin/login/options": return handleLoginOptions(request, env, url);
      case "/api/admin/login/verify": return handleLoginVerify(request, env, url);
      case "/api/admin/logout": return handleLogout(request, env);
      case "/api/admin/me": return handleMe(request, env);
      case "/api/admin/overview": return handleOverview(request, env, url);
      case "/api/admin/passkeys": return handlePasskeys(request, env, url);
      case "/api/admin/passkeys/delete": return handlePasskeyDelete(request, env, url);
      case "/api/admin/invites": return handleInvites(request, env, url);
      case "/api/admin/invites/revoke": return handleInviteRevoke(request, env, url);
      default: return json({ ok: false, error: "not_found" }, 404);
    }
  }

  /* ---------------- document flow (VIP claim + ad-free HTML) ---------------- */
  function applyVipCleanToHtml(html) {
    let out = String(html || "");
    out = out.replace(/<!--\s*vip:promo\s*-->[\s\S]*?<!--\s*\/vip:promo\s*-->/g, "");
    const script = '<script>document.documentElement.classList.add("vip-clean");</script>';
    const m = out.match(/<head[^>]*>/i);
    if (m) out = out.replace(m[0], m[0] + script);
    else out = script + out;
    return out;
  }

  function redirectTo(urlObj, extraHeaders) {
    const headers = new Headers(extraHeaders || {});
    headers.set("Location", urlObj.pathname + urlObj.search + urlObj.hash);
    headers.set("Cache-Control", "no-store");
    return new Response(null, { status: 302, headers });
  }

  async function handleDocument(request, env, url) {
    if (request.method !== "GET") return null;
    const kv = kvOf(env);
    if (!kv || !secretOf(env)) return null;
    const path = url.pathname;
    if (cfg.vipPages.indexOf(path) === -1) return null;
    const sc = siteContext(url);

    if (url.searchParams.has("vip")) {
      const token = url.searchParams.get("vip") || "";
      const clean = new URL(url.toString());
      clean.searchParams.delete("vip");
      clean.searchParams.delete("vip_msg");
      const now = Date.now();
      let inv = null;
      try { inv = await kv.get(KV_VIP + token, "json"); } catch (_) {}
      const reason = !inv ? "invalid"
        : inv.revoked ? "revoked"
        : (inv.expiresAt && Date.parse(inv.expiresAt) <= now) ? "expired"
        : null;
      if (reason) {
        clean.searchParams.set("vip_msg", reason);
        return redirectTo(clean);
      }
      const devices = Array.isArray(inv.devices) ? inv.devices : (inv.devices = []);
      const c = await readVipCookie(request, env);
      let dev = null;
      if (c && c.token === token) {
        for (let i = 0; i < devices.length; i++) {
          if (devices[i].id === c.devId) { dev = devices[i]; break; }
        }
      }
      if (!dev) {
        if (devices.length >= (inv.maxDevices || 1)) {
          clean.searchParams.set("vip_msg", "used");
          return redirectTo(clean);
        }
        const devId = randomHex(16);
        const nowIso = new Date(now).toISOString();
        dev = { id: devId, boundAt: nowIso, lastUsedAt: nowIso };
        devices.push(dev);
        inv.lastUsedAt = nowIso;
        if (!inv.token) inv.token = token;
        try {
          await kv.put(KV_VIP + token, JSON.stringify(inv));
        } catch (_) {
          clean.searchParams.set("vip_msg", "invalid");
          return redirectTo(clean);
        }
        const setCookie = await makeVipCookie(env, token, devId, inv.expiresAt || null, sc.local);
        return redirectTo(clean, { "Set-Cookie": setCookie });
      }
      await touchVipDaily(env, token, inv, dev);
      return redirectTo(clean);
    }

    const v = await resolveVip(request, env);
    if (!v.active) return null;
    let res;
    try {
      res = await env.ASSETS.fetch(new Request(url.origin + path, { method: "GET" }));
    } catch (_) {
      return null;
    }
    const ct = res.headers.get("Content-Type") || "";
    if (res.status !== 200 || ct.indexOf("text/html") === -1) return null;
    const html = await res.text();
    const out = applyVipCleanToHtml(html);
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.delete("etag");
    headers.delete("content-encoding");
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Cache-Control", "private, no-store");
    headers.set("Vary", "Cookie");
    headers.set("X-Content-Type-Options", "nosniff");
    await touchVipDaily(env, v.token, v.invite, v.dev);
    return new Response(out, { status: 200, headers });
  }

  return {
    config: cfg,
    handleApi,
    handleDocument,
    resolveVip,
    applyVipCleanToHtml,
    adminCookieName: ADMIN_COOKIE,
    vipCookieName: VIP_COOKIE
  };
}
