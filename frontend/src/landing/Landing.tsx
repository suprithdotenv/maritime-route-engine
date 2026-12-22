import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  Anchor, ArrowRight, BookOpen, ChevronDown, CircleSlash, Clock3, Compass, Flag, GitBranch, Layers3, MapPin, Navigation, Route as RouteIcon,
  ShieldCheck, Ship, Spline, Waypoints,
} from 'lucide-react';
import { getHealth, getMeta, listPorts } from '../services/api';
import type { MetaPassage, Port, ReadinessResponse } from '../types';
import { webglAvailable } from '../components/maps/style';
import { ErrorBoundary } from '../components/common/ErrorBoundary';
import { DOCS_URL, PLAN_HREF, REPO_URL } from '../lib/router';
import { GithubIcon, Logo } from '../components/common/Logo';
import { SHOWCASE } from './showcase';

const HeroGlobe = lazy(() => import('./HeroGlobe'));
const CoverageMap = lazy(() => import('./CoverageMap'));

/** Live facts from the API; every number on this page comes from here or from the showcase routes. */
function useLiveFacts() {
  const [ports, setPorts] = useState<Port[]>([]);
  const [passages, setPassages] = useState<MetaPassage[]>([]);
  const [health, setHealth] = useState<ReadinessResponse | null>(null);
  const [apiDown, setApiDown] = useState(false);
  const [metaSettled, setMetaSettled] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    listPorts(undefined, 200, ctrl.signal).then((r) => setPorts(r.ports)).catch(() => setApiDown(true));
    getMeta().then((m) => setPassages(m.passages)).catch(() => setApiDown(true)).finally(() => setMetaSettled(true));
    getHealth(ctrl.signal).then((h) => setHealth(h.body)).catch(() => setApiDown(true));
    return () => ctrl.abort();
  }, []);
  const waterPolygons = useMemo(() => {
    const fp = String(health?.versions?.dataset_fingerprint ?? '');
    const m = /n=(\d+)/.exec(fp);
    return m ? Number(m[1]) : null;
  }, [health]);
  return { ports, passages, health, apiDown, metaSettled, waterPolygons };
}

/** Mounts children only once the placeholder approaches the viewport (keeps WebGL contexts and tiles off until needed). */
function WhenVisible({ children, className }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setShow(true), { rootMargin: '300px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} className={className}>{show ? children : null}</div>;
}

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString());

function SectionHeading({ eyebrow, title, children }: { eyebrow: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="max-w-2xl">
      <div className="mb-3 text-xs font-semibold uppercase tracking-[0.22em] text-accent">{eyebrow}</div>
      <h2 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">{title}</h2>
      {children && <p className="mt-4 text-base leading-relaxed text-muted">{children}</p>}
    </div>
  );
}

function GlobeFallback({ reason }: { reason: string }) {
  return (
    <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
      <div className="absolute right-[-20vmin] top-1/2 h-[110vmin] w-[110vmin] -translate-y-1/2 rounded-full bg-[radial-gradient(circle_at_35%_35%,#16466b_0%,#0b2742_38%,#06182b_62%,#040a13_75%)] opacity-80 sm:right-[-8vmin]" />
      <div className="absolute bottom-4 right-4 text-[11px] text-faint">{reason}</div>
    </div>
  );
}

export function Landing() {
  const facts = useLiveFacts();
  const [scrolled, setScrolled] = useState(false);
  const [globeFailed, setGlobeFailed] = useState(() => !webglAvailable());
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  const supported = facts.passages.filter((p) => p.supported);
  const unsupported = facts.passages.filter((p) => !p.supported);
  const ready = facts.health?.status === 'ready';

  const scrollTo = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="min-h-full bg-abyss text-ink">
      {/* Header */}
      <header className={`fixed inset-x-0 top-0 z-50 transition-colors duration-300 ${scrolled ? 'border-b border-line/70 bg-abyss/80 backdrop-blur-md' : 'border-b border-transparent'}`}>
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-5 sm:px-8">
          <a href="#/" className="flex items-center gap-2.5" aria-label="VoyageIQ home"><Logo /></a>
          <nav className="ml-6 hidden items-center gap-7 text-sm text-muted md:flex" aria-label="Sections">
            <a href="#how" onClick={scrollTo('how')} className="transition-colors hover:text-ink">How it works</a>
            <a href="#intelligence" onClick={scrollTo('intelligence')} className="transition-colors hover:text-ink">Routing intelligence</a>
            <a href="#coverage" onClick={scrollTo('coverage')} className="transition-colors hover:text-ink">Coverage</a>
            <a href="#capabilities" onClick={scrollTo('capabilities')} className="transition-colors hover:text-ink">Capabilities</a>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="hidden h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-white/5 hover:text-ink sm:flex" aria-label="Source code on GitHub" title="GitHub">
              <GithubIcon className="h-[18px] w-[18px]" />
            </a>
            <a href={PLAN_HREF} className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-sm font-semibold text-abyss transition-colors hover:bg-accent-strong">
              Open planner <ArrowRight className="h-4 w-4" />
            </a>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative h-[100svh] min-h-[600px] overflow-hidden" aria-labelledby="hero-title">
        {globeFailed ? (
          <GlobeFallback reason="Interactive globe unavailable (WebGL is off in this browser)." />
        ) : (
          <ErrorBoundary fallback={() => <GlobeFallback reason="The interactive globe could not start." />}>
            <Suspense fallback={null}>
              <HeroGlobe ports={facts.ports} onFailed={() => setGlobeFailed(true)} />
            </Suspense>
          </ErrorBoundary>
        )}
        {/* Legibility gradients (do not block globe interaction) */}
        <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(4,10,19,0.92)_0%,rgba(4,10,19,0.55)_38%,rgba(4,10,19,0)_65%)] max-md:bg-[linear-gradient(180deg,rgba(4,10,19,0.15)_0%,rgba(4,10,19,0.2)_40%,rgba(4,10,19,0.94)_78%)]" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-abyss to-transparent" />

        <div className="pointer-events-none relative mx-auto flex h-full max-w-7xl flex-col justify-end px-5 pb-24 sm:px-8 md:justify-center md:pb-0">
          <div className="pointer-events-auto max-w-xl">
            <div className="rise mb-5 inline-flex items-center gap-2 rounded-full border border-line bg-abyss/60 px-3 py-1 text-xs text-muted backdrop-blur" style={{ animationDelay: '0.05s' }}>
              <span className={`h-1.5 w-1.5 rounded-full ${ready ? 'bg-ok' : facts.apiDown ? 'bg-danger' : 'bg-warn'}`} />
              {ready ? `Routing engine online · ${fmt(facts.health?.checks.graph_nodes)} ocean graph nodes` : facts.apiDown ? 'Routing engine unreachable right now' : 'Connecting to the routing engine…'}
            </div>
            <h1 id="hero-title" className="rise text-5xl font-semibold tracking-[0.18em] text-ink sm:text-6xl lg:text-7xl" style={{ animationDelay: '0.12s' }}>VOYAGEIQ</h1>
            <p className="rise mt-4 text-2xl font-medium tracking-tight text-ink/95 sm:text-3xl" style={{ animationDelay: '0.2s' }}>Intelligent Maritime Route Planning.</p>
            <p className="rise mt-3 max-w-md text-base leading-relaxed text-muted sm:text-lg" style={{ animationDelay: '0.28s' }}>Explore smarter routes across the world&apos;s oceans.</p>
            <div className="rise mt-8 flex flex-wrap items-center gap-3" style={{ animationDelay: '0.36s' }}>
              <a href={PLAN_HREF} className="group flex h-12 items-center gap-2 rounded-xl bg-accent px-6 text-[15px] font-semibold text-abyss shadow-[0_10px_30px_-10px_rgba(94,211,230,0.6)] transition-all hover:bg-accent-strong">
                Explore Routes <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </a>
              <a href="#how" onClick={scrollTo('how')} className="flex h-12 items-center rounded-xl border border-line bg-abyss/40 px-6 text-[15px] font-medium text-ink backdrop-blur transition-colors hover:border-[#2c4865] hover:bg-white/5">
                Discover VoyageIQ
              </a>
            </div>
          </div>
        </div>

        <div className="pointer-events-none absolute bottom-14 right-5 hidden max-w-xs text-right text-[11px] leading-relaxed text-faint sm:block sm:right-8">
          Lines are real routes computed by VoyageIQ.<br />Drag to rotate · Ctrl + scroll or two fingers to zoom
        </div>
        <a href="#how" onClick={scrollTo('how')} className="absolute bottom-6 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1 text-[11px] uppercase tracking-[0.2em] text-faint transition-colors hover:text-muted" aria-label="Scroll to learn more">
          <ChevronDown className="scroll-cue h-5 w-5" />
        </a>
      </section>

      {/* How it works */}
      <section id="how" className="scroll-mt-16 border-t border-line/60 bg-deep py-24 sm:py-28">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <SectionHeading eyebrow="How it works" title="From two ports to a validated sea route.">
            Pick where the voyage starts and ends, and VoyageIQ computes ocean routes that stay in navigable water, with the
            distance, the straits and canals on the way, and alternatives to compare.
          </SectionHeading>
          <ol className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: MapPin, title: 'Choose your origin', text: 'Search the port catalogue or any coastal place, type coordinates, or click the map.' },
              { icon: Flag, title: 'Select your destination', text: 'Add up to 10 intermediate stops and exclusion zones the route must avoid.' },
              { icon: RouteIcon, title: 'Calculate the route', text: 'The engine searches the global ocean graph, refines near coasts and validates every segment against water polygons.' },
              { icon: Compass, title: 'Explore the result', text: 'Compare alternatives, see the chokepoints transited, estimate an ETA for a vessel, or reroute from a new position.' },
            ].map((s, i) => (
              <li key={s.title} className="relative bg-deep p-7">
                <div className="mb-6 flex items-center justify-between">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-panel text-accent"><s.icon className="h-5 w-5" /></span>
                  <span className="font-mono text-xs text-faint">0{i + 1}</span>
                </div>
                <h3 className="text-base font-semibold text-ink">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{s.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Routing intelligence */}
      <section id="intelligence" className="scroll-mt-16 py-24 sm:py-28">
        <div className="mx-auto grid max-w-7xl gap-14 px-5 sm:px-8 lg:grid-cols-[1.15fr_1fr] lg:gap-20">
          <div>
            <SectionHeading eyebrow="Routing intelligence" title="Built on the geography of the sea, not straight lines.">
              Routes come from a graph of the world&apos;s oceans and are checked against high-resolution coastline data before they
              reach you. Nothing on the map is drawn by hand.
            </SectionHeading>
            <dl className="mt-12 space-y-8">
              {[
                { icon: Spline, title: 'Global ocean graph', text: `A precomputed graph of ${fmt(facts.health?.checks.graph_nodes)} ocean nodes and ${fmt(facts.health?.checks.graph_edges)} edges spans the world's seas. A* search finds the coarse path between any two navigable points.` },
                { icon: ShieldCheck, title: 'Land avoidance', text: `Every returned segment is tested against ${facts.waterPolygons ? facts.waterPolygons.toLocaleString() : 'the'} OpenStreetMap water polygons. A segment that clips land is repaired; if it cannot be, the route is rejected rather than shown.` },
                { icon: Layers3, title: 'Regional route refinement', text: 'Near coasts and in straits the coarse path is refined on a local corridor graph, at three selectable levels of detail.' },
                { icon: GitBranch, title: 'Canal and strait corridors', text: supported.length ? `Dedicated corridors model ${supported.map((p) => p.name).join(', ')}.` : 'Dedicated corridors model the major canals and straits.' },
                { icon: Waypoints, title: 'Chokepoint awareness', text: 'Each route lists the straits and canals it transits, and alternatives are generated that avoid a chokepoint when the geography allows.' },
              ].map((f) => (
                <div key={f.title} className="flex gap-4">
                  <dt className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-panel text-accent"><f.icon className="h-[18px] w-[18px]" /></dt>
                  <dd>
                    <div className="font-semibold text-ink">{f.title}</div>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{f.text}</p>
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <aside className="self-start rounded-2xl border border-line bg-panel/70 p-6 lg:sticky lg:top-24" aria-label="Live engine status">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Live engine</span>
              <span className={`flex items-center gap-1.5 text-xs ${ready ? 'text-ok' : facts.apiDown ? 'text-danger' : 'text-warn'}`}>
                <span className="h-1.5 w-1.5 rounded-full bg-current" /> {ready ? 'Ready' : facts.apiDown ? 'Unreachable' : 'Checking'}
              </span>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line">
              {[
                ['Water polygons', fmt(facts.waterPolygons)],
                ['Ocean graph nodes', fmt(facts.health?.checks.graph_nodes)],
                ['Graph edges', fmt(facts.health?.checks.graph_edges)],
                ['Corridors modelled', facts.passages.length ? String(supported.length) : '—'],
              ].map(([k, v]) => (
                <div key={k} className="bg-panel p-4">
                  <div className="tabular text-2xl font-semibold text-ink">{v}</div>
                  <div className="mt-1 text-xs text-muted">{k}</div>
                </div>
              ))}
            </div>
            {unsupported.length > 0 && (
              <p className="mt-5 flex gap-2 text-xs leading-relaxed text-muted">
                <CircleSlash className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" />
                <span>Not modelled: {unsupported.map((p) => p.name).join(', ')}. Routes that would use it go around instead and are flagged.</span>
              </p>
            )}
            <p className="mt-4 text-[11px] leading-relaxed text-faint">
              Figures are read from this deployment&apos;s API ({String(facts.health?.versions?.engine ?? 'engine version unavailable')}).
            </p>
          </aside>
        </div>
      </section>

      {/* Coverage */}
      <section id="coverage" className="scroll-mt-16 border-y border-line/60 bg-deep py-24 sm:py-28">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <SectionHeading eyebrow="Global connectivity" title="Any two points in navigable water.">
              The catalogue lists {facts.ports.length ? facts.ports.length : 'a set of'} major ports for quick selection, but routes can start or end at any coastal
              position worldwide. Highlighted corridors are where the engine models canal and strait passages explicitly.
            </SectionHeading>
            <div className="flex gap-5 text-xs text-muted">
              <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full bg-accent" /> Catalogue port</span>
              <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full border-2 border-warn" /> Modelled corridor</span>
              <span className="flex items-center gap-2"><span className="h-0.5 w-4 rounded bg-accent/60" /> Example route</span>
            </div>
          </div>
          <div className="relative mt-10 h-[340px] overflow-hidden rounded-2xl border border-line bg-abyss sm:h-[460px]">
            <WhenVisible className="absolute inset-0">
              <CoverageSlot ports={facts.ports} passages={facts.passages} ready={facts.metaSettled} apiDown={facts.apiDown} />
            </WhenVisible>
          </div>
          <ul className="mt-6 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {SHOWCASE.routes.map((r) => (
              <li key={`${r.from}-${r.to}`} className="flex min-w-0 items-baseline justify-between gap-3 rounded-xl border border-line/80 bg-panel/50 px-4 py-3">
                <span className="min-w-0 truncate text-ink" title={`${r.from} → ${r.to}`}>{r.from} → {r.to}</span>
                <span className="tabular shrink-0 text-muted">{r.distance_nm.toLocaleString()} nm</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-faint">Example routes computed by this engine on {SHOWCASE.generated} (shortest candidate, refinement level 1).</p>
        </div>
      </section>

      {/* Capabilities */}
      <section id="capabilities" className="scroll-mt-16 py-24 sm:py-28">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <SectionHeading eyebrow="Capabilities" title="Everything in the planner is working software.">
            What you can do in VoyageIQ today, each backed by the same API the planner uses.
          </SectionHeading>
          <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {[
              { icon: RouteIcon, title: 'Route alternatives', text: 'Up to three validated candidates per request, ranked by distance, each with an explanation of how it differs.' },
              { icon: CircleSlash, title: 'Exclusion zones', text: 'Draw polygons or circles, optionally time-limited, and every new route is planned around them.' },
              { icon: Waypoints, title: 'Waypoints', text: 'Route through up to ten intermediate stops in order, with each leg refined and validated.' },
              { icon: Clock3, title: 'Voyage estimates', text: 'Duration and ETA for a vessel and departure time, plus fuel and CO₂ baselines that abstain when inputs are missing.' },
              { icon: Navigation, title: 'Reroute', text: 'Recompute from a new current position and compare the result against the previous plan.' },
              { icon: Ship, title: 'Voyage simulation', text: 'Play back a route at chosen speed with passage events. Clearly labelled: it is a simulation, not live AIS tracking.' },
            ].map((c) => (
              <div key={c.title} className="group rounded-2xl border border-line bg-panel/60 p-6 transition-colors hover:border-[#2a4462] hover:bg-panel">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/10 text-accent"><c.icon className="h-5 w-5" /></span>
                <h3 className="mt-5 font-semibold text-ink">{c.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{c.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="px-5 pb-24 sm:px-8 sm:pb-28">
        <div className="relative mx-auto max-w-7xl overflow-hidden rounded-3xl border border-line bg-[radial-gradient(120%_140%_at_100%_0%,#0f3552_0%,#0a1c2e_45%,#07111d_100%)] px-6 py-14 sm:px-14 sm:py-16">
          <div className="max-w-xl">
            <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">Plan your first route.</h2>
            <p className="mt-4 text-muted">Open the planner, choose two ports and see the route the engine finds. No account needed.</p>
            <a href={PLAN_HREF} className="group mt-8 inline-flex h-12 items-center gap-2 rounded-xl bg-accent px-6 text-[15px] font-semibold text-abyss transition-colors hover:bg-accent-strong">
              Explore Routes <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </a>
          </div>
          <Anchor className="pointer-events-none absolute -bottom-10 -right-6 h-56 w-56 text-white/[0.03] sm:h-72 sm:w-72" aria-hidden="true" />
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-line/60 bg-deep">
        <div className="mx-auto grid max-w-7xl gap-10 px-5 py-14 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <Logo />
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted">Maritime route planning and route intelligence on a global ocean graph.</p>
            <p className="mt-4 max-w-sm text-xs leading-relaxed text-faint">
              Decision support only, not certified navigation software. VoyageIQ does not account for water depth, draft,
              weather, tides, traffic separation schemes or live vessel positions.
            </p>
          </div>
          <nav aria-label="Product">
            <div className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Product</div>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li><a href={PLAN_HREF} className="text-ink/90 hover:text-accent">Route planner</a></li>
              <li><a href="#how" onClick={scrollTo('how')} className="text-ink/90 hover:text-accent">How it works</a></li>
              <li><a href="#intelligence" onClick={scrollTo('intelligence')} className="text-ink/90 hover:text-accent">Routing intelligence</a></li>
              <li><a href="#capabilities" onClick={scrollTo('capabilities')} className="text-ink/90 hover:text-accent">Capabilities</a></li>
            </ul>
          </nav>
          <nav aria-label="Resources">
            <div className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Resources</div>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li><a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-ink/90 hover:text-accent"><BookOpen className="h-3.5 w-3.5" /> Documentation</a></li>
              <li><a href={`${REPO_URL}/blob/main/docs/API.md`} target="_blank" rel="noopener noreferrer" className="text-ink/90 hover:text-accent">API reference</a></li>
              <li><a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-ink/90 hover:text-accent"><GithubIcon className="h-3.5 w-3.5" /> GitHub repository</a></li>
            </ul>
          </nav>
        </div>
        <div className="border-t border-line/60">
          <p className="mx-auto max-w-7xl px-5 py-5 text-[11px] leading-relaxed text-faint sm:px-8">
            Map data © OpenStreetMap contributors, © OpenMapTiles, served by OpenFreeMap · Relief: Natural Earth · Imagery: NASA Global
            Imagery Browse Services (GIBS), Blue Marble. The Panama Canal is not modelled.
          </p>
        </div>
      </footer>
    </div>
  );
}

function CoverageSlot({ ports, passages, ready, apiDown }: { ports: Port[]; passages: MetaPassage[]; ready: boolean; apiDown: boolean }) {
  const [failed, setFailed] = useState(() => !webglAvailable());
  if (failed || !ports.length || !ready) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted">
        {failed ? 'The coverage map needs WebGL, which is unavailable in this browser.'
          : apiDown && !ports.length ? 'The routing API cannot be reached right now, so the port catalogue cannot be shown. Please try again later.'
          : 'Loading the port catalogue…'}
      </div>
    );
  }
  return (
    <ErrorBoundary fallback={() => <div className="flex h-full items-center justify-center text-sm text-muted">The coverage map could not start.</div>}>
      <Suspense fallback={<div className="skeleton h-full w-full rounded-none" />}>
        <CoverageMap ports={ports} passages={passages} onFailed={() => setFailed(true)} />
      </Suspense>
    </ErrorBoundary>
  );
}
