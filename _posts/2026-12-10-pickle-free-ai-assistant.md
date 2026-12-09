---
layout: post
title: "무료 AI 비서 피클(Pickle)로 쇼츠 16편 만든 기록 — 자동화 팁 3가지"
---

혼자 개발하고, 혼자 영상 만들고, 무료 API 한도에 부딪히면서 굴러간 2주 메모입니다. 같은 길을 걷는 사람이 시간을 아꼈으면 해서 정리했습니다.

초대 링크: **[https://pickle.com/i/L5QQKR5QZC62](https://pickle.com/i/L5QQKR5QZC62)**
(링크로 가입하고 온보딩을 끝내면 초대한 사람과 받은 사람 **둘 다 초기화 티켓**을 받습니다. 저는 무료 플랜으로 쓰고 있습니다.)

## 피클이 뭔가

- 말을 걸면 일을 처리해 주는 개인 AI 비서 앱입니다. 채팅창 하나에서 끝납니다.
- GitHub, Google(메일·캘린더·드라이브), Notion, Slack 같은 곳을 연결해 두면 그 안의 일을 대신 합니다.
- 예약 작업(매일 아침 알림 같은 것)과 미니앱(작은 웹 화면)을 만들어 줍니다.
- 스크린샷을 찍고, 파일을 만들고, 웹을 열어 확인하는 것까지 채팅 안에서 이어집니다.

"AI에게 코드만 물어보는" 도구가 아니라, **귀찮은 실행까지 넘기는** 쪽에 가깝습니다.

## 1. 쇼츠 제작 파이프라인을 통째로

혼자서는 이 순서가 매번 끊깁니다.

```
소재 찾기 → 대본 → TTS 목소리 → 화면 녹화 → 자막 → 컷 편집 → 썸네일 → 업로드 → 캡션/해시태그
```

이걸 한 번에 넘기고 저는 **"이 소재로 30초"** 만 말했습니다. 결과는 이틀 동안 쇼츠 16편, 롱폼 3편이었고, 유튜브·틱톡·인스타그램·X 네 채널에 같은 소재로 나눠 올라갔습니다.

사람이 개입한 지점은 두 곳뿐이었습니다. ① 어떤 소재를 쓸지 정하기 ② 올라간 결과를 보고 반려하기. 목소리는 한 번 "이 톤 좋다"로 확정하고 나면 그 뒤로는 계속 같은 목소리로 나옵니다.

## 2. 무료 AI API 한도(429)에 안 죽는 봇 만들기

무료 API는 언젠가 429(Too Many Requests)를 뱉습니다. 모델 하나만 믿으면 봇이 같이 죽습니다. 3단 폴백을 기본으로 깔아 두면 새벽에 봇이 멈춰 있는 일이 사라집니다.

```python
import os, requests

# 무료 티어 순서대로. 앞이 429/에러면 다음으로 넘어갑니다.
PROVIDERS = [
    ("gemini", "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent"),
    ("groq",   "https://api.groq.com/openai/v1/chat/completions"),
    ("openai-compatible", "https://text.pollinations.ai/openai"),
]

def ask(prompt: str, timeout: int = 30) -> str:
    last_err = None
    for name, url in PROVIDERS:
        try:
            if name == "gemini":
                r = requests.post(
                    url,
                    params={"key": os.environ["GEMINI_API_KEY"]},
                    json={"contents": [{"parts": [{"text": prompt}]}]},
                    timeout=timeout,
                )
            else:
                headers = {}
                if name == "groq":
                    headers["Authorization"] = f"Bearer {os.environ['GROQ_API_KEY']}"
                r = requests.post(
                    url,
                    headers=headers,
                    json={"model": "llama-3.1-8b-instant",
                          "messages": [{"role": "user", "content": prompt}]},
                    timeout=timeout,
                )
            if r.status_code == 200:
                data = r.json()
                if name == "gemini":
                    return data["candidates"][0]["content"]["parts"][0]["text"]
                return data["choices"][0]["message"]["content"]
            last_err = f"{name}: HTTP {r.status_code}"
        except Exception as e:              # 타임아웃, DNS, JSON 깨짐 전부 여기로
            last_err = f"{name}: {e}"
            continue
    raise RuntimeError(f"all providers failed — last: {last_err}")
```

핵심은 셋입니다.

1. 모델별 키를 **환경변수**로 두고 코드에 박지 않습니다.
2. `try/except` 로 **모든 실패를 다음 후보로** 넘깁니다(429만 잡으면 타임아웃에서 죽습니다).
3. 실패를 모아 **마지막에 한 번만** 예외로 던집니다. 로그가 한 줄로 남습니다.

## 3. 무료 서버에 봇 올려 24시간 돌리기

카드 없이 쓸 수 있는 무료 호스팅에 봇을 올리고, "서버 상태 확인해서 죽어 있으면 다시 켜 줘"를 맡겼습니다. 무료 서버는 조용히 잠들거나 재시작되는 일이 잦아서 **감시를 사람이 하면 못 버팁니다.**

## 안 되는 것 (솔직하게)

| 상황 | 겪은 일 | 대응 |
| --- | --- | --- |
| 유튜브 업로드 한도 | 하루에 여러 편 올리다 "업로드 한도 도달"로 막힘 | 틱톡·인스타에 먼저 풀고, 한도가 풀린 새벽(KST)에 순차 업로드 |
| 틱톡 댓글 | 댓글 창마다 슬라이더 캡차가 반복 생성 | 앱에서 직접 입력하거나 캡션에 링크를 넣는 쪽으로 우회 |
| 로그인 자동화 | 사이트별로 2단계 인증·캡차가 걸림 | 아이디/비번 입력보다 **연결(브라우저 로그인 유지)** 방식이 안정적 |
| 과금 | 무료 티어는 기능·횟수 제한이 붙음 | 기본은 무료 한도 안에서 설계하고, 유료는 필요할 때만 |

## 시작하기

1. 초대 링크로 들어갑니다 → **[https://pickle.com/i/L5QQKR5QZC62](https://pickle.com/i/L5QQKR5QZC62)**
2. 앱 설치 후 온보딩을 끝냅니다. 여기까지 해야 양쪽에 초기화 티켓이 들어옵니다.
3. 첫날은 이렇게만 시켜 보면 감이 옵니다.
   - "내 깃허브 최근 커밋 요약해 줘"
   - "이 폴더에서 에러 나는 부분 찾아서 고칠 부분만 diff로 줘"
   - "매일 아침 8시 30분에 오늘 일정 알려 줘"
4. 익숙해지면 남는 시간이 가장 큰 곳(업로드·정리·반복 편집)을 통째로 넘깁니다.

*이 글은 실제 작업 기록을 바탕으로 정리했습니다. 링크는 제 초대 링크이고, 가입 시 양쪽에 초기화 티켓이 지급됩니다.*
