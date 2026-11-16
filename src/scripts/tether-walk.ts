// The 3D viewer on the Tether page (src/components/TetherWalk.astro). It draws the arm from its URDF and CAD
// meshes, standing on the showcase set, and replays a walk recorded from the team's MuJoCo simulator. The
// visitor can orbit, scrub through the six steps, pose the arm by dragging it or with the joint sliders, and
// turn on a ring that shows how far the free end can step.
//
// Everything comes from two files made by scripts/model/ (see the README there):
//   tether.json  the link tree, the set, the steps, and where each mesh sits in the binary file
//   tether.bin   vertices, triangles and feature edges for every mesh, then the walk as 14 numbers a frame:
//                base position (3), base rotation (x y z w), and the seven joint angles
// The stage itself (camera, theme, drawing) is src/scripts/line-stage.ts.
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Quaternion,
  RingGeometry,
  Vector2,
  Vector3,
} from 'three';
import { createStage, type PackedMesh, type Pose, type Tone } from './line-stage';

interface Manifest {
  links: (Pose & { name: string; parent: number; joint: number; axis?: number[]; visuals: (Pose & { mesh: number; tone: string })[] })[];
  joints: string[];
  span: number[];
  tools: number[];
  docked: [number[], number[]][];
  dock: { mesh: number; seat: number; height: number };
  ports: (Pose & { id: string })[];
  props: (Pose & { id: string; tone: string; dressing: boolean; mesh?: number; kind?: string; size?: number[] })[];
  meshes: PackedMesh[];
  walk: {
    rate: number;
    frames: number;
    stride: number;
    data: number;
    duration: number;
    latches: [number, number, number][];
    steps: { port: number; from: number; end: number; start: number; stop: number; across: number; up: number }[];
  };
}

const SPEEDS = [1, 2, 4];
// How long the last frame holds before the walk starts over, in seconds.
const HOLD = 1.6;
// For the part of the arm under the pointer: no part. (-1 is taken: it's the middle of the arm, which no joint drives.)
const NONE = -2;

// How far the free end can step between two upward-facing ports, from the reach study in the tethersim repo
// (docs/SHOWCASE.md): [rise of the target port, nearest, farthest], in meters between port centers. Found by
// planning each step with collision checks. Stepping down, the study only gives the farthest distance, so
// the nearest is taken to be the same as on the level. Nothing is known past the ends of the table, so a
// port higher or lower than that counts as out of reach.
const REACH: [number, number, number][] = [
  [-0.55, 0.1, 0.6],
  [-0.44, 0.1, 0.72],
  [-0.2, 0.1, 0.82],
  [-0.09, 0.1, 0.84],
  [0, 0.1, 0.84],
  [0.09, 0.12, 0.82],
  [0.2, 0.12, 0.8],
  [0.3, 0.12, 0.76],
  [0.44, 0.12, 0.68],
  [0.55, 0.22, 0.52],
];
const LEVEL = REACH.find((r) => r[0] === 0)!;

/** Whether a port `across` meters away and `rise` meters up can be stepped to. */
function reachable(across: number, rise: number) {
  if (rise < REACH[0][0] - 1e-6 || rise > REACH[REACH.length - 1][0] + 1e-6) return false;
  const i = Math.max(1, REACH.findIndex((r) => r[0] >= rise - 1e-6));
  const [r0, near0, far0] = REACH[i - 1];
  const [r1, near1, far1] = REACH[i];
  const a = Math.min(1, Math.max(0, (rise - r0) / (r1 - r0)));
  return across >= near0 + (near1 - near0) * a - 1e-6 && across <= far0 + (far1 - far0) * a + 1e-6;
}

export async function mount(root: HTMLElement) {
  const src = root.dataset.src!;
  const [data, bin] = await Promise.all([
    fetch(`${src}.json`).then((r) => r.json() as Promise<Manifest>),
    fetch(`${src}.bin`).then((r) => r.arrayBuffer()),
  ]);

  // Aim at the middle of the ports, a little above the floor. The frame has to show the ports plus the floor
  // discs around them, and the tables with the arm standing on top.
  const middle = new Vector3();
  for (const p of data.ports) middle.add(new Vector3(p.pos[0], 0, -p.pos[1]));
  middle.divideScalar(data.ports.length).setY(0.3);
  const base = new Group();
  const s = createStage(root, {
    home: { azimuth: -0.42, elevation: 0.36, zoom: 1 },
    middle,
    wide: Math.max(...data.ports.map((p) => Math.hypot(p.pos[0] - middle.x, -p.pos[1] - middle.z))) + 0.38,
    tall: 0.8,
    // A close view follows the arm as it walks.
    follow: (out) => base.getWorldPosition(out),
  });
  if (!s) return;
  const { stage, world } = s;
  const shapes = s.unpack(data.meshes, bin);

  // --- the set -----------------------------------------------------------------------------------------
  for (const p of data.props) {
    const tone = p.tone as Tone;
    if (p.mesh !== undefined) {
      world.add(s.part(shapes[p.mesh], tone, p, p.dressing ? s.faint : s.line));
      continue;
    }
    const [x, y, z] = p.size!;
    // MuJoCo cylinders run along Z; three.js ones along Y.
    const shape = p.kind === 'cylinder' ? new CylinderGeometry(x / 2, x / 2, z, 64).rotateX(Math.PI / 2) : new BoxGeometry(x, y, z);
    const body = new Mesh(shape, s.solid[tone]);
    body.position.fromArray(p.pos);
    body.quaternion.fromArray(p.quat);
    body.add(new LineSegments(new EdgesGeometry(shape, 30), s.line));
    world.add(body);
  }

  // Ports are the one place the accent color goes: full while an end is latched in one, and half while the
  // reach ring is on and the free end could step to it.
  const ports = data.ports.map((p) => {
    const holder = new Group();
    holder.position.fromArray(p.pos);
    holder.quaternion.fromArray(p.quat);
    const ring = s.part(shapes[data.dock.mesh], 'frame', { pos: [0, 0, data.dock.seat], quat: [0, 0, 0, 1] });
    const material = new MeshLambertMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    ring.material = material;
    holder.add(ring);
    world.add(holder);
    holder.updateMatrix();
    return { mount: holder.matrix.clone(), material, at: new Vector3().fromArray(p.pos) };
  });
  const portFree = new Color();
  const portNear = new Color();
  const portHeld = new Color();

  // --- the arm -----------------------------------------------------------------------------------------
  world.add(base);
  const links: Group[] = [];
  const rest: Quaternion[] = [];
  const axes: (Vector3 | null)[] = [];
  // Which joint moves each link: its own, or the nearest one up the tree. -1 for the middle of the arm.
  const driver: number[] = [];
  const skins: { body: Mesh; lines: LineSegments | null; tone: Tone; joint: number }[] = [];
  data.links.forEach((l, i) => {
    const link = new Group();
    link.position.fromArray(l.pos);
    link.quaternion.fromArray(l.quat);
    rest.push(link.quaternion.clone());
    axes.push(l.axis ? new Vector3().fromArray(l.axis).normalize() : null);
    driver.push(l.joint >= 0 ? l.joint : l.parent < 0 ? -1 : driver[l.parent]);
    (l.parent < 0 ? base : links[l.parent]).add(link);
    links.push(link);
    for (const v of l.visuals) {
      const body = s.part(shapes[v.mesh], v.tone as Tone, v);
      body.userData.link = i;
      link.add(body);
      skins.push({ body, lines: (body.children[0] as LineSegments) ?? null, tone: v.tone as Tone, joint: driver[i] });
    }
  });
  const jointed = data.links.map((l, i) => ({ joint: l.joint, i })).filter((l) => l.joint >= 0);
  const turn = new Quaternion();

  function bend(q: ArrayLike<number>) {
    for (const { joint, i } of jointed) links[i].quaternion.copy(rest[i]).multiply(turn.setFromAxisAngle(axes[i]!, q[joint]));
  }

  // Where a port's mounting frame sits in each end's link while that end is latched.
  const seat = data.docked.map(([pos, quat]) => new Matrix4().compose(new Vector3().fromArray(pos), new Quaternion().fromArray(quat), new Vector3(1, 1, 1)).invert());
  const m1 = new Matrix4();
  const m2 = new Matrix4();
  const unit = new Vector3();

  /** Stand the arm on `port` by its end `end`, with the joints at `q`. */
  function stand(q: ArrayLike<number>, end: number, port: number) {
    bend(q);
    base.position.set(0, 0, 0);
    base.quaternion.identity();
    base.updateMatrixWorld(true);
    const tool = links[data.tools[end]];
    // tool in base = inverse(base in world) x tool in world; base in the set = port x seat x inverse(tool in base).
    m1.copy(base.matrixWorld).invert().multiply(tool.matrixWorld);
    m2.copy(ports[port].mount).multiply(seat[end]).multiply(m1.invert());
    m2.decompose(base.position, base.quaternion, unit);
  }

  // --- the recording -----------------------------------------------------------------------------------
  const { rate, frames, stride, duration, steps } = data.walk;
  const track = new Float32Array(bin, data.walk.data, frames * stride);
  const q = new Float64Array(7);
  const qa = new Quaternion();
  const qb = new Quaternion();

  function replay(t: number) {
    const f = Math.min(Math.max(t, 0) * rate, frames - 1);
    const i = Math.min(Math.floor(f), frames - 2);
    const a = f - i;
    const o = i * stride;
    const n = o + stride;
    base.position.set(
      track[o] + (track[n] - track[o]) * a,
      track[o + 1] + (track[n + 1] - track[o + 1]) * a,
      track[o + 2] + (track[n + 2] - track[o + 2]) * a,
    );
    qa.fromArray(track, o + 3);
    qb.fromArray(track, n + 3);
    base.quaternion.copy(qa).slerp(qb, a);
    for (let j = 0; j < 7; j++) q[j] = track[o + 7 + j] + (track[n + 7 + j] - track[o + 7 + j]) * a;
    bend(q);
  }

  /** The port each end is latched in at time t, or -1. */
  function latchesAt(t: number) {
    const held = [-1, -1];
    for (const [time, end, port] of data.walk.latches) if (time <= t) held[end] = port;
    return held;
  }

  const stepAt = (t: number) => Math.max(0, steps.findLastIndex((step) => step.start <= t));

  /** The end the arm is standing on at time t: the one that isn't the end this step moves. */
  function stanceAt(t: number) {
    const held = latchesAt(t);
    const still = 1 - steps[stepAt(t)].end;
    const end = held[still] >= 0 ? still : 1 - still;
    return { end, port: held[end] };
  }

  // --- the reach ring ----------------------------------------------------------------------------------
  // A flat ring around the port the arm stands on, from the nearest to the farthest it can step on the level.
  // It lies at the height of the tops of the port rings, which is where the next port would be.
  const reach = new Group();
  const wash = new MeshBasicMaterial({ transparent: true, opacity: 0.1, side: DoubleSide, depthWrite: false });
  const rim = new LineBasicMaterial({ transparent: true, opacity: 0.85 });
  reach.add(new Mesh(new RingGeometry(LEVEL[1], LEVEL[2], 128), wash));
  for (const radius of [LEVEL[1], LEVEL[2]]) {
    const circle = new BufferGeometry().setFromPoints(
      Array.from({ length: 128 }, (_, i) => new Vector3(radius * Math.cos((i / 128) * 2 * Math.PI), radius * Math.sin((i / 128) * 2 * Math.PI), 0)),
    );
    reach.add(new LineLoop(circle, rim));
  }
  reach.visible = false;
  world.add(reach);

  s.onPaint(() => {
    portFree.copy(s.colors.bg).lerp(s.colors.accent, 0.3);
    portNear.copy(s.colors.bg).lerp(s.colors.accent, 0.62);
    portHeld.copy(s.colors.accent);
    wash.color.copy(s.colors.accent);
    rim.color.copy(s.colors.accent);
    shown = '';
  });

  // --- state -------------------------------------------------------------------------------------------
  let time = 0;
  let playing = false;
  let speed = 2;
  let held = 0; // seconds spent on the last frame
  let manual: { end: number; port: number } | null = null;
  let hovered = NONE;
  let shown = ''; // which ports are colored how, so they're only recolored when that changes
  let within = 0; // ports in reach, for the note under the stage

  s.onTick((dt) => {
    if (!playing) return false;
    if (time >= duration) {
      held += dt;
      if (held > HOLD) {
        time = 0;
        held = 0;
      }
    } else {
      time = Math.min(duration, time + dt * speed);
    }
    return true;
  });

  s.beforeDraw(() => {
    if (manual) stand(q, manual.end, manual.port);
    else replay(time);
    const now = manual ? (manual.end === 0 ? [manual.port, -1] : [-1, manual.port]) : latchesAt(time);
    const standing = manual ? manual.port : stanceAt(time).port;
    const key = `${now}|${reach.visible ? standing : ''}`;
    if (key === shown) return;
    shown = key;
    const from = ports[standing].at;
    if (reach.visible) reach.position.set(from.x, from.y, from.z + data.dock.height + 0.002);
    within = 0;
    ports.forEach((p, i) => {
      const near = reach.visible && !now.includes(i) && reachable(Math.hypot(p.at.x - from.x, p.at.y - from.y), p.at.z - from.z);
      if (near) within++;
      p.material.color.copy(now.includes(i) ? portHeld : near ? portNear : portFree);
    });
  });

  // --- controls under the stage ------------------------------------------------------------------------
  const toggle = root.querySelector<HTMLButtonElement>('.toggle')!;
  const bar = root.querySelector<HTMLElement>('.steps')!;
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('.step')];
  const fills = tabs.map((t) => t.querySelector<HTMLElement>('.fill')!);
  const notes = [...root.querySelectorAll<HTMLElement>('.note')];
  const posing = root.querySelector<HTMLElement>('.posing')!;
  const faster = root.querySelector<HTMLButtonElement>('.speed')!;
  const sliders = [...root.querySelectorAll<HTMLInputElement>('.joint input')];
  const readouts = [...root.querySelectorAll<HTMLElement>('.joint output')];
  const drawer = root.querySelector<HTMLDetailsElement>('.joints')!;
  const ring = root.querySelector<HTMLButtonElement>('.ring')!;
  const reachNote = root.querySelector<HTMLElement>('.reach')!;
  const reachCount = reachNote.querySelector<HTMLElement>('.count')!;
  let shownStep = -1;
  let shownPosing: boolean | null = null;
  let shownWithin = -1;

  const degrees = (rad: number) => Math.round((((rad * 180) / Math.PI + 540) % 360 + 360) % 360 - 180);

  s.afterDraw(() => {
    const step = stepAt(time);
    steps.forEach((each, i) => {
      const done = i < step ? 1 : i > step ? 0 : Math.min(1, Math.max(0, (time - each.start) / (each.stop - each.start)));
      fills[i].style.transform = `scaleX(${done.toFixed(4)})`;
    });
    if (step !== shownStep || !!manual !== shownPosing) {
      shownStep = step;
      shownPosing = !!manual;
      tabs.forEach((t, i) => t.classList.toggle('on', i === step));
      notes.forEach((n, i) => (n.hidden = !!manual || i !== step));
      posing.hidden = !manual;
      if (manual) posing.querySelector('.which')!.textContent = 'AB'[manual.end];
    }
    if (reach.visible && within !== shownWithin) {
      shownWithin = within;
      reachCount.textContent = within === 1 ? '1 other port is' : `${within} other ports are`;
    }
    if (drawer.open) {
      data.span.forEach((joint, k) => {
        const value = degrees(q[joint]);
        if (document.activeElement !== sliders[k]) sliders[k].value = String(value);
        readouts[k].textContent = `${value}°`;
      });
    }
  });

  function setPlaying(on: boolean) {
    playing = on;
    root.toggleAttribute('data-playing', on);
    toggle.setAttribute('aria-label', on ? 'Pause the walk' : 'Play the walk');
    s.wake();
  }

  /** Back to the recording at time t (leaving any pose the visitor made). */
  function seek(t: number) {
    manual = null;
    time = Math.min(Math.max(t, 0), duration);
    held = 0;
    s.invalidate();
  }

  /** Stop the recording and let the visitor move joints, standing on whichever end is latched now. */
  function pose() {
    if (manual) return;
    replay(time);
    setPlaying(false);
    manual = stanceAt(time);
  }

  toggle.addEventListener('click', () => {
    if (!playing && (manual || time >= duration)) seek(manual ? time : 0);
    setPlaying(!playing);
  });

  faster.addEventListener('click', () => {
    speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    faster.textContent = `${speed}×`;
    faster.setAttribute('aria-label', `Playback speed: ${speed} times. Change speed`);
  });

  ring.addEventListener('click', () => {
    reach.visible = !reach.visible;
    ring.setAttribute('aria-pressed', String(reach.visible));
    ring.textContent = reach.visible ? 'Hide reach' : 'Show reach';
    reachNote.hidden = !reach.visible;
    shown = '';
    s.invalidate();
  });

  // Drag along the row of steps to scrub. Each step is the same width whatever its length.
  function scrub(e: PointerEvent) {
    const x = e.clientX;
    let i = tabs.findIndex((t) => x < t.getBoundingClientRect().right);
    if (i < 0) i = tabs.length - 1;
    const box = tabs[i].getBoundingClientRect();
    const part = Math.min(1, Math.max(0, (x - box.left) / box.width));
    seek(steps[i].start + part * (steps[i].stop - steps[i].start));
  }
  let resume = false;
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    bar.setPointerCapture(e.pointerId);
    resume = playing;
    setPlaying(false);
    scrub(e);
  });
  bar.addEventListener('pointermove', (e) => bar.hasPointerCapture(e.pointerId) && scrub(e));
  bar.addEventListener('pointerup', (e) => {
    if (!bar.hasPointerCapture(e.pointerId)) return;
    bar.releasePointerCapture(e.pointerId);
    if (resume) setPlaying(true);
  });
  // From the keyboard: Enter on a step plays it from its start, and the arrow keys nudge the time.
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', (e) => {
      if (e.detail !== 0) return;
      seek(steps[i].start);
      setPlaying(true);
    });
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      setPlaying(false);
      seek(time + (e.key === 'ArrowRight' ? 1 : -1));
    });
  });

  sliders.forEach((slider, k) =>
    slider.addEventListener('input', () => {
      pose();
      q[data.span[k]] = (Number(slider.value) * Math.PI) / 180;
      s.invalidate();
    }),
  );
  drawer.addEventListener('toggle', s.invalidate);

  // --- pointing at the stage ---------------------------------------------------------------------------
  const bodies = skins.map((skin) => skin.body);

  /** The part of the arm under the pointer, if any. */
  function pick(e: PointerEvent) {
    const hit = s.ray(e).intersectObjects(bodies, false)[0];
    if (!hit) return null;
    const link = hit.object.userData.link as number;
    return { link, joint: driver[link], at: links[link].worldToLocal(hit.point.clone()) };
  }

  function highlight(joint: number) {
    if (joint === hovered) return;
    hovered = joint;
    for (const skin of skins) {
      const on = joint !== NONE && skin.joint === joint;
      skin.body.material = on ? s.lit[skin.tone] : s.solid[skin.tone];
      if (skin.lines) skin.lines.material = on ? s.litLine : s.line;
    }
    stage.classList.toggle('over-arm', joint !== NONE);
    s.invalidate();
  }

  // Where a point fixed to a link lands on the stage, in pixels.
  const spot = new Vector3();
  function onStage(link: number, at: Vector3, out: Vector2) {
    links[link].updateWorldMatrix(true, false);
    return s.project(spot.copy(at).applyMatrix4(links[link].matrixWorld), out);
  }

  let grab: { link: number; joint: number; at: Vector3 } | null = null;
  const before = new Vector2();
  const after = new Vector2();
  // For dragging the arm: how far a point on it moves across and down the screen per radian of each joint.
  const across = new Float64Array(7);
  const down = new Float64Array(7);
  const DAMPING = 60 * 60;

  s.pointer.press = (e) => {
    grab = pick(e);
    if (!grab) return false;
    pose();
    highlight(grab.joint);
    return true;
  };

  s.pointer.hover = (e) => highlight((e && pick(e)?.joint) ?? NONE);

  s.pointer.drag = (dx, dy) => {
    if (!grab || !manual) return;
    // Pull the grabbed point toward the pointer with every joint at once. Nudge each joint in turn to see
    // which way, and how far, it carries the point across the screen (two numbers per joint), then take
    // the smallest set of turns that adds up to the pointer's movement. The damping keeps it calm where
    // the arm is stretched out and no small turn would do. Joints beyond the grabbed part don't move it,
    // so they stay put, and a part on the standing side of every joint can't be pulled at all.
    const probe = 0.01;
    onStage(grab.link, grab.at, before);
    for (let j = 0; j < 7; j++) {
      q[j] += probe;
      stand(q, manual.end, manual.port);
      onStage(grab.link, grab.at, after).sub(before).divideScalar(probe);
      q[j] -= probe;
      across[j] = after.x;
      down[j] = after.y;
    }
    let xx = DAMPING;
    let yy = DAMPING;
    let xy = 0;
    for (let j = 0; j < 7; j++) {
      xx += across[j] * across[j];
      yy += down[j] * down[j];
      xy += across[j] * down[j];
    }
    const det = xx * yy - xy * xy;
    const u = (yy * dx - xy * dy) / det;
    const v = (xx * dy - xy * dx) / det;
    for (let j = 0; j < 7; j++) q[j] += Math.max(-0.25, Math.min(0.25, across[j] * u + down[j] * v));
    s.invalidate();
  };

  s.pointer.release = () => (grab = null);

  s.pointer.key = (e) => {
    if (e.key !== ' ') return false;
    toggle.click();
    return true;
  };

  s.start();
  // It plays on its own unless the visitor has asked their system for less motion.
  setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
}
