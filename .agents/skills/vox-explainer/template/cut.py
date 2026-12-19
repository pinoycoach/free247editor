"""Cut a person out of frames of src.mp4 (run inside the scratch dir). Writes cut/<seconds>.png and the check sheet cuts.jpg.
Each row is (seconds, hair centre x, hairline y, half width, top of hair), read off a 180x320 thumbnail; P patches the neck, read off cuts.jpg (270x480)."""
import cv2,numpy as np,os
cap=cv2.VideoCapture('src.mp4'); R=[]; os.makedirs('cut',exist_ok=True)   # imwrite fails silently without the folder
for t,hx,hy,hw,top in [(0.1,95,75,36,46),(2.2,95,62,34,36),(3.4,95,60,36,32),(5.9,90,45,40,12),(7.6,100,45,40,10),(8.4,90,45,42,12),(9.9,85,45,44,7)]:
    cap.set(cv2.CAP_PROP_POS_MSEC,t*1000); ok,f=cap.read(); assert ok,f'no frame at {t} s in src.mp4'; s=cv2.resize(f,(540,960))
    g=cv2.cvtColor(s,cv2.COLOR_BGR2GRAY); m=np.full(g.shape,cv2.GC_PR_BGD,np.uint8)
    m[cv2.GaussianBlur(g,(0,0),3)>75]=cv2.GC_PR_FGD; m[cv2.erode((g>100).astype(np.uint8),np.ones((9,9)))>0]=cv2.GC_FGD
    m[:40]=cv2.GC_BGD
    # hair is as dark as the wall: seed it above the face
    cv2.ellipse(m,(hx*3,hy*3),(hw*3,(hy-top)*3),0,180,360,cv2.GC_FGD,-1); fc=0
    cv2.ellipse(m,(hx*3,(hy+36)*3),((hw-5)*3,40*3),0,0,360,cv2.GC_FGD,-1)
    P={0.1:[(122,212),(172,212),(168,240),(150,258),(118,228)],2.2:[(98,165),(160,195),(165,225),(105,215)],7.6:[(97,172),(140,195),(135,215),(100,232)],8.4:[(110,172),(165,205),(165,225),(135,215)]}.get(t)
    if P: cv2.fillPoly(m,[np.array(P)*2],cv2.GC_FGD)
    a=np.zeros((1,65));b=np.zeros((1,65)); cv2.grabCut(s,m,None,a,b,6,cv2.GC_INIT_WITH_MASK)
    k=((m==1)|(m==3)).astype(np.uint8); k=cv2.morphologyEx(k,cv2.MORPH_CLOSE,np.ones((9,9)))
    n,l,st,_=cv2.connectedComponentsWithStats(k); k=(l==1+np.argmax(st[1:,4])).astype(np.uint8)
    cs,_=cv2.findContours(k,cv2.RETR_CCOMP,cv2.CHAIN_APPROX_NONE)
    inv=(k==0).astype(np.uint8); n,l,st,_=cv2.connectedComponentsWithStats(inv)
    for i in range(1,n):
        if st[i,4]<1500: k[l==i]=1
    k=cv2.GaussianBlur(k*255,(0,0),2); K=cv2.resize(k,(1080,1920),interpolation=cv2.INTER_CUBIC); K=np.clip((K.astype(float)-110)*7,0,255).astype(np.uint8)
    cv2.imwrite(f'cut/{t}.png',np.dstack([f,K])); print(t,fc)
    A=K[...,None]/255; R.append(cv2.resize((f*A+np.array([60,220,255])*(1-A)).astype(np.uint8),(270,480)))
cv2.imwrite('cuts.jpg',np.hstack(R))
