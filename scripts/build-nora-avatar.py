"""Build Nora's textured, closed-volume glTF bust from her project portrait.

Run with Python 3, numpy, scipy and Pillow. No model weights or remote services are used.
Coordinates in the sculpt tables are landmarks in the original 1254 px illustration.
"""
import io
import json
import math
import struct
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.interpolate import PchipInterpolator

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public/approved-avatar/nora.glb"
portrait = Image.open(ROOT / "public/nora-profile.png").convert("RGB")
assert portrait.size == (1254, 1254)

# Each row describes height, left and right silhouette, front depth and back depth.
FACE = [
    (255, 666, 675, 5, 5), (279, 604, 780, 65, 45), (305, 564, 820, 89, 72),
    (327, 544, 838, 96, 86), (364, 529, 854, 108, 100), (414, 522, 868, 123, 112),
    (448, 518, 876, 123, 112), (493, 522, 876, 125, 110), (518, 526, 866, 128, 104),
    (554, 531, 867, 136, 103), (580, 535, 867, 133, 101), (609, 540, 859, 128, 92),
    (633, 545, 849, 126, 86), (658, 553, 838, 124, 81), (681, 567, 829, 120, 75),
    (699, 587, 821, 114, 70), (715, 614, 815, 107, 62), (738, 673, 806, 91, 53),
    (755, 716, 799, 64, 44), (766, 747, 792, 41, 25), (771, 770, 782, 8, 6)]
HAIR = [
    (172, 637, 674, 5, 10), (180, 555, 773, 44, 65), (198, 502, 815, 79, 104),
    (225, 460, 844, 100, 145), (254, 422, 854, 126, 168), (287, 391, 859, 143, 181),
    (315, 372, 857, 160, 188), (341, 359, 887, 166, 191), (380, 345, 908, 175, 200),
    (399, 339, 911, 181, 208), (437, 332, 901, 182, 214), (478, 327, 879, 183, 216),
    (520, 325, 861, 183, 216), (625, 325, 833, 171, 210),
    (680, 326, 812, 165, 201), (724, 342, 784, 157, 193), (772, 373, 764, 128, 181),
    (804, 416, 755, 102, 158), (826, 475, 747, 75, 144), (834, 520, 744, 48, 132),
    (860, 691, 730, 22, 54), (875, 711, 714, 3, 4)]
FRINGE = [
    (172, 637, 674, 6, 5), (180, 555, 770, 38, 14), (198, 502, 815, 62, 25),
    (225, 460, 844, 80, 35), (240, 439, 850, 97, 45), (271, 405, 813, 113, 51),
    (303, 382, 777, 129, 56), (348, 354, 725, 144, 66), (396, 341, 670, 149, 66),
    (442, 331, 618, 155, 65), (488, 325, 570, 157, 62), (519, 325, 550, 157, 62),
    (558, 325, 536, 155, 59), (604, 325, 527, 150, 53), (625, 325, 528, 146, 48),
    (640, 325, 532, 144, 46), (681, 326, 534, 140, 46), (723, 342, 533, 132, 43),
    (767, 370, 529, 105, 40), (798, 406, 523, 79, 30), (820, 457, 501, 41, 14),
    (829, 487, 499, 6, 4)]
NECK = [
    (565, 528, 685, 24, 35), (633, 535, 722, 57, 56), (690, 534, 722, 67, 65),
    (748, 531, 719, 69, 68), (798, 525, 716, 67, 69), (857, 507, 713, 71, 73),
    (878, 522, 701, 62, 65), (894, 527, 696, 58, 60)]
COAT = [
    (837, 517, 718, 103, 88), (855, 502, 715, 105, 89),
    (877, 497, 717, 102, 87), (909, 475, 719, 104, 98), (930, 440, 719, 109, 104),
    (956, 393, 727, 116, 119), (980, 346, 780, 127, 126), (1002, 296, 831, 147, 137),
    (1036, 245, 910, 164, 150), (1071, 220, 944, 178, 164), (1130, 196, 982, 188, 171),
    (1215, 177, 1004, 188, 173)]
TAU = math.tau


profiles = {id(rows): PchipInterpolator(np.array(rows)[:, 0], np.array(rows)[:, 1:], axis=0)
            for rows in [FACE, HAIR, FRINGE, NECK, COAT]}


def profile(rows, y):
    return profiles[id(rows)](y)


def bump(x, y, cx, cy, rx, ry):
    return math.exp(-((x-cx)/rx)**2 - ((y-cy)/ry)**2)


def seam(x):
    return np.interp(x, [720, 728, 748, 773, 788, 804, 817, 830],
                     [666, 666, 665, 666, 667, 666, 670, 667])


def center_depth(rows, y, base):
    if rows is HAIR:
        return base + 107 * (1-np.clip((y-322)/268, 0, 1))
    return base


def collar_slope(x, y, left, right):
    return 80*((x-left)/(right-left)-.5)*math.exp(-((y-837)/58)**2)


def surface_depth(rows, x, y, base):
    left, right, deep, _ = profile(rows, y)
    u = np.clip((2*x-left-right)/(right-left), -1, 1)
    z = center_depth(rows, y, base) + deep * math.sqrt(max(0, 1-u*u))
    if rows is FACE:
        z += (81*bump(x, y, 810, 586, 32, 26) + 53*bump(x, y, 787, 533, 26, 76)
              + 23*bump(x, y, 775, 671, 57, 29) + 22*bump(x, y, 771, 732, 40, 41)
              + 16*bump(x, y, 654, 557, 53, 38) - 16*bump(x, y, 673, 496, 46, 20)
              - 12*bump(x, y, 830, 512, 29, 18))
    return z


def xyz(x, y, z):
    return [(x-627)/1254, (1215-y)/1254, z/1254]


doc = {"asset": {"version": "2.0", "generator": "Nora portrait sculpt 1.0"}, "scene": 0,
       "scenes": [{"nodes": [0]}], "nodes": [{"name": "Nora", "children": [1, 2]},
       {"name": "Head", "children": []}, {"name": "Shoulders", "children": []}],
       "meshes": [], "materials": [], "textures": [{"sampler": 0, "source": 0}],
       "samplers": [{"magFilter": 9729, "minFilter": 9729, "wrapS": 33071, "wrapT": 33071}],
       "accessors": [], "bufferViews": []}
binary = bytearray()


def view(data, target=None):
    binary.extend(b'\0' * (-len(binary) % 4))
    v = {"buffer": 0, "byteOffset": len(binary), "byteLength": len(data)}
    if target:
        v["target"] = target
    doc["bufferViews"].append(v)
    binary.extend(data)
    return len(doc["bufferViews"])-1


def accessor(values, kind, index=False, bounds=False):
    a = np.asarray(values, dtype='<u2' if index else '<f4')
    item = {"bufferView": view(a.tobytes(), 34963 if index else 34962),
            "componentType": 5123 if index else 5126, "count": len(a), "type": kind}
    if bounds:
        item.update(min=a.min(axis=0).tolist(), max=a.max(axis=0).tolist())
    doc["accessors"].append(item)
    return len(doc["accessors"])-1


def material(name, color, texture=False):
    pbr = {"baseColorFactor": [*color, 1], "metallicFactor": 0, "roughnessFactor": .88}
    if texture:
        pbr["baseColorTexture"] = {"index": 0}
    doc["materials"].append({"name": name, "pbrMetallicRoughness": pbr, "doubleSided": True})
    return len(doc["materials"])-1


art = material("Portrait pigment", [1, 1, 1], True)
hair = material("Midnight indigo", [.010, .015, .064])
skin = material("Warm clay", [.72, .42, .32])
cloth = material("Ink turtleneck", [.008, .013, .052])
mouth = material("Mouth interior", [.070, .020, .052])
# JPEG packaging reduces transport size. Source pixels are the existing project illustration.
jpeg = io.BytesIO()
portrait.save(jpeg, "JPEG", quality=92, optimize=True)
doc["images"] = [{"name": "Nora portrait pigment", "mimeType": "image/jpeg", "bufferView": view(jpeg.getvalue())}]


def primitive(pos, uvs, indices, mat, moves):
    p = np.array(pos)
    faces = np.array(indices).reshape(-1, 3)
    normals = np.zeros_like(p)
    n = np.cross(p[faces[:, 1]]-p[faces[:, 0]], p[faces[:, 2]]-p[faces[:, 0]])
    for corner in range(3):
        np.add.at(normals, faces[:, corner], n)
    lengths = np.linalg.norm(normals, axis=1)
    normals[lengths < 1e-10] = [0, 0, 1]
    normals /= np.linalg.norm(normals, axis=1)[:, None]
    attrs = {"POSITION": accessor(pos, "VEC3", bounds=True), "NORMAL": accessor(normals, "VEC3")}
    if mat == art:
        attrs["TEXCOORD_0"] = accessor(uvs, "VEC2")
    part = {"attributes": attrs, "indices": accessor(indices, "SCALAR", index=True), "material": mat}
    if moves is not None:
        part["targets"] = [{"POSITION": accessor(moves, "VEC3", bounds=True)}]
    return part


def mesh(name, pieces, parent, morph=None):
    item = {"name": name, "primitives": pieces}
    if morph:
        item.update(weights=[0], extras={"targetNames": [morph]})
    doc["nodes"][parent]["children"].append(len(doc["nodes"]))
    doc["nodes"].append({"name": name, "mesh": len(doc["meshes"])})
    doc["meshes"].append(item)


def grid(rows, cols, point, mat, morph=False, reverse=False):
    pos, tex, indices, moves = [], [], [], []
    for i, row in enumerate(rows):
        for j, col in enumerate(cols):
            p, uv, delta = point(row, col)
            pos.append(p)
            tex.append(uv)
            if morph:
                moves.append(delta)
            if i and j:
                d = i*len(cols)+j
                a, b, c = d-len(cols)-1, d-len(cols), d-1
                indices.extend([a, b, c, b, d, c] if reverse else [a, c, b, b, c, d])
    return primitive(pos, tex, indices, mat, moves if morph else None)


def mouth_weight(x):
    return math.sin(math.pi*np.clip((x-727)/90, 0, 1))**.7


def loft(name, rows, base, back_material, parent, textured=True, jaw=False):
    # The two signed half ellipses meet along the side silhouette. Separate front and back
    # primitives let the painted facial features end at the temples.
    ys = sorted(set(np.linspace(rows[0][0], rows[-1][0], 43).tolist() + [r[0] for r in rows]))
    pcs = []
    for front in [True, False]:
        strips = [(ys, False)]
        if jaw and front:
            strips = [(sorted(set([y for y in ys if y < 666] + [666])), False),
                      (sorted(set([666] + [y for y in ys if y > 666])), True)]
        for heights, lower in strips:
            def point(y, t):
                l, r, dep, back = profile(rows, y)
                x = (l+r)/2 + (r-l)/2 * math.sin(t)
                y2 = y + (seam(x)-666)*math.exp(-((y-666)/16)**2) if jaw and front else y
                z = surface_depth(rows, x, y2, base) if front else center_depth(rows,y,base) - back*math.cos(t)
                if rows is COAT:
                    y2 += collar_slope(x,y,l,r)
                # Continue the dark jacket past the circular crop of the reference.
                tx, ty = x, y2
                if rows is FRINGE and 517 < y < 641:
                    hair_edge = np.interp(y, [517,558,604,625,641],[550,526,509,503,532])
                    tx = min(tx,hair_edge-2)
                if rows is COAT:
                    # Sample just inside the overlapping collar and shoulder contour. Lit
                    # background pixels on its antialiased edge would become blue pinstripes.
                    if y2 < 961:
                        tx = np.clip(tx, 520, 706)
                        ty = max(ty, 801 + .42*(tx-522))
                    dx, dy = tx-627, ty-627
                    radius = math.hypot(dx, dy)
                    if radius > 556:
                        tx, ty = 627+dx*556/radius, 627+dy*556/radius
                amt = mouth_weight(x)*math.exp(-((y-666)/48)**2) if lower else 0
                return xyz(x,y2,z), [tx/1254, ty/1254], [0, -23*amt/1254, 3*amt/1254]
            cols = np.linspace(-math.pi/2, math.pi/2, 65 if jaw else 39)
            pcs.append(grid(heights, cols, point, art if front and textured else back_material, jaw, reverse=not front))
    # Close the top and bottom, including the flat underside of the portrait bust.
    for y, top in [(ys[0], True), (ys[-1], False)]:
        l, r, deep, back = profile(rows, y)
        center = xyz((l+r)/2, y, center_depth(rows,y,base))
        points = [center]
        for t in np.linspace(-math.pi/2, 3*math.pi/2, 77):
            x = (l+r)/2+(r-l)/2*math.sin(t)
            z = surface_depth(rows, x, y, base) if math.cos(t) > 0 else center_depth(rows,y,base)+back*math.cos(t)
            points.append(xyz(x, y + (collar_slope(x,y,l,r) if rows is COAT else 0), z))
        ids = []
        for i in range(1,len(points)-1):
            ids.extend([0,i,i+1] if top else [0,i+1,i])
        pcs.append(primitive(points, [], ids, back_material, [[0,0,0]]*len(points) if jaw else None))
    mesh(name, pcs, parent, "jawOpen" if jaw else None)


loft("Tailored shoulders", COAT, -24, cloth, 2)
loft("Neck", NECK, -46, skin, 2)
loft("Bob underlayer", HAIR, -179, hair, 1, textured=False)
loft("Face", FACE, 29, skin, 1, jaw=True)
loft("Side-swept fringe", FRINGE, -7, hair, 1)


def inner_lip(v, x):
    y = seam(x)
    z = surface_depth(FACE, x, y, 29)-1
    w = mouth_weight(x)
    return xyz(x, y+v*.3, z), [0,0], [0, -23*v*w/1254, 3*v*w/1254]


mesh("Articulated mouth", [grid([0, .5, 1], np.linspace(727,817,48), inner_lip, mouth, True)], 1, "jawOpen")


def mouth_detail(name, material_id, left, right, upper, lower):
    def detail(v, x):
        w = mouth_weight(x)
        taper = math.sin(math.pi*(x-left)/(right-left))
        start, end = upper(w), lower(w)
        displacement = start + v*taper*(end-start)
        y = seam(x)
        z = surface_depth(FACE,x,y,29)-.45
        return xyz(x,y,z), [0,0], [0,-displacement/1254,.003*displacement/23]
    mesh(name, [grid([0,.5,1],np.linspace(left,right,35),detail,material_id,True)], 1, "jawOpen")


mouth_detail("Upper teeth", material("Warm ivory", [.80,.65,.53]), 737,810,
             lambda w: 0, lambda w: 5*w)
mouth_detail("Tongue", material("Dusty rose", [.24,.062,.085]), 741,806,
             lambda w: 21*w, lambda w: 16*w)


def eyelid(name, xs, top, bottom):
    def lid(v, x):
        upper = np.interp(x,xs,top)
        lower = np.interp(x,xs,bottom)
        # Stretch upper-lid pigment and its ink lash over the eye when blinking.
        y = upper - (1-v)*max(0,lower-upper)*.67
        z = surface_depth(FACE,x,y,29)+1.3
        target_y = y+v*(lower-upper)
        target_z = surface_depth(FACE,x,target_y,29)+1.8
        return xyz(x,y,z), [x/1254, y/1254], [0,(y-target_y)/1254,(target_z-z)/1254]
    mesh(name, [grid(np.linspace(0,1,6), np.linspace(xs[0],xs[-1],41), lid, art, True)], 1,"blink")


eyelid("Near eyelid", [616,632,653,677,702,724,737],
       [486,488,489,489,490,495,504], [486,500,513,519,521,515,504])
eyelid("Far eyelid", [804,813,825,844,859,873,880],
       [509,506,504,504,505,510,510], [509,523,530,531,527,517,510])

doc["buffers"] = [{"byteLength": len(binary)}]
meta = json.dumps(doc,separators=(',', ':')).encode()
meta += b' ' * (-len(meta) % 4)
binary.extend(b'\0' * (-len(binary) % 4))
glb = (struct.pack('<4sII', b'glTF', 2, 28+len(meta)+len(binary))
       + struct.pack('<I4s',len(meta),b'JSON') + meta
       + struct.pack('<I4s',len(binary),b'BIN\0') + binary)
OUT.parent.mkdir(parents=True,exist_ok=True)
OUT.write_bytes(glb)
print(f'{OUT.name}: {len(glb):,} bytes, {len(doc["meshes"])} meshes')
