// Named .unit.mjs, not .test.mjs: Playwright collects *.test.* under tests/ and cannot load src/lib as ES modules.
// node --test tests/nav/nav.unit.mjs      (or: npm run test:nav)
import test from 'node:test';
import assert from 'node:assert/strict';
import { accentStops, accentBackground, groupDashboards, badgeLetter, parseIconMap, isFramed, DEFAULT_ACCENT } from '../../src/lib/nav.js';

const D = (id, ...tags) => ({ id, name: id, tags });

test('accent: one colour stays flat', () => {
    assert.deepEqual(accentStops('#ED0080'), ['#ED0080']);
    assert.equal(accentBackground(['#ED0080'], '90deg'), '#ED0080');
});

test('accent: several colours become a gradient in the asked direction', () => {
    const stops = accentStops(' #ED0080 , #F99D1C ');
    assert.deepEqual(stops, ['#ED0080', '#F99D1C']);
    assert.equal(accentBackground(stops, '180deg'), 'linear-gradient(180deg, #ED0080, #F99D1C)');
});

test('accent: unset or unusable falls back to the default', () => {
    assert.deepEqual(accentStops(undefined), DEFAULT_ACCENT);
    assert.deepEqual(accentStops(''), DEFAULT_ACCENT);
    assert.deepEqual(accentStops('url(x)'), DEFAULT_ACCENT);
});

test('accent: nothing but colours can get into the style rule', () => {
    assert.deepEqual(accentStops('#fff;} body{display:none'), DEFAULT_ACCENT);
    assert.deepEqual(accentStops('red, url(https://example.test/x), #00f'), ['red', '#00f']);
    assert.deepEqual(accentStops('#ED0080, expression(alert(1))'), ['#ED0080']);
});

test('accent: at most four stops, the first four', () => {
    assert.deepEqual(accentStops('#111,#222,#333,#444,#555,#666'), ['#111', '#222', '#333', '#444']);
});

test('grouping off: one section, publication order kept', () => {
    const list = [D('b', 'x'), D('a', 'y'), D('c')];
    assert.deepEqual(groupDashboards(list, false), [{ heading: null, items: list }]);
});

test('grouping on: sections by FIRST tag, in order of first appearance', () => {
    const list = [D('year', 'prep'), D('deck', 'flight'), D('reindeer', 'prep', 'reindeer'), D('vitals', 'live', 'santa')];
    const groups = groupDashboards(list, true);
    assert.deepEqual(groups.map((g) => g.heading), ['prep', 'flight', 'live']);
    assert.deepEqual(groups[0].items.map((d) => d.id), ['year', 'reindeer']);
    assert.deepEqual(groups[2].items.map((d) => d.id), ['vitals']);
});

test('grouping on: every dashboard appears exactly once, untagged ones included', () => {
    const list = [D('a', 't'), D('b'), { id: 'c', name: 'c' }, D('d', 't')];
    const groups = groupDashboards(list, true);
    assert.deepEqual(groups.flatMap((g) => g.items.map((d) => d.id)).sort(), ['a', 'b', 'c', 'd']);
    assert.equal(groups.find((g) => g.heading === null).items.length, 2);
});

test('grouping: a missing list is an empty sidebar, not a crash', () => {
    assert.deepEqual(groupDashboards(undefined, true), []);
    assert.deepEqual(groupDashboards(null, false), [{ heading: null, items: [] }]);
});

test('badge: first letter or digit of the title, falling back to the id', () => {
    assert.equal(badgeLetter({ id: 'x', name: 'Santa Vitals' }), 'S');
    assert.equal(badgeLetter({ id: 'x', name: '  “Quoted” title' }), 'Q');
    assert.equal(badgeLetter({ id: 'north_pole', name: '' }), 'N');
    assert.equal(badgeLetter({ id: 'x', name: '24 hours' }), '2');
    assert.equal(badgeLetter({ id: '', name: '—' }), '•');
});

test('icons: dashboard=Icon pairs, spaces tolerated', () => {
    assert.deepEqual(parseIconMap('north_pole_year=Calendar, elf_agents = RobotAgent'), { north_pole_year: 'Calendar', elf_agents: 'RobotAgent' });
});

test('icons: unset means no icons', () => {
    assert.deepEqual(parseIconMap(undefined), {});
    assert.deepEqual(parseIconMap(''), {});
});

test('icons: anything that is not a component name is dropped, the rest kept', () => {
    assert.deepEqual(parseIconMap('a=Calendar,b=../../secret,c=calendar,d=,=Star,e=Pulse'), { a: 'Calendar', e: 'Pulse' });
    assert.deepEqual(parseIconMap('a=Cal endar,b=Star;x'), {});
});

test('icons: the first setting for a dashboard wins, and no prototype key can be set', () => {
    assert.deepEqual(parseIconMap('a=Star,a=Pulse'), { a: 'Star' });
    const m = parseIconMap('__proto__=Star,constructor=Pulse');
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.getPrototypeOf(m), Object.prototype);
});

test('frame: only with the sidebar layout', () => {
    assert.equal(isFramed('sidebar', ''), true);
    assert.equal(isFramed('breadcrumbs', ''), false);
    assert.equal(isFramed(undefined, '?frame=true'), false);
});

test('frame: kiosk mode and ?frame=false both drop it', () => {
    assert.equal(isFramed('sidebar', '?fullscreen=true'), false);
    assert.equal(isFramed('sidebar', '?fullscreen'), false);
    assert.equal(isFramed('sidebar', '?kiosk=1'), false);
    assert.equal(isFramed('sidebar', '?frame=false'), false);
    assert.equal(isFramed('sidebar', '?tab=layout_2&frame=0'), false);
    assert.equal(isFramed('sidebar', new URLSearchParams('frame=no')), false);
});

test('frame: other values and other parameters keep it', () => {
    assert.equal(isFramed('sidebar', '?frame=true'), true);
    assert.equal(isFramed('sidebar', '?frame='), true);
    assert.equal(isFramed('sidebar', '?fullscreen=false'), true);
    assert.equal(isFramed('sidebar', '?tab=layout_2&form.side=stops'), true);
});
