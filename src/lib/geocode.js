// Address lookup with Kartverket's open address API (the same register norgeskart.no searches).
// Docs: https://ws.geonorge.no/adresser/v1/
const BASE = 'https://ws.geonorge.no/adresser/v1/sok';

export const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/(^|[\s\-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

async function query(params, signal) {
  const u = new URL(BASE);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  u.searchParams.set('treffPerSide', '5');
  u.searchParams.set('utkoordsys', '4258');
  const r = await fetch(u, { signal });
  if (!r.ok) throw new Error(`Address service answered ${r.status}`);
  const j = await r.json();
  return (j.adresser || []).filter((a) => a.representasjonspunkt?.lat != null);
}

// "Storgata 5, 0155 Oslo" -> { street: 'Storgata 5', postnr: '0155', poststed: 'Oslo' }
export function splitAddress(raw) {
  const s = String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/,?\s*(norge|norway)\.?$/i, '')
    .trim();
  let street = s, postnr = null, poststed = null;
  const m = s.match(/^(.*?)[,\s]+(\d{4})\s+([^\d,]+)$/);
  if (m) {
    street = m[1].replace(/,\s*$/, '').trim();
    postnr = m[2];
    poststed = m[3].trim();
  } else {
    const m2 = s.match(/^(.*?\d.*?),\s*([^\d,]+)$/);
    if (m2) {
      street = m2[1].trim();
      poststed = m2[2].trim();
    }
  }
  return { street: street.replace(/,/g, ' ').replace(/\s+/g, ' ').trim(), postnr, poststed };
}

function pick(hits, postnr, poststed) {
  const byNr = postnr && hits.find((a) => a.postnummer === postnr);
  const bySted = poststed && hits.find((a) => norm(a.poststed) === norm(poststed));
  const a = byNr || bySted || hits[0];
  return {
    lat: a.representasjonspunkt.lat,
    lon: a.representasjonspunkt.lon,
    label: `${a.adressetekst}, ${a.postnummer} ${titleCase(a.poststed)}`,
  };
}
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');

// Returns { lat, lon, label } or null when nothing matches.
export async function geocode(raw, signal) {
  const { street, postnr, poststed } = splitAddress(raw);
  if (!street) return null;
  const tries = [
    { sok: [street, postnr, poststed].filter(Boolean).join(' ') },
    postnr && { sok: street, postnummer: postnr },
    poststed && { sok: street, poststed },
    { sok: street },
    { sok: [street, poststed].filter(Boolean).join(' '), fuzzy: 'true' },
  ].filter(Boolean);
  let lastErr = null;
  for (const t of tries) {
    try {
      const hits = await query(t, signal);
      if (hits.length) return pick(hits, postnr, poststed);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}
