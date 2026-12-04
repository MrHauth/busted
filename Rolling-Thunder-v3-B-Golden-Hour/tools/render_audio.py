import numpy as np, subprocess, wave, json, os, sys
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','assets','audio'); os.makedirs(OUT,exist_ok=True)
rng=np.random.default_rng(7)
def wavwrite(path,x,sr):
    x=np.clip(x,-1,1); d=(x*32767).astype('<i2')
    with wave.open(path,'wb') as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(d.tobytes())
def load(f,sr):
    r=subprocess.run(['ffmpeg','-v','error','-i',f,'-ac','1','-ar',str(sr),'-f','f32le','-'],capture_output=True).stdout
    return np.frombuffer(r,dtype=np.float32).astype(np.float64)
def rms(x): return np.sqrt(np.mean(x**2)+1e-12)
def lorentz(f,f0,q): return 1/np.sqrt(1+(q*(f/f0-f0/np.maximum(f,1e-3)))**2)

# ---------- engines ----------
def engine(rpm0,cyl,load,kind,sr=22050,dur=1.1):
    Tc=120.0/rpm0; N=max(1,round(dur/Tc)); L=int(round(N*Tc*sr)); rpm=N*120.0*sr/L
    Tc=L/sr/N
    x=np.zeros(L)
    # firing pattern (V8 cross-plane-ish uneven vs smooth V6/V10)
    for c in range(N):
        for i in range(cyl):
            base=(i+ (0.12 if (kind=='v8' and i%2) else 0.0)*(1 if i%4<2 else -1))*Tc/cyl
            amp=1.0+0.18*rng.standard_normal()+(0.22 if (kind=='v8' and i%4 in (1,2)) else 0)
            t=(c*Tc+base)*sr; i0=int(t)%L; fr=t-int(t)
            x[i0]+=amp*(1-fr); x[(i0+1)%L]+=amp*fr
    X=np.fft.rfft(x); f=np.fft.rfftfreq(L,1/sr)
    fc=(330+rpm*0.30)*(1.0 if load>0.5 else 0.6)
    H=1/(1+(f/fc)**2)**1.4
    res={'v8':[(95,3,1.0),(190,4,0.9),(420,5,0.7),(850,6,0.35)],'v6':[(140,3,0.8),(300,4,0.8),(620,5,0.7),(1250,6,0.4),(2400,5,0.25)]}[kind]
    R=np.zeros_like(f)
    for f0,q,g in res: R+=g*lorentz(f,f0*(0.8+rpm/9000),q)
    H=H*(0.35+R)
    H=H/(1+(60/np.maximum(f,1))**4)   # sub cut
    y=np.fft.irfft(X*H,L)
    y=y/ (np.max(np.abs(y))+1e-9)
    # intake / mechanical noise, modulated by firing
    nz=np.fft.irfft(np.fft.rfft(rng.standard_normal(L))*(lorentz(f,500+rpm*0.12,0.9)),L); nz/=np.max(np.abs(nz))
    env=np.fft.irfft(np.fft.rfft(np.abs(x))*(1/(1+(f/(rpm/60*cyl/2*0.7+40))**2)),L); env=env/np.max(env)
    mix=y+nz*env*(0.05+0.16*load)+0.02*nz*(0.4+load)
    drive=1.1+1.5*load
    z=np.tanh(mix*drive)
    # mild post-lowpass to tame fizz
    Z=np.fft.rfft(z); z=np.fft.irfft(Z/(1+(f/(fc*1.5+350))**3),L)
    z=z-np.mean(z); z*= (0.16 if load>0.5 else 0.10)/rms(z)
    return z,rpm
LAYERS=[800,1400,2300,3500,5000,6800]
meta={}
for kind,cyl in (('v8',8),('v6',6)):
    meta[kind]={'rpms':[],'files':[]}
    for rp in LAYERS:
        for ld,tag in ((1.0,'on'),(0.0,'off')):
            z,real=engine(rp,cyl,ld,kind)
            fn=f'eng_{kind}_{rp}_{tag}.wav'; wavwrite(f'{OUT}/{fn}',z,22050)
            if tag=='on': meta[kind]['rpms'].append(round(real,1))
json.dump(meta,open(f'{OUT}/engines.json','w'))
print(meta)

# ---------- sirens (phase-continuous, seamless) ----------
def siren(prof,period,lo,hi,sr=22050,hard=True):
    L=int(period*sr); t=np.arange(L)/sr; p=prof(t/period)
    f=lo+(hi-lo)*p
    ph=np.cumsum(f)/sr; k=round(ph[-1]); ph=ph*(k/ph[-1])
    w=np.zeros(L)
    for h,a in ((1,1.0),(2,0.45),(3,0.62),(4,0.2),(5,0.3),(6,0.12),(7,0.12)): w+=a*np.sin(2*np.pi*h*ph+0.3*h)
    w=np.tanh(w*0.9)
    F=np.fft.rfft(w); fr=np.fft.rfftfreq(L,1/sr)
    # horn-like cabinet resonance
    H=0.25+lorentz(fr,1500,1.2)+0.6*lorentz(fr,3100,2)
    w=np.fft.irfft(F*H/(1+(fr/6500)**4),L); w/=rms(w); return w*0.2
wail=siren(lambda u:0.5-0.5*np.cos(2*np.pi*u),3.6,640,1180)
yelp=siren(lambda u:0.5-0.5*np.cos(2*np.pi*u),0.32*4,620,1320)
hilo=siren(lambda u:(u*2%1<0.5)*1.0,1.2,700,960)   # two-tone European 'ni-na'
for n,w in (('siren_wail',wail),('siren_yelp',yelp),('siren_hilo',hilo)): wavwrite(f'{OUT}/{n}.wav',w,22050)

# ---------- real recordings: crop + seamless crossfade ----------
def calm_window(x,sr,sec):
    W=int(sec*sr); best=None
    step=int(0.5*sr); hop=int(0.1*sr)
    for s in range(0,len(x)-W,step):
        seg=x[s:s+W]; r=np.sqrt(np.convolve(seg**2,np.ones(hop)/hop,'valid')[::hop])
        score=np.max(r)/(np.mean(r)+1e-9)+0.3*np.std(r)/(np.mean(r)+1e-9)
        if best is None or score<best[0]: best=(score,s)
    return best[1]
def loopify(x,sr,xf=2.0):
    n=int(xf*sr); a=x[:n]; b=x[-n:]; t=np.linspace(0,1,n)
    mid=x[n:-n]; cross=b*np.cos(t*np.pi/2)+a*np.sin(t*np.pi/2)   # tail fades out while head fades in
    return np.concatenate([cross,mid])
def amb(src,name,sec,sr=16000,lp=None,gain=0.2,hp=40):
    x=load(src,sr); s=calm_window(x,sr,sec+4) if len(x)>sr*(sec+4) else 0
    x=x[s:s+int((sec+4)*sr)]; x=x-np.mean(x)
    F=np.fft.rfft(x); f=np.fft.rfftfreq(len(x),1/sr); F*=1/(1+(hp/np.maximum(f,1))**4)
    if lp: F/= (1+(f/lp)**4)
    x=np.fft.irfft(F,len(x)); x=loopify(x,sr,2.0); x*=gain/rms(x); x=np.clip(x,-0.95,0.95)
    wavwrite(f'{OUT}/{name}.wav',x,sr); print(name,len(x)/sr,'s',round(rms(x),3))
amb('bsb0910.mp3','amb_tokyo',24,gain=0.16)
amb('amb_rain_loop_1.mp3','amb_rain',16,gain=0.2)
amb('bsb0595.mp3','amb_dubai',20,gain=0.14,lp=5000)
amb('bsb0526.mp3','amb_crowd',16,gain=0.14)
amb('bsb0146.mp3','wind',16,gain=0.2)
amb('bsb0500.mp3','squeal',6,sr=22050,gain=0.22,hp=300)
print('done')
