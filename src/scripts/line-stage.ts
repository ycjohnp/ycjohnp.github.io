// The 3D stage shared by the site's model viewers (the Tether walk and the exploded module). It draws CAD
// meshes the way the site's line drawings look: pale parts with ink edges in light mode, turned over in dark
// mode, and the accent color only where a viewer asks for it. It handles the camera (drag to orbit, pinch or
// the buttons to zoom, arrow keys), redraws only when something changed, and follows the page's theme.
//
// Meshes come from the packs made by scripts/model/: a JSON manifest that says where each mesh sits in a
// binary file of 16-bit vertices, triangles and feature edges. Models have Z up; everything a viewer adds
// goes in `world`, which is turned to three.js's Y up.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

export interface Pose {
  pos: number[];
  quat: number[];
}

/** One mesh in a pack: where its vertices, triangles and edges are in the binary file. */
export interface PackedMesh {
  low: number[];
  span: number[];
  vertices: number;
  wide: boolean;
  v: number;
  faces: number;
  f: number;
  edges: number;
  e: number;
}

export interface Shape {
  solid: BufferGeometry;
  edges: BufferGeometry | null;
}

// Surface colors by kind of part.
const TONES = {
  light: {
    frame: '#f3f4f6', tool: '#e5e8ec', motor: '#30353d', battery: '#9aa1ab', wood: '#eceef1', metal: '#3c4149',
    plywood: '#f1f2f4', paper: '#fbfbfc', cardboard: '#e2e5e9', petal: '#f8f9fa', wire: '#9299a3',
    gear: '#dde1e6', board: '#cfd4da', chip: '#3a3f47',
  },
  dark: {
    frame: '#2b2f35', tool: '#353a41', motor: '#8d94a0', battery: '#59606a', wood: '#25292e', metal: '#7d848e',
    plywood: '#23262b', paper: '#1d2024', cardboard: '#2e3238', petal: '#202328', wire: '#8a919c',
    gear: '#3b4047', board: '#444a52', chip: '#9aa1ab',
  },
} as const;
export type Tone = keyof (typeof TONES)['light'];
const TONE_NAMES = Object.keys(TONES.light) as Tone[];
/** Thin sheets that are seen from both sides. */
const SHEETS: Tone[] = ['paper', 'petal'];

const CREASE = (38 * Math.PI) / 180;

export interface View {
  azimuth: number;
  elevation: number;
  zoom: number;
}

export interface StageOptions {
  home: View;
  /** The point the camera looks at when zoomed out, in three.js coordinates (Y up). */
  middle: Vector3;
  /** Half the width and half the height the frame has to show at zoom 1, in meters. */
  wide: number;
  tall: number;
  /** Where the camera's aim moves to as the view zooms in, if it should follow something. */
  follow?: (out: Vector3) => Vector3;
  /** The closest and farthest zoom. */
  zoom?: [number, number];
}

/** What a viewer does with the pointer, on top of the camera. */
export interface Pointer {
  /** A press on the stage. Return true to take the drag; otherwise it turns the camera. */
  press?: (e: PointerEvent) => boolean;
  drag?: (dx: number, dy: number, e: PointerEvent) => void;
  hover?: (e: PointerEvent | null) => void;
  release?: (e: PointerEvent) => void;
  /** A key the camera didn't use. Return true if it was handled. */
  key?: (e: KeyboardEvent) => boolean;
}

export function createStage(root: HTMLElement, options: StageOptions) {
  const stage = root.querySelector<HTMLElement>('.stage')!;
  const canvas = root.querySelector<HTMLCanvasElement>('canvas')!;
  const status = root.querySelector<HTMLElement>('.status');

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    if (status) status.textContent = "Your browser couldn't start WebGL, so the 3D model can't be shown here.";
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  // --- materials ---------------------------------------------------------------------------------------
  const solid = {} as Record<Tone, MeshLambertMaterial>;
  const lit = {} as Record<Tone, MeshLambertMaterial>; // the same part while it's pointed at
  for (const tone of TONE_NAMES) {
    const material = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, ...(SHEETS.includes(tone) && { side: DoubleSide }) };
    solid[tone] = new MeshLambertMaterial(material);
    lit[tone] = new MeshLambertMaterial(material);
  }
  const line = new LineBasicMaterial({ transparent: true, opacity: 0.72 });
  const faint = new LineBasicMaterial({ transparent: true, opacity: 0.4 });
  const litLine = new LineBasicMaterial();
  const sky = new HemisphereLight(0xffffff, 0xffffff, 2.3);
  const sun = new DirectionalLight(0xffffff, 1.1);
  sun.position.set(-2, 5, 3);
  const colors = { ink: new Color(), bg: new Color(), accent: new Color(), dark: false };
  const painters: (() => void)[] = [];

  function paint() {
    const css = getComputedStyle(root);
    const read = (name: string, into: Color) => into.set(css.getPropertyValue(name).trim());
    read('--ink', colors.ink);
    read('--bg', colors.bg);
    read('--accent', colors.accent);
    colors.dark = colors.bg.getHSL({ h: 0, s: 0, l: 0 }).l < 0.5;
    const palette = TONES[colors.dark ? 'dark' : 'light'];
    for (const tone of TONE_NAMES) {
      solid[tone].color.set(palette[tone]);
      lit[tone].color.set(palette[tone]).lerp(colors.accent, 0.45);
    }
    line.color.copy(colors.ink);
    faint.color.copy(colors.ink);
    litLine.color.copy(colors.accent);
    sky.groundColor.copy(colors.bg).lerp(colors.ink, colors.dark ? 0.25 : 0.2);
    sky.intensity = colors.dark ? 2.6 : 2.3;
    for (const each of painters) each();
    invalidate();
  }

  // --- scene -------------------------------------------------------------------------------------------
  const scene = new Scene();
  const world = new Group();
  world.rotation.x = -Math.PI / 2;
  scene.add(world, sky, sun);

  /** Unpack every mesh of a pack into a shaded solid and its edge lines. */
  function unpack(meshes: PackedMesh[], bin: ArrayBuffer): Shape[] {
    return meshes.map((m) => {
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
  }

  /** A mesh with its edge lines as a child, placed at `pose`. */
  function part(shape: Shape, tone: Tone, pose: Pose, lines = line) {
    const body = new Mesh(shape.solid, solid[tone]);
    body.position.fromArray(pose.pos);
    body.quaternion.fromArray(pose.quat);
    if (shape.edges) body.add(new LineSegments(shape.edges, lines));
    return body;
  }

  // --- camera ------------------------------------------------------------------------------------------
  const view = { ...options.home };
  const [nearest, farthest] = options.zoom ?? [0.32, 1.5];
  const camera = new PerspectiveCamera(24, 1, 0.02, 60);
  const aim = new Vector3();
  const followed = new Vector3();

  function frame() {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h) return false;
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
    }
    // Far enough back for the width and the height, whichever way the stage is narrower.
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const distance = Math.max(options.wide / (half * camera.aspect), options.tall / half) * view.zoom;
    // Zoomed out, the camera looks at the middle. Zooming in moves its aim onto whatever it follows.
    aim.copy(options.middle);
    if (options.follow) {
      const close = Math.min(1, Math.max(0, (1 - view.zoom) / 0.4));
      aim.lerp(options.follow(followed), close * close * (3 - 2 * close));
    }
    camera.position.set(
      aim.x + distance * Math.sin(view.azimuth) * Math.cos(view.elevation),
      aim.y + distance * Math.sin(view.elevation),
      aim.z + distance * Math.cos(view.azimuth) * Math.cos(view.elevation),
    );
    camera.lookAt(aim);
    camera.updateProjectionMatrix();
    return true;
  }

  // --- drawing -----------------------------------------------------------------------------------------
  const tickers: ((dt: number) => boolean)[] = [];
  const before: (() => void)[] = [];
  const after: (() => void)[] = [];
  let visible = true;
  let pending = 0;
  let last = 0;

  /** Ask for a redraw on the next frame. */
  function invalidate() {
    if (!pending) pending = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    pending = 0;
    // A frame's timestamp can be a little earlier than the clock was when `last` was set, so never go backwards.
    const dt = Math.min(Math.max(now - last, 0) / 1000, 0.1);
    last = now;
    let again = false;
    if (visible) for (const each of tickers) again = each(dt) || again;
    if (again) invalidate();
    draw();
  }

  function draw() {
    for (const each of before) each();
    if (frame()) renderer.render(scene, camera);
    for (const each of after) each();
  }

  // --- pointer and keys --------------------------------------------------------------------------------
  const pointer: Pointer = {};
  const raycaster = new Raycaster();
  const point = new Vector2();
  const touches = new Map<number, { x: number; y: number }>();
  let taken = false;
  let pinch = 0;

  /** A ray from the camera through the pointer, for picking. */
  function ray(e: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    point.set(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
    raycaster.setFromCamera(point, camera);
    return raycaster;
  }

  const spot = new Vector3();
  /** Where a point in the scene lands on the stage, in pixels from its center. */
  function project(at: Vector3, out: Vector2) {
    spot.copy(at).project(camera);
    return out.set((spot.x * stage.clientWidth) / 2, (-spot.y * stage.clientHeight) / 2);
  }

  function zoom(factor: number) {
    view.zoom = Math.min(farthest, Math.max(nearest, view.zoom * factor));
    invalidate();
  }

  function turn(azimuth: number, elevation: number) {
    view.azimuth += azimuth;
    view.elevation = Math.min(1.45, Math.max(0.04, view.elevation + elevation));
    invalidate();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    stage.classList.add('used');
    canvas.setPointerCapture(e.pointerId);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
      taken = false;
      return;
    }
    draw();
    taken = pointer.press?.(e) ?? false;
    stage.classList.add('dragging');
  });

  canvas.addEventListener('pointermove', (e) => {
    const from = touches.get(e.pointerId);
    if (!from) {
      if (e.pointerType === 'mouse') pointer.hover?.(e);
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
    } else if (taken) {
      pointer.drag?.(dx, dy, e);
    } else {
      turn(-dx * 0.006, dy * 0.005);
    }
  });

  function release(e: PointerEvent) {
    touches.delete(e.pointerId);
    pinch = 0;
    if (touches.size) return;
    taken = false;
    stage.classList.remove('dragging');
    pointer.release?.(e);
    if (e.pointerType !== 'mouse') pointer.hover?.(null);
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', (e) => !touches.size && e.pointerType === 'mouse' && pointer.hover?.(null));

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
    if (step) turn(step[0], step[1]);
    else if (e.key === '+' || e.key === '=') zoom(0.8);
    else if (e.key === '-') zoom(1.25);
    else if (!pointer.key?.(e)) return;
    e.preventDefault();
  });

  // The view buttons under the stage, where a viewer has them.
  root.querySelector('.reset')?.addEventListener('click', () => {
    Object.assign(view, options.home);
    invalidate();
  });
  root.querySelector('.closer')?.addEventListener('click', () => zoom(0.8));
  root.querySelector('.farther')?.addEventListener('click', () => zoom(1.25));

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

  return {
    stage,
    canvas,
    renderer,
    scene,
    world,
    camera,
    view,
    colors,
    solid,
    lit,
    line,
    faint,
    litLine,
    pointer,
    unpack,
    part,
    ray,
    project,
    invalidate,
    draw,
    /** Run on every theme change, after the shared materials are recolored. */
    onPaint: (each: () => void) => painters.push(each),
    /** Run each frame while the stage is on screen; return true to keep animating. */
    onTick: (each: (dt: number) => boolean) => tickers.push(each),
    /** Run right before, and right after, every draw. */
    beforeDraw: (each: () => void) => before.push(each),
    afterDraw: (each: () => void) => after.push(each),
    /** Wake the clock, so the first frame after a pause doesn't jump. */
    wake() {
      last = performance.now();
      invalidate();
    },
    /** First paint and draw, then show the canvas. */
    start() {
      paint();
      draw();
      root.setAttribute('data-ready', '');
      status?.remove();
    },
  };
}

export type Stage = NonNullable<ReturnType<typeof createStage>>;
