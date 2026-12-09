"""Pack the Cove arm (the Onshape URDF export with its STLs) for the intro at the top of the Tether page.
Run with a Python that has numpy and vtk:  python pack_cove.py <export dir> <out dir>
Writes cove.json and cove.bin. See README.md."""
import json, sys
import xml.etree.ElementTree as ET
from pathlib import Path
import numpy as np
import vtk
from vtk.util.numpy_support import vtk_to_numpy
from meshpack import Pack, quat_rpy

desc, out = map(Path, sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)

# Triangle budgets. The export is 97 MB, most of it in the actuators' insides; nothing ships as exported.
# A mesh that isn't listed here is left out (the 5 mm screws on the small actuators).
BUDGET = {
    "DM_10020_3D00": 9000, "DM100_V2_1": 2000, "DY_10020_B0001": 1500,                      # the three large actuators
    "DM_4340_3D": 4000, "_4340_RAU_35050001": 500, "_4340__3D_20240814_1_2_2": 1500,         # the four small ones
    "_4340__3D_20240814_1_2_3": 2000, "M2_5_8_3": 1500, "_M20001_1": 800,
    "Part_1": 7000, "Part_1_1": 7000, "Part_1_2": 3500, "Part_1_3": 2000, "Part_1_4": 3500,  # brackets and the end effector
    "Part_1_5": 120, "Part_1_6": 3000,
    "Part_1_7": 2500, "Part_1_8": 3000, "Part_1_9": 5000,                                    # base plate and pedestal
}
LARGE = ("DM_10020_3D00", "DM100_V2_1", "DY_10020_B0001")
SMALL = ("DM_4340_3D", "_4340_RAU_35050001", "_4340__3D_20240814_1_2_2", "_4340__3D_20240814_1_2_3", "M2_5_8_3", "_M20001_1")
BASE = ("Part_1_7", "Part_1_8", "Part_1_9")
TOOL = ("Part_1_2", "Part_1_3", "Part_1_4")


def nums(text, default=(0, 0, 0)):
    return [float(v) for v in text.split()] if text else list(default)


def origin(el):
    o = el.find("origin")
    return (nums(o.get("xyz")), quat_rpy(nums(o.get("rpy")))) if o is not None else ([0, 0, 0], [0, 0, 0, 1])


def load_stl(path, budget):
    reader = vtk.vtkSTLReader(); reader.SetFileName(str(path))
    clean = vtk.vtkCleanPolyData(); clean.SetInputConnection(reader.GetOutputPort())
    tri = vtk.vtkTriangleFilter(); tri.SetInputConnection(clean.GetOutputPort()); tri.Update()
    poly = tri.GetOutput()
    n = poly.GetNumberOfPolys()
    if n > budget:
        dec = vtk.vtkQuadricDecimation(); dec.SetInputData(poly); dec.SetTargetReduction(1-budget/n)
        dec.VolumePreservationOn(); dec.Update()
        clean = vtk.vtkCleanPolyData(); clean.SetInputData(dec.GetOutput()); clean.Update()
        poly = clean.GetOutput()
    v = vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64)
    f = vtk_to_numpy(poly.GetPolys().GetConnectivityArray()).reshape(-1, 3).astype(np.int64)
    return v, f, n


pack = Pack()
urdf = ET.parse(next((desc / "urdf").glob("*.urdf"))).getroot()
links = {l.get("name"): l for l in urdf.findall("link")}
children, parent = {}, {}
for j in urdf.findall("joint"):
    children.setdefault(j.find("parent").get("link"), []).append(j)
    parent[j.find("child").get("link")] = j
root = next(n for n in links if n not in parent)

mesh_ids, robot, joints, motors = {}, [], [], []


def add_link(name, parent_index, joint, family, motor):
    """`family` and `motor` say which actuator the parent link belongs to, if it's part of one: an actuator is
    several links fastened together, and the links after it in the chain start a new one."""
    pos, quat = origin(joint) if joint is not None else ([0, 0, 0], [0, 0, 0, 1])
    item = {"name": name, "parent": parent_index, "pos": pos, "quat": quat, "joint": -1, "motor": -1, "visuals": []}
    if joint is not None and joint.get("type") != "fixed":
        item["joint"] = len(joints)
        item["axis"] = nums(joint.find("axis").get("xyz"))
        joints.append(joint.get("name"))
    kinds = set()
    for visual in links[name].findall("visual"):
        stem = Path(visual.find("geometry/mesh").get("filename")).stem
        base = stem.rstrip("0123456789").rstrip("_") if stem.startswith("_M2_50001") else stem
        if base not in BUDGET:
            continue
        if stem not in mesh_ids:
            v, f, n = load_stl(desc / "meshes" / f"{stem}.stl", BUDGET[base])
            mesh_ids[stem] = pack.add_mesh(stem, v, f, source=n)
        kind = "large" if stem in LARGE else "small" if stem in SMALL else "base" if stem in BASE else "tool" if stem in TOOL else "frame"
        kinds.add(kind)
        p, q = origin(visual)
        item["visuals"].append({"mesh": mesh_ids[stem], "pos": p, "quat": q, "tone": "motor" if kind in ("large", "small") else "tool" if kind == "tool" else "frame"})
    kind = next(iter(kinds), None)
    if kind in ("large", "small"):
        if kind != family:
            motors.append(kind)
            family, motor = kind, len(motors)-1
        item["motor"] = motor
    elif kind:
        family, motor = None, -1
    item["kind"] = kind or "none"
    robot.append(item)
    index = len(robot)-1
    for child in children.get(name, []):
        add_link(child.find("child").get("link"), index, child, family, motor)


add_link(root, -1, None, None, -1)
# Links with nothing to draw and nothing drawn below them (mate connectors, empty sub-assemblies) are dropped.
keep = [bool(l["visuals"]) for l in robot]
for i in range(len(robot)-1, -1, -1):
    if keep[i] and robot[i]["parent"] >= 0:
        keep[robot[i]["parent"]] = True
renumber = {i: k for k, i in enumerate(i for i in range(len(robot)) if keep[i])}
robot = [{**l, "parent": renumber.get(l["parent"], -1)} for i, l in enumerate(robot) if keep[i]]

assert len(joints) == 7 and len(motors) == 7, (joints, motors)
manifest = {"links": robot, "joints": joints, "motors": motors, "meshes": pack.meshes}
(out / "cove.bin").write_bytes(pack.bytes())
(out / "cove.json").write_text(json.dumps(manifest, separators=(",", ":")))
print("bin", pack.offset, "bytes; json", (out / "cove.json").stat().st_size, "bytes;", len(robot), "links; actuators base to tip:", motors)
