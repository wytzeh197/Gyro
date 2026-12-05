#!/usr/bin/env python3
"""Draw the terminal box/block font (U+2500-259F). Needs fontTools.

xterm's DOM renderer takes these glyphs from a font. Geist Mono has none, and
system fallbacks are shorter than its cell, which splits TUI borders and logos.
These fill a Geist Mono cell and overshoot it vertically; xterm clips each row.
"""
import math
import unicodedata
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

W, ASC, DESC = 600, 1005, -295  # Geist Mono's cell at 1000 units per em
H = ASC - DESC
CX, CY = W / 2, (ASC + DESC) / 2
OX, OY = 12, 90  # overshoot that hides rounding seams between cells
LIGHT, HEAVY, GAP = 84, 168, 100
OUT = Path(__file__).parent.parent / "packages/ui/src/assets/fonts/gyro-terminal-glyphs.woff"


def poly(pen, points):
    area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, points[1:] + points[:1]))
    if area > 0:  # one winding direction, so overlapping strokes never cancel
        points = points[::-1]
    pen.moveTo(tuple(map(round, points[0])))
    for point in points[1:]:
        pen.lineTo(tuple(map(round, point)))
    pen.closePath()


def rect(pen, x0, y0, x1, y1):
    poly(pen, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)])


def cell(pen, x0, y0, x1, y1):
    """Rectangle in cell fractions (y up); outer edges overshoot."""
    rect(
        pen,
        -OX if x0 == 0 else x0 * W,
        DESC - OY if y0 == 0 else DESC + y0 * H,
        W + OX if x1 == 1 else x1 * W,
        ASC + OY if y1 == 1 else DESC + y1 * H,
    )


def arms(name):
    """'DOWN LIGHT AND RIGHT HEAVY' -> {'D': 'LIGHT', 'R': 'HEAVY'}."""
    weights = {"LIGHT": "LIGHT", "HEAVY": "HEAVY", "DOUBLE": "DOUBLE", "SINGLE": "LIGHT"}
    sides = {"UP": "U", "DOWN": "D", "LEFT": "L", "RIGHT": "R", "VERTICAL": "UD", "HORIZONTAL": "LR"}
    words = name.replace("BOX DRAWINGS ", "").split()
    result = {}
    if words[0] in weights:
        # A leading weight covers everything until another one appears.
        weight, rest = weights[words[0]], words[1:]
        for word in rest:
            if word in weights:
                weight = weights[word]
            for side in sides.get(word, ""):
                result[side] = weight
    else:
        waiting = []
        for word in words:
            if word in sides:
                waiting += sides[word]
            elif word in weights:
                for side in waiting:
                    result[side] = weights[word]
                waiting = []
    return result


def box(pen, side):
    def half(which):
        weights = {side.get(s) for s in which} - {None}
        if "DOUBLE" in weights:
            return GAP + LIGHT / 2
        return (HEAVY if "HEAVY" in weights else LIGHT) / 2 if weights else 0

    for s, weight in side.items():
        horizontal = s in "LR"
        low = s in "LD"
        across = "UD" if horizontal else "LR"
        reach = half(across)
        tracks = [(-GAP, LIGHT), (GAP, LIGHT)] if weight == "DOUBLE" else [(0, HEAVY if weight == "HEAVY" else LIGHT)]
        for offset, thick in tracks:
            # A double stroke stops at the near crossing line when that side
            # has a branch, and runs to the far line around an outer corner.
            stop = reach
            if "DOUBLE" in {side.get(a) for a in across}:
                toward = ("U" if offset > 0 else "D") if horizontal else ("R" if offset > 0 else "L")
                opposite = {"L": "R", "R": "L", "U": "D", "D": "U"}
                if weight == "DOUBLE":
                    if side.get(toward):
                        stop = -(GAP - LIGHT / 2)
                elif all(side.get(a) for a in across) and not side.get(opposite[s]):
                    stop = -(GAP - LIGHT / 2)
            if horizontal:
                x0, x1 = (-OX, CX + stop) if low else (CX - stop, W + OX)
                rect(pen, x0, CY + offset - thick / 2, x1, CY + offset + thick / 2)
            else:
                y0, y1 = (DESC - OY, CY + stop) if low else (CY - stop, ASC + OY)
                rect(pen, CX + offset - thick / 2, y0, CX + offset + thick / 2, y1)


def arc(pen, down, right):
    radius, t = W / 2, LIGHT / 2
    sx, sy = (1 if right else -1), (-1 if down else 1)
    ox, oy = CX + sx * radius, CY + sy * radius
    steps = [math.pi / 2 * i / 12 for i in range(13)]
    ring = lambda r: [(ox - sx * r * math.cos(a), oy - sy * r * math.sin(a)) for a in steps]
    poly(pen, ring(radius + t) + ring(radius - t)[::-1])
    rect(pen, *((W - 1, CY - t, W + OX, CY + t) if right else (-OX, CY - t, 1, CY + t)))
    y0, y1 = (DESC - OY, oy + 1) if down else (oy - 1, ASC + OY)
    rect(pen, CX - t, y0, CX + t, y1)


def diagonal(pen, rising):
    t = LIGHT / 2 * math.hypot(W, H) / H
    a, b = (0, W) if rising else (W, 0)
    poly(pen, [(a - t, DESC), (a + t, DESC), (b + t, ASC), (b - t, ASC)])


def dashes(pen, count, heavy, horizontal):
    thick = (HEAVY if heavy else LIGHT) / 2
    span = W if horizontal else H
    for i in range(count):
        start, end = span * (i + 0.2) / count, span * (i + 0.8) / count
        if horizontal:
            rect(pen, start, CY - thick, end, CY + thick)
        else:
            rect(pen, CX - thick, DESC + start, CX + thick, DESC + end)


QUADRANTS = {
    0x2596: "c", 0x2597: "d", 0x2598: "a", 0x2599: "acd", 0x259A: "ad",
    0x259B: "abc", 0x259C: "abd", 0x259D: "b", 0x259E: "bc", 0x259F: "bcd",
}


def block(pen, code):
    if code == 0x2580:
        cell(pen, 0, 0.5, 1, 1)
    elif code <= 0x2588:
        cell(pen, 0, 0, 1, (code - 0x2580) / 8)
    elif code <= 0x258F:
        cell(pen, 0, 0, (0x2590 - code) / 8, 1)
    elif code == 0x2590:
        cell(pen, 0.5, 0, 1, 1)
    elif code <= 0x2593:
        columns, lines = 4, 8
        for x in range(columns):
            for y in range(lines):
                odd = (x + y) % 2
                on = {0x2591: not odd and y % 2 == 0, 0x2592: not odd, 0x2593: not odd or y % 2 == 0}[code]
                if on:
                    rect(pen, x * W / columns, DESC + y * H / lines, (x + 1) * W / columns, DESC + (y + 1) * H / lines)
    elif code == 0x2594:
        cell(pen, 0, 7 / 8, 1, 1)
    elif code == 0x2595:
        cell(pen, 7 / 8, 0, 1, 1)
    else:
        spots = {"a": (0, 0.5, 0.5, 1), "b": (0.5, 0.5, 1, 1), "c": (0, 0, 0.5, 0.5), "d": (0.5, 0, 1, 0.5)}
        for quadrant in QUADRANTS[code]:
            cell(pen, *spots[quadrant])


def draw(code):
    pen = TTGlyphPen(None)
    name = unicodedata.name(chr(code))
    if code >= 0x2580:
        block(pen, code)
    elif "DASH" in name:
        count = {"DOUBLE": 2, "TRIPLE": 3, "QUADRUPLE": 4}[name.split()[3]]
        dashes(pen, count, "HEAVY" in name, "HORIZONTAL" in name)
    elif "ARC" in name:
        arc(pen, "DOWN" in name, "RIGHT" in name)
    elif "DIAGONAL" in name:
        if code != 0x2572:
            diagonal(pen, True)
        if code != 0x2571:
            diagonal(pen, False)
    else:
        box(pen, arms(name))
    return pen.glyph()


codes = range(0x2500, 0x25A0)
names = {code: f"uni{code:04X}" for code in codes}
glyphs = {".notdef": TTGlyphPen(None).glyph(), **{names[c]: draw(c) for c in codes}}
font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder(list(glyphs))
font.setupCharacterMap({c: names[c] for c in codes})
font.setupGlyf(glyphs)
font.setupHorizontalMetrics({n: (W, getattr(g, "xMin", 0) or 0) for n, g in glyphs.items()})
font.setupHorizontalHeader(ascent=ASC, descent=DESC)
font.setupNameTable({"familyName": "Gyro Terminal Glyphs", "styleName": "Regular"})
font.setupOS2(sTypoAscender=ASC, sTypoDescender=DESC, sTypoLineGap=0, usWinAscent=ASC + OY, usWinDescent=-DESC + OY)
font.setupPost(isFixedPitch=1)
font.font["head"].created = font.font["head"].modified = 0  # reproducible output
font.font.recalcTimestamp = False
font.font.flavor = "woff"
font.save(OUT)
print(OUT, OUT.stat().st_size)
