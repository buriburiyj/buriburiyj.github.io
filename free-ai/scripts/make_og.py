#!/usr/bin/env python3
"""free-ai OG 공유 이미지(1200x630) 생성.

엔지니어링 툴 톤: 사이트와 같은 오프화이트/잉크/블루 팔레트, 네온·보라 그라데이션 없음.
실행: python3 free-ai/scripts/make_og.py
"""
import json
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
FREE_AI = os.path.dirname(HERE)
ROOT = os.path.dirname(FREE_AI)
OUT = os.path.join(FREE_AI, "og-image.png")

W, H = 1200, 630
BG = (247, 247, 245)
GRID = (235, 235, 230)
INK = (23, 25, 30)
TEXT2 = (75, 82, 97)
MUTED = (108, 115, 128)
FAINT = (147, 154, 166)
BORDER = (228, 229, 225)
BORDER2 = (207, 210, 204)
SURFACE = (255, 255, 255)
ACCENT = (29, 85, 216)
OK = (11, 122, 75)
WARN = (148, 98, 0)

FONT_DIR = "/workspace/.fonts"
BOLD = os.path.join(FONT_DIR, "NanumSquareNeo-cBd.ttf")
REG = os.path.join(FONT_DIR, "NanumSquareNeo-bRg.ttf")
MONO = os.path.join(FONT_DIR, "DejaVuSansMono.ttf")
MONO_B = os.path.join(FONT_DIR, "DejaVuSansMono-Bold.ttf")


def load_data():
    with open(os.path.join(FREE_AI, "data.json"), encoding="utf-8") as f:
        d = json.load(f)
    t = d.get("totals", {})
    return {
        "providers": t.get("providers", 0),
        "free": t.get("free_models", 0),
        "keyless": t.get("keyless_models", 0),
        "catalogs": t.get("catalogs_ok", 0),
        "catalogs_total": t.get("catalogs", 0),
        "chats_ok": t.get("chats_ok", 0),
        "chats": t.get("chats", 0),
        "kst": d.get("generated_kst", ""),
    }


def font(path, size):
    return ImageFont.truetype(path, size)


def text_w(draw, s, f):
    box = draw.textbbox((0, 0), s, font=f)
    return box[2] - box[0]


def rounded(draw, box, r, fill=None, outline=None, width=1):
    draw.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)


def main():
    s = load_data()
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    # 은은한 그리드(엔지니어링 노트 느낌)
    for x in range(0, W, 40):
        d.line([(x, 0), (x, H)], fill=GRID, width=1)
    for y in range(0, H, 40):
        d.line([(0, y), (W, y)], fill=GRID, width=1)

    # 외곽 프레임
    d.rectangle([0, 0, W - 1, H - 1], outline=BORDER2, width=2)

    # 상단 라벨
    d.rectangle([72, 54, 86, 68], fill=ACCENT)
    f_brand = font(BOLD, 26)
    d.text((98, 46), "free-ai", font=f_brand, fill=INK)
    f_small = font(REG, 20)
    d.text((98 + text_w(d, "free-ai", f_brand) + 14, 50), "무료 AI API 실측", font=f_small, fill=MUTED)

    # 헤드라인
    f_h1 = font(BOLD, 56)
    f_h2 = font(BOLD, 104)
    d.text((68, 112), "카드 없이 쓰는", font=f_h1, fill=INK)
    d.text((66, 180), "무료 AI API", font=f_h2, fill=INK)
    # 포인트 밑줄
    d.rectangle([72, 306, 604, 312], fill=ACCENT)

    # 서브라인
    f_sub = font(REG, 25)
    d.text((72, 332), "무료 모델·제공사를 6시간마다 실제로 호출해 확인", font=f_sub, fill=TEXT2)

    # 스탯 칩 3개
    chips = [
        (str(s["providers"]), "제공사"),
        (str(s["free"]), "무료 모델"),
        (str(s["keyless"]), "키 없이 즉시"),
    ]
    cw, ch, gap = 180, 92, 14
    cx, cy = 72, 392
    f_val = font(BOLD, 36)
    f_lab = font(REG, 17)
    for val, lab in chips:
        rounded(d, [cx, cy, cx + cw, cy + ch], 12, fill=SURFACE, outline=BORDER2, width=1)
        d.text((cx + 16, cy + 10), val, font=f_val, fill=INK)
        d.text((cx + 16, cy + 58), lab, font=f_lab, fill=MUTED)
        cx += cw + gap

    # 하단 메타
    f_mono_s = font(MONO, 17)
    d.text((72, 522), "LIVE PROBE  " + s["kst"], font=f_mono_s, fill=MUTED)
    f_url = font(MONO_B, 19)
    d.text((72, 554), "yjun-free-ai.pages.dev", font=f_url, fill=ACCENT)
    f_note = font(REG, 17)
    d.text((72, 586), "무료 모델 변동 이메일 알림 · curl / Python 코드 · 자동 폴백 체인", font=f_note, fill=FAINT)

    # 오른쪽 probe.log 카드
    card_x0, card_y0, card_x1, card_y1 = 686, 106, 1150, 552
    rounded(d, [card_x0, card_y0 + 4, card_x1, card_y1 + 4], 18, fill=(238, 238, 234))
    rounded(d, [card_x0, card_y0, card_x1, card_y1], 18, fill=SURFACE, outline=BORDER2, width=1)
    # 헤더
    d.rounded_rectangle([card_x0, card_y0, card_x1, card_y0 + 46], radius=18, fill=(241, 241, 238))
    d.rectangle([card_x0 + 1, card_y0 + 28, card_x1 - 1, card_y0 + 46], fill=(241, 241, 238))
    d.line([(card_x0, card_y0 + 46), (card_x1, card_y0 + 46)], fill=BORDER, width=1)
    f_head = font(MONO_B, 16)
    d.text((card_x0 + 20, card_y0 + 14), "probe.log", font=f_head, fill=TEXT2)
    f_head_r = font(MONO, 14)
    d.text((card_x1 - 150, card_y0 + 16), "every 6h · auto", font=f_head_r, fill=FAINT)

    f_c = font(MONO, 16)
    f_cb = font(MONO_B, 16)
    lx = card_x0 + 22
    ly = card_y0 + 66
    lh = 31

    lines = [
        [("$ ", ACCENT), ("python3 probe.py", TEXT2)],
        [("catalogs   ", MUTED), (f"{s['catalogs']} / {s['catalogs_total']} ok", OK)],
        [("free       ", MUTED), (f"{s['free']} models", INK)],
        [("keyless    ", MUTED), (f"{s['chats_ok']} / {s['chats']} chat ok", OK)],
        [],
        [("[ok] ", OK), ("pollinations  200ms", TEXT2)],
        [("[ok] ", OK), ("ovh           11.77s", TEXT2)],
        [("[!!] ", WARN), ("kilo          874ms", TEXT2)],
        [],
        [("-> fallback ", ACCENT), ("groq -> openrouter", INK)],
    ]
    for parts in lines:
        if parts:
            x = lx
            for chunk, color in parts:
                fnt = f_cb if chunk.startswith(("$", "[", "->")) else f_c
                d.text((x, ly), chunk, font=fnt, fill=color)
                x += text_w(d, chunk, fnt)
        ly += lh

    # 카드 하단 구분선 + 캡션
    d.line([(card_x0 + 20, card_y1 - 56), (card_x1 - 20, card_y1 - 56)], fill=BORDER, width=1)
    f_cap = font(MONO, 14)
    d.text((card_x0 + 22, card_y1 - 40), "HTTP 200 · CORS * · no card", font=f_cap, fill=FAINT)

    img.save(OUT, "PNG", optimize=True)
    print("wrote", OUT, os.path.getsize(OUT), "bytes", img.size)


if __name__ == "__main__":
    main()
