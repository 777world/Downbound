#!/usr/bin/env python3
"""Generate Downbound desktop assets from the approved raster, without font substitution."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps
import numpy as np, struct, io, hashlib, json, base64, subprocess, shutil, tempfile, sys
from scipy.ndimage import gaussian_filter
from skimage.measure import find_contours, approximate_polygon
ROOT=Path(__file__).resolve().parents[2]
SRC=ROOT/'assets/brand/source'
icon=Image.open(SRC/'approved-icon.png').convert('RGB'); mobile=Image.open(SRC/'approved-mobile-lockup.png').convert('RGB')
assert icon.size==(1536,1536) and mobile.size==(1536,469), 'Unexpected source dimensions; review crops before proceeding'
def save(im,p):
 p=ROOT/p if isinstance(p,str) else p; p.parent.mkdir(parents=True,exist_ok=True); im.save(p,optimize=True)
# Exact pixel crop: remove Go, retain the original Downbound lettering and icon.
raw=mobile.crop((208,130,1137,340)); desktop=Image.new('RGB',(1189,469),(253,253,253)); desktop.paste(raw,((desktop.width-raw.width)//2,(desktop.height-raw.height)//2));save(desktop,'assets/brand/source/approved-original.png')
# Infer transparency for flexible backgrounds from the approved pale raster. Not an original vector master.
a=np.asarray(icon.convert('L'),dtype=float); region=a[235:1210,210:1250]; valid=region>210
bg=gaussian_filter(region*valid,35)/np.maximum(gaussian_filter(valid.astype(float),35),1e-6); bg=np.clip(bg,218,252)
alpha=np.clip((bg-region-2)/(bg-14),0,1); alpha[alpha<.018]=0
mark=Image.fromarray(np.uint8(np.round(alpha*255))); mark=mark.crop(mark.getbbox())
w=np.asarray(mobile.crop((415,155,1135,310)).convert('L'),dtype=float); w=np.clip((253-w-2)/239,0,1); w[w<.025]=0
word=Image.fromarray(np.uint8(np.round(w*255)));word=word.crop(word.getbbox())
def ink(a,c):
 im=Image.new('RGBA',a.size,(c,c,c,0));im.putalpha(a);return im
def fit(im,wh,pad=0):
 W,H=wh;r=min(W*(1-2*pad)/im.width,H*(1-2*pad)/im.height); sz=tuple(max(1,round(v*r)) for v in im.size); im=im.resize(sz,Image.Resampling.LANCZOS);o=Image.new('RGBA',wh);o.alpha_composite(im,((W-sz[0])//2,(H-sz[1])//2));return o
def resize_w(im,w):return im.resize((w,max(1,round(w*im.height/im.width))),Image.Resampling.LANCZOS)
def layout(kind):
 if kind=='horizontal':
  mh=word.height*1.65;mw=mh*mark.width/mark.height;gap=word.height*.42;return (mw+gap+word.width,mh,0,0,mh/mark.height,mw+gap,(mh-word.height)/2)
 mw=word.width*.55;mh=mw*mark.height/mark.width;gap=word.height*.38;return (word.width,mh+gap+word.height,(word.width-mw)/2,0,mw/mark.width,0,mh+gap)
def compose(m,w,kind):
 W,H,x,y,s,wx,wy=layout(kind);o=Image.new('RGBA',(round(W),round(H)));m=m.resize((round(m.width*s),round(m.height*s)),Image.Resampling.LANCZOS);o.alpha_composite(m,(round(x),round(y)));o.alpha_composite(w,(round(wx),round(wy)));return o
def path_at(a,level,tol):
 arr=np.pad(np.asarray(a,dtype=float),1);parts=[]
 for ct in find_contours(arr,level):
  if len(ct)<7:continue
  p=approximate_polygon(ct,tolerance=tol)-1
  if len(p)>=4:parts.append('M'+' L'.join(f'{x:.2f},{y:.2f}' for y,x in p)+'Z')
 return ' '.join(parts)
def paths(a,gradient):
 if not gradient:return f'<path fill-rule="evenodd" d="{path_at(a,127.5,.40)}"/>'
 out=[];prev=0
 for i in range(1,49):
  target=i/48;op=(target-prev)/(1-prev);prev=target;p=path_at(a,(i-.5)*255/48,.7)
  if p:out.append(f'<path fill-rule="evenodd" opacity="{op:.6f}" d="{p}"/>')
 return ''.join(out)
mp=paths(mark,True);wp=paths(word,False)
def svg(name,body,w,h,c):
 (ROOT/'assets/brand'/f'{name}.svg').write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" fill="{c}" role="img"><title>Downbound</title>{body}</svg>',encoding='utf-8')
for tone,c in [('black',0),('white',255)]:
 m=ink(mark,c);w=ink(word,c)
 for name,im,width in [('symbol',m,1024),('wordmark',w,2048),('lockup-horizontal',compose(m,w,'horizontal'),2400),('lockup-stacked',compose(m,w,'stacked'),1200)]:
  save(resize_w(im,width),f'assets/brand/{name}-{tone}.png')
  if c==0:save(im,f'assets/brand/source/{name}.png')
 for col,suffix in [(('#000' if c==0 else '#fff'),tone)]+([('currentColor','currentcolor')] if c==0 else []):
  svg('symbol-'+suffix,mp,*mark.size,col);svg('wordmark-'+suffix,wp,*word.size,col)
  for kind in ['horizontal','stacked']:
   W,H,x,y,s,wx,wy=layout(kind);svg('lockup-'+kind+'-'+suffix,f'<g transform="translate({x} {y}) scale({s})">{mp}</g><g transform="translate({wx} {wy})">{wp}</g>',W,H,col)
# Pale tile: preserve the source pixels, remove surrounding white canvas and apply transparent corners.
base=icon.crop((100,100,1436,1436)).convert('RGBA'); mask=Image.new('L',base.size);ImageDraw.Draw(mask).rounded_rectangle((0,0,1335,1335),radius=326,fill=255);base.putalpha(mask)
def tile(n):return base.resize((n,n),Image.Resampling.LANCZOS)
def micro(n):
 aa=np.asarray(mark,dtype=float)/255;return Image.fromarray(np.uint8(np.round(255*aa**(.62 if n<=20 else .78 if n<=32 else 1))))
def pngbytes(im):
 b=io.BytesIO();im.save(b,'PNG',optimize=True);return b.getvalue()
def ico(p,imgs):
 entries=[(n,pngbytes(im)) for n,im in sorted(imgs.items())];off=6+16*len(entries);head=[];data=[]
 for n,b in entries:head.append(struct.pack('<BBBBHHII',n%256,n%256,0,0,1,32,len(b),off));data.append(b);off+=len(b)
 p=ROOT/p;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(struct.pack('<HHH',0,1,len(entries))+b''.join(head+data))
for p,n in [('assets/icon.png',512),('public/icon.png',256),('assets/brand/app-icon-256.png',256),('assets/brand/app-icon-1024.png',1024),('assets/tray-icon.png',32)]:save(tile(n),p)
for n in (16,20,24,32,48):
 for name,c in [('tray-icon',255),('tray-icon-black',0)]:save(fit(ink(micro(n),c),(n,n),.045),f'assets/brand/{name}-{n}.png')
 save(tile(n),f'assets/brand/tray-icon-universal-{n}.png')
for n in (16,48,128):save(tile(n),f'src/extension/icons/icon{n}.png')
for c,s in [(255,''),(0,'-black')]:save(resize_w(ink(word,c),640),f'src/extension/icons/wordmark{s}.png')
ico('assets/icon.ico',{n:tile(n) for n in (16,20,24,32,40,48,64,96,128,256)})
chunks=[]
for n,tag in [(16,b'icp4'),(32,b'icp5'),(64,b'icp6'),(128,b'ic07'),(256,b'ic08'),(512,b'ic09'),(1024,b'ic10')]:
 b=pngbytes(tile(n));chunks.append(tag+struct.pack('>I',len(b)+8)+b)
b=b''.join(chunks);(ROOT/'assets/icon.icns').write_bytes(b'icns'+struct.pack('>I',len(b)+8)+b)
for p,wh in [('Square150x150Logo.png',(150,150)),('Square44x44Logo.png',(44,44)),('StoreLogo.png',(50,50)),('Wide310x150Logo.png',(310,150))]:
 im=Image.new('RGBA',wh,(16,18,22,255)); art=compose(ink(mark,255),ink(word,255),'horizontal') if wh[0]>wh[1] else base;im.alpha_composite(fit(art,wh,.12));save(im,f'assets/appx/{p}')
for p,wh in [('installerHeader.bmp',(150,57)),('installerSidebar.bmp',(164,314))]:
 im=Image.new('RGB',wh,'white');art=compose(ink(mark,0),ink(word,0),'horizontal' if wh[0]>wh[1] else 'stacked');fg=fit(art,wh,.06 if wh[0]>wh[1] else .12);im.paste(fg,(0,0),fg);im.save(ROOT/'assets'/p)
for p in ['assets/logo.jpg','public/logo.jpg']:
 im=Image.new('RGB',(1600,500),(12,12,12));fg=fit(compose(ink(mark,255),ink(word,255),'horizontal'),im.size,.12);im.paste(fg,(0,0),fg);im.save(ROOT/p,quality=95,optimize=True)

frame=Image.new('RGBA',(448,448),(16,18,22,255));frame.alpha_composite(fit(ink(mark,255),frame.size,.22));still=frame.convert('RGB')
# Generate the installer reveal from the approved horizontal lockup. The renderer preserves exact source pixels and is deterministic.
subprocess.run([sys.executable, str(ROOT/'scripts/brand/generate-installer-animation.py')], check=True)
with tempfile.TemporaryDirectory() as t:
 poster=Path(t)/'poster.png';still.save(poster);mp4=Path(t)/'welcome-motion.mp4';ff=next((str(x) for x in (ROOT/'bin/ffmpeg.exe',ROOT/'bin/ffmpeg') if x.exists()),'ffmpeg');subprocess.run([ff,'-hide_banner','-loglevel','error','-y','-loop','1','-i',str(poster),'-vf','fade=t=in:st=0:d=0.9,format=yuv420p','-t','10','-r','30','-c:v','libx264','-preset','fast','-crf','18','-movflags','+faststart',str(mp4)],check=True);(ROOT/'assets/brand/welcome-motion.b64').write_text(base64.b64encode(mp4.read_bytes()).decode()+'\n',encoding='ascii');(ROOT/'public').mkdir(exist_ok=True);shutil.copyfile(mp4,ROOT/'public/welcome-motion.mp4')
print('Brand artwork generated. Review before updating approved checksums.')
