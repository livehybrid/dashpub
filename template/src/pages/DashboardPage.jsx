import React, { useState, useEffect, Suspense } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import Page from '../components/Page';
import DashboardComponent from '../components/Dashboard';
import customPreset from '../preset';
import Loading from '../components/Loading';
import NoSSR from '../components/NoSSR';
import ViewSourceModal from '../components/ViewSourceModal';
import { useConfig } from '../contexts/ConfigContext';
import { isFramed } from '../lib/nav';
import { setAddressOwner } from '../lib/history';

export default function DashboardPage() {
    const [definition, setDefinition] = useState(null);
    const [loading, setLoading] = useState(true);
    const { config } = useConfig();

    // Use React Router's useParams instead of Next.js useRouter
    const { dashboard } = useParams();
    const [searchParams] = useSearchParams();

    // Fullscreen / kiosk mode: hides breadcrumbs, dashboard tabs and the
    // tab-rotator overlay so the dashboard fills the screen.
    // Enable via ?fullscreen=true (also accepts ?fullscreen=1 or ?kiosk=true).
    const isTruthy = (v) => v === '' || v === 'true' || v === '1' || v === 'yes';
    const fullscreen = isTruthy(searchParams.get('fullscreen')) || isTruthy(searchParams.get('kiosk'));
    // Inside the sidebar frame the dashboard fills the content area, not the window.
    const [framedAtLoad] = useState(() => isFramed('sidebar', window.location.search)); // see SidebarShell
    const framed = config?.nav?.layout === 'sidebar' && !fullscreen && framedAtLoad;

    console.log('Dashboard ID:', dashboard);

    // Toggle a body class so global CSS can hide the Splunk-rendered tab bar
    // (which lives inside DashboardCore's own DOM, out of React's reach here).
    useEffect(() => {
        const cls = 'dashpub-fullscreen';
        document.body.classList.toggle(cls, fullscreen);
        return () => document.body.classList.remove(cls);
    }, [fullscreen]);

    // This page owns the address while it is on screen (see lib/history.js).
    useEffect(() => {
        setAddressOwner(window.location.pathname);
        return () => setAddressOwner(null);
    }, [dashboard]);

    useEffect(() => {
        let current = true; // false once the address has moved on: a slow answer must not overwrite a newer one
        // Fetch the dashboard definition from the API if dashboard is present
        async function fetchDashboardDefinition() {
            if (!dashboard) return;
            
            try {
                const response = await fetch(`/api/dashboards/${dashboard}/definition`);
                if (!response.ok) {
                    throw new Error(`Failed to load dashboard: ${response.status} ${response.statusText}`);
                }
                const data = await response.json();
                if (current) setDefinition(data);
            } catch (error) {
                console.error('Error fetching dashboard definition:', error);
            } finally {
                if (current) setLoading(false);
            }
        }
        
        if (dashboard) {
            // Going from one dashboard straight to another (the sidebar does this)
            // keeps this component mounted: drop the old definition first, or the
            // previous dashboard stays on screen under the new address.
            setDefinition(null);
            setLoading(true);
            fetchDashboardDefinition();
        }
        return () => {
            current = false;
        };
    }, [dashboard]);

    if (loading) {
        return <Loading />;
    }

    return (
        <Page
            title={definition?.title || 'Dashboard'}
            description={definition?.description}
            imageUrl={(() => {
                // First priority: screenshotUrl from dashboard definition
                if (definition?.screenshotUrl) {
                    return definition.screenshotUrl;
                }
                
                // Second priority: construct URL from config if screenshots are enabled
                if (config?.screenshots?.enabled) {
                    const baseUrl = config.screenshots.baseUrl || '';
                    const dir = config.screenshots.dir || 'screenshots';
                    const ext = config.screenshots.ext || 'jpg';
                    
                    // If baseUrl is empty, use dashboard name; otherwise use hash
                    const filename = (!baseUrl || baseUrl === '') 
                        ? dashboard 
                        : (definition?.screenshotHash || dashboard);
                    
                    if (baseUrl && baseUrl !== '') {
                        return `${baseUrl}/${dir}/${filename}.${ext}`;
                    } else {
                        // Relative path when baseUrl is empty
                        return `/${dir}/${filename}.${ext}`;
                    }
                }
                
                // Fallback: hardcoded path
                return `/screenshot/${dashboard}.jpg`;
            })()}
            path={`/${dashboard}`}
            theme={definition?.theme || 'light'}
            baseUrl={config?.baseUrl || null}
            showBreadcrumbs={!fullscreen}
        >
            <NoSSR>
                {config?.viewSource && (
                    <ViewSourceModal definition={definition} title={definition?.title} />
                )}
                <Suspense fallback={<Loading />}>
                    <DashboardComponent
                        // DashboardCore takes its definition once, when it mounts:
                        // a new dashboard needs a new instance.
                        key={dashboard}
                        preset={customPreset}
                        definition={definition}
                        {...(framed ? { width: '100%', height: '100%' } : {})}
                    />
                </Suspense>
            </NoSSR>
        </Page>
    );
}
