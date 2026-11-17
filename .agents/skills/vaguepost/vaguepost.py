#!/usr/bin/env python3
"""Draw a Languid vaguepost scene as SVG.

Usage: python3 vaguepost.py <scene> > out.svg      (scenes: flower, skeets)
Add a scene by writing a function that returns SVG path markup and
registering it in SCENES. Everything is on a 200x200 viewBox.
"""
import sys

# Weights. Pen-thin: Cameron asked for thinner twice; don't go back up.
S = 2.25      # snail and props
T = 1.25      # ground and grass
DOT = 1.6     # dotted trails
GY = 144      # ground line y
PAPER, INK, MUTED = "#faf9f6", "#1c1a17", "#59544d"

# The Languid mark, tail-less: the foot starts where the shell meets it.
SPIRAL = "M24.12 32.05 L23.90 32.08 L23.68 32.12 L23.46 32.18 L23.24 32.26 L23.02 32.35 L22.80 32.46 L22.59 32.59 L22.38 32.73 L22.17 32.89 L21.98 33.06 L21.78 33.25 L21.60 33.45 L21.43 33.67 L21.27 33.90 L21.12 34.15 L20.98 34.41 L20.86 34.68 L20.76 34.96 L20.67 35.26 L20.59 35.56 L20.54 35.88 L20.50 36.20 L20.48 36.53 L20.48 36.86 L20.50 37.20 L20.54 37.54 L20.61 37.89 L20.69 38.23 L20.80 38.57 L20.93 38.92 L21.08 39.25 L21.25 39.59 L21.45 39.91 L21.67 40.23 L21.90 40.54 L22.16 40.84 L22.44 41.13 L22.75 41.40 L23.07 41.66 L23.40 41.90 L23.76 42.13 L24.14 42.34 L24.53 42.52 L24.93 42.69 L25.35 42.83 L25.78 42.95 L26.22 43.05 L26.68 43.12 L27.14 43.17 L27.61 43.19 L28.08 43.18 L28.56 43.14 L29.04 43.08 L29.52 42.99 L30.00 42.87 L30.48 42.72 L30.95 42.54 L31.42 42.33 L31.88 42.10 L32.33 41.83 L32.77 41.54 L33.19 41.22 L33.60 40.87 L34.00 40.49 L34.37 40.09 L34.72 39.67 L35.06 39.22 L35.37 38.75 L35.65 38.25 L35.91 37.74 L36.14 37.21 L36.34 36.66 L36.52 36.09 L36.66 35.52 L36.77 34.92 L36.84 34.32 L36.88 33.71 L36.89 33.10 L36.86 32.47 L36.80 31.85 L36.70 31.22 L36.56 30.60 L36.39 29.98 L36.18 29.37 L35.94 28.76 L35.66 28.16 L35.34 27.58 L34.99 27.01 L34.60 26.46 L34.18 25.92 L33.73 25.41 L33.24 24.92 L32.72 24.45 L32.18 24.01 L31.60 23.60 L31.00 23.22 L30.37 22.87 L29.72 22.55 L29.05 22.27 L28.36 22.03 L27.65 21.82 L26.92 21.65 L26.19 21.52 L25.44 21.44 L24.68 21.39 L23.91 21.39 L23.14 21.43 L22.37 21.52 L21.60 21.65 L20.83 21.82 L20.07 22.04 L19.32 22.30 L18.57 22.61 L17.85 22.96 L17.13 23.35 L16.44 23.78 L15.77 24.26 L15.12 24.78 L14.49 25.33 L13.90 25.93 L13.34 26.55 L12.80 27.22 L12.31 27.92 L11.85 28.65 L11.43 29.40 L11.05 30.19 L10.71 31.00 L10.42 31.83 L10.17 32.68 L9.97 33.55 L9.82 34.44 L9.72 35.34 L9.66 36.25 L9.66 37.16 L9.71 38.08 L9.81 39.00 L9.97 39.92 L10.17 40.83 L10.43 41.74 L10.74 42.63 L11.10 43.51 L11.51 44.38 L11.98 45.22 L12.49 46.04 L13.05 46.84 L13.65 47.61 L14.31 48.34 L15.00 49.04 L15.74 49.71 L16.52 50.34 L17.34 50.92 L18.19 51.47 L19.08 51.96 L19.99 52.41 L20.94 52.81 L21.91 53.16 L22.91 53.45 L23.92 53.69 L24.95 53.87 L26.00 54.00"
FOOT = "M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"
ANT = "M53 45 C53 39 56 35 57 31"

# Bottom of a thick stroke sits flush with the bottom of the thin ground.
BASE = GY - (S - T) / 2


def snail(x=47):
    return (f'<g transform="translate({x} {BASE - 54:.3f})">'
            f'<path d="{SPIRAL}"/><path d="{FOOT}"/><path d="{ANT}"/></g>')


def tuft(x):
    g = GY
    return (f'<path stroke-width="{T}" d="M{x} {g} Q{x-2} {g-4} {x-7} {g-6} '
            f'M{x} {g} Q{x} {g-5} {x} {g-8} M{x} {g} Q{x+2} {g-4} {x+7} {g-6}"/>')


def ground(x0=16, x1=186, tufts=(30, 176)):
    return f'<path d="M{x0} {GY} H{x1}" stroke-width="{T}"/>' + "".join(tuft(t) for t in tufts)


def flower():
    fx, fy, root = 97, 56, 128
    stem = f"M{root} {BASE} C{root} 89 132 34 111 36 C105 37 100 42 97 48"
    leaf = "M128.5 114 C134 104 144 104 148 108 C142 116 134 116 128.5 114"
    head = ("M102.00 55.12 C110.49 49.34 115.35 64.32 105.08 64.63 C113.21 70.91 100.47 80.17 97.00 70.50 "
            "C93.53 80.17 80.79 70.91 88.92 64.63 C78.65 64.32 83.51 49.34 92.00 55.12 C89.12 45.26 104.88 45.26 102.00 55.12 Z")
    return (snail() + f'<path d="{stem}"/><path d="{leaf}"/><path d="{head}"/>'
            + f'<circle cx="{fx}" cy="{fy + 6}" r="{S * 0.9}" fill="{INK}" stroke="none"/>'
            + ground(20, 172, (33, 150)))


def butterfly(bx, by, k=1.2, rot=-10):
    def wing(sx):
        f = lambda x: bx + sx * x * k
        g = lambda y: by + y * k
        up = f"M{bx} {by} C{f(2)} {g(-10)} {f(10)} {g(-15)} {f(14)} {g(-12)} C{f(17)} {g(-9)} {f(12)} {g(-2)} {bx} {by}"
        lo = f"M{bx} {by} C{f(10)} {g(0)} {f(12)} {g(6)} {f(9)} {g(9)} C{f(6)} {g(12)} {f(1)} {g(8)} {bx} {by}"
        return f'<path d="{up}"/><path d="{lo}"/>'
    return f'<g transform="rotate({rot} {bx} {by})">{wing(-1)}{wing(1)}</g>'


def skeets():
    x0, x1, top = 118, 162, 123
    mid = (x0 + x1) / 2
    env = f"M{x0} {top} H{x1} V{BASE} H{x0} Z"
    flap = f"M{x0} {top} L{mid} {top - 15} L{x1} {top}"
    seam = f"M{x0} {top} L{mid} {top + 11} L{x1} {top}"
    trail = f"M{mid} {top - 22} C142 90 124 88 120 78 C116 68 108 66 101 66"
    return (snail() + f'<path d="{env}"/><path d="{flap}"/><path d="{seam}"/>'
            + f'<path d="{trail}" stroke-width="{DOT}" stroke-dasharray="0 4.5"/>'
            + butterfly(92, 56) + ground())


SCENES = {"flower": flower, "skeets": skeets}


def page(body):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="1200" height="1200">
<rect width="100%" height="100%" fill="{PAPER}"/>
<g fill="none" stroke="{INK}" stroke-width="{S}" stroke-linecap="round" stroke-linejoin="round">{body}</g>
<text x="100" y="186" text-anchor="middle" font-family="Comfortaa" font-weight="500" font-size="6.2" fill="{MUTED}">Languid</text>
</svg>'''


if __name__ == "__main__":
    print(page(SCENES[sys.argv[1]]()))
