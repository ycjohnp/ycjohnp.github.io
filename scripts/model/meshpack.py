"""What pack.py (the Tether arm) and pack_module.py (the modular robot) share: welding a triangle soup,
finding the edges to draw as lines, slimming a heavy mesh, and writing meshes into one binary file that
src/scripts/ reads in the browser. Needs numpy; `decimate` also needs vtk."""
import numpy as np

CREASE = 38.0   # degrees; sharper edges are drawn as lines


def quat_rpy(rpy):   # URDF fixed-axis roll, pitch, yaw -> (x, y, z, w)
    r, p, y = np.asarray(rpy) / 2
    cr, cp, cy = np.cos([r, p, y]); sr, sp, sy = np.sin([r, p, y])
    return [sr*cp*cy-cr*sp*sy, cr*sp*cy+sr*cp*sy, cr*cp*sy-sr*sp*cy, cr*cp*cy+sr*sp*sy]


def xyzw(q):         # MuJoCo (w, x, y, z) -> (x, y, z, w)
    return [q[1], q[2], q[3], q[0]]


def quat_matrix(m):  # 3x3 rotation matrix -> (x, y, z, w)
    m = np.asarray(m, dtype=float)
    trace = m[0, 0] + m[1, 1] + m[2, 2]
    if trace > 0:
        s = 2*np.sqrt(trace+1)
        q = [(m[2, 1]-m[1, 2])/s, (m[0, 2]-m[2, 0])/s, (m[1, 0]-m[0, 1])/s, s/4]
    else:
        i = int(np.argmax(np.diag(m))); j, k = (i+1) % 3, (i+2) % 3
        s = 2*np.sqrt(1+m[i, i]-m[j, j]-m[k, k])
        q = [0.0, 0.0, 0.0, (m[k, j]-m[j, k])/s]
        q[i], q[j], q[k] = s/4, (m[j, i]+m[i, j])/s, (m[k, i]+m[i, k])/s
    return q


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


def decimate(v, f, budget):
    """Cut a mesh down to about `budget` triangles, keeping its volume."""
    import vtk
    from vtk.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy
    if len(f) <= budget:
        return v, f
    points = vtk.vtkPoints(); points.SetData(numpy_to_vtk(np.ascontiguousarray(v, dtype=np.float64), deep=True))
    cells = vtk.vtkCellArray()
    cells.SetData(3, numpy_to_vtkIdTypeArray(np.ascontiguousarray(f, dtype=np.int64).reshape(-1), deep=True))
    poly = vtk.vtkPolyData(); poly.SetPoints(points); poly.SetPolys(cells)
    dec = vtk.vtkQuadricDecimation(); dec.SetInputData(poly); dec.SetTargetReduction(1-budget/len(f))
    dec.VolumePreservationOn(); dec.Update()
    clean = vtk.vtkCleanPolyData(); clean.SetInputData(dec.GetOutput()); clean.Update()
    poly = clean.GetOutput()
    return (vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64),
            vtk_to_numpy(poly.GetPolys().GetConnectivityArray()).reshape(-1, 3).astype(np.int64))


class Pack:
    """One binary file of 4-byte-aligned chunks, and the list of meshes in it.

    Each mesh is three chunks: positions as 16-bit steps across the mesh's own bounding box (`low`, `span`),
    triangle indices, and the feature edges as index pairs. Indices are 16-bit unless the mesh has more than
    65535 vertices (`wide`). `v`, `f` and `e` are the byte offsets of the chunks."""

    def __init__(self):
        self.chunks, self.meshes, self.offset = [], [], 0

    def put(self, array):
        data = array.tobytes()
        data += b"\0" * (-len(data) % 4)
        self.chunks.append(data)
        start = self.offset
        self.offset += len(data)
        return start

    def add_mesh(self, name, v, f, crease=CREASE, source=None):
        v, f = tidy(v, f)
        e = feature_edges(v, f, crease)
        low, high = v.min(axis=0), v.max(axis=0)
        span = np.maximum(high-low, 1e-9)
        q = np.round((v-low)/span*65535).astype(np.uint16)
        wide = len(v) > 65535
        index = np.uint32 if wide else np.uint16
        self.meshes.append({"name": name, "low": low.round(6).tolist(), "span": span.round(6).tolist(), "vertices": len(v),
                            "wide": wide, "v": self.put(q), "faces": len(f), "f": self.put(f.astype(index)),
                            "edges": len(e), "e": self.put(e.astype(index))})
        print(f"{name:34s} {source or len(f):>7} -> {len(f):6d} faces, {len(v):6d} vertices, {len(e):6d} edges")
        return len(self.meshes)-1

    def bytes(self):
        return b"".join(self.chunks)
