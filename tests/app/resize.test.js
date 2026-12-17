import { describe, it, expect } from 'vitest';
import { Engine } from '../../lib/app/engine/engine.js';
import { location } from '../../lib/domain/types.js';
import { FakeDisplayPort, FakeIndicator, FakeWindowPort, makeConfig, monitor } from '../helpers/fakes.js';

function setup({ stored = '', gaps } = {}) {
    const display = new FakeDisplayPort([monitor('DP-1', 0, 0, { primary: true }), monitor('DP-2', 1, 1000)]);
    const windows = new FakeWindowPort(display);
    const store = { text: stored, saves: 0, load() { return this.text; }, save(text) { this.text = text; this.saves++; } };
    const engine = new Engine({
        windowPort: windows,
        displayPort: display,
        indicator: new FakeIndicator(),
        config: makeConfig(undefined, { gaps }),
        layoutStore: store,
    });
    const open = (id, overrides = {}) => {
        windows.add(id, overrides);
        engine.onWindowAppeared(windows.facts(id));
        display.flushLaters();
    };
    /** A resize grab of `id` that ends at `frame`, as Mutter reports it: size-changed while grabbed. */
    const resize = (id, frame, { end = true } = {}) => {
        engine.onGrabBegin(id, 'resize');
        windows.set(id, { frame });
        engine.onResizeFrame(id);
        display.flushLaters();
        if (!end) return;
        engine.onGrabEnd(id, 'resize');
        display.flushLaters();
    };
    return { display, windows, engine, store, open, resize };
}

const DP1 = location(1, 'DP-1');
const frameOf = (windows, id) => windows.facts(id).frame;

describe('resizing tiles', () => {
    it('moves the neighbours live and never commands the grabbed window', () => {
        const { windows, open, resize } = setup();
        open(1);
        open(2);
        const before = windows.callsOf('setFrame', 1).length;
        resize(1, { x: 0, y: 0, width: 600, height: 1000 }, { end: false });
        expect(frameOf(windows, 2)).toEqual({ x: 600, y: 0, width: 400, height: 1000 });
        expect(windows.callsOf('setFrame', 1)).toHaveLength(before);
    });

    it('keeps the moved seam after the grab and stores it', () => {
        const { windows, store, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        expect(frameOf(windows, 1)).toEqual({ x: 0, y: 0, width: 600, height: 1000 });
        expect(frameOf(windows, 2)).toEqual({ x: 600, y: 0, width: 400, height: 1000 });
        expect(JSON.parse(store.text)).toEqual({ 'DP-1#1': [{ axis: 'x', at: 50, from: 0, to: 100, pos: 60 }] });
    });

    it('moves the seam from the window on its other side too, gaps included', () => {
        const { windows, open, resize } = setup({ gaps: { inner: 10, outer: 0 } });
        open(1);
        open(2);
        resize(2, { x: 405, y: 0, width: 595, height: 1000 }); // seam at 400: left edge + half the inner gap
        expect(frameOf(windows, 1)).toEqual({ x: 0, y: 0, width: 395, height: 1000 });
    });

    it('moves a seam back to its configured position', () => {
        const { windows, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        resize(1, { x: 0, y: 0, width: 500, height: 1000 });
        expect(frameOf(windows, 2)).toEqual({ x: 500, y: 0, width: 500, height: 1000 });
    });

    it('carries the seam over when another window opens, keeping new seams as configured', () => {
        const { windows, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        open(3);
        expect(frameOf(windows, 1)).toEqual({ x: 0, y: 0, width: 600, height: 1000 });
        expect(frameOf(windows, 2)).toEqual({ x: 600, y: 0, width: 400, height: 500 });
        expect(frameOf(windows, 3)).toEqual({ x: 600, y: 500, width: 400, height: 500 });
    });

    it('keeps the seam when the window count drops and rises again', () => {
        const { windows, engine, display, open, resize } = setup();
        open(1);
        open(2);
        open(3);
        resize(2, { x: 500, y: 0, width: 500, height: 300 }); // the horizontal seam on the right
        engine.onWindowGone(3);
        display.flushLaters();
        expect(frameOf(windows, 2)).toEqual({ x: 500, y: 0, width: 500, height: 1000 });
        open(4);
        expect(frameOf(windows, 2)).toEqual({ x: 500, y: 0, width: 500, height: 300 });
    });

    it('applies only to its own location', () => {
        const { windows, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        open(3, { monitor: 'DP-2' });
        open(4, { monitor: 'DP-2' });
        expect(frameOf(windows, 3)).toEqual({ x: 1000, y: 0, width: 500, height: 1000 });
        open(5, { workspace: 2 });
        open(6, { workspace: 2 });
        expect(frameOf(windows, 5)).toEqual({ x: 0, y: 0, width: 500, height: 1000 });
    });

    it('stops the seam at the minimum size of the windows it moves', () => {
        const { windows, open, resize } = setup();
        open(1);
        open(2, { sizeLimits: { min: { width: 300, height: 0 }, max: { width: 0, height: 0 } } });
        resize(1, { x: 0, y: 0, width: 950, height: 1000 });
        expect(frameOf(windows, 1).width).toBe(700);
        expect(frameOf(windows, 2)).toEqual({ x: 700, y: 0, width: 300, height: 1000 });
    });

    it('snaps back a side on the work-area border and a single tile', () => {
        const { windows, store, open, resize } = setup();
        open(1);
        resize(1, { x: 0, y: 0, width: 300, height: 300 });
        expect(frameOf(windows, 1)).toEqual({ x: 0, y: 0, width: 1000, height: 1000 });
        expect(store.saves).toBe(0);
    });

    it('stores nothing for a workspace without an index', () => {
        const { windows, display, store, open, resize } = setup();
        display.unknownWorkspaces = [1];
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        expect(store.saves).toBe(0);
        expect(frameOf(windows, 1).width).toBe(500);
    });

    it('drops the preview when the grabbed window closes', () => {
        const { windows, engine, display, store, open, resize } = setup();
        open(1);
        open(2);
        open(3);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 }, { end: false });
        engine.onWindowGone(1);
        display.flushLaters();
        expect(frameOf(windows, 2)).toEqual({ x: 0, y: 0, width: 500, height: 1000 });
        expect(store.saves).toBe(0);
    });

    it('cancels the resize when a window opens or closes at its location', () => {
        const { windows, engine, display, store, open, resize } = setup();
        open(1);
        open(2);
        open(3);
        resize(3, { x: 500, y: 500, width: 500, height: 500 }, { end: false });
        engine.onWindowGone(1); // window 3 becomes the full-height right tile
        display.flushLaters();
        windows.set(3, { frame: { x: 500, y: 300, width: 500, height: 700 } }); // its top side is now the border
        engine.onResizeFrame(3);
        engine.onGrabEnd(3, 'resize');
        display.flushLaters();
        expect(store.saves).toBe(0);
        open(4);
        expect(frameOf(windows, 3)).toEqual({ x: 500, y: 0, width: 500, height: 500 }); // no seam at 30% stored
    });

    it('keeps resizing when a window opens elsewhere', () => {
        const { windows, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 }, { end: false });
        open(3, { monitor: 'DP-2' });
        expect(frameOf(windows, 2)).toEqual({ x: 600, y: 0, width: 400, height: 1000 });
    });

    it('moves the seam by as much as the edge moved, not to the edge of a frame smaller than its tile', () => {
        const { windows, open, resize } = setup();
        const narrow = { min: { width: 0, height: 0 }, max: { width: 300, height: 0 } };
        open(1, { sizeLimits: narrow });
        open(2);
        expect(frameOf(windows, 1).width).toBe(300);
        resize(1, { x: 0, y: 0, width: 299, height: 1000 }, { end: false });
        expect(frameOf(windows, 2).x).toBe(499);
    });

    it('stops the seam where a neighbour cannot grow', () => {
        const { windows, open, resize } = setup();
        open(1);
        open(2, { sizeLimits: { min: { width: 0, height: 0 }, max: { width: 600, height: 0 } } });
        resize(1, { x: 0, y: 0, width: 200, height: 1000 });
        expect(frameOf(windows, 2)).toEqual({ x: 400, y: 0, width: 600, height: 1000 });
    });

    it('learns a minimum size the neighbour refused (GNOME 49 reports none)', () => {
        const { windows, engine, display, open } = setup();
        open(1);
        open(2);
        windows.constrain = (frame, id) => (id === 2 ? { ...frame, width: Math.max(frame.width, 360) } : frame);
        engine.onGrabBegin(1, 'resize');
        windows.set(1, { frame: { x: 0, y: 0, width: 800, height: 1000 } });
        engine.onResizeFrame(1);
        display.flushLaters(); // window 2 is asked for 200 and keeps 360
        windows.set(1, { frame: { x: 0, y: 0, width: 810, height: 1000 } });
        engine.onResizeFrame(1);
        engine.onGrabEnd(1, 'resize');
        display.flushLaters();
        expect(frameOf(windows, 1).width).toBe(640);
        expect(frameOf(windows, 2)).toEqual({ x: 640, y: 0, width: 360, height: 1000 });
    });

    it('discards a resize the client undoes after the grab ended (Escape on Wayland)', () => {
        const { windows, engine, display, store, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 700, height: 1000 }, { end: false });
        engine.onGrabEnd(1, 'resize'); // Mutter requested the starting frame; the client answers later
        windows.set(1, { frame: { x: 0, y: 0, width: 500, height: 1000 } });
        engine.onFrameChanged(1, true);
        display.flushLaters();
        expect(store.saves).toBe(0);
        expect(frameOf(windows, 2)).toEqual({ x: 500, y: 0, width: 500, height: 1000 });
    });

    it('discards a resize back at its starting frame when the grab ends (Escape on X11)', () => {
        const { windows, engine, display, store, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 700, height: 1000 }, { end: false });
        windows.set(1, { frame: { x: 0, y: 0, width: 500, height: 1000 } });
        engine.onGrabEnd(1, 'resize');
        display.flushLaters();
        expect(store.saves).toBe(0);
    });

    it('follows its workspace when workspace positions shift', () => {
        const { windows, engine, display, store, open, resize } = setup();
        display.workspaceOrder = [1, 2];
        engine.onWorkspacesChanged();
        open(1, { workspace: 2 });
        open(2, { workspace: 2 });
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        expect(Object.keys(JSON.parse(store.text))).toEqual(['DP-1#1']);

        display.workspaceOrder = [2]; // workspace 1 removed: workspace 2 moves to the front
        engine.onWorkspacesChanged();
        display.flushLaters();
        expect(Object.keys(JSON.parse(store.text))).toEqual(['DP-1#0']);
        expect(frameOf(windows, 1).width).toBe(600);
        open(3);
        open(4);
        expect(frameOf(windows, 3).width).toBe(500);
    });

    it('loads stored seams on start', () => {
        const stored = JSON.stringify({ 'DP-1#1': [{ axis: 'x', at: 50, from: 0, to: 100, pos: 30 }] });
        const { windows, open } = setup({ stored });
        open(1);
        open(2);
        expect(frameOf(windows, 1).width).toBe(300);
    });

    it('uses the resized layout for directional moves and drops', () => {
        const { engine, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 800, height: 1000 });
        expect(engine.escalatorAt(DP1).getLayoutForCount(2).slotAt({ x: 70, y: 50 })).toBe(0);
    });
});

describe('reset layout shortcut', () => {
    it('returns the focused window\'s location to the configured layouts', () => {
        const { windows, engine, display, store, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        open(3, { monitor: 'DP-2' });
        open(4, { monitor: 'DP-2' });
        resize(3, { x: 1000, y: 0, width: 700, height: 1000 });

        engine.resetLayout(2);
        display.flushLaters();
        expect(frameOf(windows, 1).width).toBe(500);
        expect(frameOf(windows, 3).width).toBe(700);
        expect(Object.keys(JSON.parse(store.text))).toEqual(['DP-2#1']);
    });

    it('does nothing without a focused window', () => {
        const { windows, engine, display, store, open, resize } = setup();
        open(1);
        open(2);
        resize(1, { x: 0, y: 0, width: 600, height: 1000 });
        const saves = store.saves;
        engine.resetLayout(null);
        display.flushLaters();
        expect(frameOf(windows, 1).width).toBe(600);
        expect(store.saves).toBe(saves);
    });
});
