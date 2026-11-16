"""Walk the showcase route in physics and record what a browser needs to replay it.
Run from the tethersim checkout with its own Python:  .venv/bin/python record.py <record dir>
Writes walk.json and one .npz per dressing mesh, for pack.py. See README.md."""
import json, sys
from pathlib import Path
import numpy as np, mujoco, trimesh
from tethersim.assets import AssetStore
from tethersim.engine import World
from tethersim.planning import plan_step
from tethersim.robot import RobotDescription
from tethersim import showcase

out = Path(sys.argv[1]); out.mkdir(exist_ok=True)
store = AssetStore(out / "store")
robot = RobotDescription(store)
scene = showcase.build(robot, name="showcase")
world = World(robot, scene)
m, d = world.model, world.data
dt = scene.timestep
every = max(1, round(1/(30*dt)))
ports = list(world.port_bodies)
frames, steps = [], []

def snap():
    a = world.base_q
    frames.append([float(d.time), *d.qpos[a:a+7].tolist(), *d.qpos[world.qadr].tolist(),
                   *[ports.index(world.docked[t]) if t in world.docked else -1 for t in robot.tools]])

# FK check points: world pose of every robot body at a few frames.
checks = []
def check():
    checks.append({"frame": len(frames)-1, "bodies": {n: [*d.xpos[mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, n)].tolist(),
                   *d.xquat[mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, n)].tolist()] for n in robot.links}})

snap(); check()
for port in scene.route:
    plan = plan_step(world, port)
    first = len(frames)
    world.execute(plan["id"])
    peak = 0.0
    while world.authority == "trajectory" and world.fault is None:
        world._step()
        peak = max(peak, float(np.abs(d.ctrl).max()))
        if world.tick % every == 0:
            snap()
    if world.fault:
        raise RuntimeError(world.fault)
    snap(); check()
    a, b = world.port_bodies[plan["stance"][1]], world.port_bodies[port]
    off = d.xpos[b]-d.xpos[a]
    steps.append({"port": port, "tool": plan["tool"], "stance": plan["stance"][1], "first": first, "last": len(frames)-1,
                  "across": float(np.linalg.norm(off[:2])), "up": float(off[2]), "duration": float(plan["times"][-1]), "peak": peak,
                  "seat_mm": 1000*world.seat_error(d, plan["tool"], port)[0]})
    print(steps[-1])

entities = []
for e in scene.entities:
    item = {"id": e.id, "kind": e.kind, "pos": list(e.pose.position), "quat": list(e.pose.quaternion), "size": list(e.size),
            "color": list(e.color), "collision": e.collision}
    if e.kind == "mesh":
        mesh = trimesh.load(store.obj(e.asset), force="mesh", process=False)
        np.savez(out / f"prop_{e.id}.npz", v=np.asarray(mesh.vertices), f=np.asarray(mesh.faces))
    entities.append(item)

json.dump({"dt": dt, "every": every, "tools": robot.tools, "joints": world.joint_names, "ports": ports, "root": robot.root,
           "span": [mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_JOINT, j) for j in world.span],
           "dock": {"seat": robot.dock_seat, "height": robot.dock_height, "radius": robot.dock_radius,
                    "docked": {t: [*p.tolist(), *q.tolist()] for t in robot.tools for p, q in [robot.docked_pose(t)]},
                    "frame": {t: [*robot.docks[t][0].tolist(), *robot.docks[t][1].tolist()] for t in robot.tools}},
           "frames": frames, "steps": steps, "checks": checks, "entities": entities,
           "stance": {"tool": scene.stance.tool, "port": scene.stance.port, "joints": scene.stance.joints}}, open(out/"walk.json", "w"))
print(len(frames), "frames", d.time, "s")
world.close()
