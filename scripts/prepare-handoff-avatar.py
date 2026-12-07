"""Prepare the upper-body camera mesh from the supplied Julia GLB. Requires numpy and Pillow."""
import hashlib
import io
import json
import struct
import sys
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

SOURCE_SHA = "8864c504b5c11daa2f0037afffdc0815bb0fa2e6062e37a584746116a3c2f538"
with zipfile.ZipFile(sys.argv[1]) as archive:
    source = archive.read("nora-avatar-handoff/dist/assets/nora.glb")
if hashlib.sha256(source).hexdigest() != SOURCE_SHA:
    raise ValueError("Unexpected handoff model")
length = struct.unpack_from("<I", source, 12)[0]
original = json.loads(source[20:20 + length])
binary = source[28 + length:]
out = bytearray()
views, accessors, meshes, nodes = [], [], [], [{"name": "Head", "children": []}]
roots = [0]

def raw(index):
    v = original["bufferViews"][index]
    start = v.get("byteOffset", 0)
    return binary[start:start + v["byteLength"]]

def read(index):
    a = original["accessors"][index]
    dtype = {5126:"<f4", 5125:"<u4", 5123:"<u2", 5121:"u1"}[a["componentType"]]
    size = {"SCALAR":1, "VEC2":2, "VEC3":3}[a["type"]]
    scalar = np.dtype(dtype).itemsize
    stride = original["bufferViews"][a["bufferView"]].get("byteStride", size*scalar)
    return np.ndarray((a["count"], size), dtype=dtype, buffer=raw(a["bufferView"]),
                      offset=a.get("byteOffset", 0), strides=(stride, scalar))

def add_view(data):
    out.extend(bytes((-len(out)) % 4))
    views.append({"buffer":0, "byteOffset":len(out), "byteLength":len(data)})
    out.extend(data)
    return len(views) - 1

def store(values, indices=False, bounds=False):
    values = np.asarray(values, dtype="<u2" if indices else "<f4")
    entry = {"bufferView":add_view(values.tobytes()), "componentType":5123 if indices else 5126,
             "count":len(values), "type":"SCALAR" if indices else {2:"VEC2", 3:"VEC3"}[values.shape[1]]}
    if bounds:
        entry.update(min=values.min(axis=0).tolist(), max=values.max(axis=0).tolist())
    accessors.append(entry)
    return len(accessors) - 1

# Preserve the original UVs in an atlas compatible with both production renderers.
# The original eyes share a material. Bottom and footwear are outside the camera.
mesh_list = [m for m in original["meshes"] if m["name"] not in ("Wolf3D_Outfit_Bottom","Wolf3D_Outfit_Footwear","Wolf3D_Glasses")]
materials = sorted({p["material"] for m in mesh_list for p in m["primitives"]})
cell = 512
atlas = Image.new("RGB", (cell * 4, cell * 2))
for slot, mat in enumerate(materials):
    material = original["materials"][mat]
    index = material["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    image = original["images"][original["textures"][index]["source"]]
    texture = Image.open(io.BytesIO(raw(image["bufferView"]))).convert("RGB").resize((cell,cell), Image.Resampling.LANCZOS)
    if material["name"] == "Wolf3D_Outfit_Top":
        # The source demo multiplies the outfit's base color by #9570c7.
        texture = Image.fromarray((np.asarray(texture)*np.array([149,112,199])/255).clip(0,255).astype("uint8"))
    if material["name"] == "Wolf3D_Hair":
        # The bob UVs follow the sweep of the cut from crown to hem.
        angle = np.arange(cell) * (2 * np.pi / cell)
        strands = 4*np.cos(23*angle + 1.2*np.sin(3*angle)) + 2*np.cos(55*angle + .3) + np.cos(93*angle)
        pigment_row = np.array([53, 40, 41]) + strands[:, None]
        texture = Image.fromarray(np.tile(pigment_row, (cell, 1, 1)).astype("uint8"))
    atlas.paste(texture, (slot % 4 * cell, slot // 4 * cell))
png = io.BytesIO()
atlas.save(png, format="PNG", optimize=True)
pigment = add_view(png.getvalue())

def bob_geometry():
    # Shape each lock around the handoff head in source coordinates. A shorter
    # underlayer covers the scalp in the gaps between the face-framing pieces.
    vertices, normals, coords, faces = [], [], [], []
    offset = 0

    def append_patch(points, uv, closed=False):
        nonlocal offset
        rows, cols = points.shape[:2]
        across = np.gradient(points, axis=1)
        if closed:
            across[:, -1] = across[:, 0] = points[:, 1] - points[:, -2]
        normal = np.cross(np.gradient(points, axis=0), across)
        normal /= np.maximum(np.linalg.norm(normal, axis=2, keepdims=True), 1e-9)
        normal[0] = [0, 1, 0]
        vertices.append(points.reshape(-1, 3))
        normals.append(normal.reshape(-1, 3))
        coords.append(uv.reshape(-1, 2))
        a = offset + (np.arange(rows-1)[:, None]*cols + np.arange(cols-1)).ravel()
        b = a+cols
        faces.append(np.stack([a, b, b+1, a, b+1, a+1], axis=1).reshape(-1, 3))
        offset += rows*cols

    def surface(angle, t, extension=0, lift=0):
        hem = np.interp(angle, [-np.pi,-1.8,-1.05,-.76,-.5,-.16,.30,.55,.80,1.03,1.7,np.pi],
                        [1.557,1.543,1.526,1.572,1.650,1.684,1.709,1.688,1.646,1.526,1.540,1.557])
        drop = 1-np.cos(t*np.pi/2)
        y = 1.759 - (1.759-hem+extension)*drop
        dome = np.clip((y-1.651)/.108, 0, 1)
        width = np.sqrt(np.maximum(0, 1-dome**2))
        # Locks leave an off-centre part, sweep out at the temples, and bend
        # back in near the jaw. Keeping the bend in 3D preserves it on head turns.
        part = .41
        sweep = angle + .76*np.sin(part-angle)*(1-t) - .14*np.cos(angle)*np.sin(t*np.pi)
        sweep += .105*np.sin(2*angle+.4)*np.sin(1.7*np.pi*t)
        bend = np.sin(t*np.pi*1.8 + .8*np.sin(3*angle))
        radial = width*(.009*bend + lift)
        tip = np.clip((1.56-y)/.05, 0, 1)
        wave = .008*np.sin((y-1.52)*42 + .7*np.sin(angle))*np.sin(angle)**2
        x = wave + (width*(.109-.009*tip) + radial)*np.sin(sweep) + .030*dome**2
        z = .042 + (width*(.119-.009*tip) + radial)*np.cos(sweep)
        return np.stack([x, y + lift*dome, z], axis=-1)

    angle, t = np.meshgrid(np.linspace(-np.pi, np.pi, 97), np.linspace(0, 1, 31))
    append_patch(surface(angle, t), np.stack([(angle/np.pi+1)/2, t], axis=-1), closed=True)
    # Locks overlap at the roots, show a rounded ridge through the mid-length,
    # and separate at staggered tips. Front pieces are swept away from the eyes.
    edges = np.array([-3.14,-2.68,-2.28,-1.87,-1.54,-1.28,-1.02,-.75,-.43,-.08,
                      .20,.41,.67,.90,1.17,1.47,1.80,2.18,2.64,3.14])
    across, t = np.meshgrid(np.linspace(-1, 1, 11), np.linspace(.045, 1, 31))
    for i, (left, right) in enumerate(zip(edges, edges[1:])):
        center = (left+right)/2
        taper = np.clip((t-.72)/.28, 0, 1)
        angle = center + (right-left)*.67*across*(1-.80*taper**2)
        side = np.tanh(3*(center-.41))
        angle += side*.105*np.sin(np.pi*t) + .043*np.sin(i*2.1)*taper
        ridge = np.maximum(0, 1-across**2)
        extension = .003 + (.002+.023*abs(np.sin(center)))*(.65+.35*np.sin(2.7*i))
        extension = extension*(.22+.78*ridge)
        lift = (.001 + .007*ridge)*np.sin(np.pi*t*.77)**.8
        lift += .003*np.sin(4*center+2*t)*ridge*t
        curl = .12*np.sin(2.2*np.pi*t + i*.77)*np.sin(center)**2*t
        points = surface(angle + curl, t, extension, lift)
        uv = np.stack([((angle/np.pi+1)/2)%1, t], axis=-1)
        append_patch(points, uv)
    return tuple(np.concatenate(group) for group in (vertices, normals, coords, faces))

scale = 1.80
for source_mesh in mesh_list:
    name = source_mesh["name"]
    is_head = name.startswith("Eye") or name in ("Wolf3D_Head","Wolf3D_Teeth","Wolf3D_Hair")
    names = source_mesh.get("extras", {}).get("targetNames", [])
    for part in source_mesh["primitives"]:
        attrib = part["attributes"]
        if name == "Wolf3D_Hair":
            pos, normals, uv, tris = bob_geometry()
        else:
            pos = read(attrib["POSITION"])
            normals = read(attrib["NORMAL"])
            uv = read(attrib["TEXCOORD_0"]).copy()
            tris = read(part["indices"]).reshape(-1,3)
        slot = materials.index(part["material"])
        uv[:,0] = (slot % 4 + (.5 + uv[:,0].clip(0,1)*(cell-1))/cell)/4
        uv[:,1] = (slot // 4 + (.5 + uv[:,1].clip(0,1)*(cell-1))/cell)/2
        # Preserve the face, hair, and upper-body silhouette in the camera crop.
        geometry = {"POSITION":store((pos-[0,1.33,.075])*scale, bounds=True), "NORMAL":store(normals), "TEXCOORD_0":store(uv)}
        def morph(label):
            if label not in names:
                return np.zeros_like(pos)
            target = part["targets"][names.index(label)]
            return read(target["POSITION"]) if "POSITION" in target else np.zeros_like(pos)
        jaw = morph("viseme_aa") * scale
        blink = (morph("eyeBlinkLeft")+morph("eyeBlinkRight")) * scale
        # The cheek vertices participate in both expressions. Keep their original
        # triangle indices so adjoining triangles always receive the same deformation.
        prim = {"attributes":geometry, "indices":store(tris.flatten(), indices=True), "material":0}
        mesh = {"name":name, "primitives":[prim]}
        expressions = [(label, delta) for label, delta in (("jawOpen", jaw), ("blink", blink)) if np.any(delta)]
        if expressions:
            prim["targets"] = [{"POSITION":store(delta, bounds=True)} for _, delta in expressions]
            mesh.update(extras={"targetNames":[label for label, _ in expressions]}, weights=[0]*len(expressions))
        (nodes[0]["children"] if is_head else roots).append(len(nodes))
        nodes.append({"name":name, "mesh":len(meshes)})
        meshes.append(mesh)
model = {"asset":dict(original["asset"], generator="Nora camera handoff adapter"),
         "scene":0, "scenes":[{"nodes":roots}], "nodes":nodes, "meshes":meshes,
         "materials":[{"pbrMetallicRoughness":{"baseColorFactor":[1,1,1,1],"baseColorTexture":{"index":0},"metallicFactor":0}}],
         "textures":[{"source":0}], "images":[{"bufferView":pigment,"mimeType":"image/png"}],
         "buffers":[{"byteLength":len(out)}], "bufferViews":views, "accessors":accessors}
header = json.dumps(model,separators=(",",":")).encode()
header += b" " * (-len(header)%4)
out.extend(bytes((-len(out))%4))
Path(sys.argv[2]).write_bytes(struct.pack("<4sII",b"glTF",2,28+len(header)+len(out))+
    struct.pack("<I4s",len(header),b"JSON")+header+struct.pack("<I4s",len(out),b"BIN\0")+out)
