# buriburiyj.github.io

**Yune · 개발 허브 / 무료 AI 지도** — [buriburiyj.github.io](https://buriburiyj.github.io)

무료 AI API·코딩 CLI·프로모션을 주기적으로 실측해 정리하고, 직접 만든 웹 도구와 글을 모아 둔 GitHub Pages 사이트입니다. Jekyll + `minima` 테마로 빌드됩니다.

## 무료 AI 도구

| 페이지 | 내용 |
| --- | --- |
| [free-ai](https://buriburiyj.github.io/free-ai/) | 카드 없이 쓰는 무료 AI API·모델 실시간 레이더 (6시간마다 자동 실측) |
| [free-cli](https://buriburiyj.github.io/free-cli/) | 무료 코딩 에이전트·CLI 실측 목록 |
| [free-deals](https://buriburiyj.github.io/free-deals/) | 무료 AI 프로모션·크레딧·학생 혜택 보드 |
| [ai-terminal](https://buriburiyj.github.io/ai-terminal/) | 키·카드·가입 없이 쓰는 무료 AI 통합 터미널 |
| [hub](https://buriburiyj.github.io/hub/) | 도구·메모·서버를 한 화면에 모은 통합 허브 |

## 직접 만든 페이지

- `/coding-exam/` — AI 출제 코딩 시험지
- `/hack-lab/` — 아이폰·태블릿에서 바로 해 보는 한국어 모의해킹 워게임
- `/arcade/`, `/swipe-brick-breaker/`, `/runner/`, `/neon-core/` — 미니 게임·3D 아레나
- `/band10-sim/`, `/band10-apps/` — 샤오미 스마트 밴드 10 워치페이스 시뮬레이터·보안 툴
- `/copy/`, `/snap/`, `/w03/` — 생활·업무 도우미

## 글

`_posts/`에 Genspark Skills, 무료 AI, AI 비서 활용 팁 등을 한국어·영어로 올립니다.

## 구조

```
├── index.html          # 메인 허브
├── about.md
├── _config.yml         # Jekyll 설정 (minima, jekyll-feed/seo/sitemap)
├── _posts/             # 블로그 글
├── free-ai/            # 실시간 프로버 (index.html, data.json, og-image.png, robots.txt, sitemap.xml, scripts/probe.py·make_og.py)
├── free-cli/           # 무료 CLI 목록 (data.json, scripts/fetch_cli.py)
├── free-deals/         # 프로모션 보드 (data.json, live.json, scripts/fetch_deals.py)
├── ai-terminal/        # 무료 AI 터미널
├── hub/                # 통합 허브
└── .github/workflows/  # free-ai 6시간 주기 실측·커밋
```

## 배포

`main` 브랜치에 푸시하면 GitHub Pages가 그대로 빌드합니다. 별도 빌드 명령은 없습니다.

- `free-ai/scripts/probe.py` — 표준 라이브러리만으로 무료 AI 엔드포인트를 실측하고 `free-ai/data.json`을 갱신합니다. GitHub Actions(`update-free-ai.yml`)가 6시간마다 실행하며, 키는 저장소 Secrets에서만 읽습니다.
- `free-ai/scripts/make_og.py` — `data.json` 숫자를 읽어 1200×630 OG 공유 이미지(`free-ai/og-image.png`)를 다시 만듭니다. `python3 free-ai/scripts/make_og.py`.
- 루트 `sitemap.xml`·`feed.xml`은 `jekyll-sitemap`·`jekyll-feed` 플러그인이 빌드 때마다 새 글을 포함해 자동 생성합니다. 루트 `robots.txt`와 `free-ai/robots.txt`·`free-ai/sitemap.xml`은 저장소 정적 파일입니다.
- Cloudflare Pages(`yjun-free-ai.pages.dev`)는 `free-ai/` 폴더를 그대로 배포합니다: `wrangler pages deploy free-ai --project-name yjun-free-ai --branch main`
