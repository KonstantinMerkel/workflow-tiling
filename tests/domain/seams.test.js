import { describe, it, expect } from 'vitest';
import { LayoutParser } from '../../lib/domain/layout/parser.js';
import { adjustLayout, configuredSeams, seamAt, seamRange, seamsOf } from '../../lib/domain/layout/seams.js';
import { ResizedLayouts } from '../../lib/domain/layout/resized-layouts.js';
import { Direction } from '../../lib/domain/types.js';
import { DEFAULT_LAYOUTS } from '../helpers/fakes.js';

const escalator = LayoutParser.parse(DEFAULT_LAYOUTS);
const two = escalator.getLayoutForCount(2);
const three = escalator.getLayoutForCount(3);

/** 2×2 grid: the seams cross, so each half of a line is a seam of its own. */
const grid = LayoutParser.parse(
    JSON.stringify({
        1: [{ x: 0, y: 0, w: 100, h: 100, id: 0 }],
        2: [
            { x: 0, y: 0, w: 50, h: 100, id: 0 },
            { x: 50, y: 0, w: 50, h: 100, id: 1 },
        ],
        3: [
            { x: 0, y: 0, w: 50, h: 100, id: 0 },
            { x: 50, y: 0, w: 25, h: 100, id: 1 },
            { x: 75, y: 0, w: 25, h: 100, id: 2 },
        ],
        4: [
            { x: 0, y: 0, w: 50, h: 50, id: 0 },
            { x: 50, y: 0, w: 50, h: 50, id: 1 },
            { x: 0, y: 50, w: 50, h: 50, id: 2 },
            { x: 50, y: 50, w: 50, h: 50, id: 3 },
        ],
    }),
);

const rect = (layout, slot) => {
    const e = layout.getEstate(slot);
    return [e.pct_x, e.pct_y, e.pct_w, e.pct_h];
};
const adjustment = (axis, at, from, to, pos) => ({ axis, at, from, to, pos });

describe('seams', () => {
    it('finds the seam through a side with every slot touching it', () => {
        expect(seamAt(three, 0, Direction.RIGHT)).toEqual({
            axis: 'x', at: 50, from: 0, to: 100, before: [0], after: [1, 2],
        });
        expect(seamAt(three, 1, Direction.DOWN)).toEqual({
            axis: 'y', at: 50, from: 50, to: 100, before: [1], after: [2],
        });
    });

    it('has no seam on the work-area border', () => {
        expect(seamAt(three, 0, Direction.LEFT)).toBeNull();
        expect(seamAt(three, 2, Direction.DOWN)).toBeNull();
    });

    it('stops where another seam crosses the line', () => {
        const four = grid.getLayoutForCount(4);
        expect(seamAt(four, 0, Direction.RIGHT)).toMatchObject({ before: [0], after: [1], from: 0, to: 50 });
        expect(seamsOf(four)).toHaveLength(4);
    });

    it('follows the line through slots touching slots on the other side', () => {
        // A over C on the left, B over the whole right: dragging A's right side moves C too
        const layout = LayoutParser.parse(
            JSON.stringify({
                1: [{ x: 0, y: 0, w: 100, h: 100, id: 0 }],
                2: [
                    { x: 0, y: 0, w: 50, h: 100, id: 0 },
                    { x: 50, y: 0, w: 50, h: 100, id: 1 },
                ],
                3: [
                    { x: 0, y: 0, w: 50, h: 50, id: 0 },
                    { x: 50, y: 0, w: 50, h: 100, id: 1 },
                    { x: 0, y: 50, w: 50, h: 50, id: 2 },
                ],
            }),
        ).getLayoutForCount(3);
        expect(seamAt(layout, 0, Direction.RIGHT)).toMatchObject({ before: [0, 2], after: [1] });
    });
});

describe('adjusted layouts', () => {
    it('moves every slot on the seam', () => {
        const adjusted = adjustLayout(two, [adjustment('x', 50, 0, 100, 60)]);
        expect(rect(adjusted, 0)).toEqual([0, 0, 60, 100]);
        expect(rect(adjusted, 1)).toEqual([60, 0, 40, 100]);
    });

    it('carries a seam over to layouts of other window counts that have it', () => {
        const adjusted = adjustLayout(three, [adjustment('x', 50, 0, 100, 60)]);
        expect(rect(adjusted, 0)).toEqual([0, 0, 60, 100]);
        expect(rect(adjusted, 1)).toEqual([60, 0, 40, 50]);
        expect(rect(adjusted, 2)).toEqual([60, 50, 40, 50]);
    });

    it('leaves layouts without that seam as configured', () => {
        expect(adjustLayout(two, [adjustment('y', 50, 50, 100, 30)])).toBe(two);
    });

    it('skips an adjustment that would leave a slot too small, keeping other seams where configured', () => {
        const layout = grid.getLayoutForCount(3); // seams at 50 and 75
        expect(adjustLayout(layout, [adjustment('x', 50, 0, 100, 70)])).toBe(layout);
        expect(rect(adjustLayout(layout, [adjustment('x', 50, 0, 100, 60)]), 1)).toEqual([60, 0, 15, 100]);
    });

    it('lets the newest adjustment of a seam win', () => {
        const adjusted = adjustLayout(two, [adjustment('x', 50, 0, 100, 60), adjustment('x', 50, 0, 100, 40)]);
        expect(rect(adjusted, 0)).toEqual([0, 0, 40, 100]);
    });

    it('maps a seam of an adjusted layout back to its configured seams', () => {
        const adjusted = adjustLayout(three, [adjustment('x', 50, 0, 100, 60)]);
        const seams = configuredSeams(three, seamAt(adjusted, 0, Direction.RIGHT));
        expect(seams).toEqual([seamAt(three, 0, Direction.RIGHT)]);
    });

    it('limits the range by the minimum size of every slot moved', () => {
        const seam = seamAt(grid.getLayoutForCount(3), 0, Direction.RIGHT);
        const limits = (slot) => ({ min: slot === 0 ? 30 : 10, max: Infinity });
        expect(seamRange(grid.getLayoutForCount(3), [], [seam], limits)).toEqual({ min: 30, max: 65 });
    });

    it('limits the range by the maximum size of every slot moved', () => {
        const seam = seamAt(two, 0, Direction.RIGHT);
        const limits = (slot) => ({ min: 10, max: slot === 1 ? 55 : Infinity });
        expect(seamRange(two, [], [seam], limits)).toEqual({ min: 45, max: 90 });
    });

    it('skips only the carried-over adjustment that would break the tiling', () => {
        const four = grid.getLayoutForCount(4);
        // top vertical seam moved at 4 windows, then the right column's seam at 3: together they leave a hole
        const adjusted = adjustLayout(four, [adjustment('x', 50, 0, 50, 40), adjustment('y', 50, 50, 100, 30)]);
        expect(rect(adjusted, 0)).toEqual([0, 0, 50, 50]); // the older adjustment is the one skipped
        expect(rect(adjusted, 1)).toEqual([50, 0, 50, 30]);
        expect(rect(adjusted, 3)).toEqual([50, 30, 50, 70]);
    });
});

describe('ResizedLayouts', () => {
    it('round-trips through the setting and drops what is not an adjustment', () => {
        const stored = ResizedLayouts.parse(
            JSON.stringify({ 'DP-1#1': [adjustment('x', 50, 0, 100, 60), { axis: 'z' }], broken: 3 }),
        );
        expect(stored.adjustments('DP-1#1')).toEqual([adjustment('x', 50, 0, 100, 60)]);
        expect(stored.adjustments('broken')).toEqual([]);
        expect(ResizedLayouts.parse(stored.serialize()).adjustments('DP-1#1')).toEqual(stored.adjustments('DP-1#1'));
        expect(ResizedLayouts.parse('{ bad').adjustments('DP-1#1')).toEqual([]);
    });

    it('replaces the adjustment of the same seam and clears per key', () => {
        const stored = new ResizedLayouts();
        stored.commit('a', [adjustment('x', 50, 0, 100, 60)]);
        stored.commit('a', [adjustment('x', 50, 0, 100, 55)]);
        stored.commit('b', [adjustment('y', 50, 50, 100, 70)]);
        expect(stored.adjustments('a')).toEqual([adjustment('x', 50, 0, 100, 55)]);
        expect(stored.clear('a')).toBe(true);
        expect(stored.clear('a')).toBe(false);
        expect(stored.adjustments('b')).toHaveLength(1);
    });
});

describe('shorter seams', () => {
    it('keep a longer adjustment for the seams they do not cover', () => {
        const stored = new ResizedLayouts();
        stored.commit('a', [adjustment('x', 50, 0, 100, 60)]); // moved with 2 windows
        stored.commit('a', [adjustment('x', 50, 0, 50, 40)]); // then only the top half of the 2×2 grid
        const four = adjustLayout(grid.getLayoutForCount(4), stored.adjustments('a'));
        expect(rect(four, 0)).toEqual([0, 0, 40, 50]);
        expect(rect(four, 2)).toEqual([0, 50, 60, 50]);
    });

    it('can be moved apart again after rekeying', () => {
        const stored = new ResizedLayouts();
        stored.commit('m#0', [adjustment('x', 50, 0, 100, 60)]);
        stored.commit('m#1', [adjustment('x', 50, 0, 100, 40)]);
        expect(stored.rekey((key) => ({ 'm#0': 'm#1', 'm#1': 'm#0' })[key])).toBe(true);
        expect(stored.adjustments('m#0')[0].pos).toBe(40);
        expect(stored.rekey(() => undefined)).toBe(false);
        expect(stored.rekey((key) => (key === 'm#0' ? null : undefined))).toBe(true);
        expect(stored.adjustments('m#0')).toEqual([]);
    });
});
