/**
 * free-ai-notify — Cloudflare Worker for https://buriburiyj.github.io/free-ai/
 *
 * 구독자 이메일을 KV(SUBS)에 저장하고, Resend로 환영 메일·일괄 알림을 발송한다.
 *
 * 엔드포인트
 *   GET  /health                         상태·Resend 키 설정 여부
 *   POST /subscribe                      {email, topics[], lang} → KV 저장 + (키 있으면) 환영 메일
 *   GET  /unsubscribe?email=&t=          수신 해지 (메일 하단 링크)
 *   POST /unsubscribe                    수신 해지 (원클릭 POST, 쿼리 email·t 사용)
 *   POST /notify  (관리자 토큰)          {subject, title, text|html, topics[]?, dryRun?} → 구독자 일괄 발송
 *   GET  /stats   (관리자 토큰)          구독자 수·설정 상태
 *
 * 바인딩·시크릿
 *   KV    SUBS                 구독자 저장소 (key: sub:<email>)
 *   Secret RESEND_API_KEY      없어도 구독 저장은 정상 동작 (welcome: "pending_no_key")
 *   Secret NOTIFY_ADMIN_TOKEN  /notify·/stats 보호용 (Authorization: Bearer 또는 x-admin-token)
 *   Var   RESEND_FROM          선택. 기본 "free-ai <onboarding@resend.dev>"
 *   Var   RESEND_REPLY_TO      선택. reply_to 주소
 */

const ALLOWED_ORIGINS = [
  "https://buriburiyj.github.io",
  "https://buriburiyejun.github.io"
];
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL_LEN = 254;
const TOPICS = ["changes", "daily", "deals"];
const RESEND_ENDPOINT = "https://api.resend.com/emails";
const RESEND_BATCH_ENDPOINT = "https://api.resend.com/emails/batch";
const SITE_URL = "https://buriburiyj.github.io/free-ai/";
const LR = "\r\n";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const allow = allowedOrigin(origin);
    const cors = corsHeaders(allow);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      switch (url.pathname) {
        case "/":
          return json({ ok: true, service: "free-ai-notify", endpoints: ["/health", "/subscribe", "/unsubscribe", "/notify", "/stats"] }, 200, cors);
        case "/health":
          return handleHealth(env, cors);
        case "/subscribe":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleSubscribe(request, env, cors);
        case "/unsubscribe":
          return await handleUnsubscribe(request, url, env, cors);
        case "/notify":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleNotify(request, env, cors);
        case "/stats":
          return await handleStats(request, env, cors);
        default:
          return json({ ok: false, error: "not_found" }, 404, cors);
      }
    } catch (e) {
      return json({ ok: false, error: "internal_error", detail: String((e && e.message) || e).slice(0, 240) }, 500, cors);
    }
  }
};

/* ------------------------------------------------------------------ helpers */

function allowedOrigin(origin) {
  if (!origin) return "";
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (LOCAL_ORIGIN_RE.test(origin)) return origin;
  return "";
}

function corsHeaders(allowOrigin) {
  const h = new Headers({
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Token",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  });
  if (allowOrigin) h.set("Access-Control-Allow-Origin", allowOrigin);
  return h;
}

function json(obj, status, extraHeaders) {
  const h = new Headers(extraHeaders || {});
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(obj), { status: status || 200, headers: h });
}

function htmlResponse(html, status, extraHeaders) {
  const h = new Headers(extraHeaders || {});
  h.set("Content-Type", "text/html; charset=utf-8");
  h.set("Cache-Control", "no-store");
  return new Response(html, { status: status || 200, headers: h });
}

function methodNotAllowed(cors) {
  return json({ ok: false, error: "method_not_allowed" }, 405, cors);
}

function normalizeEmail(v) {
  return String(v == null ? "" : v).trim().toLowerCase();
}

function validEmail(email) {
  return email.length >= 5 && email.length <= MAX_EMAIL_LEN && EMAIL_RE.test(email) && !/[\r\n]/.test(email);
}

function pickLang(v) {
  const s = String(v || "").toLowerCase();
  if (s.indexOf("ko") === 0) return "ko";
  if (s.indexOf("ja") === 0) return "ja";
  return "en";
}

function pickTopics(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const t = String(x || "").trim().toLowerCase();
    if (TOPICS.includes(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

function constantTimeEqual(a, b) {
  const A = String(a || "");
  const B = String(b || "");
  let diff = A.length ^ B.length;
  const n = Math.max(A.length, B.length);
  for (let i = 0; i < n; i++) {
    diff |= (A.charCodeAt(i) || 0) ^ (B.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function adminAuthorized(request, env) {
  const expected = env.NOTIFY_ADMIN_TOKEN || "";
  if (!expected) return { ok: false, reason: "admin_token_not_configured" };
  const auth = request.headers.get("Authorization") || "";
  let given = "";
  if (/^Bearer\s+/i.test(auth)) given = auth.replace(/^Bearer\s+/i, "").trim();
  else given = (request.headers.get("x-admin-token") || "").trim();
  if (!given || !constantTimeEqual(given, expected)) return { ok: false, reason: "unauthorized" };
  return { ok: true };
}

function escHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function textToHtml(text) {
  const blocks = String(text || "").replace(/\r\n/g, "\n").split(/\n{2,}/);
  return blocks.map((b) => "<p style=\"margin:0 0 12px;line-height:1.6\">" + escHtml(b).replace(/\n/g, "<br>") + "</p>").join("");
}

function unsubUrlFor(env, request, email, token) {
  const base = env.WORKER_BASE_URL || new URL(request.url).origin;
  return base + "/unsubscribe?email=" + encodeURIComponent(email) + "&t=" + encodeURIComponent(token || "");
}

/* ------------------------------------------------------------ Resend sending */

async function sendViaResend(env, payload) {
  if (!env.RESEND_API_KEY) return { ok: false, skipped: true, status: 0, error: "resend_not_configured" };
  const from = env.RESEND_FROM || "free-ai <onboarding@resend.dev>";
  const body = Object.assign({ from }, payload);
  if (env.RESEND_REPLY_TO && !body.reply_to) body.reply_to = env.RESEND_REPLY_TO;
  try {
    const r = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const raw = await r.text();
    let data = null;
    try { data = JSON.parse(raw); } catch (_) {}
    return {
      ok: r.ok,
      status: r.status,
      id: data && data.id ? data.id : null,
      error: r.ok ? null : String((data && (data.message || data.error || data.name)) || raw.slice(0, 200))
    };
  } catch (e) {
    return { ok: false, status: 0, error: String((e && e.message) || e).slice(0, 200) };
  }
}

async function sendBatchViaResend(env, payloads) {
  if (!env.RESEND_API_KEY) return { ok: false, skipped: true, status: 0, error: "resend_not_configured" };
  const from = env.RESEND_FROM || "free-ai <onboarding@resend.dev>";
  const body = payloads.map((p) => {
    const o = Object.assign({ from }, p);
    if (env.RESEND_REPLY_TO && !o.reply_to) o.reply_to = env.RESEND_REPLY_TO;
    return o;
  });
  try {
    const r = await fetch(RESEND_BATCH_ENDPOINT, {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const raw = await r.text();
    let data = null;
    try { data = JSON.parse(raw); } catch (_) {}
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : null);
    return {
      ok: r.ok,
      status: r.status,
      ids: list ? list.map((x) => x && x.id).filter(Boolean) : [],
      error: r.ok ? null : String((data && (data.message || data.error || data.name)) || raw.slice(0, 200))
    };
  } catch (e) {
    return { ok: false, status: 0, error: String((e && e.message) || e).slice(0, 200) };
  }
}

/* --------------------------------------------------------------- mail bodies */

const WELCOME = {
  ko: {
    subject: "free-ai 알림 구독이 완료되었습니다",
    title: "구독이 완료되었습니다",
    lines: [
      "free-ai의 무료 AI API 실시간 프로브 알림을 받게 되었습니다.",
      "무료 모델이 추가되거나 중단될 때, 그리고 새 0원 혜택이 확인될 때 선택하신 유형의 요약 메일을 보내 드립니다.",
      "언제든 메일 하단의 수신 해지 링크로 구독을 끝낼 수 있습니다."
    ],
    cta: "free-ai 열기",
    footer: "이 메일은 free-ai 구독 신청 시 한 번만 발송되는 환영 메일입니다.",
    unsub: "수신 해지"
  },
  en: {
    subject: "You're subscribed to free-ai alerts",
    title: "Subscription confirmed",
    lines: [
      "You'll now receive free-ai live probe alerts for free AI APIs.",
      "We'll email you the alert types you selected when free models are added or retired, and when new $0 offers are confirmed.",
      "You can unsubscribe at any time using the link at the bottom of any email."
    ],
    cta: "Open free-ai",
    footer: "This is a one-time welcome email sent when you subscribe to free-ai.",
    unsub: "Unsubscribe"
  },
  ja: {
    subject: "free-ai アラートの購読が完了しました",
    title: "購読が完了しました",
    lines: [
      "free-ai の無料 AI API ライブプローブ通知を受け取るようになりました。",
      "無料モデルの追加・終了、新しい 0 円特典が確認されたときに、選択した種類のメールをお送りします。",
      "配信停止は、メール下部のリンクからいつでも行えます。"
    ],
    cta: "free-ai を開く",
    footer: "このメールは free-ai の購読登録時に一度だけ送信されるウェルカムメールです。",
    unsub: "配信停止"
  }
};

function buildWelcome(lang, email, unsubUrl) {
  const w = WELCOME[lang] || WELCOME.en;
  const html = [
    "<div style=\"font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;max-width:560px;margin:0 auto;padding:24px 20px;color:#17191e;background:#ffffff\">",
    "<div style=\"font-size:13px;color:#6c7380;font-weight:600;letter-spacing:.02em\">free-ai</div>",
    "<h1 style=\"font-size:20px;margin:8px 0 16px;letter-spacing:-.01em\">" + escHtml(w.title) + "</h1>",
    w.lines.map((l) => "<p style=\"margin:0 0 12px;font-size:14px;line-height:1.65;color:#333a46\">" + escHtml(l) + "</p>").join(""),
    "<p style=\"margin:20px 0 24px\"><a href=\"" + SITE_URL + "\" style=\"display:inline-block;background:#1b1e24;color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;padding:10px 16px;border-radius:6px\">" + escHtml(w.cta) + "</a></p>",
    "<hr style=\"border:none;border-top:1px solid #e4e5e1;margin:20px 0 12px\">",
    "<p style=\"margin:0 0 6px;font-size:11.5px;line-height:1.6;color:#939aa6\">" + escHtml(w.footer) + "</p>",
    "<p style=\"margin:0;font-size:11.5px;line-height:1.6;color:#939aa6\"><a href=\"" + escHtml(unsubUrl) + "\" style=\"color:#6c7380\">" + escHtml(w.unsub) + "</a></p>",
    "</div>"
  ].join("");
  const text = [w.title, "", ...w.lines, "", SITE_URL, "", w.footer, w.unsub + ": " + unsubUrl].join("\n");
  return { subject: w.subject, html, text };
}

/* ---------------------------------------------------------------- handlers */

function handleHealth(env, cors) {
  return json({
    ok: true,
    service: "free-ai-notify",
    resend_configured: !!env.RESEND_API_KEY,
    admin_token_configured: !!env.NOTIFY_ADMIN_TOKEN,
    time: new Date().toISOString()
  }, 200, cors);
}

async function handleSubscribe(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  const raw = await request.text();
  if (raw.length > 4096) return json({ ok: false, error: "payload_too_large" }, 413, cors);
  let body = null;
  try { body = JSON.parse(raw || "{}"); } catch (_) { return json({ ok: false, error: "invalid_json" }, 400, cors); }
  if (!body || typeof body !== "object") return json({ ok: false, error: "invalid_json" }, 400, cors);

  const email = normalizeEmail(body.email);
  if (!validEmail(email)) return json({ ok: false, error: "invalid_email" }, 400, cors);

  const topics = pickTopics(body.topics);
  if (topics.length === 0) return json({ ok: false, error: "invalid_topics" }, 400, cors);

  const lang = pickLang(body.lang || request.headers.get("Accept-Language"));
  const key = "sub:" + email;
  const now = new Date().toISOString();

  let existing = null;
  try { existing = await env.SUBS.get(key, "json"); } catch (_) {}

  const record = existing && typeof existing === "object" ? Object.assign({}, existing) : {
    email,
    createdAt: now,
    unsubToken: crypto.randomUUID().replace(/-/g, "")
  };
  record.email = email;
  record.topics = topics;
  record.lang = lang;
  record.updatedAt = now;
  record.source = "free-ai";

  let welcome = "already";
  let welcomeError = null;
  if (!existing) {
    if (env.RESEND_API_KEY) {
      const unsubUrl = unsubUrlFor(env, request, email, record.unsubToken);
      const mail = buildWelcome(lang, email, unsubUrl);
      const send = await sendViaResend(env, {
        to: [email],
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: {
          "List-Unsubscribe": "<" + unsubUrl + ">",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        }
      });
      welcome = send.ok ? "sent" : "failed";
      record.welcome = welcome;
      record.welcomeAt = now;
      if (send.ok) record.welcomeId = send.id || null;
      else {
        welcomeError = send.error || ("HTTP " + send.status);
        record.welcomeError = welcomeError.slice(0, 300);
      }
    } else {
      welcome = "pending_no_key";
      record.welcome = welcome;
    }
  }

  await env.SUBS.put(key, JSON.stringify(record));

  const out = {
    ok: true,
    subscribed: true,
    email,
    topics,
    lang,
    welcome,
    resend_configured: !!env.RESEND_API_KEY,
    updated: !!existing
  };
  if (welcomeError) out.welcome_error = welcomeError.slice(0, 300);
  return json(out, 200, cors);
}

function unsubPage(lang, ok, email) {
  const T = {
    ko: { title: ok ? "수신 해지 완료" : "해지 링크가 올바르지 않습니다", ok: ok ? email + " 주소의 알림 구독을 해지했습니다." : "이미 해지되었거나 링크가 만료되었습니다.", back: "free-ai로 돌아가기" },
    en: { title: ok ? "Unsubscribed" : "Invalid unsubscribe link", ok: ok ? "Alerts for " + email + " have been removed." : "This link is invalid or the address is already unsubscribed.", back: "Back to free-ai" },
    ja: { title: ok ? "配信停止が完了しました" : "無効な配信停止リンクです", ok: ok ? email + " のアラート購読を解除しました。" : "すでに解除済みか、リンクが無効です。", back: "free-ai に戻る" }
  };
  const t = T[lang] || T.en;
  return "<!DOCTYPE html><html lang=\"" + lang + "\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" +
    escHtml(t.title) + "</title></head><body style=\"margin:0;background:#f7f7f5;color:#17191e;font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo',sans-serif\">" +
    "<div style=\"max-width:520px;margin:0 auto;padding:48px 20px\"><div style=\"background:#ffffff;border:1px solid #e4e5e1;border-radius:8px;padding:22px\">" +
    "<div style=\"font-size:12px;color:#6c7380;font-weight:600\">free-ai</div>" +
    "<h1 style=\"font-size:18px;margin:8px 0 10px\">" + escHtml(t.title) + "</h1>" +
    "<p style=\"font-size:14px;line-height:1.6;color:#4b5261;margin:0 0 18px\">" + escHtml(t.ok) + "</p>" +
    "<a href=\"" + SITE_URL + "\" style=\"font-size:13px;color:#1d55d8\">" + escHtml(t.back) + "</a>" +
    "</div></div></body></html>";
}

async function handleUnsubscribe(request, url, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (request.method !== "GET" && request.method !== "POST") return methodNotAllowed(cors);
  const email = normalizeEmail(url.searchParams.get("email"));
  const token = String(url.searchParams.get("t") || "").trim();
  if (!validEmail(email) || !token) {
    return htmlResponse(unsubPage("ko", false, ""), 400, cors);
  }
  const key = "sub:" + email;
  let record = null;
  try { record = await env.SUBS.get(key, "json"); } catch (_) {}
  if (!record || !record.unsubToken || !constantTimeEqual(token, record.unsubToken)) {
    return htmlResponse(unsubPage((record && record.lang) || "ko", false, email), 404, cors);
  }
  await env.SUBS.delete(key);
  return htmlResponse(unsubPage(record.lang || "ko", true, email), 200, cors);
}

async function listAllSubscribers(env) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const res = await env.SUBS.list({ prefix: "sub:", limit: 1000, cursor: cursor || undefined });
    for (const k of res.keys) out.push(k.name);
    if (res.list_complete || !res.cursor) break;
    cursor = res.cursor;
  }
  const rows = [];
  for (const name of out) {
    const rec = await env.SUBS.get(name, "json");
    if (rec && rec.email) rows.push(rec);
  }
  return rows;
}

async function handleStats(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  const auth = adminAuthorized(request, env);
  if (!auth.ok) return json({ ok: false, error: auth.reason }, auth.reason === "unauthorized" ? 401 : 503, cors);
  const rows = await listAllSubscribers(env);
  const byTopic = {};
  for (const t of TOPICS) byTopic[t] = 0;
  for (const r of rows) for (const t of (r.topics || [])) if (byTopic[t] != null) byTopic[t]++;
  return json({
    ok: true,
    subscribers: rows.length,
    by_topic: byTopic,
    resend_configured: !!env.RESEND_API_KEY,
    welcome_sent: rows.filter((r) => r.welcome === "sent").length,
    welcome_pending: rows.filter((r) => r.welcome === "pending_no_key").length
  }, 200, cors);
}

async function handleNotify(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  const auth = adminAuthorized(request, env);
  if (!auth.ok) return json({ ok: false, error: auth.reason }, auth.reason === "unauthorized" ? 401 : 503, cors);

  const raw = await request.text();
  if (raw.length > 131072) return json({ ok: false, error: "payload_too_large" }, 413, cors);
  let body = null;
  try { body = JSON.parse(raw || "{}"); } catch (_) { return json({ ok: false, error: "invalid_json" }, 400, cors); }
  if (!body || typeof body !== "object") return json({ ok: false, error: "invalid_json" }, 400, cors);

  const subject = String(body.subject || "").trim();
  if (!subject || subject.length > 200) return json({ ok: false, error: "invalid_subject" }, 400, cors);
  const title = String(body.title || subject).trim().slice(0, 200);
  const text = String(body.text || body.body || "").slice(0, 20000);
  const htmlInput = String(body.html || "").slice(0, 60000);
  if (!text && !htmlInput) return json({ ok: false, error: "empty_body" }, 400, cors);
  const filterTopics = pickTopics(body.topics);
  const dryRun = !!body.dryRun;

  const subs = await listAllSubscribers(env);
  const matched = subs.filter((r) => {
    if (!filterTopics.length) return true;
    const ts = Array.isArray(r.topics) ? r.topics : [];
    return filterTopics.some((t) => ts.includes(t));
  });

  if (dryRun) {
    return json({
      ok: true,
      dryRun: true,
      total_subscribers: subs.length,
      matched: matched.length,
      topics_filter: filterTopics,
      resend_configured: !!env.RESEND_API_KEY
    }, 200, cors);
  }
  if (!env.RESEND_API_KEY) {
    return json({ ok: false, error: "resend_not_configured", total_subscribers: subs.length, matched: matched.length }, 503, cors);
  }

  const contentHtml = htmlInput || textToHtml(text);
  const origin = new URL(request.url).origin;

  const payloads = matched.map((r) => {
    const unsub = origin + "/unsubscribe?email=" + encodeURIComponent(r.email) + "&t=" + encodeURIComponent(r.unsubToken || "");
    const footer = "<p style=\"margin:18px 0 0;font-size:11px;color:#939aa6\">free-ai · <a href=\"" + escHtml(SITE_URL) + "\" style=\"color:#6c7380\">buriburiyj.github.io/free-ai</a> · <a href=\"" + escHtml(unsub) + "\" style=\"color:#6c7380\">unsubscribe</a></p>";
    const html = "<div style=\"font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;max-width:560px;margin:0 auto;padding:22px 20px;color:#17191e;background:#ffffff\">" +
      "<div style=\"font-size:12px;color:#6c7380;font-weight:600;letter-spacing:.02em\">free-ai</div>" +
      "<h1 style=\"font-size:19px;margin:8px 0 14px;letter-spacing:-.01em\">" + escHtml(title) + "</h1>" +
      contentHtml + footer + "</div>";
    return {
      to: [r.email],
      subject,
      html,
      headers: {
        "List-Unsubscribe": "<" + unsub + ">",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
      }
    };
  });

  let sent = 0;
  let failed = 0;
  const failures = [];
  const CHUNK = 100;
  for (let i = 0; i < payloads.length; i += CHUNK) {
    const chunk = payloads.slice(i, i + CHUNK);
    const batch = await sendBatchViaResend(env, chunk);
    if (batch.ok) {
      sent += chunk.length;
      continue;
    }
    /* 배너 실패 시 개별 발송으로 폴백 */
    for (const p of chunk) {
      const one = await sendViaResend(env, p);
      if (one.ok) sent++;
      else {
        failed++;
        if (failures.length < 5) failures.push({ to: p.to[0], status: one.status, error: one.error });
      }
    }
  }

  return json({
    ok: failed === 0,
    sent,
    failed,
    matched: matched.length,
    total_subscribers: subs.length,
    failures
  }, 200, cors);
}
