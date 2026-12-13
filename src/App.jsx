import { useEffect, useMemo, useRef, useState } from 'react';
import MapView from './MapView.jsx';
import { geocode } from './lib/geocode.js';
import { routeThrough, straightLines } from './lib/route.js';
import { readPhoto } from './lib/extract.js';
import { uid, norm, fmtKm, fmtDur, pool } from './lib/util.js';

const KEY = 'ruteplan.v1';
const scrollMode = () => (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
const DEFAULTS = { reader: 'ocr', apiKey: '', model: 'claude-sonnet-5-5', osrm: 'https://router.project-osrm.org', layer: 'topo' };
const EMPTY_START = { address: '', lat: null, lon: null, label: '', status: '' };

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

const ICONS = {
  camera: 'M4 8h3l2-3h6l2 3h3v11H4z M12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  images: 'M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M15.5 9.5a1.5 1.5 0 1 0 0-.01',
  plus: 'M12 5v14M5 12h14',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
  edit: 'M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4',
  nav: 'M3 11l18-8-8 18-2-8z',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  locate: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M12 2v4M12 18v4M2 12h4M18 12h4',
  close: 'M6 6l12 12M18 6L6 18',
  pin: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
};
const Icon = ({ n }) => (
  <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
    <path d={ICONS[n]} />
  </svg>
);

export default function App() {
  const saved = useMemo(load, []);
  const [stops, setStops] = useState(saved.stops || []);
  const [start, setStart] = useState({ ...EMPTY_START, ...saved.start });
  const [startText, setStartText] = useState(saved.start?.address || '');
  const [roundTrip, setRoundTrip] = useState(!!saved.roundTrip);
  const [settings, setSettings] = useState({ ...DEFAULTS, ...saved.settings });
  const [route, setRoute] = useState(null);
  const [routeMsg, setRouteMsg] = useState('');
  const [routing, setRouting] = useState(false);
  const [busy, setBusy] = useState(null);
  const [toast, setToast] = useState(null);
  const [placing, setPlacing] = useState(null);
  const [editing, setEditing] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [focus, setFocus] = useState(null);
  const [fitKey, setFitKey] = useState(0);
  const [ocrText, setOcrText] = useState('');
  const fitAfterRoute = useRef(false);
  const mapBox = useRef(null);
  const camInput = useRef(null);
  const libInput = useRef(null);

  // ---- persistence ----
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ stops, start, roundTrip, settings }));
    } catch {
      /* private mode etc. */
    }
  }, [stops, start, roundTrip, settings]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 7000 : 5000);
    return () => clearTimeout(t);
  }, [toast]);
  const flash = (text, undo) => setToast({ text, undo, k: Date.now() });

  const patch = (id, p) => setStops((ss) => ss.map((s) => (s.id === id ? { ...s, ...p } : s)));

  // ---- address lookup ----
  async function locate(list) {
    const ids = new Set(list.map((s) => s.id));
    setStops((ss) => ss.map((s) => (ids.has(s.id) ? { ...s, status: 'looking' } : s)));
    await pool(list, 3, async (s) => {
      try {
        const hit = await geocode(s.address);
        patch(s.id, hit ? { lat: hit.lat, lon: hit.lon, label: hit.label, status: 'ok' } : { lat: null, lon: null, label: '', status: 'notfound' });
      } catch {
        patch(s.id, { lat: null, lon: null, label: '', status: 'error' });
      }
    });
    fitAfterRoute.current = true;
    setFitKey((k) => k + 1);
  }

  // Finish lookups that were cut off when the page was closed.
  useEffect(() => {
    const todo = stops.filter((s) => s.status === 'looking');
    if (todo.length) locate(todo);
    if (start.status === 'looking' && start.address) findStart(start.address);
    else if (stops.some((s) => s.lat != null) || start.lat != null) setFitKey((k) => k + 1);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- order + route ----
  const ordered = useMemo(
    () => [...stops].sort((a, b) => (a.stop ?? 1e9) - (b.stop ?? 1e9) || a.order - b.order),
    [stops]
  );
  const located = ordered.filter((s) => s.lat != null);
  const hasStart = start.lat != null;
  const points = [
    ...(hasStart ? [start] : []),
    ...located,
    ...(hasStart && roundTrip && located.length ? [start] : []),
  ].map((p) => ({ lat: p.lat, lon: p.lon }));
  const routeKey = points.map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(';') + '|' + settings.osrm;

  useEffect(() => {
    if (points.length < 2) {
      setRoute(null);
      setRouteMsg('');
      setRouting(false);
      return;
    }
    const ac = new AbortController();
    setRouting(true);
    const t = setTimeout(async () => {
      try {
        setRoute(await routeThrough(points, settings.osrm, ac.signal));
        setRouteMsg('');
      } catch (e) {
        if (e.name === 'AbortError') return;
        setRoute(straightLines(points));
        setRouteMsg(`Couldn't get the driving route (${e.message}). Showing straight lines between stops.`);
      }
      if (!ac.signal.aborted) {
        setRouting(false);
        if (fitAfterRoute.current) {
          fitAfterRoute.current = false;
          setFitKey((k) => k + 1);
        }
      }
    }, 350);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const legs = {};
  if (route?.legs) located.forEach((s, i) => {
    const li = hasStart ? i : i - 1;
    if (li >= 0 && route.legs[li]) legs[s.id] = route.legs[li];
  });
  const numCount = {};
  stops.forEach((s) => s.stop != null && (numCount[s.stop] = (numCount[s.stop] || 0) + 1));

  // ---- photos ----
  async function addPhotos(fileList) {
    const files = [...(fileList || [])];
    if (!files.length) return;
    const useClaude = settings.reader === 'claude';
    if (useClaude && !settings.apiKey.trim()) {
      setShowSettings(true);
      flash('Add your Claude API key first, or switch to the built-in text reader.');
      return;
    }
    const found = [];
    const errs = [];
    for (let i = 0; i < files.length; i++) {
      const of = files.length > 1 ? ` ${i + 1} of ${files.length}` : '';
      setBusy({ text: `Reading photo${of}…`, pct: null });
      try {
        const res = await readPhoto(files[i], {
          useClaude,
          apiKey: settings.apiKey.trim(),
          model: settings.model,
          onProgress: (pct, what) => setBusy({ text: `${what || 'Reading'} · photo${of}`, pct }),
        });
        if (res.text) setOcrText(res.text);
        found.push(...res.stops);
      } catch (e) {
        errs.push(e.message || String(e));
      }
    }
    setBusy(null);

    const now = Date.now();
    const fresh = [];
    found.forEach((f, i) => {
      const dupe = [...stops, ...fresh].some((s) => s.stop === f.stop && norm(s.address) === norm(f.address));
      if (!dupe) fresh.push({ id: uid(), order: now + i, stop: f.stop, name: f.name, address: f.address, lat: null, lon: null, label: '', status: 'looking' });
    });
    if (fresh.length) {
      setStops((ss) => [...ss, ...fresh]);
      locate(fresh);
    }
    if (errs.length) flash(`Couldn't read ${errs.length === files.length ? 'the photo' : 'some photos'}: ${errs[0]}`);
    else if (fresh.length) flash(`Added ${fresh.length} stop${fresh.length > 1 ? 's' : ''}. Check names and addresses below.`);
    else if (found.length) flash('Those stops are already in your list.');
    else flash('No stops found. Try a sharper, straight-on photo, switch reader in Settings, or add the stop by hand.');
  }

  // ---- edits ----
  function saveStop(id, p) {
    if (id === 'new') {
      const s = { id: uid(), order: Date.now(), ...p, lat: null, lon: null, label: '', status: 'looking' };
      setStops((ss) => [...ss, s]);
      setEditing(null);
      locate([s]);
      return;
    }
    const old = stops.find((s) => s.id === id);
    patch(id, p);
    setEditing(null);
    if (norm(p.address) !== norm(old.address) || (old.lat == null && old.status !== 'looking')) locate([{ ...old, ...p }]);
  }

  function removeStop(id) {
    const s = stops.find((x) => x.id === id);
    setStops((ss) => ss.filter((x) => x.id !== id));
    setEditing(null);
    flash(`Removed ${s.stop != null ? 'stop ' + s.stop : s.name || 'stop'}.`, () => setStops((ss) => [...ss, s]));
  }

  function clearAll() {
    const prev = stops;
    setStops([]);
    setShowSettings(false);
    flash(`Cleared ${prev.length} stops.`, () => setStops(prev));
  }

  async function findStart(addr) {
    const a = addr.trim();
    if (!a) {
      setStart(EMPTY_START);
      return;
    }
    setStart((s) => ({ ...s, address: a, status: 'looking' }));
    try {
      const hit = await geocode(a);
      setStart(hit ? { address: a, lat: hit.lat, lon: hit.lon, label: hit.label, status: 'ok' } : { ...EMPTY_START, address: a, status: 'notfound' });
      if (hit) setFitKey((k) => k + 1);
    } catch {
      setStart({ ...EMPTY_START, address: a, status: 'error' });
    }
  }

  function takeMyPosition() {
    if (!navigator.geolocation) return flash('Location is not available in this browser.');
    setStart((s) => ({ ...s, status: 'looking' }));
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setStart({ address: 'My position', lat: p.coords.latitude, lon: p.coords.longitude, label: 'My position', status: 'ok' });
        setStartText('My position');
        setFitKey((k) => k + 1);
      },
      (e) => {
        setStart((s) => ({ ...s, status: s.lat != null ? 'ok' : '' }));
        flash(`Couldn't get your position: ${e.message}`);
      },
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }

  function onPick(ll) {
    if (placing === 'start') {
      setStart((s) => ({ ...s, address: s.address || 'Pin on map', lat: ll.lat, lon: ll.lng, label: 'Placed on map', status: 'ok' }));
      if (!startText) setStartText('Pin on map');
    } else patch(placing, { lat: ll.lat, lon: ll.lng, label: 'Placed on map', status: 'manual' });
    setPlacing(null);
  }

  function startPlacing(id) {
    setEditing(null);
    setPlacing(id);
    mapBox.current?.scrollIntoView({ behavior: scrollMode(), block: 'start' });
  }

  function show(id) {
    setFocus({ id, k: Date.now() });
    if (window.innerWidth < 900) mapBox.current?.scrollIntoView({ behavior: scrollMode(), block: 'start' });
  }

  const placingStop = placing && placing !== 'start' ? stops.find((s) => s.id === placing) : null;
  const missing = stops.length - located.length;
  const lookingCount = stops.filter((s) => s.status === 'looking').length;

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            <svg viewBox="0 0 32 32">
              <path d="M7 25c6-2 4-9 9-10s4-7 9-8" />
              <circle cx="7" cy="25" r="3" />
              <circle cx="25" cy="7" r="3" />
            </svg>
          </span>
          <div>
            <h1>Route planner</h1>
            <p>Stops from photos · norgeskart map</p>
          </div>
        </div>
        <button className="btn ghost icon-only" onClick={() => setShowSettings(true)} aria-label="Settings">
          <Icon n="gear" />
        </button>
      </header>

      <section className="mapcol" ref={mapBox}>
        <MapView
          layer={settings.layer}
          start={start}
          stops={ordered}
          route={route}
          placing={placing}
          onPick={onPick}
          focus={focus}
          fitKey={fitKey}
        />
        {placing && (
          <div className="placebar">
            <span>
              Tap the map where {placing === 'start' ? 'your start point' : `stop ${placingStop?.stop ?? ''} ${placingStop?.name ? '(' + placingStop.name + ')' : ''}`} is
            </span>
            <button className="btn small" onClick={() => setPlacing(null)}>
              Cancel
            </button>
          </div>
        )}
        <div className="mapbtns">
          <button className="btn round" onClick={() => setFitKey((k) => k + 1)} aria-label="Show whole route" title="Show whole route">
            <Icon n="fit" />
          </button>
          <button
            className="btn round layer"
            onClick={() => setSettings((s) => ({ ...s, layer: s.layer === 'topo' ? 'topograatone' : 'topo' }))}
            aria-label="Switch map colours"
            title="Switch between colour and grey map"
          >
            {settings.layer === 'topo' ? 'Grey' : 'Colour'}
          </button>
        </div>
      </section>

      <main className="panel">
        <div className="summary" aria-live="polite">
          <div className="figs">
            <div>
              <b>{stops.length}</b>
              <span>stops</span>
            </div>
            <div>
              <b>{route ? fmtKm(route.distance) : '–'}</b>
              <span>{route?.fallback ? 'straight line' : 'driving'}</span>
            </div>
            <div>
              <b>{route?.duration != null ? fmtDur(route.duration) : '–'}</b>
              <span>drive time</span>
            </div>
          </div>
          {(routing || lookingCount > 0) && (
            <p className="note">{lookingCount ? `Finding ${lookingCount} address${lookingCount > 1 ? 'es' : ''}…` : 'Calculating route…'}</p>
          )}
          {routeMsg && <p className="note warn">{routeMsg}</p>}
          {missing > 0 && !lookingCount && (
            <p className="note warn">
              {missing} stop{missing > 1 ? 's are' : ' is'} not on the map yet. Edit the address or place {missing > 1 ? 'them' : 'it'} on the map.
            </p>
          )}
        </div>

        <div className="actions">
          <button className="btn primary big" onClick={() => camInput.current.click()} disabled={!!busy}>
            <Icon n="camera" /> Take photo
          </button>
          <button className="btn big" onClick={() => libInput.current.click()} disabled={!!busy}>
            <Icon n="images" /> Choose photos
          </button>
          <button className="btn big" onClick={() => setEditing('new')} disabled={!!busy}>
            <Icon n="plus" /> Add stop
          </button>
          <input
            ref={camInput}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              addPhotos(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={libInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              addPhotos(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {busy && (
          <div className="busy" role="status">
            <span>{busy.text}</span>
            <div className={'bar' + (busy.pct == null ? ' indet' : '')}>
              <i style={{ width: busy.pct == null ? undefined : `${Math.round(busy.pct * 100)}%` }} />
            </div>
          </div>
        )}

        <div className="startbox">
          <label className="f">
            Start point
            <div className="inrow">
              <input
                value={startText}
                placeholder="Depot or home address"
                onChange={(e) => setStartText(e.target.value)}
                onBlur={() => startText.trim() !== start.address && findStart(startText)}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                enterKeyHint="search"
              />
              <button className="btn icon-only" onClick={takeMyPosition} aria-label="Use my position" title="Use my position">
                <Icon n="locate" />
              </button>
              <button className="btn icon-only" onClick={() => startPlacing('start')} aria-label="Place start on map" title="Place start on map">
                <Icon n="pin" />
              </button>
            </div>
          </label>
          <div className="startmeta">
            {start.status === 'looking' && <span className="mute">Finding address…</span>}
            {start.status === 'ok' && start.label && start.label !== startText && <span className="mute">Found: {start.label}</span>}
            {start.status === 'notfound' && <span className="warn">Address not found. Try adding the postal code, or place it on the map.</span>}
            {start.status === 'error' && <span className="warn">Address lookup failed. Check your connection.</span>}
            <label className="check">
              <input type="checkbox" checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} /> Return to start
            </label>
          </div>
        </div>

        {editing === 'new' && <StopForm s={{}} isNew onSave={(p) => saveStop('new', p)} onCancel={() => setEditing(null)} />}

        {stops.length === 0 && editing !== 'new' ? (
          <div className="empty">
            <h2>Add your stops</h2>
            <ol className="steps">
              <li>
                <b>Photograph</b> your stop list, labels or screen. Several photos at once is fine.
              </li>
              <li>
                <b>Check</b> the names, stop numbers and addresses that were read.
              </li>
              <li>
                <b>Drive</b> the route in stop-number order, with a navigation link for each stop.
              </li>
            </ol>
          </div>
        ) : (
          <ol className="stops">
            {ordered.map((s) =>
              editing === s.id ? (
                <StopForm
                  key={s.id}
                  s={s}
                  onSave={(p) => saveStop(s.id, p)}
                  onCancel={() => setEditing(null)}
                  onPlace={() => startPlacing(s.id)}
                  onRemove={() => removeStop(s.id)}
                />
              ) : (
                <StopRow
                  key={s.id}
                  s={s}
                  leg={legs[s.id]}
                  dup={s.stop != null && numCount[s.stop] > 1}
                  onShow={() => show(s.id)}
                  onEdit={() => setEditing(s.id)}
                  onPlace={() => startPlacing(s.id)}
                  onRetry={() => locate([s])}
                />
              )
            )}
          </ol>
        )}

        {ocrText && (
          <details className="raw">
            <summary>Text read from the last photo</summary>
            <pre>{ocrText}</pre>
          </details>
        )}
        <p className="credit">
          Map © Kartverket (norgeskart.no). Addresses from Kartverket's address register. Driving route from OSRM using OpenStreetMap data.
        </p>
      </main>

      {toast && (
        <div className="toast" key={toast.k} role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button
              className="btn small light"
              onClick={() => {
                toast.undo();
                setToast(null);
              }}
            >
              Undo
            </button>
          )}
          <button className="btn small light icon-only" onClick={() => setToast(null)} aria-label="Close">
            <Icon n="close" />
          </button>
        </div>
      )}

      {showSettings && (
        <Settings settings={settings} setSettings={setSettings} onClose={() => setShowSettings(false)} onClear={clearAll} count={stops.length} />
      )}
    </div>
  );
}

function StopRow({ s, leg, dup, onShow, onEdit, onPlace, onRetry }) {
  const nav = s.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${s.lat.toFixed(6)},${s.lon.toFixed(6)}&travelmode=driving` : null;
  const matched = s.status === 'ok' && s.label && norm(s.label) !== norm(s.address);
  return (
    <li className={'stop ' + (s.status || '')}>
      <button className="num" onClick={onShow} disabled={s.lat == null} aria-label={`Show stop ${s.stop ?? ''} on map`}>
        {s.stop ?? '?'}
      </button>
      <div className="body" onClick={s.lat != null ? onShow : onEdit}>
        <div className="name">{s.name || <span className="mute">No name</span>}</div>
        <div className="addr">{s.address}</div>
        {matched && <div className="meta">Found: {s.label}</div>}
        {s.status === 'manual' && <div className="meta">Placed on map by hand</div>}
        {s.status === 'looking' && <div className="meta">Finding address…</div>}
        {leg && (
          <div className="meta leg">
            {fmtKm(leg.distance)}
            {leg.duration != null && ` · ${fmtDur(leg.duration)}`} from previous
          </div>
        )}
        {dup && <div className="meta warn">Stop number used twice</div>}
        {s.status === 'notfound' && (
          <div className="fix" onClick={(e) => e.stopPropagation()}>
            <span className="warn">Address not found.</span>
            <button className="btn small" onClick={onEdit}>
              Edit
            </button>
            <button className="btn small" onClick={onPlace}>
              Place on map
            </button>
          </div>
        )}
        {s.status === 'error' && (
          <div className="fix" onClick={(e) => e.stopPropagation()}>
            <span className="warn">Lookup failed.</span>
            <button className="btn small" onClick={onRetry}>
              Try again
            </button>
          </div>
        )}
      </div>
      <div className="acts">
        {nav && (
          <a className="btn icon-only go" href={nav} target="_blank" rel="noopener noreferrer" aria-label="Navigate here" title="Navigate here">
            <Icon n="nav" />
          </a>
        )}
        <button className="btn icon-only" onClick={onEdit} aria-label="Edit stop" title="Edit stop">
          <Icon n="edit" />
        </button>
      </div>
    </li>
  );
}

function StopForm({ s, isNew, onSave, onCancel, onPlace, onRemove }) {
  const [f, setF] = useState({ stop: s.stop ?? '', name: s.name || '', address: s.address || '' });
  const ok = f.address.trim().length > 2;
  return (
    <li className="stop editing">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSave({ stop: f.stop === '' ? null : parseInt(f.stop, 10), name: f.name.trim(), address: f.address.trim() });
        }}
      >
        <h3>{isNew ? 'New stop' : 'Edit stop'}</h3>
        <div className="frow">
          <label className="f num-f">
            Stop no.
            <input inputMode="numeric" value={f.stop} onChange={(e) => setF({ ...f, stop: e.target.value.replace(/\D/g, '') })} />
          </label>
          <label className="f">
            Name
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="off" />
          </label>
        </div>
        <label className="f">
          Address
          <input
            value={f.address}
            placeholder="Storgata 5, 0155 Oslo"
            onChange={(e) => setF({ ...f, address: e.target.value })}
            autoComplete="off"
            autoFocus={isNew}
          />
        </label>
        <div className="frow btns">
          <button className="btn primary" type="submit" disabled={!ok}>
            Save
          </button>
          <button className="btn" type="button" onClick={onCancel}>
            Cancel
          </button>
          {!isNew && (
            <button className="btn" type="button" onClick={onPlace}>
              Place on map
            </button>
          )}
          {!isNew && (
            <button className="btn danger" type="button" onClick={onRemove}>
              Delete
            </button>
          )}
        </div>
      </form>
    </li>
  );
}

function Settings({ settings, setSettings, onClose, onClear, count }) {
  const [armed, setArmed] = useState(false);
  const set = (k) => (e) => setSettings((s) => ({ ...s, [k]: e.target.value }));
  useEffect(() => {
    const h = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="sheet-bg" onClick={onClose}>
      <form
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onClose();
        }}
      >
        <div className="sheet-head">
          <h2>Settings</h2>
          <button type="button" className="btn ghost icon-only" onClick={onClose} aria-label="Close">
            <Icon n="close" />
          </button>
        </div>

        <fieldset>
          <legend>Read photos with</legend>
          <label className="opt">
            <input type="radio" name="reader" value="ocr" checked={settings.reader === 'ocr'} onChange={set('reader')} />
            <span>
              <b>Built-in text reader</b>
              <small>Free, runs in your browser. Best with clear, printed lists photographed straight on.</small>
            </span>
          </label>
          <label className="opt">
            <input type="radio" name="reader" value="claude" checked={settings.reader === 'claude'} onChange={set('reader')} />
            <span>
              <b>Claude</b>
              <small>Far more accurate with labels, screens, handwriting and messy photos. Uses your own API key; each photo is billed to your Anthropic account.</small>
            </span>
          </label>
        </fieldset>

        {settings.reader === 'claude' && (
          <div className="group">
            <label className="f">
              Claude API key
              <input type="password" value={settings.apiKey} onChange={set('apiKey')} placeholder="sk-ant-…" autoComplete="off" spellCheck={false} />
            </label>
            <p className="hint">
              Create one at <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">console.anthropic.com</a>. It is saved only in this
              browser and sent only to Anthropic.
            </p>
            <label className="f">
              Model
              <select value={settings.model} onChange={set('model')}>
                <option value="claude-sonnet-5-5">Claude Sonnet 5.5 (most accurate)</option>
                <option value="claude-haiku-5-5">Claude Haiku 5.5 (faster, cheaper)</option>
              </select>
            </label>
          </div>
        )}

        <fieldset>
          <legend>Map</legend>
          <div className="seg">
            {[
              ['topo', 'Colour'],
              ['topograatone', 'Grey'],
            ].map(([v, t]) => (
              <label key={v} className={settings.layer === v ? 'on' : ''}>
                <input type="radio" name="layer" value={v} checked={settings.layer === v} onChange={set('layer')} />
                {t}
              </label>
            ))}
          </div>
        </fieldset>

        <label className="f">
          Routing server (OSRM)
          <input value={settings.osrm} onChange={set('osrm')} spellCheck={false} autoComplete="off" />
        </label>
        <p className="hint">The free public server is fine for personal use. Point this at your own OSRM server for heavy use.</p>

        <div className="danger-zone">
          {count > 0 &&
            (armed ? (
              <button type="button" className="btn danger" onClick={onClear}>
                Tap again to clear {count} stops
              </button>
            ) : (
              <button type="button" className="btn" onClick={() => setArmed(true)}>
                Clear all stops
              </button>
            ))}
          <button className="btn primary" type="submit">
            Done
          </button>
        </div>
      </form>
    </div>
  );
}
