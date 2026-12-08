"""Draws every ned icon from one geometry: app icons, tray glyphs, the site favicon and og image.

    python -I src-tauri/icons/source/make_icons.py

Needs Pillow. Each size is drawn on its own (supersampled, with strokes that never get thinner than
what reads at that size) rather than scaled down from the big one, so 16 px stays sharp.
"""

import io
import os
import struct
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ICONS = os.path.dirname(HERE)
ROOT = os.path.dirname(os.path.dirname(ICONS))
SITE = os.path.join(ROOT, "site", "public")

ACCENT = (56, 189, 248)
INK = (230, 232, 235)
TILE = (17, 19, 23)
SS = 8  # supersampling factor


def bezier(p0, p1, p2, p3, n=96):
    out = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        out.append(
            (
                u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
                u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1],
            )
        )
    return out


def stroke(draw, points, width, fill):
    """A round-capped stroke along `points`, stamped as discs so the curve edge stays smooth."""
    r = width / 2
    dense = [points[0]]
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        steps = max(1, int(((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5 / max(1.0, r / 4)))
        dense += [(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps) for i in range(1, steps + 1)]
    for x, y in dense:
        draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)


def layout(A, snap):
    """The mark inside an A x A square, in final pixels. Small sizes snap every edge to the pixel
    grid so 16 px stays crisp; big sizes keep exact proportions."""
    R = (lambda v: float(round(v))) if snap else (lambda v: v)
    s = max(1.0, R(A * 0.06))  # screen outline
    p = max(2.0 if A <= 24 else 1.0, R(A * 0.09))  # portal stroke
    gap = max(2.0, R(A * 0.08))
    w = float(int((A - gap) / 2)) if snap else (A - gap) / 2
    x0 = R((A - (2 * w + gap)) / 2)
    neck = max(1.0, R(A * 0.07))
    hs = R(w * 0.72)
    foot_bottom = A
    y_bottom = foot_bottom - s - neck
    y_top = y_bottom - hs
    lit_top = y_top - (p - s)
    y_arc = max(0.0, lit_top - max(4.0 if snap else 0, R(A * 0.30)))
    screens = [(x0, x0 + w), (x0 + w + gap, x0 + 2 * w + gap)]
    return dict(s=s, p=p, w=w, screens=screens, y_top=y_top, y_bottom=y_bottom, lit_top=lit_top,
                y_arc=y_arc, neck=neck, foot_bottom=foot_bottom, R=R, top=y_arc, height=foot_bottom - y_arc)


def mark(img, origin, A, screen_ink, portal_ink, snap):
    """Two monitors side by side. Part of each top edge is lit in the portal colour and an arch
    joins the two lit edges: leave one screen there and come out of the other.

    `origin` and `A` are in final pixels; drawing happens on the supersampled `img`.
    """
    L = layout(A, snap)
    R = L["R"]
    ox, oy = origin
    oy = oy - L["top"] + R((A - L["height"]) / 2)
    draw = ImageDraw.Draw(img)
    k = SS

    def box(x0, y0, x1, y1):
        return ((ox + x0) * k, (oy + y0) * k, (ox + x1) * k - 1, (oy + y1) * k - 1)

    s, p, w = L["s"], L["p"], L["w"]
    rs = max(1.0, R(A * 0.045)) * k
    for x0, x1 in L["screens"]:
        draw.rounded_rectangle(box(x0, L["y_top"], x1, L["y_bottom"]), radius=rs, outline=screen_ink, width=int(s * k))
        c = R(x0 + (w - s) / 2)
        draw.rectangle(box(c, L["y_bottom"], c + s, L["foot_bottom"]), fill=screen_ink)
        fw = max(3.0, R(w * 0.5))
        if snap and (fw - s) % 2:
            fw += 1
        f0 = c + s / 2 - fw / 2
        draw.rectangle(box(f0, L["foot_bottom"] - s, f0 + fw, L["foot_bottom"]), fill=screen_ink)
    # Lit edges and the arch between them, drawn on their own layer so the arch stops at the edges.
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    centres = []
    for x0, x1 in L["screens"]:
        inset = max(s, R(w * 0.14))
        ld.rectangle(box(x0 + inset, L["lit_top"], x1 - inset, L["y_top"] + s), fill=portal_ink)
        centres.append(R(x0 + (w - p) / 2))
    radius = max(2.0, R(A * (0.18 if snap else 0.26))) * k
    arch = box(centres[0], L["y_arc"], centres[1] + p, L["lit_top"] + A)
    ld.rounded_rectangle(arch, radius=radius, outline=portal_ink, width=int(p * k))
    cut = Image.new("L", img.size, 0)
    ImageDraw.Draw(cut).rectangle((0, 0, img.size[0], (oy + L["y_top"] + s) * k - 1), fill=255)
    layer.putalpha(Image.composite(layer.getchannel("A"), Image.new("L", img.size, 0), cut))
    img.alpha_composite(layer)


def superellipse_mask(w, inset, n=5.0):
    """macOS continuous-corner squircle filling the square between `inset` and `w - inset`."""
    mask = Image.new("L", (w, w), 0)
    d = ImageDraw.Draw(mask)
    a = (w - 2 * inset) / 2
    c = w / 2
    pts = []
    import math

    for i in range(720):
        t = 2 * math.pi * i / 720
        ct, st = math.cos(t), math.sin(t)
        x = c + a * (abs(ct) ** (2 / n)) * (1 if ct >= 0 else -1)
        y = c + a * (abs(st) ** (2 / n)) * (1 if st >= 0 else -1)
        pts.append((x, y))
    d.polygon(pts, fill=255)
    return mask


def app_icon(size, shape="tile"):
    """The coloured app icon. `tile` is the Windows rounded square, `mac` the macOS squircle on its
    1024 grid (824 body, 100 margin)."""
    W = size * SS
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    snap = size <= 48
    if shape == "mac":
        inset = size * 100 / 1024
        body = Image.new("RGBA", (W, W), TILE + (255,))
        img.paste(body, (0, 0), superellipse_mask(W, inset * SS))
        A = (size - 2 * inset) * 0.70
        origin = ((size - A) / 2, (size - A) / 2)
    else:
        d = ImageDraw.Draw(img)
        d.rounded_rectangle((0, 0, W - 1, W - 1), radius=W * 0.22, fill=TILE + (255,))
        pad = max(2, round(size * 0.14)) if snap else size * 0.15
        A = size - 2 * pad
        origin = (pad, pad)
    mark(img, origin, A, INK + (255,), ACCENT + (255,), snap)
    return img.resize((size, size), Image.LANCZOS) if not snap else img.resize((size, size), Image.BOX)


def glyph(size, ink, alpha=255):
    """The monochrome tray glyph: the same mark in one colour, no tile."""
    W = size * SS
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    mark(img, (0, 0), size, ink + (255,), ink + (255,), True)
    img = img.resize((size, size), Image.BOX)
    if alpha != 255:
        r, g, b, a = img.split()
        a = a.point(lambda v: v * alpha // 255)
        img = Image.merge("RGBA", (r, g, b, a))
    return img


def png_bytes(img):
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def write_ico(path, images):
    """ICO with a PNG per size, so each size is the one drawn for it."""
    entries = [(img.width, png_bytes(img)) for img in images]
    out = struct.pack("<HHH", 0, 1, len(entries))
    offset = 6 + 16 * len(entries)
    for w, data in entries:
        dim = 0 if w >= 256 else w
        out += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    for _, data in entries:
        out += data
    with open(path, "wb") as f:
        f.write(out)


def write_icns(path):
    """ICNS from PNG members, each drawn at its own size."""
    members = [
        (b"icp4", 16), (b"icp5", 32), (b"icp6", 64), (b"ic07", 128), (b"ic08", 256),
        (b"ic09", 512), (b"ic10", 1024), (b"ic11", 32), (b"ic12", 64), (b"ic13", 256), (b"ic14", 512),
    ]
    body = b""
    for tag, size in members:
        data = png_bytes(app_icon(size, "mac"))
        body += tag + struct.pack(">I", len(data) + 8) + data
    with open(path, "wb") as f:
        f.write(b"icns" + struct.pack(">I", len(body) + 8) + body)


def og_image(path):
    W, H = 1200, 630
    img = Image.new("RGBA", (W * 2, H * 2), (10, 10, 11, 255))
    d = ImageDraw.Draw(img)
    for x in range(0, W * 2, 48):
        for y in range(0, H * 2, 48):
            d.ellipse((x + 23, y + 23, x + 25, y + 25), fill=(30, 31, 34, 255))
    icon = app_icon(512).resize((360, 360), Image.LANCZOS)
    img.alpha_composite(icon, (160, 2 * H // 2 - 180 - 40))
    fonts = os.path.join(SITE, "fonts")
    try:
        title = ImageFont.truetype(os.path.join(HERE, "Inter-SemiBold.ttf"), 220)
    except OSError:
        title = ImageFont.truetype("segoeuib.ttf", 220)
    try:
        sub = ImageFont.truetype("segoeui.ttf", 64)
    except OSError:
        sub = title
    d.text((600, 330), "ned", font=title, fill=(237, 237, 239, 255))
    d.text((608, 640), "Link any monitor edge to any other.", font=sub, fill=(138, 143, 152, 255))
    d.text((608, 730), "Windows and macOS", font=sub, fill=ACCENT + (255,))
    img.convert("RGB").resize((W, H), Image.LANCZOS).save(path, optimize=True)
    _ = fonts


def main():
    tile = lambda s: app_icon(s, "tile")
    mac = lambda s: app_icon(s, "mac")
    # Windows .ico: exe, installer, taskbar, Alt-Tab, title bar.
    write_ico(os.path.join(ICONS, "icon.ico"), [tile(s) for s in (16, 20, 24, 32, 40, 48, 64, 256)])
    write_icns(os.path.join(ICONS, "icon.icns"))
    # Tauri PNGs. The bundle's PNGs are used on Linux and as the window icon, so they use the tile.
    for name, size in [("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256), ("icon.png", 512)]:
        tile(size).save(os.path.join(ICONS, name))
    for size in (30, 44, 71, 89, 107, 142, 150, 284, 310):
        tile(size).save(os.path.join(ICONS, f"Square{size}x{size}Logo.png"))
    tile(50).save(os.path.join(ICONS, "StoreLogo.png"))
    # Tray: white for dark taskbars, black for light ones, each with a dimmed "off" twin.
    tray = os.path.join(ICONS, "tray")
    os.makedirs(tray, exist_ok=True)
    for name, ink in (("white", (255, 255, 255)), ("black", (0, 0, 0))):
        for s in (16, 20, 24, 32):
            glyph(s, ink).save(os.path.join(tray, f"{name}-{s}.png"))
            glyph(s, ink, 102).save(os.path.join(tray, f"{name}-{s}-off.png"))
    # macOS menu bar: a template image (black + alpha), 18 pt drawn at 2x.
    glyph(36, (0, 0, 0)).save(os.path.join(tray, "mac-template.png"))
    glyph(36, (0, 0, 0), 89).save(os.path.join(tray, "mac-template-off.png"))
    # Site.
    if os.path.isdir(SITE):
        tile(32).save(os.path.join(SITE, "favicon.png"))
        mac(180).save(os.path.join(SITE, "apple-touch-icon.png"))
        write_ico(os.path.join(SITE, "favicon.ico"), [tile(s) for s in (16, 32, 48)])
        og_image(os.path.join(SITE, "img", "og.png"))
    print("icons written")


if __name__ == "__main__":
    sys.exit(main())
