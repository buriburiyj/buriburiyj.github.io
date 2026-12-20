---
layout: post
title: "카드 없이 0원으로 GPT급 AI API 쓰는 법 (실시간 한도 + 자동 폴백)"
description: "카드 등록 없이 쓸 수 있는 무료 AI API 36곳·111개 모델을 6시간마다 실측한 결과와, 429 한도에 안 막히게 자동 폴백 체인을 붙이는 방법."
---

무료 AI API를 정리한 글은 금방 낡습니다. 지난달에 되던 키가 이번 달엔 카드 등록을 요구하고, 목록에 있던 모델이 조용히 은퇴합니다.

그래서 목록을 손으로 적는 대신 6시간마다 실제로 호출해서 확인하는 페이지를 만들어 돌리고 있습니다.

**→ [무료 AI API 실시간 실측 (yjun-free-ai.pages.dev)](https://yjun-free-ai.pages.dev/)**

이 글의 숫자는 **2026년 12월 20일 06:26 KST** 프로브 결과입니다. 그 시각의 측정값이지 약속이 아닙니다.

## 1. 지금 살아 있는 무료 루트 — 실측 요약

| 항목 | 2026-12-20 06:26 KST |
|---|---|
| 실측한 제공사 | 36곳 |
| 실시간 카탈로그에서 확인한 무료 모델 | 111개 |
| 키 없이 바로 호출되는 모델 | 54개 (채팅 호출 확인 2/3) |
| 카탈로그 응답 성공 | 9 / 9 |
| 등급 | S 7 · A 5 · B 12 · 주의 12 |

무료 모델 111개를 제공사별로 나누면 NVIDIA 33 · OVH 33 · Kilo 20 · OpenRouter 18 · Routeway 6 · Pollinations 1입니다. "무료라고 써 있고 실제로 목록에 있는 모델"만 센 숫자입니다.

## 2. 카드 없이 쓸 수 있는 곳 (중요한 것만)

| 제공사 | 받는 것 | 실측 한도 | 카드 |
|---|---|---|---|
| **Groq** | GPT-OSS-120B · Qwen3.8-27B (OpenAI 호환) | `openai/gpt-oss-120b` 30 RPM · 1,000 RPD · **8K TPM** · 200K TPD (문서 표가 Developer 기준이라 무료 계정은 콘솔 Limits 확인 필요) | 불필요 |
| **Google AI Studio** | Gemini 3.8 Flash · 3.6 Flash · 3.5/3.1 Flash-Lite 등 무료 등급 | 모델별 RPM/RPD는 AI Studio 로그인 화면에만 표시 → **확인 못 함**. RPD는 태평양 자정 리셋 | 불필요 |
| **OpenRouter** | `:free` 모델 18종 (전체 479개 중) | `:free` 20 RPM. 일일은 누적 결제 10달러 미만이면 50 RPD, 이상이면 1,000 RPD | 불필요 |
| **OVHcloud AI Endpoints** | 70B급 Meta-Llama-3_3-70B-Instruct 포함 33종 | 가입도 키도 없이 호출. 익명 2 RPM 수준(과거 프로브) | 불필요 |
| **Pollinations** | `openai-fast` (응답 모델 표기는 gpt-6-luna-classic) | 키 없이 호출. 한도 공개 안 됨 → 12-20 테스트에서 익명 45초에 1회(HTTP 402) 확인 | 불필요 |
| **Z.ai (GLM)** | glm-4.7-flash · glm-4.5-flash · glm-4.6v-flash | 전 구간 Free(공식 가격표). RPM/RPD는 확인 못 함 | 불필요 |
| **NVIDIA NIM** | 33종 무료 카탈로그 (DeepSeek V4.1 Flash, Nemotron 등) | 최대 40 RPM · 모델 페이지 표기 1일 10,000 요청. 약관상 '체험 목적' | 불필요 |
| **Cloudflare Workers AI** | `@cf/openai/gpt-oss-120b` 등 | 1일 10,000 뉴런 (00:00 UTC 리셋). 뉴런 소모가 커서 체감 하루 20~60회 수준 | 불필요 |
| **Kilo AI Gateway** | 키 없이 20종 | 정확한 한도 확인 못 함(과거 IP당 시간당 200회). 브라우저 CORS 차단 → 서버·터미널에서만 | 불필요 |

**정리하면** "GPT급"이라 부를 만한 120B~550B 오픈웨이트 모델은 Groq(GPT-OSS-120B)과 OpenRouter·Kilo(Nemotron 3 Ultra 550B), NVIDIA(DeepSeek V4.1 Flash) 쪽에 있습니다. 다만 Groq은 **8K TPM**이 먼저 걸려서 긴 프롬프트를 넣으면 금방 429가 납니다. 한도 표의 RPM보다 TPM을 먼저 봐야 합니다.

반대로 Claude는 공식 API 무료 등급이 없습니다(Claude Sonnet 5.5 API 직접은 결제 필수, 2026-11-11 실측). 무료로 Claude를 쓰는 쪽은 Kiro Free(월 50 크레딧, IDE/CLI 전용)입니다.

## 3. 0원으로 시작하는 순서

### ① 키 없이 바로 되는 것부터 확인

가입도 키도 없이 지금 터미널에서 되는 건 OVHcloud와 Pollinations입니다. 아래는 OVHcloud 익명 호출 예시입니다.

```bash
curl https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"Meta-Llama-3_3-70B-Instruct","messages":[{"role":"user","content":"한 문장으로 자기소개 해"}],"max_tokens":128}'
```

12월 20일 오전에 이 요청을 보내면 200 OK와 함께 0.53초에 응답이 왔습니다. 몇 분 뒤 다시 호출하니 HTTP 429가 `Retry-After: 1026382`와 함께 돌아왔습니다(헤더의 초 값이 실제 해제 시각과 같은지는 확인 못 했습니다). 익명 한도가 낮다는 게 표가 아니라 실제 응답으로 확인됩니다.

같은 날 06:26 프로브에서는 OVHcloud 채팅 호출이 **11.77초**로 찍혔습니다. 같은 곳이라도 시간대에 따라 0.5초와 11.8초를 오갑니다.

### ② 이메일만으로 키 받는 곳

Groq·Google AI Studio·OpenRouter·Z.ai·NVIDIA·Cloudflare는 이메일 가입만으로 키가 나옵니다. 결제수단을 넣지 않고도 발급됩니다. 무료 등급은 예고 없이 바뀌니 발급 직후 한 번 호출해서 200이 오는지 보세요.

Groq 키를 받았다면:

```bash
curl https://api.groq.com/openai/v1/chat/completions \
  -H "Authorization: Bearer $GROQ_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"openai/gpt-oss-120b","messages":[{"role":"user","content":"hello"}],"max_tokens":32}'
```

### ③ 폴백 체인을 붙인다

무료 API는 반드시 429를 뱉습니다. 모델 하나만 믿으면 봇이 같이 멈춥니다. 실측 페이지의 **조합** 탭에 있는 폴백 체인 생성기에서 용도(봇·자동화, 코딩, 추론 등)를 고르면 지금 살아 있는 경로로 Python·JS 폴백 코드를 만들어 줍니다.

같은 내용을 파이썬 표준 라이브러리만으로 직접 짜는 방법은 따로 정리했습니다 → [무료 AI API 429 한도 걸릴 때 파이썬 자동 폴백 체인 만들기]({% post_url 2026-12-20-free-ai-429-python-fallback-chain %})

## 4. 무료 모델 변동, 이메일로 받기

무료 모델은 추가되는 것보다 은퇴하는 쪽이 더 자주 일어납니다. Groq의 70B llama도 어느 시점에 무료 목록에서 빠졌습니다.

실측 페이지 상단의 **"무료 모델 변동, 이메일로 받기"**에 이메일만 넣고 `알림 구독`을 누르면 됩니다.

- 6시간 프로브에서 무료 모델이 추가·중단되거나 새 0원 혜택이 확인되면 메일이 갑니다 (Resend 발송).
- 광고 없음. 메일 하단 링크로 언제든 해지됩니다.
- 베타 기간에는 로그인 동기화·동시 비교(Arena)·절약 계산기·폴백 체인까지 전부 무료입니다. 로그인은 Google·GitHub 또는 이메일로 할 수 있습니다.

## 주의할 점

- 여기 적힌 건 **완전 무료이거나 카드 없는 사용량 제한 무료**만입니다. "무료 체험 후 자동 결제"는 뺐습니다.
- Google AI Studio 무료 등급은 입력이 모델 개선에 쓰일 수 있습니다(유료 등급은 아님). 민감한 내용은 넣지 마세요.
- NVIDIA NIM은 약관상 체험 목적입니다. 프로덕션 트래픽용이 아닙니다.
- 모델 ID는 소문자·대소문자가 콘솔 표기와 다를 수 있습니다. 키를 받으면 `/models`를 한 번 찍어서 확인하는 게 안전합니다.
- 페이지의 숫자는 6시간마다 GitHub Actions가 카탈로그를 다시 읽고 채팅 호출을 확인한 결과입니다. 지금 이 글을 읽는 시각과 다르면 [실측 페이지](https://yjun-free-ai.pages.dev/)가 맞습니다.
