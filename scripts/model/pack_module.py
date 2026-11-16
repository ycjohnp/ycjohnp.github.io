"""Pack one modular robot (the STEP export of its CAD) for the exploded view on the website.
Run with a Python that has numpy, vtk and OCP (cadquery brings it):
    python pack_module.py "<Interactive 3D Model of Module.step>" <out dir>
Writes module.json and module.bin. See README.md."""
import json, re, sys
from pathlib import Path
import numpy as np
from meshpack import Pack, decimate, quat_matrix, tidy
from OCP.BRep import BRep_Tool
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_AsciiString, TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label, TDF_LabelSequence, TDF_Tool
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.XCAFDoc import XCAFDoc_DocumentTool

step, out = sys.argv[1], Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)

LINEAR, ANGULAR = 0.1, 0.35     # tessellation: chord error in mm, and radians between facets on curves
BUDGET = 6000                   # no single part ships with more triangles than this
BOARD_PARTS_BUDGET = 12000      # every component on the circuit board, merged into one mesh

# Tooth counts. The paper gives 65 for the big spur gears and for all three bevel gears (module 2). The small
# motor gear's 14 is from the CAD: its part is named 14R and is 32 mm across.
TEETH = {"pinion": 14, "gear": 65, "sideBevel": 65, "faceBevel": 65}

# The groups a visitor can point at. Their order here is their index in module.json.
GROUPS = ["Wheels", "Electromagnets", "Wheel gears", "Bevel gears", "Axles, sleeves and bearings", "Gearmotors", "Frame",
          "Battery", "Extension board"]

# How far each part of a wheel stack moves along the stack's axis when the module is fully apart, in mm,
# from the innermost part to the wheel. Keys are the part names in the CAD.
SIDE = {"中间件侧板": 15, "套筒2": 30, "锥齿轮2": 45, "轴承 inner": 58, "连接轴": 72, "套筒": 88, "Healical Gear (65R@0.00)": 102,
        "轴承 outer": 114, "电磁铁零部件4": 126, "轮": 142}
BOTTOM = {"主题轴套筒": 14, "主体锥齿轮": 28, "主体连接轴": 44, "轴承": 58, "电磁铁零部件4": 72, "主体轮": 88}


def classify(path, centre, middle):
    """(group, label, tone, how far and which way it moves in mm) for one part, from its names in the CAD
    and where it sits relative to the middle of the module."""
    last, offset = path[-1], centre - middle
    side = np.array([0, np.sign(offset[1]), 0])
    if path[0].startswith("3D_PCB"):
        return "Extension board", "Extension board", "board" if path[1] == "COMPOUND" else "chip", np.array([65.0, 0, 0])
    if "电机齿轮" in path:      # a gearmotor, its bracket and its pinion
        label, tone = ("Pinion, 14 teeth", "gear") if last.startswith("Healical Gear (14R") else \
                      ("Motor bracket", "frame") if "bracket" in last else ("Micro gearmotor", "motor")
        return "Gearmotors", label, tone, np.array([0, 0, 24.0])
    if "主体部件1" in path:      # the third wheel's stack, under the frame
        group, label, tone = {"主体轮": ("Wheels", "Wheel", "tool"), "主体锥齿轮": ("Bevel gears", "Bevel gear", "gear"),
                              "轴承": ("Axles, sleeves and bearings", "Bearing", "metal")}.get(
                                  last, ("Axles, sleeves and bearings", "Axle" if "连接轴" in last else "Sleeve", "frame"))
        return group, label, tone, np.array([0, 0, -float(BOTTOM[last])])
    if last == "电磁铁零部件4":
        if abs(offset[2]) > 40:   # the ones on the top plate and under the third wheel
            return "Electromagnets", "Electromagnet", "motor", np.array([0, 0, 75.0 if offset[2] > 0 else -BOTTOM[last]])
        return "Electromagnets", "Electromagnet", "motor", side*SIDE[last]
    if path[0] == "部件1":       # one of the two side stacks
        if "锥齿轮2" in path:
            return "Bevel gears", "Bevel gear", "gear", side*SIDE["锥齿轮2"]
        if last == "轴承":
            return "Axles, sleeves and bearings", "Bearing", "metal", side*SIDE["轴承 outer" if abs(offset[1]) > 80 else "轴承 inner"]
        group, label, tone = {"轮": ("Wheels", "Wheel", "tool"), "Healical Gear (65R@0.00)": ("Wheel gears", "Wheel gear, 65 teeth", "gear"),
                              "中间件侧板": ("Frame", "Side plate", "frame"), "连接轴": ("Axles, sleeves and bearings", "Axle", "frame")}.get(
                                  last, ("Axles, sleeves and bearings", "Sleeve", "frame"))
        return group, label, tone, side*SIDE[last]
    if last == "中间件":
        return "Frame", "Base plate", "frame", np.array([0, 0, 45.0])
    if last == "电路安装板":
        return "Frame", "Board mounting plate", "frame", np.array([-38.0, 0, 0])
    if "电池" in last:
        return "Battery", "Battery", "battery", np.array([-75.0, 0, 0])
    if path == ["主体结构", "SOLID"]:
        return "Frame", "Center frame", "frame", np.zeros(3)
    raise ValueError(f"no rule for {' / '.join(path)}")


# The rigid bodies of the drive train, for the "run the motors" view, named as in the ISEF paper. The yoke
# (base plate, side plates, the fixed axles and the four gearmotors) is the one everything else is drawn
# relative to. The center frame tilts about the side axle and carries the top face, the third wheel. Each
# side has a wheel with its wheel gear, a bevel gear with its own spur gear, and the two small motor gears
# that turn them.
BODIES = ["yoke", "center frame", "top face", "wheel+", "wheel-", "bevel+", "bevel-",
          "pinion wheel+", "pinion wheel-", "pinion bevel+", "pinion bevel-"]
PARENT = {"center frame": "yoke", "top face": "center frame"}       # everything else turns in the yoke


def body_of(path, centre, middle, group, label, gear_planes):
    """Which body a part turns with. STEP has no joints, so this follows the paper's cross-section of the
    side axle (Figure 6) and the bolt circles in the CAD: the axles are dead shafts bolted to the center
    frame, with an electromagnet in the end of each; the wheel with its gear, and the bevel gear with its
    gear, turn on them separately; and the side plates pivot on them."""
    last, side = path[-1], "+" if centre[1] > middle[1] else "-"
    if "电机齿轮" in path:
        if not label.startswith("Pinion"):
            return "yoke"
        # A pinion belongs to whichever big gear it lines up with along the axle.
        ring, bevel = gear_planes[side]
        return f"pinion {'wheel' if abs(centre[1]-ring) < abs(centre[1]-bevel) else 'bevel'}{side}"
    if "主体部件1" in path:
        return "top face" if last in ("主体轮", "主体锥齿轮") else "center frame"
    if path[0] == "部件1":
        if group == "Electromagnets":
            return "center frame"
        if group in ("Wheels", "Wheel gears"):
            return "wheel"+side
        if group == "Bevel gears":
            return "bevel"+side
        return "yoke" if label == "Side plate" else "center frame"
    if group == "Electromagnets":
        # The one in the base plate. The other three sit in the ends of the axles.
        return "yoke" if (centre - middle)[2] > 40 else "center frame"
    if path[0].startswith("3D_PCB") or group == "Battery" or label in ("Center frame", "Board mounting plate"):
        return "center frame"
    return "yoke"


# --- read the assembly ---------------------------------------------------------------------------------
doc = TDocStd_Document(TCollection_ExtendedString("doc"))
reader = STEPCAFControl_Reader(); reader.SetNameMode(True)
assert reader.ReadFile(step) == IFSelect_RetDone, "could not read the STEP file"
reader.Transfer(doc)
tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())


def name(label):
    n = TDataStd_Name()
    s = n.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), n) else "?"
    # STEP writes non-ASCII names as \X2\<UTF-16 hex>\X0\
    return re.sub(r"\\X2\\([0-9A-F]+)\\X0\\", lambda m: bytes.fromhex(m.group(1)).decode("utf-16-be"), s)


def entry(label):
    s = TCollection_AsciiString(); TDF_Tool.Entry_s(label, s); return s.ToCString()


def matrix(t):
    m = np.eye(4)
    for i in range(3):
        for j in range(4):
            m[i, j] = t.Value(i+1, j+1)
    return m


leaves = []
def walk(label, trsf, path):
    ref = label
    if tool.IsReference_s(label):
        ref = TDF_Label(); tool.GetReferredShape_s(label, ref)
        trsf = trsf @ matrix(tool.GetLocation_s(label).Transformation())
    path = path + [name(ref)]
    if tool.IsAssembly_s(ref):
        kids = TDF_LabelSequence(); tool.GetComponents_s(ref, kids)
        for i in range(1, kids.Length()+1):
            walk(kids.Value(i), trsf, path)
    else:
        leaves.append({"path": path[1:], "key": entry(ref), "label": ref, "trsf": trsf})
roots = TDF_LabelSequence(); tool.GetFreeShapes(roots)
for i in range(1, roots.Length()+1):
    walk(roots.Value(i), np.eye(4), [])


def tessellate(shape):
    BRepMesh_IncrementalMesh(shape, LINEAR, False, ANGULAR, True)
    vs, fs, n = [], [], 0
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        face = TopoDS.Face(explorer.Current())
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is not None:
            t = matrix(loc.Transformation())
            p = np.array([[tri.Node(i).X(), tri.Node(i).Y(), tri.Node(i).Z()] for i in range(1, tri.NbNodes()+1)])
            p = p @ t[:3, :3].T + t[:3, 3]
            f = np.array([tri.Triangle(i).Get() for i in range(1, tri.NbTriangles()+1)]) - 1
            if face.Orientation() == TopAbs_REVERSED:
                f = f[:, ::-1]
            vs.append(p); fs.append(f + n); n += len(p)
        explorer.Next()
    return tidy(np.concatenate(vs), np.concatenate(fs))


shapes = {}
for leaf in leaves:
    if leaf["key"] not in shapes:
        shapes[leaf["key"]] = tessellate(tool.GetShape_s(leaf["label"]))
    v, _ = shapes[leaf["key"]]
    m = leaf["trsf"]
    assert np.linalg.det(m[:3, :3]) > 0.99, "a mirrored instance would need its triangles flipped"
    world = v @ m[:3, :3].T + m[:3, 3]
    leaf["low"], leaf["high"] = world.min(axis=0), world.max(axis=0)

# The middle of the module: the center frame's own middle across and along, and the middle of the side
# wheels' axle in height.
frame = next(l for l in leaves if l["path"] == ["主体结构", "SOLID"])
wheels = [l for l in leaves if l["path"] == ["部件1", "轮"]]
middle = (frame["low"]+frame["high"])/2
middle[2] = np.mean([(w["low"][2]+w["high"][2])/2 for w in wheels])
# The CAD has the module upside down: the plate with the motors, which it stands on, is at the top. Everything
# above reasons in the CAD's own frame. What gets written is turned half a turn about the side axle, so the
# base plate is down and the top face is up, with the footprint centered and the base plate on z = 0.
FLIP = np.diag([-1.0, 1.0, -1.0])
origin = np.array([middle[0], middle[1], max(l["high"][2] for l in leaves)])
MM = 0.001


def shown(point):
    """A point in the CAD, in mm, as it is written out: turned over, in meters."""
    return (FLIP @ (np.asarray(point)-origin))*MM


def box(low, high):
    a, b = shown(low), shown(high)
    return {"low": np.minimum(a, b).round(4).tolist(), "high": np.maximum(a, b).round(4).tolist()}


def placed(leaf):
    v, _ = shapes[leaf["key"]]
    return v @ leaf["trsf"][:3, :3].T + leaf["trsf"][:3, 3]


def centre_of(leaf):
    return (leaf["low"]+leaf["high"])/2


# The axes the bodies turn about, as a point and a direction. The side axle runs through both side wheels.
# The third wheel's axis is the thin direction of its own disc (the center body sits a few degrees off
# square in the CAD, so it isn't exactly Z), pointing out from the axle toward the wheel.
side_wheels = sorted(wheels, key=lambda l: centre_of(l)[1])
axle_dir = centre_of(side_wheels[1])-centre_of(side_wheels[0])
axle_dir /= np.linalg.norm(axle_dir)
axle_point = (centre_of(side_wheels[0])+centre_of(side_wheels[1]))/2
wheel_radius = max(side_wheels[0]["high"][0]-side_wheels[0]["low"][0], side_wheels[0]["high"][2]-side_wheels[0]["low"][2])/2
third = next(l for l in leaves if l["path"][-1] == "主体轮")
points = placed(third)
face_dir = np.linalg.svd(points-points.mean(axis=0), full_matrices=False)[2][2]
if np.dot(face_dir, points.mean(axis=0)-axle_point) < 0:
    face_dir = -face_dir
face_point = axle_point + np.dot(points.mean(axis=0)-axle_point, axle_dir)*axle_dir   # where it crosses the axle
# The CAD has the module a few degrees out of square about the axle: the base plate isn't level and the
# center frame isn't upright on it. These are the turns that put that right, in the frame that's written
# out: one for the whole module, and one for the center frame relative to the base plate.
base = next(l for l in leaves if l["path"][-1] == "中间件")
points = placed(base)
normal = FLIP @ np.linalg.svd(points-points.mean(axis=0), full_matrices=False)[2][2]
normal = normal if normal[2] > 0 else -normal
lean = float(np.arctan2(normal[0], normal[2]))
up = FLIP @ face_dir
SQUARE = {"module": round(-lean, 5), "frame": round(-(float(np.arctan2(up[0], up[2]))-lean), 5)}
# Where each side's two big gears sit along the axle, to tell which pinion drives which.
gear_planes = {}
for sign, pick in (("+", max), ("-", min)):
    rings = [centre_of(l)[1] for l in leaves if l["path"][-1] == "Healical Gear (65R@0.00)"]
    bevels = [centre_of(l)[1] for l in leaves if l["path"][-1] == "Healical Gear (65R@0.00) (1)"]
    gear_planes[sign] = (pick(rings), pick(bevels))

# --- pack ----------------------------------------------------------------------------------------------
pack = Pack()
mesh_of, parts, cut = {}, [], []
low, high = np.full(3, np.inf), np.full(3, -np.inf)
low_apart, high_apart = low.copy(), high.copy()
board_parts = []
pinion_points = {}


def shared(key):
    """The index of this shape's mesh. Shapes that are separate in the CAD but identical share one."""
    if key in mesh_of:
        return mesh_of[key]
    v, f = shapes[key]
    for other, index in mesh_of.items():
        ov, of = shapes[other]
        if ov.shape == v.shape and of.shape == f.shape and np.allclose(ov, v, atol=1e-4) and np.array_equal(of, f):
            mesh_of[key] = index
            return index
    slim_v, slim_f = decimate(v, f, BUDGET)
    if len(slim_f) < len(f):
        cut.append((leaf_names[key], len(f), len(slim_f)))
    mesh_of[key] = pack.add_mesh(leaf_names[key], slim_v*MM, slim_f, source=len(f))
    return mesh_of[key]


leaf_names = {}
for leaf in leaves:
    leaf_names.setdefault(leaf["key"], " / ".join(leaf["path"]))

for leaf in leaves:
    centre = (leaf["low"]+leaf["high"])/2
    group, label, tone, move = classify(leaf["path"], centre, middle)
    body = body_of(leaf["path"], centre, middle, group, label, gear_planes)
    if body.startswith("pinion"):
        pinion_points[body] = centre
    low, high = np.minimum(low, leaf["low"]), np.maximum(high, leaf["high"])
    low_apart, high_apart = np.minimum(low_apart, leaf["low"]+move), np.maximum(high_apart, leaf["high"]+move)
    if tone == "chip":
        # Components on the board are merged into one mesh, in place.
        v, f = shapes[leaf["key"]]
        m = leaf["trsf"]
        board_parts.append(((v @ m[:3, :3].T + m[:3, 3] - origin) @ FLIP.T, f, move))
        continue
    m = leaf["trsf"]
    parts.append({"label": label, "source": " / ".join(leaf["path"]), "group": GROUPS.index(group), "mesh": shared(leaf["key"]),
                  "pos": shown(m[:3, 3]).round(6).tolist(), "quat": [round(float(q), 7) for q in quat_matrix(FLIP @ m[:3, :3])],
                  "tone": tone, "explode": (FLIP @ move*MM).round(4).tolist(), "body": BODIES.index(body)})

if board_parts:
    v = np.concatenate([p[0] for p in board_parts])
    f = np.concatenate([p[1]+n for p, n in zip(board_parts, np.cumsum([0]+[len(p[0]) for p in board_parts[:-1]]))])
    slim_v, slim_f = decimate(*tidy(v, f), BOARD_PARTS_BUDGET)
    cut.append(("components on the board, merged", len(f), len(slim_f)))
    parts.append({"label": "Components on the board", "source": "3D_PCB1 components", "group": GROUPS.index("Extension board"),
                  "mesh": pack.add_mesh("board components", slim_v*MM, slim_f, source=len(f)), "pos": [0, 0, 0], "quat": [0, 0, 0, 1],
                  "tone": "chip", "explode": (FLIP @ board_parts[0][2]*MM).round(4).tolist(), "body": BODIES.index("center frame")})

def axis(point, direction):
    return {"point": shown(point).round(5).tolist(), "dir": np.round(FLIP @ direction, 6).tolist()}


rig = []
for name in BODIES:
    turn = None if name == "yoke" else axis(face_point, face_dir) if name == "top face" else \
        axis(pinion_points[name], axle_dir) if name.startswith("pinion") else axis(axle_point, axle_dir)
    rig.append({"name": name, "parent": BODIES.index(PARENT.get(name, "yoke")) if name != "yoke" else -1, "axis": turn})

manifest = {
    "meshes": pack.meshes, "parts": parts, "groups": [{"label": g} for g in GROUPS],
    # The bodies that move in the "run the motors" view, and the tooth counts that tie them together.
    "bodies": rig, "teeth": TEETH,
    # The box around the module assembled, and around it fully apart, in meters.
    "bounds": box(low, high), "apart": box(low_apart, high_apart),
    # For the driving pose: where the side axle is, the wheels' radius, and how far apart they are.
    "drive": {"axle": shown(axle_point).round(5).tolist(), "radius": round(float(wheel_radius*MM), 5),
              "track": round(float(np.linalg.norm(centre_of(side_wheels[1])-centre_of(side_wheels[0]))*MM), 5)},
    # The center frame's tilt either way from square to the base plate, in radians: "limited to 180 degrees
    # of rotation" in the ISEF paper.
    "tilt": [-round(float(np.pi/2), 5), round(float(np.pi/2), 5)],
    "square": SQUARE,
}
(out / "module.bin").write_bytes(pack.bytes())
(out / "module.json").write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")))

print()
for g, group in enumerate(GROUPS):
    mine = [p for p in parts if p["group"] == g]
    print(f"{group:30s} {len(mine):3d} parts, {sum(pack.meshes[p['mesh']]['faces'] for p in mine):7d} faces drawn")
print("slimmed:", "; ".join(f"{n} {a} -> {b}" for n, a, b in cut))
print(f"{len(pack.meshes)} meshes, {sum(m['faces'] for m in pack.meshes)} faces, {sum(m['edges'] for m in pack.meshes)} edges;",
      "bin", pack.offset, "bytes; json", (out / "module.json").stat().st_size, "bytes")
print("assembled size (mm):", (high-low).round(1), " apart:", (high_apart-low_apart).round(1))
