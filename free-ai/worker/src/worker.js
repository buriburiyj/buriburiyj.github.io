/**
 * free-ai-notify — Cloudflare Worker for https://buriburiyj.github.io/free-ai/
 *
 * 구독자 이메일을 KV(SUBS)에 저장하고, Resend로 환영 메일·일괄 알림을 발송한다.
 *
 * 엔드포인트
 *   GET  /health                         상태·Resend 키 설정 여부
 *   POST /subscribe  · /api/subscribe    {email, topics[], lang} → KV 저장 + (키 있으면) 환영 메일
 *   POST /sponsor-inquiry · /api/sponsor-inquiry  {company, email, area, message, lang} → KV(sponsor:<id>) 저장 + 담당자 메일 알림
 *   GET  /unsubscribe?email=&t=          수신 해지 (메일 하단 링크)
 *   POST /unsubscribe                    수신 해지 (원클릭 POST, 쿼리 email·t 사용)
 *   POST /notify  (관리자 토큰)          {subject, title, text|html, topics[]?, dryRun?} → 구독자 일괄 발송
 *   GET  /stats   (관리자 토큰)          구독자 수·설정 상태
 *
 *   POST /auth/signup                    {email, password} → PBKDF2 해시 저장 + 세션 토큰
 *   POST /auth/login                     {email, password} → 세션 토큰
 *   GET  /auth/me      (Bearer)          내 계정·동기화 상태
 *   PUT  /user/state   (Bearer)          {state} 저장 (API 키는 저장하지 않음)
 *   GET  /auth/google/start              Google OAuth 시작 → accounts.google.com
 *   GET  /auth/google/callback           Google OAuth 콜백 → 사이트로 토큰 전달
 *   GET  /auth/github/start              GitHub OAuth 시작 → github.com/login/oauth/authorize
 *   GET  /auth/github/callback           GitHub OAuth 콜백 → 사이트로 토큰 전달
 *   GET  /auth/kakao/start               Kakao OAuth 시작 → kauth.kakao.com/oauth/authorize
 *   GET  /auth/kakao/callback            Kakao OAuth 콜백 → 사이트로 토큰 전달
 *   GET  /auth/naver/start               Naver OAuth 시작 → nid.naver.com/oauth2.0/authorize
 *   GET  /auth/naver/callback            Naver OAuth 콜백 → 사이트로 토큰 전달
 *
 *   테스트 결제(샌드박스 · 실제 청구 없음)
 *   POST /billing/prepare   (Bearer)     {plan, returnUrl} → 주문 생성(KV order:<orderId>, pending)
 *   GET  /billing/checkout               주문 확인 + 샌드박스 테스트 결제창(HTML)
 *   POST /billing/sandbox/authorize      샌드박스 결제 인증 → successUrl로 리다이렉트(paymentKey·orderId·amount)
 *   POST /billing/confirm   (Bearer)     {paymentKey, orderId, amount} → 금액 대조 후 토스 승인 API(키 설정 시) 또는 샌드박스 승인 → 플랜 자동 업그레이드 + billingHistory 저장
 *   GET  /billing/history   (Bearer)     내 테스트 결제 내역
 *
 * 바인딩·시크릿
 *   KV    SUBS                 구독자 저장소 (key: sub:<email>, user:<email>, oauth_state:<state>)
 *   Secret RESEND_API_KEY      없어도 구독 저장은 정상 동작 (welcome: "pending_no_key")
 *   Secret NOTIFY_ADMIN_TOKEN  /notify·/stats 보호용 (Authorization: Bearer 또는 x-admin-token)
 *   Secret AUTH_SECRET         세션 토큰 HMAC-SHA256 서명 키 (미설정 시 인증 엔드포인트 503)
 *   Secret GOOGLE_CLIENT_ID    Google OAuth 2.0 클라이언트 ID (선택)
 *   Secret GOOGLE_CLIENT_SECRET Google OAuth 2.0 클라이언트 시크릿 (선택)
 *   Var   GOOGLE_REDIRECT_URI  선택. 기본 <worker origin>/auth/google/callback
 *   Secret GITHUB_CLIENT_ID    GitHub OAuth App 클라이언트 ID (선택)
 *   Secret GITHUB_CLIENT_SECRET GitHub OAuth App 클라이언트 시크릿 (선택)
 *   Var   GITHUB_REDIRECT_URI  선택. 기본 <worker origin>/auth/github/callback
 *   Secret KAKAO_CLIENT_ID     Kakao REST API 키 (JavaScript 키 아님, 선택)
 *   Secret KAKAO_CLIENT_SECRET 카카오 로그인 Client Secret (콘솔에서 활성화한 경우만, 선택)
 *   Var   KAKAO_REDIRECT_URI   선택. 기본 <worker origin>/auth/kakao/callback
 *   Secret NAVER_CLIENT_ID     Naver 로그인 Client ID (선택)
 *   Secret NAVER_CLIENT_SECRET Naver 로그인 Client Secret (선택)
 *   Var   NAVER_REDIRECT_URI   선택. 기본 <worker origin>/auth/naver/callback
 *   Var   RESEND_FROM          선택. 기본 "free-ai <onboarding@resend.dev>"
 *   Var   RESEND_REPLY_TO      선택. reply_to 주소
 *   Secret TOSS_CLIENT_KEY     토스페이먼츠 테스트 클라이언트 키(test_ck_…, 선택). TOSS_SECRET_KEY와 세트로 설정하면 공식 테스트 결제창 사용
 *   Secret TOSS_SECRET_KEY     토스페이먼츠 테스트 시크릿 키(test_sk_…, 선택). 미설정 시 Worker 내장 샌드박스 결제 흐름
 */

const ALLOWED_ORIGINS = [
  "https://yjun-free-ai.pages.dev",
  "https://buriburiyj.github.io",
  "https://buriburiyejun.github.io"
];
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL_LEN = 254;
const TOPICS = ["changes", "daily", "deals"];
const RESEND_ENDPOINT = "https://api.resend.com/emails";
const RESEND_BATCH_ENDPOINT = "https://api.resend.com/emails/batch";
const SITE_URL = "https://yjun-free-ai.pages.dev/";
const SPONSOR_INBOX = "yjunclaude@gmail.com";
const SPONSOR_AREAS = ["top_slot", "plan_partner", "other"];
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
          return json({ ok: true, service: "free-ai-notify", endpoints: ["/health", "/subscribe", "/sponsor-inquiry", "/unsubscribe", "/notify", "/stats", "/auth/signup", "/auth/login", "/auth/me", "/user/state", "/user/plan", "/billing/prepare", "/billing/checkout", "/billing/sandbox/authorize", "/billing/confirm", "/billing/history", "/auth/google/start", "/auth/google/callback", "/auth/github/start", "/auth/github/callback", "/auth/kakao/start", "/auth/kakao/callback", "/auth/naver/start", "/auth/naver/callback"] }, 200, cors);
        case "/health":
          return handleHealth(env, cors);
        case "/subscribe":
        case "/api/subscribe":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleSubscribe(request, env, cors);
        case "/sponsor-inquiry":
        case "/api/sponsor-inquiry":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleSponsorInquiry(request, env, cors);
        case "/unsubscribe":
          return await handleUnsubscribe(request, url, env, cors);
        case "/notify":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleNotify(request, env, cors);
        case "/stats":
          return await handleStats(request, env, cors);
        case "/auth/signup":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleSignup(request, env, cors);
        case "/auth/login":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleLogin(request, env, cors);
        case "/auth/me":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleAuthMe(request, env, cors);
        case "/user/state":
          if (request.method !== "PUT" && request.method !== "POST") return methodNotAllowed(cors);
          return await handlePutState(request, env, cors);
        case "/user/plan":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleSetPlan(request, env, cors);
        case "/billing/prepare":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleBillingPrepare(request, env, cors);
        case "/billing/checkout":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleBillingCheckout(request, url, env);
        case "/billing/sandbox/authorize":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleSandboxAuthorize(request, env);
        case "/billing/confirm":
          if (request.method !== "POST") return methodNotAllowed(cors);
          return await handleBillingConfirm(request, env, cors);
        case "/billing/history":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleBillingHistory(request, env, cors);
        case "/auth/google/start":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleGoogleStart(request, url, env, cors);
        case "/auth/google/callback":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleGoogleCallback(request, url, env);
        case "/auth/github/start":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleGithubStart(request, url, env, cors);
        case "/auth/github/callback":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleGithubCallback(request, url, env);
        case "/auth/kakao/start":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleKakaoStart(request, url, env, cors);
        case "/auth/kakao/callback":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleKakaoCallback(request, url, env);
        case "/auth/naver/start":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleNaverStart(request, url, env, cors);
        case "/auth/naver/callback":
          if (request.method !== "GET") return methodNotAllowed(cors);
          return await handleNaverCallback(request, url, env);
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
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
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
    auth_configured: !!env.AUTH_SECRET,
    google_configured: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    github_configured: !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
    kakao_configured: !!(env.KAKAO_CLIENT_ID && env.AUTH_SECRET),
    naver_configured: !!(env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET && env.AUTH_SECRET),
    toss_configured: tossConfigured(env),
    toss_client_key: tossConfigured(env) ? env.TOSS_CLIENT_KEY : null,
    billing_mode: tossConfigured(env) ? "toss_test" : "sandbox",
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

/* 스폰서·제휴 문의: KV(sponsor:<id>) 저장 + Resend 키가 있으면 담당자 메일로 알림 */
async function handleSponsorInquiry(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  const parsed = await readJsonBody(request, 8192);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400, cors);
  const body = parsed.body;

  /* 허니팟: 채워져 있으면 저장·발송 없이 성공으로 응답 */
  if (String(body.website || "").trim()) return json({ ok: true, id: null, stored: false, notified: false }, 200, cors);

  const company = String(body.company == null ? "" : body.company).trim();
  if (company.length < 1 || company.length > 120 || /[\r\n]/.test(company)) return json({ ok: false, error: "invalid_company" }, 400, cors);
  const email = normalizeEmail(body.email);
  if (!validEmail(email)) return json({ ok: false, error: "invalid_email" }, 400, cors);
  const area = String(body.area || "other").trim().toLowerCase();
  if (!SPONSOR_AREAS.includes(area)) return json({ ok: false, error: "invalid_area" }, 400, cors);
  const message = String(body.message == null ? "" : body.message).trim();
  if (message.length < 1 || message.length > 2000) return json({ ok: false, error: "invalid_message" }, 400, cors);
  const lang = pickLang(body.lang || request.headers.get("Accept-Language"));

  const now = new Date().toISOString();
  const id = "sp_" + Date.now().toString(36) + "_" + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const record = {
    id,
    company,
    email,
    area,
    message,
    lang,
    createdAt: now,
    source: "free-ai",
    userAgent: String(request.headers.get("User-Agent") || "").slice(0, 200)
  };
  await env.SUBS.put("sponsor:" + id, JSON.stringify(record));

  let notified = false;
  let notifiedTo = null;
  let notifyError = null;
  if (env.RESEND_API_KEY) {
    const text = [
      "[free-ai 스폰서·광고 문의]",
      "",
      "기업/서비스: " + company,
      "담당자 이메일: " + email,
      "희망 영역: " + area,
      "언어: " + lang,
      "접수 시각: " + now,
      "문의 ID: " + id,
      "",
      "메시지:",
      message
    ].join("\n");
    const payload = { subject: "[free-ai 스폰서 문의] " + company, text, reply_to: email };
    const send = await sendViaResend(env, Object.assign({ to: [SPONSOR_INBOX] }, payload));
    if (send.ok) {
      notified = true;
      notifiedTo = SPONSOR_INBOX;
    } else {
      notifyError = String(send.error || ("HTTP " + send.status)).slice(0, 200);
      /* Resend 테스트 모드에서는 계정 소유자 주소로만 발송 가능 — 대체 수신 주소(SPONSOR_NOTIFY_TO)가 있으면 그 주소로 다시 시도 */
      const fallbackTo = String(env.SPONSOR_NOTIFY_TO || "").trim();
      if (fallbackTo && fallbackTo !== SPONSOR_INBOX) {
        const send2 = await sendViaResend(env, Object.assign({ to: [fallbackTo] }, payload));
        if (send2.ok) {
          notified = true;
          notifiedTo = fallbackTo;
          notifyError = null;
        } else {
          notifyError = String(send2.error || ("HTTP " + send2.status)).slice(0, 200);
        }
      }
    }
  } else {
    notifyError = "resend_not_configured";
  }

  const out = { ok: true, id, stored: true, notified, inbox: SPONSOR_INBOX };
  if (notifiedTo) out.notified_to = notifiedTo;
  if (notifyError) out.notify_error = notifyError;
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
  let sponsorCount = 0;
  try {
    const sp = await env.SUBS.list({ prefix: "sponsor:", limit: 1000 });
    sponsorCount = (sp.keys || []).length;
  } catch (_) {}
  return json({
    ok: true,
    subscribers: rows.length,
    by_topic: byTopic,
    sponsor_inquiries: sponsorCount,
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

/* ================================================================== auth
 * 이메일+비밀번호(PBKDF2-SHA256) 및 Google OAuth, HMAC-SHA256 세션 토큰,
 * 사용자 상태 동기화. 외부 AI API 키 평문은 절대 저장하지 않는다.
 */

const AUTH_ITER = 100000;
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; /* 30일 */
const STATE_MAX_BYTES = 16384;
const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_TOKENINFO_ENDPOINT = "https://oauth2.googleapis.com/tokeninfo";

const enc = new TextEncoder();
const dec = new TextDecoder();

function bytesToHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function b64urlEncode(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlEncodeText(str) {
  return b64urlEncode(enc.encode(str));
}

function b64urlDecodeText(str) {
  let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  s += "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return dec.decode(bytes);
}

function randomHex(nBytes) {
  const b = new Uint8Array(nBytes);
  crypto.getRandomValues(b);
  return bytesToHex(b);
}

async function pbkdf2Hex(password, saltHex, iterations) {
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: hexToBytes(saltHex), iterations: iterations || AUTH_ITER, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

async function hmacSign(data, secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return b64urlEncode(new Uint8Array(sig));
}

async function issueSessionToken(env, email, pv) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlEncodeText(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64urlEncodeText(JSON.stringify({ sub: email, iat: now, exp: now + SESSION_TTL_SEC, pv: pv || 1 }));
  const body = header + "." + payload;
  const sig = await hmacSign(body, env.AUTH_SECRET);
  return {
    token: body + "." + sig,
    expiresAt: new Date((now + SESSION_TTL_SEC) * 1000).toISOString()
  };
}

async function verifySessionToken(env, token) {
  if (!token || !env.AUTH_SECRET) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const expected = await hmacSign(parts[0] + "." + parts[1], env.AUTH_SECRET);
  if (!constantTimeEqual(parts[2], expected)) return null;
  let payload = null;
  try { payload = JSON.parse(b64urlDecodeText(parts[1])); } catch (_) { return null; }
  if (!payload || !payload.sub) return null;
  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < now) return null;
  const user = await env.SUBS.get("user:" + payload.sub, "json");
  if (!user || !user.email) return null;
  if ((user.pv || 1) !== (payload.pv || 1)) return null;
  return { email: user.email, user, payload };
}

function bearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (!/^Bearer\s+/i.test(auth)) return "";
  return auth.replace(/^Bearer\s+/i, "").trim();
}

function authUnavailable(env, cors) {
  return json({ ok: false, error: "auth_not_configured" }, 503, cors);
}

async function readJsonBody(request, maxBytes) {
  const raw = await request.text();
  if (raw.length > (maxBytes || 8192)) return { error: "payload_too_large" };
  try {
    const body = JSON.parse(raw || "{}");
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid_json" };
    return { body };
  } catch (_) {
    return { error: "invalid_json" };
  }
}

/* 구독 플랜 구조 (결제 연동 전 단계 — 실제 청구 없이 구조·테스트 전환만 제공) */
const PLAN_DEFS = {
  free: {
    id: "free",
    label: "FREE",
    limits: { fallbackMax: 2, arenaMax: 2, alertTopics: 1, resendAlerts: false, monthlyReport: false, priorityAlerts: false, teamSlots: false }
  },
  plus: {
    id: "plus",
    label: "PLUS",
    limits: { fallbackMax: null, arenaMax: 4, alertTopics: 3, resendAlerts: true, monthlyReport: true, priorityAlerts: false, teamSlots: false }
  },
  pro: {
    id: "pro",
    label: "PRO",
    limits: { fallbackMax: null, arenaMax: 4, alertTopics: 3, resendAlerts: true, monthlyReport: true, priorityAlerts: true, teamSlots: true }
  }
};
const PLAN_IDS = ["free", "plus", "pro"];

function planOf(user, env) {
  const id = user && PLAN_IDS.includes(user.plan) ? user.plan : "free";
  const def = PLAN_DEFS[id];
  return {
    id,
    label: def.label,
    updatedAt: (user && user.planUpdatedAt) || null,
    /* 샌드박스 테스트 결제 — 실제 청구 없음. 토스 테스트 키가 설정되면 toss_test */
    billing: tossConfigured(env) ? "toss_test" : "sandbox_test",
    limits: def.limits
  };
}

function publicUser(user, env) {
  const provider = user.provider || (user.hash ? "password" : (user.googleSub ? "google" : (user.githubSub ? "github" : (user.kakaoSub ? "kakao" : (user.naverSub ? "naver" : "password")))));
  const plan = planOf(user, env);
  return {
    email: user.email,
    provider,
    createdAt: user.createdAt || null,
    stateUpdatedAt: user.stateUpdatedAt || null,
    has_password: !!user.hash,
    google_linked: !!user.googleSub,
    github_linked: !!user.githubSub,
    github_login: user.githubLogin || null,
    kakao_linked: !!user.kakaoSub,
    kakao_nickname: user.kakaoNickname || null,
    naver_linked: !!user.naverSub,
    naver_nickname: user.naverNickname || null,
    plan: plan.id,
    planLabel: plan.label,
    planUpdatedAt: plan.updatedAt,
    planBilling: plan.billing,
    limits: plan.limits
  };
}

function sanitizeState(input) {
  if (input == null) return { ok: true, state: {} };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "invalid_state" };
  const out = {};
  if (Array.isArray(input.picked)) {
    /* 플랜별 상한은 클라이언트에서 적용, 서버는 저장 크기 보호용 상한만 둔다 */
    out.picked = input.picked.slice(0, 16).map((x) => ({
      p: String((x && x.p) || "").slice(0, 40),
      id: String((x && x.id) || "").slice(0, 120)
    })).filter((x) => x.p && x.id);
  }
  if (typeof input.lang === "string" && ["ko", "en", "ja"].includes(input.lang)) out.lang = input.lang;
  if (input.theme === "light" || input.theme === "dark") out.theme = input.theme;
  if (typeof input.freeOnly === "boolean") out.freeOnly = input.freeOnly;
  if (input.arena && typeof input.arena === "object" && !Array.isArray(input.arena)) {
    const a = input.arena;
    if (Array.isArray(a.slots)) {
      out.arena = {
        count: [2, 3, 4].includes(Number(a.count)) ? Number(a.count) : 3,
        slots: a.slots.slice(0, 4).map((s) => ({
          p: String((s && s.p) || "").slice(0, 40),
          id: String((s && s.id) || "").slice(0, 120)
        })).filter((s) => s.p || s.id)
      };
    }
  }
  if (input.calc && typeof input.calc === "object" && !Array.isArray(input.calc)) {
    const c = input.calc;
    const num = (v, lo, hi, d) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
    };
    out.calc = {
      req: num(c.req, 1, 20000, 200),
      inTok: num(c.inTok, 10, 32000, 500),
      outTok: num(c.outTok, 10, 32000, 300),
      plan: String(c.plan || "gpt-4o").slice(0, 40)
    };
  }
  if (typeof input.subEmail === "string") {
    const em = normalizeEmail(input.subEmail).slice(0, MAX_EMAIL_LEN);
    if (validEmail(em) || em === "") out.subEmail = em;
  }
  if (Array.isArray(input.subTopics)) out.subTopics = pickTopics(input.subTopics);
  /* 알 수 없는 키(특히 API 키로 보이는 값)는 버린다 */
  const size = enc.encode(JSON.stringify(out)).length;
  if (size > STATE_MAX_BYTES) return { ok: false, error: "state_too_large" };
  return { ok: true, state: out };
}

async function handleSignup(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const parsed = await readJsonBody(request, 8192);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400, cors);
  const body = parsed.body;
  const email = normalizeEmail(body.email);
  const password = String(body.password == null ? "" : body.password);
  if (!validEmail(email)) return json({ ok: false, error: "invalid_email" }, 400, cors);
  if (password.length < 6) return json({ ok: false, error: "password_too_short" }, 400, cors);
  if (password.length > 200) return json({ ok: false, error: "password_too_long" }, 400, cors);

  const key = "user:" + email;
  let existing = null;
  try { existing = await env.SUBS.get(key, "json"); } catch (_) {}
  if (existing) {
    if (existing.googleSub && !existing.hash) return json({ ok: false, error: "use_google" }, 409, cors);
    if (existing.githubSub && !existing.hash) return json({ ok: false, error: "use_github" }, 409, cors);
    if (existing.kakaoSub && !existing.hash) return json({ ok: false, error: "use_kakao" }, 409, cors);
    if (existing.naverSub && !existing.hash) return json({ ok: false, error: "use_naver" }, 409, cors);
    return json({ ok: false, error: "email_taken" }, 409, cors);
  }

  const salt = randomHex(16);
  const hash = await pbkdf2Hex(password, salt, AUTH_ITER);
  const now = new Date().toISOString();
  const record = {
    email,
    provider: "password",
    salt,
    hash,
    iter: AUTH_ITER,
    pv: 1,
    plan: "free",
    planUpdatedAt: null,
    createdAt: now,
    updatedAt: now,
    state: {},
    stateUpdatedAt: null
  };
  await env.SUBS.put(key, JSON.stringify(record));
  const session = await issueSessionToken(env, email, record.pv);
  return json({ ok: true, email, provider: "password", token: session.token, expiresAt: session.expiresAt, state: record.state, user: publicUser(record, env) }, 200, cors);
}

async function handleLogin(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const parsed = await readJsonBody(request, 8192);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400, cors);
  const body = parsed.body;
  const email = normalizeEmail(body.email);
  const password = String(body.password == null ? "" : body.password);
  if (!validEmail(email) || !password) return json({ ok: false, error: "invalid_credentials" }, 401, cors);

  const user = await env.SUBS.get("user:" + email, "json");
  if (!user || !user.hash || !user.salt) {
    if (user && user.googleSub) return json({ ok: false, error: "use_google" }, 401, cors);
    if (user && user.githubSub) return json({ ok: false, error: "use_github" }, 401, cors);
    if (user && user.kakaoSub) return json({ ok: false, error: "use_kakao" }, 401, cors);
    if (user && user.naverSub) return json({ ok: false, error: "use_naver" }, 401, cors);
    return json({ ok: false, error: "invalid_credentials" }, 401, cors);
  }
  const hash = await pbkdf2Hex(password, user.salt, user.iter || AUTH_ITER);
  if (!constantTimeEqual(hash, user.hash)) return json({ ok: false, error: "invalid_credentials" }, 401, cors);

  const session = await issueSessionToken(env, email, user.pv || 1);
  return json({ ok: true, email, provider: "password", token: session.token, expiresAt: session.expiresAt, state: user.state || {}, user: publicUser(user, env) }, 200, cors);
}

async function handleAuthMe(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const v = await verifySessionToken(env, bearerToken(request));
  if (!v) return json({ ok: false, error: "unauthorized" }, 401, cors);
  return json({ ok: true, user: publicUser(v.user, env), state: v.user.state || {} }, 200, cors);
}

async function handlePutState(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const v = await verifySessionToken(env, bearerToken(request));
  if (!v) return json({ ok: false, error: "unauthorized" }, 401, cors);
  const parsed = await readJsonBody(request, STATE_MAX_BYTES + 2048);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400, cors);
  const clean = sanitizeState(parsed.body.state);
  if (!clean.ok) return json({ ok: false, error: clean.error }, 400, cors);
  const now = new Date().toISOString();
  const user = v.user;
  user.state = clean.state;
  user.stateUpdatedAt = now;
  user.updatedAt = now;
  await env.SUBS.put("user:" + user.email, JSON.stringify(user));
  return json({ ok: true, state: clean.state, stateUpdatedAt: now }, 200, cors);
}

async function handleSetPlan(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const v = await verifySessionToken(env, bearerToken(request));
  if (!v) return json({ ok: false, error: "unauthorized" }, 401, cors);
  const parsed = await readJsonBody(request, 2048);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400, cors);
  const plan = String(parsed.body.plan == null ? "" : parsed.body.plan).trim().toLowerCase();
  if (!PLAN_DEFS[plan]) return json({ ok: false, error: "invalid_plan" }, 400, cors);
  /* 업그레이드(plus/pro)는 /billing/prepare → /billing/confirm 테스트 결제로만 가능.
     여기는 FREE로 되돌리기(테스트 초기화)만 허용한다. */
  if (plan !== "free") return json({ ok: false, error: "use_billing_checkout" }, 400, cors);

  const user = v.user;
  const now = new Date().toISOString();
  const prev = planOf(user, env).id;
  if (prev !== plan) {
    user.plan = plan;
    user.planUpdatedAt = now;
    user.updatedAt = now;
    const hist = Array.isArray(user.planHistory) ? user.planHistory : [];
    hist.push({ from: prev, to: plan, at: now, mode: "test_reset" });
    user.planHistory = hist.slice(-20);
    await env.SUBS.put("user:" + user.email, JSON.stringify(user));
  }
  return json({ ok: true, changed: prev !== plan, previous: prev, plan: planOf(user, env), user: publicUser(user, env), billing: planOf(user, env).billing }, 200, cors);
}

/* ------------------------------------------------------------------ billing
 * 샌드박스 테스트 결제 (실제 청구 없음)
 *   prepare(주문 생성·금액 서버 고정) → checkout(결제창) → successUrl 리다이렉트
 *   → confirm(금액 대조·승인·플랜 업그레이드·billingHistory 저장)
 * TOSS_CLIENT_KEY·TOSS_SECRET_KEY가 설정되면 공식 토스페이먼츠 테스트 결제창(SDK v2)과
 * https://api.tosspayments.com/v1/payments/confirm 승인 API를 사용하고,
 * 미설정 시 동일한 흐름을 Worker 내장 샌드박스로 처리한다.
 */
const BILLING_PLANS = {
  plus: { id: "plus", amount: 4900, orderName: "free-ai PLUS 월 구독 (테스트 결제)" },
  pro: { id: "pro", amount: 12900, orderName: "free-ai PRO 월 구독 (테스트 결제)" }
};
const TOSS_CONFIRM_ENDPOINT = "https://api.tosspayments.com/v1/payments/confirm";
const ORDER_TTL_SEC = 1800;
const ORDER_CONFIRM_WINDOW_MS = 10 * 60 * 1000;

function tossConfigured(env) {
  return !!(env.TOSS_CLIENT_KEY && env.TOSS_SECRET_KEY);
}

function billingReturnAllowed(raw) {
  let u;
  try { u = new URL(String(raw || "")); } catch (_) { return ""; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "";
  const origin = u.origin;
  if (!allowedOrigin(origin)) return "";
  const p = u.pathname || "/";
  if (LOCAL_ORIGIN_RE.test(origin)) return origin + p;
  if (origin === "https://yjun-free-ai.pages.dev") return (p === "/" || p === "/index.html") ? origin + p : "";
  if (origin === "https://buriburiyj.github.io" || origin === "https://buriburiyejun.github.io") {
    return (p === "/free-ai/" || p === "/free-ai" || p === "/free-ai/index.html") ? origin + p : "";
  }
  return "";
}

function withQueryParams(base, params) {
  const u = new URL(String(base));
  for (const k of Object.keys(params)) u.searchParams.set(k, String(params[k]));
  return u.toString();
}

function billingRedirect(location) {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });
}

function maskEmail(email) {
  const s = String(email || "");
  const at = s.indexOf("@");
  if (at <= 0) return s ? "***" : "";
  const name = s.slice(0, at);
  return name.slice(0, Math.min(2, name.length)) + "***" + s.slice(at);
}

async function handleBillingPrepare(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const v = await verifySessionToken(env, bearerToken(request));
  if (!v) return json({ ok: false, error: "unauthorized" }, 401, cors);
  const parsed = await readJsonBody(request, 4096);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400, cors);
  const planId = String(parsed.body.plan == null ? "" : parsed.body.plan).trim().toLowerCase();
  const planDef = BILLING_PLANS[planId];
  if (!planDef) return json({ ok: false, error: "invalid_plan" }, 400, cors);
  const returnUrl = billingReturnAllowed(parsed.body.returnUrl);
  if (!returnUrl) return json({ ok: false, error: "invalid_return_url" }, 400, cors);

  const orderId = "fa_" + randomHex(12);
  const now = new Date().toISOString();
  const provider = tossConfigured(env) ? "toss" : "sandbox";
  const order = {
    orderId,
    email: v.user.email,
    plan: planDef.id,
    amount: planDef.amount,
    orderName: planDef.orderName,
    provider,
    status: "pending",
    returnUrl,
    createdAt: now,
    createdAtMs: Date.now()
  };
  await env.SUBS.put("order:" + orderId, JSON.stringify(order), { expirationTtl: ORDER_TTL_SEC });
  return json({
    ok: true,
    provider,
    test: true,
    sandbox: provider === "sandbox",
    orderId,
    amount: order.amount,
    currency: "KRW",
    orderName: order.orderName,
    plan: planDef.id,
    planLabel: PLAN_DEFS[planDef.id].label,
    clientKey: provider === "toss" ? env.TOSS_CLIENT_KEY : null
  }, 200, cors);
}

const CHECKOUT_TEXT = {
  ko: {
    title: "샌드박스 테스트 결제",
    badge: "SANDBOX · 실제 청구 없음",
    note: "토스페이먼츠 공식 테스트 키는 개발자센터 가입(이메일) 후 발급됩니다. 지금은 가입 없이 같은 결제 흐름(주문 생성 → 결제 인증 → 리다이렉트 → 서버 승인)을 샌드박스로 체험합니다. 실제 카드 정보는 입력하지 마세요.",
    order: "주문",
    orderName: "상품",
    orderId: "주문번호",
    buyer: "구매자",
    amount: "결제 금액",
    method: "결제 수단 (테스트)",
    mCard: "카드",
    mToss: "토스페이",
    mTransfer: "계좌이체",
    pay: "테스트 결제 승인하고 돌아가기",
    cancel: "취소하고 돌아가기",
    paid: "이미 승인된 주문입니다.",
    back: "사이트로 돌아가기",
    expired: "주문이 만료되었습니다. 사이트에서 다시 시도해 주세요.",
    missing: "주문을 찾을 수 없습니다.",
    secure: "이 페이지는 무료 AI API(free-ai) Worker의 내장 샌드박스입니다."
  },
  en: {
    title: "Sandbox test payment",
    badge: "SANDBOX · no real charge",
    note: "Official Toss Payments test keys are issued after signing up at the developer center (email). For now this sandbox runs the same flow (create order → authorize → redirect → server confirm) without signup. Never enter real card details.",
    order: "Order",
    orderName: "Item",
    orderId: "Order ID",
    buyer: "Buyer",
    amount: "Amount",
    method: "Payment method (test)",
    mCard: "Card",
    mToss: "Toss Pay",
    mTransfer: "Bank transfer",
    pay: "Approve test payment and return",
    cancel: "Cancel and return",
    paid: "This order was already approved.",
    back: "Back to site",
    expired: "This order has expired. Please try again from the site.",
    missing: "Order not found.",
    secure: "This page is the built-in sandbox of the free-ai Worker."
  },
  ja: {
    title: "サンドボックス・テスト決済",
    badge: "SANDBOX · 実際の請求なし",
    note: "Toss Payments の公式テストキーは開発者センターの登録(メール)後に発行されます。今は登録なしで同じ決済フロー(注文作成 → 決済認証 → リダイレクト → サーバー承認)をサンドボックスで体験します。実際のカード情報は入力しないでください。",
    order: "注文",
    orderName: "商品",
    orderId: "注文番号",
    buyer: "購入者",
    amount: "決済金額",
    method: "決済手段 (テスト)",
    mCard: "カード",
    mToss: "Toss Pay",
    mTransfer: "口座振替",
    pay: "テスト決済を承認して戻る",
    cancel: "キャンセルして戻る",
    paid: "すでに承認済みの注文です。",
    back: "サイトに戻る",
    expired: "注文の有効期限が切れました。サイトから再度お試しください。",
    missing: "注文が見つかりません。",
    secure: "このページは free-ai Worker 内蔵のサンドボックスです。"
  }
};

function billingMessagePage(lang, message, backUrl) {
  const tx = CHECKOUT_TEXT[lang] || CHECKOUT_TEXT.ko;
  const back = backUrl ? '<p style="margin-top:16px"><a class="btn ghost" href="' + escHtml(backUrl) + '">' + escHtml(tx.back) + '</a></p>' : "";
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>' + escHtml(tx.title) + '</title>' +
    '<style>body{margin:0;background:#f5f6f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Noto Sans KR",sans-serif;color:#191f28;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;box-sizing:border-box}.card{background:#fff;border-radius:16px;max-width:420px;width:100%;padding:24px;box-shadow:0 8px 30px rgba(0,0,0,.08);text-align:center}.btn{display:inline-block;padding:11px 16px;border-radius:10px;border:1px solid #d1d6db;color:#191f28;text-decoration:none;font-weight:700;font-size:14px}</style></head><body><div class="card"><p style="font-size:15px;line-height:1.6;margin:0">' + escHtml(message) + '</p>' + back + '</div></body></html>';
}

function billingCheckoutPage(order, lang) {
  const tx = CHECKOUT_TEXT[lang] || CHECKOUT_TEXT.ko;
  const won = "₩" + Number(order.amount || 0).toLocaleString("ko-KR");
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>' + escHtml(tx.title) + ' · free-ai</title>' +
    '<style>' +
    '*{box-sizing:border-box}body{margin:0;background:#f2f4f6;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Noto Sans KR",sans-serif;color:#191f28;display:flex;min-height:100vh;align-items:flex-start;justify-content:center;padding:20px 14px}' +
    '.card{background:#fff;border-radius:18px;max-width:430px;width:100%;padding:22px 20px 20px;box-shadow:0 10px 34px rgba(0,0,0,.10)}' +
    '.badge{display:inline-block;background:#ffe8d6;color:#b54708;font-size:11px;font-weight:800;letter-spacing:.04em;padding:4px 9px;border-radius:999px;margin-bottom:8px}' +
    'h1{font-size:20px;margin:0 0 8px;letter-spacing:-.02em}.note{font-size:12px;line-height:1.55;color:#6b7684;background:#f8f9fa;border:1px solid #e5e8eb;border-radius:10px;padding:10px 12px;margin:0 0 14px}' +
    '.row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid #f2f4f6;font-size:13.5px}.row .k{color:#8b95a1;flex:none}.row .v{font-weight:600;text-align:right;word-break:break-all}' +
    '.amount{font-size:26px;font-weight:800;margin:14px 0 4px;text-align:right;letter-spacing:-.02em}' +
    '.lbl{display:block;font-size:12.5px;font-weight:700;color:#4e5968;margin:16px 0 7px}' +
    '.methods{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.methods label{border:1px solid #d1d6db;border-radius:10px;padding:10px 4px;text-align:center;font-size:13px;font-weight:700;cursor:pointer;user-select:none}' +
    '.methods input{position:absolute;opacity:0;pointer-events:none}.methods input:checked + span{color:#3182f6}.methods label:has(input:checked){border-color:#3182f6;background:#f0f7ff;box-shadow:0 0 0 1px #3182f6 inset}' +
    '.btn{display:block;width:100%;border:0;border-radius:12px;padding:14px;font-size:15px;font-weight:800;cursor:pointer;margin-top:10px;font-family:inherit}' +
    '.btn.primary{background:#3182f6;color:#fff}.btn.ghost{background:#f2f4f6;color:#4e5968}' +
    '.foot{font-size:11px;color:#8b95a1;text-align:center;margin:14px 0 0}.dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#f04452;margin-right:5px;vertical-align:middle}' +
    '</style></head><body><div class="card">' +
    '<span class="badge">' + escHtml(tx.badge) + '</span>' +
    '<h1>' + escHtml(tx.title) + '</h1>' +
    '<p class="note">' + escHtml(tx.note) + '</p>' +
    '<div class="row"><span class="k">' + escHtml(tx.orderName) + '</span><span class="v">' + escHtml(order.orderName) + '</span></div>' +
    '<div class="row"><span class="k">' + escHtml(tx.orderId) + '</span><span class="v">' + escHtml(order.orderId) + '</span></div>' +
    '<div class="row"><span class="k">' + escHtml(tx.buyer) + '</span><span class="v">' + escHtml(maskEmail(order.email)) + '</span></div>' +
    '<div class="amount">' + escHtml(won) + '</div>' +
    '<form method="POST" action="/billing/sandbox/authorize">' +
    '<input type="hidden" name="orderId" value="' + escHtml(order.orderId) + '">' +
    '<span class="lbl">' + escHtml(tx.method) + '</span>' +
    '<div class="methods">' +
    '<label><input type="radio" name="method" value="card" checked><span>' + escHtml(tx.mCard) + '</span></label>' +
    '<label><input type="radio" name="method" value="tosspay"><span>' + escHtml(tx.mToss) + '</span></label>' +
    '<label><input type="radio" name="method" value="transfer"><span>' + escHtml(tx.mTransfer) + '</span></label>' +
    '</div>' +
    '<button type="submit" name="action" value="pay" class="btn primary">' + escHtml(tx.pay) + '</button>' +
    '<button type="submit" name="action" value="cancel" class="btn ghost" formnovalidate>' + escHtml(tx.cancel) + '</button>' +
    '</form>' +
    '<p class="foot"><span class="dot"></span>' + escHtml(tx.secure) + '</p>' +
    '</div></body></html>';
}

async function handleBillingCheckout(request, url, env) {
  const lang = (function (v) { const s = String(v || "").toLowerCase(); return s.indexOf("en") === 0 ? "en" : (s.indexOf("ja") === 0 ? "ja" : "ko"); })(url.searchParams.get("lang"));
  const tx = CHECKOUT_TEXT[lang];
  if (!env.SUBS) return htmlResponse(billingMessagePage(lang, tx.missing, ""), 500);
  const orderId = String(url.searchParams.get("orderId") || "").trim();
  const order = orderId ? await env.SUBS.get("order:" + orderId, "json") : null;
  if (!order) return htmlResponse(billingMessagePage(lang, tx.missing, ""), 404);
  if (order.status === "paid") return htmlResponse(billingMessagePage(lang, tx.paid, order.returnUrl), 200);
  if (order.status !== "pending" || !order.createdAtMs || Date.now() - order.createdAtMs > ORDER_CONFIRM_WINDOW_MS) {
    return htmlResponse(billingMessagePage(lang, tx.expired, order.returnUrl), 410);
  }
  if (order.provider !== "sandbox") return htmlResponse(billingMessagePage(lang, tx.missing, order.returnUrl), 400);
  return htmlResponse(billingCheckoutPage(order, lang), 200);
}

async function handleSandboxAuthorize(request, env) {
  if (!env.SUBS) return htmlResponse(billingMessagePage("ko", "kv_not_bound", ""), 500);
  let form;
  try { form = await request.formData(); } catch (_) { return htmlResponse(billingMessagePage("ko", "invalid_form", ""), 400); }
  const orderId = String(form.get("orderId") || "").trim();
  const action = String(form.get("action") || "pay");
  const method = String(form.get("method") || "card");
  const order = orderId ? await env.SUBS.get("order:" + orderId, "json") : null;
  if (!order) return htmlResponse(billingMessagePage("ko", CHECKOUT_TEXT.ko.missing, ""), 404);
  if (order.provider !== "sandbox") return htmlResponse(billingMessagePage("ko", CHECKOUT_TEXT.ko.missing, order.returnUrl), 400);

  if (action === "cancel") {
    order.status = "canceled";
    order.canceledAt = new Date().toISOString();
    await env.SUBS.put("order:" + orderId, JSON.stringify(order), { expirationTtl: ORDER_TTL_SEC });
    return billingRedirect(withQueryParams(order.returnUrl, { code: "PAY_PROCESS_CANCELED", message: "사용자가 결제를 취소했습니다.", orderId }));
  }
  if (order.status !== "pending") {
    return billingRedirect(withQueryParams(order.returnUrl, { code: "ALREADY_PROCESSED", message: "이미 처리된 주문입니다.", orderId }));
  }
  if (!order.createdAtMs || Date.now() - order.createdAtMs > ORDER_CONFIRM_WINDOW_MS) {
    return billingRedirect(withQueryParams(order.returnUrl, { code: "ORDER_EXPIRED", message: "주문이 만료되었습니다.", orderId }));
  }
  const methodLabels = { card: "카드 (샌드박스)", tosspay: "토스페이 (샌드박스)", transfer: "계좌이체 (샌드박스)" };
  const paymentKey = "sbx_" + randomHex(16);
  order.status = "authorized";
  order.paymentKey = paymentKey;
  order.method = methodLabels[method] || methodLabels.card;
  order.authorizedAt = new Date().toISOString();
  await env.SUBS.put("order:" + orderId, JSON.stringify(order), { expirationTtl: ORDER_TTL_SEC });
  return billingRedirect(withQueryParams(order.returnUrl, { orderId, paymentKey, amount: order.amount }));
}

async function handleBillingConfirm(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const v = await verifySessionToken(env, bearerToken(request));
  if (!v) return json({ ok: false, error: "unauthorized" }, 401, cors);
  const parsed = await readJsonBody(request, 4096);
  if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.error === "payload_too_large" ? 413 : 400, cors);
  const body = parsed.body;
  const paymentKey = String(body.paymentKey == null ? "" : body.paymentKey).trim();
  const orderId = String(body.orderId == null ? "" : body.orderId).trim();
  const amount = Number(body.amount);
  if (!paymentKey || !orderId || !Number.isFinite(amount) || amount <= 0) return json({ ok: false, error: "invalid_request" }, 400, cors);

  const order = await env.SUBS.get("order:" + orderId, "json");
  if (!order) return json({ ok: false, error: "order_not_found" }, 404, cors);
  if (order.email !== v.user.email) return json({ ok: false, error: "order_owner_mismatch" }, 403, cors);
  if (Number(order.amount) !== amount) {
    return json({ ok: false, error: "amount_mismatch", message: "결제 금액이 주문 금액과 다릅니다.", expected: order.amount }, 400, cors);
  }
  if (order.status === "paid") {
    const hist = Array.isArray(v.user.billingHistory) ? v.user.billingHistory : [];
    const existing = hist.find((h) => h && h.orderId === orderId) || null;
    return json({ ok: true, already: true, plan: planOf(v.user, env), user: publicUser(v.user, env), payment: existing }, 200, cors);
  }
  if (order.status === "failed" || order.status === "canceled" || order.status === "expired") {
    return json({ ok: false, error: "order_closed", status: order.status }, 409, cors);
  }
  if (!order.createdAtMs || Date.now() - order.createdAtMs > ORDER_CONFIRM_WINDOW_MS) {
    order.status = "expired";
    await env.SUBS.put("order:" + orderId, JSON.stringify(order), { expirationTtl: ORDER_TTL_SEC });
    return json({ ok: false, error: "order_expired" }, 400, cors);
  }

  const provider = order.provider === "toss" ? "toss" : "sandbox";
  let method = "";
  let approvedAt = "";
  let receiptUrl = null;
  if (provider === "toss") {
    if (!tossConfigured(env)) return json({ ok: false, error: "toss_not_configured" }, 503, cors);
    let r;
    let td = null;
    try {
      r = await fetch(TOSS_CONFIRM_ENDPOINT, {
        method: "POST",
        headers: {
          "Authorization": "Basic " + btoa(env.TOSS_SECRET_KEY + ":"),
          "Content-Type": "application/json",
          "Idempotency-Key": orderId
        },
        body: JSON.stringify({ paymentKey, orderId, amount })
      });
      try { td = await r.json(); } catch (_) { td = null; }
    } catch (_) {
      return json({ ok: false, error: "toss_network_error" }, 502, cors);
    }
    if (!r.ok || !td || (td.status && td.status !== "DONE")) {
      order.status = "failed";
      order.error = (td && td.code) || ("HTTP " + r.status);
      order.failedAt = new Date().toISOString();
      await env.SUBS.put("order:" + orderId, JSON.stringify(order), { expirationTtl: ORDER_TTL_SEC });
      return json({ ok: false, error: "toss_confirm_failed", code: (td && td.code) || null, message: (td && td.message) || "토스 결제 승인에 실패했습니다." }, 402, cors);
    }
    method = td.method || "카드";
    approvedAt = td.approvedAt || new Date().toISOString();
    receiptUrl = (td.receipt && td.receipt.url) || null;
  } else {
    if (order.status !== "authorized" || order.paymentKey !== paymentKey) return json({ ok: false, error: "payment_not_authorized" }, 400, cors);
    method = order.method || "카드 (샌드박스)";
    approvedAt = new Date().toISOString();
    receiptUrl = null;
  }

  const now = new Date().toISOString();
  const user = v.user;
  const prev = planOf(user, env).id;
  const entry = {
    paymentKey,
    orderId,
    amount: order.amount,
    plan: order.plan,
    planLabel: PLAN_DEFS[order.plan] ? PLAN_DEFS[order.plan].label : String(order.plan || "").toUpperCase(),
    orderName: order.orderName,
    method,
    approvedAt,
    receiptUrl,
    status: "DONE",
    provider,
    mode: provider === "toss" ? "toss_test" : "sandbox_test",
    test: true
  };
  user.plan = order.plan;
  user.planUpdatedAt = now;
  user.updatedAt = now;
  const hist = Array.isArray(user.billingHistory) ? user.billingHistory : [];
  if (!hist.some((h) => h && h.orderId === orderId)) hist.push(entry);
  user.billingHistory = hist.slice(-20);
  const ph = Array.isArray(user.planHistory) ? user.planHistory : [];
  ph.push({ from: prev, to: order.plan, at: now, mode: entry.mode, orderId, amount: order.amount });
  user.planHistory = ph.slice(-20);
  await env.SUBS.put("user:" + user.email, JSON.stringify(user));

  order.status = "paid";
  order.paidAt = now;
  order.method = method;
  order.paymentKey = paymentKey;
  await env.SUBS.put("order:" + orderId, JSON.stringify(order), { expirationTtl: ORDER_TTL_SEC });
  return json({ ok: true, already: false, plan: planOf(user, env), user: publicUser(user, env), payment: entry }, 200, cors);
}

async function handleBillingHistory(request, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!env.AUTH_SECRET) return authUnavailable(env, cors);
  const v = await verifySessionToken(env, bearerToken(request));
  if (!v) return json({ ok: false, error: "unauthorized" }, 401, cors);
  const hist = Array.isArray(v.user.billingHistory) ? v.user.billingHistory.slice().reverse() : [];
  return json({ ok: true, test: true, mode: tossConfigured(env) ? "toss_test" : "sandbox_test", plan: planOf(v.user, env), count: hist.length, history: hist }, 200, cors);
}

function googleConfigured(env) {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.AUTH_SECRET);
}

function googleRedirectUri(env, request) {
  return env.GOOGLE_REDIRECT_URI || (new URL(request.url).origin + "/auth/google/callback");
}

async function handleGoogleStart(request, url, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!googleConfigured(env)) return json({ ok: false, error: "google_not_configured" }, 503, cors);
  const state = randomHex(24);
  let target = SITE_URL + "#";
  const ro = url.searchParams.get("origin") || "";
  const rp = url.searchParams.get("path") || "";
  if (ro && allowedOrigin(ro) && ro !== "null") {
    let path = rp && /^\/(?!\/)/.test(rp) ? rp : "/";
    target = ro + path + "#";
  }
  await env.SUBS.put("oauth_state:" + state, JSON.stringify({ target, ts: Date.now() }), { expirationTtl: 600 });
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: googleRedirectUri(env, request),
    response_type: "code",
    scope: "openid email profile",
    state: state,
    include_granted_scopes: "true",
    prompt: "select_account"
  });
  return new Response(null, { status: 302, headers: { Location: GOOGLE_AUTH_ENDPOINT + "?" + params.toString(), "Cache-Control": "no-store" } });
}

function authRedirect(target, extra) {
  const sep = /[#&]$/.test(target) ? "" : (target.indexOf("#") >= 0 ? "&" : "#");
  return new Response(null, { status: 302, headers: { Location: target + sep + extra, "Cache-Control": "no-store" } });
}

async function handleGoogleCallback(request, url, env) {
  const err = url.searchParams.get("error");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  let record = null;
  if (state) {
    try { record = await env.SUBS.get("oauth_state:" + state, "json"); } catch (_) {}
    try { await env.SUBS.delete("oauth_state:" + state); } catch (_) {}
  }
  const target = (record && record.target) || (SITE_URL + "#");
  if (!googleConfigured(env)) return authRedirect(target, "auth_error=google_not_configured");
  if (err) return authRedirect(target, "auth_error=" + encodeURIComponent(err));
  if (!code || !state || !record) return authRedirect(target, "auth_error=invalid_state");

  const form = new URLSearchParams({
    code: code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: googleRedirectUri(env, request),
    grant_type: "authorization_code"
  });
  let tokenData = null;
  try {
    const r = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString()
    });
    tokenData = await r.json();
    if (!r.ok) return authRedirect(target, "auth_error=token_exchange_failed");
  } catch (_) {
    return authRedirect(target, "auth_error=token_exchange_failed");
  }
  const idToken = tokenData && tokenData.id_token;
  if (!idToken) return authRedirect(target, "auth_error=missing_id_token");

  let info = null;
  try {
    const r = await fetch(GOOGLE_TOKENINFO_ENDPOINT + "?id_token=" + encodeURIComponent(idToken));
    info = await r.json();
    if (!r.ok) return authRedirect(target, "auth_error=invalid_id_token");
  } catch (_) {
    return authRedirect(target, "auth_error=invalid_id_token");
  }
  if (String(info.aud || "") !== String(env.GOOGLE_CLIENT_ID)) return authRedirect(target, "auth_error=aud_mismatch");
  const emailVerified = info.email_verified === true || info.email_verified === "true";
  const email = normalizeEmail(info.email);
  if (!emailVerified || !validEmail(email)) return authRedirect(target, "auth_error=email_not_verified");

  const key = "user:" + email;
  let user = null;
  try { user = await env.SUBS.get(key, "json"); } catch (_) {}
  const now = new Date().toISOString();
  if (!user) {
    user = {
      email,
      provider: "google",
      googleSub: String(info.sub || ""),
      pv: 1,
      plan: "free",
      planUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
      state: {},
      stateUpdatedAt: null
    };
  } else {
    user.googleSub = String(info.sub || user.googleSub || "");
    if (!user.hash) user.provider = "google";
    user.updatedAt = now;
    user.pv = user.pv || 1;
    if (!user.state) user.state = {};
  }
  await env.SUBS.put(key, JSON.stringify(user));
  const session = await issueSessionToken(env, email, user.pv || 1);
  return authRedirect(target, "auth=" + encodeURIComponent(session.token));
}

/* ------------------------------------------------------------------ GitHub OAuth */

const GITHUB_AUTH_ENDPOINT = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_ENDPOINT = "https://github.com/login/oauth/access_token";
const GITHUB_USER_ENDPOINT = "https://api.github.com/user";
const GITHUB_EMAILS_ENDPOINT = "https://api.github.com/user/emails";
const GITHUB_API_HEADERS = {
  "Accept": "application/vnd.github+json",
  "User-Agent": "free-ai-notify",
  "X-GitHub-Api-Version": "2022-11-28"
};

function githubConfigured(env) {
  return !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.AUTH_SECRET);
}

function githubRedirectUri(env, request) {
  return env.GITHUB_REDIRECT_URI || (new URL(request.url).origin + "/auth/github/callback");
}

async function handleGithubStart(request, url, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!githubConfigured(env)) return json({ ok: false, error: "github_not_configured" }, 503, cors);
  const state = randomHex(24);
  let target = SITE_URL + "#";
  const ro = url.searchParams.get("origin") || "";
  const rp = url.searchParams.get("path") || "";
  if (ro && allowedOrigin(ro) && ro !== "null") {
    const path = rp && /^\/(?!\/)/.test(rp) ? rp : "/";
    target = ro + path + "#";
  }
  await env.SUBS.put("oauth_state:" + state, JSON.stringify({ target, ts: Date.now(), provider: "github" }), { expirationTtl: 600 });
  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: githubRedirectUri(env, request),
    scope: "read:user user:email",
    state: state,
    allow_signup: "true"
  });
  return new Response(null, { status: 302, headers: { Location: GITHUB_AUTH_ENDPOINT + "?" + params.toString(), "Cache-Control": "no-store" } });
}

async function handleGithubCallback(request, url, env) {
  const err = url.searchParams.get("error");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  let record = null;
  if (state) {
    try { record = await env.SUBS.get("oauth_state:" + state, "json"); } catch (_) {}
    try { await env.SUBS.delete("oauth_state:" + state); } catch (_) {}
  }
  const target = (record && record.target) || (SITE_URL + "#");
  if (!githubConfigured(env)) return authRedirect(target, "auth_error=github_not_configured");
  if (err) return authRedirect(target, "auth_error=github_denied");
  if (!code || !state || !record) return authRedirect(target, "auth_error=github_invalid_state");

  let tokenData = null;
  try {
    const r = await fetch(GITHUB_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Accept": "application/json", "Content-Type": "application/json", "User-Agent": "free-ai-notify" },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code: code,
        redirect_uri: githubRedirectUri(env, request)
      })
    });
    tokenData = await r.json();
    if (!r.ok || !tokenData || tokenData.error || !tokenData.access_token) return authRedirect(target, "auth_error=github_token_exchange_failed");
  } catch (_) {
    return authRedirect(target, "auth_error=github_token_exchange_failed");
  }

  const apiHeaders = Object.assign({ "Authorization": "Bearer " + tokenData.access_token }, GITHUB_API_HEADERS);
  let ghUser = null;
  try {
    const r = await fetch(GITHUB_USER_ENDPOINT, { headers: apiHeaders });
    ghUser = await r.json();
    if (!r.ok || !ghUser || !ghUser.id || !ghUser.login) return authRedirect(target, "auth_error=github_user_failed");
  } catch (_) {
    return authRedirect(target, "auth_error=github_user_failed");
  }

  /* primary verified 이메일 우선 → 검증된 다른 이메일 → 공개 이메일 → github:{login} */
  let email = "";
  try {
    const r = await fetch(GITHUB_EMAILS_ENDPOINT, { headers: apiHeaders });
    if (r.ok) {
      const list = await r.json();
      if (Array.isArray(list)) {
        const verified = list.filter((x) => x && x.verified && validEmail(normalizeEmail(x.email)));
        const pick = verified.find((x) => x.primary) || verified[0];
        if (pick) email = normalizeEmail(pick.email);
      }
    }
  } catch (_) {}
  if (!email && validEmail(normalizeEmail(ghUser.email))) email = normalizeEmail(ghUser.email);
  if (!email) email = "github:" + String(ghUser.login).toLowerCase();

  const key = "user:" + email;
  let user = null;
  try { user = await env.SUBS.get(key, "json"); } catch (_) {}
  const now = new Date().toISOString();
  const ghId = String(ghUser.id);
  const ghLogin = String(ghUser.login);
  if (!user) {
    user = {
      email,
      provider: "github",
      githubId: ghId,
      githubLogin: ghLogin,
      githubSub: ghId,
      pv: 1,
      plan: "free",
      planUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
      state: {},
      stateUpdatedAt: null
    };
  } else {
    user.githubId = ghId;
    user.githubLogin = ghLogin;
    user.githubSub = ghId;
    if (!user.hash && !user.googleSub) user.provider = "github";
    user.updatedAt = now;
    user.pv = user.pv || 1;
    if (!user.state) user.state = {};
  }
  await env.SUBS.put(key, JSON.stringify(user));
  const session = await issueSessionToken(env, email, user.pv || 1);
  return authRedirect(target, "auth=" + encodeURIComponent(session.token));
}

/* ------------------------------------------------------------------ Kakao OAuth */

const KAKAO_AUTH_ENDPOINT = "https://kauth.kakao.com/oauth/authorize";
const KAKAO_TOKEN_ENDPOINT = "https://kauth.kakao.com/oauth/token";
const KAKAO_USER_ENDPOINT = "https://kapi.kakao.com/v2/user/me";

function kakaoConfigured(env) {
  /* Client Secret은 Kakao 콘솔에서 "사용"으로 켠 경우에만 필요(기본 비활성) */
  return !!(env.KAKAO_CLIENT_ID && env.AUTH_SECRET);
}

function kakaoRedirectUri(env, request) {
  return env.KAKAO_REDIRECT_URI || (new URL(request.url).origin + "/auth/kakao/callback");
}

async function handleKakaoStart(request, url, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!kakaoConfigured(env)) return json({ ok: false, error: "kakao_not_configured" }, 503, cors);
  const state = randomHex(24);
  let target = SITE_URL + "#";
  const ro = url.searchParams.get("origin") || "";
  const rp = url.searchParams.get("path") || "";
  if (ro && allowedOrigin(ro) && ro !== "null") {
    const path = rp && /^\/(?!\/)/.test(rp) ? rp : "/";
    target = ro + path + "#";
  }
  await env.SUBS.put("oauth_state:" + state, JSON.stringify({ target, ts: Date.now(), provider: "kakao" }), { expirationTtl: 600 });
  const params = new URLSearchParams({
    client_id: env.KAKAO_CLIENT_ID,
    redirect_uri: kakaoRedirectUri(env, request),
    response_type: "code",
    state: state
  });
  return new Response(null, { status: 302, headers: { Location: KAKAO_AUTH_ENDPOINT + "?" + params.toString(), "Cache-Control": "no-store" } });
}

async function handleKakaoCallback(request, url, env) {
  const err = url.searchParams.get("error");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  let record = null;
  if (state) {
    try { record = await env.SUBS.get("oauth_state:" + state, "json"); } catch (_) {}
    try { await env.SUBS.delete("oauth_state:" + state); } catch (_) {}
  }
  const target = (record && record.target) || (SITE_URL + "#");
  if (!kakaoConfigured(env)) return authRedirect(target, "auth_error=kakao_not_configured");
  if (err) return authRedirect(target, "auth_error=kakao_denied");
  if (!code || !state || !record) return authRedirect(target, "auth_error=kakao_invalid_state");

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: env.KAKAO_CLIENT_ID,
    redirect_uri: kakaoRedirectUri(env, request),
    code: code
  });
  if (env.KAKAO_CLIENT_SECRET) form.set("client_secret", env.KAKAO_CLIENT_SECRET);
  let tokenData = null;
  try {
    const r = await fetch(KAKAO_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
      body: form.toString()
    });
    tokenData = await r.json();
    if (!r.ok || !tokenData || tokenData.error || !tokenData.access_token) return authRedirect(target, "auth_error=kakao_token_exchange_failed");
  } catch (_) {
    return authRedirect(target, "auth_error=kakao_token_exchange_failed");
  }

  let kUser = null;
  try {
    const r = await fetch(KAKAO_USER_ENDPOINT, {
      headers: { "Authorization": "Bearer " + tokenData.access_token, "Accept": "application/json" }
    });
    kUser = await r.json();
    if (!r.ok || !kUser || !kUser.id) return authRedirect(target, "auth_error=kakao_user_failed");
  } catch (_) {
    return authRedirect(target, "auth_error=kakao_user_failed");
  }

  const kId = String(kUser.id);
  const acc = kUser.kakao_account || {};
  const props = kUser.properties || {};
  const nickname = String((acc.profile && acc.profile.nickname) || props.nickname || "").slice(0, 80);
  /* 이메일 동의 항목이 없거나 미검증이면 이메일을 쓰지 않고 kakao:{id} 계정으로 */
  let email = "";
  if (acc.email && acc.is_email_valid !== false && acc.is_email_verified !== false) {
    const e = normalizeEmail(acc.email);
    if (validEmail(e)) email = e;
  }
  const synthetic = "kakao:" + kId;
  let key = "user:" + (email || synthetic);
  let user = null;
  try { user = await env.SUBS.get(key, "json"); } catch (_) {}
  /* 이전에 이메일 없이 만든 kakao:{id} 계정이 있으면 이메일 계정으로 옮겨 연결 */
  if (email && !user) {
    let syn = null;
    try { syn = await env.SUBS.get("user:" + synthetic, "json"); } catch (_) {}
    if (syn) {
      user = syn;
      user.email = email;
      await env.SUBS.delete("user:" + synthetic);
    }
  }
  const now = new Date().toISOString();
  if (!user) {
    user = {
      email: email || synthetic,
      provider: "kakao",
      kakaoId: kId,
      kakaoNickname: nickname,
      kakaoSub: kId,
      pv: 1,
      plan: "free",
      planUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
      state: {},
      stateUpdatedAt: null
    };
  } else {
    user.kakaoId = kId;
    user.kakaoNickname = nickname;
    user.kakaoSub = kId;
    if (!user.hash && !user.googleSub && !user.githubSub && !user.naverSub) user.provider = "kakao";
    user.updatedAt = now;
    user.pv = user.pv || 1;
    if (!user.state) user.state = {};
  }
  await env.SUBS.put("user:" + user.email, JSON.stringify(user));
  const session = await issueSessionToken(env, user.email, user.pv || 1);
  return authRedirect(target, "auth=" + encodeURIComponent(session.token));
}

/* ------------------------------------------------------------------ Naver OAuth */

const NAVER_AUTH_ENDPOINT = "https://nid.naver.com/oauth2.0/authorize";
const NAVER_TOKEN_ENDPOINT = "https://nid.naver.com/oauth2.0/token";
const NAVER_USER_ENDPOINT = "https://openapi.naver.com/v1/nid/me";

function naverConfigured(env) {
  return !!(env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET && env.AUTH_SECRET);
}

function naverRedirectUri(env, request) {
  return env.NAVER_REDIRECT_URI || (new URL(request.url).origin + "/auth/naver/callback");
}

async function handleNaverStart(request, url, env, cors) {
  if (!env.SUBS) return json({ ok: false, error: "kv_not_bound" }, 500, cors);
  if (!naverConfigured(env)) return json({ ok: false, error: "naver_not_configured" }, 503, cors);
  const state = randomHex(24);
  let target = SITE_URL + "#";
  const ro = url.searchParams.get("origin") || "";
  const rp = url.searchParams.get("path") || "";
  if (ro && allowedOrigin(ro) && ro !== "null") {
    const path = rp && /^\/(?!\/)/.test(rp) ? rp : "/";
    target = ro + path + "#";
  }
  await env.SUBS.put("oauth_state:" + state, JSON.stringify({ target, ts: Date.now(), provider: "naver" }), { expirationTtl: 600 });
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.NAVER_CLIENT_ID,
    redirect_uri: naverRedirectUri(env, request),
    state: state
  });
  return new Response(null, { status: 302, headers: { Location: NAVER_AUTH_ENDPOINT + "?" + params.toString(), "Cache-Control": "no-store" } });
}

async function handleNaverCallback(request, url, env) {
  const err = url.searchParams.get("error");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  let record = null;
  if (state) {
    try { record = await env.SUBS.get("oauth_state:" + state, "json"); } catch (_) {}
    try { await env.SUBS.delete("oauth_state:" + state); } catch (_) {}
  }
  const target = (record && record.target) || (SITE_URL + "#");
  if (!naverConfigured(env)) return authRedirect(target, "auth_error=naver_not_configured");
  if (err) return authRedirect(target, "auth_error=naver_denied");
  if (!code || !state || !record) return authRedirect(target, "auth_error=naver_invalid_state");

  const qp = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: env.NAVER_CLIENT_ID,
    client_secret: env.NAVER_CLIENT_SECRET,
    code: code,
    state: state
  });
  let tokenData = null;
  try {
    const r = await fetch(NAVER_TOKEN_ENDPOINT + "?" + qp.toString(), {
      method: "GET",
      headers: { "Accept": "application/json" }
    });
    tokenData = await r.json();
    if (!r.ok || !tokenData || tokenData.error || !tokenData.access_token) return authRedirect(target, "auth_error=naver_token_exchange_failed");
  } catch (_) {
    return authRedirect(target, "auth_error=naver_token_exchange_failed");
  }

  let profile = null;
  try {
    const r = await fetch(NAVER_USER_ENDPOINT, {
      headers: { "Authorization": "Bearer " + tokenData.access_token, "Accept": "application/json" }
    });
    const body = await r.json();
    if (!r.ok || !body || body.resultcode !== "00" || !body.response || !body.response.id) return authRedirect(target, "auth_error=naver_user_failed");
    profile = body.response;
  } catch (_) {
    return authRedirect(target, "auth_error=naver_user_failed");
  }

  const nId = String(profile.id);
  const nickname = String(profile.nickname || profile.name || "").slice(0, 80);
  let email = "";
  if (profile.email) {
    const e = normalizeEmail(profile.email);
    if (validEmail(e)) email = e;
  }
  const synthetic = "naver:" + nId;
  let key = "user:" + (email || synthetic);
  let user = null;
  try { user = await env.SUBS.get(key, "json"); } catch (_) {}
  /* 이전에 이메일 없이 만든 naver:{id} 계정이 있으면 이메일 계정으로 옮겨 연결 */
  if (email && !user) {
    let syn = null;
    try { syn = await env.SUBS.get("user:" + synthetic, "json"); } catch (_) {}
    if (syn) {
      user = syn;
      user.email = email;
      await env.SUBS.delete("user:" + synthetic);
    }
  }
  const now = new Date().toISOString();
  if (!user) {
    user = {
      email: email || synthetic,
      provider: "naver",
      naverId: nId,
      naverNickname: nickname,
      naverSub: nId,
      pv: 1,
      plan: "free",
      planUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
      state: {},
      stateUpdatedAt: null
    };
  } else {
    user.naverId = nId;
    user.naverNickname = nickname;
    user.naverSub = nId;
    if (!user.hash && !user.googleSub && !user.githubSub && !user.kakaoSub) user.provider = "naver";
    user.updatedAt = now;
    user.pv = user.pv || 1;
    if (!user.state) user.state = {};
  }
  await env.SUBS.put("user:" + user.email, JSON.stringify(user));
  const session = await issueSessionToken(env, user.email, user.pv || 1);
  return authRedirect(target, "auth=" + encodeURIComponent(session.token));
}
