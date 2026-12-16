import { Mode, isOverride } from '../../domain/types.js';
import { DragSession } from '../drag-session.js';
import { ResizeSession } from '../resize-session.js';
import { Logger, describeLocation, describeSlot } from '../../utils/logger.js';

/**
 * Grabs. During a move grab the Reconciler renders the drag's preview state (the live state plus the candidate
 * drop) and never commands the grabbed window. During a resize grab of a tile the seams it moves are previewed,
 * so its neighbours follow live; the grab end stores them. Any grab end re-applies the grabbed window's tile, so
 * a tile moved by hand, or resized beyond what its seams allow, snaps back.
 */

/**
 * `grab`: { id, kind, endedOverride, leftMaximized }. `endedOverride` is the override a move grab ended;
 * `leftMaximized` records that Mutter unmaximized the window during the grab, i.e. it was really dragged.
 */
export function onGrabBegin(engine, id, kind) {
    engine.grab = { id, kind, endedOverride: null, leftMaximized: false };
    Logger.debug(`Engine: ${kind} grab of window ${id} begins`);
    if (kind === 'resize') {
        beginResize(engine, id);
        return;
    }
    if (kind !== 'move') return;
    const record = engine.state.record(id);
    if (!record || record.evacuated) return;
    if (isOverride(record.mode)) {
        Logger.debug(`Engine: drag of window ${id} ends its ${record.mode} override`);
        engine.grab.endedOverride = record.mode;
        engine.setMode(id, Mode.TILED);
    }

    engine.cancelDrag();
    engine.drag = new DragSession({
        id,
        state: engine.state,
        escalatorAt: (loc) => engine.escalatorAt(loc),
        gaps: engine.config.gaps,
        indicator: engine.indicator,
        displayPort: engine.displayPort,
        activeWorkspace: engine.activeWorkspace,
    });
    engine.reconciler.setSource(engine.drag.previewView(), id);
}

export function onPointerMoved(engine, point) {
    if (!engine.drag) return;
    engine.markDirty(...engine.drag.update(point, engine.topology));
}

/** Starts a ResizeSession for a tiled window that holds a slot; other windows keep Mutter's native resize. */
function beginResize(engine, id) {
    engine.cancelResize();
    const record = engine.state.record(id);
    const facts = engine.windowPort.facts(id);
    const slot = engine.state.slotOf(id);
    if (!record || record.evacuated || record.mode !== Mode.TILED || slot === -1 || !facts) return;
    const loc = record.location;
    const monitor = engine.topology.byId(loc.monitor);
    const ids = engine.state.slotsAt(loc);
    const configured = engine.escalator.getLayoutForCount(ids.length);
    const adjusted = engine.escalatorAt(loc).getLayoutForCount(ids.length);
    if (!monitor || !configured || !adjusted) return;

    const key = engine.layoutKey(loc);
    engine.resize = new ResizeSession({
        id,
        loc,
        key,
        slot,
        ids,
        configured,
        adjusted,
        adjustments: key === null ? [] : engine.resized.adjustments(key),
        frame: facts.frame,
        workArea: engine.displayPort.workArea(loc.workspace, monitor.index),
        gaps: engine.config.gaps,
        sizeLimits: (other) => engine.windowPort.facts(other)?.sizeLimits ?? null,
    });
    // The live state with the preview adjustments; the grabbed window is the user's to size.
    engine.reconciler.setSource(engine.view, id);
}

export function onResizeFrame(engine, id) {
    const session = engine.resize;
    if (!session || session.id !== id) return;
    const facts = engine.windowPort.facts(id);
    if (facts && session.update(facts.frame)) engine.markDirty(session.loc);
}

export function onGrabEnd(engine, id, kind) {
    const grab = engine.grab;
    engine.grab = null;
    Logger.debug(`Engine: ${kind} grab of window ${id} ends`);

    if (engine.resize?.id === id) endResize(engine);

    if (kind === 'move' && engine.drag?.id === id) {
        const operation = engine.drag.target();
        Logger.debug(`Engine: drop of window ${id}: ${describeOperation(operation)}`);
        const touched = engine.drag.touched();
        engine.drag.destroy();
        engine.drag = null;
        engine.reconciler.resetSource();

        // A drop on the top screen edge makes Mutter maximise before the grab ends: the drop maximises the tile. A
        // maximized window that is still maximized without having left it was only clicked: it keeps its override.
        const maximized = engine.windowPort.facts(id)?.maximizedFully ?? false;
        if (maximized && grab?.endedOverride && !grab.leftMaximized) {
            Logger.debug(`Engine: window ${id} was clicked, not dragged; keeps its ${grab.endedOverride} override`);
            engine.setMode(id, grab.endedOverride);
        } else {
            if (operation?.kind === 'swap' && !maximized) engine.state.swap(id, operation.other);
            else if (operation?.kind === 'relocate') engine.relocateWindow(id, operation.location, operation.slot);
            if (maximized && engine.state.slotOf(id) !== -1) {
                Logger.debug(`Engine: window ${id} dropped on the top edge, maximized`);
                engine.setMode(id, Mode.MAXIMIZED);
                engine.comeForward(id, 'top-edge drop');
            }
        }
        engine.markDirty(...touched);
    }

    const record = engine.state.record(id);
    if (!record || record.evacuated || record.mode !== Mode.TILED) return;
    engine.reconciler.invalidate(id);
    engine.markDirty(record.location);
}

function describeOperation(operation) {
    if (!operation) return 'no target, back to its tile';
    if (operation.kind === 'swap') return `swap with ${operation.other}`;
    return `relocate to ${describeLocation(operation.location)} ${describeSlot(operation.slot)}`;
}

/** Stores the moved seams of the location; the grabbed window then returns to its (resized) tile. */
function endResize(engine) {
    const session = engine.resize;
    engine.resize = null;
    engine.reconciler.resetSource();
    const added = session.adjustments();
    if (added.length > 0 && session.key !== null) {
        Logger.debug(
            `Engine: resize stores ${added.length} seam(s) at ${describeLocation(session.loc)}: ` +
                added.map((a) => `${a.axis} ${a.at} → ${a.pos}`).join(', '),
        );
        engine.resized.commit(session.key, added);
        engine.saveResized();
    }
    engine.markDirty(session.loc);
}
