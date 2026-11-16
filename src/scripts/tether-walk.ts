// The 3D viewer on the Tether page (src/components/TetherWalk.astro). It draws the arm from its URDF and CAD
// meshes, standing on the showcase set, and replays a walk recorded from the team's MuJoCo simulator. The
// visitor can orbit, scrub through the six steps, and pose the arm by dragging it or with the joint sliders.
//
// Everything comes from two files made by scripts/model/ (see the README there):
//   tether.json  the link tree, the set, the steps, and where each mesh sits in the binary file
//   tether.bin   vertices, triangles and feature edges for every mesh, then the walk as 14 numbers a frame:
//                base position (3), base rotation (x y z w), and the seven joint angles
// The simulator's world has Z up. The whole scene sits in one group turned to three.js's Y up.
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Object3D,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

type Pose = { pos: number[]; quat: number[] };
interface Manifest {
  links: (Pose & { name: string; parent: number; joint: number; axis?: number[]; visuals: (Pose & { mesh: number; tone: string })[] })[];
  joints: string[];
  span: number[];
  tools: number[];
  docked: [number[], number[]][];
  dock: { mesh: number; seat: number };
  ports: (Pose & { id: string })[];
  props: (Pose & { id: string; tone: string; dressing: boolean; mesh?: number; kind?: string; size?: number[] })[];
  meshes: { low: number[]; span: number[]; vertices: number; wide: boolean; v: number; faces: number; f: number; edges: number; e: number }[];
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

// Surface colors by kind of part. Light mode is pale parts with dark lines, like the drawings elsewhere on
// the site; dark mode turns it over. Ports are the one place the accent color goes.
const TONES = {
  light: {
    frame: '#f3f4f6', tool: '#e5e8ec', motor: '#30353d', battery: '#9aa1ab', wood: '#eceef1', metal: '#3c4149',
    plywood: '#f1f2f4', paper: '#fbfbfc', cardboard: '#e2e5e9', petal: '#f8f9fa', wire: '#9299a3',
  },
  dark: {
    frame: '#2b2f35', tool: '#353a41', motor: '#8d94a0', battery: '#59606a', wood: '#25292e', metal: '#7d848e',
    plywood: '#23262b', paper: '#1d2024', cardboard: '#2e3238', petal: '#202328', wire: '#8a919c',
  },
} as const;
type Tone = keyof (typeof TONES)['light'];

const CREASE = (38 * Math.PI) / 180;
const SPEEDS = [1, 2, 4];
// How long the last frame holds before the walk starts over, in seconds.
const HOLD = 1.6;
const HOME = { azimuth: -0.42, elevation: 0.36, zoom: 1 };
// For the part of the arm under the pointer: no part. (-1 is taken: it's the middle of the arm, which no joint drives.)
const NONE = -2;

export async function mount(root: HTMLElement) {
  const stage = root.querySelector<HTMLElement>('.stage')!;
  const canvas = root.querySelector<HTMLCanvasElement>('canvas')!;
  const status = root.querySelector<HTMLElement>('.status')!;
  const src = root.dataset.src!;

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    status.textContent = "Your browser couldn't start WebGL, so the 3D model can't be shown here.";
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const [data, bin] = await Promise.all([
    fetch(`${src}.json`).then((r) => r.json() as Promise<Manifest>),
    fetch(`${src}.bin`).then((r) => r.arrayBuffer()),
  ]);

  // --- materials ---------------------------------------------------------------------------------------
  const tones = Object.keys(TONES.light) as Tone[];
  const solid = {} as Record<Tone, MeshLambertMaterial>;
  const lit = {} as Record<Tone, MeshLambertMaterial>; // the same part while its joint is pointed at
  for (const tone of tones) {
    const sheet = tone === 'paper' || tone === 'petal';
    const options = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, ...(sheet && { side: DoubleSide }) };
    solid[tone] = new MeshLambertMaterial(options);
    lit[tone] = new MeshLambertMaterial(options);
  }
  const line = new LineBasicMaterial({ transparent: true, opacity: 0.72 });
  const faint = new LineBasicMaterial({ transparent: true, opacity: 0.4 });
  const litLine = new LineBasicMaterial();
  const sky = new HemisphereLight(0xffffff, 0xffffff, 2.3);
  const sun = new DirectionalLight(0xffffff, 1.1);
  sun.position.set(-2, 5, 3);
  const portFree = new Color();
  const portHeld = new Color();

  function paint() {
    const css = getComputedStyle(root);
    const read = (name: string) => new Color(css.getPropertyValue(name).trim());
    const ink = read('--ink');
    const bg = read('--bg');
    const accent = read('--accent');
    const dark = bg.getHSL({ h: 0, s: 0, l: 0 }).l < 0.5;
    const palette = TONES[dark ? 'dark' : 'light'];
    for (const tone of tones) {
      solid[tone].color.set(palette[tone]);
      lit[tone].color.set(palette[tone]).lerp(accent, 0.45);
    }
    line.color.copy(ink);
    faint.color.copy(ink);
    litLine.color.copy(accent);
    sky.groundColor.copy(bg).lerp(ink, dark ? 0.25 : 0.2);
    sky.intensity = dark ? 2.6 : 2.3;
    portFree.copy(bg).lerp(accent, 0.3);
    portHeld.copy(accent);
    latched = [-2, -2];
    invalidate();
  }

  // --- geometry ----------------------------------------------------------------------------------------
  const geometry = data.meshes.map((m) => {
    const packed = new Uint16Array(bin, m.v, m.vertices * 3);
    const position = new Float32Array(packed.length);
    for (let i = 0; i < packed.length; i++) position[i] = m.low[i % 3] + (packed[i] / 65535) * m.span[i % 3];
    const Index = m.wide ? Uint32Array : Uint16Array;
    const indexed = new BufferGeometry();
    indexed.setAttribute('position', new BufferAttribute(position, 3));
    indexed.setIndex(new BufferAttribute(new Index(bin, m.f, m.faces * 3), 1));
    const edges = new BufferGeometry();
    edges.setAttribute('position', indexed.getAttribute('position'));
    edges.setIndex(new BufferAttribute(new Index(bin, m.e, m.edges * 2), 1));
    return { solid: toCreasedNormals(indexed, CREASE), edges: m.edges ? edges : null };
  });

  const scene = new Scene();
  const world = new Group();
  world.rotation.x = -Math.PI / 2;
  scene.add(world, sky, sun);

  function part(mesh: number, tone: Tone, pose: Pose, lines = line) {
    const body = new Mesh(geometry[mesh].solid, solid[tone]);
    body.position.fromArray(pose.pos);
    body.quaternion.fromArray(pose.quat);
    const edges = geometry[mesh].edges;
    if (edges) body.add(new LineSegments(edges, lines));
    return body;
  }

  // --- the set -----------------------------------------------------------------------------------------
  for (const p of data.props) {
    const tone = p.tone as Tone;
    if (p.mesh !== undefined) {
      world.add(part(p.mesh, tone, p, p.dressing ? faint : line));
      continue;
    }
    const [x, y, z] = p.size!;
    // MuJoCo cylinders run along Z; three.js ones along Y.
    const shape = p.kind === 'cylinder' ? new CylinderGeometry(x / 2, x / 2, z, 64).rotateX(Math.PI / 2) : new BoxGeometry(x, y, z);
    const body = new Mesh(shape, solid[tone]);
    body.position.fromArray(p.pos);
    body.quaternion.fromArray(p.quat);
    body.add(new LineSegments(new EdgesGeometry(shape, 30), line));
    world.add(body);
  }

  const ports = data.ports.map((p) => {
    const holder = new Group();
    holder.position.fromArray(p.pos);
    holder.quaternion.fromArray(p.quat);
    const ring = part(data.dock.mesh, 'frame', { pos: [0, 0, data.dock.seat], quat: [0, 0, 0, 1] });
    ring.material = new MeshLambertMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    holder.add(ring);
    world.add(holder);
    holder.updateMatrix();
    return { mount: holder.matrix.clone(), material: ring.material as MeshLambertMaterial };
  });

  // --- the arm -----------------------------------------------------------------------------------------
  const base = new Group();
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
      const body = part(v.mesh, v.tone as Tone, v);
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

  const stepAt = (t: number) => Math.max(0, steps.findLastIndex((s) => s.start <= t));

  /** The end the arm is standing on at time t: the one that isn't the end this step moves. */
  function stanceAt(t: number) {
    const held = latchesAt(t);
    const still = 1 - steps[stepAt(t)].end;
    const end = held[still] >= 0 ? still : 1 - still;
    return { end, port: held[end] };
  }

  // --- state -------------------------------------------------------------------------------------------
  let time = 0;
  let playing = false;
  let speed = 2;
  let held = 0; // seconds spent on the last frame
  let manual: { end: number; port: number } | null = null;
  let latched = [-2, -2];
  let hovered = NONE;
  let visible = true;
  let pending = 0;
  let last = 0;

  const view = { ...HOME };
  const camera = new PerspectiveCamera(24, 1, 0.1, 60);
  // Aim at the middle of the ports, a little above the floor.
  const middle = new Vector3();
  for (const p of data.ports) middle.add(new Vector3(p.pos[0], 0, -p.pos[1]));
  middle.divideScalar(data.ports.length).setY(0.3);
  // Half the width and half the height the frame has to show: the ports plus the floor discs around them,
  // and the tables with the arm standing on top.
  const wide = Math.max(...data.ports.map((p) => Math.hypot(p.pos[0] - middle.x, -p.pos[1] - middle.z))) + 0.38;
  const tall = 0.8;
  const aim = new Vector3();
  const onArm = new Vector3();

  function frame() {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
    }
    // Far enough back for both, whichever way the stage is narrower.
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const distance = Math.max(wide / (half * camera.aspect), tall / half) * view.zoom;
    // Zoomed out, the camera looks at the middle of the set. Zooming in moves its aim onto the arm, so a
    // close view follows the arm as it walks.
    const near = Math.min(1, Math.max(0, (1 - view.zoom) / 0.4));
    aim.lerpVectors(middle, base.getWorldPosition(onArm), near * near * (3 - 2 * near));
    camera.position.set(
      aim.x + distance * Math.sin(view.azimuth) * Math.cos(view.elevation),
      aim.y + distance * Math.sin(view.elevation),
      aim.z + distance * Math.cos(view.azimuth) * Math.cos(view.elevation),
    );
    camera.lookAt(aim);
    camera.updateProjectionMatrix();
  }

  function invalidate() {
    if (!pending) pending = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    pending = 0;
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (playing && visible) {
      if (time >= duration) {
        held += dt;
        if (held > HOLD) {
          time = 0;
          held = 0;
        }
      } else {
        time = Math.min(duration, time + dt * speed);
      }
      invalidate();
    }
    draw();
  }

  function draw() {
    if (manual) stand(q, manual.end, manual.port);
    else replay(time);
    // Ports: the accent color while an end is latched in one.
    const now = manual ? (manual.end === 0 ? [manual.port, -1] : [-1, manual.port]) : latchesAt(time);
    if (now[0] !== latched[0] || now[1] !== latched[1]) {
      latched = now;
      ports.forEach((p, i) => p.material.color.copy(now.includes(i) ? portHeld : portFree));
    }
    frame();
    renderer.render(scene, camera);
    report();
  }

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
  let shownStep = -1;
  let shownPosing: boolean | null = null;

  const degrees = (rad: number) => Math.round((((rad * 180) / Math.PI + 540) % 360 + 360) % 360 - 180);

  function report() {
    const step = stepAt(time);
    steps.forEach((s, i) => {
      const done = i < step ? 1 : i > step ? 0 : Math.min(1, Math.max(0, (time - s.start) / (s.stop - s.start)));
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
    if (drawer.open) {
      data.span.forEach((joint, k) => {
        const value = degrees(q[joint]);
        if (document.activeElement !== sliders[k]) sliders[k].value = String(value);
        readouts[k].textContent = `${value}°`;
      });
    }
  }

  function setPlaying(on: boolean) {
    playing = on;
    root.toggleAttribute('data-playing', on);
    toggle.setAttribute('aria-label', on ? 'Pause the walk' : 'Play the walk');
    last = performance.now();
    invalidate();
  }

  /** Back to the recording at time t (leaving any pose the visitor made). */
  function seek(t: number) {
    manual = null;
    time = Math.min(Math.max(t, 0), duration);
    held = 0;
    invalidate();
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
      invalidate();
    }),
  );
  drawer.addEventListener('toggle', invalidate);

  root.querySelector('.reset')!.addEventListener('click', () => {
    Object.assign(view, HOME);
    invalidate();
  });
  const zoom = (factor: number) => {
    view.zoom = Math.min(1.5, Math.max(0.32, view.zoom * factor));
    invalidate();
  };
  root.querySelector('.closer')!.addEventListener('click', () => zoom(0.8));
  root.querySelector('.farther')!.addEventListener('click', () => zoom(1.25));

  // --- pointing at the stage ---------------------------------------------------------------------------
  const ray = new Raycaster();
  const point = new Vector2();
  const bodies = skins.map((s) => s.body);

  /** The part of the arm under the pointer, if any. */
  function pick(e: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    point.set(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
    ray.setFromCamera(point, camera);
    const hit = ray.intersectObjects(bodies, false)[0];
    if (!hit) return null;
    const link = hit.object.userData.link as number;
    return { link, joint: driver[link], at: links[link].worldToLocal(hit.point.clone()) };
  }

  function highlight(joint: number) {
    if (joint === hovered) return;
    hovered = joint;
    for (const s of skins) {
      const on = joint !== NONE && s.joint === joint;
      s.body.material = on ? lit[s.tone] : solid[s.tone];
      if (s.lines) s.lines.material = on ? litLine : line;
    }
    stage.classList.toggle('over-arm', joint !== NONE);
    invalidate();
  }

  // Where a point fixed to a link lands on the stage, in pixels.
  const spot = new Vector3();
  function onStage(link: number, at: Vector3, out: Vector2) {
    links[link].updateWorldMatrix(true, false);
    spot.copy(at).applyMatrix4(links[link].matrixWorld).project(camera);
    return out.set((spot.x * stage.clientWidth) / 2, (-spot.y * stage.clientHeight) / 2);
  }

  const touches = new Map<number, { x: number; y: number }>();
  let grab: { link: number; joint: number; at: Vector3 } | null = null;
  let pinch = 0;
  const before = new Vector2();
  const after = new Vector2();
  // For dragging the arm: how far a point on it moves across and down the screen per radian of each joint.
  const across = new Float64Array(7);
  const down = new Float64Array(7);
  const DAMPING = 60 * 60;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    stage.classList.add('used');
    canvas.setPointerCapture(e.pointerId);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
      grab = null;
      return;
    }
    draw();
    const hit = pick(e);
    grab = hit;
    if (grab) {
      pose();
      highlight(grab.joint);
    }
    stage.classList.add('dragging');
  });

  canvas.addEventListener('pointermove', (e) => {
    const from = touches.get(e.pointerId);
    if (!from) {
      // Just hovering with a mouse: light up the part a drag would take hold of.
      if (e.pointerType === 'mouse') highlight(pick(e)?.joint ?? NONE);
      return;
    }
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    from.x = e.clientX;
    from.y = e.clientY;
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      const spread = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) zoom(pinch / spread);
      pinch = spread;
    } else if (grab && manual) {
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
      invalidate();
    } else {
      view.azimuth -= dx * 0.006;
      view.elevation = Math.min(1.45, Math.max(0.04, view.elevation + dy * 0.005));
      invalidate();
    }
  });

  function release(e: PointerEvent) {
    touches.delete(e.pointerId);
    pinch = 0;
    if (!touches.size) {
      grab = null;
      stage.classList.remove('dragging');
      if (e.pointerType !== 'mouse') highlight(NONE);
    }
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', (e) => !touches.size && e.pointerType === 'mouse' && highlight(NONE));

  // A plain wheel scrolls the page as usual. Pinching a trackpad (which browsers report as ctrl + wheel) zooms.
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoom(Math.exp(e.deltaY * 0.01));
    },
    { passive: false },
  );

  canvas.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [0.12, 0], ArrowRight: [-0.12, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[e.key];
    if (step) {
      view.azimuth += step[0];
      view.elevation = Math.min(1.45, Math.max(0.04, view.elevation + step[1]));
    } else if (e.key === '+' || e.key === '=') zoom(0.8);
    else if (e.key === '-') zoom(1.25);
    else if (e.key === ' ') toggle.click();
    else return;
    e.preventDefault();
    invalidate();
  });

  // --- keeping up with the page ------------------------------------------------------------------------
  new ResizeObserver(invalidate).observe(stage);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    last = performance.now();
    if (visible) invalidate();
  }).observe(stage);
  // The header toggle sets data-theme on <html>; the system setting can change under it too.
  new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);

  paint();
  draw();
  root.setAttribute('data-ready', '');
  status.remove();
  // It plays on its own unless the visitor has asked their system for less motion.
  setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
}
