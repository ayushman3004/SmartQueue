"""Build the documentation atlas from the guide and the 12 editable Mermaid files.

Python 3.10+, ReportLab and Poppler (pdftoppm). No application imports or network.
The constrained Mermaid subset and %% row metadata let print and SVG share the
same routing. Refuse unknown syntax or nonadjacent edges instead of losing data.
"""
from pathlib import Path
from xml.etree import ElementTree as ET
from html import escape
from subprocess import run
from math import sin, hypot, exp
import re
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.lib.colors import HexColor

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
GUIDE = HERE.parent / 'serveq-workflow-architecture.md'
PDF = ROOT / 'output/pdf/serveq-architecture.pdf'
W, H, L = 1440, 1018, 60
R = W - L
PAPER, INK, SUB, LINE, PINE = '#FFFFFF', '#103631', '#40595A', '#CBDAD5', '#073F35'
GREEN, AQUA, MINT = '#006B50', '#72E0AD', '#E6F5EE'
REG, BOLD, MONO, DISPLAY = 'Helvetica', 'Helvetica-Bold', 'Courier-Bold', 'Times-Italic'
COLORS = {
    'live': ('#E6F5EE', '#076449', 'Implemented'), 'ai': ('#EAF2FF', '#174F9D', 'Scribe'),
    'db': ('#F1EDFF', '#6244A0', 'Storage'), 'ext': ('#FFF2DE', '#93460B', 'External'),
    'guard': ('#FDECEC', '#AA303E', 'Security / privacy'), 'future': ('#EEF1F4', '#505E6C', 'Future option'),
}


def clean(s):
    return re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', s.replace('**', '').replace('`', '')).strip()


def wrap(s, font, size, width):
    lines = []
    for word in s.split():
        if stringWidth(word, font, size) > width:
            raise ValueError(f'Unbreakable label: {word} for width {width}')
        if lines and stringWidth(lines[-1] + ' ' + word, font, size) <= width:
            lines[-1] += ' ' + word
        else:
            lines.append(word)
    return lines


class Page:
    """Draw once, optionally mirroring a vector PDF figure as standalone SVG."""
    def __init__(self, canvas, number, total, title, key, svg=None):
        self.c, self.n, self.total, self.svg = canvas, number, total, svg
        self.xml = []
        canvas.bookmarkPage(key)
        canvas.addOutlineEntry(title, key)
        self.box(0, 0, W, H, PAPER)

    def box(self, x, y, w, h, fill, border=None, radius=0, thickness=1):
        self.c.setFillColor(HexColor(fill))
        if border:
            self.c.setStrokeColor(HexColor(border))
            self.c.setLineWidth(thickness)
        self.c.roundRect(x, H-y-h, w, h, radius, fill=1, stroke=int(bool(border)))
        self.xml.append(f'<rect x="{x:g}" y="{y:g}" width="{w:g}" height="{h:g}" rx="{radius}" fill="{fill}" stroke="{border or "none"}" stroke-width="{thickness}"/>')

    def dot(self, x, y, r, color):
        self.c.setFillColor(HexColor(color))
        self.c.circle(x, H-y, r, fill=1, stroke=0)
        self.xml.append(f'<circle cx="{x:g}" cy="{y:g}" r="{r:g}" fill="{color}"/>')

    def line(self, a, b, color=LINE, weight=1, dash=False):
        self.c.setLineWidth(weight)
        self.c.setStrokeColor(HexColor(color))
        self.c.setDash([6, 5] if dash else [])
        self.c.line(a[0], H-a[1], b[0], H-b[1])
        self.c.setDash([])
        self.xml.append(f'<line x1="{a[0]:g}" y1="{a[1]:g}" x2="{b[0]:g}" y2="{b[1]:g}" stroke="{color}" stroke-width="{weight}" stroke-dasharray="{"6 5" if dash else "none"}"/>')

    def text(self, x, y, s, size=18, font=REG, color=INK, align='start', limit=None):
        width = stringWidth(s, font, size)
        left = x - width * {'start': 0, 'middle': .5, 'end': 1}[align]
        if left < -.01 or left + width > W + .01 or y > H or y < size*.65 or (limit and width > limit+.01):
            raise ValueError(f'Page {self.n} text overflow: {s!r} ({width:.1f} / {limit})')
        s.encode('cp1252')
        self.c.setFont(font, size)
        self.c.setFillColor(HexColor(color))
        self.c.drawString(left, H-y, s)
        family = 'Courier New, monospace' if font == MONO else 'Arial, Helvetica, sans-serif'
        bold = '700' if font in (BOLD, MONO) else '400'
        self.xml.append(f'<text x="{x:g}" y="{y:g}" text-anchor="{align}" font-family="{family}" font-weight="{bold}" font-size="{size:g}" fill="{color}">{escape(s)}</text>')

    def logo(self, x, y, scale=1, reverse=False):
        for pt in ET.parse(ROOT / 'public/favicon.svg').getroot():
            cx, cy, r = (float(pt.get(k)) for k in ('cx', 'cy', 'rx'))
            self.dot(x+scale*(cx+81)/22, y+scale*(cy+75)/22, scale*r/22,
                     AQUA if reverse else pt.get('fill'))
        self.text(x+scale*47, y+scale*30, 'ServeQ', scale*28, BOLD, PAPER if reverse else PINE)

    def chrome(self, section, label, title, fig=False):
        self.logo(L-3, 25)
        self.text(L+176, 51, 'SYSTEM ARCHITECTURE', 15, BOLD, GREEN)
        self.text(R, 51, section.upper()+'    /    '+label, 16, MONO, GREEN, 'end')
        self.line((L, 78), (R, 78), LINE, 1.5)
        self.text(L, 137, title, 43 if fig else 45, BOLD, INK, limit=R-L)
        self.line((L, 958), (R, 958))
        self.text(L, 990, 'ServeQ     /     Architecture review     /     16 December 2026', 15, REG, SUB)
        if fig:
            self.text(R, 990, f"{label}    /    {self.n:02} OF {self.total:02}", 15, MONO, GREEN, 'end')
        else:
            self.text(R, 990, f'{self.n:02}    /    {self.total:02}', 16, MONO, GREEN, 'end')
        self.c.linkRect('Contents', 'contents', (L, H-69, L+410, H-17), relative=0, thickness=0)

    def arrow(self, a, b, color=SUB, both=False, dash=False):
        self.line(a, b, color, 2.1, dash)
        for (x, y), (u, v) in ([(a, b), (b, a)] if both else [(a, b)]):
            d = hypot(u-x, v-y)
            dx, dy = (u-x)/d, (v-y)/d
            for sign in (1, -1):
                self.line((u-9*dx+sign*5*dy, v-9*dy-sign*5*dx), (u, v), color, 2.3)

    def export(self, title, desc):
        raw = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W*2}" height="{H*2}" viewBox="0 0 {W} {H}" role="img" aria-labelledby="title desc">\n'
               f'<title id="title">{escape(title)}</title>\n<desc id="desc">{escape(desc)}</desc>\n'
               + '\n'.join(self.xml) + '\n</svg>\n')
        ET.fromstring(raw)
        self.svg.write_text(raw, encoding='utf-8')


def parse_figure(path):
    lines = path.read_text(encoding='utf-8').splitlines()
    def meta(key):
        return next(s[len(key)+4:] for s in lines if s.startswith('%% '+key+' '))
    letter, mode, title = meta('figure').split(' | ')
    rows = [s[7:].split() for s in lines if s.startswith('%% row ')]
    return dict(letter=letter, mode=mode, title=title, summary=meta('summary'),
                note=meta('note'), rows=rows, path=path, lines=lines)


def diagram(p, f):
    p.chrome(f['mode'], 'FIGURE '+f['letter'], f['title'], True)
    p.text(L, 176, f['summary'], 21, REG, SUB, limit=R-L)
    for x, (fill, accent, name) in zip([L, 290, 520, 719, 915, 1189], COLORS.values()):
        p.box(x, 202, 15, 15, accent, radius=3)
        p.text(x+25, 216, name, 16, BOLD, accent)
    if f['letter'] == 'D':
        sequence(p, f)
    else:
        graph(p, f)
    p.box(L, 867, R-L, 69, '#F0F6F4', radius=9)
    p.box(L, 867, 5, 69, GREEN, radius=2)
    lines = wrap(f['note'], REG, 18.5, R-L-54)
    assert len(lines) <= 2
    for i, line in enumerate(lines):
        p.text(L+23, 908 + (i-(len(lines)-1)/2)*24, line, 18.5, REG, INK)
    p.export(f['title'], f['summary']+' '+f['note'])


def relationships(f):
    """Read Mermaid ER entity fields, role aliases and cardinalities."""
    aliases, fields, kinds, edges = {}, {}, {}, []
    current = None
    for line in map(str.strip, f['lines']):
        if line.startswith(('%%', 'erDiagram', 'direction ', 'classDef')) or not line:
            continue
        if line == '}':
            current = None
        elif current:
            _, field, *flag = line.split()
            fields[current].append(field + ('  ·  '+flag[0] if flag else ''))
        elif m := re.fullmatch(r'(\w+)\["(.+)"\] \{', line):
            current = m[1]
            aliases[current], fields[current] = m[2], []
        elif line.startswith('class '):
            _, names, kind = line.split()
            kinds.update({key: kind for key in names.split(',')})
        elif m := re.fullmatch(r'(\w+) (\|\||o\|)--(o\||o\{|\|\{) (\w+) : (\w+)', line):
            a, _, cardinality, b, relation = m.groups()
            count = {'o|': '0..1', 'o{': '0..*', '|{': '1..*'}[cardinality]
            edges.append((a, '-->', count+' '+relation, b))
        else:
            raise ValueError(line)
    return {n: (kinds[n], aliases[n], *fields[n]) for n in aliases}, edges


def graph(p, f):
    er = 'erDiagram' in f['lines']
    nodes, edges = relationships(f) if er else ({}, [])
    for line in map(str.strip, [] if er else f['lines']):
        if line.startswith(('%%', 'flowchart', 'classDef')) or not line:
            continue
        if m := re.fullmatch(r'(\w+)\["(.+)"\]:::(\w+)', line):
            name, title, kind = m.groups()
            assert name not in nodes
            nodes[name] = (kind, *title.split('<br/>'))
        elif m := re.fullmatch(r'(\w+) (-->|<-->|-\.->)\|"(.+)"\| (\w+)', line):
            edges.append(m.groups())
        else:
            raise ValueError(f"Unsupported Mermaid statement: {line}")
    rows = f['rows']
    nc, nr = len(rows[0]), len(rows)
    gap, step = (120 if nc == 3 else 96), (73 if nr == 3 else 49)
    w, h = (R-L-(nc-1)*gap)/nc, (598-(nr-1)*step)/nr
    centres = {}
    for i, row in enumerate(rows):
        assert len(row) == nc
        for j, name in enumerate(row):
            if name == '_':
                continue
            assert name not in centres
            x, y = L+j*(w+gap), 244+i*(h+step)
            centres[name] = x+w/2, y+h/2
            kind, title, *detail = nodes[name]
            fill, accent, _ = COLORS[kind]
            p.box(x, y, w, h, fill, accent, 12, 1.3)
            if er:
                tag = 'TEMPORARY' if name in ('Grant', 'Draft') else ('SCRIBE' if kind == 'ai' else 'EXISTING')
                p.text(x+15, y+20, tag, 12.5, MONO, accent)
                p.text(x+15, y+44, title, 19.5, BOLD, accent, limit=w-30)
                p.line((x+15, y+54), (x+w-15, y+54), accent, .7)
                for j, field in enumerate(detail):
                    p.text(x+15, y+76+j*20, field, 16.5, REG, INK, limit=w-30)
                continue
            a, b = detail
            p.box(x+1, y+17, 4, h-34, accent, radius=2)
            for text, dy, face, size, color in [
                (title, -22, BOLD, 22 if nc == 3 else 19, accent),
                (a, 7, REG, 18 if nc == 3 else 16.5, INK),
                (b, 30, REG, 18 if nc == 3 else 16.5, INK),
            ]:
                size = min(size, (w-36)/stringWidth(text, face, 1))
                assert size >= 14.3, (text, size)
                p.text(x+19, y+h/2+dy, text, size, face, color, limit=w-35)
    assert set(centres) == set(nodes) == {n for a, _, _, b in edges for n in (a, b)}
    seen = set()
    for source, arrow, text, target in edges:
        x, y = centres[source]
        u, v = centres[target]
        assert frozenset((source, target)) not in seen
        seen.add(frozenset((source, target)))
        horizontal = y == v
        if x != u and y != v:
            assert abs(abs(x-u)-w-gap) < .01 and abs(abs(y-v)-h-step) < .01
            sx, sy = (1 if u > x else -1), (1 if v > y else -1)
            a = (x+sx*(w/2-21), y+sy*(h/2+3))
            b = (u-sx*(w/2-21), v-sy*(h/2+3))
            p.arrow(a, b, SUB)
            tw = stringWidth(text, BOLD, 14)
            assert tw < gap+12
            p.box((x+u-tw)/2-4, (y+v)/2-10, tw+8, 19, PAPER)
            p.text((x+u)/2, (y+v)/2+5, text, 14, BOLD, SUB, 'middle')
            continue
        assert (horizontal and abs(abs(x-u)-w-gap) < .01) or (x == u and abs(abs(y-v)-h-step) < .01), (source, target)
        dx, dy = (u-x)/hypot(u-x, v-y), (v-y)/hypot(u-x, v-y)
        a, b = (x+dx*(w/2+3), y+dy*(h/2+3)), (u-dx*(w/2+3), v-dy*(h/2+3))
        color = '#536F70' if arrow != '-.->' else '#68778A'
        p.arrow(a, b, color, arrow == '<-->', arrow == '-.->')
        if horizontal:
            size = min(15, (gap-10)/stringWidth(text, BOLD, 1))
            assert size >= 12.5, (text, size)
            p.text((x+u)/2, y-11, text, size, BOLD, SUB, 'middle', gap-9)
        else:
            # Keep the full vertical shaft visible. Switch sides near the right margin.
            size = min(15.5, (w/2+gap/2-18)/stringWidth(text, BOLD, 1))
            if x+w/2 > R-1:
                size = min(size, (w/2-4)/stringWidth(text, BOLD, 1))
            assert size >= 12.3, (text, size)
            p.text(x+13, (y+v)/2+5, text, size, BOLD, SUB)
    print(f"  {f['letter']}  {len(nodes)} nodes, {len(edges)} routed edges")


def sequence(p, f):
    roles = next(line[9:].split() for line in f['lines'] if line.startswith('%% roles '))
    actors, steps = {}, []
    for line in map(str.strip, f['lines']):
        if line.startswith(('%%', 'sequenceDiagram')) or not line:
            continue
        if m := re.fullmatch(r'participant (\w+) as (.+)', line):
            actors[m[1]] = m[2]
        elif m := re.fullmatch(r'(\w+)(--?>>)(\w+): (.+)', line):
            steps.append(m.groups())
        elif line.startswith('Note over '):
            steps.append((None, None, None, line.split(': ', 1)[1]))
        else:
            raise ValueError(line)
    assert len(actors) == len(roles)
    xs = {}
    for i, ((actor, title), role) in enumerate(zip(actors.items(), roles)):
        x = L+105+i*(R-L-210)/(len(actors)-1)
        xs[actor] = x
        fill, ink, _ = COLORS[role]
        p.box(x-105, 235, 210, 43, fill, ink, 8)
        p.text(x, 263, title, 18, BOLD, ink, 'middle', 198)
        p.line((x, 279), (x, 850), '#AABFBC', 1.3, True)
    for i, (src, arrow, tgt, label) in enumerate(steps):
        y = 302+i*542/(len(steps)-1)
        if not src:
            p.box(L, y-19, R-L, 28, COLORS['guard'][0], radius=4)
            p.text(W/2, y, label, 16, BOLD, COLORS['guard'][1], 'middle', R-L-20)
            continue
        x, u = xs[src], xs[tgt]
        is_return = arrow.startswith('--')
        mid = (x+u)/2
        size = min(16, (abs(x-u)+92)/stringWidth(label, REG, 1))
        assert size >= 13, (label, size)
        width = stringWidth(label, REG, size)
        p.box(mid-width/2-5, y-19, width+10, 17, PAPER)
        p.text(mid, y-5, label, size, REG, INK, 'middle')
        p.arrow((x, y), (u, y), '#275191' if 'L' in (src, tgt) else GREEN, dash=is_return)
    print(f"  D  {len(actors)} participants, {len(steps)} steps")


def sections():
    content = GUIDE.read_text(encoding='utf-8').split('<!-- atlas -->')[0]
    for section in content.split('<!-- sheet ')[1:]:
        meta, body = section.strip().split(' -->', 1)
        group, widths, refs = (part.strip() for part in meta.split('|'))
        parts = [ln.strip() for ln in body.splitlines() if ln.strip() and not ln.startswith('[Figure ')]
        title, intro = parts[0][3:], clean(parts[1])
        rows, tail = [], []
        for s in parts[2:]:
            if s.startswith('| ---'):
                continue
            if s.startswith('|'):
                fields = [v.strip() for v in s.strip('|').split('|')]
                assert len(fields) == 3
                rows.append(fields)
            else:
                tail.append(s)
        yield dict(group=group, widths=[float(n)/100*(R-L) for n in widths.split()],
                   title=title, intro=intro, rows=rows, tail=tail, refs=refs.split())


def article(p, data, index):
    p.chrome(data['group'], f'NOTE {index:02}', data['title'])
    top = 176
    for line in wrap(data['intro'], REG, 21, R-L-12):
        p.text(L, top, line, 21, REG, SUB)
        top += 27
    top += 5

    def layout(size, pad, draw=False):
        y = top
        for i, row in enumerate(data['rows']):
            bands = []
            for j, (field, w) in enumerate(zip(row, data['widths'])):
                urls = re.findall(r'\]\((https?://[^)]+)\)', field)
                face = BOLD if j == 0 or i == 0 else REG
                label = clean(field)
                if data['group'] == 'Traceability' and i:
                    label = re.sub(r'\[[^\]]+\]\(([^)]+)\)', lambda m: m[1][3:] if m[1].startswith('../') else 'docs/'+m[1], field)
                    label = label.replace(', ', '  ·  ')
                    face = REG if j else BOLD
                font_size = size if i else 17
                if data['group'] == 'Traceability' and i and j:
                    font_size = 15.4
                lines = wrap(label, face, font_size, w-34)
                bands.append((lines, face, font_size, w, urls))
            height = (max(len(lines)*fs*1.23+(22 if urls else 0)
                          for lines, _, fs, _, urls in bands)+pad*2) if i else 45
            if draw:
                p.box(L, y, R-L, height, PINE if i == 0 else ('#F2F7F5' if i%2 == 0 else PAPER))
                x = L
                for j, (lines, face, fs, w, urls) in enumerate(bands):
                    ty = y+pad+fs*.9 if i else y+29
                    for line in lines:
                        p.text(x+15, ty, line, fs, face, (GREEN if j == 0 else INK) if i else PAPER, limit=w-29)
                        ty += fs*1.23
                    for k, url in enumerate(urls):
                        x0 = x+15+84*k
                        p.text(x0, ty, 'SOURCE '+str(k+1) if len(urls)>1 else 'SOURCE', 13.5, MONO, '#174F9D')
                        p.c.linkURL(url, (x0, H-ty-3, x0+75, H-ty+15), relative=0, thickness=0)
                    x += w
                p.line((L, y+height), (R, y+height), LINE, .9)
            y += height
        y += 12
        for s in data['tail']:
            heading, note = s.startswith('### '), s.startswith('> ')
            label = clean(s.removeprefix('### ').removeprefix('> '))
            fs = 20 if heading else min(19, size+.4)
            face = BOLD if heading else REG
            lines = wrap(label, face, fs, R-L-(47 if note else 12))
            if heading:
                y += 7
            if note:
                y += 6
                if draw:
                    p.box(L, y, R-L, len(lines)*fs*1.28+23, '#EAF4F0', radius=7)
                    p.box(L, y, 4, len(lines)*fs*1.28+23, GREEN, radius=2)
                y += 10
            for line in lines:
                if draw:
                    p.text(L+(20 if note else 0), y+fs, line, fs, face, GREEN if heading else INK)
                y += fs*1.28
            y += 10 if note else 4
        return y
    for i in range(25):
        size = 20-i*.2
        pad = max(6, 14-i*.55)
        if layout(size, pad) < 942:
            break
    else:
        raise ValueError(f"Page {p.n} cannot fit {data['title']} {layout(size, pad)}")
    while pad < 20 and layout(size, pad+.5) < 933:
        pad += .5
    finish = layout(size, pad, True)
    print(f'  {p.n:02}  {size:.1f} pt / {finish:.0f}   '+data['title'])


def cover(p):
    p.box(0, 0, W, H, PINE)
    p.logo(64, 54, 1.5, True)
    p.text(R, 98, 'ARCHITECTURE REVIEW     /     DEC 2026', 19, MONO, AQUA, 'end')
    p.line((66, 139), (R, 139), '#407061', 1.4)
    # A stylised waveform in the colours of the existing ServeQ mark.
    for i in range(64):
        x = 796+i*9.1
        t = i/63
        span = (15+exp(-((t-.32)/.17)**2)*222+exp(-((t-.74)/.14)**2)*155)
        span *= .49+.51*abs(sin(t*44+.1))
        mid = 446+24*sin(6*t+1)
        p.box(x, mid-span, 4.7, span*2, ['#3B9B78', AQUA, '#C4F1D9'][i%3], radius=2.3)
    p.text(64, 230, 'DIGITAL PRESCRIPTION SCRIBING', 22, MONO, AQUA)
    for i, line in enumerate(['You consult.', 'We scribe.', 'You approve.']):
        p.text(60, 359+122*i, line, 111 if i == 1 else 100, DISPLAY if i == 1 else BOLD, AQUA if i == 1 else PAPER)
    p.text(67, 731, 'Hosted APIs for doctor-reviewed drafts', 33, REG, PAPER)
    p.text(67, 777, 'and secure patient access through ServeQ.', 33, REG, PAPER)
    p.line((66, 860), (R, 860), '#407061', 1.4)
    p.text(67, 911, 'Repository baseline   /   58060ad', 19, BOLD, AQUA)
    p.text(67, 948, '16 December 2026     ·     API implementation     ·     Clinical use requires validation and approval', 18, REG, PAPER)
    p.text(R, 920, 'CONTENTS    >', 19, MONO, AQUA, 'end')
    p.c.linkRect('Open contents', 'contents', (1150, 62, R+10, 136), relative=0, thickness=0)


def contents(p, book):
    p.chrome('Reading guide', 'INDEX', 'Find a decision or diagram')
    p.text(L, 178, 'Select a title to open it. Select the ServeQ header on any page to return here.', 21, REG, SUB)
    for is_fig, x, width, spacing in [(False, L, 664, 29), (True, 795, 585, 48)]:
        p.text(x, 231, 'ARCHITECTURE NOTES' if not is_fig else 'DIAGRAM ATLAS', 17, MONO, GREEN)
        p.line((x, 247), (x+width, 247), GREEN, 1.7)
        y = 275
        order = list(enumerate(book, 1))
        if is_fig:
            order.sort(key=lambda pair: pair[1][1])
        for n, (kind, key, label, _, _) in order:
            if kind not in ('figure', 'article') or (kind == 'figure') != is_fig:
                continue
            if is_fig:
                p.text(x, y, key[-1], 18, MONO, GREEN)
            p.text(x+(30 if is_fig else 0), y, label, 18, REG, INK, limit=width-72)
            p.text(x+width, y, f'{n:02}', 16, MONO, GREEN, 'end')
            p.c.linkRect(label, key, (x, H-y-5, x+width, H-y+20), relative=0, thickness=0)
            y += spacing
    p.text(795, 875, 'Green marks existing components. Blue marks scribe processing.', 17, REG, SUB)
    p.text(795, 904, 'Grey marks planned operational controls.', 17, REG, SUB)


def main():
    figures = [parse_figure(p) for p in sorted(HERE.glob('serveq-*.mmd'))]
    lookup = {f['letter']: f for f in figures}
    assert len(lookup) == len(figures) == 12 and set(lookup) == set('ABCDEFGHIJKL')
    book = [('cover', 'cover', 'ServeQ architecture', None, 0), ('contents', 'contents', 'Contents', None, 0)]
    for i, section in enumerate(sections(), 1):
        book.append(('article', f'note-{i}', section['title'], section, i))
        for ref in section['refs']:
            f = lookup[ref]
            book.append(('figure', 'figure-'+ref, f['title'], f, 0))
    assert sorted(k[-1] for t, k, *_ in book if t == 'figure') == sorted(lookup)
    PDF.parent.mkdir(parents=True, exist_ok=True)
    c = Canvas(str(PDF), pagesize=(W, H), pageCompression=True, invariant=True)
    c.setTitle('ServeQ | Doctor-controlled prescription scribing')
    c.setAuthor('ServeQ')
    c.setCreator('ServeQ architecture documentation')
    # Use the review date rather than ReportLab's default invariant epoch.
    c.setDateFormatter(lambda *_: "D:20261216")
    c.setSubject('Implemented platform, clinical design, privacy and deployment choices | 16 December 2026')
    for n, (kind, key, title, data, i) in enumerate(book, 1):
        svg = data['path'].with_suffix('.svg') if kind == 'figure' else None
        p = Page(c, n, len(book), title, key, svg)
        if kind == 'cover':
            cover(p)
        elif kind == 'contents':
            # Show the atlas in A-L order while interleaving plates with their chapters.
            contents(p, book)
        elif kind == 'figure':
            diagram(p, data)
        else:
            article(p, data, i)
        c.showPage()
    c.save()
    for n, (kind, _, _, data, _) in enumerate(book, 1):
        if kind == 'figure':
            run(['pdftoppm', '-f', str(n), '-l', str(n), '-png', '-singlefile',
                 '-scale-to', '3600', str(PDF), str(data['path'].with_suffix(''))], check=True)


if __name__ == '__main__':
    main()
