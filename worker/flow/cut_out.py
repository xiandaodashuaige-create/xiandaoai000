# Cuts the presenter out of one still picture: cut_out.py <picture> <png out>
import sys
from PIL import Image
from rembg import new_session, remove

remove(Image.open(sys.argv[1]).convert("RGB"), session=new_session("u2net_human_seg"), post_process_mask=True).save(sys.argv[2])
