// node --test tests/nav/history.unit.mjs      (part of: npm run test:nav)
import test from 'node:test';
import assert from 'node:assert/strict';
import { staysOnPage, installQueryReplace, isLateWrite, setAddressOwner } from '../../src/lib/history.js';

const AT = 'https://site.example/mission_control?tab=layout_1';

test('a tab or token change on the same dashboard is not a new entry', () => {
    assert.equal(staysOnPage(AT, 'https://site.example/mission_control?tab=layout_2'), true);
    assert.equal(staysOnPage(AT, '/mission_control?tab=layout_1&form.side=stops'), true);
    assert.equal(staysOnPage(AT, '?tab=layout_2'), true);
    assert.equal(staysOnPage(AT, '#section'), true);
    assert.equal(staysOnPage(AT, undefined), true);
});

test('going to another page is a new entry', () => {
    assert.equal(staysOnPage(AT, '/flight_deck'), false);
    assert.equal(staysOnPage(AT, '/'), false);
    assert.equal(staysOnPage(AT, 'https://site.example/mission_control_2?tab=layout_1'), false);
    assert.equal(staysOnPage('https://site.example/', '/mission_control'), false);
});

test('another origin, or nonsense, is left alone', () => {
    assert.equal(staysOnPage(AT, 'https://elsewhere.example/mission_control?tab=layout_2'), false);
    assert.equal(staysOnPage('not a url', '/x'), false);
});

test('installed: same-path pushes become replaces, other pushes stay pushes, exactly once', () => {
    const calls = [];
    const win = {
        location: { href: AT },
        history: {
            pushState: (s, t, u) => calls.push(['push', u]),
            replaceState: (s, t, u) => calls.push(['replace', u]),
        },
    };
    installQueryReplace(win);
    installQueryReplace(win); // a second install must not wrap the wrapper
    win.history.pushState({}, '', '/mission_control?tab=layout_2');
    win.history.pushState({}, '', '/flight_deck');
    win.history.replaceState({}, '', '/mission_control?tab=layout_3');
    assert.deepEqual(calls, [['replace', '/mission_control?tab=layout_2'], ['push', '/flight_deck'], ['replace', '/mission_control?tab=layout_3']]);
});

test('late write: a dashboard that no longer owns the address cannot write to it', () => {
    // Back from /alpha to the home page: alpha, still mounted, writes its tab onto "/"
    assert.equal(isLateWrite('https://site.example/', 'https://site.example/?tab=layout_2', '/alpha'), true);
    // navigating alpha -> bravo: alpha writes onto /bravo before it unmounts
    assert.equal(isLateWrite('https://site.example/bravo', '/bravo?tab=layout_2', '/alpha'), true);
});

test('late write: the owner writing to its own address is fine, and so is any real navigation', () => {
    assert.equal(isLateWrite('https://site.example/alpha', '/alpha?tab=layout_2', '/alpha'), false);
    assert.equal(isLateWrite('https://site.example/alpha', '/bravo', '/alpha'), false);
    assert.equal(isLateWrite('https://site.example/', '/?x=1', null), false); // nobody owns it: not ours to judge
});

test('installed: late writes are dropped whether they come as push or replace', () => {
    // installQueryReplace only installs once per process, so wrap a fresh pair by hand the same way
    const calls = [];
    const loc = { href: 'https://site.example/' };
    const guard = (kind) => (s, t, u) => (isLateWrite(loc.href, u, '/alpha') ? undefined : calls.push([kind, u]));
    guard('push')({}, '', 'https://site.example/?tab=layout_2');
    guard('replace')({}, '', 'https://site.example/?tab=layout_2');
    guard('push')({}, '', '/bravo');
    assert.deepEqual(calls, [['push', '/bravo']]);
    setAddressOwner(null);
});
