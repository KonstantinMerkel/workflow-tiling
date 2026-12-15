import { describe, it, expect } from 'vitest';
import { TilingState } from '../../lib/domain/tiling-state.js';
import { Topology, monitorIds } from '../../lib/domain/topology.js';
import { entrySlot } from '../../lib/domain/entry-slot.js';
import { HotplugPolicy, planHotplug } from '../../lib/domain/policies/hotplug.js';
import { toggledMode } from '../../lib/domain/policies/override/toggle.js';
import { FocusPolicy, modesWhenForward } from '../../lib/domain/policies/override/focus.js';
import {
    SelfMaximizeMode,
    allowsSelfMaximize,
    matchesApp,
    selfChosenMode,
    withEntry,
} from '../../lib/domain/policies/override/self-maximize.js';
import { ALL_WORKSPACES, Direction, Mode, location, opposite } from '../../lib/domain/types.js';
import { makeConfig, monitor } from '../helpers/fakes.js';

const { escalator } = makeConfig();
const A = location(1, 'DP-1');

describe('types', () => {
    it('opposite', () => {
        expect(opposite(Direction.LEFT)).toBe(Direction.RIGHT);
        expect(opposite(Direction.UP)).toBe(Direction.DOWN);
    });
});

describe('entrySlot', () => {
    it('appends, uses the escalated edging slot, or a clamped preferred slot', () => {
        const state = new TilingState();
        expect(entrySlot(state.view(), escalator, A)).toBe(0);
        state.place(1, 1, A, Mode.TILED);
        expect(entrySlot(state.view(), escalator, A)).toBe(1);
        // two windows → right edge of the 2-layout is slot 1, left edge slot 0
        expect(entrySlot(state.view(), escalator, A, { edge: Direction.LEFT })).toBe(0);
        expect(entrySlot(state.view(), escalator, A, { preferred: 9 })).toBe(1);
    });

    it('returns null when the location holds the maximum', () => {
        const state = new TilingState();
        [1, 2, 3].forEach((id) => state.place(id, id, A, Mode.TILED));
        expect(entrySlot(state.view(), escalator, A, { preferred: 0 })).toBeNull();
    });
});

describe('Topology', () => {
    const topology = new Topology(
        [monitor('eDP-1', 0, 0, { primary: true }), monitor('DP-1', 1, 1000), monitor('DP-2', 2, 2000)],
        true,
    );

    it('finds monitors by direction and point', () => {
        expect(topology.inDirection('eDP-1', Direction.RIGHT)).toBe('DP-1');
        expect(topology.inDirection('DP-1', Direction.LEFT)).toBe('eDP-1');
        expect(topology.inDirection('eDP-1', Direction.LEFT)).toBeNull();
        expect(topology.monitorAt({ x: 1500, y: 10 })).toBe('DP-1');
        expect(topology.monitorAt({ x: 5000, y: 10 })).toBeNull();
    });

    it('names the edge a window enters through', () => {
        expect(topology.edgeBetween('eDP-1', 'DP-1')).toBe(Direction.LEFT);
        expect(topology.edgeBetween('DP-1', 'eDP-1')).toBe(Direction.RIGHT);
    });

    it('decides the workspace key per monitor', () => {
        expect(topology.locationFor(4, 'eDP-1')).toEqual(location(4, 'eDP-1'));
        expect(topology.locationFor(4, 'DP-1')).toEqual(location(ALL_WORKSPACES, 'DP-1'));
        expect(new Topology(topology.monitors, false).locationFor(4, 'DP-1')).toEqual(location(4, 'DP-1'));
    });
});

describe('planHotplug', () => {
    const laptop = monitor('eDP-1', 0, 0, { primary: true });
    const office = monitor('EDID:DEL:U27:111', 1, 1000, { edid: 'EDID:DEL:U27:111', connector: 'DP-3' });

    function evacuatedState(edid, connector) {
        const state = new TilingState();
        state.place(1, 1, location(1, office.id), Mode.TILED);
        state.evacuate(1, edid, connector);
        return state;
    }

    it('evacuates windows of vanished monitors with their identity', () => {
        const state = new TilingState();
        state.place(1, 1, location(1, office.id), Mode.TILED);
        state.place(2, 2, location(1, 'eDP-1'), Mode.TILED);
        const plan = planHotplug(state.view(), new Topology([laptop, office]), new Topology([laptop]));
        expect(plan.evacuate).toEqual([{ id: 1, edid: 'EDID:DEL:U27:111', connector: 'DP-3' }]);
        expect(plan.restore).toEqual([]);
        expect(plan.renames).toEqual([]);
    });

    it('keeps windows on a monitor that changed connector while its id stayed', () => {
        const state = new TilingState();
        state.place(1, 1, location(1, office.id), Mode.TILED);
        const moved = { ...office, connector: 'DP-5' };
        const plan = planHotplug(state.view(), new Topology([laptop, office]), new Topology([laptop, moved]));
        expect(plan).toMatchObject({ evacuate: [], restore: [], renames: [] });
    });

    it('restores to the same EDID under a different connector', () => {
        const state = evacuatedState('EDID:DEL:U27:111', 'DP-3');
        const moved = { ...office, connector: 'DP-5' };
        const plan = planHotplug(state.view(), new Topology([laptop]), new Topology([laptop, moved]));
        expect(plan.restore).toEqual([{ id: 1, monitorId: office.id }]);
    });

    it('never restores to a different monitor on the same connector', () => {
        const state = evacuatedState('EDID:DEL:U27:111', 'DP-3');
        const other = { ...office, id: 'EDID:LG:27UK:999', edid: 'EDID:LG:27UK:999' };
        expect(planHotplug(state.view(), new Topology([laptop]), new Topology([laptop, other])).restore).toEqual([]);
    });

    it('lets the connector decide between identical twins and without EDID', () => {
        const twinA = { ...office, id: 'CONNECTOR:DP-3', connector: 'DP-3' };
        const twinB = { ...office, id: 'CONNECTOR:DP-4', connector: 'DP-4', index: 2 };
        const state = evacuatedState('EDID:DEL:U27:111', 'DP-4');
        const plan = planHotplug(state.view(), new Topology([laptop]), new Topology([laptop, twinA, twinB]));
        expect(plan.restore).toEqual([{ id: 1, monitorId: 'CONNECTOR:DP-4' }]);

        const noEdid = evacuatedState('CONNECTOR:DP-3', 'DP-3');
        expect(planHotplug(noEdid.view(), new Topology([laptop]), new Topology([laptop, office])).restore).toEqual([
            { id: 1, monitorId: office.id },
        ]);
    });

    it('keeps windows with a twin whose id changes when its sibling connects or leaves', () => {
        const state = new TilingState();
        state.place(1, 1, location(1, office.id), Mode.TILED);
        const twinA = { ...office, id: 'CONNECTOR:DP-3' };
        const twinB = { ...office, id: 'CONNECTOR:DP-4', connector: 'DP-4', index: 2 };
        const alone = new Topology([laptop, office]);
        const both = new Topology([laptop, twinA, twinB]);

        const joined = planHotplug(state.view(), alone, both);
        expect(joined.renames).toEqual([{ from: office.id, to: 'CONNECTOR:DP-3' }]);
        expect(joined.evacuate).toEqual([]);

        state.rekey(location(1, office.id), location(1, 'CONNECTOR:DP-3'));
        expect(planHotplug(state.view(), both, alone).renames).toEqual([{ from: 'CONNECTOR:DP-3', to: office.id }]);
    });

    it('never treats another screen on the same connector as a rename', () => {
        const state = new TilingState();
        state.place(1, 1, location(1, office.id), Mode.TILED);
        const other = { ...office, id: 'EDID:LG:27UK:999', edid: 'EDID:LG:27UK:999' };
        const plan = planHotplug(state.view(), new Topology([laptop, office]), new Topology([laptop, other]));
        expect(plan.renames).toEqual([]);
        expect(plan.evacuate.map((e) => e.id)).toEqual([1]);
    });
});

describe('monitorIds', () => {
    it('uses the EDID id, and the connector without a complete EDID or for identical twins', () => {
        expect(
            monitorIds([
                { connector: 'eDP-1', edid: 'CONNECTOR:eDP-1' },
                { connector: 'DP-3', edid: 'EDID:DEL:U27:1' },
                { connector: 'DP-4', edid: 'EDID:DEL:U27:1' },
                { connector: 'HDMI-1', edid: 'EDID:LG:27UK:9' },
                { connector: 'HDMI-2', edid: null },
            ]),
        ).toEqual(['CONNECTOR:eDP-1', 'CONNECTOR:DP-3', 'CONNECTOR:DP-4', 'EDID:LG:27UK:9', 'CONNECTOR:HDMI-2']);
    });
});

describe('planHotplug with FOLLOW_PRIMARY', () => {
    const FOLLOW = HotplugPolicy.FOLLOW_PRIMARY;
    const laptop = monitor('eDP-1', 0, 0, { edid: 'EDID:LAP:1' });
    const home = monitor('DP-6', 1, 1000, { primary: true, edid: 'EDID:HOME:1' });
    const office = monitor('DP-6', 1, 1000, { primary: true, edid: 'EDID:OFFICE:1' });
    const asPrimary = (m) => ({ ...m, primary: true });
    const docked = new Topology([laptop, home]);
    const undocked = new Topology([asPrimary(laptop)]);

    function dockedState() {
        const state = new TilingState();
        state.place(1, 1, location(1, 'DP-6'), Mode.TILED);
        state.place(2, 2, location(1, 'DP-6'), Mode.FLOATING);
        state.place(3, 3, location(1, 'eDP-1'), Mode.TILED);
        return state;
    }

    it('moves the primary windows on undock and evacuates the new primary\'s own windows', () => {
        const plan = planHotplug(dockedState().view(), docked, undocked, FOLLOW);
        expect(plan.move).toEqual({ from: 'DP-6', to: 'eDP-1' });
        expect(plan.evacuate).toEqual([{ id: 3, edid: 'EDID:LAP:1', connector: 'eDP-1' }]);
        expect(plan.restore).toEqual([]);
    });

    it('keeps evacuated windows away from the primary and restores them once it is secondary again', () => {
        const state = new TilingState();
        state.place(1, 1, location(1, 'eDP-1'), Mode.TILED);
        state.place(3, 3, location(1, 'eDP-1'), Mode.TILED);
        state.evacuate(3, 'EDID:LAP:1', 'eDP-1');

        const external = monitor('DP-2', 2, 2000);
        expect(planHotplug(state.view(), undocked, new Topology([asPrimary(laptop), external]), FOLLOW)).toEqual({
            evacuate: [],
            restore: [],
            move: null,
            renames: [],
        });

        const plan = planHotplug(state.view(), undocked, docked, FOLLOW);
        expect(plan.move).toEqual({ from: 'eDP-1', to: 'DP-6' });
        expect(plan.restore).toEqual([{ id: 3, monitorId: 'eDP-1' }]);
        expect(plan.evacuate).toEqual([]);
    });

    it('follows the primary to a different physical monitor, but restores secondaries only by EDID', () => {
        const state = new TilingState();
        state.place(1, 1, location(1, 'eDP-1'), Mode.TILED);
        state.place(4, 4, location(1, 'DP-7'), Mode.TILED);
        state.evacuate(4, 'EDID:HOMESIDE:1', 'DP-7');
        const plan = planHotplug(state.view(), undocked, new Topology([laptop, office, monitor('DP-7', 2, 2000)]), FOLLOW);
        expect(plan.move).toEqual({ from: 'eDP-1', to: 'DP-6' });
        expect(plan.restore).toEqual([]);
    });

    it('evacuates a vanished secondary as before while the primary stays', () => {
        const state = new TilingState();
        state.place(1, 1, location(1, 'eDP-1'), Mode.TILED);
        state.place(2, 2, location(1, 'DP-2'), Mode.TILED);
        const before = new Topology([asPrimary(laptop), monitor('DP-2', 1, 1000, { edid: 'EDID:SIDE:1' })]);
        const plan = planHotplug(state.view(), before, undocked, FOLLOW);
        expect(plan.move).toBeNull();
        expect(plan.evacuate).toEqual([{ id: 2, edid: 'EDID:SIDE:1', connector: 'DP-2' }]);
    });

    it('treats a primary changed in the display settings like a hotplug', () => {
        const swapped = new Topology([asPrimary(laptop), { ...home, primary: false }]);
        const plan = planHotplug(dockedState().view(), docked, swapped, FOLLOW);
        expect(plan.move).toEqual({ from: 'DP-6', to: 'eDP-1' });
        expect(plan.evacuate.map((e) => e.id)).toEqual([3]);
    });

    it('moves nothing under RESTORE_BY_MONITOR', () => {
        const plan = planHotplug(dockedState().view(), docked, undocked);
        expect(plan.move).toBeNull();
        expect(plan.evacuate.map((e) => e.id)).toEqual([1, 2]);
    });
});

describe('override rules', () => {
    it('toggles between tiled and the requested override; unmaximize only ends a maximization', () => {
        expect(toggledMode(Mode.TILED, 'maximize')).toBe(Mode.MAXIMIZED);
        expect(toggledMode(Mode.MAXIMIZED, 'maximize')).toBe(Mode.TILED);
        expect(toggledMode(Mode.MAXIMIZED, 'fullscreen')).toBe(Mode.FULLSCREEN);
        expect(toggledMode(Mode.TILED, 'unmaximize')).toBe(Mode.TILED);
        expect(toggledMode(Mode.MAXIMIZED, 'unmaximize')).toBe(Mode.TILED);
        expect(toggledMode(Mode.FULLSCREEN, 'unmaximize')).toBe(Mode.FULLSCREEN);
    });
});

describe('self-maximization rules', () => {
    const firefox = { appId: 'org.mozilla.firefox.desktop', wmClass: 'org.mozilla.firefox' };
    const writer = { appId: 'libreoffice-writer.desktop', wmClass: 'libreoffice-writer' };
    const rules = (mode) => ({ mode, allowList: ['org.mozilla.firefox'], blockList: ['libreoffice'] });

    it('matches entries exactly or as a prefix before . or -, ignoring case and .desktop', () => {
        expect(matchesApp(['LibreOffice'], writer)).toBe(true);
        expect(matchesApp(['org.libreoffice.LibreOffice'], { appId: 'org.libreoffice.LibreOffice.writer.desktop' }))
            .toBe(true);
        expect(matchesApp(['libre'], writer)).toBe(false);
        expect(matchesApp(['orca-slicer'], { appId: null, wmClass: 'orca-slicer' })).toBe(true);
        expect(matchesApp(['firefox'], { appId: 'window:12', wmClass: null })).toBe(false);
    });

    it('adds normalized entries once', () => {
        expect(withEntry(['firefox'], 'org.gnome.Epiphany.desktop')).toEqual(['firefox', 'org.gnome.epiphany']);
        expect(withEntry(['firefox'], 'Firefox.desktop')).toEqual(['firefox']);
        expect(withEntry(['firefox'], '  ')).toEqual(['firefox']);
    });

    it('decides per mode', () => {
        expect(allowsSelfMaximize(rules(SelfMaximizeMode.NEVER), firefox)).toBe(false);
        expect(allowsSelfMaximize(rules(SelfMaximizeMode.ALLOW_LISTED), firefox)).toBe(true);
        expect(allowsSelfMaximize(rules(SelfMaximizeMode.ALLOW_LISTED), writer)).toBe(false);
        expect(allowsSelfMaximize(rules(SelfMaximizeMode.ALL_EXCEPT_LISTED), firefox)).toBe(true);
        expect(allowsSelfMaximize(rules(SelfMaximizeMode.ALL_EXCEPT_LISTED), writer)).toBe(false);
        expect(allowsSelfMaximize(rules(SelfMaximizeMode.ALL), firefox)).toBe(true);
        expect(allowsSelfMaximize(rules(SelfMaximizeMode.ALL), writer)).toBe(true);
    });

    it('reads only a maximization in both directions as maximized', () => {
        expect(selfChosenMode({ fullscreen: true, maximizedFully: true })).toBe(Mode.FULLSCREEN);
        expect(selfChosenMode({ fullscreen: false, maximizedFully: true })).toBe(Mode.MAXIMIZED);
        expect(selfChosenMode({ fullscreen: false, maximizedFully: false })).toBe(Mode.TILED);
    });
});

describe('focus rules', () => {
    function layout() {
        const state = new TilingState();
        state.place(1, 1, A, Mode.MAXIMIZED);
        state.place(2, 2, A, Mode.TILED);
        state.place(3, 3, location(1, 'DP-2'), Mode.TILED);
        state.place(4, 4, A, Mode.FLOATING);
        return state.view();
    }

    it('keeps, ends or passes on the override of the layout', () => {
        expect(modesWhenForward(layout(), 2, FocusPolicy.KEEP)).toEqual([]);
        expect(modesWhenForward(layout(), 2, FocusPolicy.UNMAXIMIZE)).toEqual([{ id: 1, mode: Mode.TILED }]);
        expect(modesWhenForward(layout(), 2, FocusPolicy.PASS_ON)).toEqual([
            { id: 1, mode: Mode.TILED },
            { id: 2, mode: Mode.MAXIMIZED },
        ]);
    });

    it('ends the other overrides when a maximized window comes forward, except under KEEP', () => {
        const state = new TilingState();
        state.place(1, 1, A, Mode.MAXIMIZED);
        state.place(2, 2, A, Mode.FULLSCREEN);
        expect(modesWhenForward(state.view(), 2, FocusPolicy.UNMAXIMIZE)).toEqual([{ id: 1, mode: Mode.TILED }]);
        expect(modesWhenForward(state.view(), 2, FocusPolicy.PASS_ON)).toEqual([{ id: 1, mode: Mode.TILED }]);
        expect(modesWhenForward(state.view(), 2, FocusPolicy.KEEP)).toEqual([]);
    });

    it('ignores the overridden window itself, other monitors and floating windows', () => {
        expect(modesWhenForward(layout(), 1, FocusPolicy.UNMAXIMIZE)).toEqual([]);
        expect(modesWhenForward(layout(), 3, FocusPolicy.UNMAXIMIZE)).toEqual([]);
        expect(modesWhenForward(layout(), 4, FocusPolicy.UNMAXIMIZE)).toEqual([]);
    });
});
