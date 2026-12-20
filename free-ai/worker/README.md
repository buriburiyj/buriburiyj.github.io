# free-ai-notify

`https://buriburiyj.github.io/free-ai/` Plus 탭의 이메일 알림 구독을 처리하는 Cloudflare Worker입니다.

- Worker URL: `https://free-ai-notify.buriburiyejun.workers.dev`
- KV: `free-ai-notify-subs` (바인딩 `SUBS`, key `sub:<email>`)
- 코드: `src/worker.js` · 설정: `wrangler.jsonc`

## 엔드포인트

| Method | Path | 인증 | 설명 |
| --- | --- | --- | --- |
| GET | `/health` | — | 상태, `RESEND_API_KEY`·관리자 토큰 설정 여부 |
| POST | `/subscribe` · `/api/subscribe` | — | `{email, topics[], lang}` → KV 저장, 키가 있으면 환영 메일 발송 |
| POST | `/sponsor-inquiry` · `/api/sponsor-inquiry` | — | `{company, email, area: "top_slot"\|"plan_partner"\|"other", message, lang?}` → KV `sponsor:<id>` 저장 + `yjunclaude@gmail.com`으로 Resend 알림(키 있을 때). 응답 `{ok, id, stored, notified}` |
| GET/POST | `/unsubscribe?email=&t=` | 토큰 | 수신 해지 (메일 하단 링크·원클릭 POST) |
| POST | `/notify` | 관리자 토큰 | `{subject, title, text\|html, topics[]?, dryRun?}` → 선택 유형 구독자에게 Resend 일괄 발송 |
| GET | `/stats` | 관리자 토큰 | 구독자 수, 유형별 인원, 환영 메일 상태 |
| POST | `/auth/signup` | — | `{email, password}` → PBKDF2-SHA256 해시로 `user:<email>` 저장, 세션 토큰 발급 |
| POST | `/auth/login` | — | `{email, password}` 검증 후 세션 토큰 발급 |
| GET | `/auth/me` | Bearer | 내 계정 정보와 동기화 상태 |
| PUT | `/user/state` | Bearer | `{state}` 저장 (폴백 선택·언어·테마·Arena·계산기·구독 이메일. AI API 키는 저장 안 함) |
| POST | `/user/plan` | Bearer | `{plan: "free"}` — FREE로 초기화(테스트). plus/pro 업그레이드는 `/billing/*` 테스트 결제로만 가능(400 `use_billing_checkout`). 응답에 `plan`·`limits`·`user` 포함 |
| POST | `/billing/prepare` | Bearer | `{plan: "plus"\|"pro", returnUrl}` → 서버가 `orderId`·`amount`·`orderName`을 정해 KV `order:<orderId>`(pending, 30분 TTL)에 저장. `provider`는 토스 테스트 키 설정 시 `toss`, 없으면 `sandbox` |
| GET | `/billing/checkout?orderId=&lang=` | — | Worker 내장 샌드박스 결제창(HTML). 주문 확인 후 테스트 결제수단 선택 → `successUrl`로 `orderId`·`paymentKey`·`amount` 리다이렉트 |
| POST | `/billing/sandbox/authorize` | — | 샌드박스 결제창 form 제출(결제/취소). pending 주문에만 `paymentKey` 발급 |
| POST | `/billing/confirm` | Bearer | `{paymentKey, orderId, amount}` → KV 주문의 소유자·금액 대조(10분 만료) → 토스 키 설정 시 `https://api.tosspayments.com/v1/payments/confirm` 승인, 아니면 샌드박스 승인 → 유저 `plan` 자동 업그레이드 + `billingHistory` 저장. 같은 주문 재호출은 idempotent |
| GET | `/billing/history` | Bearer | 내 테스트 결제 내역(최신순, 최대 20건) |
| GET | `/auth/google/start` | — | Google OAuth 시작 (`?origin=&path=`로 복귀 대상 지정) |
| GET | `/auth/google/callback` | — | Google 콜백 → `#auth=<token>`으로 사이트 복귀 |
| GET | `/auth/github/start` | — | GitHub OAuth 시작 (`?origin=&path=`로 복귀 대상 지정, scope `read:user user:email`) |
| GET | `/auth/github/callback` | — | GitHub 콜백 → 토큰 교환 → primary verified 이메일(없으면 공개 이메일/`github:<login>`)으로 계정 생성·연결 → `#auth=<token>`으로 사이트 복귀 |
| GET | `/auth/kakao/start` | — | Kakao OAuth 시작 (`?origin=&path=`로 복귀 대상 지정) → kauth.kakao.com |
| GET | `/auth/kakao/callback` | — | Kakao 콜백 → 토큰 교환 → 카카오계정 이메일(동의·검증된 경우) 또는 `kakao:<id>`로 계정 생성·연결 → `#auth=<token>`으로 사이트 복귀 |
| GET | `/auth/naver/start` | — | Naver OAuth 시작 (`?origin=&path=`로 복귀 대상 지정) → nid.naver.com |
| GET | `/auth/naver/callback` | — | Naver 콜백 → 토큰 교환 → 네이버 프로필 이메일(있으면) 또는 `naver:<id>`로 계정 생성·연결 → `#auth=<token>`으로 사이트 복귀 |

`topics`: `changes`(무료 모델 추가·중단) · `daily`(일일 요약) · `deals`(신규 0원 혜택)

CORS 허용: `https://yjun-free-ai.pages.dev`(Cloudflare Pages 단독 주소), `https://buriburiyj.github.io`(/free-ai/), `https://buriburiyejun.github.io`, `http://localhost:*`, `http://127.0.0.1:*`

`https://yjun-free-ai.pages.dev/api/*`는 Pages 고급 모드 Worker(`../_worker.js`)가 이 Worker의 같은 경로(`/api` 접두사 제거)로 프록시한다 — `POST /api/subscribe`, `POST /api/sponsor-inquiry`가 Pages 단독 주소에서 그대로 동작. 스폰서 문의는 UI에서 `mailto:yjunclaude@gmail.com` 폴백 링크도 함께 제공한다.

## 구독 플랜 구조와 샌드박스 테스트 결제

- `free`(기본): 폴백 코드 2개 모델(`fallbackMax: 2`), Arena 2개(`arenaMax: 2`), 알림 주제 1개(`alertTopics: 1`), 프리셋·동기화
- `plus`(4,900원/월): 폴백 코드 무제한(`fallbackMax: null`), Arena 3~4개(`arenaMax: 4`), 알림 주제 3개, 월간 절약 리포트 배지
- `pro`(12,900원/월): Plus 전체 + 팀·프록시 API 키 슬롯(`teamSlots`), 우선 알림(`priorityAlerts`) — 향후 확장 슬롯 표시
- 흐름: `POST /billing/prepare` → 결제창(토스 테스트 키가 있으면 공식 SDK v2 `requestPayment`, 없으면 `/billing/checkout` 샌드박스) → `successUrl` 복귀 → `POST /billing/confirm` → 플랜 자동 업그레이드 + `billingHistory`(최근 20건) 저장. `POST /user/plan {plan:"free"}`로 언제든 FREE 초기화.
- **모든 결제는 샌드박스 테스트(실제 청구 없음)**. 실제 토스 테스트 키로 돌리려면 `TOSS_CLIENT_KEY`(`test_ck_…`)·`TOSS_SECRET_KEY`(`test_sk_…`)를 시크릿으로 설정하고 재배포한다(키 미설정 시 `provider: "sandbox"`, 설정 시 `provider: "toss"`).

> 2026-12-20 확인: 토스페이먼츠 개발자센터 문서의 문서용 샘플 키(`test_sk_zXLkKEyp…`, `test_sk_D5GePWvy…`)는 `/v1/payments/confirm`에서 401 `UNAUTHORIZED_KEY`였다. 공식 테스트 키는 개발자센터 이메일 가입 후 API 키 메뉴에서 발급된다.

## 시크릿·변수

| 이름 | 종류 | 설명 |
| --- | --- | --- |
| `RESEND_API_KEY` | Secret (선택) | 없어도 구독 저장은 정상 동작(`welcome: "pending_no_key"`). 설정하면 환영 메일과 `/notify` 발송이 켜진다. |
| `NOTIFY_ADMIN_TOKEN` | Secret (필수) | `/notify`·`/stats` 보호. `Authorization: Bearer <토큰>` 또는 `x-admin-token`. |
| `SPONSOR_NOTIFY_TO` | Secret (선택) | 스폰서 문의 알림 1차 수신처는 `yjunclaude@gmail.com`. Resend 테스트 모드처럼 1차 발송이 막히면 이 주소로 재시도한다(비공개 시크릿으로 두며 저장소에 적지 않음). |
| `AUTH_SECRET` | Secret (인증에 필수) | 세션 토큰 HMAC-SHA256 서명 키. 없으면 `/auth/*`·`/user/state`가 503. |
| `GOOGLE_CLIENT_ID` | Secret (선택) | Google OAuth 2.0 웹 클라이언트 ID (`free-ai auth`) |
| `GOOGLE_CLIENT_SECRET` | Secret (선택) | Google OAuth 2.0 클라이언트 시크릿 (vault `GOOGLE_CLIENT_SECRET`에도 저장) |
| `GOOGLE_REDIRECT_URI` | Var (선택) | 기본 `<worker origin>/auth/google/callback` |
| `GITHUB_CLIENT_ID` | Secret (선택) | GitHub OAuth App 클라이언트 ID (`free-ai`, client `Ov23lieWrWmrEYLaBBS2`) |
| `GITHUB_CLIENT_SECRET` | Secret (선택) | GitHub OAuth App 클라이언트 시크릿 (vault `GITHUB_CLIENT_SECRET`에도 저장) |
| `GITHUB_REDIRECT_URI` | Var (선택) | 기본 `<worker origin>/auth/github/callback` |
| `KAKAO_CLIENT_ID` | Secret (선택) | Kakao REST API 키 (JavaScript 키 아님). 설정하면 카카오 로그인 버튼 활성화 |
| `KAKAO_CLIENT_SECRET` | Secret (선택) | 카카오 로그인 Client Secret — 콘솔에서 "사용"으로 켠 경우에만 필요(기본 비활성) |
| `KAKAO_REDIRECT_URI` | Var (선택) | 기본 `<worker origin>/auth/kakao/callback` |
| `NAVER_CLIENT_ID` | Secret (선택) | Naver 로그인 Client ID |
| `NAVER_CLIENT_SECRET` | Secret (선택) | Naver 로그인 Client Secret (vault `NAVER_CLIENT_SECRET`에도 저장) |
| `NAVER_REDIRECT_URI` | Var (선택) | 기본 `<worker origin>/auth/naver/callback` |
| `RESEND_FROM` | Var (선택) | 기본 `free-ai <onboarding@resend.dev>`. 도메인 인증 후 주소로 변경 권장. |
| `RESEND_REPLY_TO` | Var (선택) | 답장 받을 주소. |
| `TOSS_CLIENT_KEY` | Secret (선택) | 토스페이먼츠 테스트 클라이언트 키(`test_ck_…`). `TOSS_SECRET_KEY`와 세트로 설정하면 공식 테스트 결제창 사용, 없으면 내장 샌드박스 |
| `TOSS_SECRET_KEY` | Secret (선택) | 토스페이먼츠 테스트 시크릿 키(`test_sk_…`). Worker 밖으로 노출 금지 |

`RESEND_FROM`이 검증된 도메인이 아니고 `onboarding@resend.dev`를 쓰면, Resend 테스트 모드에서는 계정 소유자 이메일 외 수신자에게 발송이 거부될 수 있습니다. 실제 구독자에게 보내려면 Resend에서 도메인을 인증한 뒤 `RESEND_FROM`을 그 도메인 주소로 설정하세요.

## 배포

```bash
# Worker
# 저장소: buriburiyj/buriburiyj.github.io  →  free-ai/worker/
CLOUDFLARE_ACCOUNT_ID=0fec19519f94f0ce7252c655bc80a3dc \
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" \
/workspace/.wrangler-tools/node_modules/.bin/wrangler deploy
```

## 사용 예

```bash
BASE=https://free-ai-notify.buriburiyejun.workers.dev

# 상태
curl -s "$BASE/health"

# 구독 (프론트엔드가 호출하는 형식)
curl -s -X POST "$BASE/subscribe" -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","topics":["changes","daily"],"lang":"ko"}'

# 발송 대상 미리보기 (dryRun)
curl -s -X POST "$BASE/notify" -H "Authorization: Bearer $FREEAI_NOTIFY_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"subject":"무료 모델 변동","text":"…","topics":[],"dryRun":true}'

# 실제 발송
curl -s -X POST "$BASE/notify" -H "Authorization: Bearer $FREEAI_NOTIFY_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"subject":"무료 모델 변동","title":"무료 모델 변동","text":"이번 프로브에서 …","topics":["changes"]}'
```
