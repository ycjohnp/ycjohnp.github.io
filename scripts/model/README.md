# The 3D model on the Tether page

`public/models/tether.json` and `tether.bin` hold the arm, the showcase set and a recorded walk for the
viewer in `src/components/TetherWalk.astro` (code in `src/scripts/tether-walk.ts`). Re-make them when the
arm's URDF, the set or the route changes in the `tethersim` repo. Two steps, because the simulator and the
mesh tools live in different Pythons.

```bash
# 1. In the tethersim checkout, with its own venv: build the showcase scene, walk the route in MuJoCo and
#    record it at 30 frames a second. Nothing in the tethersim repo is written; the asset store goes in /tmp/walk.
cd ~/tethersim
.venv/bin/python ~/website/scripts/model/record.py /tmp/walk

# 2. With a Python that has numpy and vtk (miniforge here): slim the heavy meshes, find the edges to draw
#    as lines, and pack everything.
unzip -o ~/tethersim/terra_arm_description.zip -d /tmp/arm
python scripts/model/pack.py /tmp/arm/terra_arm_description /tmp/walk public/models
```

`pack.py` ends by running forward kinematics on the packed link tree and comparing every link's position
with MuJoCo's at the end of each step. It should print an error around 1e-15 m.

What gets packed:

- **Meshes.** The STLs from the description, welded and stored as 16-bit positions. The end effector is cut
  from 554k triangles to 30k, and two brackets to 9k (`BUDGET`); the rest ship as exported. Edges sharper
  than 38° are kept as line segments, which is what gives the drawing its outlines.
- **The link tree** from `arm.urdf`: parent, joint origin, axis, and which mesh each link shows.
- **The set**: ports, tables and floor discs as primitives, the paper and petal dressing as meshes.
- **The walk**: base pose and seven joint angles at 15 frames a second (the viewer interpolates), the time
  each end latches and lets go, and the six steps with their distances.

The file sizes are about 1.2 MB and 25 KB.
