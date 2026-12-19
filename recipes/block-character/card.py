import sys
from PIL import Image, ImageDraw, ImageFont
im=Image.new("RGBA",(720,1280)); d=ImageDraw.Draw(im)
d.rounded_rectangle((38,130,682,581),18,fill="white")
f=ImageFont.truetype(sys.argv[1],82)
try: f.set_variation_by_axes([700])
except Exception: pass
t="Your caption\nin up to\nthree lines"
b=d.multiline_textbbox((360,355),t,font=f,anchor="mm",align="center",spacing=22)
assert b[0]>55 and b[2]<665 and b[1]>145 and b[3]<566, b
d.multiline_text((360,355),t,font=f,fill="black",anchor="mm",align="center",spacing=22)
im.save(sys.argv[2])
