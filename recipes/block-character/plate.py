import cv2,numpy as np,sys,json
S=sys.argv[2]; c=cv2.VideoCapture(sys.argv[1]); F=[]
while True:
    ok,f=c.read()
    if not ok: break
    F.append(f[578:1130])
F=np.array(F); n=len(F); print(F.shape)
idx=np.arange(0,n,4); G=F[idx].astype(np.int16)
# static office: the value most frames agree on = densest cluster per pixel
best=np.zeros(G.shape[1:3],int); plate=np.zeros(G.shape[1:],np.uint8)
for k in range(0,len(G),2):
    near=(np.abs(G-G[k]).max(-1)<12).sum(0); m=near>best
    best[m]=near[m]; plate[m]=G[k][m].astype(np.uint8)
med=np.median(F[idx],0).astype(np.uint8)
cv2.imwrite(S+"/plate.png",plate); cv2.imwrite(S+"/support.png",(best*255/len(G)).astype(np.uint8))
rows=[]
for i in range(0,n,10):
    d=(np.abs(F[i].astype(int)-plate).max(-1)>28).astype(np.uint8)
    d=cv2.morphologyEx(d,cv2.MORPH_OPEN,np.ones((5,5)))
    k,l,s,_=cv2.connectedComponentsWithStats(d)
    if k<2: continue
    j=1+s[1:,4].argmax(); x,y,w,h,a=s[j]; rows.append((i,int(x),int(y+578),int(w),int(h),int(a)))
print(rows)
cv2.imwrite(S+"/plate_view.png",np.hstack([plate,cv2.cvtColor(cv2.imread(S+"/support.png",0),cv2.COLOR_GRAY2BGR)]))
