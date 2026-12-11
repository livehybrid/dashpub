/*
 * SidebarShell: an application frame in the style of Splunk's Modern
 * Navigation, for publications that want one (DASHPUB_NAV=sidebar).
 *
 *   ┌──────────────────────────────────────────────┐
 *   │ logo │ site title                  hosted by │  top bar
 *   ├──────┬───────────────────────────────────────┤
 *   │  ≡   │                                       │
 *   │ Home │            page content               │
 *   │ ...  │      (home page or a dashboard)       │
 *   └──────┴───────────────────────────────────────┘
 *
 * The left column lists every published dashboard, in the order they were
 * published, optionally under headings taken from each dashboard's first tag.
 * It collapses (remembered per browser) and turns into a drawer on narrow
 * screens. Nothing here talks to Splunk: the list is /api/dashboards.
 *
 * The frame is not drawn in fullscreen / kiosk mode (?fullscreen=true), nor with
 * ?frame=false, which hides the frame and nothing else (for screenshots).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { NavLink, Link, useLocation, useSearchParams } from 'react-router-dom';
import styled from 'styled-components';
import { useConfig } from '../contexts/ConfigContext';
import { accentStops, accentBackground, groupDashboards, badgeLetter, parseIconMap, isFramed } from '../lib/nav';

export const TOP_BAR_HEIGHT = 56;
export const SIDEBAR_WIDTH = 136;
const NARROW = 768; // px: below this the sidebar is a drawer over the content
const STORAGE_KEY = 'dashpub.nav.collapsed';

const palettes = {
    dark: {
        bar: '#000000', barText: '#ffffff', barMuted: '#9aa1ac', rail: '#0e1014', railBorder: '#262b36',
        item: '#c3c8d0', itemHover: '#161920', itemActive: '#1c2029', itemActiveText: '#ffffff',
        badge: '#2e3440', badgeText: '#e9eaec', heading: '#6c7380', page: '#0e1014',
    },
    light: {
        bar: '#000000', barText: '#ffffff', barMuted: '#b5bac3', rail: '#eef0f4', railBorder: '#d5d9e0',
        item: '#3c444d', itemHover: '#e2e5eb', itemActive: '#ffffff', itemActiveText: '#11151a',
        badge: '#c9ced6', badgeText: '#2b3033', heading: '#6b7785', page: '#ffffff',
    },
};

const Frame = styled.div`
    display: flex;
    flex-direction: column;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: ${(p) => p.$c.page};
`;

const TopBar = styled.header`
    flex: 0 0 ${TOP_BAR_HEIGHT}px;
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 0 20px 0 12px;
    background: ${(p) => p.$c.bar};
    color: ${(p) => p.$c.barText};
    z-index: 30;
`;

const Brand = styled(Link)`
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
    color: inherit;
    text-decoration: none;
    &:hover, &:focus { color: inherit; text-decoration: none; }
    img { height: 30px; width: auto; display: block; }
`;

const SiteTitle = styled.span`
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
`;

const BrandRule = styled.span`
    flex: 0 0 1px;
    align-self: stretch;
    margin: 14px 0;
    background: ${(p) => p.$c.barMuted};
    opacity: 0.4;
`;

const HostedBy = styled.span`
    margin-left: auto;
    font-size: 12px;
    color: ${(p) => p.$c.barMuted};
    white-space: nowrap;
    a { color: inherit; text-decoration: underline; }
    @media (max-width: ${NARROW}px) { display: none; }
`;

const AccentRule = styled.div`
    flex: 0 0 2px;
    background: ${(p) => p.$accent};
`;

const Body = styled.div`
    flex: 1 1 0;
    display: flex;
    min-height: 0;
    position: relative;
`;

const Rail = styled.nav`
    flex: 0 0 ${(p) => (p.$open ? SIDEBAR_WIDTH : 0)}px;
    width: ${(p) => (p.$open ? SIDEBAR_WIDTH : 0)}px;
    overflow-x: hidden;
    overflow-y: auto;
    background: ${(p) => p.$c.rail};
    border-right: ${(p) => (p.$open ? `1px solid ${p.$c.railBorder}` : '0')};
    transition: flex-basis 0.15s ease, width 0.15s ease;
    scrollbar-width: thin;
    z-index: 20;
    @media (max-width: ${NARROW}px) {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        box-shadow: ${(p) => (p.$open ? '4px 0 16px rgba(0, 0, 0, 0.45)' : 'none')};
    }
`;

const RailInner = styled.div`
    width: ${SIDEBAR_WIDTH}px;
    padding: 6px 8px 24px;
`;

const Toggle = styled.button`
    display: flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: ${(p) => p.$color};
    cursor: pointer;
    &:hover { background: rgba(127, 127, 127, 0.25); }
    &:focus-visible { outline: 2px solid ${(p) => p.$color}; outline-offset: 2px; }
`;

const RailToggleRow = styled.div`
    display: flex;
    justify-content: center;
    margin-bottom: 4px;
`;

const GroupHeading = styled.div`
    margin: 14px 4px 4px;
    padding-top: 10px;
    border-top: 1px solid ${(p) => p.$c.railBorder};
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    text-align: center;
    color: ${(p) => p.$c.heading};
`;

const Item = styled(NavLink)`
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    margin: 2px 0;
    padding: 10px 6px;
    border-radius: 4px;
    font-size: 12px;
    line-height: 1.35;
    text-align: center;
    text-decoration: none;
    color: ${(p) => p.$c.item};
    overflow-wrap: anywhere;
    &:hover, &:focus { background: ${(p) => p.$c.itemHover}; color: ${(p) => p.$c.itemActiveText}; text-decoration: none; }
    &:focus-visible { outline: 2px solid ${(p) => p.$c.itemActiveText}; outline-offset: -2px; }
    &.active {
        background: ${(p) => p.$c.itemActive};
        color: ${(p) => p.$c.itemActiveText};
        font-weight: 600;
    }
    &.active::before {
        content: '';
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        width: 3px;
        border-radius: 4px 0 0 4px;
        background: ${(p) => p.$accent};
    }
`;

const Badge = styled.span`
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: ${(p) => p.$c.badge};
    color: ${(p) => p.$c.badgeText};
    font-size: 13px;
    font-weight: 600;
    text-transform: uppercase;
`;

const Content = styled.main`
    flex: 1 1 0;
    min-width: 0;
    height: 100%;
    overflow: auto;
    position: relative;
`;

const Scrim = styled.div`
    display: none;
    @media (max-width: ${NARROW}px) {
        display: ${(p) => (p.$open ? 'block' : 'none')};
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.45);
        z-index: 10;
    }
`;

const MenuIcon = () => (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none" />
    </svg>
);

const HomeIcon = () => (
    <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3 9.5 10 3l7 6.5V17h-4.5v-5h-5v5H3z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
);

// Every icon in @splunk/react-icons, each as its own lazily loaded chunk: only
// the icons a publication names in DASHPUB_NAV_ICONS are ever fetched.
const iconLoaders = import.meta.glob('/node_modules/@splunk/react-icons/[A-Z]*.js');
const iconCache = new Map();

function loadIcon(name) {
    if (!iconCache.has(name)) {
        const loader = iconLoaders[`/node_modules/@splunk/react-icons/${name}.js`];
        iconCache.set(
            name,
            loader
                ? loader()
                      .then((m) => {
                          const c = m && (m.default && m.default.default ? m.default.default : m.default || m);
                          return typeof c === 'function' || (c && typeof c === 'object' && c.$$typeof) ? c : null;
                      })
                      .catch(() => null)
                : Promise.resolve(null)
        );
    }
    return iconCache.get(name);
}

/** A dashboard's badge: its icon when one is configured and exists, else its letter. */
function BadgeContent({ dashboard, icon }) {
    const [Icon, setIcon] = useState(null);
    useEffect(() => {
        let live = true;
        setIcon(null);
        if (icon) loadIcon(icon).then((c) => { if (live && c) setIcon(() => c); });
        return () => { live = false; };
    }, [icon]);
    return Icon ? <Icon width={17} height={17} data-icon={icon} aria-hidden="true" /> : badgeLetter(dashboard);
}

const isTruthy = (v) => v === '' || v === 'true' || v === '1' || v === 'yes';

/** True when this publication asked for the sidebar frame. */
export function useSidebarNav() {
    const { config } = useConfig();
    return config?.nav?.layout === 'sidebar';
}

function initiallyOpen() {
    if (typeof window === 'undefined') return true;
    if (window.innerWidth <= NARROW) return false;
    try {
        return window.localStorage.getItem(STORAGE_KEY) !== '1';
    } catch {
        return true;
    }
}

export default function SidebarShell({ children }) {
    const { config } = useConfig();
    const location = useLocation();
    const [searchParams] = useSearchParams();
    const [dashboards, setDashboards] = useState([]);
    const [open, setOpen] = useState(initiallyOpen);

    const enabled = config?.nav?.layout === 'sidebar';
    const fullscreen = isTruthy(searchParams.get('fullscreen')) || isTruthy(searchParams.get('kiosk'));
    // Read once, from the address the page was opened with: the dashboard rewrites the query
    // as tabs and tokens change, and the frame must not come back half way through a capture.
    const [framedAtLoad] = useState(() => isFramed('sidebar', typeof window !== 'undefined' ? window.location.search : ''));

    useEffect(() => {
        if (!enabled) return undefined;
        let live = true;
        fetch('/api/dashboards')
            .then((r) => (r.ok ? r.json() : { dashboards: [] }))
            .then((d) => { if (live) setDashboards(Array.isArray(d.dashboards) ? d.dashboards : []); })
            .catch(() => { /* the frame still works without the list */ });
        return () => { live = false; };
    }, [enabled]);

    // On a narrow screen the drawer closes once a page has been chosen.
    useEffect(() => {
        if (typeof window !== 'undefined' && window.innerWidth <= NARROW) setOpen(false);
    }, [location.pathname]);

    const groups = useMemo(() => groupDashboards(dashboards, !!config?.nav?.groupByTag), [dashboards, config]);
    const icons = useMemo(() => parseIconMap(config?.nav?.icons), [config]);

    if (!enabled || fullscreen || !framedAtLoad) return children;

    const c = palettes[config?.theme === 'dark' ? 'dark' : 'light'];
    const stops = accentStops(config?.nav?.accent);
    const accent = accentBackground(stops, '180deg'); // down the active item's edge
    const accentAcross = accentBackground(stops, '90deg'); // along the rule under the top bar
    const toggle = () => {
        setOpen((was) => {
            const next = !was;
            try {
                if (window.innerWidth > NARROW) window.localStorage.setItem(STORAGE_KEY, next ? '0' : '1');
            } catch { /* private mode */ }
            return next;
        });
    };
    const title = config?.title || 'Dashboards';

    return (
        <Frame $c={c} data-test="dashpub-shell">
            <TopBar $c={c}>
                {!open && (
                    <Toggle type="button" $color={c.barText} onClick={toggle} aria-label="Show navigation" aria-expanded="false" data-test="nav-toggle">
                        <MenuIcon />
                    </Toggle>
                )}
                <Brand to="/" aria-label={`${title}: home`}>
                    {config?.nav?.logo && <img src={config.nav.logo} alt="" />}
                    {config?.nav?.logo && <BrandRule $c={c} />}
                    <SiteTitle>{title}</SiteTitle>
                </Brand>
                {config?.hostedBy && (
                    <HostedBy $c={c}>
                        Hosted by{' '}
                        <a href={config.hostedByUrl || '#'} target="_blank" rel="noreferrer">{config.hostedBy}</a>
                    </HostedBy>
                )}
            </TopBar>
            <AccentRule $accent={accentAcross} />
            <Body>
                <Rail $c={c} $open={open} aria-label="Dashboards" aria-hidden={!open} data-test="dashpub-sidebar">
                    <RailInner>
                        <RailToggleRow>
                            <Toggle type="button" $color={c.item} onClick={toggle} aria-label="Hide navigation" aria-expanded="true" tabIndex={open ? 0 : -1} data-test="nav-toggle">
                                <MenuIcon />
                            </Toggle>
                        </RailToggleRow>
                        <Item to="/" end $c={c} $accent={accent} tabIndex={open ? 0 : -1}>
                            <Badge $c={c}><HomeIcon /></Badge>
                            Home
                        </Item>
                        {groups.map((group, gi) => (
                            <React.Fragment key={group.heading || `group-${gi}`}>
                                {group.heading && <GroupHeading $c={c}>{group.heading}</GroupHeading>}
                                {group.items.map((d) => (
                                    <Item key={d.id} to={`/${d.id}`} $c={c} $accent={accent} tabIndex={open ? 0 : -1} data-dashboard={d.id}>
                                        <Badge $c={c}><BadgeContent dashboard={d} icon={icons[d.id]} /></Badge>
                                        {d.name || d.id}
                                    </Item>
                                ))}
                            </React.Fragment>
                        ))}
                    </RailInner>
                </Rail>
                <Scrim $open={open} onClick={toggle} />
                <Content data-test="dashpub-content">{children}</Content>
            </Body>
        </Frame>
    );
}
