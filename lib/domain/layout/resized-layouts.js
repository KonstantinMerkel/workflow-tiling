import { adjustLayout } from './seams.js';

const AXES = ['x', 'y'];
const MAX_ADJUSTMENTS = 50; // per location; the oldest go first

/**
 * Escalator of one location: the configured layouts with the location's adjustments applied. Same interface as
 * LayoutEscalator; layouts are built on first use.
 */
export class AdjustedEscalator {
    /**
     * @param {object} base configured LayoutEscalator
     * @param {Array} adjustments oldest first
     */
    constructor(base, adjustments) {
        this._base = base;
        this._adjustments = adjustments;
        this._layouts = new Map();
    }

    getLayoutForCount(count) {
        const capped = Math.min(count, this._base.getMaxCount());
        if (!this._layouts.has(capped)) {
            const layout = this._base.getLayoutForCount(capped);
            this._layouts.set(capped, layout ? adjustLayout(layout, this._adjustments) : null);
        }
        return this._layouts.get(capped);
    }

    getMaxCount() {
        return this._base.getMaxCount();
    }
}

/**
 * The seams the user moved, per location key (monitor and workspace index; see Engine.layoutKey). Plain data that
 * serialises to the `resized-layouts` setting.
 */
export class ResizedLayouts {
    /** @param {Map<string, Array>} [byKey] adjustments per key, oldest first */
    constructor(byKey = new Map()) {
        this._byKey = byKey;
        this._version = 0;
    }

    /** Change counter, for caches of adjusted escalators. */
    get version() {
        return this._version;
    }

    /** @returns {Array} adjustments of a key, oldest first */
    adjustments(key) {
        return this._byKey.get(key) ?? [];
    }

    /**
     * Adjustments of a key with `added` as the newest; nothing is stored. Only adjustments of exactly the same seam
     * are replaced: one with a longer span still moves the seams `added` does not cover (the newest adjustment wins
     * per seam).
     * @returns {Array} oldest first
     */
    with(key, added) {
        const kept = this.adjustments(key).filter((a) => !added.some((b) => identicalSeam(a, b)));
        return [...kept, ...added].slice(-MAX_ADJUSTMENTS);
    }

    /** Stores `added` as the newest adjustments of the key. */
    commit(key, added) {
        if (key === null || added.length === 0) return;
        this._byKey.set(key, this.with(key, added));
        this._version++;
    }

    /** @returns {boolean} whether the key had adjustments */
    clear(key) {
        if (!this._byKey.delete(key)) return false;
        this._version++;
        return true;
    }

    /**
     * Moves entries to other keys, e.g. when workspace positions shift.
     * @param {(key: string) => string|null|undefined} rename new key, null to drop the entry, undefined to keep it
     * @returns {boolean} whether anything changed
     */
    rekey(rename) {
        const next = new Map();
        const moved = [];
        for (const [key, adjustments] of this._byKey) {
            const target = rename(key);
            if (target === undefined || target === key) next.set(key, adjustments);
            else moved.push([target, adjustments]);
        }
        if (moved.length === 0) return false;
        // Moved entries win over kept ones at the same key: those belong to positions no longer in use.
        for (const [target, adjustments] of moved) if (target !== null) next.set(target, adjustments);
        this._byKey = next;
        this._version++;
        return true;
    }

    serialize() {
        return JSON.stringify(Object.fromEntries(this._byKey));
    }

    /**
     * Reads the setting; entries that are not adjustments are dropped, so a damaged value never stops tiling.
     * @param {string|null} text
     * @returns {ResizedLayouts}
     */
    static parse(text) {
        const byKey = new Map();
        const data = parseJson(text);
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            for (const [key, list] of Object.entries(data)) {
                const adjustments = Array.isArray(list) ? list.filter(isAdjustment).map(toAdjustment) : [];
                if (adjustments.length > 0) byKey.set(key, adjustments.slice(-MAX_ADJUSTMENTS));
            }
        }
        return new ResizedLayouts(byKey);
    }
}

const close = (a, b) => Math.abs(a - b) < 0.01;

function identicalSeam(a, b) {
    return a.axis === b.axis && close(a.at, b.at) && close(a.from, b.from) && close(a.to, b.to);
}

function parseJson(text) {
    try {
        return text ? JSON.parse(text) : null;
    } catch {
        return null;
    }
}

const inRange = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

function isAdjustment(a) {
    return (
        a !== null &&
        typeof a === 'object' &&
        AXES.includes(a.axis) &&
        [a.at, a.from, a.to, a.pos].every(inRange) &&
        a.from < a.to
    );
}

function toAdjustment({ axis, at, from, to, pos }) {
    return Object.freeze({ axis, at, from, to, pos });
}
