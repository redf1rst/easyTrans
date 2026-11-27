# -*- coding: utf-8 -*-
"""轻译 — 品牌图标生成器（1.5.2 沉浸双层翻译标识）

产出（与 manifest.json 里固定的路径一致）：
  icons/16.png / 32.png / 48.png / 128.png
  icons/logo.svg   矢量源（弹窗品牌栏、设置页、README）

设计理念（蓝色系 · 翻译与沉浸特征）：
  1. 底板：深邃通透的蓝色系线性渐变圆角方底（#1B6BFF → #003ECA），兼顾清爽感与水润景深。
  2. 后层（沉浸原文层）：左上偏移的冰蓝半透明圆角卡片 + 段落横线，象征原网页正文语境。
  3. 前层（双语译文层）：右下叠合的纯白圆角卡片，内部以饱满品牌蓝刻画极简「A / 文」翻译符号，
     直观传达「原文与译文双层对照、无界沉浸阅读」的核心特征，在 16px 工具栏至 128px 管理页均清晰锐利。

用法（Python + Pillow）：
  python generate.py
"""

from __future__ import annotations

import math
import os

from PIL import Image, ImageDraw

SIZES = (16, 32, 48, 128)
VIEWBOX = 128
HERE = os.path.dirname(os.path.abspath(__file__))

BG_TOP = (27, 107, 255)     # #1B6BFF
BG_BOT = (0, 62, 202)       # #003ECA
BRAND_BLUE = (0, 82, 232, 255)  # #0052E8


def make_gradient_bg(s: int) -> Image.Image:
    """生成带圆角抗锯齿遮罩的蓝色渐变底板。"""
    grad = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    px = grad.load()
    for y in range(s):
        ty = y / max(1, s - 1)
        for x in range(s):
            tx = x / max(1, s - 1)
            t = min(1.0, max(0.0, ty * 0.78 + tx * 0.22))
            r = round(BG_TOP[0] + (BG_BOT[0] - BG_TOP[0]) * t)
            g = round(BG_TOP[1] + (BG_BOT[1] - BG_TOP[1]) * t)
            b = round(BG_TOP[2] + (BG_BOT[2] - BG_TOP[2]) * t)
            px[x, y] = (r, g, b, 255)

    mask = Image.new("L", (s, s), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle([0, 0, s - 1, s - 1], radius=round(s * 0.235), fill=255)
    grad.putalpha(mask)
    return grad


def draw_round_line(draw: ImageDraw.ImageDraw, p0: tuple[float, float], p1: tuple[float, float], width: float, color: tuple[int, int, int, int]) -> None:
    """绘制两端圆头的抗锯齿线段。"""
    w = max(1, round(width))
    draw.line([p0, p1], fill=color, width=w)
    r = width / 2.0
    for cx, cy in (p0, p1):
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color)


def draw_mark(size: int, scale: int = 8) -> Image.Image:
    """以超采样绘制完整品牌图标（所有尺寸共用同一几何比例）。"""
    s = size * scale
    u = s / float(VIEWBOX)

    canvas = make_gradient_bg(s)

    # 1) 后层半透明原文卡片（左上）+ 原文行暗示
    back_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(back_layer)
    bdraw.rounded_rectangle(
        [15 * u, 16 * u, 85 * u, 74 * u],
        radius=15 * u,
        fill=(182, 218, 255, 112),
    )
    # 原文卡片顶部细高光描边与两道原文行纹理
    bdraw.rounded_rectangle(
        [27 * u, 28 * u, 68 * u, 35.5 * u],
        radius=3.75 * u,
        fill=(255, 255, 255, 215),
    )
    bdraw.rounded_rectangle(
        [27 * u, 42 * u, 54 * u, 49.5 * u],
        radius=3.75 * u,
        fill=(255, 255, 255, 165),
    )
    canvas = Image.alpha_composite(canvas, back_layer)

    # 2) 前层投影（轻柔深蓝投影增强层叠沉浸立体感）
    shadow_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow_layer)
    sdraw.rounded_rectangle(
        [37 * u, 44 * u, 113 * u, 114 * u],
        radius=17 * u,
        fill=(0, 26, 96, 68),
    )
    canvas = Image.alpha_composite(canvas, shadow_layer)

    # 3) 前层纯白译文卡片（右下）+ 内部蓝色「文/A」翻译标识
    front_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    fdraw = ImageDraw.Draw(front_layer)
    fdraw.rounded_rectangle(
        [39 * u, 40 * u, 113 * u, 110 * u],
        radius=16.5 * u,
        fill=(255, 255, 255, 255),
    )

    # 内部凝练的翻译字形：左侧紧凑「文」意象 + 右侧鲜明「A」字形，兼顾小尺寸辨识度
    # 左侧「文」字核心笔画（横、点、撇、捺）
    sw_wen = 5.8 * u
    draw_round_line(fdraw, (50 * u, 60 * u), (71 * u, 60 * u), sw_wen, BRAND_BLUE)
    draw_round_line(fdraw, (60.5 * u, 51.5 * u), (60.5 * u, 60 * u), sw_wen, BRAND_BLUE)
    draw_round_line(fdraw, (66.5 * u, 60.5 * u), (50.5 * u, 90 * u), sw_wen, BRAND_BLUE)
    draw_round_line(fdraw, (53.5 * u, 67.5 * u), (69.5 * u, 90 * u), sw_wen, BRAND_BLUE)

    # 右侧「A」字笔画（左斜、右斜、横梁）
    sw_a = 6.0 * u
    draw_round_line(fdraw, (88.5 * u, 54 * u), (76.5 * u, 92 * u), sw_a, BRAND_BLUE)
    draw_round_line(fdraw, (88.5 * u, 54 * u), (100.5 * u, 92 * u), sw_a, BRAND_BLUE)
    draw_round_line(fdraw, (80.5 * u, 80.5 * u), (96.5 * u, 80.5 * u), 5.4 * u, BRAND_BLUE)

    canvas = Image.alpha_composite(canvas, front_layer)
    return canvas


def make_png(size: int, path: str) -> None:
    scale = 16 if size <= 32 else 8
    draw_mark(size, scale).resize((size, size), Image.Resampling.LANCZOS).save(
        path, optimize=True
    )


def logo_svg() -> str:
    """生成与 PNG 完全同构的高清蓝色系矢量 Logo。"""
    return """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="轻译">
  <title>轻译</title>
  <defs>
    <linearGradient id="qy-bg" x1="0" y1="0" x2="0.28" y2="1">
      <stop offset="0%" stop-color="#1B6BFF"/>
      <stop offset="100%" stop-color="#003ECA"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="30" fill="url(#qy-bg)"/>
  <rect x="15" y="16" width="70" height="58" rx="15" fill="#B6DAFF" fill-opacity="0.44"/>
  <rect x="27" y="28" width="41" height="7.5" rx="3.75" fill="#FFFFFF" fill-opacity="0.85"/>
  <rect x="27" y="42" width="27" height="7.5" rx="3.75" fill="#FFFFFF" fill-opacity="0.65"/>
  <rect x="37" y="44" width="76" height="70" rx="17" fill="#001A60" fill-opacity="0.26"/>
  <rect x="39" y="40" width="74" height="70" rx="16.5" fill="#FFFFFF"/>
  <g fill="none" stroke="#0052E8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M50 60H71M60.5 51.5V60M66.5 60.5L50.5 90M53.5 67.5L69.5 90" stroke-width="5.8"/>
    <path d="M76.5 92L88.5 54L100.5 92" stroke-width="6"/>
    <path d="M80.5 80.5H96.5" stroke-width="5.4"/>
  </g>
</svg>
"""


def main() -> None:
    for size in SIZES:
        make_png(size, os.path.join(HERE, f"{size}.png"))
    with open(os.path.join(HERE, "logo.svg"), "w", encoding="utf-8", newline="\n") as handle:
        handle.write(logo_svg())
    print("generated:", ", ".join(f"{size}.png" for size in SIZES), "+ logo.svg")


if __name__ == "__main__":
    main()
