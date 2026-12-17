import { Direction } from '../types.js';
import { Layout, ScreenEstate } from './layout.js';
import { LayoutValidator } from './validators.js';

const EPSILON = 0.01;

/** Smallest size, in percent of the work area, a resize leaves to a slot. */
export const MIN_SLOT_PCT = 10;

/**
 * Seams: the lines between slots of a layout, and how the user moved them.
 *
 * A seam is the connected part of a line between slots: the slots ending on the line (`before`: left or above it)
 * and the slots starting on it (`after`), joined through overlapping spans. It stops where another seam crosses the
 * line. Axis 'x' is a vertical line at x = `at`, spanning `from`…`to` on y; axis 'y' a horizontal one.
 *
 * Seam: { axis, at, from, to, before: number[], after: number[] }
 *
 * An Adjustment moves a seam of the configured layouts: { axis, at, from, to, pos }. It applies to every layout with
 * a seam on the same axis, at the same configured position, whose span overlaps its own, so it carries over between
 * window counts. Adjustments are applied newest first; one that would leave a slot below MIN_SLOT_PCT, or the
 * slots no longer tiling the work area (seams carried over from other layouts can cross), is skipped.
 */

const SIDES = {
    [Direction.LEFT]: { axis: 'x', own: 'l', after: true },
    [Direction.RIGHT]: { axis: 'x', own: 'r', after: false },
    [Direction.UP]: { axis: 'y', own: 't', after: true },
    [Direction.DOWN]: { axis: 'y', own: 'b', after: false },
};

/** @returns {{l:number, r:number, t:number, b:number}} edges of an estate in percent */
function edgesOf(estate) {
    return {
        l: estate.pct_x,
        r: estate.pct_x + estate.pct_w,
        t: estate.pct_y,
        b: estate.pct_y + estate.pct_h,
    };
}

const near = (a, b) => Math.abs(a - b) < EPSILON;
const overlaps = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0) > EPSILON;

/** Start, end and span of an edge list entry on a seam's axis. */
function axisEdges(axis) {
    return axis === 'x'
        ? { start: 'l', end: 'r', spanFrom: 't', spanTo: 'b' }
        : { start: 't', end: 'b', spanFrom: 'l', spanTo: 'r' };
}

/**
 * Seam through one side of a slot, computed on edge lists so it works on adjusted layouts too.
 * @param {Array<{l:number, r:number, t:number, b:number}>} edges by slot
 * @returns {object|null} Seam, or null on the work-area border
 */
function seamOfEdges(edges, slot, side) {
    const info = SIDES[side];
    const source = edges[slot];
    if (!info || !source) return null;
    const { start, end, spanFrom, spanTo } = axisEdges(info.axis);
    const at = source[info.own];
    if (near(at, 0) || near(at, 100)) return null;

    const before = new Set();
    const after = new Set();
    (info.after ? after : before).add(slot);
    // Breadth-first along the line: a slot joins when its span overlaps a slot on the other side.
    const queue = [slot];
    while (queue.length > 0) {
        const current = queue.shift();
        const currentIsBefore = before.has(current);
        const other = currentIsBefore ? after : before;
        const key = currentIsBefore ? start : end;
        edges.forEach((e, i) => {
            if (other.has(i) || !near(e[key], at)) return;
            if (!overlaps(e[spanFrom], e[spanTo], edges[current][spanFrom], edges[current][spanTo])) return;
            other.add(i);
            queue.push(i);
        });
    }

    const members = [...before, ...after].map((i) => edges[i]);
    return {
        axis: info.axis,
        at,
        from: Math.min(...members.map((e) => e[spanFrom])),
        to: Math.max(...members.map((e) => e[spanTo])),
        before: [...before].sort((a, b) => a - b),
        after: [...after].sort((a, b) => a - b),
    };
}

/**
 * @param {Layout} layout
 * @param {number} slot
 * @param {string} side Direction naming the slot's side
 * @returns {object|null} Seam, or null when that side lies on the work-area border
 */
export function seamAt(layout, slot, side) {
    return seamOfEdges(layout.estates.map(edgesOf), slot, side);
}

/** @returns {Array} every seam of a layout */
export function seamsOf(layout) {
    const edges = layout.estates.map(edgesOf);
    const seams = new Map();
    edges.forEach((_e, slot) => {
        for (const side of [Direction.RIGHT, Direction.DOWN]) {
            const seam = seamOfEdges(edges, slot, side);
            if (seam) seams.set(`${seam.axis}|${seam.before.join(',')}|${seam.after.join(',')}`, seam);
        }
    });
    return [...seams.values()];
}

/** @returns {boolean} whether an adjustment (or seam) names the same configured seam as `seam` */
export function sameSeam(seam, other) {
    return seam.axis === other.axis && near(seam.at, other.at) && overlaps(seam.from, seam.to, other.from, other.to);
}

function moveSeam(edges, seam, pos) {
    const { start, end } = axisEdges(seam.axis);
    for (const slot of seam.before) edges[slot][end] = pos;
    for (const slot of seam.after) edges[slot][start] = pos;
}

function toEstates(edges) {
    return edges.map((e, id) => new ScreenEstate({ id, x: e.l, y: e.t, w: e.r - e.l, h: e.b - e.t }));
}

/** Every slot keeps `minPct` and the slots still tile the work area without overlap or gap. */
function fits(edges, minPct) {
    if (!edges.every((e) => e.r - e.l >= minPct - EPSILON && e.b - e.t >= minPct - EPSILON)) return false;
    try {
        LayoutValidator.validate(toEstates(edges));
        return true;
    } catch {
        return false;
    }
}

/**
 * Edges of a configured layout with the adjustments applied: newest first, each moving every unmoved seam it
 * matches, skipped when a slot would get smaller than `minPct`.
 * @returns {Array<{l:number, r:number, t:number, b:number}>} by slot
 */
function adjustedEdges(layout, adjustments, minPct = MIN_SLOT_PCT) {
    let edges = layout.estates.map(edgesOf);
    if (adjustments.length === 0) return edges;
    const seams = seamsOf(layout);
    const moved = new Set();
    for (let i = adjustments.length - 1; i >= 0; i--) {
        const adjustment = adjustments[i];
        const matches = seams.filter((seam) => !moved.has(seam) && sameSeam(seam, adjustment));
        if (matches.length === 0) continue;
        const trial = edges.map((e) => ({ ...e }));
        for (const seam of matches) moveSeam(trial, seam, adjustment.pos);
        if (!fits(trial, minPct)) continue;
        matches.forEach((seam) => moved.add(seam));
        edges = trial;
    }
    return edges;
}

/**
 * @param {Layout} layout configured layout
 * @param {Array} adjustments oldest first
 * @returns {Layout} the layout with its matching seams moved; the configured layout when nothing applies
 */
export function adjustLayout(layout, adjustments) {
    if (adjustments.length === 0) return layout;
    const edges = adjustedEdges(layout, adjustments);
    const unchanged = edges.every((e, i) => {
        const original = edgesOf(layout.estates[i]);
        return near(e.l, original.l) && near(e.r, original.r) && near(e.t, original.t) && near(e.b, original.b);
    });
    if (unchanged) return layout;
    try {
        return new Layout(toEstates(edges));
    } catch {
        return layout; // never expected: every applied adjustment was checked to keep the layout tiled
    }
}

/**
 * The configured seams behind a seam of the adjusted layout: the seam of each of its slots on the same side in the
 * configured layout. Usually one; several when adjusted seams of different configured positions meet.
 * @param {Layout} configured
 * @param {object} seam Seam of the adjusted layout (same slots)
 * @returns {Array} configured Seams
 */
export function configuredSeams(configured, seam) {
    const [endSide, startSide] = seam.axis === 'x' ? [Direction.RIGHT, Direction.LEFT] : [Direction.DOWN, Direction.UP];
    const found = [];
    const add = (candidate) => {
        if (candidate && !found.some((s) => s.axis === candidate.axis && near(s.at, candidate.at) &&
            s.before.join() === candidate.before.join())) {
            found.push(candidate);
        }
    };
    seam.before.forEach((slot) => add(seamAt(configured, slot, endSide)));
    seam.after.forEach((slot) => add(seamAt(configured, slot, startSide)));
    return found;
}

/**
 * Range the given configured seams can move to together: every slot they move keeps its size between its minimum
 * and maximum, measured against the other adjustments.
 * @param {Layout} configured
 * @param {Array} others adjustments that stay (oldest first)
 * @param {Array} seams configured Seams moved together
 * @param {(slot: number, axis: string) => {min:number, max:number}} sizePct size limits of a slot in percent along
 *   the axis (max: Infinity when unlimited)
 * @returns {{min:number, max:number}|null} null when the seams cannot move at all
 */
export function seamRange(configured, others, seams, sizePct) {
    const edges = adjustedEdges(configured, others);
    let min = 0;
    let max = 100;
    for (const seam of seams) {
        const { start, end } = axisEdges(seam.axis);
        for (const slot of seam.before) {
            const limits = sizePct(slot, seam.axis);
            min = Math.max(min, edges[slot][start] + limits.min);
            max = Math.min(max, edges[slot][start] + limits.max);
        }
        for (const slot of seam.after) {
            const limits = sizePct(slot, seam.axis);
            max = Math.min(max, edges[slot][end] - limits.min);
            min = Math.max(min, edges[slot][end] - limits.max);
        }
    }
    return min <= max + EPSILON ? { min, max: Math.max(min, max) } : null;
}
