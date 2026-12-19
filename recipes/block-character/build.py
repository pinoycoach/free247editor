"""Block character acting out a meme in place of the person. python build.py out.mp4 | --sheet out.png t1 t2 ..."""
import sys, subprocess, wave
from pathlib import Path
import cv2, numpy as np
A = Path(__file__).parent / "assets"
Y0, YB, W, FPS, N, SS = 578, 1125, 720, 30, 304, 2
H = YB - Y0
CAM = 60.0  # camera distance in blocks

# ---------- empty office: fill the spot the person never left ----------
plate = cv2.imread(str(A / "plate.png"))[:H]
hole = np.zeros(plate.shape[:2], np.uint8); hole[160:515, 195:402] = 1
hole &= (cv2.imread(str(A / "support.png"), 0)[:H] < 200).astype(np.uint8)
plate = cv2.inpaint(plate, cv2.dilate(hole, np.ones((9, 9))), 7, cv2.INPAINT_TELEA)
card = cv2.imread(str(A / "card.png"), cv2.IMREAD_UNCHANGED)

# ---------- voice level per frame drives the mouth and the shaking ----------
w = wave.open(str(A / "l23.wav")); a = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(float)
a = a.reshape(-1, w.getnchannels()).mean(1); hop = w.getframerate() / FPS
env = np.array([np.sqrt((a[int(i*hop):int((i+1)*hop)]**2).mean()) if (i+1)*hop <= len(a) else 0 for i in range(N)])
env = np.clip(env / np.percentile(env, 92), 0, 1)
env = np.convolve(env, [.25, .5, .25], "same")

# ---------- colours (BGR) taken from the picture ----------
HAIR = [(22,38,62),(30,52,86),(16,26,42),(26,46,74),(36,60,98)]
SKIN = [(118,166,224),(108,154,212),(126,174,232),(112,160,216)]
NAVY = [(84,38,24),(104,50,34),(62,26,16),(92,44,28)]
JEAN = [(52,44,42),(60,52,48),(46,38,36)]
RED = [(38,32,186),(44,38,200),(32,26,168)]
CYAN = [(236,220,120),(250,240,190),(200,170,60)]

def rot(yaw=0, pitch=0, roll=0):
    y, p, r = np.radians([yaw, pitch, roll]); c, s = np.cos, np.sin
    return (np.array([[c(y),0,s(y)],[0,1,0],[-s(y),0,c(y)]]) @ np.array([[1,0,0],[0,c(p),-s(p)],[0,s(p),c(p)]])
            @ np.array([[c(r),-s(r),0],[s(r),c(r),0],[0,0,1]]))

def box(lo, hi, pal, size=1.0, seed=0):
    """Six tiled faces of a block -> list of (4x3 corners, normal, colour)."""
    lo, hi, out = np.array(lo, float), np.array(hi, float), []
    rng = np.random.default_rng(seed)
    for ax in range(3):
        u, v = (ax+1) % 3, (ax+2) % 3
        nu, nv = (max(1, round((hi[k]-lo[k]) / size)) for k in (u, v))
        for side in (0, 1):
            n = np.zeros(3); n[ax] = 1 if side else -1
            for i in range(nu):
                for j in range(nv):
                    q = np.zeros((4, 3)); q[:, ax] = hi[ax] if side else lo[ax]
                    us, vs = lo[u] + (hi[u]-lo[u])*np.array([i, i+1])/nu, lo[v] + (hi[v]-lo[v])*np.array([j, j+1])/nv
                    q[:, u] = us[[0, 1, 1, 0]]; q[:, v] = vs[[0, 0, 1, 1]]
                    out.append((q, n, pal[rng.integers(len(pal))]))
    return out

def flat(x0, y0, x1, y1, col, z=4.06):
    return (np.array([[x0,y0,z],[x1,y0,z],[x1,y1,z],[x0,y1,z]], float), np.array([0,0,1.]), col)

# ---------- the head, origin at the neck, 8 blocks tall ----------
HEAD = box((-4,0,-4), (4,8,4), SKIN, .75, 1) + box((-.8,2.9,4), (.8,4.2,5.2), SKIN, .8, 2)
HEAD += box((-4.5,7,-4.6), (4.5,9,4.5), HAIR, .9, 3) + box((-4.5,.8,-4.7), (4.5,7.5,-1.6), HAIR, .9, 4)
HEAD += box((-3.6,8.6,-3.6), (3.2,9.7,3.4), HAIR, .9, 5) + box((-1,9.2,-2.6), (2.6,10.1,2), HAIR, .9, 6)
for k, (x0, x1, y) in enumerate([(-4.8,-3.7,4.7),(-3.7,-2.3,6.3),(-2.3,-1.2,5.9),(-1.2,0,6.7),(0,1.2,5.9),(1.2,2.6,6.6),(2.6,3.7,6.0),(3.7,4.8,5.0)]):
    HEAD += box((x0,y,3.6), (x1,8.3,5.0 + .25*(k % 2)), HAIR, .7, 10+k)
for sx in (-1, 1):
    lo, hi = sorted((sx*3.9, sx*4.6))
    HEAD += box((lo,4.3,.6), (hi,8,4.4), HAIR, .8, 20+sx) + box((lo,2.6,-2), (hi,8,-.4), HAIR, .8, 23+sx)
    lo, hi = sorted((sx*4, sx*4.9))
    HEAD += box((lo,2.3,-.5), (hi,5,.8), SKIN, .7, 26+sx)
    lo, hi = sorted((sx*4.5, sx*5.2))
    HEAD += box((lo,1.6,-.15), (hi,2.4,.65), CYAN, .35, 29+sx)

def face(mouth, eyes, brow):
    """mouth 0..1 open, eyes 1 open .. 0 squeezed shut, brow 0..1 raised."""
    f, dark, out = [], (14,22,34), (46,44,128)
    for sx in (-1, 1):
        cx = sx*2.1
        if eyes > .35:
            h = .55 + .55*eyes
            f += [flat(cx-.95,4.2,cx+.95,4.2+h,(236,232,236)), flat(cx-.75,4.2,cx+.4,4.2+h,(20,44,78),4.09),
                  flat(cx-.4,4.2,cx+.15,4.2+h,(8,10,14),4.12), flat(cx-1.05,4.2+h,cx+1.05,4.55+h,dark,4.1)]
        else:  # happy ^ eyes
            f += [flat(cx-.55,4.75,cx+.55,5.1,dark), flat(cx-1.15,4.4,cx-.55,4.8,dark), flat(cx+.55,4.4,cx+1.15,4.8,dark)]
        b = 5.65 + .35*brow
        f += box((cx-1.1,b,4), (cx+1.1,b+.45,4.3), [dark,(20,32,48)], .7, 40+sx)
        f += [flat(sx*3.2-.6,2.6,sx*3.2+.6,3.2,(112,132,224))]  # flushed cheeks
    h = round((.35 + 2.15*mouth) * 4) / 4; wd = 1.6 + .9*mouth; top = 2.75; bot = top - h
    f += [flat(-wd-.2,bot-.2,wd+.2,top+.2,out), flat(-wd,bot,wd,top,(26,16,62),4.09),
          flat(-wd-.6,top-.1,-wd,top+.5,out), flat(wd,top-.1,wd+.6,top+.5,out)]
    f += [flat(-wd+.1,top-min(.45,h),wd-.1,top,(238,242,246),4.12)]
    if h > .9: f += [flat(-wd+.5,bot,wd-.5,bot+h*.38,(122,112,226),4.12)]
    return f

TORSO = box((-4,0,-2), (4,12,2), NAVY, 1, 50) + box((-1.6,10.8,1.9), (1.6,12,2.12), SKIN, .8, 51) + box((-.7,9.9,1.9), (.7,10.8,2.12), SKIN, .7, 52)
UPPER = box((-1.75,-5.2,-1.75), (1.75,1.5,1.75), NAVY, 1, 60)
LOWER = box((-1.5,-7.2,-1.5), (1.5,.8,1.5), SKIN, 1, 61)
THIGH = box((-1.9,-7,-1.9), (1.9,0,1.9), JEAN, 1, 62)
SHIN = box((-1.8,-8,-1.8), (1.8,.5,1.8), JEAN, 1, 63)
CHAIR = box((-5.2,-3.2,-4), (5.2,-2,4), RED, 1.3, 70) + box((-5.2,-2,-4.6), (5.2,9,-3.6), RED, 1.3, 71) + \
        box((-5,-16,-4), (-3.8,-3,-3), RED, 1.2, 72) + box((3.8,-16,-4), (5,-3,-3), RED, 1.2, 73)

def place(quads, R, t): return [(q @ R.T + t, R @ n, c) for q, n, c in quads]

def arm(S, T, pole, L1=5.2, L2=6.3):
    """Two-bone reach from shoulder S to hand target T, elbow towards pole."""
    d = T - S; L = min(np.linalg.norm(d), L1 + L2 - .05); d = d / np.linalg.norm(d)
    x = (L1**2 - L2**2 + L*L) / (2*L); h = np.sqrt(max(L1**2 - x*x, 0))
    p = pole - d*(pole @ d); p /= np.linalg.norm(p); E = S + d*x + p*h; T = S + d*L
    def bone(a, b):
        y = (a-b)/np.linalg.norm(a-b); z = np.cross(np.cross(y, [0,0,1.]), y)
        if np.linalg.norm(z) < .2: z = np.cross(np.cross(y, [0,1.,0]), y)
        z /= np.linalg.norm(z); return np.stack([np.cross(y, z), y, z], 1)
    return place(UPPER, bone(S, E), S) + place(LOWER, bone(E, T), E)

LIGHT = np.array([-.45, .7, .75]); LIGHT /= np.linalg.norm(LIGHT)

def draw(img, zb, quads, ox, oy, s):
    """Project and paint with a depth buffer; ox,oy = hip on screen, s = pixels per block."""
    f = s*CAM*SS
    for q, n, c in quads:
        if n @ (np.array([0, 0, CAM]) - q.mean(0)) <= 0: continue
        iz = 1/(CAM - q[:, 2]); P = np.stack([ox*SS + f*q[:, 0]*iz, oy*SS - f*q[:, 1]*iz], 1)
        x0, y0 = np.maximum(np.floor(P.min(0)).astype(int), 0); x1, y1 = np.ceil(P.max(0)).astype(int) + 1
        x1, y1 = min(x1, img.shape[1]), min(y1, img.shape[0])
        if x1 <= x0 or y1 <= y0: continue
        m = np.zeros((y1-y0, x1-x0), np.uint8); cv2.fillConvexPoly(m, np.round(P - [x0, y0]).astype(np.int32), 1)
        M = np.c_[P[:3], np.ones(3)]
        if abs(np.linalg.det(M)) < 1e-3: continue
        k = np.linalg.solve(M, iz[:3])
        d = k[0]*np.arange(x0, x1)[None] + k[1]*np.arange(y0, y1)[:, None] + k[2]
        m = (m > 0) & (d > zb[y0:y1, x0:x1])
        zb[y0:y1, x0:x1][m] = d[m]
        img[y0:y1, x0:x1][m] = np.clip(np.array(c)*(.5 + .58*max(0, n @ LIGHT)), 0, 255)

# ---------- the routine, read off the original at 4 fps ----------
# t: hip x,y, blocks->px | torso yaw,pitch,roll | head yaw,pitch,roll | mouth, eyes, brow | right-of-screen hand xyz, to-mouth | left hand xyz, to-mouth | sit
K = [
 (0.0, 342,1085,21.2, -18,  0, 0, -14,  0, 2, .35,1,.4,  5.5, 1,4, 0,  -7, 0,1, 0, 0),
 (0.5, 342,1085,21.2, -18,  0, 0, -14, -2, 2, .6, 1,.8,  5.5, 1,4, 0,  -7, 0,1, 0, 0),
 (0.8, 342,1083,21.2, -18, -2, 1, -14, -9, 4, 1,.6, 1,   5.5, 1,4, 0,  -7, 0,1, 0, 0),
 (1.4, 336,1076,20.8, -18, -2, 2, -14, -10,6, 1,.2, 1,   5.5, 1,4, 0,  -7.5,0,1, 0, 0),
 (2.0, 342,1058,20.0, -14,  0, 2, -12, -6, 4, 1, 0, 1,   3.5, 2,5, 0,  -7, 0,1, 0, 0),
 (2.25,358,1034,19.5, -10,  2,-2, -12, -2,-4, 1, 0, 1,   3,  10,6, .6, -6.5,0,1,0, 0),
 (2.5, 352,1026,18.8, -10,  6,-2, -14,  6,-4, .7,0,.6,   3,  10,6, 1,  -6.5,0,1,0, 0),
 (2.75,340,1030,18.0, -16, 14, 2, -14, 18, 4, .6,0,.3,   2,  10,7, .8, -8, 1,2, 0, .2),
 (3.0, 334,1042,17.0, -10, 22, 4,  -6, 28, 4, .5,0,.2,  13,  9,3, 0,   -8, 1,3, 0, .7),
 (3.25,326,1050,16.2,  -6, 20, 4,  -4, 26, 4, .5,0,.2,  12,  5,3, 0,   -7, 0,2, 0, 1),
 (3.5, 322,1052,15.8,  -6, 10, 2,  -6, 16, 2, .5,.6,.4,  8,  0,2, 0,   -7,-1,1, 0, 1),
 (4.0, 322,1052,15.8,  -8,  4, 0,  -8,  6, 0, .6,1,.7,   7, -1,1, 0,   -7,-1,1, 0, 1),
 (4.5, 322,1052,15.8,  -8,  0, 0, -10,  0, 0, .7,.2,.8,  7, -1,1, 0,   -7,-1,1, 0, 1),
 (5.0, 322,1052,15.8,  -8, -2, 0, -12, -8, 0, 1, 0, 1,   7, -1,1, 0,   -7,-1,1, 0, 1),
 (5.5, 322,1052,15.8,  -8, -4,-1, -14,-18, 2, 1, 0, 1,   7, -1,1, 0,   -7,-1,1, 0, 1),
 (6.3, 322,1052,15.8, -10, -4, 1, -16,-20, 8, 1, 0, 1,   7, -1,1, 0,   -7,-1,1, 0, 1),
 (7.2, 320,1052,15.8, -12, -2,-2, -16,-14,10, 1, 0, 1,   7, -1,1, 0,   -7,-1,1, 0, 1),
 (7.6, 318,1052,15.8, -12,  0,-4, -16, -8,10, .9,0, 1,   7, -1,1, 0,   -9, 5,3, 0, 1),
 (8.0, 318,1052,15.8, -12,  2,-6, -14, -4, 4, .8,0,.8,   7, -1,1, 0,   -4, 9,7,.3, 1),
 (8.3, 318,1052,15.8, -12,  5,-8, -14,  4,-2, .5,0,.6,   7, -1,1, 0,   -3,10,7, 1, 1),
 (9.2, 318,1052,15.8, -12,  6,-10,-14,  6,-6, .5,0,.6,   7, -1,1, 0,   -3,10,7, 1, 1),
 (10.2,318,1052,15.8, -12,  6,-10,-12,  8,-8, .4,0,.5,   7, -1,1, 0,   -3,10,7, 1, 1)]
K = np.array(K, float)

def pose(t):
    i = min(np.searchsorted(K[:, 0], t, "right") - 1, len(K) - 2)
    u = (t - K[i, 0]) / (K[i+1, 0] - K[i, 0]); u = u*u*(3 - 2*u)
    return (K[i]*(1-u) + K[i+1]*u)[1:]

def frame(i):
    ox, oy, s, ty, tp, tr, hy, hp, hr, mo, ey, br, rx, ry, rz, rm, lx, ly, lz, lm, sit = pose(i / FPS)
    e = env[i]
    img = cv2.resize(plate, None, fx=SS, fy=SS, interpolation=cv2.INTER_CUBIC)
    draw(img, np.zeros(img.shape[:2]), place(CHAIR, rot(-8, 4), np.zeros(3)), 322, 1052 - Y0, 15.8)
    view = rot(0, 5)                                   # camera a little above
    RT = view @ rot(ty, tp + 2.5*e, tr); hop = np.array([0, .45*e, 0])
    RHl = rot(hy, hp - 5*e, hr)                        # head relative to torso
    neck = np.array([0, 12, 0.])
    q = list(TORSO) + place(HEAD + face(mo*(.3 + .7*e), ey, br), RHl, neck)
    def hand(p, m, sx): return np.array(p)*(1-m) + (RHl @ np.array([-sx*.9, 2.1, 6.1]) + neck)*m
    q += arm(np.array([5.7, 10.3 + .5*e, 0]), hand([rx, ry, rz], rm, 1), np.array([.8, -.7, -.3]))
    q += arm(np.array([-5.7, 10.3 + .5*e, 0]), hand([lx, ly, lz], lm, -1), np.array([-.8, -.7, -.3]))
    q = place(q, RT, hop)
    for sx in (-1, 1):
        R1 = view @ rot(ty*.6 + sx*6*sit, -78*sit); hip = RT @ np.array([sx*2, 0, 0])
        q += place(THIGH, R1, hip) + place(SHIN, view @ rot(ty*.6, 0), hip + R1 @ np.array([0, -6.5, 0]))
    draw(img, np.zeros(img.shape[:2]), q, ox, oy - Y0, s)
    out = np.zeros((1280, W, 3), np.uint8)
    out[Y0:YB] = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
    return out

def finish(out, top):
    out[:Y0] = top[:Y0]; a = card[..., 3:] / 255.
    return (out*(1-a) + card[..., :3]*a).astype(np.uint8)

if __name__ == "__main__":
    cap = cv2.VideoCapture(str(A / "source-captioned.mp4")); top = cap.read()[1]  # office is a still photo
    if sys.argv[1] == "--sheet":
        fs = [cv2.resize(finish(frame(int(float(t)*FPS)), top)[560:1130], None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA) for t in sys.argv[3:]]
        while len(fs) % 5: fs.append(fs[0]*0)
        cv2.imwrite(sys.argv[2], np.vstack([np.hstack(fs[k:k+5]) for k in range(0, len(fs), 5)]))
    else:
        p = subprocess.Popen(["ffmpeg","-v","error","-n","-f","rawvideo","-pix_fmt","bgr24","-s","720x1280","-r","30","-i","-","-i",str(A/"l23.wav"),
            "-map","0:v","-map","1:a","-c:v","libx264","-crf","17","-pix_fmt","yuv420p","-c:a","aac","-b:a","192k","-t","10.133","-movflags","+faststart",sys.argv[1]], stdin=subprocess.PIPE)
        for i in range(N): p.stdin.write(finish(frame(i), top).tobytes())
        p.stdin.close(); sys.exit(p.wait())
