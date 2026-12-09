/**
 * 轻译页面世界字幕桥。只观察播放器，不切换字幕、不暂停视频。
 *
 * 主动请求只做一次有总时限的尝试；播放器随后取得的字幕通过 update 补齐。
 * 每次异步操作都保留发起时的页面/媒体代次，字幕缓存另按完整轨道身份隔离。
 */
(() => {
  'use strict';

  if (window.__QY_PAGE_BRIDGE__) return;
  window.__QY_PAGE_BRIDGE__ = true;

  const SRC_OUT = 'qingyi-page';
  const SRC_IN = 'qingyi-content';
  const MAX_CUES = 100_000;
  const MAX_EVENTS = 500_000;
  const MAX_CHARS = 12_000;
  const MAX_BODY_BYTES = 32 * 1024 * 1024;
  const REQUEST_MS = 2200;
  const LOAD_MS = 3500;
  const CAPTURE_MS = 2500;
  const RETRY_MS = 5000;
  const MAX_TRANSCRIPT_PAGES = 64;
  const nativeFetch = typeof window.fetch === 'function' ? window.fetch : null;
  const xhrRequests = new WeakMap();
  const videoIds = new WeakMap();
  const nativeTrackIds = new WeakMap();
  let nativeId = 0;
  const WBI_MIXIN_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
  ];
  let wbiCache = { key: '', at: 0 };

  function md5Hex(ascii) {
    const k = [];
    for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    const s = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const bytes = new TextEncoder().encode(ascii);
    const bitLen = bytes.length * 8;
    const total = (((bytes.length + 8) >>> 6) + 1) << 6;
    const buf = new Uint8Array(total);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(total - 8, bitLen >>> 0, true);
    view.setUint32(total - 4, Math.floor(bitLen / 4294967296) >>> 0, true);
    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;
    for (let offset = 0; offset < total; offset += 64) {
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f = 0, g = 0;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * i) % 16; }
        const m = view.getUint32(offset + g * 4, true);
        const sum = (a + f + k[i] + m) >>> 0;
        const rot = ((sum << s[i]) | (sum >>> (32 - s[i]))) >>> 0;
        a = d;
        d = c;
        c = b;
        b = (b + rot) >>> 0;
      }
      a0 = (a0 + a) >>> 0;
      b0 = (b0 + b) >>> 0;
      c0 = (c0 + c) >>> 0;
      d0 = (d0 + d) >>> 0;
    }
    const out = new Uint8Array(16);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, a0, true);
    outView.setUint32(4, b0, true);
    outView.setUint32(8, c0, true);
    outView.setUint32(12, d0, true);
    return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function extractWbiKey(imgUrl, subUrl) {
    const a = String(imgUrl || '').split('/').pop()?.split('.')[0] || '';
    const b = String(subUrl || '').split('/').pop()?.split('.')[0] || '';
    const raw = a + b;
    if (raw.length < 64) return '';
    return WBI_MIXIN_TAB.map((idx) => raw[idx]).join('').slice(0, 32);
  }

  async function resolveBiliWbiKey(context, deadline) {
    if (wbiCache.key && Date.now() - wbiCache.at < 600_000) return wbiCache.key;
    try {
      const wbiImg = window.__INITIAL_STATE__?.loginInfo?.wbi_img || window.__USER_WBI_IMG__;
      const fromPage = extractWbiKey(wbiImg?.img_url, wbiImg?.sub_url);
      if (fromPage) {
        wbiCache = { key: fromPage, at: Date.now() };
        return fromPage;
      }
    } catch { /* ignore */ }
    try {
      const ls = localStorage.getItem('wbi_img_urls');
      if (ls) {
        const [imgUrl, subUrl] = ls.split('-');
        const fromLs = extractWbiKey(imgUrl, subUrl);
        if (fromLs) {
          wbiCache = { key: fromLs, at: Date.now() };
          return fromLs;
        }
      }
    } catch { /* ignore */ }
    const navText = await fetchText('https://api.bilibili.com/x/web-interface/nav', context, deadline, 900);
    const nav = jsonValue(navText);
    const key = extractWbiKey(nav?.data?.wbi_img?.img_url, nav?.data?.wbi_img?.sub_url);
    if (key) wbiCache = { key, at: Date.now() };
    return key;
  }

  function signWbiParams(paramsObj, mixinKey) {
    const wts = Math.floor(Date.now() / 1000);
    const entries = Object.entries({ ...paramsObj, wts })
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .sort(([a], [b]) => a.localeCompare(b));
    const query = entries
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v).replace(/[!'()*]/g, ''))}`)
      .join('&');
    const wRid = md5Hex(query + mixinKey);
    return `${query}&w_rid=${wRid}`;
  }

  const PLATFORM_HOSTS = {
    'netflix.com': 'netflix', 'primevideo.com': 'primevideo', 'disneyplus.com': 'disneyplus',
    'vimeo.com': 'vimeo', 'ted.com': 'ted', 'coursera.org': 'coursera',
    'udemy.com': 'udemy', 'khanacademy.org': 'khanacademy',
  };
  const state = {
    context: null,
    epoch: 0,
    trackEpoch: 0,
    serial: 0,
    observed: null,
    selection: null,
    biliTracks: [],
    platformTracks: [],
    nativeBinding: null,
    lastSnapshot: null,
    pendingBodies: new Map(),
    cache: new Map(),
    urls: new Map(),
    controllers: new Set(),
    attempts: new Map(),
    flight: null,
    lastPush: null,
    wanted: false,
    scheduled: false,
  };

  function post(type, payload) {
    try {
      window.postMessage({ source: SRC_OUT, type, ...payload }, '*');
    } catch {
      // A detached frame must not affect the page's player.
    }
  }

  function absoluteUrl(value) {
    if (value == null || value === '') return null;
    try {
      return new URL(String(value), location.href);
    } catch {
      return null;
    }
  }

  function pageKey() {
    return location.href.split('#')[0];
  }

  function decodeEntities(text) {
    return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
      if (entity[0] === '#') {
        const hex = entity[1].toLowerCase() === 'x';
        const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[entity.toLowerCase()];
    });
  }

  function normalize(value) {
    return decodeEntities(String(value ?? '').slice(0, MAX_CHARS * 8).replace(/<[^<>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_CHARS);
  }

  function finish(cues, clampNext = false) {
    if (!Array.isArray(cues)) return null;
    const list = [];
    for (const cue of cues) {
      if (list.length >= MAX_CUES) break;
      const text = normalize(cue?.text);
      const start = Number(cue?.start);
      const end = Number(cue?.end);
      if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= 0) continue;
      list.push({ start: Math.max(0, start), end, text });
    }
    list.sort((a, b) => a.start - b.start);
    const out = [];
    for (const cue of list) {
      const previous = out[out.length - 1];
      // Only discard actual duplicate records, not a later repetition of the same words.
      if (previous && previous.start === cue.start && previous.text === cue.text) {
        previous.end = Math.max(previous.end, cue.end);
      } else {
        out.push(cue);
      }
    }
    if (clampNext) {
      let nextStart = Infinity;
      for (let index = out.length - 1; index >= 0; index -= 1) {
        const cue = out[index];
        if (index + 1 < out.length && out[index + 1].start > cue.start) nextStart = out[index + 1].start;
        // Do not add a minimum duration here: that can cover the following ASR line.
        cue.end = Math.min(cue.end, nextStart);
      }
    }
    return out.length ? out : null;
  }

  function parseJson3(data) {
    if (!Array.isArray(data?.events)) return null;
    const events = data.events.slice(0, MAX_EVENTS)
      .filter((event) => event && Number.isFinite(Number(event.tStartMs)))
      .sort((a, b) => Number(a.tStartMs) - Number(b.tStartMs));
    const windows = new Map();
    const cues = [];
    for (const event of events) {
      if (!Array.isArray(event.segs)) continue; // Window/style definitions are not captions.
      const segments = event.segs.slice(0, MAX_CHARS).map((segment) => ({
        text: String(segment?.utf8 ?? ''),
        offset: Math.max(0, Number(segment?.tOffsetMs) || 0) / 1000,
      }));
      const raw = segments.map((segment) => segment.text).join('').replace(/\r/g, '');
      const eventStart = Number(event.tStartMs) / 1000;
      const duration = Number(event.dDurationMs) / 1000;
      const end = eventStart + (Number.isFinite(duration) && duration > 0 ? duration : 2);
      const windowId = String(event.wWinId ?? event.id ?? 0);
      let win = windows.get(windowId);
      if (!win) {
        win = { cue: null, breakNext: false, display: '' };
        windows.set(windowId, win);
      }
      const append = event.aAppend === true || event.aAppend === 1;
      if (!normalize(raw)) {
        if (raw.includes('\n')) win.breakNext = true;
        continue;
      }
      if (append && /^\s*\n/.test(raw)) win.breakNext = true;
      let fresh = raw;
      let removed = 0;
      const previous = win.cue;
      // ASR rolling windows may repeat the preceding display line before the new one.
      if (!append && previous && fresh.includes('\n')) {
        const lines = fresh.split('\n');
        while (lines.length > 1 && normalize(lines[0]) &&
          (normalize(lines[0]) === previous.text || normalize(lines[0]) === normalize(win.display))) {
          removed += lines.shift().length + 1;
        }
        fresh = lines.join('\n');
      }
      let offset = 0;
      let position = 0;
      for (const segment of segments) {
        if (position + segment.text.length > removed && normalize(segment.text.slice(Math.max(0, removed - position)))) {
          offset = segment.offset;
          break;
        }
        position += segment.text.length;
      }
      const text = normalize(fresh);
      if (!text) continue;
      const start = eventStart + offset;
      const isTimed = segments.some((segment) => segment.offset > 0);
      if (append && previous && !win.breakNext) {
        // aAppend is a delta to a window, never an independent full caption.
        previous.text = normalize(previous.text + fresh);
        previous.end = Math.max(previous.end, end, start + 0.01);
      } else if (!append && previous && isTimed && start < previous.end &&
        previous.text.length >= 3 && text.startsWith(previous.text) && text !== previous.text) {
        // Some ASR responses send growing snapshots instead of aAppend deltas.
        previous.text = text;
        previous.end = Math.max(previous.end, end, start + 0.01);
      } else if (!append && previous && text === previous.text && start === previous.start) {
        previous.end = Math.max(previous.end, end);
      } else {
        const cue = { start, end: Math.max(start + 0.01, end), text };
        cues.push(cue);
        win.cue = cue;
      }
      win.breakNext = /\n\s*$/.test(raw);
      win.display = raw;
      if (cues.length >= MAX_CUES) break;
    }
    return finish(cues, true);
  }

  function parseClock(value, frameRate = 30, tickRate = 1) {
    const raw = String(value ?? '').trim();
    let match = raw.match(/^(\d+(?:\.\d+)?)(ms|s|m|h|f|t)$/i);
    if (match) {
      const scale = { ms: 0.001, s: 1, m: 60, h: 3600, f: 1 / frameRate, t: 1 / tickRate };
      return Number(match[1]) * scale[match[2].toLowerCase()];
    }
    if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
    match = raw.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d+)|:(\d+(?:\.\d+)?))?$/);
    if (!match) return NaN;
    return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) +
      (match[5] ? Number(match[5]) / frameRate : Number(`0.${match[4] || 0}`));
  }

  function parseVtt(body) {
    const cues = [];
    for (const block of body.replace(/\r/g, '').split(/\n[ \t]*\n+/)) {
      const lines = block.split('\n');
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(lines[0])) continue;
      const index = lines.findIndex((line) => line.includes('-->'));
      if (index < 0) continue;
      const [from, to] = lines[index].split('-->');
      const start = parseClock(from.trim());
      const end = parseClock(to.trim().split(/\s+/)[0]);
      cues.push({ start, end, text: lines.slice(index + 1).join('\n') });
      if (cues.length >= MAX_CUES) break;
    }
    return finish(cues);
  }

  function parseXml(body) {
    // DOMParser is a TrustedHTML sink even for text/xml. Subtitles are data:
    // tokenize a bounded XML subset without invoking an HTML/document sink.
    if (body.length > MAX_BODY_BYTES || /<!DOCTYPE|<!ENTITY/i.test(body)) return null;
    const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[A-Za-z_][\w:.-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/gy;
    const stack = [];
    const nodes = [];
    let root = null;
    let offset = 0;
    let token;
    while ((token = tokens.exec(body))) {
      if (token.index !== offset) return null;
      offset = tokens.lastIndex;
      const raw = token[0];
      if (raw.startsWith('<!--') || raw.startsWith('<?')) continue;
      if (!raw.startsWith('<') || raw.startsWith('<![CDATA[')) {
        // finish() removes subtitle markup and decodes entities once. Escape
        // CDATA before that stage so its literal tags/entities survive intact.
        const text = raw.startsWith('<![CDATA[') ? raw.slice(9, -3).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : raw;
        if (stack.length) stack[stack.length - 1].children.push({ text });
        else if (text.trim()) return null;
        continue;
      }
      if (raw.startsWith('</')) {
        const closing = raw.match(/^<\/([\w:.-]+)\s*>$/);
        if (!closing || stack.pop()?.name !== closing[1]) return null;
        continue;
      }
      const opening = raw.match(/^<([\w:.-]+)([\s\S]*?)(\/?)>$/);
      if (!opening || opening[1].length > 256 || raw.length > 65_536 || nodes.length >= MAX_CUES || stack.length >= 64) return null;
      const attributes = Object.create(null);
      const rest = opening[2];
      const attrTokens = /\s+([\w:.-]+)\s*=\s*("[^"<]*"|'[^'<]*')/gy;
      let position = 0;
      let attrCount = 0;
      while (position < rest.length) {
        attrTokens.lastIndex = position;
        const attr = attrTokens.exec(rest);
        if (!attr) {
          if (/\S/.test(rest.slice(position))) return null;
          break;
        }
        if (++attrCount > 128 || attr[1].length > 256 || Object.hasOwn(attributes, attr[1])) return null;
        attributes[attr[1]] = decodeEntities(attr[2].slice(1, -1));
        position = attrTokens.lastIndex;
      }
      const node = { name: opening[1], local: opening[1].split(':').pop(), attributes, children: [], parent: stack[stack.length - 1] || null };
      if (node.parent) node.parent.children.push(node);
      else if (root) return null;
      else root = node;
      nodes.push(node);
      if (!opening[3]) stack.push(node);
    }
    if (offset !== body.length || stack.length || !root || !['tt', 'timedtext', 'transcript'].includes(root.local)) return null;
    const parameter = (name) => Object.entries(root.attributes).find(([key]) => key.split(':').pop() === name)?.[1];
    const frameRate = Number(parameter('frameRate') || 30);
    const multiplier = (parameter('frameRateMultiplier') || '1 1').trim().split(/\s+/).map(Number);
    const subFrameRate = Number(parameter('subFrameRate') || 1);
    const effectiveRate = frameRate * multiplier[0] / multiplier[1];
    const tickRate = Number(parameter('tickRate') || (parameter('frameRate') ? effectiveRate * subFrameRate : 1));
    if (!Number.isFinite(effectiveRate) || effectiveRate <= 0 || multiplier.length !== 2 ||
      !Number.isFinite(subFrameRate) || subFrameRate <= 0 || !Number.isFinite(tickRate) || tickRate <= 0 ||
      (parameter('timeBase') && parameter('timeBase') !== 'media')) return null;
    const clock = (value) => {
      const frames = String(value || '').match(/^(\d+):(\d{2}):(\d{2}):(\d+)(?:\.(\d+))?$/);
      return frames ? Number(frames[1]) * 3600 + Number(frames[2]) * 60 + Number(frames[3]) +
        (Number(frames[4]) + Number(frames[5] || 0) / subFrameRate) / effectiveRate : parseClock(value, effectiveRate, tickRate);
    };
    for (const node of nodes) {
      const attr = node.attributes;
      if (attr.timeContainer && attr.timeContainer !== 'par') return null;
      const parent = node.parent?.timing || { start: 0, end: Infinity };
      const begin = attr.begin == null ? 0 : clock(attr.begin);
      const end = attr.end == null ? Infinity : clock(attr.end);
      const duration = attr.dur == null ? Infinity : clock(attr.dur);
      if (![begin, end, duration].every((value) => value >= 0)) return null;
      const start = parent.start + begin;
      node.timing = { start, end: Math.min(parent.end, parent.start + end, start + duration) };
    }
    const cues = [];
    let work = 0;
    let renderedChars = 0;
    let exhausted = false;
    const readLeaves = (node, leaves, boundary) => {
      if (++work > 1_000_000) { exhausted = true; return; }
      if (node.text != null) { leaves.push({ text: node.text, ...boundary }); return; }
      if (node.local === 'br') { leaves.push({ text: '\n', ...boundary }); return; }
      const timing = root.local === 'tt' ? node.timing : boundary;
      for (const child of node.children) readLeaves(child, leaves, timing);
    };
    for (const node of nodes) {
      if (node.local !== 'p' && node.local !== 'text') continue;
      const attr = node.attributes;
      if (root.local !== 'tt') {
        const millis = attr.t != null;
        if (!millis && attr.start == null) continue;
        const start = Number(millis ? attr.t : attr.start) / (millis ? 1000 : 1);
        const duration = Number(millis ? attr.d : attr.dur) / (millis ? 1000 : 1);
        const leaves = [];
        readLeaves(node, leaves, { start, end: start + (duration > 0 ? duration : 2) });
        if (exhausted || leaves.length > MAX_CUES) return null;
        // Legacy nested text nodes can render the same leaf into many cues.
        // Charge their aggregate before join allocates any expanded cue text.
        for (const leaf of leaves) {
          renderedChars += leaf.text.length;
          if (renderedChars > 4_000_000) return null;
        }
        cues.push({ start, end: start + (duration > 0 ? duration : 2), text: leaves.map((leaf) => leaf.text).join('') });
      } else {
        const leaves = [];
        readLeaves(node, leaves, node.timing);
        let fallbackEnd = node.timing.start + 2;
        for (const leaf of leaves) if (Number.isFinite(leaf.end)) fallbackEnd = Math.max(fallbackEnd, leaf.end);
        const end = Number.isFinite(node.timing.end) ? node.timing.end : fallbackEnd;
        if (exhausted || leaves.length > MAX_CUES) return null;
        const events = [];
        for (let id = 0; id < leaves.length; id += 1) {
          const leaf = leaves[id];
          const start = Math.max(node.timing.start, leaf.start);
          const stop = Math.min(end, leaf.end);
          if (!Number.isFinite(start) || !Number.isFinite(stop) || stop <= start) continue;
          events.push({ time: start, id, add: true }, { time: stop, id, add: false });
        }
        events.sort((a, b) => a.time - b.time || Number(a.add) - Number(b.add));
        const active = new Set();
        for (let index = 0; index < events.length && cues.length < MAX_CUES;) {
          const start = events[index].time;
          do {
            const event = events[index++];
            if (event.add) active.add(event.id); else active.delete(event.id);
          } while (index < events.length && events[index].time === start);
          if (index === events.length || !active.size) continue;
          // Sweep only active leaves. Charge every visit and rendered character:
          // overlapping spans cannot turn a small XML body into quadratic work.
          work += active.size;
          if (work > 1_000_000) return null;
          const ids = [...active].sort((a, b) => a - b);
          let text = '';
          for (const id of ids) {
            renderedChars += leaves[id].text.length;
            if (renderedChars > 4_000_000) return null;
            text += leaves[id].text;
            if (text.length > MAX_CHARS) break;
          }
          const next = events[index].time;
          const previous = cues[cues.length - 1];
          if (previous && previous.end === start && previous.text === text) previous.end = next;
          else cues.push({ start, end: next, text });
        }
      }
      if (exhausted) return null;
      if (cues.length >= MAX_CUES) break;
    }
    return finish(cues);
  }

  function parsePayload(payload) {
    let data = payload;
    if (typeof data === 'string') {
      if (data.length > MAX_BODY_BYTES) return null;
      const text = data.replace(/^\uFEFF/, '').trim();
      if (!text) return null;
      if (text[0] === '<') return parseXml(text);
      if (/^(WEBVTT(?:\s|$)|\d*\s*\n?\d{1,2}:)/.test(text) || text.includes('-->')) return parseVtt(text);
      try {
        data = JSON.parse(text);
      } catch {
        return null;
      }
    }
    if (Array.isArray(data?.events)) return parseJson3(data);
    const entries = Array.isArray(data?.body) ? data.body : data?.data?.body;
    if (!Array.isArray(entries)) return null;
    return finish(entries.slice(0, MAX_CUES).map((entry) => ({
      start: Number(entry?.from), end: Number(entry?.to), text: entry?.content,
    })));
  }

  function player() {
    try {
      if (/^\/shorts(?:\/|$)/.test(location.pathname || '')) {
        return document.querySelector('#shorts-player') || document.querySelector('#movie_player');
      }
      return document.querySelector('#movie_player');
    } catch {
      return null;
    }
  }

  function youtubeMedia() {
    const url = absoluteUrl(location.href);
    let id = url?.searchParams.get('v') || url?.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1] || '';
    const embedded = /^\/embed(?:\/|$)/.test(url?.pathname || '');
    if (embedded || !id) {
      try {
        // loadVideoById leaves an embed's URL fixed. On watch pages the URL
        // remains authoritative while SPA navigation catches the player up.
        const activeId = player()?.getVideoData?.()?.video_id;
        if (activeId) id = activeId;
      } catch {
        // Keep the URL identity until the player is initialized.
      }
    }
    return { provider: 'youtube', mediaKey: id ? `youtube:${id}` : '', videoId: String(id) };
  }

  function bilibiliMedia() {
    const url = absoluteUrl(location.href);
    const bvid = url?.pathname.match(/\/video\/(BV[\da-z]+)/i)?.[1] || url?.searchParams.get('bvid') || '';
    const avid = url?.pathname.match(/\/video\/av(\d+)/i)?.[1] || url?.searchParams.get('aid') || '';
    const queryCid = url?.searchParams.get('cid') || '';
    const ep = url?.pathname.match(/\/bangumi\/play\/ep(\d+)/)?.[1] || '';
    const part = Math.max(1, Number(url?.searchParams.get('p')) || 1);
    let ids = null;
    try {
      const initial = window.__INITIAL_STATE__;
      if (ep) {
        const episodes = [initial?.epInfo, ...(initial?.epList || [])];
        ids = episodes.find((item) => String(item?.id || item?.ep_id || '') === ep) || null;
      } else {
        const video = initial?.videoData;
        const matches = video && (!bvid || video.bvid === bvid) && (!avid || String(video.aid) === avid);
        if (matches && (bvid || avid)) {
          const page = video.pages?.find((item) => Number(item.page) === part) || video.pages?.[part - 1];
          ids = { ...video, cid: page?.cid || (part === 1 ? video.cid : '') };
        }
      }
      const message = window.player?.getVideoMessage?.();
      if (message?.cid && !ep && (bvid ? message.bvid === bvid : avid && String(message.aid) === avid)) {
        // Prefer the route's page list while a P switch is still updating the player.
        if (!ids?.cid) ids = { ...message, cid: part === 1 ? message.cid : '' };
      }
    } catch {
      // Reading page state is optional; native responses can supply metadata later.
    }
    if (queryCid && (bvid || avid)) ids = { ...ids, aid: ids?.aid || avid, cid: queryCid };
    const aid = String(ids?.aid || avid || '');
    const cid = String(ids?.cid || '');
    const video = bvid || ids?.bvid || (aid ? `av${aid}` : ep ? `ep${ep}` : '');
    return {
      provider: 'bilibili', aid, cid, bvid: bvid || ids?.bvid || '',
      mediaKey: video ? `bilibili:${video}:${cid ? `cid:${cid}` : `part:${ep || part}`}` : '',
    };
  }

  function platformProvider() {
    return Object.entries(PLATFORM_HOSTS).find(([host]) => location.hostname === host || location.hostname.endsWith(`.${host}`))?.[1] || '';
  }

  function objectId(map, object) {
    if (!map.has(object)) map.set(object, String(++nativeId));
    return map.get(object);
  }

  function platformMedia(provider) {
    let videos = [];
    try { videos = Array.from(document.querySelectorAll('video')).slice(0, 32); } catch { /* No video yet. */ }
    let video = null;
    let score = -1;
    for (const candidate of videos) {
      if (candidate.isConnected === false) continue;
      let area = 0;
      try {
        const rect = candidate.getBoundingClientRect();
        area = Math.max(0, rect.width) * Math.max(0, rect.height);
      } catch { /* Detached videos have no useful geometry. */ }
      const value = area + (!candidate.paused && !candidate.ended ? 1e9 : 0);
      if (value > score) { score = value; video = candidate; }
    }
    const source = String(video?.currentSrc || video?.src || '');
    const videoKey = `${pageKey()}|video:${video ? objectId(videoIds, video) : 'none'}|${source}`;
    const route = absoluteUrl(location.href)?.pathname || '';
    const mediaId = route.match(/\/(?:watch|detail|video|lecture|talks)\/([^/]+)/)?.[1] ||
      (provider === 'vimeo' ? route.match(/\/(\d+)(?:\/|$)/)?.[1] : '') || '';
    return { provider, mediaKey: `${provider}:${videoKey}`, videoKey, videoIndex: videos.indexOf(video), video, source,
      mediaId, videoCount: videos.filter((candidate) => candidate.isConnected !== false).length };
  }

  function nativeTracks(media) {
    try {
      const elements = Array.from(media.video?.querySelectorAll?.('track') || []).slice(0, 80);
      return Array.from(media.video?.textTracks || []).slice(0, 80)
        .filter((track) => ['subtitles', 'captions'].includes(track.kind)).map((track) => {
          const element = elements.find((node) => node.track === track);
          const url = absoluteUrl(element?.src || element?.getAttribute?.('src'));
          const id = objectId(nativeTrackIds, track);
          return { provider: media.provider, id, language: String(track.language || ''), label: String(track.label || ''),
            kind: track.kind, trackKey: `${media.provider}:native:${id}:${track.language || ''}:${track.label || ''}`,
            selected: track.mode === 'showing' || track.mode === 'hidden', nativeTrack: track,
            url: /^https?:$/.test(url?.protocol || '') ? url.href : '', explicit: true };
        });
    } catch { return []; }
  }

  function platformSelection(media) {
    const tracks = nativeTracks(media);
    const showing = tracks.filter((track) => track.nativeTrack.mode === 'showing');
    const hidden = tracks.filter((track) => track.nativeTrack.mode === 'hidden');
    if (showing.length === 1) return showing[0];
    if (!showing.length && hidden.length === 1) return hidden[0];
    if (tracks.length) {
      if (!showing.length && !hidden.length) return { provider: media.provider, trackKey: `${media.provider}:off`, language: '', off: true, explicit: true };
      return { provider: media.provider, trackKey: `${media.provider}:ambiguous`, language: '', pending: true, explicit: true };
    }
    if (state.observed?.provider === media.provider) return state.observed;
    return { provider: media.provider, trackKey: `${media.provider}:pending`, language: '', pending: true };
  }

  function nativeCues(context) {
    const track = context.track.nativeTrack;
    if (!track || context.track.off) return null;
    try {
      const cues = [];
      const list = track.cues;
      for (let index = 0; list && index < Math.min(list.length, MAX_CUES); index += 1) {
        const cue = list[index];
        // TTML TextTrackCue implementations may expose text through getCueAsHTML;
        // do not invoke that document sink or inspect active rendering markup.
        cues.push({ start: cue.startTime, end: cue.endTime, text: cue.text || '' });
      }
      return finish(cues);
    } catch { return null; }
  }

  function platformSnapshot(context, token) {
    const cues = nativeCues(context);
    if (cues && (!state.cache.get(context.track.trackKey)?.native ||
      JSON.stringify(cues) !== JSON.stringify(state.cache.get(context.track.trackKey)?.cues))) saveCues(context, context.track, cues, true);
    const available = nativeTracks(context);
    if (!available.length) available.push(...state.platformTracks);
    const result = { ...payload(context, cues || state.cache.get(context.track.trackKey)?.cues || null),
      pending: Boolean(context.track.pending), off: Boolean(context.track.off),
      candidate: Boolean(context.track.candidate), native: Boolean(context.track.nativeTrack && cues),
      tracks: available.map((track) => ({ id: track.id, language: track.language, label: track.label,
        kind: track.kind, selected: track.trackKey === context.track.trackKey })) };
    // Only serializable values enter messages. Never include video or TextTrack.
    const key = JSON.stringify(result);
    if (token != null || key !== state.lastSnapshot) {
      state.lastSnapshot = key;
      post('qy-subtitle-platform-snapshot', { ...result, ...(token != null ? { token } : {}) });
    }
    return result;
  }

  function bindNative(context) {
    if (state.nativeBinding?.video === context.video) return;
    if (state.nativeBinding) {
      for (const [target, type, handler] of state.nativeBinding.listeners) target.removeEventListener?.(type, handler);
      state.nativeBinding = null;
    }
    if (!context.video) return;
    const binding = { video: context.video, listeners: [], tracks: new WeakSet() };
    state.nativeBinding = binding;
    const listen = (target, type, handler) => {
      if (!target?.addEventListener) return;
      target.addEventListener(type, handler);
      binding.listeners.push([target, type, handler]);
    };
    const change = () => {
      const active = refreshContext();
      if (active.video !== binding.video) return;
      for (const track of nativeTracks(active)) {
        if (binding.tracks.has(track.nativeTrack)) continue;
        binding.tracks.add(track.nativeTrack);
        listen(track.nativeTrack, 'cuechange', change);
      }
      platformSnapshot(active);
      scheduleKnownLoad();
    };
    for (const type of ['loadedmetadata', 'loadeddata', 'durationchange', 'emptied', 'loadstart']) listen(context.video, type, change);
    for (const type of ['change', 'addtrack', 'removetrack']) listen(context.video.textTracks, type, change);
    for (const track of nativeTracks(context)) {
      binding.tracks.add(track.nativeTrack);
      listen(track.nativeTrack, 'cuechange', change);
    }
  }

  function readMedia() {
    const host = location.hostname;
    let media = { provider: 'none', mediaKey: '' };
    if (/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i.test(host)) media = youtubeMedia();
    if (/(^|\.)(bilibili\.com|b23\.tv)$/i.test(host)) media = bilibiliMedia();
    const provider = platformProvider();
    if (provider) media = platformMedia(provider);
    return { ...media, pageKey: pageKey() };
  }

  function youtubeTracks(context) {
    const responses = [];
    try {
      responses.push(player()?.getPlayerResponse?.());
    } catch {
      // Try the initial response only if it belongs to this media.
    }
    try {
      responses.push(window.ytInitialPlayerResponse);
    } catch {
      // Accessors installed by the site may throw during navigation.
    }
    for (const response of responses) {
      if (!response) continue;
      const id = response.videoDetails?.videoId;
      if (id && id !== context.videoId) continue;
      const tracks = response.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (!Array.isArray(tracks)) continue;
      const valid = tracks.filter((track) => {
        const video = absoluteUrl(track?.baseUrl)?.searchParams.get('v');
        return track?.languageCode && (!video || video === context.videoId);
      });
      if (valid.length) return valid;
    }
    return [];
  }

  function ytDescriptor(track, urlValue, translated = '') {
    const url = absoluteUrl(urlValue || track?.baseUrl || track?.url);
    const vssId = String(track?.vssId || '');
    const lang = url?.searchParams.get('lang') || track?.languageCode || '';
    const kind = url?.searchParams.get('kind') || track?.kind || (vssId.startsWith('a.') ? 'asr' : '');
    const tlang = translated || url?.searchParams.get('tlang') || '';
    const name = url?.searchParams.get('name') || '';
    if (!lang) return null;
    if (url) {
      if (tlang) url.searchParams.set('tlang', tlang);
      else url.searchParams.delete('tlang');
    }
    return {
      provider: 'youtube', lang, kind, tlang, name, vssId,
      label: transcriptText(track?.name),
      language: tlang || lang, url: url?.href || '',
      trackKey: `youtube:${[lang, kind, tlang, name, vssId].map(encodeURIComponent).join(':')}`,
    };
  }

  function youtubeSelection(context) {
    const tracks = youtubeTracks(context);
    let selected = null;
    let off = false;
    let enabled = false;
    try {
      const currentPlayer = player();
      const currentId = currentPlayer?.getVideoData?.()?.video_id;
      if (currentPlayer && (!currentId || currentId === context.videoId)) {
        selected = currentPlayer?.getOption?.('captions', 'track') || null;
        const on = currentPlayer?.isSubtitlesOn?.();
        const button = typeof currentPlayer.querySelector === 'function'
          ? currentPlayer.querySelector('.ytp-subtitles-button[aria-pressed]')
          : document.querySelector('.ytp-subtitles-button[aria-pressed]');
        const pressed = button?.getAttribute('aria-pressed');
        off = on === false || pressed === 'false';
        enabled = on === true || pressed === 'true';
        if (enabled && !selected?.languageCode && !selected?.baseUrl) {
          const list = currentPlayer?.getOption?.('captions', 'tracklist');
          selected = Array.isArray(list) ? list.find((track) => track?.isSelected || track?.selected) : null;
        }
      }
    } catch {
      // No selected track is different from choosing a different language.
    }
    if (off) return { provider: 'youtube', trackKey: 'youtube:off', language: '', off: true, explicit: true };
    if (selected?.languageCode || selected?.baseUrl) {
      const selectedUrl = absoluteUrl(selected.baseUrl || selected.url);
      const source = selectedUrl?.searchParams.get('lang') || selected.languageCode || '';
      const selectedKind = selected.kind || (selected.vssId?.startsWith('a.') ? 'asr' : '');
      const kindKnown = selected.kind != null || Boolean(selected.vssId) || selectedUrl?.searchParams.has('kind');
      const kind = selectedUrl?.searchParams.get('kind') || selectedKind;
      const name = selectedUrl?.searchParams.get('name');
      const matching = tracks.filter((track) => {
        const descriptor = ytDescriptor(track);
        return descriptor?.lang === source && (!kindKnown || descriptor.kind === kind) &&
          (!selected.vssId || track.vssId === selected.vssId) && (name == null || descriptor.name === name);
      });
      const metadata = matching.length === 1 ? matching[0] : null;
      const target = selected.translationLanguage?.languageCode || selected.translationLanguageCode || selected.tlang || '';
      if (!kindKnown && !metadata && !selectedUrl && state.selection?.lang === source &&
        (state.selection.tlang || '') === target && !state.selection.pending) return state.selection;
      if (!kindKnown && matching.length > 1 && !selectedUrl) {
        return { trackKey: `youtube:pending:${encodeURIComponent(source)}:${encodeURIComponent(target)}`,
          language: target || source, lang: source, tlang: target, pending: true, explicit: true };
      }
      const track = ytDescriptor({ ...metadata, ...selected }, selectedUrl?.href || metadata?.baseUrl, target);
      if (track) return { ...track, explicit: true };
    }
    if (!enabled) {
      if (state.selection?.provider === 'youtube') return state.selection;
      return { provider: 'youtube', trackKey: 'youtube:pending', language: '', pending: true };
    }
    if (state.selection?.provider === 'youtube' && !state.selection.off) return state.selection;
    if (state.observed?.provider === 'youtube') return { ...state.observed, explicit: false };
    const fallback = tracks.find((track) => track?.isSelected || track?.selected) ||
      tracks.find((track) => track.kind !== 'asr') || tracks[0];
    return ytDescriptor(fallback) || { provider: 'youtube', trackKey: 'youtube:pending', language: '', pending: true };
  }

  function biliUrlKey(value) {
    const url = absoluteUrl(value);
    if (!url) return '';
    for (const key of ['auth_key', 'deadline', 'sign', 'token', 'expires', 'signature', 'wsSecret', 'wsTime']) {
      url.searchParams.delete(key);
    }
    url.hash = '';
    url.searchParams.sort();
    return url.href;
  }

  function biliDescriptor(item) {
    let rawUrl = String(item?.subtitle_url || item?.url || '').trim();
    if (rawUrl.startsWith('//')) rawUrl = `https:${rawUrl}`;
    else if (rawUrl.startsWith('http://')) rawUrl = `https://${rawUrl.slice(7)}`;
    const url = absoluteUrl(rawUrl);
    const language = String(item?.lan || item?.language || '');
    if (!language || !url) return null;
    const id = String(item.id_str || item.id || '');
    return {
      provider: 'bilibili', language, lang: language, id, label: item.lan_doc || '', url: url.href,
      trackKey: `bilibili:${encodeURIComponent(language)}:${encodeURIComponent(id || biliUrlKey(url.href))}`,
    };
  }

  function biliTracks(context) {
    const items = [...state.biliTracks];
    try {
      const initial = window.__INITIAL_STATE__;
      const video = initial?.videoData;
      if (video && (!context.bvid || context.bvid === video.bvid) &&
        (!context.aid || String(video.aid) === context.aid) &&
        (!context.cid || String(video.cid) === context.cid)) {
        items.push(...(video.subtitle?.list || []));
      }
      const episode = initial?.epInfo;
      if (episode && String(episode.cid) === context.cid) items.push(...(episode.subtitle?.list || []));
    } catch {
      // The intercepted player metadata is enough without initial state.
    }
    const unique = new Map();
    for (const item of items) {
      const track = biliDescriptor(item);
      if (track && !unique.has(track.trackKey)) unique.set(track.trackKey, track);
      if (unique.size >= 80) break;
    }
    return [...unique.values()];
  }

  function bilibiliSelection(context) {
    const tracks = biliTracks(context);
    let language = '';
    let id = '';
    let label = '';
    try {
      const active = document.querySelector(
        '.bpx-player-ctrl-subtitle-language-item.bpx-state-active, ' +
        '.bpx-player-ctrl-subtitle-language-item[aria-selected="true"], ' +
        '[data-lan].bpx-state-active',
      );
      const nested = active?.querySelector?.('[data-lan]');
      language = active?.getAttribute('data-lan') || active?.getAttribute('data-language') ||
        nested?.getAttribute('data-lan') || '';
      id = active?.getAttribute('data-id') || nested?.getAttribute('data-id') || '';
      label = normalize(active?.textContent);
      if (/^(off|close|none|-1)$/i.test(language) || /^(关闭|关闭字幕|不显示|off)$/i.test(label)) {
        return { provider: 'bilibili', trackKey: 'bilibili:off', language: '', off: true, explicit: true };
      }
      if (!active) {
        const closeActive = document.querySelector(
          '.bpx-player-ctrl-subtitle-close-switch.bpx-state-active, ' +
          '.bpx-player-ctrl-subtitle-close-switch[aria-selected="true"]',
        );
        const menuItems = document.querySelectorAll?.('.bpx-player-ctrl-subtitle-language-item');
        if (closeActive || (menuItems && menuItems.length > 0)) {
          return { provider: 'bilibili', trackKey: 'bilibili:off', language: '', off: true, explicit: true };
        }
      }
    } catch {
      // A missing menu is common until the native subtitle menu is opened.
    }
    if (!language && label) language = tracks.find((track) => normalize(track.label) === label)?.language || '';
    if (language) {
      const matches = tracks.filter((track) => track.language === language && (!id || id === track.id));
      const remembered = state.selection?.language === language ? state.selection : state.observed;
      const selected = matches.length === 1 ? matches[0] :
        matches.find((track) => track.trackKey === remembered?.trackKey);
      return selected ? { ...selected, explicit: true } : {
        provider: 'bilibili', trackKey: `bilibili:${encodeURIComponent(language)}:${encodeURIComponent(id)}`,
        language, lang: language, id, explicit: true, pending: true,
      };
    }
    if (state.selection?.provider === 'bilibili') {
      const remembered = state.selection;
      if (remembered.off) return remembered;
      const matches = tracks.filter((track) => track.language === remembered.language &&
        (!remembered.id || track.id === remembered.id));
      const match = tracks.find((track) => track.trackKey === remembered.trackKey) ||
        (remembered.pending && matches.length === 1 ? matches[0] : null);
      return match ? { ...match, explicit: true } : remembered;
    }
    if (state.observed?.provider === 'bilibili') {
      const observed = tracks.find((track) => track.trackKey === state.observed.trackKey);
      if (observed) return { ...observed, explicit: false };
    }
    return { provider: 'bilibili', trackKey: 'bilibili:pending', language: '', pending: true };
  }

  function payload(context, cues = null, native = false) {
    return {
      provider: context.provider,
      cues,
      language: context.track?.language || '',
      mediaKey: context.mediaKey,
      trackKey: context.track?.trackKey || '',
      off: Boolean(context.track?.off),
      ...(context.provider === 'bilibili' && context.track?.url && !context.track?.off ? { trackUrl: context.track.url } : {}),
      pageKey: context.pageKey,
      ...(context.videoKey ? { videoKey: context.videoKey, videoIndex: context.videoIndex, native: Boolean(native && cues) } : {}),
    };
  }

  function contextKey(context) {
    return JSON.stringify([context.pageKey, context.mediaKey, context.track?.trackKey || '']);
  }

  function pushCurrent(context = state.context) {
    if (!context) return;
    const cached = state.cache.get(context.track?.trackKey);
    const cues = cached?.cues || null;
    const native = Boolean(cached?.native && cues);
    const key = contextKey(context);
    if (state.lastPush?.key === key && state.lastPush.cues === cues && state.lastPush.native === native) return;
    state.lastPush = { key, cues, native };
    post('qy-subtitle-cues-update', payload(context, cues, native));
  }

  function abortLoads() {
    for (const controller of state.controllers) controller.abort();
    state.controllers.clear();
    state.flight = null;
  }

  function refreshContext(announce = true) {
    const media = readMedia();
    const previous = state.context;
    const reset = !previous || previous.pageKey !== media.pageKey || previous.mediaKey !== media.mediaKey ||
      previous.provider !== media.provider;
    if (reset) {
      state.epoch += 1;
      abortLoads();
      state.observed = null;
      state.selection = null;
      state.biliTracks = [];
      state.platformTracks = [];
      state.lastSnapshot = null;
      state.pendingBodies.clear();
      state.cache.clear();
      state.urls.clear();
      state.attempts.clear();
    }
    const track = media.provider === 'youtube' ? youtubeSelection(media) :
      media.provider === 'bilibili' ? bilibiliSelection(media) :
      media.videoKey ? platformSelection(media) : { trackKey: '', language: '' };
    const changed = reset || previous?.track?.trackKey !== track.trackKey;
    if (track.explicit) state.selection = track;
    if (changed) {
      state.trackEpoch += 1;
      abortLoads();
    }
    state.context = { ...media, track, epoch: state.epoch, trackEpoch: state.trackEpoch };
    if (media.videoKey) bindNative(state.context);
    if (changed && previous && announce) pushCurrent(state.context);
    return state.context;
  }

  function current(context, requireTrack = true) {
    const active = refreshContext();
    return context.epoch === active.epoch && context.pageKey === active.pageKey &&
      context.mediaKey === active.mediaKey && (!requireTrack || context.trackEpoch === active.trackEpoch);
  }

  function sameCues(left, right) {
    return left?.length === right?.length && left.every((cue, index) => {
      const other = right[index];
      return cue.start === other.start && cue.end === other.end && cue.text === other.text;
    });
  }

  function saveCues(context, track, cues, native = false) {
    if (!cues || !current(context, false)) return false;
    const active = state.context;
    if (active.track.off || track.trackKey !== active.track.trackKey) return false;
    const cached = state.cache.get(track.trackKey);
    if (!cached || cached.native !== native || !sameCues(cached.cues, cues)) {
      state.cache.set(track.trackKey, { cues, native });
      while (state.cache.size > 4) state.cache.delete(state.cache.keys().next().value);
    }
    pushCurrent(active);
    return true;
  }

  function bounded(map, key, value, limit) {
    map.delete(key);
    map.set(key, value);
    while (map.size > limit) map.delete(map.keys().next().value);
  }

  function timeoutError() {
    return new Error('Subtitle request timed out');
  }

  async function readResponse(response, signal, limitMs) {
    if (Number(response.headers?.get?.('content-length')) > MAX_BODY_BYTES) throw new Error('Subtitle body too large');
    let reader;
    let timer;
    let onAbort;
    const stopped = new Promise((_, reject) => {
      onAbort = () => {
        if (reader) Promise.resolve(reader.cancel()).catch(() => {});
        reject(timeoutError());
      };
      timer = setTimeout(onAbort, Math.max(1, limitMs));
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    const read = async () => {
      if (!response.body?.getReader || typeof TextDecoder !== 'function') {
        const text = await response.text();
        if (text.length > MAX_BODY_BYTES) throw new Error('Subtitle body too large');
        return text;
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      const chunks = [];
      let size = 0;
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        size += result.value.byteLength;
        if (size > MAX_BODY_BYTES) {
          Promise.resolve(reader.cancel()).catch(() => {});
          throw new Error('Subtitle body too large');
        }
        chunks.push(decoder.decode(result.value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    };
    try {
      return await Promise.race([read(), stopped]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async function fetchText(url, context, deadline, maxMs = REQUEST_MS, init = {}) {
    if (!nativeFetch || !current(context)) return null;
    const ms = Math.min(maxMs, deadline - Date.now());
    if (ms <= 0) return null;
    const controller = new AbortController();
    state.controllers.add(controller);
    let timer;
    const stopped = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(timeoutError()); }, ms);
      controller.signal.addEventListener('abort', () => reject(timeoutError()), { once: true });
    });
    const request = async () => {
      // Deliberately bypass our observer: an owned fetch must not capture itself.
      const response = await nativeFetch.call(window, url, { ...init, credentials: 'include', signal: controller.signal });
      if (!response?.ok || !current(context)) return null;
      return readResponse(response, controller.signal, Math.max(1, ms));
    };
    try {
      const text = await Promise.race([request(), stopped]);
      return current(context) ? text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      state.controllers.delete(controller);
    }
  }

  function youtubeWebConfig() {
    try {
      const pageUrl = absoluteUrl(location.href);
      const host = pageUrl?.hostname || '';
      if (pageUrl?.protocol !== 'https:' || !/(^|\.)(youtube\.com|youtube-nocookie\.com)$/i.test(host)) return null;
      const config = window.ytcfg;
      const get = typeof config?.get === 'function' ? (key) => config.get(key) : (key) => config?.data_?.[key];
      const context = get('INNERTUBE_CONTEXT');
      const apiKey = get('INNERTUBE_API_KEY');
      const client = context?.client;
      if (!client || !String(client.clientName || '').startsWith('WEB') ||
        typeof client.clientVersion !== 'string' || !client.clientVersion || client.clientVersion.length > 100 ||
        typeof apiKey !== 'string' || !/^[\w-]{20,200}$/.test(apiKey)) return null;
      const serialized = JSON.stringify(context);
      if (!serialized || serialized.length > 64_000) return null;
      return { context: JSON.parse(serialized), apiKey, origin: pageUrl.origin };
    } catch {
      return null;
    }
  }

  async function youtubeApi(endpoint, body, requestContext, deadline) {
    if (!['next', 'get_transcript'].includes(endpoint) || !requestContext || !current(requestContext)) return null;
    const config = youtubeWebConfig();
    if (!config || !current(requestContext)) return null;
    const url = absoluteUrl(`${config.origin}/youtubei/v1/${endpoint}?key=${encodeURIComponent(config.apiKey)}&prettyPrint=false`);
    if (!url || url.origin !== config.origin || !url.pathname.endsWith(`/youtubei/v1/${endpoint}`)) return null;
    const raw = await fetchText(url.href, requestContext, deadline, REQUEST_MS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: config.context, ...body }),
    });
    if (!raw || !current(requestContext)) return null;
    try {
      return { data: JSON.parse(raw), bytes: raw.length };
    } catch {
      return null;
    }
  }

  function walkObjects(root, visit, maxNodes = 100_000) {
    const stack = [root];
    const seen = new Set();
    let count = 0;
    while (stack.length && count < maxNodes) {
      const value = stack.pop();
      if (!value || typeof value !== 'object' || seen.has(value)) continue;
      seen.add(value);
      count += 1;
      if (visit(value) === false) return false;
      for (const key of Object.keys(value)) stack.push(value[key]);
    }
    return stack.length === 0;
  }

  function transcriptPanel(data) {
    let panel = null;
    walkObjects(data, (value) => {
      if (value.transcriptSearchPanelRenderer && typeof value.transcriptSearchPanelRenderer === 'object') {
        panel = value.transcriptSearchPanelRenderer;
        return false;
      }
    }, 50_000);
    return panel;
  }

  function transcriptText(value) {
    if (typeof value === 'string') return value;
    if (typeof value?.simpleText === 'string') return value.simpleText;
    if (Array.isArray(value?.runs)) return value.runs.slice(0, 1000).map((run) => run?.text || '').join('');
    return '';
  }

  function transcriptSegments(data) {
    const cues = [];
    const complete = walkObjects(data, (value) => {
      const segment = value.transcriptSegmentRenderer;
      if (!segment) return;
      if (cues.length >= MAX_CUES) return false;
      const startMs = Number(segment.startMs);
      const endMs = Number(segment.endMs);
      const text = normalize(transcriptText(segment.snippet));
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && startMs >= 0 && endMs > startMs && text) {
        cues.push({ start: startMs / 1000, end: endMs / 1000, text });
      }
    });
    return complete ? cues : null;
  }

  function continuationFromTranscript(data, panel = transcriptPanel(data)) {
    let list = panel?.body?.transcriptSegmentListRenderer || null;
    if (!list) {
      walkObjects(data, (value) => {
        if (value.transcriptSegmentListRenderer) {
          list = value.transcriptSegmentListRenderer;
          return false;
        }
      }, 50_000);
    }
    const continuations = list?.continuations;
    if (Array.isArray(continuations)) {
      for (const item of continuations) {
        const token = item?.nextContinuationData?.continuation || item?.reloadContinuationData?.continuation;
        if (typeof token === 'string' && token) return token;
      }
    }
    let token = '';
    walkObjects(data, (value) => {
      const candidate = value.continuationEndpoint?.continuationCommand?.token ||
        value.continuationCommand?.token || value.nextContinuationData?.continuation;
      if (typeof candidate === 'string' && candidate) {
        token = candidate;
        return false;
      }
    }, 50_000);
    return token;
  }

  function transcriptMenuItems(panel) {
    let items = null;
    walkObjects(panel, (value) => {
      const menu = value.languageMenu || value.languageMenuRenderer;
      if (Array.isArray(menu?.subMenuItems)) {
        items = menu.subMenuItems;
        return false;
      }
    }, 20_000);
    return items || [];
  }

  function captionLabelMatches(titleValue, track) {
    const title = normalize(transcriptText(titleValue)).toLocaleLowerCase();
    if (!title || !track) return false;
    const expected = normalize(String(track.tlang || track.label || track.name || '')).toLocaleLowerCase();
    // The player's own localized label is authoritative, including localized ASR suffixes.
    if (expected && title === expected) return true;
    const auto = /\b(auto(?:matically)?[- ]generated|automatic)\b/i.test(title);
    if (track.kind === 'asr' && !auto) return false;
    if (track.kind !== 'asr' && auto) return false;
    if (track.kind === 'asr' && expected && title === `${expected} (auto-generated)`) return true;
    if (track.tlang || track.name) return false;
    try {
      const code = track.lang || track.language;
      const display = new Intl.DisplayNames([navigator.language || 'en', 'en'], { type: 'language' }).of(code)?.toLocaleLowerCase();
      if (!display) return false;
      return title === display || (track.kind === 'asr' && title === `${display} (auto-generated)`);
    } catch {
      return false;
    }
  }

  function transcriptParams(item) {
    const continuation = item?.continuation;
    if (typeof continuation === 'string' && continuation) return continuation;
    const endpoint = continuation?.serviceEndpoint || continuation?.endpoint || item?.serviceEndpoint || item?.endpoint;
    const params = endpoint?.getTranscriptEndpoint?.params || endpoint?.serviceEndpoint?.getTranscriptEndpoint?.params ||
      continuation?.getTranscriptEndpoint?.params;
    return typeof params === 'string' && params ? params : '';
  }

  function transcriptEndpointToken(data) {
    let token = '';
    walkObjects(data, (value) => {
      if (value.panelIdentifier !== 'engagement-panel-searchable-transcript') return;
      walkObjects(value.content, (nested) => {
        const candidate = nested?.continuationEndpoint?.continuationCommand?.token ||
          nested?.continuationCommand?.token || nested?.nextContinuationData?.continuation;
        if (typeof candidate === 'string' && candidate) {
          token = candidate;
          return false;
        }
      }, 10_000);
      return Boolean(token) ? false : undefined;
    }, 50_000);
    return token;
  }

  async function loadYoutubeTranscript(context, deadline) {
    if (!context.track?.lang || context.track.pending || context.track.off) return null;
    const initial = await youtubeApi('next', { videoId: context.videoId }, context, deadline);
    if (!initial || !current(context)) return null;
    let bytes = initial.bytes;
    let params = transcriptEndpointToken(initial.data);
    if (!params) return null;
    let response = await youtubeApi('get_transcript', { params }, context, deadline);
    if (!response || !current(context)) return null;
    bytes += response.bytes;
    if (bytes > MAX_BODY_BYTES) return null;
    let body = response.data;
    let panel = transcriptPanel(body);
    if (!panel) return null;
    const menu = transcriptMenuItems(panel);
    const selected = menu.find((item) => captionLabelMatches(item?.title, context.track));
    if (!selected) return null;
    if (!(selected.selected === true || selected.isSelected === true)) {
      params = transcriptParams(selected);
      if (!params) return null;
      response = await youtubeApi('get_transcript', { params }, context, deadline);
      if (!response || !current(context)) return null;
      bytes += response.bytes;
      if (bytes > MAX_BODY_BYTES) return null;
      body = response.data;
      panel = transcriptPanel(body);
      const returnedSelection = transcriptMenuItems(panel).filter((item) => item.selected === true || item.isSelected === true);
      if (returnedSelection.length !== 1 || !captionLabelMatches(returnedSelection[0]?.title, context.track)) return null;
    }

    const cues = [];
    const seen = new Set();
    for (let page = 0; page < MAX_TRANSCRIPT_PAGES; page += 1) {
      if (!current(context) || bytes > MAX_BODY_BYTES) return null;
      const pageCues = transcriptSegments(body);
      if (!pageCues || cues.length + pageCues.length > MAX_CUES) return null;
      cues.push(...pageCues);
      const token = continuationFromTranscript(body, panel);
      if (!token) return cues.length ? finish(cues) : null;
      if (seen.has(token)) return null;
      seen.add(token);
      response = await youtubeApi('get_transcript', { params: token }, context, deadline);
      if (!response || !current(context)) return null;
      bytes += response.bytes;
      body = response.data;
      panel = transcriptPanel(body);
    }
    // A still-paginated transcript is incomplete; do not publish a prefix as complete.
    return null;
  }

  function classify(value) {
    const url = absoluteUrl(value);
    if (!url || !/^https?:$/.test(url.protocol)) return null;
    if (/(^|\.)(youtube\.com|youtube-nocookie\.com|google\.com)$/i.test(url.hostname) &&
      /\/(?:api\/)?timedtext$/.test(url.pathname)) return { type: 'youtube', url };
    if (/(^|\.)bilibili\.com$/i.test(url.hostname) &&
      (/\/x\/player\/(?:wbi\/)?v2$/.test(url.pathname) || /\/x\/v2\/subtitle\/web\/view$/.test(url.pathname))) {
      return { type: 'bili-info', url };
    }
    if (/(^|\.)(bilibili\.com|hdslb\.com|biliapi\.net)$/i.test(url.hostname) &&
      (/subtitle|aisubtitle|ai_subtitle/i.test(url.pathname) || /\.json$/i.test(url.pathname))) {
      return { type: 'bili-body', url };
    }
    return null;
  }

  function ytTrackForUrl(url, context) {
    // A missing v is not enough evidence to attribute a response to this video.
    if (!context.videoId || url.searchParams.get('v') !== context.videoId) return null;
    const lang = url.searchParams.get('lang') || '';
    const kind = url.searchParams.get('kind') || '';
    const tlang = url.searchParams.get('tlang') || '';
    const name = url.searchParams.get('name') || '';
    const metadata = youtubeTracks(context).filter((track) => {
      const descriptor = ytDescriptor(track);
      return descriptor?.lang === lang && descriptor.kind === kind && descriptor.name === name;
    });
    const matching = metadata.length === 1 ? metadata[0] :
      metadata.find((track) => track.vssId === context.track?.vssId);
    const descriptor = ytDescriptor(matching || { languageCode: lang, kind }, url.href, tlang);
    if (!descriptor) return null;
    const selected = context.track;
    if (selected?.explicit && !selected.off) {
      if (selected.lang !== lang || selected.kind !== kind || (selected.tlang || '') !== tlang ||
        (selected.name || '') !== name || (selected.vssId && descriptor.vssId && selected.vssId !== descriptor.vssId)) return null;
      // Selected metadata sometimes exposes a vssId that the timedtext URL omits.
      return { ...descriptor, vssId: selected.vssId, trackKey: selected.trackKey };
    }
    return descriptor;
  }

  function biliTrackForUrl(url, context) {
    const tracks = biliTracks(context);
    return tracks.find((track) => track.url === url.href) ||
      tracks.find((track) => biliUrlKey(track.url) === biliUrlKey(url.href)) || null;
  }

  function infoMatches(url, context) {
    if ((!context.aid && !context.bvid) || !context.cid) return false;
    const aid = url.searchParams.get('aid') || url.searchParams.get('avid');
    const bvid = url.searchParams.get('bvid');
    const cid = url.searchParams.get('cid');
    const oid = url.searchParams.get('oid');
    if (!context.aid && bvid !== context.bvid) return false;
    return (!aid || !context.aid || aid === context.aid) && (!bvid || bvid === context.bvid) &&
      (!cid || cid === context.cid) && (!oid || oid === context.aid);
  }

  function platformClassification(url, context) {
    if (!context.videoKey || !/^https?:$/.test(url.protocol)) return null;
    if (state.platformTracks.some((track) => track.url === url.href) || nativeTracks(context).some((track) => track.url === url.href)) {
      return { type: 'platform-body', url };
    }
    if (/\.(?:vtt|ttml|dfxp|srt|srv3)(?:$)/i.test(url.pathname) ||
      /\/(?:captions?|subtitles?|timedtext)(?:\/|$)/i.test(url.pathname) ||
      /^(?:vtt|webvtt|ttml|dfxp|srv3)$/i.test(url.searchParams.get('format') || url.searchParams.get('fmt') || '')) {
      return { type: 'platform-body', url };
    }
    const endpoints = {
      netflix: /manifest|timedtext/i, primevideo: /GetPlaybackResources|playback|subtitle/i,
      disneyplus: /\/media\/|playback|manifest/i, vimeo: /\/config(?:\/|$)|texttrack/i,
      ted: /transcript|talks|subtitles/i, coursera: /onDemandLectureVideos|onDemandVideoMaterials|subtitle/i,
      udemy: /\/api-2\.0\/.*(?:lectures|assets)|captions/i, khanacademy: /\/api\/internal|graphql|subtitles/i,
    };
    return endpoints[context.provider]?.test(url.pathname) ? { type: 'platform-info', url } : null;
  }

  function languageOf(value) {
    const url = absoluteUrl(value);
    const language = url?.searchParams.get('lang') || url?.searchParams.get('language') || url?.searchParams.get('locale') ||
      url?.searchParams.get('srclang') || url?.pathname.match(/(?:^|[/_.-])([a-z]{2}(?:-[A-Z]{2})?)\.(?:vtt|ttml|dfxp|srt)$/)?.[1] || '';
    return /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(language) ? language.replace(/_/g, '-') : '';
  }

  function platformUrlMediaId(url) {
    return url.searchParams.get('videoId') || url.searchParams.get('video_id') || url.searchParams.get('mediaId') ||
      url.searchParams.get('movieId') || url.searchParams.get('lectureId') || url.searchParams.get('lecture_id') ||
      url.pathname.match(/\/(?:watch|videos?|detail|lectures?)\/([^/]+)/)?.[1] ||
      (platformProvider() === 'vimeo' ? url.pathname.match(/\/(\d+)\/config(?:\/|$)/)?.[1] : '') || '';
  }

  function platformUrlMatches(url, context) {
    const id = platformUrlMediaId(url);
    return !id || Boolean(context.mediaId && id === context.mediaId);
  }

  function platformTrackForUrl(url, context) {
    const selected = context.track;
    if (selected.off || selected.explicit && selected.pending || !platformUrlMatches(url, context)) return null;
    const known = state.platformTracks.filter((track) => track.url === url.href);
    let descriptor = known.length === 1 ? known[0] : null;
    if (selected.nativeTrack) {
      if (selected.url === url.href) return selected;
      // A language alone cannot distinguish forced/SDH/translated variants.
      return null;
    }
    if (!descriptor) {
      // Without a player mapping require a positive route-media association.
      // Same origin, one player and an explicit language do not prove ownership.
      if (context.videoCount !== 1 || !context.video || url.origin !== location.origin ||
        !/^\/(?:captions?|subtitles?|timedtext)\/(?:[^/]+\/)?[^/]+$/i.test(url.pathname) || !platformUrlMatches(url, context)) return null;
      const directoryId = url.pathname.match(/^\/(?:captions?|subtitles?|timedtext)\/([^/]+)\/[^/]+$/i)?.[1];
      if (!context.mediaId || (platformUrlMediaId(url) || directoryId) !== context.mediaId) return null;
      const language = languageOf(url.href);
      if (!language) return null;
      descriptor = { provider: context.provider, language, url: url.href, label: '', kind: 'subtitles', candidate: true,
        trackKey: `${context.provider}:captured:${encodeURIComponent(url.href)}` };
    }
    if (!selected.pending && selected.trackKey !== descriptor.trackKey) {
      // HLS segments may only join a metadata-backed track through exact URL
      // associations. Different URLs/languages never silently replace it.
      return null;
    }
    return descriptor;
  }

  function rememberPlatformInfo(record, value) {
    const data = jsonValue(value);
    if (!data || !current(record.context, false) || !platformUrlMatches(record.url, record.context)) return;
    const bodyId = data.videoId || data.video_id || data.mediaId || data.movieId || data.lectureId || data.video?.id || data.clip?.id || '';
    const requestId = platformUrlMediaId(record.url);
    if (bodyId && String(bodyId) !== record.context.mediaId) return;
    if (!record.context.mediaId || String(bodyId || requestId) !== record.context.mediaId) return;
    const tracks = [];
    const queue = [{ value: data, caption: false, language: '', label: '', depth: 0 }];
    let visited = 0;
    for (let index = 0; index < queue.length && visited < 10000; index += 1) {
      const item = queue[index];
      if (!item.value || typeof item.value !== 'object' || item.depth > 12) continue;
      visited += 1;
      if (Array.isArray(item.value)) {
        for (const value of item.value.slice(0, 200)) queue.push({ ...item, value, depth: item.depth + 1 });
        continue;
      }
      const entry = item.value;
      const entryId = entry.videoId || entry.video_id || entry.mediaId || entry.movieId || entry.lectureId;
      if (entryId && String(entryId) !== record.context.mediaId) continue;
      const langValue = entry.languageCode || entry.language_code || entry.lang_code || entry.language || entry.lang || entry.srclang || entry.locale || entry.iso639_1;
      const language = typeof langValue === 'string' ? langValue.replace(/_/g, '-') : item.language;
      const label = typeof (entry.label || entry.displayName || entry.name) === 'string' ? entry.label || entry.displayName || entry.name : item.label;
      const caption = item.caption || /caption|subtitle|timedtext/i.test(String(entry.type || entry.kind || ''));
      for (const [key, child] of Object.entries(entry).slice(0, 200)) {
        const childCaption = caption || /caption|subtitle|timedtext|text_tracks|textTracks/i.test(key);
        if (typeof child === 'string' && childCaption && /^(?:https?:\/\/|\/)/.test(child) &&
          /url|href|src|download|webvtt|ttml|dfxp/i.test(key)) {
          const url = absoluteUrl(child);
          const lang = language || languageOf(child);
          if (url && /^https?:$/.test(url.protocol) && lang && !tracks.some((track) => track.url === url.href) && tracks.length < 80) {
            const id = String(entry.id || entry.trackId || entry.track_id || '');
            tracks.push({ provider: record.context.provider, url: url.href, language: lang, label: String(label || ''), id,
              kind: String(entry.kind || entry.type || 'subtitles'),
              selected: entry.selected === true || entry.isSelected === true,
              trackKey: `${record.context.provider}:metadata:${encodeURIComponent(id || url.href)}:${lang}` });
          }
        } else if (child && typeof child === 'object' && queue.length < 12000) {
          queue.push({ value: child, caption: childCaption, language, label, depth: item.depth + 1 });
        }
      }
    }
    if (!tracks.length || !current(record.context, false)) return;
    state.platformTracks = tracks;
    const selected = tracks.filter((track) => track.selected);
    if (state.context.track.pending && !state.context.track.explicit && selected.length === 1) state.observed = selected[0];
    const context = refreshContext();
    platformSnapshot(context);
    scheduleKnownLoad();
  }

  function prepareCapture(value) {
    const context = refreshContext();
    const classified = classify(value) || platformClassification(absoluteUrl(value) || {}, context);
    if (!classified || !context.mediaKey) return null;
    if (classified.type === 'youtube' && context.provider !== 'youtube') return null;
    if (classified.type.startsWith('bili-') && context.provider !== 'bilibili') return null;
    if (classified.type === 'bili-info' && !infoMatches(classified.url, context)) return null;
    const track = classified.type === 'youtube' ? ytTrackForUrl(classified.url, context) :
      classified.type === 'bili-body' ? biliTrackForUrl(classified.url, context) :
      classified.type === 'platform-body' ? platformTrackForUrl(classified.url, context) : null;
    if ((classified.type === 'youtube' || classified.type === 'platform-body') && !track) return null;
    return { ...classified, context, track, serial: ++state.serial };
  }

  function observeTrack(record, track) {
    let context = refreshContext();
    if (!current(record.context, false) || context.track.off) return null;
    if (context.track.explicit && context.track.pending && track.provider === 'bilibili' &&
      context.track.language === track.language && (!context.track.id || context.track.id === track.id)) {
      state.selection = { ...track, explicit: true };
      state.observed = { ...track, serial: record.serial };
      context = refreshContext();
    }
    if (!context.track.explicit && (!state.observed || record.serial >= state.observed.serial)) {
      state.observed = { ...track, serial: record.serial };
      context = refreshContext();
    }
    if (context.track.trackKey !== track.trackKey) return null;
    if (!state.observed || record.serial >= state.observed.serial) state.observed = { ...track, serial: record.serial };
    return context;
  }

  function jsonValue(value) {
    if (value && typeof value === 'object') return value;
    try {
      return JSON.parse(String(value || ''));
    } catch {
      return null;
    }
  }

  function rememberBiliInfo(record, value, schedule = true) {
    const body = jsonValue(value);
    const data = body?.data;
    if (!data || !current(record.context, false)) return;
    if ((data.cid && String(data.cid) !== record.context.cid) ||
      (data.aid && record.context.aid && String(data.aid) !== record.context.aid) ||
      (data.bvid && record.context.bvid && data.bvid !== record.context.bvid)) return;
    const list = data.subtitle?.subtitles || data.subtitles;
    if (!Array.isArray(list)) return;
    state.biliTracks = list.slice(0, 80);
    refreshContext();
    for (const [url, pending] of state.pendingBodies) {
      const track = biliTrackForUrl(absoluteUrl(url), state.context);
      if (!track) continue;
      state.pendingBodies.delete(url);
      const active = observeTrack(pending.record, track);
      if (active) saveCues(active, track, pending.cues);
    }
    if (schedule) scheduleKnownLoad();
  }

  function consumeCapture(record, value) {
    if (!current(record.context, false)) return;
    if (record.type === 'bili-info') {
      rememberBiliInfo(record, value);
      return;
    }
    if (record.type === 'platform-info') {
      rememberPlatformInfo(record, value);
      return;
    }
    if (record.type === 'platform-body' && !current(record.context)) return;
    const cues = parsePayload(value);
    if (!cues || !current(record.context, false)) return;
    if (record.type === 'youtube' && state.context.track.pending && !state.context.track.explicit) return;
    if (record.type === 'bili-body' && state.context.track.pending && !state.context.track.explicit) return;
    const track = record.type === 'youtube' ? ytTrackForUrl(record.url, state.context) :
      record.type === 'platform-body' ? platformTrackForUrl(record.url, state.context) :
      biliTrackForUrl(record.url, state.context);
    if (!track) {
      if (record.type === 'bili-body') bounded(state.pendingBodies, record.url.href, { record, cues }, 6);
      return;
    }
    const active = observeTrack(record, track);
    if (!active) return;
    bounded(state.urls, track.trackKey, record.url.href, 8);
    saveCues(active, track, cues);
    if (record.type === 'platform-body') platformSnapshot(active);
  }

  function firstCues(promises) {
    return new Promise((resolve) => {
      let remaining = promises.length;
      if (!remaining) { resolve(null); return; }
      for (const promise of promises) {
        Promise.resolve(promise).then((cues) => {
          if (cues) resolve(cues);
        }).catch(() => {}).finally(() => {
          remaining -= 1;
          if (!remaining) resolve(null);
        });
      }
    });
  }

  async function loadYoutube(context, deadline) {
    const urls = new Set();
    const captured = state.urls.get(context.track.trackKey);
    if (captured) urls.add(captured);
    if (context.track.url) urls.add(context.track.url);
    if (!urls.size) return null;
    const base = absoluteUrl([...urls][0]);
    if (base && !base.searchParams.has('fmt')) {
      base.searchParams.set('fmt', 'json3');
      urls.add(base.href);
    }
    const attempts = [...urls].slice(0, 2).filter((value) => {
      const url = absoluteUrl(value);
      const track = url && ytTrackForUrl(url, context);
      return track?.trackKey === context.track.trackKey;
    }).map(async (url) => parsePayload(await fetchText(url, context, deadline)));
    const cues = await firstCues(attempts);
    return cues || loadYoutubeTranscript(context, deadline);
  }

  async function loadBilibili(context, deadline) {
    let active = context;
    if (!active.track.url && (active.aid || active.bvid) && !active.cid && active.bvid) {
      const viewUrl = absoluteUrl(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(active.bvid)}`);
      const viewText = viewUrl ? await fetchText(viewUrl.href, active, deadline, 900) : null;
      const viewData = jsonValue(viewText)?.data;
      if (viewData?.cid && current(context, false)) {
        const part = Math.max(1, Number(absoluteUrl(location.href)?.searchParams.get('p')) || 1);
        const page = viewData.pages?.find((item) => Number(item.page) === part) || viewData.pages?.[part - 1];
        const cid = String(page?.cid || (part === 1 ? viewData.cid : '') || '');
        const aid = String(viewData.aid || active.aid || '');
        if (cid) active = { ...active, aid, cid };
      }
    }
    if (!active.track.url && (active.aid || active.bvid) && active.cid) {
      const baseParams = { cid: active.cid };
      if (active.aid) baseParams.aid = active.aid;
      if (active.bvid) baseParams.bvid = active.bvid;
      let text = null;
      let usedUrl = null;
      const mixinKey = await resolveBiliWbiKey(active, deadline);
      if (mixinKey && current(context, false)) {
        const signed = signWbiParams(baseParams, mixinKey);
        const wbiUrl = absoluteUrl(`https://api.bilibili.com/x/player/wbi/v2?${signed}`);
        const candidate = wbiUrl ? await fetchText(wbiUrl.href, active, deadline, 1400) : null;
        const parsed = jsonValue(candidate)?.data;
        const list = parsed?.subtitle?.subtitles || parsed?.subtitles;
        if (Array.isArray(list) && list.length) {
          text = candidate;
          usedUrl = wbiUrl;
        }
      }
      if (!text && current(context, false)) {
        const params = new URLSearchParams(baseParams);
        const legacyUrl = absoluteUrl(`https://api.bilibili.com/x/player/v2?${params}`);
        const candidate = legacyUrl ? await fetchText(legacyUrl.href, active, deadline, 1200) : null;
        if (candidate) {
          text = candidate;
          usedUrl = legacyUrl;
        }
      }
      if (!current(context)) return null;
      if (text && usedUrl) {
        const flight = state.flight;
        rememberBiliInfo({ context: active, url: usedUrl, type: 'bili-info', serial: ++state.serial }, text, false);
        active = refreshContext();
        if (!current(context, false)) return null;
        const filled = context.track.pending && !active.track.pending &&
          (!context.track.explicit || (context.track.language === active.track.language &&
            (!context.track.id || context.track.id === active.track.id)));
        // Filling unknown metadata is allowed; changing a known selected track is not.
        if (context.track.trackKey !== active.track.trackKey && !filled) return null;
        if (filled && flight && !state.flight) {
          flight.key = contextKey(active);
          state.flight = flight;
        }
      }
    }
    if (!active.track.url || active.track.off || Date.now() >= deadline) return null;
    const text = await fetchText(active.track.url, active, deadline, REQUEST_MS, { credentials: 'omit' });
    const cues = parsePayload(text);
    if (cues && current(active)) saveCues(active, active.track, cues);
    return cues;
  }

  async function loadCurrent() {
    const context = refreshContext();
    const native = nativeCues(context);
    if (native) {
      platformSnapshot(context);
      return payload(context, native, true);
    }
    const cached = state.cache.get(context.track.trackKey);
    if (cached?.cues) return payload(context, cached.cues, cached.native);
    if (!context.mediaKey || context.track.off || (context.track.pending && !context.track.explicit) || context.provider === 'none') {
      return payload(context);
    }
    const key = contextKey(context);
    if (state.flight?.key === key) return state.flight.promise;
    if (Date.now() - (state.attempts.get(key) || 0) < RETRY_MS) return payload(context);
    bounded(state.attempts, key, Date.now(), 12);
    const promise = (async () => {
      const deadline = Date.now() + LOAD_MS;
      try {
        const cues = context.provider === 'youtube' ? await loadYoutube(context, deadline) :
          context.provider === 'bilibili' ? await loadBilibili(context, deadline) :
          context.track.url && !context.track.pending ? parsePayload(await fetchText(context.track.url, context, deadline)) : null;
        if (cues && current(context)) saveCues(context, context.track, cues);
      } catch {
        // An empty result lets the content script use its live subtitle fallback.
      }
      const active = refreshContext();
      const cached = state.cache.get(active.track.trackKey);
      return payload(active, cached?.cues || null, cached?.native);
    })();
    state.flight = { key, promise };
    try {
      return await promise;
    } finally {
      if (state.flight?.promise === promise) state.flight = null;
    }
  }

  function scheduleKnownLoad() {
    if (!state.wanted || state.scheduled) return;
    state.scheduled = true;
    Promise.resolve().then(() => {
      state.scheduled = false;
      const context = refreshContext();
      if ((context.track.url || (context.provider === 'bilibili' && context.track.explicit)) && !context.track.off) {
        loadCurrent().catch(() => {});
      }
    });
  }

  const initialContext = refreshContext(false);
  if (initialContext.provider !== 'none' && nativeFetch) {
    window.fetch = function subtitleObservedFetch(input) {
      let record = null;
      try {
        const value = typeof input === 'string' ? input : input?.url || input?.href || '';
        record = prepareCapture(value);
      } catch {
        // A bad observer input must not change fetch behavior.
      }
      const promise = nativeFetch.apply(this, arguments);
      if (record) {
        Promise.resolve(promise).then((response) => {
          if (!response?.ok || !current(record.context, false)) return;
          let clone;
          try {
            clone = response.clone();
          } catch {
            return;
          }
          return readResponse(clone, null, CAPTURE_MS).then((text) => consumeCapture(record, text));
        }).catch(() => {});
      }
      return promise;
    };
  }

  if (initialContext.provider !== 'none' && typeof window.XMLHttpRequest === 'function') {
    const proto = window.XMLHttpRequest.prototype;
    const originalOpen = proto.open;
    const originalSend = proto.send;
    proto.open = function subtitleObservedOpen(method, url) {
      const result = originalOpen.apply(this, arguments);
      try {
        xhrRequests.set(this, { url: String(url || '') });
      } catch {
        // Keep all request metadata outside the XHR object's own properties.
      }
      return result;
    };
    proto.send = function subtitleObservedSend() {
      try {
        const metadata = xhrRequests.get(this);
        const record = metadata && prepareCapture(metadata.url);
        if (record) {
          const onLoad = () => {
            try {
              if (this.status < 200 || this.status >= 300 || !current(record.context, false)) return;
              if (this.responseType === 'json') consumeCapture(record, this.response);
              else if (!this.responseType || this.responseType === 'text') consumeCapture(record, this.responseText);
              else if (this.responseType === 'arraybuffer' && this.response?.byteLength <= MAX_BODY_BYTES) {
                consumeCapture(record, new TextDecoder().decode(this.response));
              }
            } catch {
              // responseText is deliberately never read for responseType=json.
            }
          };
          this.addEventListener('load', onLoad, { once: true });
          this.addEventListener('loadend', () => this.removeEventListener('load', onLoad), { once: true });
        }
      } catch {
        // Preserve the player's send exceptions and return value.
      }
      return originalSend.apply(this, arguments);
    };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== SRC_IN) return;
    const data = event.data;
    if (data.type === 'qy-subtitle-platform-snapshot-request') {
      const context = refreshContext();
      if (context.videoKey) {
        state.wanted = true;
        platformSnapshot(context, data.token);
      }
      return;
    }
    if (data.type === 'qy-subtitle-lang-request') {
      post('qy-subtitle-lang-result', { token: data.token, ...payload(refreshContext()) });
      return;
    }
    if (data.type !== 'qy-subtitle-cues-request') return;
    state.wanted = true;
    loadCurrent().then((result) => post('qy-subtitle-cues-result', { token: data.token, ...result }))
      .catch(() => post('qy-subtitle-cues-result', { token: data.token, ...payload(refreshContext()) }));
  });

  if (initialContext.provider !== 'none') {
    if (initialContext.videoKey) platformSnapshot(initialContext);
    const onPlayerChange = () => {
      const active = refreshContext();
      if (active.videoKey) platformSnapshot(active);
      scheduleKnownLoad();
    };
    for (const name of ['yt-navigate-start', 'yt-navigate-finish', 'yt-page-data-updated', 'popstate', 'pageshow']) {
      window.addEventListener(name, onPlayerChange);
    }
    // Identity observation only. No background network polling or player controls.
    setInterval(() => {
      if (!state.wanted && !state.context.videoKey) return;
      const previous = state.context;
      const active = refreshContext();
      if (active.videoKey) platformSnapshot(active);
      if (contextKey(previous) !== contextKey(active)) scheduleKnownLoad();
    }, 750);
  }
})();
