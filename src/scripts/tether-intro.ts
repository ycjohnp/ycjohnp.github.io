// The opening of the Tether page (src/components/TetherIntro.astro): Cove, the arm Tether grew out of, comes
// apart and is rebuilt as Tether. The seven motors and six brackets are the same CAD in both robots, so they
// fly straight from their place in one to their place in the other; everything else leaves or arrives.
//
// The whole thing is a function of one number, the time in seconds: `show(t)` puts every part where it is at
// that moment. Playing is just the clock advancing, and the row of beats under the stage scrubs by setting it.
//
// Two packs from scripts/model/ (see the README there):
//   cove.json / cove.bin      the arm's link tree and meshes, from its Onshape export (pack_cove.py)
//   tether.json / tether.bin  the same pack the walk viewer uses: the arm, the showcase set, the recorded walk
import {
  BoxGeometry,
  type BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  EdgesGeometry,
  Group,
  LineSegments,
  Matrix4,
  LineBasicMaterial,
  Mesh,
  MeshLambertMaterial,
  Plane,
  Quaternion,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { createStage, type PackedMesh, type Pose, type Shape, type Stage, type Tone } from './line-stage';

interface Link extends Pose {
  name: string;
  parent: number;
  joint: number;
  axis?: number[];
  visuals: (Pose & { mesh: number; tone: string })[];
  /** Cove only: which of the seven actuators this link is part of, base to tip, or -1. */
  motor?: number;
  kind?: string;
}

interface CoveData {
  links: Link[];
  meshes: PackedMesh[];
}

interface TetherData {
  links: Link[];
  tools: number[];
  docked: [number[], number[]][];
  dock: { mesh: number; seat: number; height: number };
  ports: (Pose & { id: string })[];
  props: (Pose & { id: string; tone: string; dressing: boolean; mesh?: number; kind?: string; size?: number[] })[];
  meshes: PackedMesh[];
  walk: { rate: number; frames: number; stride: number; data: number; latches: [number, number, number][] };
}

// --- the script ------------------------------------------------------------------------------------------
// When each beat starts, in seconds. The captions in TetherIntro.astro are in this order.
const BEATS = [0, 3.6, 6.3, 11.5, 14.3, 17.1, 20.3, 22, 25.6, 30];
const [, , STRIP, CUT, RADIO, BATTERY, JOIN, SPIN, WALK, BEYOND] = BEATS;
// The last beat: Tether goes from the table to a truss that has ports all along it, and walks there.
// `GAIT` is when it sets off, and each step takes `STEP` seconds; it ends as the third step lands.
const GAIT = BEYOND + 1.5;
const STEP = 2.1;
export const END = GAIT + 3 * STEP; // three steps: WALKED, further down
// Within the rebuild: when the motors and brackets start across, and when the rest of Tether starts arriving.
const FLY = STRIP + 0.7;
const BUILD = STRIP + 2.5;
// When the seven motors are counted off, one after the next, under the first caption.
const COUNT = 1.5;
// The moment the cable parts.
const SNAP = CUT + 1.25;

// Cove's joints, base to tip, at rest and at the far end of its slow sway.
const COVE_A = [0.5, -0.75, 0.2, -1.15, 0.1, -0.7, 0];
const COVE_B = [-0.25, -1.0, -0.3, -0.75, -0.4, -1.1, 0.8];
// Tether's joints laid out in a straight line, for the bench it's rebuilt on.
// Each half is rolled so its elbow motor faces the same way as the middle one, and end A's wrist is turned a
// quarter: in this pose one half can swing a full turn about the middle joint and pass the other without
// touching it (checked with bounding boxes every 5 degrees).
const LINE = [-1.1868, 0, -1.5708, -2.1889, 1.5446, -0.1377, 0.2164];
// Where that line floats: its middle, in meters (Z up).
const BENCH = new Vector3(-0.1, 0, 0.3);
// How far apart the modules sit once they're separated.
const GAP = 0.13;
// Where the showcase set goes, so the walk at the end happens in the middle of the frame.
const SET = new Vector3(0.82, 0.05, 0);
// The part of the recorded walk that's replayed: end A lands on the lily, then end B climbs onto the short table.
const WALK_SPAN = [0, 9.098];
const SET_PROPS = /^(short_top|short_leg|short_brace|floor_left_disc|floor_lily_disc)/;
const SET_PORTS = ['floor_left', 'floor_lily', 'short_front'];

// The truss at the end. Three square lattice beams meet at `NODE`: one along X, one up and down, one running
// away from the camera. Each bay is as long as Tether's stride, so a port sits at every cross-member.
const NODE = new Vector3(1.2, 0, 1.4);
const BEAM = 0.36; // across a beam, outside to outside
const BAR = 0.028; // across one of its bars
// The stretches of the recording a step is made from, as [seated, lifted] times in seconds. In the first, end
// 0 lowers straight into a floor port (played backward, it lifts out); in the second, end 1 backs out of one.
const LIFT = [
  [1.3, 0.45],
  [1.6, 2.55],
];
// Where each robot walks: how many bays from the node its first port is, the way it goes, and the way the
// face it's on points. `way` is the side its free end swings around, `late` how many steps behind the first
// robot it is.
const LANES: { bay: number; travel: [number, number, number]; normal: [number, number, number]; way: number; late: number }[] = [
  { bay: -5, travel: [1, 0, 0], normal: [0, 0, 1], way: 1, late: 0 }, // along the top
  { bay: -4, travel: [0, 0, 1], normal: [0, -1, 0], way: 1, late: 0.45 }, // up the mast
  { bay: -8, travel: [1, 0, 0], normal: [0, 0, -1], way: 1, late: 0.75 }, // hanging underneath, coming in from the left
];

// Tether's motors and brackets from end A to end B, by link name. Cove's go base to tip, and they pair off in order.
const TETHER_MOTORS = [
  'DM-J4340P-2EC_Motor_4',
  'DM-J10010L-2EC_Motor_3',
  'DM-J4340P-2EC_Motor_3',
  'DM-J10010L-2EC_Motor_1',
  'DM-J4340P-2EC_Motor_1',
  'DM-J10010L-2EC_Motor_2',
  'DM-J4340P-2EC_Motor_2',
];
const BRACKETS: [string, string][] = [
  ['part_1_1', 'BracketSmall_3'],
  ['part_1', 'BracketLarge_3'],
  ['part_1_8', 'BracketSmall_Adapter_1'],
  ['part_1_2', 'BracketLarge_Adapter_1'],
  ['part_1_19', 'BracketSmall_2'],
  ['part_1_3', 'BracketLarge_2'],
];

// The camera through the piece: direction, what it looks at (Z up), and the half width and height to fit.
// `right` and `up` slide the picture off center, as a share of the stage, to keep it clear of the captions
// along the bottom left; `right` only applies on a stage that's wider than it is tall.
const SHOTS: { t: number; az: number; el: number; at: [number, number, number]; wide: number; tall: number; right: number; up: number }[] = [
  { t: 0, az: -0.75, el: 0.3, at: [-0.14, 0.06, 0.24], wide: 0.46, tall: 0.43, right: 0.08, up: 0.07 },
  { t: STRIP, az: -0.3, el: 0.3, at: [-0.14, 0.06, 0.24], wide: 0.46, tall: 0.43, right: 0.08, up: 0.07 },
  { t: FLY + 1.6, az: -0.1, el: 0.32, at: [-0.1, 0, 0.24], wide: 0.7, tall: 0.36, right: 0, up: 0.1 },
  { t: CUT + 1, az: 0.12, el: 0.3, at: [-0.1, 0, 0.24], wide: 0.82, tall: 0.36, right: 0, up: 0.1 },
  { t: JOIN, az: 0.4, el: 0.3, at: [-0.1, 0, 0.24], wide: 0.82, tall: 0.36, right: 0, up: 0.1 },
  { t: SPIN - 0.5, az: 0.4, el: 0.3, at: [-0.1, 0, 0.24], wide: 0.76, tall: 0.36, right: 0, up: 0.1 },
  // Square on to the middle joint, and far enough back for one half to swing all the way around it.
  { t: SPIN + 0.6, az: 0.16, el: 0.2, at: [-0.1, 0, 0.3], wide: 0.74, tall: 0.76, right: 0.2, up: 0.03 },
  { t: WALK - 0.4, az: 0.1, el: 0.2, at: [-0.1, 0, 0.3], wide: 0.74, tall: 0.76, right: 0.2, up: 0.03 },
  { t: WALK + 0.2, az: 0.3, el: 0.3, at: [-0.1, 0, 0.26], wide: 0.74, tall: 0.6, right: 0.2, up: 0.05 },
  { t: WALK + 1.4, az: 0.2, el: 0.33, at: [0.06, 0.1, 0.4], wide: 0.9, tall: 0.78, right: 0.2, up: 0.05 },
  { t: BEYOND, az: 0, el: 0.33, at: [0.06, 0.1, 0.44], wide: 0.9, tall: 0.8, right: 0.2, up: 0.05 },
  // Back and up, to take in the truss and the three robots on it.
  { t: BEYOND + 1.7, az: 0.46, el: 0.2, at: [-0.75, 0.2, 0.3], wide: 3.0, tall: 2.05, right: 0, up: 0.04 },
  { t: END, az: 0.3, el: 0.2, at: [-0.65, 0.2, 0.3], wide: 2.9, tall: 2.0, right: 0, up: 0.04 },
];

// --- small helpers ---------------------------------------------------------------------------------------
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const ramp = (t: number, from: number, length: number) => clamp((t - from) / length);
const smooth = (x: number) => x * x * (3 - 2 * x);
const out3 = (x: number) => 1 - (1 - x) ** 3;
const in3 = (x: number) => x ** 3;
/** Eases out and overshoots a little before settling. */
const settle = (x: number) => 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2;
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

interface Part {
  body: Mesh;
  lines: LineSegments | null;
  tone: Tone;
  name: string;
  link: number;
  /** Its pose in its link, and the middle of its mesh, which is what it shrinks toward. */
  local: Matrix4;
  center: Vector3;
  /** Where the robot's pose puts it this frame. */
  home: Matrix4;
  /** Which way it leaves or arrives from, and its turn in the queue. */
  away: Vector3;
  order: number;
  lit: boolean;
  /** What it does in the piece: see `show`. */
  role: string;
  motor: number;
  module: number;
}

/** A robot as a tree of joints that is never drawn, and its parts, which are drawn wherever `show` puts them. */
function build(s: Stage, links: Link[], shapes: Shape[], into: Group) {
  const root = new Group();
  const groups: Group[] = [];
  const rest: Quaternion[] = [];
  const axes: (Vector3 | null)[] = [];
  const parts: Part[] = [];
  const zero = { pos: [0, 0, 0], quat: [0, 0, 0, 1] };
  links.forEach((l, i) => {
    const link = new Group();
    link.position.fromArray(l.pos);
    link.quaternion.fromArray(l.quat);
    rest.push(link.quaternion.clone());
    axes.push(l.axis ? new Vector3().fromArray(l.axis).normalize() : null);
    (l.parent < 0 ? root : groups[l.parent]).add(link);
    groups.push(link);
    for (const v of l.visuals) {
      const shape = shapes[v.mesh];
      const body = s.part(shape, v.tone as Tone, zero);
      body.visible = false;
      into.add(body);
      shape.solid.computeBoundingBox();
      parts.push({
        body,
        lines: (body.children[0] as LineSegments) ?? null,
        tone: v.tone as Tone,
        name: l.name,
        link: i,
        local: new Matrix4().compose(new Vector3().fromArray(v.pos), new Quaternion().fromArray(v.quat), new Vector3(1, 1, 1)),
        center: shape.solid.boundingBox!.getCenter(new Vector3()),
        home: new Matrix4(),
        away: new Vector3(),
        order: 0,
        lit: false,
        role: '',
        motor: l.motor ?? -1,
        module: 0,
      });
    }
  });
  const turn = new Quaternion();

  /** Set the joints (and where the whole robot is), and work out where that puts every part. */
  function pose(q: ArrayLike<number>, at?: Vector3, facing?: Quaternion) {
    links.forEach((l, i) => l.joint >= 0 && groups[i].quaternion.copy(rest[i]).multiply(turn.setFromAxisAngle(axes[i]!, q[l.joint])));
    if (at) root.position.copy(at);
    if (facing) root.quaternion.copy(facing);
    root.updateMatrixWorld(true);
    for (const p of parts) p.home.multiplyMatrices(groups[p.link].matrixWorld, p.local);
  }

  const middle = (p: Part, out: Vector3) => out.copy(p.center).applyMatrix4(p.home);
  const named = (name: string) => parts.find((p) => p.name === name)!;
  const under = (link: number, name: string): boolean => link >= 0 && (links[link].name === name || under(links[link].parent, name));
  return { parts, pose, middle, named, under, links, groups };
}

export async function mount(root: HTMLElement) {
  const [cd, cbin, td, tbin] = await Promise.all([
    fetch(`${root.dataset.cove}.json`).then((r) => r.json() as Promise<CoveData>),
    fetch(`${root.dataset.cove}.bin`).then((r) => r.arrayBuffer()),
    fetch(`${root.dataset.tether}.json`).then((r) => r.json() as Promise<TetherData>),
    fetch(`${root.dataset.tether}.bin`).then((r) => r.arrayBuffer()),
  ]);

  const framing = { home: { azimuth: SHOTS[0].az, elevation: SHOTS[0].el, zoom: 1 }, middle: new Vector3(), wide: 1, tall: 1 };
  const s = createStage(root, framing);
  if (!s) return null;
  const { world } = s;
  const tetherShapes = s.unpack(td.meshes, tbin);
  const cove = build(s, cd.links, s.unpack(cd.meshes, cbin), world);
  const tether = build(s, td.links, tetherShapes, world);

  const v1 = new Vector3();
  const v2 = new Vector3();
  const v3 = new Vector3();
  const q1 = new Quaternion();
  const q2 = new Quaternion();
  const m1 = new Matrix4();
  const m2 = new Matrix4();
  const one = new Vector3(1, 1, 1);

  // The middle joint: where it is, and the axis it turns about, in whatever pose was set last.
  const hubLink = td.links.findIndex((l) => l.name === 'MiddleSpacer_1');
  const hubAt = new Vector3();
  const hubAxis = new Vector3();
  function hub(at: Vector3, axis: Vector3) {
    at.setFromMatrixPosition(tether.groups[hubLink].matrixWorld);
    axis.fromArray(td.links[hubLink].axis!).transformDirection(tether.groups[hubLink].matrixWorld);
  }
  const swingU = new Vector3();
  const swingV = new Vector3();
  let swingWay = 1;

  // --- Tether on the bench: a straight line along X, end A on the left ---------------------------------
  const benchAt = new Vector3();
  const benchFacing = new Quaternion();
  const along = new Vector3(-1, 0, 0); // from the middle toward end A, once it's on the bench
  {
    tether.pose(LINE, v1.set(0, 0, 0), q1.identity());
    const endA = tether.middle(tether.named('MingEE-male_2'), new Vector3());
    const endB = tether.middle(tether.named('MingEE-male_1'), new Vector3());
    const lie = new Quaternion().setFromUnitVectors(endA.clone().sub(endB).normalize(), along);
    // Rolled about its own length so the middle joint's axis points out of the picture, at the camera.
    tether.pose(LINE, v1, lie);
    hub(v2, v3);
    v3.addScaledVector(along, -v3.dot(along)).normalize();
    benchFacing.setFromUnitVectors(v3, new Vector3(0, -1, 0)).multiply(lie);
    benchAt.copy(BENCH).sub(endA.add(endB).multiplyScalar(0.5).applyQuaternion(benchFacing));

    // Which way the far half goes when the middle joint turns: `swingU` is where it points on the bench,
    // `swingV` the way it sets off. It should set off upward.
    const reach = (q: number[], out: Vector3) => {
      tether.pose(q, benchAt, benchFacing);
      hub(hubAt, hubAxis);
      return tether.middle(tether.named('MingEE-male_1'), out).sub(hubAt).addScaledVector(hubAxis, -out.dot(hubAxis)).normalize();
    };
    reach(LINE, swingU);
    reach(LINE.map((a, j) => (j === 3 ? a + 0.3 : a)), swingV);
    swingV.addScaledVector(swingU, -swingV.dot(swingU)).normalize();
    if (swingV.z < 0) {
      swingV.negate();
      swingWay = -1;
    }
    tether.pose(LINE, benchAt, benchFacing);
  }

  // --- who does what -----------------------------------------------------------------------------------
  // The parts that carry over: a Cove part (with whatever is fastened to it) and the Tether part it becomes.
  interface Unit {
    from: Part;
    riders: Part[];
    to: Part;
    motor: number;
    order: number;
    /** How far across it is, and where its frame is, this frame. */
    k: number;
    frame: Matrix4;
  }
  const units: Unit[] = [];
  TETHER_MOTORS.forEach((name, m) => {
    const mine = cove.parts.filter((p) => p.motor === m);
    const from = mine.find((p) => /^dm_(4340_3d|10020_3d00)/.test(p.name))!;
    units.push({ from, riders: mine.filter((p) => p !== from), to: tether.named(name), motor: m, order: m * 2, k: 0, frame: new Matrix4() });
  });
  BRACKETS.forEach(([a, b], i) => units.push({ from: cove.named(a), riders: [], to: tether.named(b), motor: -1, order: i * 2 + 1, k: 0, frame: new Matrix4() }));
  for (const u of units) for (const p of [u.from, ...u.riders, u.to]) p.role = 'carried';

  // Cove's other parts leave. The base drops; the rest go outward from the arm.
  cove.pose(COVE_A);
  const coveMiddle = new Vector3(-0.15, 0.08, 0.26);
  cove.parts.forEach((p, i) => {
    p.order = i;
    if (p.role) return;
    const base = cd.links[p.link].kind === 'base';
    p.role = base ? 'base' : 'loose';
    if (base) p.away.set(0, 0, -0.5);
    else cove.middle(p, p.away).sub(coveMiddle).setZ(p.away.z * 0.4 + 0.12).normalize().multiplyScalar(0.34);
  });

  // Tether's other parts arrive, from straight out to the side of the line (the ends from beyond it).
  tether.parts.forEach((p) => {
    p.module = tether.under(p.link, 'DM-J4340P-2EC_Motor_3') ? 1 : tether.under(p.link, 'MiddleSpacer_1') ? -1 : 0;
    if (p.role) return;
    p.role = /LiPo/.test(p.name) ? 'battery' : /ShortSide|MountCover/.test(p.name) ? 'lid' : 'frame';
    tether.middle(p, v1).sub(BENCH);
    p.order = v1.dot(along);
    if (/MingEE/.test(p.name)) p.away.copy(along).multiplyScalar(Math.sign(p.order) * 0.3);
    else p.away.copy(v1).addScaledVector(along, -p.order).setLength(0.26);
  });
  // A battery slides in through the side its lid closes, and the lids follow it.
  const batteries = tether.parts.filter((p) => p.role === 'battery');
  const lids = tether.parts.filter((p) => p.role === 'lid');
  for (const b of batteries) {
    const lid = lids.find((l) => l.module === b.module)!;
    tether.middle(lid, v1).sub(tether.middle(b, v2));
    b.away.copy(v1).addScaledVector(along, -v1.dot(along)).setLength(0.3);
  }
  for (const l of lids) {
    const b = batteries.find((each) => each.module === l.module)!;
    tether.middle(l, v1).sub(tether.middle(b, v2));
    l.away.copy(v1).addScaledVector(along, -v1.dot(along)).setLength(0.16);
  }
  const frames = tether.parts.filter((p) => p.role === 'frame').sort((a, b) => b.order - a.order);
  frames.forEach((p, i) => (p.order = i));
  batteries.sort((a, b) => b.order - a.order).forEach((p, i) => (p.order = i));
  lids.sort((a, b) => b.order - a.order).forEach((p, i) => (p.order = i));

  // --- the set, for the walk at the end ----------------------------------------------------------------
  const set = new Group();
  set.position.copy(SET);
  world.add(set);
  const props: { body: Mesh; order: number }[] = [];
  for (const p of td.props) {
    if (!SET_PROPS.test(p.id) || !p.size) continue;
    const [x, y, z] = p.size;
    const shape = p.kind === 'cylinder' ? new CylinderGeometry(x / 2, x / 2, z, 64).rotateX(Math.PI / 2) : new BoxGeometry(x, y, z);
    const body = new Mesh(shape, s.solid[p.tone as Tone]);
    body.position.fromArray(p.pos);
    body.quaternion.fromArray(p.quat);
    body.add(new LineSegments(new EdgesGeometry(shape, 30), s.line));
    set.add(body);
    props.push({ body, order: p.id.startsWith('floor') ? 0 : 1 });
  }
  const ports = SET_PORTS.map((id) => {
    const index = td.ports.findIndex((p) => p.id === id);
    const p = td.ports[index];
    const holder = new Group();
    holder.position.fromArray(p.pos);
    holder.quaternion.fromArray(p.quat);
    const ring = s.part(tetherShapes[td.dock.mesh], 'frame', { pos: [0, 0, td.dock.seat], quat: [0, 0, 0, 1] });
    const material = new MeshLambertMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    ring.material = material;
    holder.add(ring);
    set.add(holder);
    return { index, holder, material };
  });
  const portFree = new Color();

  // --- the recorded walk -------------------------------------------------------------------------------
  const { rate, frames: count, stride } = td.walk;
  const track = new Float32Array(tbin, td.walk.data, count * stride);
  const walkQ = new Float64Array(7);
  const walkAt = new Vector3();
  const walkFacing = new Quaternion();
  function replay(t: number) {
    const f = Math.min(Math.max(t, 0) * rate, count - 1);
    const i = Math.min(Math.floor(f), count - 2);
    const a = f - i;
    const o = i * stride;
    const n = o + stride;
    walkAt.set(track[o] + (track[n] - track[o]) * a, track[o + 1] + (track[n + 1] - track[o + 1]) * a, track[o + 2] + (track[n + 2] - track[o + 2]) * a).add(SET);
    walkFacing.fromArray(track, o + 3).slerp(q1.fromArray(track, n + 3), a);
    for (let j = 0; j < 7; j++) walkQ[j] = track[o + 7 + j] + (track[n + 7 + j] - track[o + 7 + j]) * a;
  }
  function latchedAt(t: number) {
    const held = [-1, -1];
    for (const [time, end, port] of td.walk.latches) if (time <= t) held[end] = port;
    return held;
  }

  // --- walking a line of ports -------------------------------------------------------------------------
  // The recording only covers the showcase set, but two of its moves are all a straight line of ports needs:
  // an end lifting straight out of a port, and lowering straight into one. In between, the wrist of the end
  // that's holding on turns half a turn, which carries the free end around to the next port. (Each wrist's
  // axis is its port's axis, so the free end stays level as it goes.) Every other step is the other end's.
  const seat = td.docked.map(([pos, quat]) => new Matrix4().compose(new Vector3().fromArray(pos), new Quaternion().fromArray(quat), one));
  const unseat = seat.map((m) => m.clone().invert());
  const wrist = td.tools.map((link) => td.links[link].joint);
  const origin = new Vector3();
  const level = new Quaternion();

  /** The joints `f` of the way through step `k`, and how far the free end is lifted (0 when it's seated). */
  function gait(k: number, f: number, way: number, out: Float64Array) {
    const free = k % 2; // the end that moves: 0 on even steps, 1 on odd ones
    const lift = smooth(ramp(f, 0, 0.3)) * (1 - smooth(ramp(f, 0.7, 0.3)));
    const [down, up] = LIFT[free];
    const time = (down + (up - down) * lift) * rate;
    const i = Math.min(Math.floor(time), count - 2);
    for (let j = 0; j < 7; j++) out[j] = track[i * stride + 7 + j] + (track[(i + 1) * stride + 7 + j] - track[i * stride + 7 + j]) * (time - i);
    // Half a turn for every step each wrist has finished, and part of one for the step under way.
    const turn = smooth(ramp(f, 0.14, 0.72));
    out[wrist[1]] += way * Math.PI * (Math.ceil(k / 2) + (free === 0 ? turn : 0));
    out[wrist[0]] += way * Math.PI * (Math.floor(k / 2) + (free === 1 ? turn : 0));
    return lift;
  }

  /** Pose a robot with its end `end` seated in the port at `port`. `other` gets where the other end's port would be. */
  function standOn(robot: ReturnType<typeof build>, q: ArrayLike<number>, end: number, port: Matrix4, other?: Matrix4) {
    robot.pose(q, origin, level);
    m2.copy(robot.groups[td.tools[end]].matrixWorld).invert().premultiply(unseat[end]).premultiply(port);
    m2.decompose(v1, q1, v3);
    robot.pose(q, v1, q1);
    other?.multiplyMatrices(robot.groups[td.tools[1 - end]].matrixWorld, seat[1 - end]);
  }

  // Where the ports of a line have to be for that walk, worked out by walking it once on a flat floor: port
  // k is the one step k stands on. The pattern repeats every two steps, a stride further on each step.
  const FIRST = -6;
  const WALKED = 3; // steps each robot takes
  const PORTS = 22;
  function line(way: number) {
    const q = new Float64Array(7);
    const found = new Map<number, Matrix4>([[0, new Matrix4()]]);
    const other = new Matrix4();
    gait(0, 0, way, q);
    standOn(tether, q, 1, found.get(0)!, other);
    found.set(-1, other.clone());
    // Every step that is actually walked is worked out directly, so each port is exactly where an end lands.
    for (let k = 0; k < WALKED; k++) {
      gait(k, 1, way, q);
      standOn(tether, q, 1 - (k % 2), found.get(k)!, other);
      found.set(k + 1, other.clone());
    }
    const step = new Vector3().setFromMatrixPosition(found.get(1)!).sub(new Vector3().setFromMatrixPosition(found.get(-1)!)).multiplyScalar(0.5);
    // The rest are only drawn. A port two along is the same port moved two strides and turned half a turn
    // about its own axis: each step turns the wrist that's holding on by that much.
    const about = new Matrix4().makeRotationZ(Math.PI);
    const along = (strides: number) => new Matrix4().makeTranslation(step.x * strides, step.y * strides, step.z * strides);
    const port = (k: number): Matrix4 => {
      if (!found.has(k)) found.set(k, k > 0 ? port(k - 2).clone().premultiply(along(2)).multiply(about) : port(k + 2).clone().premultiply(along(-2)).multiply(about));
      return found.get(k)!;
    };
    const ports: Matrix4[] = [];
    for (let k = FIRST; k < FIRST + PORTS; k++) ports.push(port(k));
    return { ports, step };
  }
  const lines = new Map<number, ReturnType<typeof line>>();
  for (const lane of LANES) if (!lines.has(lane.way)) lines.set(lane.way, line(lane.way));
  const BAY = lines.get(LANES[0].way)!.step.length();
  tether.pose(LINE, benchAt, benchFacing);

  // --- the truss ---------------------------------------------------------------------------------------
  // It appears from the node outward, by clipping everything outside a box that grows.
  const reveal = [new Vector3(1, 0, 0), new Vector3(-1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, -1, 0), new Vector3(0, 0, 1), new Vector3(0, 0, -1)].map(
    (normal) => new Plane(normal, 0),
  );
  s.renderer.localClippingEnabled = true;
  const offsetFace = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, clippingPlanes: reveal };
  const steel = new MeshLambertMaterial(offsetFace);
  const steelInk = new LineBasicMaterial({ transparent: true, opacity: 0.72, clippingPlanes: reveal });
  const portIdle = new MeshLambertMaterial(offsetFace);
  const portHeld = new MeshLambertMaterial(offsetFace);
  const beyond = new Group();
  beyond.visible = false;
  world.add(beyond);
  {
    const bars: BufferGeometry[] = [];
    const lay = new Matrix4();
    const from = new Vector3();
    const to = new Vector3();
    /** A square bar from one point to another. */
    const bar = (a: Vector3, b: Vector3, across = BAR) => {
      const length = a.distanceTo(b);
      q1.setFromUnitVectors(v1.set(1, 0, 0), v2.copy(b).sub(a).normalize());
      bars.push(new BoxGeometry(length, across, across).applyMatrix4(lay.compose(v3.copy(a).add(b).multiplyScalar(0.5), q1, one)));
    };
    const half = BEAM / 2 - BAR / 2;
    /** A lattice beam through the node along `axis`, from `back` bays behind it to `ahead` bays past it. */
    const beam = (axis: Vector3, back: number, ahead: number) => {
      const u = new Vector3(axis.y, axis.z, axis.x); // the other two axes
      const w = new Vector3().crossVectors(axis, u);
      const corner = (i: number, bay: number, out: Vector3) =>
        out.copy(NODE).addScaledVector(axis, bay * BAY).addScaledVector(u, half * (i === 0 || i === 3 ? 1 : -1)).addScaledVector(w, half * (i < 2 ? 1 : -1));
      for (let i = 0; i < 4; i++) bar(corner(i, back, from).clone(), corner(i, ahead, to).clone(), BAR * 1.25);
      for (let bay = back; bay <= ahead; bay++) {
        for (let i = 0; i < 4; i++) {
          bar(corner(i, bay, from).clone(), corner((i + 1) % 4, bay, to).clone());
          // One diagonal across each face of each bay, leaning the other way on the next bay.
          if (bay < ahead) bar(corner(i, bay + (bay & 1), from).clone(), corner((i + 1) % 4, bay + 1 - (bay & 1), to).clone(), BAR * 0.8);
        }
      }
    };
    beam(new Vector3(1, 0, 0), -14, 10);
    beam(new Vector3(0, 0, 1), -10, 12);
    beam(new Vector3(0, 1, 0), 0, 26);
    const lattice = mergeGeometries(bars)!;
    const body = new Mesh(lattice, steel);
    body.add(new LineSegments(new EdgesGeometry(lattice, 30), steelInk));
    body.frustumCulled = false;
    beyond.add(body);
  }

  // The robots on it: the one that came from the table, and two more, each on a line of ports of its own.
  const ZFLIP = new Vector3();
  const lanes = LANES.map((lane, n) => {
    const { ports, step } = lines.get(lane.way)!;
    // Turn the flat floor the line was worked out on to lie on this face, heading this way.
    const x = step.clone().normalize();
    const flat = new Matrix4().makeBasis(x, ZFLIP.set(0, 0, 1).cross(x).clone(), new Vector3(0, 0, 1)).invert();
    const travel = new Vector3().fromArray(lane.travel);
    const normal = new Vector3().fromArray(lane.normal);
    const first = NODE.clone().addScaledVector(v1.copy(travel).multiply(travel), lane.bay * BAY).addScaledVector(normal, BEAM / 2);
    const onto = new Matrix4().makeBasis(travel, normal.clone().cross(travel), normal).setPosition(first).multiply(flat);
    const robot = n === 0 ? tether : build(s, td.links, tetherShapes, world);
    const rings = ports.map((port) => {
      const holder = new Group();
      onto.clone().multiply(port).decompose(holder.position, holder.quaternion, holder.scale);
      const plate = new BoxGeometry(BEAM * 0.9, BEAM * 0.9, 0.012).translate(0, 0, -0.006);
      const base = new Mesh(plate, steel);
      base.add(new LineSegments(new EdgesGeometry(plate, 30), steelInk));
      const ring = new Mesh(tetherShapes[td.dock.mesh].solid, portIdle);
      ring.position.z = td.dock.seat;
      const edges = tetherShapes[td.dock.mesh].edges;
      if (edges) ring.add(new LineSegments(edges, steelInk));
      holder.add(base, ring);
      beyond.add(holder);
      holder.updateMatrix();
      return { ring, at: holder.matrix.clone() };
    });
    return { ...lane, robot, rings, q: new Float64Array(7) };
  });
  const laneAt = new Vector3();
  const laneFacing = new Quaternion();

  // --- the cable, the radio rings, the cut -------------------------------------------------------------
  const cableInk = new LineMaterial({ linewidth: 2.4, worldUnits: false });
  const cable = [0, 1, 2].map(() => {
    const line = new Line2(new LineGeometry(), cableInk);
    line.frustumCulled = false;
    line.visible = false;
    world.add(line);
    return line;
  });
  const CABLE_POINTS = 15; // two on the table, then each motor and the slack between them
  const knots = Array.from({ length: CABLE_POINTS }, () => new Vector3());
  const curve = new CatmullRomCurve3(knots, false, 'centripetal');
  const sampled: number[] = [];
  /** Draw one stretch of the cable, from `a` to `b` of its length (0 to 1). */
  function strand(line: Line2, a: number, b: number) {
    line.visible = b - a > 0.002;
    if (!line.visible) return;
    const n = Math.max(2, Math.ceil((b - a) * 150));
    sampled.length = 0;
    for (let i = 0; i <= n; i++) {
      curve.getPoint(a + ((b - a) * i) / n, v1);
      sampled.push(v1.x, v1.y, v1.z);
    }
    line.geometry.dispose();
    line.geometry = new LineGeometry();
    line.geometry.setPositions(sampled);
  }

  const circle: number[] = [];
  for (let i = 0; i <= 72; i++) circle.push(Math.cos((i / 72) * 2 * Math.PI), Math.sin((i / 72) * 2 * Math.PI), 0);
  const ringShape = new LineGeometry();
  ringShape.setPositions(circle);
  const RINGS = 3;
  const rings = [1, 0, -1].flatMap((module, m) =>
    Array.from({ length: RINGS }, (_, j) => {
      const material = new LineMaterial({ linewidth: 1.6, transparent: true, depthTest: false });
      const line = new Line2(ringShape, material);
      line.frustumCulled = false;
      line.visible = false;
      s.scene.add(line);
      return { module, late: m * 0.22 + j / RINGS, line, material };
    }),
  );
  // Short strokes that fly out from each place the cable parts.
  const burst: number[] = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * 2 * Math.PI + 0.3;
    burst.push(Math.cos(a) * 0.45, Math.sin(a) * 0.45, 0, Math.cos(a), Math.sin(a), 0);
  }
  const sparks = [0, 1].map(() => {
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(burst);
    const material = new LineMaterial({ linewidth: 2, transparent: true, depthTest: false });
    const line = new LineSegments2(geometry, material);
    line.frustumCulled = false;
    line.visible = false;
    s.scene.add(line);
    return { line, material };
  });

  // An arc around the middle joint that follows the far half around its full turn, with an arrowhead and,
  // over the stage, the angle so far.
  const arcInk = new LineMaterial({ linewidth: 2, transparent: true, depthTest: false });
  const arc = new Line2(new LineGeometry(), arcInk);
  const arcHead = new LineSegments2(new LineSegmentsGeometry(), arcInk);
  for (const line of [arc, arcHead]) {
    line.frustumCulled = false;
    line.visible = false;
    world.add(line);
  }
  const ARC = 0.2;
  const angle = root.querySelector<HTMLElement>('.angle');
  const angleAt = new Vector3();
  let angleShown = 0;
  /** A point on the arc's circle (or a little outside it), `a` radians around from where the far half starts. */
  const around = (a: number, radius: number, out: Vector3) =>
    out.copy(hubAt).addScaledVector(swingU, radius * Math.cos(a)).addScaledVector(swingV, radius * Math.sin(a));

  s.onPaint(() => {
    arcInk.color.copy(s.colors.accent);
    steel.color.copy(s.solid.frame.color);
    steelInk.color.copy(s.colors.ink);
    portIdle.color.copy(s.colors.bg).lerp(s.colors.accent, 0.3);
    portHeld.color.copy(s.colors.accent);
    cableInk.color.copy(s.colors.ink);
    for (const r of rings) r.material.color.copy(s.colors.accent);
    for (const k of sparks) k.material.color.copy(s.colors.accent);
    portFree.copy(s.colors.bg).lerp(s.colors.accent, 0.3);
    painted = -1;
  });
  let painted = -1;

  // --- putting things where they are at time t ---------------------------------------------------------
  const P = new Vector3();
  const Q = new Quaternion();
  const S = new Vector3();
  /** Put a part at `m`, at `scale` of its size about its own middle, moved by `shift`. */
  function place(p: Part, m: Matrix4, scale = 1, shift?: Vector3) {
    p.body.visible = scale > 0.004;
    if (!p.body.visible) return;
    m.decompose(P, Q, S);
    p.body.position.copy(p.center).applyQuaternion(Q).multiplyScalar(1 - scale).add(P);
    if (shift) p.body.position.add(shift);
    p.body.quaternion.copy(Q);
    p.body.scale.setScalar(scale);
  }
  function light(p: Part, on: boolean) {
    if (p.lit === on) return;
    p.lit = on;
    p.body.material = on ? s.lit[p.tone] : s.solid[p.tone];
    if (p.lines) p.lines.material = on ? s.litLine : s.line;
  }

  const coveQ = new Float64Array(7);
  const tetherQ = new Float64Array(7);
  const at = new Vector3();
  const facing = new Quaternion();
  const shift = new Vector3();
  const centers = [new Vector3(), new Vector3(), new Vector3()]; // the middle of each module: A, the center, B
  const auto = { az: SHOTS[0].az, el: SHOTS[0].el };
  const lookAt = new Vector3();
  const offset = { right: 0, up: 0 };

  function show(t: number) {
    // Cove sways slowly until it's taken apart.
    const sway = smooth(0.5 - 0.5 * Math.cos(Math.min(t, STRIP) * 0.85));
    for (let j = 0; j < 7; j++) coveQ[j] = COVE_A[j] + (COVE_B[j] - COVE_A[j]) * sway;
    cove.pose(coveQ);

    // Tether lies on the bench until the walk, when it goes to where the recording starts and follows it.
    const stand = smooth(ramp(t, WALK + 0.1, 1.5));
    const walking = WALK_SPAN[0] + (WALK_SPAN[1] - WALK_SPAN[0]) * smooth(ramp(t, WALK + 1.7, 2.5));
    replay(walking);
    for (let j = 0; j < 7; j++) tetherQ[j] = LINE[j] + wrap(walkQ[j] - LINE[j]) * stand;
    // One full turn of the middle joint, which carries everything on end B's side around with it.
    const turned = smooth(ramp(t, SPIN + 0.5, 2.5));
    tetherQ[3] += swingWay * 2 * Math.PI * turned;
    at.copy(benchAt).lerp(walkAt, stand);
    facing.copy(benchFacing).slerp(walkFacing, stand);

    // Then from the table to the truss, where each robot walks its own line of ports.
    const over = smooth(ramp(t, BEYOND + 0.15, 1.3));
    beyond.visible = t > BEYOND;
    if (beyond.visible) {
      // The box everything on the truss is clipped to, in the scene's own axes (Y up).
      const size = 0.05 + 4.2 * smooth(ramp(t, BEYOND + 0.1, 1.3)) + 22 * ramp(t, BEYOND + 1.3, 0.7);
      const middle = [NODE.x, NODE.z, -NODE.y];
      reveal.forEach((plane, i) => (plane.constant = size + (i % 2 ? 1 : -1) * middle[i >> 1]));
      lanes.forEach((lane, n) => {
        const steps = Math.min(WALKED, Math.max(0, (t - GAIT) / STEP - lane.late));
        const k = Math.min(WALKED - 1, Math.floor(steps));
        const lift = gait(k, steps - k, lane.way, lane.q);
        standOn(lane.robot, lane.q, 1 - (k % 2), lane.rings[k - FIRST].at);
        // The ports holding an end: the one it stands on, and the one the other end is in unless it's lifted.
        const other = lift > 0.03 ? -99 : steps - k < 0.5 ? k - 1 : k + 1;
        lane.rings.forEach((r, i) => (r.ring.material = i + FIRST === k || i + FIRST === other ? portHeld : portIdle));
        if (n === 0) {
          // The one from the table is carried across, a little high, as the table goes and the truss comes.
          laneAt.copy(lane.robot.groups[0].parent!.position);
          laneFacing.copy(lane.robot.groups[0].parent!.quaternion);
          for (let j = 0; j < 7; j++) tetherQ[j] += wrap(lane.q[j] - tetherQ[j]) * over;
          at.lerp(laneAt, over).setZ(at.z + 0.35 * Math.sin(Math.PI * over));
          facing.slerp(laneFacing, over);
        } else {
          // The others are simply there, growing in once the truss has reached them.
          const grown = settle(ramp(t, BEYOND + 1.2 + n * 0.35, 0.7));
          for (const p of lane.robot.parts) place(p, p.home, grown);
        }
      });
    } else for (const lane of lanes) if (lane.robot !== tether) for (const p of lane.robot.parts) p.body.visible = false;
    tether.pose(tetherQ, at, facing);

    // The modules: apart from when they're built until they join.
    const apart = GAP * (0.35 * out3(ramp(t, BUILD, 1.2)) + 0.65 * smooth(ramp(t, CUT + 0.15, 1.3))) * (1 - in3(ramp(t, JOIN + 0.3, 0.75)));
    const gap = (module: number) => shift.copy(along).applyQuaternion(q1.copy(benchFacing).invert()).applyQuaternion(facing).multiplyScalar(module * apart);

    // The parts that carry over.
    for (const u of units) {
      const k = (u.k = ramp(t, FLY + u.order * 0.085, 1.7));
      if (k <= 0) u.frame.copy(u.from.home);
      else {
        m1.copy(u.to.home).setPosition(v1.setFromMatrixPosition(u.to.home).add(gap(u.to.module)));
        if (k >= 1) u.frame.copy(m1);
        else {
          const e = smooth(k);
          u.from.home.decompose(v1, q1, v3);
          m1.decompose(v2, q2, v3);
          v1.lerp(v2, e).setZ(v1.z + 0.07 * Math.sin(Math.PI * e));
          u.frame.compose(v1, q1.slerp(q2, e), one);
        }
      }
      const grown = out3(ramp(t, 0.15 + u.from.order * 0.018, 0.7));
      const here = k < 1;
      // Fastened parts ride along, in the place they had on the part that carries them.
      m1.copy(u.from.home).invert().premultiply(u.frame);
      for (const p of [u.from, ...u.riders]) {
        if (!here) p.body.visible = false;
        else place(p, p === u.from ? u.frame : m2.multiplyMatrices(m1, p.home), grown);
        light(p, u.motor >= 0 && (k > 0 || (t > COUNT + u.motor * 0.14 && t < COUNT + u.motor * 0.14 + 0.5)));
      }
      if (here) u.to.body.visible = false;
      else place(u.to, u.frame);
      light(u.to, u.motor >= 0 && t < FLY + u.order * 0.085 + 1.7 + 0.5);
    }

    // The rest of Cove.
    for (const p of cove.parts) {
      if (p.role === 'carried') continue;
      const grown = out3(ramp(t, 0.15 + p.order * 0.018, 0.7));
      const gone = ramp(t, STRIP + 0.15 + (p.role === 'base' ? 0.5 : (p.order % 9) * 0.05), 1);
      place(p, p.home, grown * (1 - in3(gone)), shift.copy(p.away).multiplyScalar(out3(gone)));
    }

    // The rest of Tether.
    for (const p of tether.parts) {
      if (p.role === 'carried') continue;
      let k: number;
      if (p.role === 'frame') k = ramp(t, BUILD + p.order * 0.07, 0.85);
      else if (p.role === 'battery') k = ramp(t, BATTERY + 0.3 + p.order * 0.16, 1.1);
      else k = ramp(t, BATTERY + 1.75 + p.order * 0.08, 0.7);
      const e = p.role === 'battery' ? smooth(k) : settle(k);
      gap(p.module).addScaledVector(p.away, 1 - e);
      place(p, p.home, Math.min(1, k * 4), shift);
      light(p, p.role === 'battery' && k > 0 && t < BATTERY + 0.3 + p.order * 0.16 + 1.1 + 0.7);
    }

    // The middle of each module, for the rings.
    for (let i = 0; i < 3; i++) centers[i].set(0, 0, 0);
    const tally = [0, 0, 0];
    for (const u of units) {
      if (u.motor < 0) continue;
      const i = 1 - u.to.module;
      centers[i].add(v1.setFromMatrixPosition(u.frame));
      tally[i]++;
    }
    for (let i = 0; i < 3; i++) centers[i].divideScalar(tally[i]);

    // The cable: off the table, past each motor with some slack between, until it's cut between the modules.
    const tight = smooth(ramp(t, CUT + 0.3, 0.9));
    knots[0].set(-0.62, -0.3, 0.005);
    knots[1].set(-0.17, -0.1, 0.005);
    for (let m = 0; m < 7; m++) {
      const u = units[m];
      const large = m % 2 === 1;
      v1.set(0, 1, 0).transformDirection(u.frame); // the motor's axis
      v2.set(0.25, -1, 0.2).addScaledVector(v1, -v1.dot(v2.set(0.25, -1, 0.2)));
      if (v2.lengthSq() < 0.08) v2.set(0, 0, 1).addScaledVector(v1, -v1.z);
      knots[2 + m * 2].set(0, large ? 0.027 : 0.028, 0).applyMatrix4(u.frame).addScaledVector(v2.normalize(), large ? 0.064 : 0.034);
    }
    for (let m = 0; m < 6; m++) {
      const a = knots[2 + m * 2];
      const b = knots[4 + m * 2];
      const between = m === 2 || m === 3; // these two stretches cross from one module to the next
      const slack = Math.min(0.05, a.distanceTo(b) * 0.22) * (between ? 1 - tight : 1);
      knots[3 + m * 2].copy(a).add(b).multiplyScalar(0.5).add(v1.set(0.2, -0.6, -1).multiplyScalar(slack));
    }
    const drawn = out3(ramp(t, 0.9, 1.3));
    const lead = (2 / 14) * smooth(ramp(t, STRIP + 0.1, 0.9));
    const snap = out3(ramp(t, SNAP, 0.5));
    const stow = smooth(ramp(t, SNAP + 0.5, 1.0));
    const cutA = 7 / 14;
    const cutB = 9 / 14;
    if (t < SNAP) {
      strand(cable[0], lead, drawn);
      cable[1].visible = cable[2].visible = false;
    } else {
      const back = 0.03 * snap;
      // Each piece draws back into its own module.
      const piece = (line: Line2, a: number, b: number) => strand(line, a + ((b - a) / 2) * stow, b - ((b - a) / 2) * stow);
      piece(cable[0], lead, cutA - back);
      piece(cable[1], cutA + back, cutB - back);
      piece(cable[2], cutB + back, 1);
    }

    // The cut itself: a burst where each stretch parts.
    const flash = ramp(t, SNAP, 0.55);
    sparks.forEach((k, i) => {
      k.line.visible = flash > 0 && flash < 1;
      if (!k.line.visible) return;
      world.localToWorld(curve.getPoint(i ? cutB : cutA, k.line.position));
      k.line.quaternion.copy(s.camera.quaternion);
      k.line.scale.setScalar(0.035 + 0.075 * out3(flash));
      k.material.opacity = 1 - flash;
    });

    // The radios: rings out from each module, one after the next.
    const air = smooth(ramp(t, RADIO + 0.2, 0.5)) * (1 - smooth(ramp(t, BATTERY - 0.2, 0.7)));
    for (const r of rings) {
      const phase = (((t - RADIO) / 1.5 - r.late) % 1 + 1) % 1;
      r.line.visible = air > 0.01 && t - RADIO > r.late * 1.5;
      if (!r.line.visible) continue;
      world.localToWorld(r.line.position.copy(centers[1 - r.module]));
      r.line.quaternion.copy(s.camera.quaternion);
      r.line.scale.setScalar(0.05 + 0.24 * phase);
      r.material.opacity = air * (1 - phase) ** 1.6;
    }

    // The arc behind the far half as it turns, then a full circle that fades.
    const swept = 2 * Math.PI * turned;
    angleShown = turned > 0 ? 1 - smooth(ramp(t, WALK - 0.55, 0.45)) : 0;
    arc.visible = arcHead.visible = angleShown > 0.01 && swept > 0.02;
    if (arc.visible) {
      hub(hubAt, hubAxis);
      arcInk.opacity = angleShown;
      sampled.length = 0;
      const n = Math.max(2, Math.ceil(swept * 16));
      for (let i = 0; i <= n; i++) {
        around((swept * i) / n, ARC, v1);
        sampled.push(v1.x, v1.y, v1.z);
      }
      arc.geometry.dispose();
      arc.geometry = new LineGeometry();
      arc.geometry.setPositions(sampled);
      // Two strokes back from the leading end.
      around(swept, ARC, v1);
      sampled.length = 0;
      for (const radius of [ARC - 0.018, ARC + 0.018]) {
        around(swept - 0.15, radius, v2);
        sampled.push(v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
      }
      arcHead.geometry.dispose();
      arcHead.geometry = new LineSegmentsGeometry();
      arcHead.geometry.setPositions(sampled);
      // The number goes just ahead of the arrow, clear of the half that's turning.
      world.localToWorld(around(swept + 0.42, ARC + 0.03, angleAt));
      if (angle) angle.textContent = `${Math.round((swept * 180) / Math.PI)}°`;
    }

    // The set comes up from the floor as Tether stands on it.
    // The floor discs first; the table once Tether is down, as the place it's going.
    const cleared = 1 - in3(ramp(t, BEYOND + 0.05, 0.7));
    for (const p of props) {
      p.body.visible = t > WALK + 0.1 + p.order * 1.35 && cleared > 0;
      p.body.scale.setScalar(Math.max(0.0001, settle(ramp(t, WALK + 0.1 + p.order * 1.35, 0.8)) * cleared));
    }
    const held = stand > 0.98 ? latchedAt(walking) : [-1, -1];
    if (t > BEYOND) held[0] = held[1] = -1;
    ports.forEach((p, i) => {
      const from = WALK + (i < 2 ? 0.3 + i * 0.25 : 1.7);
      p.holder.visible = t > from && cleared > 0;
      p.holder.scale.setScalar(Math.max(0.0001, settle(ramp(t, from, 0.7)) * cleared));
    });
    const key = held[0] * 100 + held[1];
    if (key !== painted) {
      painted = key;
      for (const p of ports) p.material.color.copy(held.includes(p.index) ? s.colors.accent : portFree);
    }

    // The camera, which keeps whatever turn the visitor has given it.
    let i = SHOTS.findIndex((shot) => shot.t > t);
    if (i < 0) i = SHOTS.length - 1;
    const a = SHOTS[Math.max(0, i - 1)];
    const b = SHOTS[i];
    const e = b.t > a.t ? smooth(clamp((t - a.t) / (b.t - a.t))) : 1;
    // On an upright phone the long line on the bench is seen from nearer one end, so it fits the width.
    const upright = s.stage.clientWidth < s.stage.clientHeight;
    const onBench = upright ? smooth(ramp(t, FLY + 0.4, 1.4)) * (1 - smooth(ramp(t, WALK + 0.1, 1.4))) : 0;
    // And the truss is seen more along its length, and closer, since there's no room for all of it.
    const onTruss = upright ? smooth(ramp(t, BEYOND + 0.2, 1.5)) : 0;
    const az = a.az + (b.az - a.az) * e + 0.8 * onBench + 0.5 * onTruss;
    const el = a.el + (b.el - a.el) * e;
    s.view.azimuth += az - auto.az;
    s.view.elevation = Math.min(1.45, Math.max(0.04, s.view.elevation + el - auto.el));
    auto.az = az;
    auto.el = el;
    lookAt.fromArray(a.at).lerp(v1.fromArray(b.at), e);
    framing.middle.set(lookAt.x, lookAt.z - 0.4 * onTruss, -lookAt.y);
    framing.wide = (a.wide + (b.wide - a.wide) * e) * (1 - 0.24 * onBench) * (1 - 0.42 * onTruss);
    framing.tall = a.tall + (b.tall - a.tall) * e;
    offset.right = a.right + (b.right - a.right) * e;
    offset.up = a.up + (b.up - a.up) * e;
  }

  // --- the clock ---------------------------------------------------------------------------------------
  let time = 0;
  let playing = false;
  const listeners: (() => void)[] = [];
  const changed = () => listeners.forEach((each) => each());

  s.onTick((dt) => {
    if (!playing) return false;
    time = Math.min(END, time + dt);
    if (time >= END) {
      playing = false;
      changed();
    }
    return playing;
  });
  s.beforeDraw(() => {
    show(time);
    const { clientWidth: w, clientHeight: h } = s.stage;
    if (w && h) s.camera.setViewOffset(w, h, w > h * 1.2 ? -w * offset.right : 0, h * (w > h ? offset.up : offset.up + 0.07), w, h);
  });
  const onStage = new Vector2();
  s.afterDraw(() => {
    if (angle) {
      angle.style.opacity = arc.visible ? String(angleShown) : '0';
      if (arc.visible) {
        s.project(angleAt, onStage);
        angle.style.transform = `translate(${onStage.x.toFixed(1)}px, ${onStage.y.toFixed(1)}px) translate(-50%, -50%)`;
      }
    }
    changed();
  });

  const api = {
    stage: s,
    beats: BEATS,
    end: END,
    get time() {
      return time;
    },
    get playing() {
      return playing;
    },
    get done() {
      return time >= END;
    },
    play() {
      if (time >= END) time = 0;
      playing = true;
      s.wake();
      changed();
    },
    pause() {
      playing = false;
      changed();
    },
    seek(t: number) {
      time = Math.min(END, Math.max(0, t));
      s.invalidate();
    },
    /** Called after every frame, and whenever it starts or stops. */
    onChange: (each: () => void) => listeners.push(each),
  };
  s.pointer.key = (e) => {
    if (e.key !== ' ') return false;
    if (playing) api.pause();
    else api.play();
    return true;
  };
  return api;
}

export type Intro = NonNullable<Awaited<ReturnType<typeof mount>>>;
