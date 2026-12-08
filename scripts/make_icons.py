#!/usr/bin/env python3
"""habilog の PWA アイコン PNG を標準ライブラリのみで生成する。

外部ライブラリ（PIL/sharp/rsvg 等）が無い環境でも動くよう、RGBA ピクセルバッファへ
直接描画し、zlib で圧縮して PNG を手書きで出力する。
icon.svg と同系統のデザイン（角丸の水色スクエア＋白い草バー＋白い h）。
"""

import struct
import zlib
import os

# 配色（ライトUI準拠）。
SKY_TOP = (56, 189, 248)   # #38BDF8
SKY_BOTTOM = (14, 165, 233)  # #0EA5E9
WHITE = (255, 255, 255)


def _lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def _rounded_rect_mask(x, y, w, h, r, px, py):
    """点(px,py)が角丸矩形の内側なら True。"""
    if px < x or px >= x + w or py < y or py >= y + h:
        return False
    # 角の円形判定。
    corners = [
        (x + r, y + r), (x + w - r, y + r),
        (x + r, y + h - r), (x + w - r, y + h - r),
    ]
    inside_x = x + r <= px < x + w - r
    inside_y = y + r <= py < y + h - r
    if inside_x or inside_y:
        return True
    for cx, cy in corners:
        if (px < x + r or px >= x + w - r) and (py < y + r or py >= y + h - r):
            # この象限の角中心を選ぶ。
            ccx = x + r if px < x + r else x + w - r
            ccy = y + r if py < y + r else y + h - r
            return (px - ccx) ** 2 + (py - ccy) ** 2 <= r * r
    return True


def render(size, maskable=False):
    """size×size の RGBA バイト列を返す。"""
    s = size
    # マスカブルは安全領域確保のため図形を少し内側に。
    inset = int(s * 0.12) if maskable else 0
    buf = bytearray(s * s * 4)

    # スケール係数（512 基準のデザインを size に合わせる）。
    k = s / 512.0

    def scaled(v):
        return v * k

    # 角丸スクエアの角丸半径。
    bg_r = int(scaled(112))

    # 白いバー（草グラフ風）: (x, y, w, h)。
    bars = [
        (150, 300, 42, 70),
        (235, 250, 42, 120),
        (320, 190, 42, 180),
    ]
    # 白い h（簡易に矩形の組み合わせで表現）。
    # 左の縦棒＋右の縦棒＋つなぎの横棒＋上部の丸み部分を矩形近似。
    h_bars = [
        (150, 150, 40, 220),   # 左縦棒
        (280, 240, 40, 130),   # 右縦棒
        (150, 240, 170, 40),   # つなぎ（アーチ下辺）
    ]

    for py in range(s):
        t = py / (s - 1)
        grad = _lerp(SKY_TOP, SKY_BOTTOM, t)
        for px in range(s):
            idx = (py * s + px) * 4
            # 背景の角丸スクエア（maskable は inset ぶん内側）。
            in_bg = _rounded_rect_mask(inset, inset, s - 2 * inset, s - 2 * inset,
                                       max(1, int(bg_r * (1 - inset / s * 2))), px, py)
            if not in_bg:
                # 透明。
                buf[idx + 3] = 0
                continue
            color = grad
            # バー（白・やや透過）。
            is_white = False
            for (bx, by, bw, bh) in bars:
                X, Y, W, H = scaled(bx), scaled(by), scaled(bw), scaled(bh)
                X += inset; Y += inset * 0  # バーは中央寄りなので inset は X のみ軽く
                if X <= px < X + W and Y <= py < Y + H:
                    is_white = True
                    break
            for (bx, by, bw, bh) in h_bars:
                X, Y, W, H = scaled(bx), scaled(by), scaled(bw), scaled(bh)
                if X <= px < X + W and Y <= py < Y + H:
                    is_white = True
                    break
            if is_white:
                color = WHITE
            buf[idx] = color[0]
            buf[idx + 1] = color[1]
            buf[idx + 2] = color[2]
            buf[idx + 3] = 255
    return bytes(buf)


def write_png(path, size, maskable=False):
    raw = render(size, maskable)
    s = size
    # PNG のスキャンライン（各行頭にフィルタタイプ 0）。
    stride = s * 4
    out = bytearray()
    for y in range(s):
        out.append(0)
        out.extend(raw[y * stride:(y + 1) * stride])
    compressed = zlib.compress(bytes(out), 9)

    def chunk(typ, data):
        c = struct.pack(">I", len(data)) + typ + data
        crc = zlib.crc32(typ + data) & 0xFFFFFFFF
        return c + struct.pack(">I", crc)

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", s, s, 8, 6, 0, 0, 0)  # 8bit, RGBA
    png = sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)
    print(f"wrote {path} ({len(png)} bytes)")


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    icons = os.path.join(here, "..", "frontend", "icons")
    os.makedirs(icons, exist_ok=True)
    write_png(os.path.join(icons, "icon-192.png"), 192)
    write_png(os.path.join(icons, "icon-512.png"), 512)
    write_png(os.path.join(icons, "icon-maskable-512.png"), 512, maskable=True)
    # iOS 用 apple-touch-icon（180x180 推奨）。
    write_png(os.path.join(icons, "apple-touch-icon.png"), 180)


if __name__ == "__main__":
    main()
