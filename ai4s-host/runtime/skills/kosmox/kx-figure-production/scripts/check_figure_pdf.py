"""Inspect one final PDF page/figure. Coordinates: displayed page points, top-left origin."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
import sys
from pathlib import Path


def finite(x):
    v = float(x)
    if not math.isfinite(v):
        raise ValueError("coordinates and criteria must be finite")
    return v


def check_box(b):
    x, y, u, v = map(finite, b)
    if u <= x or v <= y:
        raise ValueError(f"empty box {b}")
    return (x, y, u, v)


def inter(a, b):
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def area(b):
    return (b[2] - b[0]) * (b[3] - b[1])


def inside(a, b):
    return a[0] >= b[0] and a[1] >= b[1] and a[2] <= b[2] and a[3] <= b[3]


def through(p, q, b):
    """Does the segment enter the interior of a word, away from its bbox edges?"""
    t0, t1 = 0., 1.
    for axis in (0, 1):
        margin = .15 * (b[axis+2] - b[axis])
        lo, hi = b[axis]+margin, b[axis+2]-margin
        d = q[axis] - p[axis]
        if d == 0:
            if not lo <= p[axis] <= hi:
                return False
        else:
            t, s = sorted(((lo-p[axis])/d, (hi-p[axis])/d))
            t0, t1 = max(t0, t), min(t1, s)
    return t0 < t1


def words(page, fitz, region):
    out = []
    for span in page.get_texttrace():
        if span['type'] not in (0, 1) or span.get('opacity', 1) <= 0:
            continue
        current = []
        def flush():
            if not current:
                return
            boxes = [ch[1] for ch in current]
            b = (min(r[0] for r in boxes), min(r[1] for r in boxes),
                 max(r[2] for r in boxes), max(r[3] for r in boxes))
            if inter(b, region):
                out.append(dict(text=''.join(ch[0] for ch in current), bbox=list(b),
                                size_pt=span['size'], font=span['font'], seq=span['seqno'], paint=span['type']))
            current.clear()
        prev = None
        for code, _, origin, box in span['chars']:
            ch = chr(code)
            if prev is not None:
                dx, dy = origin[0]-prev[0], origin[1]-prev[1]
                vx, vy = span['dir']
                if (dx*vx+dy*vy < -.1 or dx*vx+dy*vy > span['size']*1.7
                        or abs(dx*vy-dy*vx) > span['size']*.45):
                    flush()
            if ch.isspace():
                flush()
            else:
                current.append((ch, tuple(fitz.Rect(box) * page.rotation_matrix)))
            prev = origin
        flush()
    return out


def align(contract, frames, region, factor, sha, page_no):
    if contract.get('pdf_sha256') != sha or contract.get('page') != page_no:
        raise ValueError("layout belongs to another PDF or page; export/rebind after inspection")
    ps, results = {}, []
    for name, src in contract['panels'].items():
        if set(src) == {'frame'} and src['frame'] in frames:
            box = frames[src['frame']]
        elif set(src) == {'bbox_pt'}:
            box = check_box(src['bbox_pt'])
        else:
            raise ValueError(f"no such single PDF frame, or invalid panel geometry: {name}")
        if not inside(box, region):
            raise ValueError(f"panel outside examined region: {name}")
        ps[name] = box
    def metric(b, m):
        return {'left':b[0], 'top':b[1], 'right':b[2], 'bottom':b[3],
                'width':b[2]-b[0], 'height':b[3]-b[1]}[m]
    if not contract['groups']:
        raise ValueError("alignment requested with no declared comparison groups")
    for group in contract['groups']:
        names = group['ids']; tol = finite(group['tolerance_pt'])
        if len(set(names)) != len(names) or len(names)<2 or not group['compare'] or tol<0:
            raise ValueError("invalid group: need distinct panels, criteria and nonnegative tolerance")
        bs = [ps[n] for n in names]
        for m in group['compare']:
            if m in ('gap-x','gap-y'):
                if len(bs)<3:
                    raise ValueError("equal gutters require three ordered panels")
                axis = 0 if m=='gap-x' else 1
                values = [r[axis]-l[axis+2] for l,r in zip(bs,bs[1:])]
                overlap = min(values)<0
            else:
                values = [metric(b,m) for b in bs]; overlap = False
            vs = [x*factor for x in values]
            results.append(dict(ids=names, metric=m, values_print_pt=vs, spread_print_pt=max(vs)-min(vs),
                                tolerance_pt=tol, suspect=(max(vs)-min(vs)>tol+1e-5 or overlap)))
    return results


def inspect(a, fitz):
    raw=a.pdf.read_bytes(); sha=hashlib.sha256(raw).hexdigest()
    with fitz.open(stream=raw, filetype='pdf') as doc:
        if not 1 <= a.page <= len(doc):
            raise ValueError("page out of range")
        page=doc[a.page-1]; pb=tuple(page.rect); r=check_box(a.region or pb)
        if not inside(r,pb):raise ValueError("region outside displayed page")
        factor=1. if a.print_width_mm is None else finite(a.print_width_mm)*72/25.4/(r[2]-r[0])
        if factor<=0 or (a.min_pt is not None and finite(a.min_pt)<=0):
            raise ValueError("print width and minimum size must be positive")
        ws=words(page,fitz,r); findings=[]; frames={}; paths=[]; filled=[]
        for drawing in page.get_drawings():
            if drawing.get('type') in ('f','fs') and drawing.get('fill_opacity',1)>0:
                # A non-rectangular path's enclosing box is not a filled area.
                if len(drawing['items'])==1 and drawing['items'][0][0]=='re':
                    filled.append((list(drawing['items'][0][1]*page.rotation_matrix),drawing['seqno']))
            if drawing.get('type') not in ('s','fs') or drawing.get('stroke_opacity',1)==0:continue
            for item in drawing['items']:
                if item[0]=='re':
                    rect=item[1]*page.rotation_matrix
                    if len(drawing['items'])==1 and inside(rect,r):
                        frames[drawing['seqno']]=list(rect)
                    pp=[rect.tl,rect.tr,rect.br,rect.bl]; paths.extend((p,q,drawing['seqno']) for p,q in zip(pp,pp[1:]+pp[:1]))
                elif item[0]=='l':
                    paths.append((item[1]*page.rotation_matrix,item[2]*page.rotation_matrix,drawing['seqno']))
        ws.sort(key=lambda w:w['bbox'][0])
        def note(kind, i, **other):
            findings.append(dict(kind=kind, word=i, **other))
        for i,w in enumerate(ws):
            b=w['bbox']; w['print_pt']=w['size_pt']*factor
            if a.min_pt is not None and w['print_pt']+1e-5<a.min_pt:note('small-text',i)
            if not inside(b,r):note('crosses-figure-boundary',i)
            for j in range(i+1,len(ws)):
                v=ws[j]; c=v['bbox']
                if c[0]>=b[2]:break
                # PDF rendering mode fill+stroke may paint the same text twice.
                if (w['paint']!=v['paint'] and w['text']==v['text'] and
                        all(abs(x-y)<.01 for x,y in zip(b,c))):continue
                frac=inter(b,c)/min(area(b),area(c)) if min(area(b),area(c))>0 else 0
                if frac>=.25:note('text-overlap',i,other_word=j,intersection_fraction=round(frac,3))
        # First narrow the candidate words by horizontal extent for large point/line layers.
        from bisect import bisect_left, bisect_right
        xs=[w['bbox'][0] for w in ws]; widest=max((w['bbox'][2]-w['bbox'][0] for w in ws),default=0)
        crossed=set()
        for p,q,seq in paths:
            lo,hi=sorted((p.x,q.x))
            for i in range(bisect_left(xs,lo-widest),bisect_right(xs,hi)):
                if (i,seq) not in crossed and through(p,q,ws[i]['bbox']):
                    note('straight-stroke-through-text',i,stroke_seq=seq);crossed.add((i,seq))
        images=[list(box) for d in page.get_image_info() if inter(box:=tuple(fitz.Rect(d['bbox'])*page.rotation_matrix),r)]
        for i,w in enumerate(ws):
            b=w['bbox'];size=area(b)
            if size<=0:continue
            for fb,seq in filled:
                fraction=inter(fb,b)/size
                if .15<fraction<.98 or (fraction>=.98 and seq>w['seq']):
                    note('filled-rectangle-over-text' if seq>w['seq'] else 'text-straddles-fill',
                         i,shape_seq=seq,overlap_fraction=round(fraction,3))
            for j,img in enumerate(images):
                fraction=inter(img,b)/size
                if .15<fraction<.98:
                    note('text-straddles-image',i,image=j,overlap_fraction=round(fraction,3))
        layout=None
        if a.layout:layout=align(json.loads(a.layout.read_text(encoding='utf-8-sig')),frames,r,factor,sha,a.page)
        if a.preview:
            if a.preview.resolve()==a.pdf.resolve() or a.preview.suffix.lower()!='.png':
                raise ValueError("preview must be a separate .png")
            page.get_pixmap(clip=fitz.Rect(r),matrix=fitz.Matrix(2,2),alpha=False).save(a.preview)
        flag=bool(findings or any(row['suspect'] for row in layout or []))
        # No selectable painted text means this check has no basis for font or overlap claims.
        return dict(pdf_sha256=sha,page=a.page,region_pt=list(r),print_scale=factor,min_pt=a.min_pt,
                    status='review' if flag else 'screened' if ws else 'unassessable',
                    text_status='text-layer-only' if ws else 'unassessable',word_runs=ws,findings=findings,
                    raster_boxes_pt=images,frames_pt=frames,alignment=layout,extractor=fitz.VersionBind)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('pdf',type=Path);p.add_argument('--page',type=int,default=1)
    p.add_argument('--region',type=float,nargs=4,metavar=('LEFT','TOP','RIGHT','BOTTOM'))
    p.add_argument('--print-width-mm',type=float);p.add_argument('--min-pt',type=float)
    p.add_argument('--layout',type=Path);p.add_argument('--preview',type=Path);p.add_argument('--out',type=Path)
    a=p.parse_args()
    try:
        import pymupdf as fitz
        if a.out and (a.out.resolve() in {x.resolve() for x in (a.pdf,a.layout,a.preview) if x} or a.out.suffix.lower()!='.json'):
            raise ValueError("--out must be a separate .json")
        result=inspect(a,fitz)
        txt=json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)
        if a.out:a.out.write_text(txt+'\n',encoding='utf-8')
        else:print(txt)
        return 0 if result['status']=='screened' else 1
    except (ImportError,KeyError,TypeError,ValueError,IndexError,OSError,RuntimeError) as e:
        print(f'Cannot assess: {e}',file=sys.stderr);return 2


if __name__=='__main__':
    raise SystemExit(main())
