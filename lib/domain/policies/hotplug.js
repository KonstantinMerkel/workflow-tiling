import { hasEdid } from '../topology.js';

/** How windows react when monitors come and go. */
export const HotplugPolicy = Object.freeze({
    /** Windows stay with their monitor: they are evacuated when it vanishes and return when it is back. */
    RESTORE_BY_MONITOR: 'restore-by-monitor',
    /**
     * The primary monitor's windows follow the primary role to whichever monitor holds it. The new primary's own
     * windows are evacuated like those of a vanished monitor and return once it is no longer primary.
     */
    FOLLOW_PRIMARY: 'follow-primary',
});

/**
 * Decides which windows are evacuated, restored and moved when monitors change. Pure: reads the state, never
 * changes it.
 *
 * @param {object} view TilingStateView
 * @param {object} before Topology before the change
 * @param {object} after Topology after the change
 * @param {string} policy HotplugPolicy
 * @returns {{evacuate: Array<{id: number, edid: string|null, connector: string}>,
 *            restore: Array<{id: number, monitorId: string}>,  restore in remembered slot order
 *            move: {from: string, to: string}|null,
 *            renames: Array<{from: string, to: string}>}} `move` renames every location of the old primary to the
 *   new primary, keeping slot order; each rename does the same for a connected monitor whose id changed
 */
export function planHotplug(view, before, after, policy = HotplugPolicy.RESTORE_BY_MONITOR) {
    const evacuate = [];
    const restore = [];
    const move = primaryMove(before, after, policy);
    const renames = renamedMonitors(before, after).filter(({ from }) => from !== move?.from);
    const renamed = new Set(renames.map(({ from }) => from));
    // Under FOLLOW_PRIMARY the primary only holds primary windows, so nothing returns to it.
    const holdsOnlyPrimaryWindows = (monitorId) =>
        policy === HotplugPolicy.FOLLOW_PRIMARY && monitorId === after.primary?.id;

    for (const record of view.records()) {
        const monitorId = record.location.monitor;
        if (record.evacuated) {
            const monitor = findReturnedMonitor(record.evacuated, after);
            if (monitor && !holdsOnlyPrimaryWindows(monitor.id)) restore.push({ id: record.id, monitorId: monitor.id });
        } else if (move && monitorId === move.from) {
            continue;
        } else if (move && monitorId === move.to) {
            evacuate.push(identity(record.id, before.byId(monitorId) ?? after.byId(monitorId)));
        } else if (!after.byId(monitorId) && !renamed.has(monitorId)) {
            evacuate.push(identity(record.id, before.byId(monitorId)));
        }
    }
    // Each window takes its remembered slot among those already back, so the order holds only when restored by slot
    const slotOf = ({ id }) => view.record(id).evacuated.slot ?? Infinity;
    restore.sort((a, b) => slotOf(a) - slotOf(b));
    return { evacuate, restore, move, renames };
}

/** What an evacuated window remembers of its monitor; an unknown monitor leaves only an unmatchable connector. */
function identity(id, monitor) {
    return { id, edid: monitor?.edid ?? null, connector: monitor?.connector ?? null };
}

/**
 * A monitor whose id vanished while the same screen is still connected under a new id, e.g. a twin that now shares
 * its EDID with a second screen, or the other way round. Its windows stay with it instead of being evacuated.
 * @returns {Array<{from: string, to: string}>}
 */
function renamedMonitors(before, after) {
    const appeared = after.monitors.filter((m) => !before.byId(m.id));
    const renames = [];
    for (const gone of before.monitors.filter((m) => !after.byId(m.id))) {
        const same = appeared.find((m) => m.connector === gone.connector && m.edid === gone.edid);
        if (same) renames.push({ from: gone.id, to: same.id });
    }
    return renames;
}

/** @returns {{from: string, to: string}|null} the primary role changing monitor under FOLLOW_PRIMARY */
function primaryMove(before, after, policy) {
    if (policy !== HotplugPolicy.FOLLOW_PRIMARY) return null;
    const from = before.primary?.id;
    const to = after.primary?.id;
    return from && to && from !== to ? { from, to } : null;
}

/**
 * The evacuated window's monitor counts as returned when exactly one connected monitor carries its EDID id. With
 * several (identical twins) the connector decides among them; without a usable EDID the connector alone decides.
 * A monitor with a different EDID never matches.
 */
function findReturnedMonitor(evacuated, topology) {
    const byConnector = (m) => evacuated.connector !== null && m.connector === evacuated.connector;
    if (!hasEdid(evacuated.edid)) return topology.monitors.find(byConnector) ?? null;

    const matches = topology.monitors.filter((m) => m.edid === evacuated.edid);
    if (matches.length === 1) return matches[0];
    return matches.find(byConnector) ?? null;
}
