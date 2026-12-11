"""Fit holiday wardrobe artwork to Nora's existing camera GLB. Uses numpy, scipy and Pillow."""
import io
import json
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import Delaunay


def dress(base_path, art_path, output_path):
    base = Path(base_path).read_bytes()
    size = struct.unpack_from('<I', base, 12)[0]
    model = json.loads(base[20:20 + size])
    binary = bytearray(base[28 + size:])
    views = model['bufferViews']
    accessors = model['accessors']

    def add_view(data):
        binary.extend(bytes(-len(binary) % 4))
        views.append(dict(buffer=0, byteOffset=len(binary), byteLength=len(data)))
        binary.extend(data)
        return len(views) - 1

    def attribute(data, indices=False):
        values = np.asarray(data, dtype='<u2' if indices else '<f4')
        accessors.append(dict(bufferView=add_view(values.tobytes()), componentType=5123 if indices else 5126,
                              count=len(values), type='SCALAR' if indices else {2:'VEC2',3:'VEC3'}[values.shape[1]],
                              min=np.atleast_1d(values.min(axis=0)).tolist(), max=np.atleast_1d(values.max(axis=0)).tolist()))
        return len(accessors) - 1

    def read(index, columns):
        accessor = accessors[index]
        view = views[accessor['bufferView']]
        return np.frombuffer(binary, '<f4', accessor['count'] * columns, view['byteOffset']).reshape(-1, columns).copy()

    artwork = Image.open(art_path).convert('RGB').resize((1254,1254), Image.Resampling.LANCZOS)
    rgb = np.asarray(artwork).astype(float)
    red, green, blue = rgb.transpose(2,0,1)
    yy, xx = np.indices(red.shape)
    # The wool and fleece form a single hat outline above the forehead.
    brim_x = [0,391,400,422,438,452,479,515,558,605,650,690,735,773,800,816,826,846,854,858,1254]
    brim_y = [307,314,361,391,347,316,294,279,265,257,259,265,279,301,336,374,407,383,354,432,432]
    hat = (yy <= np.interp(xx,brim_x,brim_y)) & (red > blue*1.08)
    hat = ndimage.binary_fill_holes(ndimage.binary_closing(hat,iterations=3))
    labels, count = ndimage.label(hat)
    hat = labels == (np.bincount(labels.ravel())[1:].argmax() + 1)

    # Knit continues behind the two locks of hair. Extend only garment pixels into the occluded region.
    outline = [(88,1253),(165,1035),(225,908),(260,855),(294,833),(370,810),(481,782),
               (502,778),(513,780),(522,792),(543,816),(576,837),(624,846),(669,841),(707,827),
               (740,802),(747,782),(755,778),(768,779),(785,785),(906,815),(958,832),(998,863),
               (1029,907),(1071,1000),(1164,1253)]
    silhouette = Image.new('1', artwork.size)
    ImageDraw.Draw(silhouette).polygon(outline,fill=1)
    sweater = np.asarray(silhouette).copy()
    cloth = sweater & ((green > 1.06 * red) & (green > 1.07 * blue) |
                       ((yy > 922) & (red > 1.06 * blue) & (red > 1.1 * green)))
    nearest = ndimage.distance_transform_edt(~cloth,return_distances=False,return_indices=True)
    clean = np.asarray(artwork).copy()
    hidden = sweater & ~cloth
    clean[hidden] = clean[nearest[0][hidden],nearest[1][hidden]]
    # Dilate the edge pigment under the silhouette to avoid blue filtering at subpixel edges.
    keep = hat | sweater
    nearest = ndimage.distance_transform_edt(~keep,return_distances=False,return_indices=True)
    wardrobe = Image.fromarray(clean[nearest[0],nearest[1]]).resize((1024,1024),Image.Resampling.LANCZOS)
    image = model['images'][0]
    view = views[image['bufferView']]
    original = Image.open(io.BytesIO(binary[view['byteOffset']:view['byteOffset']+view['byteLength']])).convert('RGB')
    atlas = Image.new('RGB',(original.width+1024,original.height))
    atlas.paste(original); atlas.paste(wardrobe,(original.width,0))
    png = io.BytesIO(); atlas.save(png,'PNG',optimize=True)
    image['bufferView'] = add_view(png.getvalue())

    for mesh in model['meshes']:
        for primitive in mesh['primitives']:
            attrs = primitive['attributes']
            coords = read(attrs['TEXCOORD_0'],2)
            coords[:,0] *= original.width / atlas.width
            attrs['TEXCOORD_0'] = attribute(coords)
            # Frame the hat above the original moving face and hide the old garment under the knit.
            pos = read(attrs['POSITION'],3)
            if mesh['name'] == 'Wolf3D_Hair':
                # The side locks rest in front of the knit collar.
                ends = np.clip((.43-pos[:,1])/.21,0,1)
                front = np.clip((pos[:,2]+.28)/.21,0,1)
                pos[:,2] += .17 * ends * front
            pos[:,0] += .004
            pos[:,1] += .021
            attrs['POSITION'] = attribute(pos)
    old_nodes = [i for i,n in enumerate(model['nodes']) if n['name'] in ('Wolf3D_Outfit_Top','Wolf3D_Body')]
    for i in old_nodes:
        model['scenes'][0]['nodes'].remove(i)
        model['nodes'][i].pop('mesh')

    def surface(name, mask, head):
        # A contour plus interior samples preserve the folds and the notch between the hat and pom.
        edge = mask & ~ndimage.binary_erosion(mask)
        edge_y,edge_x = np.where(edge)
        edge_pts = np.column_stack((edge_x,edge_y))[::3]
        grid = mask & (xx % 17 == 0) & (yy % 17 == 0)
        gy,gx = np.where(grid)
        pts = np.unique(np.vstack((edge_pts,np.column_stack((gx,gy)))),axis=0)
        triangles = Delaunay(pts).simplices
        tri = pts[triangles]
        valid = np.ones(len(tri),bool)
        for sample in [tri.mean(axis=1),*(.5*(tri[:,i]+tri[:,(i+1)%3]) for i in range(3))]:
            x,y = np.rint(sample).astype(int).T
            valid &= mask[y,x]
        triangles = triangles[valid]
        x,y = pts.T
        inset = ndimage.distance_transform_edt(mask)[y,x]
        if head:
            depth = .142 + .072 * np.sqrt(np.clip(inset/68,0,1))
        else:
            depth = -.025 + .126 * np.sqrt(np.clip(inset/160,0,1))
        def positions(z):
            perspective = 1-z*.29
            return np.column_stack((((x+.5)/1254-.5)*perspective/1.135-.005,
                                    (.5-(y+.5)/1254)*perspective/1.135+.431,z))
        front = positions(depth)
        back = positions(-.105-depth*.3)
        back[:,0] = back[:,0]*.82
        if head:
            back[:,1] = .67+(back[:,1]-.67)*.8
        else:
            # Keep the bottom covered throughout the breathing cycle.
            front[y==1253,1] -= .02
            back[y==1253,1] -= .02
        vertices = np.vstack((front,back))
        faces = np.vstack((triangles[:,::-1], triangles+len(pts)))
        edges,counts = np.unique(np.sort(np.vstack((triangles[:,[0,1]],triangles[:,[1,2]],triangles[:,[2,0]])),axis=1),axis=0,return_counts=True)
        a,b = edges[counts==1].T
        faces = np.vstack((faces,np.column_stack((a,b,a+len(pts))),np.column_stack((b,b+len(pts),a+len(pts)))))
        normals = np.zeros_like(vertices)
        for side in range(3):
            np.add.at(normals,faces[:,side],np.cross(vertices[faces[:,1]]-vertices[faces[:,0]],vertices[faces[:,2]]-vertices[faces[:,0]]))
        normals /= np.maximum(1.e-9,np.linalg.norm(normals,axis=1,keepdims=True))
        # The artwork already contains the fleece and knit lighting. Smooth the
        # geometry's fine contour normals so they do not shade the fibers twice.
        normals[:len(pts)] = normals[:len(pts)] * .16 + [0,.12,.86]
        normals[:len(pts)] /= np.linalg.norm(normals[:len(pts)],axis=1,keepdims=True)
        coords = np.column_stack(((original.width+(x+.5)*1024/1254)/atlas.width,(y+.5)/1254))
        prim = dict(attributes=dict(POSITION=attribute(vertices),NORMAL=attribute(normals),TEXCOORD_0=attribute(np.vstack((coords,coords)))),
                    indices=attribute(faces.ravel(),True),material=0)
        node = len(model['nodes'])
        model['nodes'].append(dict(name=name,mesh=len(model['meshes'])))
        model['meshes'].append(dict(name=name,primitives=[prim]))
        (model['nodes'][0]['children'] if head else model['scenes'][0]['nodes']).append(node)

    surface('Santa hat',hat,True)
    surface('Fair Isle sweater',sweater,False)
    # Compact the old pigment and replaced attributes out of the shipping GLB.
    used = sorted({a['bufferView'] for a in accessors} | {image['bufferView']})
    packed = bytearray()
    new_views = []
    for i in used:
        v = views[i]
        packed.extend(bytes(-len(packed)%4))
        new_views.append(dict(buffer=0, byteOffset=len(packed),byteLength=v['byteLength']))
        packed.extend(binary[v['byteOffset']:v['byteOffset']+v['byteLength']])
    mapping = {old:new for new,old in enumerate(used)}
    for a in accessors: a['bufferView'] = mapping[a['bufferView']]
    image['bufferView'] = mapping[image['bufferView']]
    model['bufferViews'] = new_views
    model['buffers'][0]['byteLength'] = len(packed)
    header = json.dumps(model,separators=(',',':')).encode()
    header += b' ' * (-len(header)%4)
    packed.extend(bytes(-len(packed)%4))
    Path(output_path).write_bytes(struct.pack('<4sII',b'glTF',2,28+len(header)+len(packed))+
        struct.pack('<I4s',len(header),b'JSON')+header+struct.pack('<I4s',len(packed),b'BIN\0')+packed)


if __name__ == '__main__':
    dress(*sys.argv[1:])
