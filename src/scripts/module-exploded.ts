// The 3D figure on the modular robots page (src/components/ModuleExploded.astro). It draws one module from
// its CAD and has two views of it. "Pull it apart" stands the module on its base plate and slides every part
// out along the axis it's assembled on. "Run the motors" lays it on its two wheels, the way it drives, and
// turns the four gearmotors in any combination to show what the gear train does with that: the module
// driving or turning over the floor, the center frame tilting, the top face turning. Pointing at a group of
// parts says what it is in either view.
//
// The model is public/models/module.json and module.bin, made from the module's STEP file by
// scripts/model/pack_module.py: every part with its mesh, its place, how far it moves when the module is fully
// apart, the group it belongs to, and the body it turns with. The stage is src/scripts/line-stage.ts.
import { BufferAttribute, BufferGeometry, Group, LineBasicMaterial, LineSegments, type Mesh, Vector3 } from 'three';
import { createStage, type PackedMesh, type Pose, type Tone } from './line-stage';

interface Manifest {
  meshes: PackedMesh[];
  /** `explode` is how far the part moves, in meters, when the module is fully apart. */
  parts: (Pose & { label: string; group: number; mesh: number; tone: string; explode: number[]; body: number })[];
  groups: { label: string }[];
  /** The bodies that turn, each about an axis fixed in its parent. The first one, the yoke, stays still. */
  bodies: { name: string; parent: number; axis: { point: number[]; dir: number[] } | null }[];
  teeth: { pinion: number; gear: number; sideBevel: number; faceBevel: number };
  /** How far the center frame can tilt either way from square to the base plate, in radians. */
  tilt: [number, number];
  /** The CAD has the module a few degrees out of square about the side axle. These turns, in radians, put
      that right: one for the whole module, and one for the center frame relative to the base plate. */
  square: { module: number; frame: number };
  /** For the driving pose: a point on the side axle, the wheels' radius, and the distance between them. */
  drive: { axle: number[]; radius: number; track: number };
  /** The box around the module assembled, and around it fully apart. */
  bounds: { low: number[]; high: number[] };
  apart: { low: number[]; high: number[] };
}

// How far apart the module is when the page first shows it, and how long it takes to get there, in seconds.
const OPENING = 0.7;
const OPENING_TIME = 2.4;
// Parts leave one after another: this much of the slider's travel is spent on staggering them.
const STAGGER = 0.45;
// A single module's top speed, from the ISEF paper's speed tests, in meters a second. The wheels turn at the
// rate that gives.
const TOP_SPEED = 0.2;
// How fast a side bevel gear turns with its motor on, in radians a second. Slowed down so the tilt can be
// followed; the real ones are held by a control loop, not run flat out.
const BEVEL_SPEED = 0.9;
// The patch of floor drawn under the module while it drives: its radius and the spacing of its lines, in meters.
const FLOOR = 0.3;
const TILE = 0.05;
const NONE = -1;
// The four motors, in the order of their controls on the page.
const MOTORS = ['wheel+', 'wheel-', 'bevel+', 'bevel-'] as const;
// The groups that are hidden to see the gears: they're in the way and don't move anything.
const COVERS = ['Frame', 'Battery', 'Extension board'];

const smooth = (x: number) => x * x * (3 - 2 * x);

export async function mount(root: HTMLElement) {
  const src = root.dataset.src!;
  const [data, bin] = await Promise.all([
    fetch(`${src}.json`).then((r) => r.json() as Promise<Manifest>),
    fetch(`${src}.bin`).then((r) => r.arrayBuffer()),
  ]);

  const options = { home: { azimuth: 0.62, elevation: 0.4, zoom: 1 }, middle: new Vector3(), wide: 1, tall: 1, zoom: [0.45, 1.4] as [number, number] };
  const s = createStage(root, options);
  if (!s) return;
  const { stage, world } = s;
  const shapes = s.unpack(data.meshes, bin);

  // --- bodies ------------------------------------------------------------------------------------------
  // One group per body. A part sits in its body where the CAD has it, and the body turns about its axis.
  const bodies = data.bodies.map((b) => ({
    ...b,
    holder: new Group(),
    point: b.axis ? new Vector3().fromArray(b.axis.point) : null,
    dir: b.axis ? new Vector3().fromArray(b.axis.dir).normalize() : null,
    angle: 0,
    // Angles are counted from square, which for the center frame isn't quite where the CAD has it.
    rest: b.name === 'center frame' ? data.square.frame : 0,
  }));
  // Everything rides in the carriage, which stands the module on its base plate or lays it on its wheels.
  const carriage = new Group();
  world.add(carriage);
  bodies.forEach((b) => (b.parent < 0 ? carriage : bodies[b.parent].holder).add(b.holder));
  const bodyNamed = Object.fromEntries(bodies.map((b) => [b.name, b]));
  const moved = new Vector3();

  // --- standing and driving ----------------------------------------------------------------------------
  // Standing, the module is as the CAD has it, on its base plate with the top face up. To drive it rolls a
  // quarter turn about the side axle onto its two wheels, so the top face points forward (+X here), the base
  // plate is at the back and the board faces up. `lying` goes from 0 to 1 between the two.
  const axle = new Vector3().fromArray(data.drive.axle);
  const sideways = new Vector3(0, 1, 0);
  const lifted = new Vector3();
  let lying = 0;
  function lay() {
    const t = smooth(lying);
    carriage.quaternion.setFromAxisAngle(sideways, data.square.module + (t * Math.PI) / 2);
    // Keep the axle over the same spot, at the wheels' radius above the floor once it's down.
    lifted.copy(axle).setZ(axle.z + (data.drive.radius - axle.z) * t);
    carriage.position.copy(lifted).sub(moved.copy(axle).applyQuaternion(carriage.quaternion));
  }

  // The floor under the driving module: a round patch of grid that slides and turns as the module moves, so
  // the module can stay in the middle of the stage. `at` and `heading` are where the module has got to.
  const floorLines = new Float32Array((Math.ceil((2 * FLOOR) / TILE) + 2) * 2 * 2 * 3);
  const floorShape = new BufferGeometry();
  floorShape.setAttribute('position', new BufferAttribute(floorLines, 3));
  const floorInk = new LineBasicMaterial({ transparent: true, opacity: 0 });
  const floor = new LineSegments(floorShape, floorInk);
  floor.frustumCulled = false;
  world.add(floor);
  s.onPaint(() => floorInk.color.copy(s.colors.ink));
  const at = { x: 0, y: 0 };
  let heading = 0;

  function drawFloor() {
    floorInk.opacity = 0.2 * smooth(lying);
    floor.visible = lying > 0.01;
    if (!floor.visible) return;
    let n = 0;
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    // The two families of lines, x = k tiles and y = k tiles on the floor, as seen from the module: each is
    // a straight line at some distance from the middle, cut where it leaves the round patch.
    for (const family of [0, 1]) {
      const along = family ? at.y : at.x;
      // Which way the family's lines run, and which way they're spaced, in the module's frame.
      const runX = family ? cos : sin;
      const runY = family ? -sin : cos;
      for (let k = Math.ceil((along - FLOOR) / TILE); k * TILE <= along + FLOOR; k++) {
        const off = k * TILE - along;
        const half = Math.sqrt(Math.max(0, FLOOR * FLOOR - off * off));
        // The nearest point of the line to the middle is `off` along the spacing direction.
        const nearX = family ? off * sin : off * cos;
        const nearY = family ? off * cos : -off * sin;
        floorLines.set([axle.x + nearX - runX * half, nearY - runY * half, 0, axle.x + nearX + runX * half, nearY + runY * half, 0], n);
        n += 6;
      }
    }
    floorShape.attributes.position.needsUpdate = true;
    floorShape.setDrawRange(0, n / 3);
  }

  /** Turn each body to its angle, about its axis. */
  function pose() {
    lay();
    for (const b of bodies) {
      if (!b.point || !b.dir) continue;
      b.holder.quaternion.setFromAxisAngle(b.dir, b.rest + b.angle);
      // Turning about a line that doesn't pass through the origin: turn, then put the line's point back.
      b.holder.position.copy(b.point).sub(moved.copy(b.point).applyQuaternion(b.holder.quaternion));
    }
  }

  const skins: { body: Mesh; lines: LineSegments | null; tone: Tone; group: number; home: Vector3; move: Vector3; turn: number }[] = [];
  // Parts leave in turn, the ones that travel farthest first, as a place from 0 to 1 along the slider.
  const farthest = Math.max(...data.parts.map((p) => Math.hypot(...p.explode)));
  for (const p of data.parts) {
    const body = s.part(shapes[p.mesh], p.tone as Tone, p);
    body.userData.group = p.group;
    bodies[p.body].holder.add(body);
    skins.push({
      body,
      lines: (body.children[0] as LineSegments) ?? null,
      tone: p.tone as Tone,
      group: p.group,
      home: body.position.clone(),
      move: new Vector3().fromArray(p.explode),
      turn: 1 - Math.hypot(...p.explode) / farthest,
    });
  }
  const meshes = skins.map((skin) => skin.body);

  /** How far along its move a part is when the slider is at `amount`. */
  function travel(turn: number, amount: number) {
    const start = turn * STAGGER;
    return smooth(Math.min(1, Math.max(0, (amount - start) / (1 - STAGGER))));
  }

  // --- framing -----------------------------------------------------------------------------------------
  // The camera pulls back as the module comes apart, so it fills the stage at every setting.
  const lowNow = [0, 0, 0];
  const highNow = [0, 0, 0];
  // The box around the module lying on its wheels, with room for the center frame to tilt up.
  const reach = Math.max(data.bounds.high[2] - axle.z, axle.z - data.bounds.low[2]);
  const lyingLow = [axle.x - reach, data.bounds.low[1], 0];
  const lyingHigh = [axle.x + reach, data.bounds.high[1], data.drive.radius + reach * 0.8];
  function fit(amount: number) {
    const t = smooth(amount);
    const down = smooth(lying);
    for (let k = 0; k < 3; k++) {
      lowNow[k] = data.bounds.low[k] + (data.apart.low[k] - data.bounds.low[k]) * t;
      highNow[k] = data.bounds.high[k] + (data.apart.high[k] - data.bounds.high[k]) * t;
      lowNow[k] += (lyingLow[k] - lowNow[k]) * down;
      highNow[k] += (lyingHigh[k] - highNow[k]) * down;
    }
    // The model has Z up; the stage wants its middle with Y up.
    options.middle.set((lowNow[0] + highNow[0]) / 2, (lowNow[2] + highNow[2]) / 2, -(lowNow[1] + highNow[1]) / 2);
    const across = Math.hypot(highNow[0] - lowNow[0], highNow[1] - lowNow[1]) / 2;
    const up = (highNow[2] - lowNow[2]) / 2;
    options.wide = across * 0.92;
    // Looking down at an angle, the height is seen a little short and the footprint adds to it.
    options.tall = (up * 0.92 + across * 0.24) * 1.2;
  }

  // --- the page's controls -----------------------------------------------------------------------------
  const slider = root.querySelector<HTMLInputElement>('.pull input')!;
  const readout = root.querySelector<HTMLElement>('.pull output')!;
  const names = [...root.querySelectorAll<HTMLButtonElement>('.part')];
  const say = root.querySelector<HTMLElement>('.say')!;
  const idle = say.textContent ?? '';
  const modes = [...root.querySelectorAll<HTMLButtonElement>('.mode')];
  const panels = { apart: root.querySelector<HTMLElement>('.apart')!, motors: root.querySelector<HTMLElement>('.motors')! };
  const throttles = [...root.querySelectorAll<HTMLElement>('.motor')];
  const presets = [...root.querySelectorAll<HTMLButtonElement>('.preset')];
  const covers = root.querySelector<HTMLButtonElement>('.covers')!;
  const does = root.querySelector<HTMLElement>('.does')!;

  let mode: 'apart' | 'motors' = 'apart';
  let amount = 0; // how far apart the parts are now
  let target = 0; // and where the slider says they should be
  let opening = matchMedia('(prefers-reduced-motion: reduce)').matches ? -1 : 0; // seconds into the opening move, or -1
  let pointed = NONE;
  let pinned = NONE;
  // Each motor: -1, 0 or 1. For a wheel motor 1 is the way that rolls the module forward. For a bevel motor
  // 1 is the way that lifts the center frame, which is the other way round the axle.
  const command = [0, 0, 0, 0];

  // --- the gear train ----------------------------------------------------------------------------------
  // Each gearmotor's small gear turns a big spur gear the other way, slower by the tooth ratio. On each side
  // one big gear is fixed to the wheel and the other to a bevel gear. The two side bevel gears both mesh with
  // the bevel gear under the top face, which rides in the center frame, so the three make a differential:
  // the part of the side gears' motion they share carries the center frame round with them, and the part
  // where they differ turns the top face.
  const reduction = data.teeth.gear / data.teeth.pinion;
  const bevels = data.teeth.sideBevel / data.teeth.faceBevel;
  const wheelSpeed = TOP_SPEED / data.drive.radius;
  // Lying on its wheels the center frame can't tilt below level, where the top face meets the floor.
  const tiltLow = data.tilt[0];
  const tiltHigh = 0;
  let stopped = false; // the center frame has reached the end of its tilt

  function run(dt: number) {
    const wheel = [command[0] * wheelSpeed, command[1] * wheelSpeed];
    const bevel = [-command[2] * BEVEL_SPEED, -command[3] * BEVEL_SPEED];
    let tilt = (bevel[0] + bevel[1]) / 2;
    const frame = bodyNamed['center frame'];
    const next = frame.angle + tilt * dt;
    stopped = (next < tiltLow && tilt < 0) || (next > tiltHigh && tilt > 0);
    if (stopped) {
      frame.angle = tilt < 0 ? tiltLow : tiltHigh;
      // At the end of its travel the center frame can't follow, so the shared part of the push is held.
      bevel[0] -= tilt;
      bevel[1] -= tilt;
      tilt = 0;
    }
    frame.angle += tilt * dt;
    // The top face's axis is at right angles to the axle, so its turning is the side gears' difference, by
    // the bevel ratio, and the other way round when seen along its own axis.
    bodyNamed['top face'].angle -= ((bevel[0] - bevel[1]) / 2) * bevels * dt;
    (['+', '-'] as const).forEach((side, i) => {
      bodyNamed[`wheel${side}`].angle += wheel[i] * dt;
      bodyNamed[`bevel${side}`].angle += bevel[i] * dt;
      bodyNamed[`pinion wheel${side}`].angle -= wheel[i] * reduction * dt;
      bodyNamed[`pinion bevel${side}`].angle -= bevel[i] * reduction * dt;
    });
    // Over the floor: the left wheel is the one on +Y. Equal wheels go straight; a difference turns it.
    const speed = ((wheel[0] + wheel[1]) / 2) * data.drive.radius;
    heading += (((wheel[1] - wheel[0]) * data.drive.radius) / data.drive.track) * dt;
    at.x += speed * Math.cos(heading) * dt;
    at.y += speed * Math.sin(heading) * dt;
  }

  /** What the module does with the motors set as they are, in a sentence or two. */
  function describe() {
    const [left, right, liftLeft, liftRight] = command;
    const parts: string[] = [];
    if (left && right) {
      parts.push(
        left === right
          ? `Both wheel motors ${left > 0 ? 'forward' : 'back'}: the two wheels turn together and the module drives straight ${left > 0 ? 'ahead, top face first' : 'back'}.`
          : 'The wheel motors run opposite ways: one wheel rolls forward and the other back, so the module turns on the spot.',
      );
    } else if (left || right) {
      parts.push(`Only the ${left ? 'left' : 'right'} wheel motor: that wheel drives and the module swings round the other one.`);
    }
    if (liftLeft && liftRight) {
      parts.push(
        liftLeft === liftRight
          ? 'Both bevel motors the same way: the side bevel gears turn together and carry the third one round with them, so the center frame tilts.'
          : 'The bevel motors run opposite ways: the side bevel gears turn against each other and roll the third one between them, so the center frame stays put and the top face turns.',
      );
    } else if (liftLeft || liftRight) {
      parts.push('Only one bevel motor: half of its motion tilts the center frame and half turns the top face.');
    }
    return parts.join(' ') || 'Pick a combination, or set each motor yourself.';
  }

  function place() {
    pose();
    drawFloor();
    for (const skin of skins) skin.body.position.copy(skin.home).addScaledVector(skin.move, travel(skin.turn, amount));
    fit(amount);
  }

  s.onTick((dt) => {
    let again = false;
    if (opening >= 0) {
      // The opening move: ease out to OPENING, taking the slider along.
      opening += dt;
      const done = Math.min(1, opening / OPENING_TIME);
      amount = target = OPENING * smooth(done);
      slider.value = String(Math.round(amount * 100));
      readout.textContent = `${slider.value}%`;
      if (done === 1) opening = -1;
      return true;
    }
    const gap = target - amount;
    if (Math.abs(gap) < 0.0005) amount = target;
    else {
      amount += gap * Math.min(1, dt * 10);
      again = true;
    }
    // Laying the module down, or standing it back up, once it's back together.
    const lie = mode === 'motors' && amount < 0.02 ? 1 : mode === 'motors' ? lying : 0;
    if (Math.abs(lie - lying) > 0.001) {
      lying += Math.sign(lie - lying) * Math.min(Math.abs(lie - lying), dt / 0.9);
      again = true;
    }
    if (mode === 'motors' && command.some(Boolean)) {
      run(dt);
      // A center frame that's being tilted goes to the end of its travel and comes back, so it can be watched.
      if (stopped && command[2] === command[3]) {
        command[2] = command[3] = -command[2];
        showMotors();
      }
      again = true;
    }
    return again;
  });
  s.beforeDraw(place);

  slider.addEventListener('input', () => {
    opening = -1;
    target = Number(slider.value) / 100;
    readout.textContent = `${slider.value}%`;
    s.wake();
  });

  // --- the two views -----------------------------------------------------------------------------------
  function setMode(next: 'apart' | 'motors') {
    mode = next;
    opening = -1;
    modes.forEach((m) => m.setAttribute('aria-pressed', String(m.dataset.mode === mode)));
    panels.apart.hidden = mode !== 'apart';
    panels.motors.hidden = mode !== 'motors';
    if (mode === 'motors') {
      // The gears only mesh with the module together.
      target = 0;
    } else {
      // Back to the pose the CAD has, at whatever the slider says.
      command.fill(0);
      for (const b of bodies) b.angle = 0;
      at.x = at.y = heading = 0;
      target = Number(slider.value) / 100;
      setCovers(false);
      showMotors();
    }
    s.wake();
  }
  modes.forEach((m) => m.addEventListener('click', () => setMode(m.dataset.mode as 'apart' | 'motors')));

  function showMotors() {
    throttles.forEach((throttle, i) =>
      throttle.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.way) === command[i]))),
    );
    // A preset stays lit while the motors match it, either way round for the two that tilt.
    const now = command.join(',');
    const flipped = [command[0], command[1], -command[2], -command[3]].join(',');
    presets.forEach((p) => p.setAttribute('aria-pressed', String(p.dataset.set === now || (command[2] === command[3] && p.dataset.set === flipped))));
    stopped = false;
    does.textContent = describe();
    s.wake();
  }
  throttles.forEach((throttle, i) =>
    throttle.querySelectorAll<HTMLButtonElement>('button').forEach((b) =>
      b.addEventListener('click', () => {
        command[i] = Number(b.dataset.way);
        showMotors();
      }),
    ),
  );
  presets.forEach((p) =>
    p.addEventListener('click', () => {
      p.dataset.set!.split(',').forEach((way, i) => (command[i] = Number(way)));
      showMotors();
    }),
  );

  function setCovers(hide: boolean) {
    covers.setAttribute('aria-pressed', String(hide));
    covers.textContent = hide ? 'Show the frame' : 'Hide the frame';
    for (const skin of skins) skin.body.visible = !(hide && COVERS.includes(data.groups[skin.group].label));
    s.invalidate();
  }
  covers.addEventListener('click', () => setCovers(covers.getAttribute('aria-pressed') !== 'true'));

  // --- pointing at a group -----------------------------------------------------------------------------
  function show() {
    const group = pointed !== NONE ? pointed : pinned;
    for (const skin of skins) {
      const on = skin.group === group;
      skin.body.material = on ? s.lit[skin.tone] : s.solid[skin.tone];
      if (skin.lines) skin.lines.material = on ? s.litLine : s.line;
    }
    names.forEach((name, i) => {
      name.classList.toggle('on', i === group);
      name.setAttribute('aria-pressed', String(i === pinned));
    });
    say.textContent = group === NONE ? idle : names[group]?.dataset.note || data.groups[group].label;
    stage.classList.toggle('over-part', pointed !== NONE);
    s.invalidate();
  }

  function point(group: number) {
    if (group === pointed) return;
    pointed = group;
    show();
  }

  const pick = (e: PointerEvent) =>
    (s.ray(e).intersectObjects(meshes, false).find((hit) => hit.object.visible)?.object.userData.group as number | undefined) ?? NONE;
  s.pointer.hover = (e) => point(e ? pick(e) : NONE);
  // A tap or click on a part keeps it lit; one on empty space lets go. Dragging still turns the view.
  let pressed = { x: 0, y: 0, group: NONE };
  s.pointer.press = (e) => {
    opening = -1;
    pressed = { x: e.clientX, y: e.clientY, group: pick(e) };
    return false;
  };
  s.pointer.release = (e) => {
    if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 6) return;
    pinned = pressed.group === pinned ? NONE : pressed.group;
    show();
  };

  names.forEach((name, i) => {
    name.addEventListener('pointerenter', () => point(i));
    name.addEventListener('pointerleave', () => point(NONE));
    name.addEventListener('focus', () => point(i));
    name.addEventListener('blur', () => point(NONE));
    name.addEventListener('click', () => {
      pinned = pinned === i ? NONE : i;
      show();
    });
  });

  does.textContent = describe();
  place();
  s.start();
  s.wake();
}
