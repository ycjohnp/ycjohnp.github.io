"""Pack the Tether arm (URDF + STL), the showcase set and the recorded walk for the website viewer.
Run with a Python that has numpy and vtk:  python pack.py <description dir> <record dir> <out dir>
Writes tether.json and tether.bin. See README.md."""
import json, struct, sys
import xml.etree.ElementTree as ET
from pathlib import Path
import numpy as np
import vtk
from vtk.util.numpy_support import vtk_to_numpy

desc, rec, out = map(Path, sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)
walk = json.load(open(rec / "walk.json"))

# Triangle budgets for the heavy parts; everything else ships as exported.
BUDGET = {"MingEE-male.stl": 30000, "BracketLarge_Adapter.stl": 9000, "SidePanel.stl": 9000}
CREASE = 38.0   # degrees; sharper edges are drawn as lines


def quat_rpy(rpy):   # URDF fixed-axis roll, pitch, yaw -> (x, y, z, w)
    r, p, y = np.asarray(rpy) / 2
    cr, cp, cy = np.cos([r, p, y]); sr, sp, sy = np.sin([r, p, y])
    return [sr*cp*cy-cr*sp*sy, cr*sp*cy+sr*cp*sy, cr*cp*sy-sr*sp*cy, cr*cp*cy+sr*sp*sy]


def xyzw(q):         # MuJoCo (w, x, y, z) -> (x, y, z, w)
    return [q[1], q[2], q[3], q[0]]


def nums(text, default=(0, 0, 0)):
    return [float(v) for v in text.split()] if text else list(default)


def origin(el):
    o = el.find("origin")
    return (nums(o.get("xyz")), quat_rpy(nums(o.get("rpy")))) if o is not None else ([0, 0, 0], [0, 0, 0, 1])


def load_stl(path, budget=None):
    reader = vtk.vtkSTLReader(); reader.SetFileName(str(path))
    clean = vtk.vtkCleanPolyData(); clean.SetInputConnection(reader.GetOutputPort())
    tri = vtk.vtkTriangleFilter(); tri.SetInputConnection(clean.GetOutputPort()); tri.Update()
    poly = tri.GetOutput()
    n = poly.GetNumberOfPolys()
    if budget and n > budget:
        dec = vtk.vtkQuadricDecimation(); dec.SetInputData(poly); dec.SetTargetReduction(1-budget/n)
        dec.VolumePreservationOn(); dec.Update()
        clean = vtk.vtkCleanPolyData(); clean.SetInputData(dec.GetOutput()); clean.Update()
        poly = clean.GetOutput()
    v = vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64)
    f = vtk_to_numpy(poly.GetPolys().GetConnectivityArray()).reshape(-1, 3).astype(np.int64)
    return v, f, n


def tidy(v, f):
    """Weld coincident vertices, drop degenerate and repeated (back-to-back) faces."""
    key = np.round(v / max(1e-9, np.ptp(v, axis=0).max()) * 2e5).astype(np.int64)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    v, f = v[first], inverse.reshape(-1)[f]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    _, keep = np.unique(np.sort(f, axis=1), axis=0, return_index=True)
    return v, f[np.sort(keep)]


def feature_edges(v, f, crease=CREASE):
    """Edges where the surface turns by more than `crease`, plus open boundaries."""
    normal = np.cross(v[f[:, 1]]-v[f[:, 0]], v[f[:, 2]]-v[f[:, 0]])
    length = np.linalg.norm(normal, axis=1, keepdims=True)
    normal = normal / np.maximum(length, 1e-20)
    pairs = np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), axis=1)
    face = np.tile(np.arange(len(f)), 3)
    order = np.lexsort((pairs[:, 1], pairs[:, 0]))
    pairs, face = pairs[order], face[order]
    same = np.all(pairs[1:] == pairs[:-1], axis=1)
    start = np.r_[True, ~same]
    count = np.diff(np.r_[np.flatnonzero(start), len(pairs)])
    idx = np.flatnonzero(start)
    edges = []
    boundary = idx[count == 1]
    edges.append(pairs[boundary])
    two = idx[count == 2]
    cos = np.einsum("ij,ij->i", normal[face[two]], normal[face[two+1]])
    edges.append(pairs[two[cos < np.cos(np.radians(crease))]])
    return np.concatenate(edges)


chunks, meshes, offset = [], [], 0
def put(array):
    global offset
    data = array.tobytes()
    data += b"\0" * (-len(data) % 4)
    chunks.append(data)
    start = offset
    offset += len(data)
    return start


def add_mesh(name, v, f, crease=CREASE, source=None):
    v, f = tidy(v, f)
    e = feature_edges(v, f, crease)
    low, high = v.min(axis=0), v.max(axis=0)
    span = np.maximum(high-low, 1e-9)
    q = np.round((v-low)/span*65535).astype(np.uint16)
    wide = len(v) > 65535
    index = np.uint32 if wide else np.uint16
    meshes.append({"name": name, "low": low.round(6).tolist(), "span": span.round(6).tolist(), "vertices": len(v),
                   "wide": wide, "v": put(q), "faces": len(f), "f": put(f.astype(index)), "edges": len(e), "e": put(e.astype(index))})
    print(f"{name:34s} {source or len(f):>7} -> {len(f):6d} faces, {len(v):6d} vertices, {len(e):6d} edges")
    return len(meshes)-1


# --- robot -------------------------------------------------------------------
urdf = ET.parse(desc / "urdf" / "arm.urdf").getroot()
links = {l.get("name"): l for l in urdf.findall("link")}
children, parent = {}, {}
for j in urdf.findall("joint"):
    children.setdefault(j.find("parent").get("link"), []).append(j)
    parent[j.find("child").get("link")] = j
root = next(n for n in links if n not in parent)
assert root == walk["root"]

mesh_ids, robot = {}, []
def tone(mesh):
    if "Motor" in mesh: return "motor"
    if "batt" in mesh.lower(): return "battery"
    if "MingEE" in mesh: return "tool"
    return "frame"

def add_link(name, parent_index, joint):
    pos, quat = origin(joint) if joint is not None else ([0, 0, 0], [0, 0, 0, 1])
    item = {"name": name, "parent": parent_index, "pos": pos, "quat": quat, "joint": -1, "visuals": []}
    if joint is not None and joint.get("type") != "fixed":
        item["joint"] = walk["joints"].index(joint.get("name"))
        item["axis"] = nums(joint.find("axis").get("xyz"))
    for visual in links[name].findall("visual"):
        m = visual.find("geometry/mesh")
        file = Path(m.get("filename")).name
        scale = nums(m.get("scale"), (1, 1, 1))[0]
        if file not in mesh_ids:
            v, f, n = load_stl(desc / "meshes" / file, BUDGET.get(file))
            mesh_ids[file] = add_mesh(file[:-4], v*scale, f, source=n)
        p, q = origin(visual)
        item["visuals"].append({"mesh": mesh_ids[file], "pos": p, "quat": q, "tone": tone(file)})
    robot.append(item)
    index = len(robot)-1
    for child in children.get(name, []):
        add_link(child.find("child").get("link"), index, child)
add_link(root, -1, None)
names = [l["name"] for l in robot]

# --- set ---------------------------------------------------------------------
v, f, n = load_stl(desc / "meshes" / "MingEE-female.stl")
dock_mesh = add_mesh("dock", v*0.001, f, source=n)
TONES = {(0.50, 0.33, 0.19): "wood", (0.07, 0.07, 0.08): "metal", (0.80, 0.67, 0.46): "plywood", (0.83, 0.70, 0.52): "paper",
         (0.62, 0.46, 0.30): "cardboard", (0.87, 0.33, 0.44): "petal", (0.22, 0.50, 0.36): "wire"}
ports, props = [], []
for e in walk["entities"]:
    base = {"id": e["id"], "pos": e["pos"], "quat": xyzw(e["quat"])}
    if e["kind"] == "port":
        ports.append(base)
        continue
    base["tone"] = TONES[tuple(round(c, 2) for c in e["color"][:3])]
    base["dressing"] = not e["collision"]
    if e["kind"] == "mesh":
        data = np.load(rec / f"prop_{e['id']}.npz")
        # Paper and petals are smooth sheets: draw their folds and outlines only.
        base["mesh"] = add_mesh(e["id"], data["v"], data["f"], crease=24 if "skirt" in e["id"] or "paper" in e["id"] else 50)
    else:
        base["kind"], base["size"] = e["kind"], e["size"]
    props.append(base)
assert [p["id"] for p in ports] == walk["ports"]

# --- walk --------------------------------------------------------------------
frames = np.array(walk["frames"])
t, base_p, base_q, joints, docked = frames[:, 0], frames[:, 1:4], frames[:, 4:8], frames[:, 8:15], frames[:, 15:17].astype(int)
joints = np.unwrap(joints, axis=0)                      # whole turns are dropped after each step in the sim
for i in range(1, len(base_q)):                         # keep quaternions in one hemisphere for interpolation
    if np.dot(base_q[i], base_q[i-1]) < 0:
        base_q[i] *= -1
RATE = 15.0
grid = np.arange(0, t[-1], 1/RATE)
lerp = lambda column: np.interp(grid, t, column)
track = np.column_stack([*(lerp(base_p[:, k]) for k in range(3)),
                         *(lerp(base_q[:, k]) for k in (1, 2, 3, 0)),      # stored (x, y, z, w)
                         *(lerp(joints[:, k]) for k in range(7))])
track[:, 3:7] /= np.linalg.norm(track[:, 3:7], axis=1, keepdims=True)
latches = []                                            # [time, end index, port index or -1]
for end in range(2):
    latches.append([0.0, end, int(docked[0, end])])
    for i in np.flatnonzero(np.diff(docked[:, end])):
        latches.append([round(float(t[i+1]), 3), end, int(docked[i+1, end])])
latches.sort()
steps = [{"port": walk["ports"].index(s["port"]), "from": walk["ports"].index(s["stance"]), "end": walk["tools"].index(s["tool"]),
          "start": round(float(t[s["first"]]), 3), "stop": round(float(t[s["last"]]), 3),
          "across": round(s["across"], 3), "up": round(s["up"], 3)} for s in walk["steps"]]

manifest = {
    "links": robot,
    "joints": walk["joints"], "span": [walk["joints"].index(n) for n in walk["span"]],
    "tools": [names.index(n) for n in walk["tools"]],
    # Pose of a port's mounting frame in each tool link when that end is latched.
    "docked": [[walk["dock"]["docked"][n][:3], xyzw(walk["dock"]["docked"][n][3:])] for n in walk["tools"]],
    "dock": {"mesh": dock_mesh, "seat": walk["dock"]["seat"], "height": walk["dock"]["height"], "radius": walk["dock"]["radius"]},
    "ports": ports, "props": props, "meshes": meshes,
    "walk": {"rate": RATE, "frames": len(track), "stride": track.shape[1], "data": put(track.astype(np.float32)),
             "duration": round(float(grid[-1]), 3), "latches": latches, "steps": steps},
    "stance": {"end": walk["tools"].index(walk["stance"]["tool"]), "port": walk["ports"].index(walk["stance"]["port"]),
               "joints": [walk["stance"]["joints"][n] for n in walk["joints"]]},
}
(out / "tether.bin").write_bytes(b"".join(chunks))
(out / "tether.json").write_text(json.dumps(manifest, separators=(",", ":")))
print("bin", offset, "bytes; json", (out / "tether.json").stat().st_size, "bytes;", len(track), "frames")

# --- check: forward kinematics from the packed tree against MuJoCo's body poses ---
def qmul(a, b):
    ax, ay, az, aw = a; bx, by, bz, bw = b
    return np.array([aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx, aw*bz+ax*by-ay*bx+az*bw, aw*bw-ax*bx-ay*by-az*bz])
def qrot(q, v):
    u = np.array(q[:3]); return v + 2*np.cross(u, np.cross(u, v) + q[3]*v)
worst = 0
for c in walk["checks"]:
    row = frames[c["frame"]]
    pose = {}
    for i, l in enumerate(robot):
        if l["parent"] < 0:
            pose[i] = (row[1:4], np.array(xyzw(row[4:8])))
            continue
        pp, pq = pose[l["parent"]]
        q = np.array(l["quat"])
        if l["joint"] >= 0:
            a = np.array(l["axis"]); a = a/np.linalg.norm(a); h = row[8+l["joint"]]/2
            q = qmul(q, np.array([*(a*np.sin(h)), np.cos(h)]))
        pose[i] = (pp + qrot(pq, np.array(l["pos"])), qmul(pq, q))
    for i, l in enumerate(robot):
        worst = max(worst, np.linalg.norm(pose[i][0]-np.array(c["bodies"][l["name"]][:3])))
print("FK check, worst body position error (m):", worst)
