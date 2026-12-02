"""Render an explicit Markdown hierarchy using local resources."""
import argparse
from dataclasses import dataclass, field
from html import escape
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unicodedata


# Background, text, accent and connector colors shared by interactive and static output.
PALETTES = {
    "air": ("#f7faff", "#182f43", "#27658c", "#9ab6cb"),
    "editorial": ("#fff8ed", "#332b23", "#8d4733", "#c8a78a"),
    "midnight": ("#151825", "#edf1ff", "#8ce0ce", "#67749c"),
    "zen": ("#f4f7f2", "#35463c", "#55725d", "#a6b8a8"),
    "prism": ("#fcf7ff", "#3d3350", "#8753b3", "#b89dc9"),
    "orthogonal": ("#fbfcfc", "#19313d", "#286c67", "#96b2b1"),
}


@dataclass
class Node:
    label: str
    children: list = field(default_factory=list)


def parse_outline(source):
    roots, headings, bullets = [], [], []
    lines = source.splitlines()
    if lines and lines[0].strip() == "---":
        try:
            end = next(i for i in range(1, len(lines)) if lines[i].strip() in ("---", "..."))
        except StopIteration:
            raise ValueError("Unclosed front matter")
        lines = [""] * (end + 1) + lines[end + 1:]
    for number, raw in enumerate(lines, 1):
        if not raw.strip():
            continue
        line = raw.expandtabs(4)
        heading = re.fullmatch(r" {0,3}(#{1,6})\s+(.+?)\s*", line)
        bullet = re.fullmatch(r"( *)(?:[-+*]|\d+[.)])\s+(.+?)\s*", line)
        if heading:
            level, label = len(heading[1]), heading[2]
            bullets.clear()
            while headings and headings[-1][0] >= level:
                headings.pop()
            trail = headings
        elif bullet:
            level, label = len(bullet[1]), bullet[2]
            while bullets and bullets[-1][0] >= level:
                bullets.pop()
            trail = bullets
        else:
            raise ValueError(f"Line {number} is not a heading or list item")
        if any(ord(char) < 32 for char in label):
            raise ValueError(f"Control character in line {number}")
        node = Node(label)
        ancestors = trail or headings
        (ancestors[-1][1].children if ancestors else roots).append(node)
        if len(headings) + len(bullets) >= 100:
            raise ValueError(f"Outline exceeds 100 nesting levels on line {number}")
        trail.append((level, node))
    if not roots:
        raise ValueError("No headings or list items found")
    return roots


def html_branches(nodes):
    items = []
    for node in nodes:
        label = escape(node.label)
        if node.children:
            items.append(f"<li><details open><summary>{label}</summary>{html_branches(node.children)}</details></li>")
        else:
            items.append(f"<li><span>{label}</span></li>")
    return "<ul>" + "".join(items) + "</ul>"


def branch_groups(nodes, layout):
    if layout == "single-right":
        return [nodes]
    # A common source has one root with all branches below it. Keep that label
    # centered and divide its branches rather than producing an empty column.
    branches = nodes[0].children if len(nodes) == 1 and nodes[0].children else nodes
    midpoint = (len(branches) + 1) // 2
    return [group for group in (branches[:midpoint], branches[midpoint:]) if group]


def render_html(nodes, title, theme="air", layout="single-right"):
    background, text, accent, line = PALETTES[theme]
    groups = branch_groups(nodes, layout)
    root_label = ""
    if layout == "balanced" and len(nodes) == 1 and nodes[0].children:
        root_label = f"<h2>{escape(nodes[0].label)}</h2>"
    columns = "".join(html_branches(group) for group in groups)
    return f"""<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)}</title><style>
body{{background:{background};color:{text};font:16px/1.6 Inter,system-ui,sans-serif;max-width:75rem;margin:3rem auto;padding:0 1.5rem}}
h1{{font-weight:600;line-height:1.15}}ul{{list-style:none;padding-left:1.3rem;border-left:1px solid {line}}}
li{{margin:.35em 0}}summary{{cursor:pointer;color:{accent};font-weight:600}}span,summary{{overflow-wrap:anywhere}}
.balanced{{display:grid;grid-template-columns:repeat({len(groups)},minmax(0,1fr));gap:1rem}}h2{{text-align:center;color:{accent}}}
@media(max-width:600px){{.balanced{{grid-template-columns:1fr}}}}
</style></head><body><h1>{escape(title)}</h1>{root_label}<main class="{layout}">{columns}</main></body></html>"""


def wrapped_text(label, limit=58):
    # Count full-width characters as two columns; keep combining marks attached.
    lines, segment, columns = [], "", 0
    for char in label:
        weight = 0 if unicodedata.combining(char) else 2 if unicodedata.east_asian_width(char) in ("W", "F") else 1
        if columns + weight > limit:
            lines.append(segment)
            segment, columns = "", 0
        segment += char
        columns += weight
    return lines + [segment]


def render_svg(nodes, title, theme="air", layout="single-right"):
    background, text, accent, connector = PALETTES[theme]
    elements, width, bottom = [], 560, 22
    groups = branch_groups(nodes, layout)
    for line in wrapped_text(title, 36):
        elements.append(f'<text x="24" y="{bottom + 20}" fill="{text}" font-size="22" font-weight="bold">{escape(line)}</text>')
        bottom += 30
    bottom += 12

    def add_node(node, depth, parent):
        nonlocal bottom, width
        x = offset + 26 + 36 * depth
        y = bottom + 14
        if parent:
            px, py = parent
            elements.append(f'<path d="M {px} {py} V {y} H {x}" stroke="{connector}" fill="none"/>')
        elements.append(f'<circle cx="{x}" cy="{y}" r="4" fill="{accent}"/>')
        for line in wrapped_text(node.label):
            elements.append(f'<text x="{x + 12}" y="{bottom + 20}" fill="{text}" font-size="16">{escape(line)}</text>')
            bottom += 23
        width = max(width, x + 12 + 630)
        bottom += 10
        for child in node.children:
            add_node(child, depth + 1, (x, y))

    offset = 0
    shared = layout == "balanced" and len(nodes) == 1 and nodes[0].children
    if shared:
        for label in wrapped_text(nodes[0].label):
            elements.append(f'<text x="38" y="{bottom + 20}" fill="{accent}" font-size="16" font-weight="bold">{escape(label)}</text>')
            bottom += 24
    start, height = bottom, bottom
    for group in groups:
        bottom = start
        for root in group:
            add_node(root, 0, None)
        height = max(height, bottom)
        offset = width + 16
    height += 12
    body = "".join(elements)
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" font-family="Inter,system-ui,sans-serif"><title>{escape(title)}</title><rect width="100%" height="100%" fill="{background}"/>{body}</svg>', width, height


def find_browser(explicit):
    if explicit:
        path = shutil.which(explicit) or (explicit if Path(explicit).is_file() else None)
        if path:
            return path
        raise ValueError(f"Browser executable not found: {explicit}")
    for name in ("chromium", "chromium-browser", "google-chrome", "chrome", "msedge"):
        path = shutil.which(name)
        if path:
            return path
    candidates = [Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
                  Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")]
    for key in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        if os.environ.get(key):
            for name in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"):
                candidates.append(Path(os.environ[key]) / name)
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    raise ValueError("PNG/PDF export needs a local Chromium browser; pass --browser PATH or use HTML/SVG")


def browser_export(svg, width, height, output, browser, scale=1):
    if width * scale > 16000 or height * scale > 16000:
        raise ValueError("This tree exceeds the 16,000 px single-page export limit. Export as HTML/SVG or split it into branches.")
    with tempfile.TemporaryDirectory() as work:
        temp = Path(work).resolve()
        page = temp / "render.html"
        page.write_text(f'<meta charset="utf-8"><style>@page{{size:{width}px {height}px;margin:0}}body{{margin:0}}svg{{display:block}}</style>{svg}', encoding="utf-8")
        artifact = temp / ("result" + output.suffix.lower())
        args = [find_browser(browser), "--headless", "--disable-gpu", "--disable-extensions", "--disable-background-networking",
                "--no-first-run", "--no-default-browser-check", f"--user-data-dir={temp / 'profile'}"]
        if artifact.suffix == ".png":
            args += [f"--screenshot={artifact}", "--hide-scrollbars", f"--force-device-scale-factor={scale}", f"--window-size={max(width, 500)},{max(height, 1)}"]
        else:
            args += [f"--print-to-pdf={artifact}", "--no-pdf-header-footer"]
        completed = subprocess.run(args + [page.as_uri()], capture_output=True, timeout=65)
        if completed.returncode or not artifact.is_file() or artifact.stat().st_size == 0:
            raise ValueError(f"Browser did not produce {artifact.suffix.upper()} (exit {completed.returncode})")
        shutil.copyfile(artifact, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", type=Path)
    parser.add_argument("--md", type=Path, help="input outline (alternative to positional input)")
    parser.add_argument("--output", type=Path, help="single HTML, SVG, PNG, WebP or PDF output")
    parser.add_argument("--output-dir", type=Path, help="export an HTML, PNG and PDF bundle")
    parser.add_argument("--title")
    parser.add_argument("--browser")
    parser.add_argument("--theme", choices=list(PALETTES), default="air")
    parser.add_argument("--layout-distribution", choices=["single-right", "balanced"], default="single-right")
    parser.add_argument("--scale", type=int, default=1, help="PNG/WebP pixel density")
    parser.add_argument("--pdf-mode", choices=["raster", "vector"], help="default is vector for a single file, raster for a bundle")
    parser.add_argument("--compressed-image-format", choices=["webp"], help="include a WebP in bundle mode")
    parser.add_argument("--compressed-image-quality", type=int, default=82)
    args = parser.parse_args()
    if bool(args.source) == bool(args.md):
        parser.error("Supply exactly one input outline")
    if args.output and (args.output_dir or args.compressed_image_format):
        parser.error("--output requests one file. Use --output-dir for a bundle.")
    if args.scale < 1 or not 1 <= args.compressed_image_quality <= 100:
        parser.error("--scale must be positive and WebP quality must be between 1 and 100")
    try:
        source = (args.source or args.md).resolve()
        nodes = parse_outline(source.read_text(encoding="utf-8-sig"))
        title = args.title or source.stem
        if args.output:
            outputs = [args.output.resolve()]
        else:
            directory = (args.output_dir or Path("mindmap-output")).resolve()
            stem = re.sub(r"[^\w -]+", "_", title).strip(" _") or "mindmap"
            extensions = [".html", ".png", ".pdf"]
            if args.compressed_image_format:
                extensions.append(".webp")
            outputs = [directory / (stem + ext) for ext in extensions]
        for output in outputs:
            if source == output or output.suffix.lower() not in (".html", ".svg", ".png", ".pdf", ".webp"):
                raise ValueError("Use a distinct .html, .svg, .png, .webp or .pdf output file")
        mode = args.pdf_mode or ("vector" if args.output else "raster")
        svg, width, height = render_svg(nodes, title, args.theme, args.layout_distribution)
        with tempfile.TemporaryDirectory() as work:
            staged = []
            png = Path(work) / "result.png"
            for output in outputs:
                kind = output.suffix.lower()
                target = Path(work) / ("result" + kind)
                if kind == ".html":
                    target.write_text(render_html(nodes, title, args.theme, args.layout_distribution), encoding="utf-8")
                elif kind == ".svg":
                    target.write_text(svg, encoding="utf-8")
                elif kind == ".pdf" and mode == "vector":
                    browser_export(svg, width, height, target, args.browser)
                else:
                    if not png.exists():
                        browser_export(svg, width, height, png, args.browser, args.scale)
                    if kind in (".webp", ".pdf"):
                        try:
                            from PIL import Image
                        except ImportError:
                            raise ValueError("WebP and raster PDF export need Pillow. Vector PDF only needs Chromium.")
                        with Image.open(png) as bitmap:
                            if kind == ".webp":
                                bitmap.save(target, "WEBP", quality=args.compressed_image_quality)
                            else:
                                bitmap.convert("RGB").save(target, "PDF", resolution=96 * args.scale)
                staged.append((target, output))
            for target, output in staged:
                output.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(target, output)
                print(output)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()
