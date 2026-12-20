---
layout: post
title: "무료 AI API 429 한도 걸릴 때 파이썬 자동 폴백 체인 만들기"
description: "무료 AI API가 429·402·타임아웃을 뱉어도 멈추지 않게, 파이썬 표준 라이브러리만으로 1→N 자동 폴백 체인을 만드는 법과 12월 20일 실측 로그."
---

무료 AI API로 봇을 돌리면 언젠가 429(Too Many Requests)가 옵니다. 원인은 대개 셋 중 하나입니다.

- **RPM** — 분당 요청 수. OpenRouter `:free`는 20 RPM 고정.
- **RPD** — 하루 요청 수. OpenRouter `:free`는 누적 결제 10달러 미만이면 50 RPD, 이상이면 1,000 RPD.
- **TPM** — 분당 토큰 수. Groq의 `openai/gpt-oss-120b`는 30 RPM·1,000 RPD인데 **8K TPM**이 먼저 걸려서 긴 프롬프트를 넣으면 금방 429가 납니다.

모델 하나만 믿으면 봇이 같이 멈춥니다. 그래서 무료 경로를 순서대로 묶은 **폴백 체인**을 깔아 두는 게 기본입니다.

지금 살아 있는 무료 모델은 6시간마다 실측해서 모아 두고 있습니다 → **[무료 AI API 실시간 실측 (yjun-free-ai.pages.dev)](https://yjun-free-ai.pages.dev/)**

## 1. 체인에 넣을 만한 곳 (2026-12-20 06:26 KST 실측 기준)

아래 여섯 곳은 전부 **OpenAI 호환 `/chat/completions`** 형태라서 요청 본문(`model` + `messages`)을 거의 그대로 재사용할 수 있습니다.

| 순서 | 제공사 | 엔드포인트 | 모델 예시 | 키 환경변수 | 실측 특징 |
|---|---|---|---|---|---|
| 1 | Groq | `https://api.groq.com/openai/v1/chat/completions` | `openai/gpt-oss-120b` | `GROQ_API_KEY` | 30 RPM · 1,000 RPD · **8K TPM** |
| 2 | Google AI Studio | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | `gemini-3.8-flash` | `GEMINI_API_KEY` | 무료 등급, 모델별 한도는 로그인 화면에만 표시 |
| 3 | OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | `prime-intellect/intellect-4:free` | `OPENROUTER_API_KEY` | `:free` 20 RPM · 50 RPD |
| 4 | Z.ai (GLM) | `https://api.z.ai/api/paas/v4/chat/completions` | `glm-4.7-flash` | `ZAI_API_KEY` | Flash 3종 전 구간 무료 |
| 5 | OVHcloud (키 없음) | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions` | `Meta-Llama-3_3-70B-Instruct` | 없음 | 가입 없이 호출, 연달아 부르면 429 |
| 6 | Pollinations (키 없음) | `https://text.pollinations.ai/openai` | `openai-fast` | 없음 | 익명은 45초에 1회(HTTP 402) |

키가 있는 곳을 앞에, 키 없이 되는 곳을 뒤에 둡니다. 키 없는 곳은 한도가 빡빡해서 메인으로 쓰기보다 **마지막 안전망**으로 쓰는 게 맞습니다.

## 2. 파이썬 표준 라이브러리만으로 폴백 체인 짜기

`requests`도 `openai` 패키지도 필요 없습니다. `urllib`만 씁니다. 키가 없는 항목은 건너뛰고, 어떤 실패(429·402·400·타임아웃·깨진 JSON)든 다음 후보로 넘어갑니다.

```python
import json, os, time, urllib.error, urllib.request

CHAIN = [
    {"name": "Groq", "url": "https://api.groq.com/openai/v1/chat/completions",
     "model": "openai/gpt-oss-120b", "key_env": "GROQ_API_KEY"},
    {"name": "Google AI Studio", "url": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
     "model": "gemini-3.8-flash", "key_env": "GEMINI_API_KEY"},
    {"name": "OpenRouter", "url": "https://openrouter.ai/api/v1/chat/completions",
     "model": "prime-intellect/intellect-4:free", "key_env": "OPENROUTER_API_KEY"},
    {"name": "Z.ai", "url": "https://api.z.ai/api/paas/v4/chat/completions",
     "model": "glm-4.7-flash", "key_env": "ZAI_API_KEY"},
    {"name": "OVHcloud (no key)", "url": "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions",
     "model": "Meta-Llama-3_3-70B-Instruct", "key_env": None},
    {"name": "Pollinations (no key)", "url": "https://text.pollinations.ai/openai",
     "model": "openai-fast", "key_env": None},
]

def chat(messages, chain=CHAIN, timeout=60):
    last = None
    for p in chain:
        key = os.environ.get(p["key_env"]) if p["key_env"] else None
        if p["key_env"] and not key:
            print(f'[skip] {p["name"]}: {p["key_env"]} not set')
            continue
        headers = {"Content-Type": "application/json"}
        if key:
            headers["Authorization"] = "Bearer " + key
        body = json.dumps({
            "model": p["model"],
            "messages": messages,
        }).encode()
        req = urllib.request.Request(p["url"], data=body, headers=headers)
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                data = json.load(r)
            text = data["choices"][0]["message"]["content"]
            print(f'[ok] {p["name"]} · {p["model"]} · {time.time() - t0:.2f}s')
            return text
        except urllib.error.HTTPError as e:
            wait = e.headers.get("Retry-After")
            print(f'[fallback] {p["name"]}: HTTP {e.code}' + (f' Retry-After {wait}' if wait else ""))
            last = e
        except Exception as e:  # 타임아웃, DNS, 깨진 JSON 전부 다음 후보로
            print(f'[fallback] {p["name"]}: {type(e).__name__}: {e}')
            last = e
    raise RuntimeError(f"all endpoints failed — last: {last}")

if __name__ == "__main__":
    print(chat([{"role": "user", "content": "Say OK in one word."}]))
```

## 3. 실제로 돌려 본 로그 (2026-12-20 오전)

이 환경에는 Groq·Gemini·OpenRouter·Z.ai 키가 없어서 앞의 네 줄은 건너뛰고, 키 없이 되는 두 곳만 호출됐습니다.

```text
[skip] Groq: GROQ_API_KEY not set
[skip] Google AI Studio: GEMINI_API_KEY not set
[skip] OpenRouter: OPENROUTER_API_KEY not set
[skip] Z.ai: ZAI_API_KEY not set
[fallback] OVHcloud (no key): HTTP 429 Retry-After 1026315
[ok] Pollinations (no key) · openai-fast · 0.29s
OK
```

읽는 법은 이렇습니다.

1. 키가 없는 제공사는 `[skip]`으로 지나갑니다.
2. OVHcloud가 429를 뱉자 `[fallback]`을 찍고 바로 다음 후보로 넘어갔습니다.
3. Pollinations가 0.29초에 200 OK로 응답해서 "OK"를 돌려줬습니다.

같은 날 오전 OVHcloud에 보낸 첫 익명 요청은 0.53초에 200 OK가 왔습니다. 그런데 몇 번 더 부르니 429가 돌아왔고 `Retry-After`가 **1026315초(약 11.9일)**로 찍혔습니다. 이 헤더 숫자가 실제로 그만큼 막힌다는 뜻인지는 확인 못 했지만, 익명 호출을 연달아 때리면 안 된다는 건 분명합니다.

또 하나, 실측 페이지의 06:26 프로브에서는 같은 OVHcloud 채팅 호출이 **11.77초**로 찍혔습니다. 0.53초와 11.77초를 오가니 폴백 순서에서 키 없는 곳을 앞에 두면 안 됩니다.

## 4. 코드에서 걸린 것들 (같이 겪은 실패)

| 무슨 일 | 실제 응답 | 대처 |
|---|---|---|
| OVHcloud 익명 연속 호출 | `HTTP 429`, `Retry-After: 1026315` | 다음 후보로 이동. 메인 경로로 쓰지 않기 |
| Pollinations 익명 연속 호출 | `HTTP 402`, `Free limit reached: 1 reply every 45 seconds per network`, `Retry-After: 33` | 다음 후보로 이동. 반복 호출은 무료 키 발급 |
| Pollinations에 `max_tokens: 256`을 넣음 | `HTTP 400`, `Invalid model or alias: "openai/gpt-6-luna:classic"` | 본문에서 `max_tokens`를 빼니 200 OK. 예제 코드에 넣지 않은 이유 |
| 429만 `except`로 잡음 | 타임아웃·DNS 오류·깨진 JSON에서 그대로 죽음 | `except Exception`으로 전부 다음 후보로 넘기기 (위 코드) |
| 모든 후보 실패 | `RuntimeError: all endpoints failed — last: ...` | 마지막 오류를 붙여 한 줄로 남김. 예약 봇이면 여기서 알림 |

`Retry-After`를 받았을 때 같은 요청을 바로 재시도하는 코드는 넣지 않았습니다. 무료 한도는 다른 후보로 넘기는 쪽이 빠르고, 같은 곳을 다시 때리면 더 오래 막힙니다.

## 5. 직접 안 짜고 뽑는 방법

실측 페이지의 **조합** 탭에 **폴백 체인 생성기**가 있습니다.

- 용도를 고르면 지금 살아 있는 경로로 Python·JS 코드를 만들어 줍니다.
- `봇·자동화` 프리셋은 Groq → Pollinations → OVHcloud → OpenRouter 순서로 엮습니다.
- 모델을 직접 2개 이상 체크해서 내 순서대로 만들 수도 있습니다.
- 페이지의 모델 목록과 체인은 `data.json`을 6시간마다 다시 읽으므로, 은퇴한 모델이 끼어 있으면 금방 확인됩니다.

→ **[yjun-free-ai.pages.dev](https://yjun-free-ai.pages.dev/)** 에서 바로 뽑아 복사할 수 있습니다.

모델이 조용히 은퇴해서 체인이 끊기는 걸 미리 알고 싶다면, 페이지 상단 **"무료 모델 변동, 이메일로 받기"**에 이메일만 넣고 구독하면 됩니다. 무료 모델이 추가·중단되거나 새 0원 혜택이 확인될 때 메일이 가고, 광고 없이 메일 하단 링크로 언제든 해지됩니다.

무료 API를 어떤 순서로 고르는지는 [카드 없이 0원으로 GPT급 AI API 쓰는 법]({% post_url 2026-12-20-free-ai-api-no-card-python %})에 따로 정리했습니다.
