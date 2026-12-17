import { Direction } from '../domain/types.js';
import { MIN_SLOT_PCT, configuredSeams, sameSeam, seamAt, seamRange } from '../domain/layout/seams.js';
import { Logger, describeLocation } from '../utils/logger.js';

const round = (pct) => Math.round(pct * 100) / 100;

/**
 * Frame of a resized tile → moved seams. Issues no window commands: the Engine previews the adjustments, and the
 * Reconciler moves the neighbours (never the grabbed window).
 *
 * The sides being resized are found from the frame, not the grab op, so keyboard resizing works the same way: a
 * side whose edge left its position at grab begin is resized from then on. A seam moves by as much as its edge
 * moved since grab begin, so a frame that differs from its tile (a client limit, a client still settling) does not
 * make it jump. Sides on the work-area border have no seam and are left to snap back.
 *
 * Every slot a seam moves keeps its size within its window's limits: the size hints where Mutter reports them,
 * and a size Mutter refused during this resize (GNOME 49 reports no size hints) as a minimum from then on.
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
     * @param {(id: number) => {width:number, height:number}|null} deps.refusedSize size a window kept instead of a
     *   smaller one it was asked for, or null
     */
    constructor(deps) {
        this.id = deps.id;
        this.loc = deps.loc;
        this.key = deps.key;
        this.ids = deps.ids;
        this.startFrame = deps.frame;
        this._slot = deps.slot;
        this._configured = deps.configured;
        this._adjusted = deps.adjusted;
        this._stored = deps.adjustments;
        this._workArea = deps.workArea;
        this._gaps = deps.gaps;
        this._sizeLimits = deps.sizeLimits;
        this._refusedSize = deps.refusedSize;
        this._sides = new Map(); // Direction -> { seams, others, at } once the side is being resized, or null
        this._positions = new Map(); // Direction -> pos
        this._refused = new Map(); // WindowId -> { width, height } learned minimum
    }

    /**
     * @param {{x:number, y:number, width:number, height:number}} frame current frame of the grabbed window
     * @returns {boolean} whether a seam moved
     */
    update(frame) {
        this._learnRefusals();
        let changed = false;
        const start = edgesOf(this.startFrame);
        for (const [side, edge] of Object.entries(edgesOf(frame))) {
            if (!this._sides.has(side)) {
                if (Math.abs(edge - start[side]) < 1) continue;
                this._sides.set(side, this._side(side));
            }
            const entry = this._sides.get(side);
            if (!entry) continue;
            const range = this._range(entry);
            if (!range) continue;
            const wanted = entry.at + this._toPct(side, edge - start[side]);
            const pos = round(Math.min(range.max, Math.max(range.min, wanted)));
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

    /** Seams behind a side; null for a side on the work-area border. */
    _side(side) {
        const seam = seamAt(this._adjusted, this._slot, side);
        if (!seam) {
            Logger.debug(`ResizeSession: window ${this.id} ${side} side lies on the border; it snaps back`);
            return null;
        }
        const seams = configuredSeams(this._configured, seam);
        const others = this._stored.filter((a) => !seams.some((s) => sameSeam(s, a)));
        Logger.debug(
            `ResizeSession: window ${this.id} resizes ${side} at ${describeLocation(this.loc)}: ` +
                `${seams.length} seam(s) at ${round(seam.at)}, slots [${seam.before}] | [${seam.after}]`,
        );
        return { seams, others, at: seam.at };
    }

    /**
     * Range of a side's seams, recomputed as refused sizes are learned. It always includes where the seam started,
     * so limits a tile already breaks (a window narrower than its tile) only stop it from moving further.
     */
    _range(entry) {
        const range = seamRange(this._configured, entry.others, entry.seams, (slot, axis) => this._sizePct(slot, axis));
        if (!range) return null;
        return { min: Math.min(range.min, entry.at), max: Math.max(range.max, entry.at) };
    }

    /**
     * Size limits of a slot along an axis, in percent and including gaps: its window's own minimum (at least
     * MIN_SLOT_PCT) and maximum (Infinity when unlimited).
     */
    _sizePct(slot, axis) {
        const id = this.ids[slot];
        const limits = this._sizeLimits(id);
        const dimension = axis === 'x' ? 'width' : 'height';
        const size = axis === 'x' ? this._workArea.width : this._workArea.height;
        const known = (value) => (value > 0 ? value : null);
        const min = Math.max(known(limits?.min?.[dimension]) ?? 0, this._refused.get(id)?.[dimension] ?? 0);
        const max = known(limits?.max?.[dimension]);
        const toPct = (px) => ((px + this._gaps.inner + this._gaps.outer) / size) * 100;
        if (!(size > 0)) return { min: MIN_SLOT_PCT, max: Infinity };
        return {
            min: Math.max(MIN_SLOT_PCT, min > 0 ? toPct(min) : 0),
            max: max === null ? Infinity : Math.max(MIN_SLOT_PCT, toPct(max)),
        };
    }

    /** Remembers the largest size each window refused to shrink below during this resize. */
    _learnRefusals() {
        for (const id of this.ids) {
            if (id === this.id) continue;
            const refused = this._refusedSize(id);
            if (!refused) continue;
            const known = this._refused.get(id) ?? { width: 0, height: 0 };
            const learned = {
                width: Math.max(known.width, refused.width),
                height: Math.max(known.height, refused.height),
            };
            if (learned.width !== known.width || learned.height !== known.height) {
                Logger.debug(`ResizeSession: window ${id} refused to shrink below ${learned.width}×${learned.height}`);
                this._refused.set(id, learned);
            }
        }
    }

    /** A distance along a side's axis in pixels → percent of the work area. */
    _toPct(side, px) {
        const horizontal = side === Direction.LEFT || side === Direction.RIGHT;
        return (px / (horizontal ? this._workArea.width : this._workArea.height)) * 100;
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
