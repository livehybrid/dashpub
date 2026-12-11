/*
 * One history entry per page.
 *
 * Splunk's dashboard packages mirror the open tab and the token values into the
 * address (?tab=layout_2&form.region=emea) with history.pushState. On a
 * published dashboard that makes Back unusable: every tab change is an entry,
 * and dashpub's tab rotator changes tab every few seconds, so a visitor who has
 * watched a dashboard for a minute must press Back a dozen times to leave it.
 *
 * installQueryReplace() turns a pushState that stays on the same path (only the
 * query or hash differs) into a replaceState. The address still reflects the
 * tab and tokens, deep links still work, and Back leaves the dashboard in one
 * press. A push to a different path (every real navigation) is untouched.
 *
 * It also drops a write that arrives late. When the visitor presses Back, the
 * dashboard they are leaving is still mounted for an instant and writes its tab
 * into what is by then the previous page's address (the home page ended up at
 * "/?tab=layout_2"). The dashboard page says which path it owns
 * (setAddressOwner); a same-path write while the address is on a different
 * path than the owner's is that late write, and is ignored.
 */

/** True when going from `current` to `next` should not add a history entry. */
export function staysOnPage(current, next) {
    if (next === undefined || next === null || next === '') return true; // pushState(state) with no URL: same page
    let a, b;
    try {
        a = new URL(String(current));
        b = new URL(String(next), a);
    } catch {
        return false; // not something we understand: leave it alone
    }
    return a.origin === b.origin && a.pathname === b.pathname;
}

let installed = false;
let owner = null;

/** The dashboard page on screen names its path here on mount, and null when it goes. */
export function setAddressOwner(pathname) {
    owner = pathname || null;
}

/** True for a same-path write made by a page that no longer owns the address. */
export function isLateWrite(currentHref, next, ownerPath) {
    if (!ownerPath || !staysOnPage(currentHref, next)) return false;
    try {
        return new URL(String(currentHref)).pathname !== ownerPath;
    } catch {
        return false;
    }
}

export function installQueryReplace(win = typeof window !== 'undefined' ? window : undefined) {
    if (!win || !win.history || installed) return;
    installed = true;
    const push = win.history.pushState.bind(win.history);
    const replace = win.history.replaceState.bind(win.history);
    win.history.pushState = (state, title, url) => {
        if (isLateWrite(win.location.href, url, owner)) return undefined;
        return staysOnPage(win.location.href, url) ? replace(state, title, url) : push(state, title, url);
    };
    win.history.replaceState = (state, title, url) =>
        isLateWrite(win.location.href, url, owner) ? undefined : replace(state, title, url);
}
