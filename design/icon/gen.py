import math
A='#38bdf8'; W='#eceef2'; T='#141519'
def squircle(x,y,s,n=5.0,steps=240):
    c=x+s/2; d=y+s/2; r=s/2; pts=[]
    for i in range(steps):
        t=2*math.pi*i/steps; ct,st=math.cos(t),math.sin(t)
        pts.append((c+r*math.copysign(abs(ct)**(2/n),ct), d+r*math.copysign(abs(st)**(2/n),st)))
    return 'M'+' L'.join(f'{a:.2f},{b:.2f}' for a,b in pts)+'Z'
def glyph(u, sw, aw, col=W, acc=A, fill='#23252b', spans=False):
    x0,y0,s=u; k=s/100
    def P(x,y): return f'{x0+x*k:.2f},{y0+y*k:.2f}'
    sw*=k; aw*=k; g=[]
    for (lx,ly) in ((4,12),(52,58)):
        g.append(f'<rect x="{x0+lx*k:.2f}" y="{y0+ly*k:.2f}" width="{44*k:.2f}" height="{30*k:.2f}" rx="{5*k:.2f}" fill="{fill}" stroke="{col}" stroke-width="{sw:.2f}"/>')
    g.append(f'<path d="M{P(48,27)} C{P(66,27)} {P(74,36)} {P(74,58)}" fill="none" stroke="{acc}" stroke-width="{aw:.2f}" stroke-linecap="round"/>')
    if spans:
        g.append(f'<line x1="{P(48,20).split(",")[0]}" y1="{P(48,20).split(",")[1]}" x2="{P(48,34).split(",")[0]}" y2="{P(48,34).split(",")[1]}" stroke="{acc}" stroke-width="{sw:.2f}" stroke-linecap="round"/>')
        g.append(f'<line x1="{P(67,58).split(",")[0]}" y1="{P(67,58).split(",")[1]}" x2="{P(81,58).split(",")[0]}" y2="{P(81,58).split(",")[1]}" stroke="{acc}" stroke-width="{sw:.2f}" stroke-linecap="round"/>')
    return ''.join(g)
def svg(size, body): return f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">{body}</svg>'
tile=lambda S,rx: f'<rect x="0" y="0" width="{S}" height="{S}" rx="{rx}" fill="{T}"/><rect x="{S*0.004:.2f}" y="{S*0.004:.2f}" width="{S*0.992:.2f}" height="{S*0.992:.2f}" rx="{rx}" fill="none" stroke="#ffffff" stroke-opacity=".10" stroke-width="{S*0.006:.2f}"/>'
out={}
# macOS master: Big Sur grid 824 body at 100
out['mac']=svg(1024, f'<path d="{squircle(100,100,824)}" fill="{T}"/><path d="{squircle(100,100,824)}" fill="none" stroke="#fff" stroke-opacity=".10" stroke-width="4"/>'+glyph((192,192,640),6.5,8))
# Windows full-bleed tile, per-size stroke weights
for s,sw,aw,pad in ((1024,6.5,8,0.12),(256,6.5,8,0.12),(64,7.5,9,0.09),(48,8,10,0.08),(32,8.5,10.5,0.06),(24,9.5,12,0.04),(16,11,13,0.02)):
    p=s*pad; out[f'win{s}']=svg(s, tile(s, s*0.22)+glyph((p, p, s-2*p),sw,aw))
# Tray: white on dark taskbars, black on light, faded when ned is off; macOS template is 36 px (18 pt @2x)
for s,sw,aw in ((16,11,13),(20,10,12),(24,9.5,12),(32,8.5,10.5),(36,9,11)):
    for name,col in (('white','#ffffff'),('black','#000000')):
        if s==36 and name=='white': continue
        for off in ('','-off'):
            out[(f'mac-template{off}' if s==36 else f'{name}-{s}{off}')]=svg(s,('<g opacity=".42">' if off else '<g>')+glyph((0,0,s),sw,aw,col,col,'none')+'</g>')
import json; json.dump(out, open('svgs.json','w'))
html='<html><body style="margin:0;background:transparent">'; x=0; pos={}
for k,v in out.items():
    s=int(v.split('width="')[1].split('"')[0]); pos[k]=(x,0,s); html+=f'<div style="position:absolute;left:{x}px;top:0">{v}</div>'; x+=s+8
html+='</body></html>'; open('sheet.html','w').write(html); json.dump(pos,open('pos.json','w')); print(x)
