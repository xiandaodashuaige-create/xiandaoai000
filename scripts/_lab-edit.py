import cv2,numpy as np,subprocess,math,wave,sys
from PIL import Image,ImageDraw,ImageFont,ImageFilter
W,H,FPS=720,1280,30; SP=1.2
QK='ZCOOLQingKeHuangYou-Regular.ttf'; BK='/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc'; BD='/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
F=lambda p,s:ImageFont.truetype(p,s,index=2 if p!=QK else 0)
Y=(255,221,30);WH=(255,255,255);BL=(0,0,0);RED=(235,40,40);GR=(24,178,92);NAVY=(14,32,84)
def text(rows,path=QK,stroke=9,shadow=None,rot=0,pad=30,gap=.02):
    # rows: list of rows; each row list of (txt,size,color)
    ims=[]
    for row in rows:
        w=sum(F(path,s).getlength(t) for t,s,_ in row); h=max(s for _,s,_ in row)
        im=Image.new('RGBA',(int(w)+2*pad,int(h*1.25)+2*pad)); d=ImageDraw.Draw(im); x=pad; base=pad+h
        if shadow:
            xx=x
            for t,s,c in row: d.text((xx+7,base+7),t,font=F(path,s),fill=shadow,stroke_width=stroke,stroke_fill=shadow,anchor='ls'); xx+=F(path,s).getlength(t)
        for t,s,c in row: d.text((x,base),t,font=F(path,s),fill=c,stroke_width=stroke,stroke_fill=BL,anchor='ls'); x+=F(path,s).getlength(t)
        ims.append(im)
    w=max(i.width for i in ims); hs=[int(i.height-2*pad+i.height*gap) for i in ims]
    o=Image.new('RGBA',(w,sum(hs)+2*pad)); y=0
    for i,h in zip(ims,hs): o.alpha_composite(i,((w-i.width)//2,y)); y+=h
    if rot: o=o.rotate(rot,expand=True,resample=Image.BICUBIC)
    if o.width>W-24: r=(W-24)/o.width; o=o.resize((int(o.width*r),int(o.height*r)),Image.LANCZOS)
    return o
def rr(d,b,r,**k): d.rounded_rectangle(b,r,**k)
def blend(fr,im,cx,cy,s=1,a=1):
    if s!=1: im=im.resize((max(1,int(im.width*s)),max(1,int(im.height*s))),Image.BILINEAR)
    x=int(cx-im.width/2);y=int(cy-im.height/2); A=np.asarray(im)
    x0,y0,x1,y1=max(x,0),max(y,0),min(x+im.width,W),min(y+im.height,H)
    if x0>=x1 or y0>=y1:return
    A=A[y0-y:y1-y,x0-x:x1-x]; al=(A[...,3:].astype(np.uint16)*int(a*255)//255)
    R=fr[y0:y1,x0:x1].astype(np.uint16); fr[y0:y1,x0:x1]=((A[...,:3].astype(np.uint16)*al+R*(255-al))//255).astype(np.uint8)
def pop(t,d=.16): 
    if t<0:return 0
    u=min(t/d,1); return .55+.45*(1-(1-u)**3)+.1*math.sin(math.pi*u)
# ---------- clips
clips={}
def clip(n):
    if n not in clips:
        c=cv2.VideoCapture(n+'.mp4'); fs=[]; fps=c.get(5)
        while True:
            ok,f=c.read()
            if not ok:break
            fs.append(cv2.cvtColor(cv2.resize(f,(W,H)),cv2.COLOR_BGR2RGB))
        clips[n]=(fs,fps)
    return clips[n]
def frame(n,t,z=1,cy=.42,cx=.5):
    fs,fps=clip(n); f=fs[min(max(int(t*fps),0),len(fs)-1)]
    if z!=1:
        w,h=int(W/z),int(H/z); x=int((W-w)*cx); y=int((H-h)*cy); f=cv2.resize(f[y:y+h,x:x+w],(W,H),interpolation=cv2.INTER_LINEAR)
    return f.copy()
# ---------- voice timeline
V=[('p1b',0,6.5),('p2',0,7.36),('p3',0,7.5),('p4',0,6.04)]
off={};t=.12
for n,a,b in V: off[n]=(t,a); t+=(b-a)/SP
CTA=t+.02; END=CTA+3.1/1.05+.55
T=lambda n,s: off[n][0]+(s-off[n][1])/SP
# ---------- poster cover
def cover():
    bg=Image.open('b3.png').convert('RGB').resize((W,H)).filter(ImageFilter.GaussianBlur(5)); a=np.asarray(bg).astype(float)
    g=np.linspace(0,1,H)[:,None,None]; a=a*.25+np.array([255,168,10])*.8*(1-g)+np.array([255,120,20])*.75*g; bg=Image.fromarray(a.clip(0,255).astype(np.uint8)).convert('RGBA')
    ray=Image.new('RGBA',bg.size); d=ImageDraw.Draw(ray)
    for k in range(0,360,15):
        p=[(360,640)]+[(360+1300*math.cos(math.radians(k+x)),640+1300*math.sin(math.radians(k+x))) for x in(0,6)]; d.polygon(p,fill=(255,255,255,70))
    bg.alpha_composite(ray)
    c=Image.open('cut.png'); c=c.crop(c.getbbox()); s=900/c.height; c=c.resize((int(c.width*s),900),Image.LANCZOS)
    m=c.split()[3].point(lambda v:255 if v>110 else 0); pad=Image.new('L',(c.width+60,c.height+60)); pad.paste(m,(30,30)); o=pad.filter(ImageFilter.MaxFilter(23)).filter(ImageFilter.GaussianBlur(1.5))
    st=Image.new('RGBA',pad.size,(255,255,255,0)); st.paste((255,255,255,255),(0,0),o); st.alpha_composite(c,(30,30))
    sh=Image.new('RGBA',bg.size); sh.paste((0,0,0,110),((W-st.width)//2+14-60,H-st.height+72),o.filter(ImageFilter.GaussianBlur(9))); bg.alpha_composite(sh)
    bg.alpha_composite(st.crop((0,0,st.width,min(st.height,H-(H-st.height+60)))) ,((W-st.width)//2-60,H-st.height+60))
    ph=phone([('新咨询','想预约面部护理'),('新咨询','明天下午有位吗'),('新咨询','请问在哪里'),('新咨询','想了解护理项目')]); ph=ph.resize((210,int(210*ph.height/ph.width)),Image.LANCZOS).rotate(-8,expand=True,resample=Image.BICUBIC); bg.alpha_composite(ph,(W-ph.width-6,700))
    b=text([[('消息响不停',44,WH)]],stroke=0,pad=14); bb=Image.new('RGBA',(b.width+8,b.height-6)); rr(ImageDraw.Draw(bb),(0,0,bb.width-1,bb.height-1),20,fill=RED+(255,),outline=WH,width=4); bb.alpha_composite(b,(4,-6 if False else 0)); bb=bb.rotate(6,expand=True,resample=Image.BICUBIC); bg.alpha_composite(bb,(W-bb.width-8,640))
    tt=text([[('美容院老板',138,WH)],[('广告交给我',150,Y)]],stroke=15,shadow=RED,rot=4,pad=34); bg.alpha_composite(tt,((W-tt.width)//2,58))
    s2=text([[('你只管做好服务',62,WH)]],stroke=0,pad=16); sb=Image.new('RGBA',(s2.width+30,s2.height)); rr(ImageDraw.Draw(sb),(0,0,sb.width-1,sb.height-1),26,fill=(14,32,84,245)); sb.alpha_composite(s2,(15,2)); bg.alpha_composite(sb,((W-sb.width)//2,1108))
    return bg.convert('RGB')
def phone(rows):
    im=Image.new('RGBA',(420,760)); d=ImageDraw.Draw(im); rr(d,(0,0,419,759),54,fill=(20,20,24,255)); rr(d,(14,14,405,745),42,fill=(233,240,247,255)); y=70
    for a,b in rows:
        rr(d,(32,y,388,y+140),26,fill=WH); d.ellipse((50,y+38,110,y+98),fill=GR); d.text((80,y+68),'客',font=F(BD,32),fill=WH,anchor='mm'); d.text((128,y+44),a,font=F(BD,28),fill=(110,118,130),anchor='lm'); d.text((128,y+94),b,font=F(BD,32),fill=(20,24,32),anchor='lm'); y+=160
    return im
def bubble(tx,me=False,size=40):
    f=F(BD,size); w=int(f.getlength(tx))+56; im=Image.new('RGBA',(w,size+48)); rr(ImageDraw.Draw(im),(0,0,w-1,size+47),28,fill=(GR if me else WH)+(255,)); ImageDraw.Draw(im).text((28,(size+46)//2),tx,font=f,fill=WH if me else (25,28,36),anchor='lm'); return im
def notif(tx):
    im=Image.new('RGBA',(540,118)); d=ImageDraw.Draw(im); rr(d,(0,0,539,117),30,fill=(255,255,255,240)); d.ellipse((22,25,90,93),fill=GR); d.text((56,59),'客',font=F(BD,34),fill=WH,anchor='mm'); d.text((112,40),'新咨询',font=F(BD,26),fill=(120,128,140),anchor='lm'); d.text((112,80),tx,font=F(BD,34),fill=(20,24,32),anchor='lm'); return im
# ---------- product demo (program drawn, labelled as illustration)
DB=np.asarray(Image.open('p3.png').convert('RGB').resize((W,H)).filter(ImageFilter.GaussianBlur(16))).astype(float); DB=(DB*.35+np.array(NAVY)*.65).astype(np.uint8)
def card(title,n):
    im=Image.new('RGBA',(620,700)); d=ImageDraw.Draw(im); rr(d,(0,0,619,699),40,fill=(255,255,255,255)); rr(d,(0,0,619,112),40,fill=(38,92,235)); d.rectangle((0,70,619,112),fill=(38,92,235)); d.text((36,56),'鹿联 AI 广告员工',font=F(BD,36),fill=WH,anchor='lm'); rr(d,(456,30,590,84),26,fill=(255,255,255,50)); d.text((523,57),f'第{n}步',font=F(BD,28),fill=WH,anchor='mm'); d.text((36,162),title,font=F(BK,46),fill=(20,24,32),anchor='lm'); return im,d
COPY=['下班后，给自己一小时','深层清洁 + 补水面部护理','肩颈放松，安静私密','点下面，预约你的时间']
c1,_=card('写好广告文案',1)
c2,d2=card('做好广告海报',2)
po=Image.open('b4.png').convert('RGB').resize((W,H)).crop((60,80,660,680)).resize((430,430)); m=Image.new('L',po.size); ImageDraw.Draw(m).rounded_rectangle((0,0,429,429),24,fill=255); c2.paste(po,(95,220),m); tp=text([[('下班后',74,WH)],[('来放松一下',74,Y)]],stroke=7,pad=12); c2.alpha_composite(tp,(110,430))
c3,d3=card('投放广告',3)
for i,s in enumerate(['文案已准备好','海报已准备好','投放设置已准备好']):
    y=220+i*130; rr(d3,(36,y,584,y+106),24,fill=(240,245,255)); d3.ellipse((60,y+24,118,y+82),fill=GR); d3.line([(75,y+54),(86,y+66),(105,y+41)],fill=WH,width=7); d3.text((142,y+53),s,font=F(BD,36),fill=(20,24,32),anchor='lm')
lab=text([[('界面示意',24,(210,218,235))]],path=BD,stroke=0,pad=6)
def demo(k,t,g):
    f=DB.copy(); 
    if k<3:
        c=[c1,c2,c3][k]
        if k==0:
            c=c1.copy(); d=ImageDraw.Draw(c); left=int(t/.028)
            for i,l in enumerate(COPY):
                s=l[:max(0,left)]; left-=len(l); d.text((36,250+i*92),s,font=F(BD,40),fill=(45,52,66),anchor='lm')
        u=1-(1-min(t/.18,1))**3; blend(f,c,360,560+int((1-u)*500))
    else:
        blend(f,HD,360,250)
        for i,(tx,me,t0) in enumerate([('你好，想预约面部护理',0,.02),('您好，可以的，马上帮您安排',1,.55),('您方便哪天过来',1,.95)]):
            if t>t0: b=bubble(tx,me,38); blend(f,b,(40+b.width/2) if not me else (680-b.width/2),400+i*130,pop(t-t0))
    blend(f,lab,632,1236); return f
HD=Image.new('RGBA',(640,120)); _d=ImageDraw.Draw(HD); rr(_d,(0,0,639,119),36,fill=(255,255,255,255)); _d.ellipse((24,24,96,96),fill=(38,92,235)); _d.text((60,60),'AI',font=F(BD,32),fill=WH,anchor='mm'); _d.text((118,42),'鹿联 AI 广告员工',font=F(BD,34),fill=(20,24,32),anchor='lm'); _d.text((118,84),'正在接待新客人',font=F(BD,26),fill=GR,anchor='lm')
# ---------- shot list (final seconds)
S=[(0,'cover'),(T('p1b',1.1),'p1b',1.0),(T('p1b',3.86),'p1b',1.28),(T('p1b',5.08),'p1b',1.08),
(T('p2',0),'p2',1.0),(T('p2',1.86),'b1',0,1.15),(T('p2',3.6),'b2',1.3,1.0),(T('p2',6.2),'p2',1.18),
(T('p3',0),'p3',1.0),(T('p3',1.4),'p3',1.25),(T('p3',2.85),'d',0),(T('p3',3.92),'d',1),(T('p3',4.65),'d',2),(T('p3',5.42),'d',3),
(T('p4',0),'p4',1.12),(T('p4',1.95),'b4',.9,1.22),(T('p4',2.97),'p4',1.0),(T('p4',4.98),'p4',1.25),(CTA,'b3',.4,1.0),(CTA+1.15,'end')]
# subtitles: (start,end,rows,big)
n=lambda s:[[(s,62,WH)]]
B=lambda a,b:[[(a,84,WH)],[(b,112,Y)]]
SUB=[(T('p1b',1.1),T('p1b',2.0),n('每个城市')),(T('p1b',2.0),T('p1b',3.86),B('只帮一位','美容院老板')),(T('p1b',3.86),T('p1b',5.08),B('广告','我来负责')),(T('p1b',5.08),T('p1b',6.5),B('你只管','做好服务')),
(T('p2',0),T('p2',1.86),n('很多店不是手艺不好')),(T('p2',1.86),T('p2',3.6),B('是','没人知道你')),(T('p2',3.6),T('p2',4.85),n('手上在做脸')),(T('p2',4.85),T('p2',6.2),n('消息响了没空回')),(T('p2',6.2),T('p2',7.36),B('客人','就走了')),
(T('p3',0),T('p3',2.85),B('鹿联','AI广告员工')),(T('p3',2.85),T('p3',3.92),n('帮你写文案')),(T('p3',3.92),T('p3',4.65),n('做海报')),(T('p3',4.65),T('p3',5.42),n('投广告')),(T('p3',5.42),T('p3',6.45),n('客人来问')),(T('p3',6.45),T('p3',7.5),B('马上','接住')),
(T('p4',0),T('p4',.8),n('老板')),(T('p4',.8),T('p4',2.97),B('你只管专心','做好服务')),(T('p4',2.97),T('p4',3.75),n('写广告')),(T('p4',3.75),T('p4',4.98),n('回消息这些事')),(T('p4',4.98),T('p4',6.04),B('交给它','来盯')),(CTA,CTA+1.15,B('现在就','WhatsApp 我们'))]
SUB=[(a,b,text(r,path=QK if len(r)>1 else BK,stroke=12 if len(r)>1 else 7,shadow=RED if len(r)>1 else None,rot=3 if len(r)>1 else 0),len(r)>1) for a,b,r in SUB]
top=text([[('美容院老板 ',36,Y),('写广告 接消息 有帮手',36,WH)]],path=BK,stroke=6,pad=14)
NT=[(T('p2',3.75),notif('想预约面部护理')),(T('p2',4.45),notif('明天下午有位吗')),(T('p2',5.3),notif('还在吗'))]
CV=cover(); CV.save('cover.jpg',quality=94); CVa=np.asarray(CV)
def endcard(t):
    f=np.asarray(EB).copy(); blend(f,E1,360,330,pop(t)); 
    if t>.15: blend(f,E2,360,560,pop(t-.15))
    if t>.3: blend(f,E3,360,860,pop(t-.3)*(1+.035*math.sin(t*9)))
    if t>.3: blend(f,E4,360,730+int(14*math.sin(t*10)))
    return f
eb=np.asarray(Image.open('b3.png').convert('RGB').resize((W,H)).filter(ImageFilter.GaussianBlur(12))).astype(float); EB=(eb*.4+np.array(NAVY)*.6).astype(np.uint8)
E1=text([[('广告交给它',112,WH)],[('你专心做服务',112,Y)]],stroke=12,shadow=RED,rot=3); E2=text([[('鹿联广告投放AI员工',54,WH)]],stroke=6)
E3=Image.new('RGBA',(560,150)); rr(ImageDraw.Draw(E3),(0,0,559,149),75,fill=GR+(255,),outline=WH,width=6); ImageDraw.Draw(E3).text((280,52),'WhatsApp 我们',font=F(BK,52),fill=WH,anchor='mm'); ImageDraw.Draw(E3).text((280,110),'免费广告体检',font=F(BD,34),fill=WH,anchor='mm')
E4=Image.new('RGBA',(100,100)); ImageDraw.Draw(E4).polygon([(8,20),(92,20),(50,86)],fill=Y+(255,),outline=BL)
def draw(t):
    i=max(k for k,s in enumerate(S) if s[0]<=t+1e-6); s=S[i]; lt=t-s[0]; k=s[1]; nxt=S[i+1][0] if i+1<len(S) else END; pr=lt/max(nxt-s[0],.01)
    if k=='cover':
        z=1.12-.12*(1-(1-min(lt/.2,1))**3)+.02*lt; w,h=int(W/z),int(H/z); f=cv2.resize(CVa[(H-h)//2:(H-h)//2+h,(W-w)//2:(W-w)//2+w],(W,H)); return f
    if k=='end': return endcard(lt)
    if k=='d': f=demo(s[2],lt,t)
    elif k[0]=='p': f=frame(k,off[k][1]+(t-off[k][0])*SP,s[2]*(1+.05*pr),.3)
    else: f=frame(k,s[2]+lt*1.1,s[3]*(1+.07*pr),.05 if k=='b4' else .4,.1 if k=='b4' else .5)
    if lt<.07: f=cv2.addWeighted(f,1,np.full_like(f,255),.28*(1-lt/.07),0)
    if k!='d' : blend(f,top,360,92)
    if k=='b2':
        vis=[(a,im) for a,im in NT if t>=a][-2:]
        for j,(a,im) in enumerate(reversed(vis)): blend(f,im,360,640+j*130,pop(t-a))
    for a,b,im,big in SUB:
        if a<=t<b: blend(f,im,360,(1010 if k!='d' else 1080) if big else (1040 if k!='d' else 1090),pop(t-a,.13)); break
    return f
N=int(END*FPS)
if __name__=='__main__':
    p=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s','720x1280','-r','30','-i','-','-c:v','libx264','-preset','medium','-crf','18','-pix_fmt','yuv420p','v.mp4'],stdin=subprocess.PIPE)
    for i in range(N): p.stdin.write(draw(i/FPS).tobytes())
    p.stdin.close(); p.wait()
    # sound effects
    sr=44100; x=np.zeros(int(END*sr)+sr); rng=np.random.default_rng(1)
    def add(t,s,g): i=int(max(t,0)*sr); x[i:i+len(s)]+=s*g
    tt=np.arange(int(.22*sr))/sr; nz=rng.normal(size=len(tt)); wh=np.convolve(nz,np.ones(14)/14,'same')*np.sin(np.pi*tt/.22)**2
    tb=np.arange(int(.35*sr))/sr; boom=np.sin(2*np.pi*(95*tb-90*tb**2))*np.exp(-tb*11)
    td=np.arange(int(.3*sr))/sr; ding=(np.sin(2*np.pi*1318*td)+.6*np.sin(2*np.pi*1976*td))*np.exp(-td*14)
    tp_=np.arange(int(.07*sr))/sr; popp=np.sin(2*np.pi*(520+2600*tp_)*tp_)*np.exp(-tp_*45)
    for s in S[1:]: add(s[0]-.11,wh,.35)
    add(0,boom,.8); add(CTA+1.15,boom,.7)
    for a,b,im,big in SUB:
        if big: add(a,boom,.33)
    for a,_ in NT: add(a,ding,.22)
    for o in(.02,.55,.95): add(T('p3',5.42)+o,popp,.5)
    w=wave.open('sfx.wav','wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes((x.clip(-1,1)*32767).astype(np.int16).tobytes()); w.close()
    fc=''.join(f"[{i}:a]atrim={a}:{b},asetpts=PTS-STARTPTS,atempo={SP},aresample=44100,adelay={int(off[n_][0]*1000)}:all=1[a{i}];" for i,(n_,a,b) in enumerate(V))
    fc+=f"[4:a]atrim=7.93:11.05,asetpts=PTS-STARTPTS,atempo=1.05,aresample=44100,volume=1.0,adelay={int(CTA*1000)}:all=1[a4];[a0][a1][a2][a3][a4]amix=5:normalize=0,highpass=f=80,loudnorm=I=-15:TP=-2,aresample=44100,apad,atrim=0:{END},asplit[vo][k];[5:a]aresample=44100,atrim=0:{END},volume=0.55,afade=t=out:st={END-.6}:d=0.6[m];[m][k]sidechaincompress=threshold=0.03:ratio=7:attack=15:release=260[mm];[6:a]volume=.55[s];[vo][mm][s]amix=3:normalize=0:duration=first,alimiter=limit=.93,loudnorm=I=-12.8:TP=-1[o]"
    ins=[y for n_,_,_ in V for y in('-i',n_+'.mp4')]+['-i','cta.wav','-i','bgm.mp3','-i','sfx.wav','-i','v.mp4']
    subprocess.run(['ffmpeg','-v','error','-y',*ins,'-filter_complex',fc,'-map','7:v','-map','[o]','-c:v','copy','-c:a','aac','-b:a','192k','-ar','44100','-shortest','-movflags','+faststart','out.mp4'],check=True)
    print('END',END,'cuts',len(S)-1,'avg',END/len(S))
