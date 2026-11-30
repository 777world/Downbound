#!/usr/bin/env python3
"""Rebuild Downbound asset overlay from the approved original raster (no font substitution)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps
import numpy as np, struct, io, hashlib, json, base64, subprocess, shutil
from skimage.measure import find_contours, approximate_polygon
import tempfile
ROOT=Path(__file__).resolve().parents[2]; OUT=ROOT; _temp=tempfile.TemporaryDirectory(prefix='downbound-brand-'); EX=Path(_temp.name)
S=Image.open(ROOT/'assets/brand/source/approved-original.png').convert('L')
# original D and wordmark, excluding the registration mark

def mask(box):
    a=np.asarray(S.crop(box),dtype=float); a=np.clip((a-3)*255/249,0,255); a[a<2]=0
    im=Image.fromarray(np.uint8(np.round(a))); return im.crop(im.getbbox())
mark=mask((530,235,990,662)); word=mask((370,680,1163,798))
# Grayscale is an opacity mask, so the original gradient adapts naturally to the surface.
def ink(a,c):
    im=Image.new('RGBA',a.size,(c,c,c,0)); im.putalpha(a); return im

def save(im,p):
    p=OUT/p if isinstance(p,str) else p; p.parent.mkdir(parents=True,exist_ok=True); im.save(p,optimize=True)

def fit(im,wh,pad=0):
    w,h=wh; r=min(w*(1-2*pad)/im.width,h*(1-2*pad)/im.height); size=(max(1,round(im.width*r)),max(1,round(im.height*r)))
    im=im.resize(size,Image.Resampling.LANCZOS); o=Image.new('RGBA',wh); o.alpha_composite(im,((w-size[0])//2,(h-size[1])//2)); return o

def resize_w(im,w): return im.resize((w,round(w*im.height/im.width)),Image.Resampling.LANCZOS)

def compose(m,w,kind):
    # set icon size relative to wordmark letter height; no distortion
    if kind=='horizontal':
        m=resize_w(m,round(w.height*1.65*m.width/m.height)); gap=round(w.height*.42); o=Image.new('RGBA',(m.width+gap+w.width,max(m.height,w.height))); o.alpha_composite(m,(0,(o.height-m.height)//2)); o.alpha_composite(w,(m.width+gap,(o.height-w.height)//2)); return o
    m=resize_w(m,round(w.width*.55)); gap=round(w.height*.38); o=Image.new('RGBA',(w.width,m.height+gap+w.height)); o.alpha_composite(m,((o.width-m.width)//2,0)); o.alpha_composite(w,(0,m.height+gap)); return o

# True path-only SVGs, traced from the raster. Nested vector opacity levels reproduce the gradient.
def path_at(a,level,tol):
    a=np.pad(np.asarray(a,dtype=float),1); paths=[]
    for contour in find_contours(a,level):
        if len(contour)<7: continue
        p=approximate_polygon(contour,tolerance=tol)-1
        if len(p)<4: continue
        paths.append('M'+' L'.join(f'{x:.2f},{y:.2f}' for y,x in p)+'Z')
    return ' '.join(paths)
def paths(a,gradient):
    if not gradient:
        return f'<path fill-rule="evenodd" d="{path_at(a,127.5,.40)}"/>'
    result=[]; prev=0
    for i in range(1,49):
        level=(i-.5)*255/48; target=i/48; opacity=(target-prev)/(1-prev); prev=target
        p=path_at(a,level,.7)
        if p: result.append(f'<path fill-rule="evenodd" opacity="{opacity:.6f}" d="{p}"/>')
    return ''.join(result)
mp=paths(mark,True); wp=paths(word,False)
def svg(name,body,w,h,c,where=None):
    p=(where or OUT/'assets/brand')/f'{name}.svg'; p.parent.mkdir(parents=True,exist_ok=True)
    p.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" fill="{c}" role="img"><title>Downbound</title>{body}</svg>')
def svg_lock(kind,c,tone):
    if kind=='horizontal':
        mh=word.height*1.65; mw=mh*mark.width/mark.height; gap=word.height*.42; h=max(mh,word.height); w=mw+gap+word.width
        body=f'<g transform="translate(0 {(h-mh)/2}) scale({mh/mark.height})">{mp}</g><g transform="translate({mw+gap} {(h-word.height)/2})">{wp}</g>'
    else:
        mw=word.width*.55; mh=mw*mark.height/mark.width; gap=word.height*.38; w=word.width; h=mh+gap+word.height; body=f'<g transform="translate({(w-mw)/2} 0) scale({mw/mark.width})">{mp}</g><g transform="translate(0 {mh+gap})">{wp}</g>'
    svg('lockup-'+kind+'-'+tone,body,w,h,c)
for tone,c in [('white',255),('black',0)]:
    m=ink(mark,c); w=ink(word,c); color='#fff' if c else '#000'
    for name,im,width in [('symbol',m,1024),('wordmark',w,2048),('lockup-horizontal',compose(m,w,'horizontal'),2400),('lockup-stacked',compose(m,w,'stacked'),1200)]:
        save(resize_w(im,width),f'assets/brand/{name}-{tone}.png')
        if c==0: save(im,f'assets/brand/source/{name}.png')
    svg('symbol-'+tone,mp,*mark.size,color); svg('wordmark-'+tone,wp,*word.size,color)
    for kind in ['horizontal','stacked']: svg_lock(kind,color,tone)
    # theme-aware SVG for inline usage (currentColor); externally loaded SVGs need explicit variants.
    if c==0:
        svg('symbol-currentcolor',mp,*mark.size,'currentColor');svg('wordmark-currentcolor',wp,*word.size,'currentColor')
        for kind in ['horizontal','stacked']: svg_lock(kind,'currentColor','currentcolor')

# Responsive micro artwork: boost grayscale opacity, preserve source contours.
def micro(n):
    a=np.asarray(mark,dtype=float)/255; return Image.fromarray(np.uint8(np.round(255*a**(.62 if n<=20 else .78 if n<=32 else 1))))
def tile(n,light=False):
    # Supersample rounded container, then draw original source on it.
    ss=max(4*n,256); bg=Image.new('RGBA',(ss,ss)); d=ImageDraw.Draw(bg); d.rounded_rectangle((0,0,ss-1,ss-1),radius=round(ss*.20),fill=(245,245,245,255) if light else (12,12,12,255));
    bg.alpha_composite(fit(ink(micro(n),0 if light else 255),(ss,ss),.10)); return bg.resize((n,n),Image.Resampling.LANCZOS)
sizes=[16,20,24,32,40,48,64,96,128,150,256,512,1024]
for n in sizes:
    for tone,c in [('white',255),('black',0)]:
        save(fit(ink(micro(n),c),(n,n),.045),EX/f'responsive/{tone}/symbol-{n}.png')
    for theme in ['dark','light']:save(tile(n,theme=='light'),EX/f'app-icons/{theme}/icon-{n}.png')
for p,n in [('assets/icon.png',512),('public/icon.png',256),('assets/brand/app-icon-256.png',256),('assets/brand/app-icon-1024.png',1024)]: save(tile(n),p)
for n in (16,20,24,32,48):
    save(fit(ink(micro(n),255),(n,n),.045),f'assets/brand/tray-icon-{n}.png')
    save(fit(ink(micro(n),0),(n,n),.045),f'assets/brand/tray-icon-black-{n}.png')
    save(tile(n),f'assets/brand/tray-icon-universal-{n}.png')
# stable dark tile fallback is visible on both taskbar backgrounds
save(tile(32),'assets/tray-icon.png')
for n in (16,48,128): save(tile(n),f'src/extension/icons/icon{n}.png')
save(resize_w(ink(word,255),640),'src/extension/icons/wordmark.png')
save(resize_w(ink(word,0),640),'src/extension/icons/wordmark-black.png')
def pngbytes(im):
    b=io.BytesIO(); im.save(b,'PNG',optimize=True); return b.getvalue()
def ico(p,images):
    entries=[(n,pngbytes(im)) for n,im in sorted(images.items())]; off=6+16*len(entries); headers=[]; data=[]
    for n,b in entries:
        headers.append(struct.pack('<BBBBHHII',n%256,n%256,0,0,1,32,len(b),off)); data.append(b); off+=len(b)
    p.parent.mkdir(parents=True,exist_ok=True); p.write_bytes(struct.pack('<HHH',0,1,len(entries))+b''.join(headers+data))
for theme in ['dark','light']:
    imgs={n:tile(n,theme=='light') for n in (16,20,24,32,40,48,64,96,128,256)}; ico(EX/f'app-icons/{theme}/Downbound.ico',imgs)
shutil.copyfile(EX/'app-icons/dark/Downbound.ico',OUT/'assets/icon.ico')
for tone,c in [('white',255),('black',0)]: ico(EX/f'responsive/{tone}/tray.ico',{n:fit(ink(micro(n),c),(n,n),.045) for n in (16,20,24,32,48)})
chunks=[]
for n,tag in [(16,b'icp4'),(32,b'icp5'),(64,b'icp6'),(128,b'ic07'),(256,b'ic08'),(512,b'ic09'),(1024,b'ic10')]:
    b=pngbytes(tile(n));chunks.append(tag+struct.pack('>I',len(b)+8)+b)
b=b''.join(chunks);(OUT/'assets/icon.icns').write_bytes(b'icns'+struct.pack('>I',len(b)+8)+b)
# Existing store asset dimensions.
for p,wh in [('Square150x150Logo.png',(150,150)),('Square44x44Logo.png',(44,44)),('StoreLogo.png',(50,50)),('Wide310x150Logo.png',(310,150))]:
    im=Image.new('RGBA',wh,(16,18,22,255)); art=compose(ink(mark,255),ink(word,255),'horizontal') if wh[0]>wh[1] else ink(mark,255); im.alpha_composite(fit(art,wh,.12));save(im,f'assets/appx/{p}')
# Installer bitmaps exact legacy dimensions.
for p,wh in [('installerHeader.bmp',(150,57)),('installerSidebar.bmp',(164,314))]:
    im=Image.new('RGB',wh,'white'); art=compose(ink(mark,0),ink(word,0),'horizontal' if wh[0]>wh[1] else 'stacked'); fg=fit(art,wh,.06 if wh[0]>wh[1] else .12); im.paste(fg,(0,0),fg); im.save(OUT/'assets'/p)
for p in ['assets/logo.jpg','public/logo.jpg']:
    im=Image.new('RGB',(1600,500),(12,12,12)); fg=fit(compose(ink(mark,255),ink(word,255),'horizontal'),im.size,.12); im.paste(fg,(0,0),fg);im.save(OUT/p,quality=95,optimize=True)
# Desktop welcome assets. The installer uses the separately supplied reveal GIF.
frame=Image.new('RGBA',(448,448),(16,18,22,255)); art=fit(ink(mark,255),frame.size,.22); frame.alpha_composite(art); still=frame.convert('RGB'); save(still,EX/'motion/welcome-poster.png')
mp4=OUT/'public/welcome-motion.mp4'
subprocess.run([str(ROOT/'bin/ffmpeg.exe') if (ROOT/'bin/ffmpeg.exe').exists() else str(ROOT/'bin/ffmpeg') if (ROOT/'bin/ffmpeg').exists() else 'ffmpeg','-hide_banner','-loglevel','error','-y','-loop','1','-i',str(EX/'motion/welcome-poster.png'),'-vf','fade=t=in:st=0:d=0.9,format=yuv420p','-t','10','-r','30','-c:v','libx264','-preset','fast','-crf','18','-movflags','+faststart',str(mp4)],check=True)
(OUT/'assets/brand/welcome-motion.b64').write_text(base64.b64encode(mp4.read_bytes()).decode()+'\n')
shutil.copyfile(mp4,EX/'motion/downbound-welcome.mp4')
print('Generated',len(list(OUT.rglob('*'))),'overlay entries')
