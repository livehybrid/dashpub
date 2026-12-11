/*
 * Pure helpers for the sidebar frame (components/SidebarShell.jsx). No React and
 * no browser APIs, so tests/nav/nav.unit.mjs can run them under plain Node.
 */

export const DEFAULT_ACCENT = ['#5cc05c'];

const COLOUR = /^(#[0-9a-f]{3,8}|[a-z]{3,24})$/i;

/**
 * DASHPUB_NAV_ACCENT → a list of 1 to 4 colours. One colour is a flat accent,
 * several are the stops of a gradient ("#ED0080,#F99D1C"). Anything that is
 * not a hex colour or a colour keyword is dropped: the value ends up inside a
 * style rule, so it must not be able to carry anything else.
 */
export function accentStops(value) {
    const stops = String(value || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => COLOUR.test(s))
        .slice(0, 4);
    return stops.length ? stops : DEFAULT_ACCENT;
}

/** CSS background for the accent, running in `direction` (e.g. "90deg"). */
export function accentBackground(stops, direction) {
    return stops.length === 1 ? stops[0] : `linear-gradient(${direction}, ${stops.join(', ')})`;
}

/**
 * Sidebar sections. Without grouping: one section, publication order. With
 * grouping: one section per FIRST tag, sections in order of first appearance,
 * dashboards inside a section in publication order; untagged dashboards form
 * a section with no heading.
 */
export function groupDashboards(dashboards, byTag) {
    const list = Array.isArray(dashboards) ? dashboards : [];
    if (!byTag) return [{ heading: null, items: list }];
    const groups = [];
    const index = new Map();
    for (const d of list) {
        const key = (d.tags && d.tags[0]) || '';
        if (!index.has(key)) {
            index.set(key, groups.length);
            groups.push({ heading: key || null, items: [] });
        }
        groups[index.get(key)].items.push(d);
    }
    return groups;
}

/** The character shown in a dashboard's round badge. */
export function badgeLetter(dashboard) {
    const text = String((dashboard && (dashboard.name || dashboard.id)) || '').trim();
    const m = text.match(/[\p{L}\p{N}]/u);
    return m ? m[0].toUpperCase() : '•';
}

/**
 * DASHPUB_NAV_ICONS → { dashboardId: IconName }. The value is a comma-separated
 * list of `dashboard=Icon` pairs, where Icon is a component name from
 * @splunk/react-icons ("Calendar", "RobotAgent"). Pairs that are not exactly
 * that shape are dropped; whether the icon exists is decided when it is loaded
 * (an unknown name falls back to the letter badge).
 */
export function parseIconMap(value) {
    const out = {};
    for (const pair of String(value || '').split(',')) {
        const m = pair.trim().match(/^([A-Za-z0-9_.-]{1,100})\s*=\s*([A-Z][A-Za-z0-9]{1,60})$/);
        if (m && !Object.prototype.hasOwnProperty.call(out, m[1])) out[m[1]] = m[2];
    }
    return out;
}

/**
 * Should this page be drawn inside the sidebar frame?
 *   layout: config.nav.layout; search: the page's query string or URLSearchParams.
 * No frame in kiosk mode (?fullscreen / ?kiosk, which also hides the tab bar),
 * nor with ?frame=false, which hides ONLY the frame: tabs, the tab rotator and
 * everything else stay. ?frame=false is what a screenshotter asks for.
 */
export function isFramed(layout, search) {
    if (layout !== 'sidebar') return false;
    const q = search instanceof URLSearchParams ? search : new URLSearchParams(String(search || ''));
    const on = (v) => v === '' || v === 'true' || v === '1' || v === 'yes';
    const off = (v) => v === 'false' || v === '0' || v === 'no';
    if (q.has('fullscreen') && on(q.get('fullscreen'))) return false;
    if (q.has('kiosk') && on(q.get('kiosk'))) return false;
    if (q.has('frame') && off(q.get('frame'))) return false;
    return true;
}
