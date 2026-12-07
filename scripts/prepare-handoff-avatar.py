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
        # The handoff hair has a single flat pigment. The camera lights shade its shape.
        texture = Image.new("RGB", texture.size, "#b55232")
    atlas.paste(texture, (slot % 4 * cell, slot // 4 * cell))
png = io.BytesIO()
atlas.save(png, format="PNG", optimize=True)
pigment = add_view(png.getvalue())

scale = 1.80
for source_mesh in mesh_list:
    name = source_mesh["name"]
    is_head = name.startswith("Eye") or name in ("Wolf3D_Head","Wolf3D_Teeth","Wolf3D_Hair")
    names = source_mesh.get("extras", {}).get("targetNames", [])
    for part in source_mesh["primitives"]:
        attrib = part["attributes"]
        pos = read(attrib["POSITION"])
        uv = read(attrib["TEXCOORD_0"]).copy()
        slot = materials.index(part["material"])
        uv[:,0] = (slot % 4 + (.5 + uv[:,0].clip(0,1)*(cell-1))/cell)/4
        uv[:,1] = (slot // 4 + (.5 + uv[:,1].clip(0,1)*(cell-1))/cell)/2
        # Preserve the face, hair, and upper-body silhouette in the camera crop.
        geometry = {"POSITION":store((pos-[0,1.33,.075])*scale, bounds=True), "NORMAL":store(read(attrib["NORMAL"])), "TEXCOORD_0":store(uv)}
        tris = read(part["indices"]).reshape(-1,3)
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
