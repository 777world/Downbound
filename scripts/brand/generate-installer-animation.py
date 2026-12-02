#!/usr/bin/env python3
"""Recreate the original staged symbol / wordmark animation using approved falcon artwork."""
from pathlib import Path
from PIL import Image, ImageChops, ImageFilter
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'installer/Downbound.Setup/Assets/brand/downbound-logo-animation.gif'
W,H=553,309
BG=0 # WPF remattes pure black to its actual background.
lock=Image.open(ROOT/'assets/brand/lockup-horizontal-white.png').convert('RGBA')
lock=lock.crop(lock.getchannel('A').getbbox())
lock=lock.resize((475,round(475*lock.height/lock.width)),Image.Resampling.LANCZOS)
symbol=Image.open(ROOT/'assets/brand/symbol-white.png').convert('RGBA')
symbol=symbol.crop(symbol.getchannel('A').getbbox())
symbol=symbol.resize((112,round(112*symbol.height/symbol.width)),Image.Resampling.LANCZOS)
frames=[]; durations=[]
def canvas(): return Image.new('RGBA',(W,H),(BG,BG,BG,255))
def opacity(im,amount):
    im=im.copy(); im.putalpha(im.getchannel('A').point(lambda p:round(p*amount))); return im
def center(im): return ((W-im.width)//2,(H-im.height)//2)
def add(im,ms): frames.append(im.convert('RGB')); durations.append(ms)
def reveal(im,fraction,amount):
    # Soft vertical lighting follows the original staggered symbol build.
    a=im.getchannel('A'); m=Image.new('L',im.size)
    for y in range(im.height):
        v=max(0,min(1,(fraction*im.height-y+18)/36))
        m.paste(round(255*amount*v),(0,y,im.width,y+1))
    im=im.copy(); im.putalpha(ImageChops.multiply(a,m)); return im
for f,a in [(0.22,.18),(.38,.65),(.63,.92),(.88,1),(1.25,1)]:
    c=canvas(); c.alpha_composite(reveal(symbol,f,a),center(symbol)); add(c,140)
# Original motion: the isolated symbol settles left as the wordmark resolves.
# The finished frame is always the exact approved horizontal lockup, resized only.
x,y=center(lock)
for p in [.35,.70,1]:
    c=canvas()
    if p<1:
        # Crossfade from the centered symbol to the full lockup with slight optical blur.
        c.alpha_composite(opacity(symbol,1-p),(round(center(symbol)[0]*(1-p)+x*p),center(symbol)[1]))
        c.alpha_composite(opacity(lock.filter(ImageFilter.GaussianBlur((1-p)*2.2)),p),(x,y))
    else: c.alpha_composite(lock,(x,y))
    add(c,140 if p<1 else 650)
for a in [.65,.25]:
    c=canvas(); c.alpha_composite(opacity(lock,a),(x,y)); add(c,140)
pal=Image.new('P',(1,1)); pal.putpalette([v for i in range(256) for v in (i,i,i)])
indexed=[f.convert('L').quantize(palette=pal,dither=Image.Dither.NONE) for f in frames]
indexed[0].save(OUT,save_all=True,append_images=indexed[1:],duration=durations,loop=0,disposal=2,optimize=False)
with Image.open(OUT) as g:
    assert g.size==(W,H) and g.n_frames==len(frames) and g.info.get('loop')==0
    g.seek(7)
    assert ImageChops.difference(g.convert('RGB'),frames[7]).getbbox() is None
    print('Original-style GIF:',g.size,g.n_frames,'frames, loop enabled')