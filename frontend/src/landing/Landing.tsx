import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  Anchor, ArrowRight, BookOpen, ChevronDown, CircleSlash, Clock3, Compass, Flag, GitBranch, Layers3, MapPin, Menu, Navigation, Route as RouteIcon,
  ShieldCheck, Ship, Spline, Waypoints, X,
} from 'lucide-react';
import { getHealth, getMeta, getPortIndex, type PortIndexEntry } from '../services/api';
import type { MetaPassage, ReadinessResponse } from '../types';
import { webglAvailable } from '../components/maps/style';
import { ErrorBoundary } from '../components/common/ErrorBoundary';
import { DOCS_URL, OPS_HREF, PLAN_HREF, REPO_URL } from '../lib/router';
import { GithubIcon, Logo } from '../components/common/Logo';
import { SHOWCASE } from './showcase';

const HeroGlobe = lazy(() => import('./HeroGlobe'));
const CoverageMap = lazy(() => import('./CoverageMap'));

/** Live facts from the API; every number on this page comes from here or from the showcase routes. */
function useLiveFacts() {
  const [ports, setPorts] = useState<PortIndexEntry[]>([]);
  const [passages, setPassages] = useState<MetaPassage[]>([]);
  const [health, setHealth] = useState<ReadinessResponse | null>(null);
  const [apiDown, setApiDown] = useState(false);
  const [metaSettled, setMetaSettled] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    getPortIndex(ctrl.signal).then((r) => setPorts(r.ports)).catch(() => setApiDown(true));
    getMeta().then((m) => setPassages(m.passages)).catch(() => setApiDown(true)).finally(() => setMetaSettled(true));
    getHealth(ctrl.signal).then((h) => setHealth(h.body)).catch(() => setApiDown(true));
    return () => ctrl.abort();
  }, []);
  const waterPolygons = useMemo(() => {
    const fp = String(health?.versions?.dataset_fingerprint ?? '');
    const m = /n=(\d+)/.exec(fp);
    return m ? Number(m[1]) : null;
  }, [health]);
  const countries = useMemo(() => new Set(ports.map((p) => p.country)).size, [ports]);
  const majorPorts = useMemo(() => ports.filter((p) => p.harbor_size === 'Large'), [ports]);
  return { ports, majorPorts, countries, passages, health, apiDown, metaSettled, waterPolygons };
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

/** Fades content up as it enters the viewport (instant under prefers-reduced-motion, see index.css). */
function Reveal({ children, className = '', delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setShown(true);
        io.disconnect();
      }
    }, { rootMargin: '0px 0px -8% 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} className={`reveal ${shown ? 'reveal-in' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>{children}</div>;
}

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString());

function Eyebrow({ children }: { children: React.ReactNode }) {
  return <div className="mb-4 text-xs font-semibold uppercase tracking-[0.24em] text-ocean">{children}</div>;
}

function GlobeFallback({ reason }: { reason: string }) {
  return (
    <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
      <div className="absolute left-1/2 top-[48%] h-[150vmin] w-[150vmin] -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_50%_30%,#7CC9E8_0%,#3B97C4_35%,#2587B8_60%,#1E6A91_75%)] shadow-[0_0_120px_40px_rgba(124,201,232,0.45)]" />
      <div className="absolute bottom-4 left-4 rounded-full bg-white/80 px-3 py-1 text-[11px] text-muted">{reason}</div>
    </div>
  );
}

const NAV = [
  { id: 'how', label: 'How it works' },
  { id: 'intelligence', label: 'Routing intelligence' },
  { id: 'coverage', label: 'Coverage' },
  { id: 'capabilities', label: 'Capabilities' },
];

function FloatingNav({ scrolled, onNav }: { scrolled: boolean; onNav: (id: string) => (e: React.MouseEvent) => void }) {
  const [open, setOpen] = useState(false);
  const go = (id: string) => (e: React.MouseEvent) => {
    setOpen(false);
    onNav(id)(e);
  };
  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-50 px-3 pt-3 sm:px-5 sm:pt-4">
      <div className={`pointer-events-auto mx-auto flex h-14 max-w-6xl items-center gap-4 rounded-2xl border px-3 pl-4 transition-all duration-300 sm:px-4 sm:pl-5 ${scrolled ? 'border-line bg-white/90 shadow-[0_10px_30px_-16px_rgba(23,59,80,0.35)] backdrop-blur-xl' : 'border-white/70 bg-white/55 backdrop-blur-md'}`}>
        <a href="#/" className="flex shrink-0 items-center" aria-label="VoyageIQ home"><Logo /></a>
        <nav className="ml-4 hidden items-center gap-1 text-sm text-muted lg:flex" aria-label="Sections">
          {NAV.map((n) => (
            <a key={n.id} href={`#${n.id}`} onClick={go(n.id)} className="rounded-lg px-3 py-1.5 transition-colors hover:bg-mist/70 hover:text-ink">{n.label}</a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1.5">
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="hidden h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted transition-colors hover:bg-mist/70 hover:text-ink sm:flex" title="Source code on GitHub">
            <GithubIcon className="h-[17px] w-[17px]" /> <span className="hidden xl:inline">GitHub</span>
          </a>
          <a href={OPS_HREF} className="hidden h-9 items-center rounded-xl border border-deepsea/20 bg-white/70 px-3 text-sm font-semibold text-deepsea transition-colors hover:border-ocean hover:bg-white sm:flex">Operations</a>
          <a href={PLAN_HREF} className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-ink px-3 text-sm font-semibold text-white transition-colors hover:bg-[#0f2c3d] sm:px-3.5">
            <span className="max-[380px]:hidden">Open </span>Planner <ArrowRight className="h-4 w-4" />
          </a>
          <button type="button" onClick={() => setOpen((o) => !o)} className="flex h-9 w-9 items-center justify-center rounded-lg text-ink hover:bg-mist/70 lg:hidden" aria-expanded={open} aria-controls="mobile-nav" aria-label={open ? 'Close menu' : 'Open menu'}>
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>
      {open && (
        <nav id="mobile-nav" className="pointer-events-auto mx-auto mt-2 max-w-6xl rounded-2xl border border-line bg-white/95 p-2 shadow-[0_18px_40px_-20px_rgba(23,59,80,0.45)] backdrop-blur-xl lg:hidden" aria-label="Sections">
          {NAV.map((n) => (
            <a key={n.id} href={`#${n.id}`} onClick={go(n.id)} className="block rounded-xl px-4 py-3 text-[15px] text-ink hover:bg-mist/60">{n.label}</a>
          ))}
          <a href={OPS_HREF} className="block rounded-xl px-4 py-3 text-[15px] font-semibold text-deepsea hover:bg-mist/60">Operations (sign in)</a>
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-xl px-4 py-3 text-[15px] text-ink hover:bg-mist/60"><GithubIcon className="h-4 w-4" /> GitHub</a>
        </nav>
      )}
    </header>
  );
}

export function Landing() {
  const facts = useLiveFacts();
  const [scrolled, setScrolled] = useState(false);
  const [globeFailed, setGlobeFailed] = useState(() => !webglAvailable());
  const heroCopyRef = useRef<HTMLDivElement>(null);
  // Width of a classic vertical scrollbar: the hero copy shifts by it so its centre line is 50vw, like the globe's.
  const [scrollbar, setScrollbar] = useState(0);
  useEffect(() => {
    const read = () => setScrollbar(Math.max(0, window.innerWidth - document.documentElement.clientWidth));
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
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
    <div className="min-h-full overflow-x-clip bg-abyss text-ink">
      <FloatingNav scrolled={scrolled} onNav={scrollTo} />

      {/* Hero: copy and buttons first, the Earth below them, all on the viewport centre line. */}
      <section className="relative h-[100svh] min-h-[560px] overflow-hidden bg-[radial-gradient(120%_80%_at_50%_100%,#D3EBF6_0%,#E9F5FA_45%,#FAFCFA_80%)]" aria-labelledby="hero-title">
        {globeFailed ? (
          <GlobeFallback reason="Interactive globe unavailable (WebGL is off in this browser)." />
        ) : (
          <ErrorBoundary fallback={() => <GlobeFallback reason="The interactive globe could not start." />}>
            <Suspense fallback={null}>
              <HeroGlobe ports={facts.majorPorts} contentRef={heroCopyRef} onFailed={() => setGlobeFailed(true)} />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* One centred column: the copy and buttons first; the Earth is placed below them (HeroGlobe measures this block). */}
        <div className="pointer-events-none relative z-10 flex flex-col items-center px-5 pt-[clamp(80px,11svh,124px)] text-center" style={{ paddingLeft: `calc(1.25rem + ${scrollbar}px)` }}>
          <div ref={heroCopyRef} className="flex flex-col items-center">
            <h1 id="hero-title" className="rise text-[min(12vw,6.6svh,4.6rem)] font-light leading-none tracking-[0.22em] text-deepsea [text-shadow:0_1px_10px_rgba(250,252,250,0.9)] [margin-right:-0.22em]" style={{ animationDelay: '0.05s' }}>
              VOYAGEIQ
            </h1>
            <span className="rise mt-[clamp(10px,1.8svh,18px)] block h-[3px] w-14 rounded-full bg-[linear-gradient(90deg,#39B8B0,#7CC9E8)]" style={{ animationDelay: '0.1s' }} aria-hidden="true" />
            <p className="rise mt-[clamp(10px,1.8svh,18px)] max-w-[22ch] text-[clamp(1.3rem,min(5.4vw,3.4svh),2.15rem)] font-semibold leading-[1.15] tracking-tight text-ink [text-shadow:0_1px_10px_rgba(250,252,250,0.9)] sm:max-w-none" style={{ animationDelay: '0.14s' }}>
              Intelligent Maritime Route Planning.
            </p>
            <p className="rise mt-2 max-w-[30ch] text-[clamp(0.98rem,min(1.3vw,2.2svh),1.15rem)] leading-relaxed text-[#3B5563] [text-shadow:0_1px_10px_rgba(250,252,250,0.9)] sm:max-w-none" style={{ animationDelay: '0.22s' }}>
              Explore smarter routes across the world&apos;s oceans.
            </p>
            <div className="rise pointer-events-auto mt-[clamp(14px,2.6svh,26px)] flex flex-nowrap items-center justify-center gap-3 max-sm:gap-2" style={{ animationDelay: '0.3s' }}>
              <a href={PLAN_HREF} className="group flex h-12 shrink-0 items-center gap-2 rounded-2xl bg-ocean px-6 text-[15px] font-semibold text-white shadow-[0_14px_30px_-14px_rgba(22,78,99,0.9)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-deepsea hover:shadow-[0_18px_34px_-14px_rgba(22,78,99,0.95)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ocean max-sm:h-11 max-sm:px-4 max-sm:text-[14px]">
                Explore Routes <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </a>
              <a href="#how" onClick={scrollTo('how')} className="flex h-12 shrink-0 items-center rounded-2xl border border-deepsea/15 bg-white/85 px-6 text-[15px] font-medium text-deepsea shadow-[0_10px_24px_-18px_rgba(23,59,80,0.6)] backdrop-blur transition-all duration-200 hover:-translate-y-0.5 hover:border-reef hover:bg-white hover:text-ocean focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ocean max-sm:h-11 max-sm:px-4 max-sm:text-[14px]">
                Discover VoyageIQ
              </a>
            </div>
          </div>
        </div>

        <div className="pointer-events-none absolute bottom-5 left-5 z-10 hidden max-w-xs rounded-xl bg-white/80 px-3 py-2 text-[11px] leading-relaxed text-muted shadow-sm backdrop-blur sm:block">
          Lines are real routes computed by VoyageIQ; dots are major World Port Index ports.<br />Drag to rotate · Ctrl + scroll or two fingers to zoom
        </div>
        <a href="#how" onClick={scrollTo('how')} className="absolute bottom-5 left-1/2 z-10 flex -translate-x-1/2 items-center justify-center rounded-full bg-white/80 p-1.5 text-deepsea shadow-sm backdrop-blur transition-colors hover:bg-white" aria-label="Scroll to learn more">
          <ChevronDown className="scroll-cue h-5 w-5" />
        </a>
      </section>

      {/* How it works: a voyage line through four stops */}
      <section id="how" className="scroll-mt-20 bg-white py-24 sm:py-32">
        <div className="mx-auto max-w-6xl px-5 sm:px-8">
          <Reveal className="mx-auto max-w-2xl text-center">
            <Eyebrow>How VoyageIQ works</Eyebrow>
            <h2 className="text-3xl font-semibold tracking-tight sm:text-[2.6rem] sm:leading-[1.15]">From two ports to a validated sea route.</h2>
            <p className="mt-5 text-base leading-relaxed text-muted sm:text-lg">
              Pick where the voyage starts and ends, and VoyageIQ computes ocean routes that stay in navigable water, with the
              distance, the straits and canals on the way, and alternatives to compare.
            </p>
          </Reveal>
          <ol className="relative mt-16 grid gap-10 md:grid-cols-4 md:gap-6">
            <div className="absolute left-[12.5%] right-[12.5%] top-6 hidden border-t-2 border-dashed border-sky/70 md:block" aria-hidden="true" />
            {[
              { icon: MapPin, title: 'Choose your origin', text: 'Search 3,800 World Port Index ports or any coastal place, type coordinates, or click the map.' },
              { icon: Flag, title: 'Select your destination', text: 'Add up to 10 intermediate stops and exclusion zones the route must avoid.' },
              { icon: RouteIcon, title: 'Calculate the route', text: 'The engine searches the global ocean graph, refines near coasts and validates every segment against water polygons.' },
              { icon: Compass, title: 'Explore the result', text: 'Compare alternatives, see the chokepoints transited, estimate an ETA, or reroute from a new position.' },
            ].map((s, i) => (
              <li key={s.title} className="relative">
                <Reveal delay={i * 90} className="flex flex-col items-center text-center md:px-2">
                  <span className="relative z-10 flex h-12 w-12 items-center justify-center rounded-full border-4 border-white bg-mist text-ocean shadow-[0_6px_18px_-8px_rgba(37,135,184,0.6)]"><s.icon className="h-5 w-5" /></span>
                  <span className="mt-4 font-mono text-[11px] tracking-widest text-faint">STEP 0{i + 1}</span>
                  <h3 className="mt-1.5 text-lg font-semibold">{s.title}</h3>
                  <p className="mt-2 max-w-xs text-sm leading-relaxed text-muted">{s.text}</p>
                </Reveal>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Global maritime coverage: live catalogue numbers beside a chart of every port */}
      <section id="coverage" className="scroll-mt-20 bg-[linear-gradient(180deg,#F4FAFD_0%,#D9EFF8_100%)] py-24 sm:py-32">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="grid items-end gap-10 lg:grid-cols-[1fr_1.1fr]">
            <Reveal>
              <Eyebrow>Global maritime coverage</Eyebrow>
              <h2 className="text-3xl font-semibold tracking-tight sm:text-[2.6rem] sm:leading-[1.15]">Every port in the World Port Index, one click away.</h2>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-muted sm:text-lg">
                The port explorer lists the NGA World Port Index, cross-checked against Wikidata, and routes can also start or end at
                any coastal position. Highlighted circles are the canal and strait corridors the engine models explicitly.
              </p>
            </Reveal>
            <Reveal delay={80} className="grid grid-cols-3 gap-3">
              {[
                [fmt(facts.ports.length || null), 'ports in the catalogue'],
                [fmt(facts.countries || null), 'countries and territories'],
                [facts.passages.length ? String(supported.length) : '—', 'modelled corridors'],
              ].map(([v, k]) => (
                <div key={k} className="rounded-2xl border border-white bg-white/75 p-4 shadow-[0_10px_30px_-22px_rgba(23,59,80,0.6)] backdrop-blur sm:p-5">
                  <div className="tabular text-2xl font-semibold text-ink sm:text-3xl">{v}</div>
                  <div className="mt-1 text-xs leading-snug text-muted sm:text-sm">{k}</div>
                </div>
              ))}
            </Reveal>
          </div>
          <Reveal delay={120}>
            <div className="relative mt-12 h-[360px] overflow-hidden rounded-[28px] border border-white bg-mist shadow-[0_30px_60px_-40px_rgba(23,59,80,0.7)] sm:h-[500px]">
              <WhenVisible className="absolute inset-0">
                <CoverageSlot ports={facts.ports} passages={facts.passages} ready={facts.metaSettled} apiDown={facts.apiDown} />
              </WhenVisible>
              <div className="pointer-events-none absolute left-4 top-4 flex flex-wrap gap-2 text-xs text-ink">
                <span className="flex items-center gap-2 rounded-full bg-white/85 px-3 py-1 backdrop-blur"><span className="h-2.5 w-2.5 rounded-full bg-ocean" /> Port</span>
                <span className="flex items-center gap-2 rounded-full bg-white/85 px-3 py-1 backdrop-blur"><span className="h-2.5 w-2.5 rounded-full border-2 border-ok bg-foam" /> Modelled corridor</span>
                <span className="flex items-center gap-2 rounded-full bg-white/85 px-3 py-1 backdrop-blur"><span className="h-0.5 w-4 rounded bg-[#0E6E9E]" /> Example route</span>
              </div>
            </div>
          </Reveal>
          <ul className="mt-6 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {SHOWCASE.routes.map((r) => (
              <li key={`${r.from}-${r.to}`} className="flex min-w-0 items-baseline justify-between gap-3 rounded-xl border border-white bg-white/70 px-4 py-3">
                <span className="min-w-0 truncate" title={`${r.from} → ${r.to}`}>{r.from} → {r.to}</span>
                <span className="tabular shrink-0 text-muted">{r.distance_nm.toLocaleString()} nm</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-faint">Example routes computed by this engine on {SHOWCASE.generated} (shortest candidate, refinement level 1).</p>
        </div>
      </section>

      {/* Intelligent routing: method on the left, live engine figures on the right */}
      <section id="intelligence" className="scroll-mt-20 bg-abyss py-24 sm:py-32">
        <div className="mx-auto grid max-w-7xl gap-14 px-5 sm:px-8 lg:grid-cols-[1.15fr_1fr] lg:gap-20">
          <div>
            <Reveal>
              <Eyebrow>Intelligent routing</Eyebrow>
              <h2 className="max-w-xl text-3xl font-semibold tracking-tight sm:text-[2.6rem] sm:leading-[1.15]">Built on the geography of the sea, not straight lines.</h2>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-muted sm:text-lg">
                Routes come from a graph of the world&apos;s oceans and are checked against high-resolution coastline data before they
                reach you. Nothing on the map is drawn by hand.
              </p>
            </Reveal>
            <dl className="mt-12 space-y-7">
              {[
                { icon: Spline, title: 'Global ocean graph', text: `A precomputed graph of ${fmt(facts.health?.checks.graph_nodes)} ocean nodes and ${fmt(facts.health?.checks.graph_edges)} edges spans the world's seas. A* search finds the coarse path between any two navigable points.` },
                { icon: ShieldCheck, title: 'Land avoidance', text: `Every returned segment is tested against ${facts.waterPolygons ? facts.waterPolygons.toLocaleString() : 'the'} OpenStreetMap water polygons. A segment that clips land is repaired; if it cannot be, the route is rejected rather than shown.` },
                { icon: Layers3, title: 'Regional route refinement', text: 'Near coasts and in straits the coarse path is refined on a local corridor graph, at three selectable levels of detail.' },
              ].map((f, i) => (
                <Reveal key={f.title} delay={i * 70} className="flex gap-4">
                  <dt className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-mist text-ocean"><f.icon className="h-5 w-5" /></dt>
                  <dd>
                    <div className="font-semibold">{f.title}</div>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{f.text}</p>
                  </dd>
                </Reveal>
              ))}
            </dl>
          </div>

          <Reveal className="self-start lg:sticky lg:top-28">
            <aside className="rounded-[28px] border border-line bg-white p-6 shadow-[0_30px_60px_-45px_rgba(23,59,80,0.7)] sm:p-8" aria-label="Live engine status">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Live engine</span>
                <span className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${ready ? 'bg-foam/60 text-ok' : facts.apiDown ? 'bg-danger/10 text-danger' : 'bg-warn/10 text-warn'}`}>
                  <span className="h-1.5 w-1.5 rounded-full bg-current" /> {ready ? 'Ready' : facts.apiDown ? 'Unreachable' : 'Checking'}
                </span>
              </div>
              <div className="mt-6 grid grid-cols-2 gap-3">
                {[
                  ['Water polygons', fmt(facts.waterPolygons)],
                  ['Ocean graph nodes', fmt(facts.health?.checks.graph_nodes)],
                  ['Graph edges', fmt(facts.health?.checks.graph_edges)],
                  ['Catalogue ports', fmt(facts.ports.length || null)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-2xl bg-abyss p-4">
                    <div className="tabular text-2xl font-semibold">{v}</div>
                    <div className="mt-1 text-xs text-muted">{k}</div>
                  </div>
                ))}
              </div>
              <p className="mt-5 text-[11px] leading-relaxed text-faint">
                Figures are read from this deployment&apos;s API ({String(facts.health?.versions?.engine ?? 'engine version unavailable')}).
              </p>
            </aside>
          </Reveal>
        </div>
      </section>

      {/* Canal and strait awareness: one tile per corridor, straight from GET /api/v1/meta */}
      <section id="passages" className="scroll-mt-20 bg-[linear-gradient(160deg,#2587B8_0%,#2F8DB8_45%,#3FA3C4_100%)] py-24 text-white sm:py-32">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="grid gap-10 lg:grid-cols-[1fr_1.3fr] lg:items-end">
            <Reveal>
              <div className="mb-4 text-xs font-semibold uppercase tracking-[0.24em] text-foam">Canal and strait awareness</div>
              <h2 className="text-3xl font-semibold tracking-tight sm:text-[2.6rem] sm:leading-[1.15]">The world&apos;s chokepoints, modelled one by one.</h2>
            </Reveal>
            <Reveal delay={60}>
              <p className="text-base leading-relaxed text-white/85 sm:text-lg">
                Each route lists the straits and canals it transits, and alternatives avoid a chokepoint when the geography allows.
                Where the data cannot support a passage, VoyageIQ says so instead of drawing a line through it.
              </p>
            </Reveal>
          </div>
          <ul className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {(facts.passages.length ? facts.passages : []).map((p, i) => (
              <li key={p.id}>
                <Reveal delay={i * 50} className={`h-full rounded-2xl border p-5 transition-colors ${p.supported ? 'border-white/25 bg-white/10 hover:bg-white/15' : 'border-white/40 bg-white/[0.04]'}`}>
                  <div className="flex items-center justify-between gap-2">
                    {p.supported ? <GitBranch className="h-5 w-5 text-foam" /> : <CircleSlash className="h-5 w-5 text-[#FFE7A3]" />}
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${p.supported ? 'bg-foam/90 text-[#0E4A3A]' : 'bg-[#FFE7A3] text-[#5B3D00]'}`}>{p.supported ? 'Modelled' : 'Not modelled'}</span>
                  </div>
                  <h3 className="mt-4 font-semibold leading-snug">{p.name}</h3>
                  {p.bbox && <p className="tabular mt-1 text-xs text-white/70">{((p.bbox[1] + p.bbox[3]) / 2).toFixed(1)}°, {((p.bbox[0] + p.bbox[2]) / 2).toFixed(1)}°</p>}
                  {p.note && <p className="mt-3 text-xs leading-relaxed text-white/80">{p.note}</p>}
                </Reveal>
              </li>
            ))}
            {!facts.passages.length && (
              <li className="text-sm text-white/80 sm:col-span-2">{facts.apiDown ? 'The routing API cannot be reached right now, so the corridor list is unavailable.' : 'Loading the modelled corridors…'}</li>
            )}
          </ul>
          {unsupported.length > 0 && (
            <p className="mt-6 text-xs text-white/75">Routes that would need an unmodelled passage go around instead and are flagged in the planner.</p>
          )}
        </div>
      </section>

      {/* Product capabilities: a bento grid with the port explorer featured */}
      <section id="capabilities" className="scroll-mt-20 bg-white py-24 sm:py-32">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <Reveal className="max-w-2xl">
            <Eyebrow>Product capabilities</Eyebrow>
            <h2 className="text-3xl font-semibold tracking-tight sm:text-[2.6rem] sm:leading-[1.15]">Everything in the planner is working software.</h2>
            <p className="mt-5 text-base leading-relaxed text-muted sm:text-lg">What you can do in VoyageIQ today, each backed by the same API the planner uses.</p>
          </Reveal>
          <div className="mt-14 grid auto-rows-fr gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Reveal className="sm:col-span-2 lg:row-span-2">
              <div className="flex h-full flex-col justify-between overflow-hidden rounded-[28px] bg-[radial-gradient(120%_120%_at_0%_0%,#D9EFF8_0%,#BFE9DC_55%,#7CC9E8_100%)] p-7 sm:p-9">
                <div>
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white/80 text-ocean"><Anchor className="h-5 w-5" /></span>
                  <h3 className="mt-6 text-2xl font-semibold tracking-tight">Port explorer</h3>
                  <p className="mt-3 max-w-md text-[15px] leading-relaxed text-ink/80">
                    Search and filter {facts.ports.length ? facts.ports.length.toLocaleString() : 'every'} World Port Index ports, fly from the globe to a
                    port, view it on satellite imagery in 3D with terrain and OpenStreetMap buildings, and send it straight to the
                    route planner as origin or destination.
                  </p>
                </div>
                <a href={PLAN_HREF} className="group mt-8 inline-flex w-fit items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-ink shadow-sm transition-all hover:-translate-y-0.5">
                  Open the explorer <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </a>
              </div>
            </Reveal>
            {[
              { icon: RouteIcon, title: 'Route alternatives', text: 'Up to three validated candidates per request, ranked by distance, each explained.' },
              { icon: CircleSlash, title: 'Exclusion zones', text: 'Draw polygons or circles, optionally time-limited; new routes plan around them.' },
              { icon: Waypoints, title: 'Waypoints', text: 'Route through up to ten intermediate stops in order, each leg validated.' },
              { icon: Clock3, title: 'Voyage estimates', text: 'Duration and ETA for a vessel, plus fuel and CO₂ baselines that abstain without inputs.' },
              { icon: Navigation, title: 'Reroute', text: 'Recompute from a new position and compare against the previous plan.' },
              { icon: Ship, title: 'Voyage simulation', text: 'Play a route back with passage events. A simulation, not live AIS tracking.' },
            ].map((c, i) => (
              <Reveal key={c.title} delay={(i % 2) * 60}>
                <div className="group h-full rounded-[22px] border border-line bg-abyss p-6 transition-all hover:-translate-y-0.5 hover:border-sky/60 hover:bg-white hover:shadow-[0_20px_40px_-30px_rgba(23,59,80,0.6)]">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-mist text-ocean transition-colors group-hover:bg-ocean group-hover:text-white"><c.icon className="h-5 w-5" /></span>
                  <h3 className="mt-5 font-semibold">{c.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{c.text}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="bg-white px-5 pb-24 sm:px-8 sm:pb-32">
        <Reveal>
          <div className="relative mx-auto max-w-7xl overflow-hidden rounded-[32px] bg-[linear-gradient(120deg,#D9EFF8_0%,#F4FAFD_45%,#BFE9DC_100%)] px-6 py-16 text-center sm:px-14 sm:py-20">
            <svg className="pointer-events-none absolute inset-0 h-full w-full text-sky/50" preserveAspectRatio="none" viewBox="0 0 1200 300" aria-hidden="true">
              <path d="M-20 240 C 220 120, 420 300, 640 170 S 1040 60, 1220 140" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="6 10" />
              <path d="M-20 90 C 260 200, 520 40, 760 120 S 1080 260, 1220 210" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 9" />
            </svg>
            <div className="relative">
              <h2 className="text-3xl font-semibold tracking-tight sm:text-5xl">Plan your first route.</h2>
              <p className="mx-auto mt-4 max-w-lg text-muted sm:text-lg">Open the planner, choose two ports and see the route the engine finds. No account needed.</p>
              <a href={PLAN_HREF} className="group mt-9 inline-flex h-12 items-center gap-2 rounded-2xl bg-ocean px-7 text-[15px] font-semibold text-white shadow-[0_14px_30px_-14px_rgba(37,135,184,0.85)] transition-all hover:-translate-y-0.5 hover:bg-accent-strong">
                Explore Routes <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>
          </div>
        </Reveal>
      </section>

      {/* Footer */}
      <footer className="border-t border-line bg-abyss">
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
              <li><a href={PLAN_HREF} className="hover:text-ocean">Route planner</a></li>
              {NAV.map((n) => <li key={n.id}><a href={`#${n.id}`} onClick={scrollTo(n.id)} className="hover:text-ocean">{n.label}</a></li>)}
            </ul>
          </nav>
          <nav aria-label="Resources">
            <div className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Resources</div>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li><a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 hover:text-ocean"><BookOpen className="h-3.5 w-3.5" /> Documentation</a></li>
              <li><a href={`${REPO_URL}/blob/main/docs/API.md`} target="_blank" rel="noopener noreferrer" className="hover:text-ocean">API reference</a></li>
              <li><a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 hover:text-ocean"><GithubIcon className="h-3.5 w-3.5" /> GitHub repository</a></li>
            </ul>
          </nav>
        </div>
        <div className="border-t border-line">
          <p className="mx-auto max-w-7xl px-5 py-5 text-[11px] leading-relaxed text-faint sm:px-8">
            Ports: NGA World Port Index (public domain), Wikidata (CC0) · Map data © OpenStreetMap contributors, © OpenMapTiles, served by
            OpenFreeMap · Relief: Natural Earth · Imagery: NASA GIBS Blue Marble; Esri, Maxar, Earthstar Geographics · Elevation: Terrain Tiles
            (AWS Open Data). Panama Canal lock times, size limits and tolls are not modelled.
          </p>
        </div>
      </footer>
    </div>
  );
}

function CoverageSlot({ ports, passages, ready, apiDown }: { ports: PortIndexEntry[]; passages: MetaPassage[]; ready: boolean; apiDown: boolean }) {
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
