import { Direction } from '../domain/types.js';
import { MIN_SLOT_PCT, configuredSeams, sameSeam, seamAt, seamRange } from '../domain/layout/seams.js';
import { Logger, describeLocation } from '../utils/logger.js';

const round = (pct) => Math.round(pct * 100) / 100;

/**
 * Frame of a resized tile → moved seams. Issues no window commands: the Engine previews the adjustments, and the
 * Reconciler moves the neighbours (never the grabbed window).
 *
 * The sides being resized are found from the frame, not the grab op, so keyboard resizing works the same way: a
 * side whose edge left its position at grab begin is resized from then on. Sides on the work-area border have no
 * seam and are left to snap back.
 */
export class ResizeSession {
    /**
     * @param {object} deps
     * @param {number} deps.id grabbed window
     * @param {object} deps.loc its Location
     * @param {string|null} deps.key layout key of the location (null: nothing is stored)
     * @param {number} deps.slot its slot
     * @param {number[]} deps.ids window ids by slot at grab begin
     * @param {object} deps.configured configured Layout for the window count
     * @param {object} deps.adjusted Layout the location shows at grab begin
     * @param {Array} deps.adjustments stored adjustments of the location, oldest first
     * @param {{x:number, y:number, width:number, height:number}} deps.frame frame at grab begin
     * @param {{x:number, y:number, width:number, height:number}} deps.workArea
     * @param {{inner:number, outer:number}} deps.gaps
     * @param {(id: number) => object|null} deps.sizeLimits size limits of a window ({min, max}, null where unknown)
     */
    constructor({ id, loc, key, slot, ids, configured, adjusted, adjustments, frame, workArea, gaps, sizeLimits }) {
        this.id = id;
        this.loc = loc;
        this.key = key;
        this._slot = slot;
        this._ids = ids;
        this._configured = configured;
        this._adjusted = adjusted;
        this._stored = adjustments;
        this._start = frame;
        this._workArea = workArea;
        this._gaps = gaps;
        this._sizeLimits = sizeLimits;
        this._sides = new Map(); // Direction -> { seams, range } once the side is being resized
        this._positions = new Map(); // Direction -> pos
    }

    /**
     * @param {{x:number, y:number, width:number, height:number}} frame current frame of the grabbed window
     * @returns {boolean} whether a seam moved
     */
    update(frame) {
        let changed = false;
        for (const [side, edge] of Object.entries(edgesOf(frame))) {
            if (!this._sides.has(side)) {
                if (Math.abs(edge - edgesOf(this._start)[side]) < 1) continue;
                this._sides.set(side, this._side(side));
            }
            const entry = this._sides.get(side);
            if (!entry) continue;
            const pos = round(Math.min(entry.range.max, Math.max(entry.range.min, this._toPct(side, edge))));
            if (this._positions.get(side) === pos) continue;
            this._positions.set(side, pos);
            changed = true;
        }
        return changed;
    }

    /** @returns {Array} adjustments for the moved seams; empty when none moved */
    adjustments() {
        const result = [];
        for (const [side, pos] of this._positions) {
            // A seam back at its configured position is stored too: it replaces an earlier adjustment.
            for (const seam of this._sides.get(side).seams) {
                result.push(Object.freeze({ axis: seam.axis, at: seam.at, from: seam.from, to: seam.to, pos }));
            }
        }
        return result;
    }

    /** Seams behind a side and the range they may move in; null for a side on the work-area border. */
    _side(side) {
        const seam = seamAt(this._adjusted, this._slot, side);
        if (!seam) {
            Logger.debug(`ResizeSession: window ${this.id} ${side} side lies on the border; it snaps back`);
            return null;
        }
        const seams = configuredSeams(this._configured, seam);
        const others = this._stored.filter((a) => !seams.some((s) => sameSeam(s, a)));
        const range = seamRange(this._configured, others, seams, (slot, axis) => this._minPct(slot, axis));
        if (!range) {
            Logger.debug(`ResizeSession: window ${this.id} ${side} seam cannot move`);
            return null;
        }
        Logger.debug(
            `ResizeSession: window ${this.id} resizes ${side} at ${describeLocation(this.loc)}: ` +
                `${seams.length} seam(s), slots [${seam.before}] | [${seam.after}], ` +
                `range ${round(range.min)}…${round(range.max)}`,
        );
        return { seams, range };
    }

    /** Minimum size of a slot along an axis: its window's own minimum including gaps, at least MIN_SLOT_PCT. */
    _minPct(slot, axis) {
        const limits = this._sizeLimits(this._ids[slot]);
        const size = axis === 'x' ? this._workArea.width : this._workArea.height;
        const min = axis === 'x' ? limits?.min?.width : limits?.min?.height;
        if (!(min > 0) || !(size > 0)) return MIN_SLOT_PCT;
        return Math.max(MIN_SLOT_PCT, ((min + this._gaps.inner + this._gaps.outer) / size) * 100);
    }

    /** Seam position, in percent of the work area, of a frame edge: the seam lies half an inner gap outside. */
    _toPct(side, edge) {
        const half = this._gaps.inner / 2;
        const { x, y, width, height } = this._workArea;
        switch (side) {
            case Direction.LEFT: return ((edge - half - x) / width) * 100;
            case Direction.RIGHT: return ((edge + half - x) / width) * 100;
            case Direction.UP: return ((edge - half - y) / height) * 100;
            default: return ((edge + half - y) / height) * 100;
        }
    }
}

function edgesOf(frame) {
    return {
        [Direction.LEFT]: frame.x,
        [Direction.RIGHT]: frame.x + frame.width,
        [Direction.UP]: frame.y,
        [Direction.DOWN]: frame.y + frame.height,
    };
}
