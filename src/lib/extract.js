// Reads stops (stop number, name, address) out of a photo.
// Two readers: Claude (vision, needs the user's own API key) or Tesseract OCR (free, runs on the phone).

const CLAUDE_PROMPT = `This photo shows one or more delivery stops in Norway, for example a driver's stop list, a manifest, a screen or package labels.
Extract every stop you can read. For each stop give:
- "stop": the stop number as an integer, or null if no stop number is shown
- "name": the recipient or customer name, or "" if none
- "address": street name and house number, then postal code and town if shown, for example "Storgata 5, 0155 Oslo"
Keep æ, ø and å exactly as written. Do not guess at text you cannot read, and skip anything that is not a stop (headers, totals, phone numbers).
Reply with JSON only, in this form: {"stops":[{"stop":1,"name":"Ola Nordmann","address":"Storgata 5, 0155 Oslo"}]}`;

export async function readPhoto(file, { useClaude, apiKey, model, onProgress }) {
  if (useClaude) {
    onProgress?.(null, 'Sending photo to Claude…');
    const canvas = await toCanvas(file, 1568);
    const b64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    return { stops: await askClaude(b64, apiKey, model), text: '' };
  }
  const canvas = await toCanvas(file, 2200);
  const text = await ocr(canvas, onProgress);
  return { stops: parseStops(text), text };
}

// ---------- image ----------

async function toCanvas(file, max) {
  let img, url;
  try {
    img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    url = URL.createObjectURL(file);
    img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('This file could not be opened as an image'));
      i.src = url;
    });
  }
  const w = img.width, h = img.height, k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  if (url) URL.revokeObjectURL(url);
  return c;
}

// ---------- Claude ----------

async function askClaude(b64, apiKey, model) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: model || 'claude-sonnet-5-5',
      max_tokens: 4000,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } },
            { type: 'text', text: CLAUDE_PROMPT },
          ],
        },
      ],
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `Claude answered ${r.status}`);
  const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('Claude did not return a stop list');
  let data;
  try {
    data = JSON.parse(text.slice(a, b + 1));
  } catch {
    throw new Error('Claude returned a list that could not be read');
  }
  return (data.stops || [])
    .map((s) => ({
      stop: Number.isFinite(+s.stop) && s.stop !== null && s.stop !== '' ? Math.round(+s.stop) : null,
      name: String(s.name ?? '').trim(),
      address: String(s.address ?? '').trim(),
    }))
    .filter((s) => s.address);
}

// ---------- OCR ----------

// The OCR engine and Norwegian language data load from jsDelivr the first time (about 3 MB),
// then the browser caches them.
const CDN = 'https://cdn.jsdelivr.net/npm';
const TESS = {
  workerPath: `${CDN}/tesseract.js@5.1.1/dist/worker.min.js`,
  corePath: `${CDN}/tesseract.js-core@5.1.1`,
  langPath: `${CDN}/@tesseract.js-data/nor@1.0.0/4.0.0_best_int`,
};

let workerP = null;
let progressFn = null;

const withTimeout = (p, ms, msg) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

async function ocr(canvas, onProgress) {
  progressFn = onProgress;
  if (!workerP) {
    workerP = withTimeout(
      import('tesseract.js').then(({ createWorker }) =>
        createWorker('nor', 1, {
          ...TESS,
          logger: (m) => {
            if (m.status === 'recognizing text') progressFn?.(m.progress, 'Reading text…');
            else if (/load|initializ/.test(m.status)) progressFn?.(m.progress ?? null, 'Loading text reader (first time only)…');
          },
        })
      ),
      90000,
      'the text reader did not finish loading'
    ).catch((e) => {
      workerP = null;
      throw new Error(`Could not start the text reader (${e?.message || e}). Check your connection, or switch to Claude in Settings.`);
    });
  }
  const w = await workerP;
  const { data } = await withTimeout(w.recognize(canvas), 120000, 'Reading the photo took too long');
  return data.text || '';
}

// ---------- text -> stops ----------

const SUFFIX = /(gata|gate|gaten|gt\.?|veien|vegen|vei|veg|vn\.?|allé|alle|plass|plassen|stien|sti|bakken|bakke|lia|åsen|tunet|ringen|svingen|haugen|kroken|brygge|bryggen|torg|torget|kaia|kai|tun|grenda|jordet|løkka|myra|toppen|vangen|skogen|berget|kollen|hagen|enga|terrasse|promenade|kaien)$/i;
const SPLIT_WORD = /^(gate|gata|vei|veg|veien|vegen|allé|alle|plass|terrasse|vn\.?|gt\.?|promenade)$/i;
const PREFIX = /^(øvre|nedre|store|lille|nordre|søndre|vestre|østre|gamle|nye|indre|ytre)$/i;
const POST = /\b(\d{4})\s+([A-ZÆØÅ][A-Za-zÆØÅæøåéü\-]+(?:\s[A-ZÆØÅ][A-Za-zÆØÅæøåéü\-]+)?)/;
const STOPWORD = /^(?:stopp?|stop|nr\.?|no\.?|#)\s*[:.]?\s*(\d{1,3})\b[\s:.)\-–]*/i;
const LEADNUM = /^(\d{1,3})(?:[.):\-–]\s*|\s+)(?=\D)/;
const ONLYNUM = /^(\d{1,3})[.)]?$/;
const LETTERS = /[A-Za-zÆØÅæøå]/;
const NOT_STREET = /^(rute|tur|tlf|tel|telefon|mob|mobil|pakke|pakker|kolli|ordre|side|stk|kg|uke|kl|bil|nr|dato|sum|totalt|antall|ca|vekt|leveranse|levering)$/i;

// Finds "Street name 12B" inside a line. Returns { pre, street, post } or null.
function findStreet(line) {
  const re = /\b(\d{1,4})\s?([A-Z])?(?=$|[\s,.;])/g;
  let best = null, m;
  while ((m = re.exec(line))) {
    const before = line.slice(0, m.index).trimEnd();
    if (!before) continue;
    const words = before.split(/\s+/);
    const last = words[words.length - 1].replace(/,$/, '');
    if (!/^[A-Za-zÆØÅæøåéü.\-']{2,}$/.test(last) || /,$/.test(words[words.length - 1]) || NOT_STREET.test(last)) continue;
    let take = 1;
    if (SPLIT_WORD.test(last) && words.length >= 2) {
      take = 2;
      if (/s$/i.test(words[words.length - 2]) && words.length >= 3 && /^[A-ZÆØÅ]/.test(words[words.length - 3])) take = 3;
    }
    if (words.length > take && PREFIX.test(words[words.length - take - 1])) take++;
    const streetWords = words.slice(words.length - take);
    const cand = {
      pre: words.slice(0, words.length - take).join(' ').replace(/[,;:\-–\s]+$/, '').trim(),
      street: `${streetWords.join(' ')} ${m[1]}${m[2] || ''}`.replace(/,/g, ''),
      post: line.slice(m.index + m[0].length).replace(/^[\s,.;]+/, '').trim(),
      strong: SUFFIX.test(last) || SPLIT_WORD.test(last),
    };
    if (cand.strong) return cand;
    if (!best) best = cand;
  }
  return best;
}

const nameLike = (l) => LETTERS.test(l) && (l.match(/\d/g) || []).length <= 4 && l.length <= 60 && (l.match(/[A-Za-zÆØÅæøå]/g) || []).length >= 3;

export function parseStops(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/[|_~`"“”«»©®]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 1 || /^\d$/.test(l));
  const out = [];
  const blank = () => ({ stop: null, name: '', street: '', post: '' });
  let cur = blank();
  const push = () => {
    if (cur.street) out.push({ stop: cur.stop, name: cur.name.replace(/[,;:\s]+$/, '').trim(), address: [cur.street, cur.post].filter(Boolean).join(', ') });
    cur = blank();
  };

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const sm = line.match(STOPWORD) || line.match(LEADNUM) || line.match(ONLYNUM);
    if (sm) {
      if (cur.street) push();
      cur.stop = +sm[1];
      line = line.slice(sm[0].length).trim();
      if (!line) continue;
    }
    let st = findStreet(line);
    // A street without a typical ending only counts if a postal code follows it.
    if (st && !st.strong && !POST.test(st.post) && !/^\d{4}\s/.test(lines[i + 1] || '')) st = null;
    if (st) {
      if (cur.street) push();
      cur.street = st.street;
      if (st.pre && nameLike(st.pre)) cur.name = st.pre;
      const pp = st.post.match(POST);
      if (pp) cur.post = `${pp[1]} ${pp[2]}`;
      else if (st.post && LETTERS.test(st.post) && st.post.length <= 30 && !/\d{5,}/.test(st.post)) cur.post = st.post.replace(/^[,\s]+|[,\s]+$/g, '');
      continue;
    }
    const pm = line.match(POST);
    if (pm && cur.street && !cur.post) {
      cur.post = `${pm[1]} ${pm[2]}`;
      continue;
    }
    if (nameLike(line) && !pm) {
      if (cur.street) push();
      cur.name = line;
    }
  }
  push();
  return out;
}
