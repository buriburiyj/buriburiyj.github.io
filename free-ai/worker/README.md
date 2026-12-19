# free-ai-notify

`https://buriburiyj.github.io/free-ai/` Plus 탭의 이메일 알림 구독을 처리하는 Cloudflare Worker입니다.

- Worker URL: `https://free-ai-notify.buriburiyejun.workers.dev`
- KV: `free-ai-notify-subs` (바인딩 `SUBS`, key `sub:<email>`)
- 코드: `src/worker.js` · 설정: `wrangler.jsonc`

## 엔드포인트

| Method | Path | 인증 | 설명 |
| --- | --- | --- | --- |
| GET | `/health` | — | 상태, `RESEND_API_KEY`·관리자 토큰 설정 여부 |
| POST | `/subscribe` | — | `{email, topics[], lang}` → KV 저장, 키가 있으면 환영 메일 발송 |
| GET/POST | `/unsubscribe?email=&t=` | 토큰 | 수신 해지 (메일 하단 링크·원클릭 POST) |
| POST | `/notify` | 관리자 토큰 | `{subject, title, text\|html, topics[]?, dryRun?}` → 선택 유형 구독자에게 Resend 일괄 발송 |
| GET | `/stats` | 관리자 토큰 | 구독자 수, 유형별 인원, 환영 메일 상태 |
| POST | `/auth/signup` | — | `{email, password}` → PBKDF2-SHA256 해시로 `user:<email>` 저장, 세션 토큰 발급 |
| POST | `/auth/login` | — | `{email, password}` 검증 후 세션 토큰 발급 |
| GET | `/auth/me` | Bearer | 내 계정 정보와 동기화 상태 |
| PUT | `/user/state` | Bearer | `{state}` 저장 (폴백 선택·언어·테마·Arena·계산기·구독 이메일. AI API 키는 저장 안 함) |
| POST | `/user/plan` | Bearer | `{plan: "free"\|"plus"\|"pro"}` — 계정 플랜 전환(결제 연동 전 테스트/체험, 과금 없음). 응답에 `plan`·`limits`·`user` 포함 |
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

## 구독 플랜 구조 (결제 연동 전)

- `free`(기본): 폴백 코드 2개 모델(`fallbackMax: 2`), Arena 2개(`arenaMax: 2`), 알림 주제 1개(`alertTopics: 1`), 프리셋·동기화
- `plus`: 폴백 코드 무제한(`fallbackMax: null`), Arena 3~4개(`arenaMax: 4`), 알림 주제 3개, 월간 절약 리포트 배지
- `pro`: Plus 전체 + 팀·프록시 API 키 슬롯(`teamSlots`), 우선 알림(`priorityAlerts`) — 향후 확장 슬롯 표시
- 사용자 레코드에 `plan`, `planUpdatedAt`, `planHistory`(최근 20건, `mode: "test"`)를 저장하고 `/auth/me`·`/auth/login`·`/auth/signup`·`/user/plan`이 `plan`·`limits`를 돌려준다. 실제 결제 연동은 없다.

## 시크릿·변수

| 이름 | 종류 | 설명 |
| --- | --- | --- |
| `RESEND_API_KEY` | Secret (선택) | 없어도 구독 저장은 정상 동작(`welcome: "pending_no_key"`). 설정하면 환영 메일과 `/notify` 발송이 켜진다. |
| `NOTIFY_ADMIN_TOKEN` | Secret (필수) | `/notify`·`/stats` 보호. `Authorization: Bearer <토큰>` 또는 `x-admin-token`. |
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
