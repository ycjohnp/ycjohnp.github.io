// The braille demo on the embosser page (src/components/BrailleCams.astro). Type a word and it shows the
// cells, then presses them the way the machine does. Everything about the order comes from the firmware
// (Code/embosser-final-code.ino in the embosser repo):
//
//   - A line is printed in three passes, one for each row of dots.
//   - The two pins sit two dot columns apart. Within a pass the firmware takes four columns (two cells) at a
//     time, starting from the END of the line: one press for columns p and p-2, a shift of one column, then
//     a press for p-1 and p-3.
//   - print_code turns the servo to 30 for "10" (first pin only), 90 for "11", 140 for "00", 180 for "01",
//     and each press goes down twice.
//
// The cam outlines are the sketches in the two SolidWorks parts, "Print head gear wheels 0101 V2" and
// "... 0011 V2": 17 mm across, cut back to 15 mm where a pin is let up, with straight ramps between. Read in
// 80° steps the cut-backs spell the part names (0 = cut back, 1 = full). The firmware's order 10, 11, 00, 01
// works out on one shaft if the 0011 cam faces the other way, which is how it is drawn here. How far the
// shaft really turns per servo unit isn't in the code, so the drawing turns 80° per position.
//
// The dot patterns are standard braille (the firmware's own table has a couple of slips in it).
//
// The top half of this file is plain functions with no DOM in them, so the component can also call them at
// build time to draw the starting state.

// --- braille ---------------------------------------------------------------------------------------------

// Dots are numbered 1-3 down the left column and 4-6 down the right.
const LETTERS: Record<string, string> = {
  a: '1', b: '12', c: '14', d: '145', e: '15', f: '124', g: '1245', h: '125', i: '24', j: '245',
  k: '13', l: '123', m: '134', n: '1345', o: '135', p: '1234', q: '12345', r: '1235', s: '234', t: '2345',
  u: '136', v: '1236', w: '2456', x: '1346', y: '13456', z: '1356',
};
const SIGNS = { comma: '2', period: '256', capital: '6', number: '3456', letter: '56' };
const DIGITS = 'jabcdefghi'; // 0 is j, 1 is a, and so on, after a number sign

/** One braille cell: dots[row][column], and what to write under it. */
export interface Cell {
  dots: boolean[][];
  label: string;
}

function cell(pattern: string, label: string): Cell {
  const dots = [0, 1, 2].map(() => [false, false]);
  for (const d of pattern) dots[(Number(d) - 1) % 3][Number(d) > 3 ? 1 : 0] = true;
  return { dots, label };
}

/** Keeps only what the machine prints: letters, digits, spaces, commas and periods. */
export const clean = (text: string) => text.replace(/[^A-Za-z0-9 ,.]/g, '');

export function cellsFor(text: string): Cell[] {
  const cells: Cell[] = [];
  let inNumber = false;
  for (const ch of clean(text)) {
    if (/[0-9]/.test(ch)) {
      if (!inNumber) cells.push(cell(SIGNS.number, 'num'));
      inNumber = true;
      cells.push(cell(LETTERS[DIGITS[Number(ch)]], ch));
      continue;
    }
    const lower = ch.toLowerCase();
    // After digits, a to j would read as more digits, so they get a letter sign first.
    if (inNumber && lower >= 'a' && lower <= 'j') cells.push(cell(SIGNS.letter, 'ltr'));
    inNumber = false;
    if (ch === ' ') cells.push(cell('', ''));
    else if (ch === ',') cells.push(cell(SIGNS.comma, ','));
    else if (ch === '.') cells.push(cell(SIGNS.period, '.'));
    else {
      if (ch !== lower) cells.push(cell(SIGNS.capital, 'cap'));
      cells.push(cell(LETTERS[lower], ch));
    }
  }
  // The firmware works in pairs of cells, and pads an odd line with an empty one.
  if (cells.length % 2) cells.push(cell('', ''));
  return cells;
}

/** The four camshaft positions, in the order the servo reaches them. */
export const POSITIONS = [
  { servo: 30, right: true, left: false, holds: 'the right pin' },
  { servo: 90, right: true, left: true, holds: 'both pins' },
  { servo: 140, right: false, left: false, holds: 'neither pin' },
  { servo: 180, right: false, left: true, holds: 'the left pin' },
];
/** Where the camshaft waits before the first press. */
const REST = 2;

/** One press of the head: which row, the dot column under each pin, and the camshaft position. */
export interface Press {
  row: number;
  right: number;
  left: number;
  position: number;
}

export function pressesFor(cells: Cell[]): Press[] {
  const presses: Press[] = [];
  const columns = cells.length * 2;
  for (let row = 0; row < 3; row++) {
    const line = cells.flatMap((c) => c.dots[row]);
    for (let p = columns - 1; p >= 3; p -= 4) {
      for (const right of [p, p - 1]) {
        const left = right - 2;
        presses.push({ row, right, left, position: POSITIONS.findIndex((q) => q.right === line[right] && q.left === line[left]) });
      }
    }
  }
  return presses;
}

// --- the cams --------------------------------------------------------------------------------------------

const FULL = 8.5; // mm, the 17 mm circle
const CUT = 7.5; // mm, the 15 mm circle
/** Each cut-back as [ramp starts, cut from, cut to, ramp ends], in degrees round the sketch. */
const CAMS = {
  // "0101": two cut-backs, opposite-ish. Over the left pin.
  left: { cuts: [[0, 10.25, 69.75, 80], [160, 170.25, 229.75, 240]], facing: 1, first: 40 },
  // "0011": one long cut-back. Over the right pin, facing the other way.
  right: { cuts: [[0, 20.4, 139.6, 160]], facing: -1, first: 260 },
};
export type Side = keyof typeof CAMS;
/** How far the shaft turns between neighboring positions, in degrees. */
const TURN = 80;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Distance from the shaft to a straight ramp between two points on the outline, along the ray at `angle`. */
function ramp(r1: number, a1: number, r2: number, a2: number, angle: number) {
  const x1 = r1 * Math.cos(rad(a1));
  const y1 = r1 * Math.sin(rad(a1));
  const dx = r2 * Math.cos(rad(a2)) - x1;
  const dy = r2 * Math.sin(rad(a2)) - y1;
  return (x1 * dy - y1 * dx) / (Math.cos(rad(angle)) * dy - Math.sin(rad(angle)) * dx);
}

/** The cam's radius at an angle round it, as it sits on the shaft (so the right cam is already flipped). */
export function radius(side: Side, angle: number) {
  const cam = CAMS[side];
  let a = ((cam.facing > 0 ? angle : 180 - angle) % 360 + 360) % 360;
  for (const [up, from, to, back] of cam.cuts) {
    if (a >= from && a <= to) return CUT;
    if (a > up && a < from) return ramp(FULL, up, CUT, from, a);
    if (a > to && a < back) return ramp(CUT, to, FULL, back, a);
  }
  return FULL;
}

/** The cam's outline as an SVG path in millimetres, shaft at the origin, y down. */
export function outline(side: Side) {
  const angles = new Set<number>();
  for (let a = 0; a < 360; a += 2) angles.add(a);
  // The corners, exactly, so the ramps come out straight.
  for (const cut of CAMS[side].cuts) for (const a of cut) angles.add(CAMS[side].facing > 0 ? a : (540 - a) % 360);
  const points = [...angles].sort((a, b) => a - b).map((a) => {
    const r = radius(side, a);
    return `${(r * Math.cos(rad(a))).toFixed(3)} ${(-r * Math.sin(rad(a))).toFixed(3)}`;
  });
  return `M${points.join('L')}Z`;
}

/** The angle round the cam that points down at the pin when the shaft is at `shaft` (0 to 3, in positions). */
const facingDown = (side: Side, shaft: number) => CAMS[side].first + TURN * shaft;
/** How far to turn the outline (SVG degrees) for that. */
export const turned = (side: Side, shaft: number) => 90 + facingDown(side, shaft);
/** How far below the shaft the cam reaches there, which is where the top of the pin sits. */
export const reach = (side: Side, shaft: number) => radius(side, facingDown(side, shaft));

// --- the two drawings ------------------------------------------------------------------------------------

/** The printhead drawing, in millimetres. Cams 17 mm across; everything below them is schematic. */
export const HEAD = {
  view: [-27, -11.5, 54, 44.5],
  shaft: { left: -13, right: 13 } as Record<Side, number>,
  full: FULL,
  pin: 14.7, // length drawn, top of the head to the tip
  block: [12.5, 6], // the guide the pins slide in: top and height
  paper: 27.2,
  dot: 0.35, // how far a held pin goes into the paper; the dots measured 0.32 mm
};
/** How far the head comes down in a press. */
const TRAVEL = HEAD.paper + HEAD.dot - (FULL + HEAD.pin);

/** The paper drawing, in millimetres: 2.5 mm between dots and 6 mm between cells. */
const DOT = 2.5;
const CELL = 6;
const MARGIN = 3.2;
const TOP = 7.5;
export const dotX = (column: number) => MARGIN + Math.floor(column / 2) * CELL + (column % 2) * DOT;
export const dotY = (row: number) => TOP + row * DOT;
export const paperSize = (cells: number) => [2 * MARGIN + Math.max(0, cells - 1) * CELL + DOT, TOP + 2 * DOT + 8];
/** The most the paper drawing is enlarged, in pixels per millimetre. A long word shrinks to fit instead. */
export const PAPER_SCALE = 11;

const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

/** Everything inside the paper's <svg>: a mark for every dot position, the letters, and the head marker. */
export function paperMarkup(cells: Cell[]) {
  const parts: string[] = [];
  cells.forEach((c, i) => {
    c.dots.forEach((pair, row) =>
      pair.forEach((dot, k) => {
        const at = `cx="${dotX(2 * i + k).toFixed(2)}" cy="${dotY(row)}"`;
        parts.push(dot ? `<circle class="dot" data-at="${row}-${2 * i + k}" ${at} r="0.75"/>` : `<circle class="blank" ${at} r="0.22"/>`);
      }),
    );
    if (c.label) parts.push(`<text class="letter" x="${(dotX(2 * i) + DOT / 2).toFixed(2)}" y="${TOP + 2 * DOT + 5.4}">${escape(c.label)}</text>`);
  });
  // The head: a bar over the row with a stem down to the dot under each pin.
  parts.push(
    '<g class="head" hidden><path class="bar"/><circle class="over left" r="1.3"/><circle class="over right" r="1.3"/></g>',
  );
  return parts.join('');
}

// --- in the browser --------------------------------------------------------------------------------------

/** When, within one press, things happen (as fractions of the press). The head goes down twice. */
const TURNED = 0.34;
const DOWN = [
  [0.36, 0.5, 0.6],
  [0.62, 0.74, 0.84],
];
/** Presses a second while playing. The real machine waits two seconds at each position. */
const RATE = 0.9;

const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function mount(root: HTMLElement) {
  const input = root.querySelector<HTMLInputElement>('input')!;
  const paper = root.querySelector<SVGSVGElement>('.paper svg')!;
  const head = root.querySelector<SVGGElement>('.printhead .moving')!;
  const sheet = root.querySelector<SVGPathElement>('.printhead .sheet')!;
  const cams = { left: root.querySelector<SVGGElement>('.cam.left')!, right: root.querySelector<SVGGElement>('.cam.right')! };
  const pins = { left: root.querySelector<SVGGElement>('.pin.left')!, right: root.querySelector<SVGGElement>('.pin.right')! };
  const angles = [...root.querySelectorAll<HTMLElement>('.angles li')];
  const toggle = root.querySelector<HTMLButtonElement>('.toggle')!;
  const back = root.querySelector<HTMLButtonElement>('.back')!;
  const forward = root.querySelector<HTMLButtonElement>('.forward')!;
  const bar = root.querySelector<HTMLElement>('.rows')!;
  const rows = [...root.querySelectorAll<HTMLButtonElement>('.row')];
  const fills = rows.map((r) => r.querySelector<HTMLElement>('.fill')!);
  const say = root.querySelector<HTMLElement>('.say')!;
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  let cells: Cell[] = [];
  let presses: Press[] = [];
  let dots: { el: SVGCircleElement; by: number }[] = [];
  let marker: { group: SVGGElement; bar: SVGPathElement; left: SVGCircleElement; right: SVGCircleElement } | null = null;
  // How many presses are done, counting part-way through the one under way.
  let at = 0;
  let playing = false;
  // Playing stops when `at` gets here: the end, or the next whole press when stepping.
  let until = 0;
  let last = 0;
  let frame = 0;
  let shown = '';

  function layout() {
    cells = cellsFor(input.value);
    presses = pressesFor(cells);
    const [w, h] = paperSize(cells.length);
    paper.setAttribute('viewBox', `0 0 ${w.toFixed(1)} ${h}`);
    paper.style.maxWidth = `${Math.round(w * PAPER_SCALE)}px`;
    paper.innerHTML = paperMarkup(cells);
    paper.setAttribute('aria-label', cells.length ? `The braille for "${clean(input.value)}", ${cells.length} cells` : 'No cells yet');
    adopt();
    at = 0;
    shown = '';
  }

  /** Find the pieces of the paper drawing, and work out which press makes each dot. */
  function adopt() {
    const made = new Map<string, number>();
    presses.forEach((p, i) => {
      made.set(`${p.row}-${p.right}`, i);
      made.set(`${p.row}-${p.left}`, i);
    });
    dots = [...paper.querySelectorAll<SVGCircleElement>('.dot')].map((el) => ({ el, by: made.get(el.dataset.at!)! }));
    const group = paper.querySelector<SVGGElement>('.head');
    marker = group && {
      group,
      bar: group.querySelector<SVGPathElement>('.bar')!,
      left: group.querySelector<SVGCircleElement>('.left')!,
      right: group.querySelector<SVGCircleElement>('.right')!,
    };
  }

  function draw() {
    const n = presses.length;
    const i = Math.max(0, Math.min(Math.floor(at), n - 1));
    const f = n ? at - i : 0;
    const now = presses[i];
    const before = presses[i - 1];
    const moved = ease(f / TURNED);

    // The camshaft turns from the last position to this one, and the pins ride the cams.
    const shaft = n ? mix(before ? before.position : REST, now.position, moved) : REST;
    let depth = 0;
    for (const [start, bottom, up] of DOWN) {
      if (f > start && f < up) depth = f < bottom ? ease((f - start) / (bottom - start)) : 1 - ease((f - bottom) / (up - bottom));
    }
    const dip = depth * TRAVEL;
    head.setAttribute('transform', `translate(0 ${dip.toFixed(3)})`);
    let path = `M${HEAD.view[0]} ${HEAD.paper}`;
    for (const side of ['left', 'right'] as Side[]) {
      const r = reach(side, shaft);
      cams[side].setAttribute('transform', `translate(${HEAD.shaft[side]} 0) rotate(${turned(side, shaft).toFixed(2)})`);
      pins[side].setAttribute('transform', `translate(${HEAD.shaft[side]} ${r.toFixed(3)})`);
      pins[side].classList.toggle('held', r > (FULL + CUT) / 2);
      // The paper gives under a pin that is held down.
      const into = Math.max(0, r + HEAD.pin + dip - HEAD.paper);
      const x = HEAD.shaft[side];
      path += `L${x - 1.7} ${HEAD.paper}Q${x} ${(HEAD.paper + 2 * into).toFixed(3)} ${x + 1.7} ${HEAD.paper}`;
    }
    sheet.setAttribute('d', `${path}L${HEAD.view[0] + HEAD.view[2]} ${HEAD.paper}`);

    // The paper: dots made so far, and the head over the two it is on now. Stopped between presses, it
    // stays on the press just made; otherwise it slides along the row to the next one.
    const whole = Number.isInteger(at);
    const resting = whole && at > 0;
    const on = resting ? presses[at - 1] : now;
    const pressed = f >= DOWN[0][1];
    for (const d of dots) d.el.classList.toggle('made', d.by < i || (d.by === i && pressed));
    if (marker) {
      marker.group.toggleAttribute('hidden', !n);
      if (n) {
        const from = resting ? on : before && before.row === now.row ? before : now;
        const xr = mix(dotX(from.right), dotX(on.right), moved);
        const xl = mix(dotX(from.left), dotX(on.left), moved);
        const y = dotY(on.row);
        marker.bar.setAttribute('d', `M${xl.toFixed(2)} ${TOP - 1.7}V${TOP - 4.2}H${xr.toFixed(2)}V${TOP - 1.7}`);
        for (const [el, x, held] of [[marker.left, xl, POSITIONS[on.position].left], [marker.right, xr, POSITIONS[on.position].right]] as const) {
          el.setAttribute('cx', x.toFixed(2));
          el.setAttribute('cy', String(y));
          el.classList.toggle('held', held);
        }
      }
    }

    // The words: which press this is and what it does.
    const j = !n ? -1 : whole ? at - 1 : i;
    const position = j >= 0 ? presses[j].position : -1;
    const lit = !n || at === 0 ? -1 : on.position;
    angles.forEach((li, k) => li.classList.toggle('on', k === lit));
    const perRow = n / 3;
    rows.forEach((_, r) => (fills[r].style.transform = `scaleX(${n ? Math.min(1, Math.max(0, (at - r * perRow) / perRow)).toFixed(4) : 0})`));
    const key = `${n}:${j}:${at >= n}`;
    if (key !== shown) {
      shown = key;
      rows.forEach((el, r) => el.classList.toggle('on', n > 0 && r === presses[Math.max(j, 0)].row));
      if (!n) say.textContent = 'Type something above to see it embossed.';
      else if (j < 0) say.textContent = `${n} presses to emboss this: three passes along the line, one for each row of dots.`;
      else {
        const p = POSITIONS[position];
        const made = Number(p.left) + Number(p.right);
        const result = made === 2 ? 'two dots' : made === 1 ? 'one dot' : 'no dots';
        const done = at >= n ? ' That is the last one.' : '';
        say.textContent = `Row ${presses[j].row + 1}, press ${(j % perRow) + 1} of ${perRow}. Servo to ${p.servo}°, which holds ${p.holds}: ${result}.${done}`;
      }
    }
    back.disabled = at <= 0;
    forward.disabled = at >= n;
  }

  function tick(now: number) {
    frame = 0;
    // A frame's time can be a hair before the moment play was pressed, so never step backwards.
    const dt = Math.min(Math.max(0, (now - last) / 1000), 0.1);
    last = now;
    if (playing) {
      at = Math.min(until, at + dt * RATE);
      if (at >= until) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    }
    draw();
  }

  function setPlaying(on: boolean) {
    playing = on;
    root.toggleAttribute('data-playing', on);
    toggle.setAttribute('aria-label', on ? 'Pause' : 'Play');
    // A screen reader hears about each press only when stepping, not all through a run.
    say.setAttribute('aria-live', on && until === presses.length ? 'off' : 'polite');
    if (on && !frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  /** Jump straight to a whole number of presses done. */
  function jump(to: number) {
    setPlaying(false);
    at = Math.min(presses.length, Math.max(0, to));
    draw();
  }

  function play(from = at) {
    if (!presses.length) return;
    at = from >= presses.length ? 0 : from;
    until = presses.length;
    setPlaying(true);
  }

  toggle.addEventListener('click', () => (playing ? setPlaying(false) : play()));
  back.addEventListener('click', () => jump(Number.isInteger(at) ? at - 1 : Math.floor(at)));
  forward.addEventListener('click', () => {
    const next = Math.floor(at) + 1;
    // Stepping plays the one press, unless the visitor has asked for less motion.
    if (still.matches) return jump(next);
    until = Math.min(presses.length, next);
    setPlaying(true);
  });

  // Drag along the three rows to scrub. Each row is a third of the presses.
  function scrub(e: PointerEvent) {
    const box = bar.getBoundingClientRect();
    at = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * presses.length;
    draw();
  }
  let resume = false;
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !presses.length) return;
    bar.setPointerCapture(e.pointerId);
    resume = playing && until === presses.length;
    setPlaying(false);
    scrub(e);
  });
  bar.addEventListener('pointermove', (e) => bar.hasPointerCapture(e.pointerId) && scrub(e));
  bar.addEventListener('pointerup', (e) => {
    if (!bar.hasPointerCapture(e.pointerId)) return;
    bar.releasePointerCapture(e.pointerId);
    if (resume) play();
  });
  // From the keyboard: Enter on a row plays it from its start, and the arrow keys step a press.
  rows.forEach((row, r) => {
    row.addEventListener('click', (e) => {
      if (e.detail !== 0) return;
      play((r * presses.length) / 3);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') forward.click();
      else if (e.key === 'ArrowLeft') back.click();
      else return;
      e.preventDefault();
    });
  });

  // Typing redraws the cells straight away and starts the presses over once the typing pauses.
  let typing = 0;
  input.addEventListener('input', () => {
    const kept = clean(input.value);
    if (kept !== input.value) input.value = kept;
    setPlaying(false);
    layout();
    draw();
    clearTimeout(typing);
    if (!still.matches) typing = window.setTimeout(() => play(0), 500);
  });

  // The component drew the starting word at build time; pick that up rather than drawing it again.
  cells = cellsFor(input.value);
  presses = pressesFor(cells);
  adopt();
  draw();
  root.setAttribute('data-ready', '');

  // Play it through once when it first comes into view, unless the visitor has asked for less motion.
  if (!still.matches) {
    const start = () => {
      const box = root.getBoundingClientRect();
      if (box.top > window.innerHeight * 0.75 || box.bottom < 0) return;
      window.removeEventListener('scroll', start);
      if (at === 0 && !playing) play(0);
    };
    window.addEventListener('scroll', start, { passive: true });
    start();
  }
}
