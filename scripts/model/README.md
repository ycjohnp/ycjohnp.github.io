# The 3D models on the project pages

All three packs share one format, written by `meshpack.py` and read in the browser by `src/scripts/line-stage.ts`:
a JSON manifest, and a binary file of 16-bit vertex positions, triangles, and the feature edges that are
drawn as lines (edges sharper than 38°).

## Tether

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

## The module on the modular robots page

`public/models/module.json` and `module.bin` hold one robot module for the exploded view in
`src/components/ModuleExploded.astro` (code in `src/scripts/module-exploded.ts`). They come straight from the
module's STEP export. The view has two modes, pulled apart and with the motors running. It needs a Python with numpy, vtk and OCP (cadquery brings OCP; miniforge here).

```bash
cd scripts/model
python pack_module.py "$HOME/Downloads/Interactive 3D Model of Module.step" ../../public/models
```

What the script does:

- **Reads the assembly** with its part names (they're Chinese in the STEP file) and tessellates each distinct
  part once. Parts that repeat, like the four gearmotors, share a mesh.
- **Sorts every part** into one of nine groups, gives it an English label (using the names in the ISEF paper),
  and says how far and which way it moves when the module is fully apart. That's all in `classify` and the two tables above it (`SIDE`,
  `BOTTOM`): each wheel's stack slides out along its axle, the top plate lifts, the battery and the board
  slide out sideways. A part with a name the rules don't know stops the script, so a changed CAD file can't
  be packed half-sorted.
- **Turns it right way up.** The CAD has the module upside down; what's written out stands on its base plate
  with the top face up, as in the figures in the ISEF paper.
- **Says what turns with what**, for the "Run the motors" view: `BODIES` and `body_of` put each part in the
  yoke (base plate, side plates, axles, motors), the center frame, the top face, a wheel, a side bevel gear or
  a motor's small gear, and the script works out each body's axis from the parts. STEP files have no joints,
  so this follows the paper's cross-section of the side axle. `TEETH` holds the tooth counts.
- **Slims** any part over 6,000 triangles to 6,000, and merges the 21 components on the circuit board into
  one mesh of 12,000. The last lines it prints list what was cut.

The files are about 1.1 MB and 15 KB. The notes shown under the stage for each group are in
`ModuleExploded.astro`, keyed by the group names in `GROUPS`.

## Cove, for the intro on the Tether page

`public/models/cove.json` and `cove.bin` hold the Cove arm for the animation that opens the Tether page
(`src/components/TetherIntro.astro`, code in `src/scripts/tether-intro.ts`), where Cove is taken apart and
rebuilt as Tether. They come from the arm's Onshape URDF export (a folder with `urdf/` and `meshes/`). It
needs a Python with numpy and vtk.

```bash
cd scripts/model
python pack_cove.py ~/Downloads/mvp_assembly ../../public/models
```

What the script does:

- **Cuts every mesh down** to the budget in `BUDGET`. The export is 97 MB, most of it inside the actuators; the
  pack is about 630 KB. The 5 mm screws on the small actuators aren't in `BUDGET`, so they're left out.
- **Keeps the link tree** with its seven joints, numbered base to tip, and drops links with nothing to draw.
- **Groups each actuator.** An actuator is several links fastened together; each gets `motor`, 0 to 6 from the
  base. The script stops unless it finds seven joints and seven actuators.
- **Sorts the rest** by `kind`: the base plate and pedestal, the brackets, the end effector.

The intro pairs Cove's parts with Tether's by name (`TETHER_MOTORS` and `BRACKETS` in `tether-intro.ts`). The
seven actuators and six brackets are the same CAD in both robots, with the same mesh frame, which is what lets
a part fly from its place in one to its place in the other. If either model's link names change, update
those two lists.
