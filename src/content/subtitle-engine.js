/**
 * Subtitle timing and translation scheduling, independent of the player DOM.
 * Only a moving window is translated. Each dispatch rechecks the playhead so a
 * seek never sits behind a whole video's pre-existing translation queue.
 */

import { normalizeSubtitleContext } from '../common/subtitle-context.js';
import { sentenceContextForCue, sentenceContextForLive } from './subtitle-sentence.js';

const MAX_CUES = 50_000;
const MAX_TEXT = 4000;
const indexes = new WeakMap();

export function normalizeSubtitleText(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

export function normalizeCues(input) {
  if (!Array.isArray(input)) return [];
  const cues = input.slice(0, MAX_CUES).flatMap((cue) => {
    const text = normalizeSubtitleText(cue?.text);
    const start = Number(cue?.start);
    const end = Number(cue?.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= 0) return [];
    return [{ start: Math.max(0, start), end, text }];
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  const result = [];
  for (const cue of cues) {
    const previous = result.at(-1);
    if (previous?.text === cue.text && cue.start <= previous.end + 0.04) {
      previous.end = Math.max(previous.end, cue.end);
    } else {
      result.push(cue);
    }
  }
  return result;
}

export function cueUpperBound(cues, time) {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cues[middle].start <= time) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Half-open [start,end) intervals: no premature text or lingering gap captions. */
export function activeCuesAt(cues, time) {
  if (!cues.length || !Number.isFinite(time)) return [];
  let prefix = indexes.get(cues);
  if (!prefix) {
    let end = -Infinity;
    prefix = cues.map((cue) => (end = Math.max(end, cue.end)));
    indexes.set(cues, prefix);
  }
  const active = [];
  const seen = new Set();
  for (let i = cueUpperBound(cues, time) - 1; i >= 0 && prefix[i] > time; i--) {
    const cue = cues[i];
    if (cue.end > time && !seen.has(cue.text)) {
      active.push(cue);
      seen.add(cue.text);
    }
  }
  return active.reverse();
}

export class SubtitleScheduler {
  constructor({ translate, onUpdate = () => {}, now = Date.now, concurrency = 3,
    lookAhead = 120, batchSize = 6, nearBatchSize = 2, timeoutMs = 15_000, cacheLimit = 4000,
    backgroundLimit = 72, backgroundBatchMax = 18 } = {}) {
    this.translate = translate;
    this.onUpdate = onUpdate;
    this.now = now;
    this.concurrency = Math.max(1, Number(concurrency) || 3);
    const parsedLookAhead = Number(lookAhead);
    this.lookAhead = Number.isFinite(parsedLookAhead) ? Math.max(0, parsedLookAhead) : 120;
    this.batchSize = Math.max(1, Number(batchSize) || 6);
    this.nearBatchSize = Math.max(1, Math.min(this.batchSize, nearBatchSize));
    this.latencyMs = 1500;
    this.timeoutMs = timeoutMs;
    this.cacheLimit = Math.max(1, Number(cacheLimit) || 4000);
    // A small bounded frontier lets a complete timeline drain in the
    // background without materializing a video's entire request queue.
    this.backgroundLimit = Math.max(this.concurrency * 2, Math.min(256, Number(backgroundLimit) || 72));
    this.backgroundBatchMax = Math.max(this.batchSize, Math.min(24, Number(backgroundBatchMax) || 18));
    this.generation = 0;
    this.cache = new Map();
    this.jobs = new Set();
    this.reset();
  }

  reset({ targetLang = '', sourceLang = 'auto', cacheKey = '' } = {}) {
    this.generation++;
    for (const job of this.jobs) this.cancelJob(job);
    this.cache.clear();
    this.pending = new Set();
    this.backgroundQueue = new Set();
    this.backgroundCursor = 0;
    this.failures = new Map();
    this.cues = [];
    this.cueKeys = new WeakMap();
    this.cueIndices = new WeakMap();
    this.entries = new Map();
    this.textKeys = new Map();
    this.liveHistory = [];
    this.liveHistoryTimes = [];
    this.livePreviousText = '';
    this.liveLastAt = -Infinity;
    this.liveKey = '';
    this.liveText = '';
    this.time = 0;
    this.rate = 1;
    this.options = { targetLang, sourceLang, cacheKey };
    this.stopped = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
  }

  stop() {
    this.reset();
    this.stopped = true;
  }

  entry(text, context) {
    const subtitle = normalizeSubtitleContext(context);
    const key = JSON.stringify([text, subtitle]);
    if (!this.entries.has(key)) {
      this.entries.set(key, { text, subtitle });
      const keys = this.textKeys.get(text) || [];
      keys.push(key);
      this.textKeys.set(text, keys);
    }
    return key;
  }

  setCues(cues) {
    const hadCues = this.cues.length > 0;
    this.cues = cues;
    this.liveText = '';
    this.liveKey = '';
    this.liveHistory = [];
    this.liveHistoryTimes = [];
    this.livePreviousText = '';
    this.liveLastAt = -Infinity;
    this.cueKeys = new WeakMap();
    this.cueIndices = new WeakMap();
    cues.forEach((cue, index) => this.cueIndices.set(cue, index));
    const start = this.backgroundStartIndex();
    if (!hadCues) this.backgroundCursor = start;
    else if (this.backgroundCursor < start) this.backgroundCursor = start;
    this.pump();
  }

  backgroundStartIndex() {
    if (!this.cues.length) return 0;
    const end = this.time + this.lookAhead * Math.min(4, this.rate);
    return cueUpperBound(this.cues, end);
  }

  ensureBackgroundQueue() {
    if (this.liveText || !this.cues.length) return;
    const start = this.backgroundStartIndex();
    if (this.backgroundCursor < start) this.backgroundCursor = start;
    while (this.backgroundQueue.size < this.backgroundLimit && this.backgroundCursor < this.cues.length) {
      const key = this.keyForCue(this.cues[this.backgroundCursor++]);
      if (!key || this.cache.has(key) || this.pending.has(key)) continue;
      this.backgroundQueue.add(key);
    }
  }

  backgroundBatchLimit() {
    // Faster responses can safely amortize request overhead; slow responses
    // stay bounded so near captions regain a lane promptly.
    const latency = Math.max(250, Number(this.latencyMs) || 1500);
    const scale = Math.max(2, Math.min(4, 2400 / latency));
    return Math.max(this.batchSize, Math.min(this.backgroundBatchMax, Math.round(this.batchSize * scale)));
  }

  keyForCue(cue) {
    if (!cue) return undefined;
    const known = this.cueKeys.get(cue);
    if (known && this.entries.has(known)) return known;
    const cues = this.cues;
    const i = this.cueIndices.get(cue);
    if (i == null) return undefined;
    const before = [];
    const after = [];
    // Only build context for the playback window, never the entire video.
    for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
      if (cues[j + 1].start - cues[j].end > 8 || cue.start - cues[j].end > 20) break;
      before.unshift(cues[j].text);
    }
    for (let j = i + 1; j <= Math.min(cues.length - 1, i + 2); j++) {
      if (cues[j].start - cues[j - 1].end > 8 || cues[j].start - cue.end > 20) break;
      after.push(cues[j].text);
    }
    const key = this.entry(cue.text, { before, after, sentence: sentenceContextForCue(cues, i) });
    this.cueKeys.set(cue, key);
    return key;
  }

  seek(time, playbackRate = 1) {
    this.time = Math.max(0, Number(time) || 0);
    this.rate = Math.max(0.25, Number(playbackRate) || 1);
    this.backgroundQueue.clear();
    this.backgroundCursor = this.backgroundStartIndex();
    // Backoff belongs to the text, not the playhead: a seek must never bypass it.
    this.pump({ prioritize: true });
  }

  // Normal media-clock ticks must not restart a prefetch when its cue starts.
  // Only a real discontinuity/seek may promote a pending batch into the fast lane.
  advance(time, playbackRate = 1) {
    const next = Math.max(0, Number(time) || 0);
    const jumped = next < this.time - 0.25 || next - this.time > Math.max(2, this.rate * 1.5);
    this.time = next;
    this.rate = Math.max(0.25, Number(playbackRate) || 1);
    if (jumped) {
      this.backgroundQueue.clear();
      this.backgroundCursor = this.backgroundStartIndex();
    }
    this.pump({ prioritize: jumped });
  }

  setLive(text) {
    const next = normalizeSubtitleText(text);
    const now = this.now();
    if (next !== this.liveText) {
      // Rolling words revise one slice. Only completed slices enter the speech
      // window; brief native-caption blanks retain continuity without waiting.
      if (next) {
        const previous = this.liveText || this.livePreviousText;
        if (now - this.liveLastAt > 1600) {
          this.liveHistory = [];
          this.liveHistoryTimes = [];
        } else if (previous && !next.startsWith(previous) && !previous.startsWith(next)) {
          this.liveHistory.push(previous);
          this.liveHistoryTimes.push(this.liveLastAt);
        }
        while (this.liveHistory.length > 11 || (this.liveHistoryTimes.length && now - this.liveHistoryTimes[0] > 32_000)) {
          this.liveHistory.shift();
          this.liveHistoryTimes.shift();
        }
      }
      this.liveText = next;
      this.liveKey = next ? this.entry(next, { before: this.liveHistory,
        sentence: sentenceContextForLive(this.liveHistory, next) }) : '';
    }
    if (next) {
      this.livePreviousText = next;
      this.liveLastAt = now;
    }
    this.pump();
  }

  get(text, cue) {
    const keys = this.textKeys.get(text) || [];
    const key = cue ? this.keyForCue(cue) : this.liveText === text ? this.liveKey :
      this.keyForCue(activeCuesAt(this.cues, this.time).find((item) => item.text === text)) || keys[0];
    return this.cache.get(key) || '';
  }

  /** 已连续失败的次数（按上下文缓存键统计）；失败详情由后台写入设置中的错误日志。 */
  failureCount(text, cue) {
    const keys = this.textKeys.get(text) || [];
    const key = cue ? this.keyForCue(cue) : this.liveText === text ? this.liveKey :
      this.keyForCue(activeCuesAt(this.cues, this.time).find((item) => item.text === text)) || keys[0];
    return Number(this.failures.get(key)?.attempts) || 0;
  }

  candidates() {
    if (this.liveText) return [this.liveKey];
    const end = this.time + this.lookAhead * Math.min(4, this.rate);
    const first = cueUpperBound(this.cues, this.time);
    const result = activeCuesAt(this.cues, this.time).map((cue) => this.keyForCue(cue));
    for (let i = first; i < this.cues.length && this.cues[i].start <= end; i++) result.push(this.keyForCue(this.cues[i]));
    return [...new Set(result)];
  }

  stats() {
    const texts = this.candidates();
    const ready = texts.filter((text) => this.cache.has(text)).length;
    return { ready, total: texts.length, active: this.jobs.size,
      cached: this.cache.size, failed: texts.some((text) => this.failures.has(text)) };
  }

  cancelJob(job) {
    job.settled = true;
    clearTimeout(job.timer);
    this.jobs.delete(job);
    for (const text of job.texts) this.pending.delete(text);
    job.controller.abort();
  }

  pump({ prioritize = false } = {}) {
    if (this.stopped || typeof this.translate !== 'function') return;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    const generation = this.generation;
    const visibleCandidates = this.candidates();
    this.ensureBackgroundQueue();
    const backgroundCandidates = this.liveText ? [] : [...this.backgroundQueue];
    const candidates = [...new Set([...visibleCandidates, ...backgroundCandidates])];
    const urgent = new Set(this.liveText ? [this.liveKey] : activeCuesAt(this.cues, this.time).map((cue) => this.keyForCue(cue)));
    // Small near-deadline batches return early; larger distant batches keep
    // throughput high. Increase the near zone when the provider slows down.
    const nearEnd = this.time + Math.max(8, this.latencyMs / 500) * Math.min(4, this.rate);
    const near = new Set(urgent);
    for (let i = cueUpperBound(this.cues, this.time); i < this.cues.length && this.cues[i].start <= nearEnd; i++) {
      near.add(this.keyForCue(this.cues[i]));
    }
    const windowTexts = new Set(candidates);
    for (const job of this.jobs) {
      // Keep useful in-flight prefetch through ordinary cue boundaries. Restarting
      // it at every start time can starve all short cues on a slow connection.
      if (!job.texts.some((text) => windowTexts.has(text)) ||
          (job.immediate && !job.texts.some((text) => urgent.has(text))) ||
          (job.background && job.texts.some((text) => near.has(text))) ||
          (prioritize && !job.immediate && job.texts.some((text) => urgent.has(text)))) {
        this.cancelJob(job);
      }
    }
    // A seek into an uncached stretch must translate the new playhead now, not
    // after every lane drains the old window. When no in-flight job covers the
    // near zone, reclaim the farthest lane only: the request is idempotent
    // (a second seeked event finds near work already in flight) and the dropped
    // cue stays queued for resumption by the background frontier.
    if (prioritize && this.jobs.size >= this.concurrency &&
        ![...this.jobs].some((job) => job.texts.some((text) => near.has(text)))) {
      const farthest = [...this.jobs].filter((job) => !job.texts.some((text) => near.has(text))).at(-1);
      if (farthest) this.cancelJob(farthest);
    }
    if (this.entries.size > this.cacheLimit + windowTexts.size) {
      for (const [key, entry] of this.entries) {
        if (windowTexts.has(key) || this.pending.has(key) || this.cache.has(key)) continue;
        this.entries.delete(key);
        this.failures.delete(key);
        const keys = this.textKeys.get(entry.text)?.filter((value) => value !== key) || [];
        if (keys.length) this.textKeys.set(entry.text, keys);
        else this.textKeys.delete(entry.text);
      }
    }
    let waitUntil = Infinity;
    const canWait = (text) => {
      if (this.cache.has(text) || this.pending.has(text)) return false;
      const failure = this.failures.get(text);
      if (failure && failure.at > this.now()) {
        waitUntil = Math.min(waitUntil, failure.at);
        return false;
      }
      return true;
    };
    const visibleWaiting = visibleCandidates.filter(canWait);
    const backgroundWaiting = backgroundCandidates.filter(canWait);
    const backgroundSlots = this.concurrency > 1 ? this.concurrency - 1 : 1;
    if (visibleWaiting.some((text) => near.has(text))) {
      const backgroundJobs = [...this.jobs].filter((job) => job.background);
      if (backgroundJobs.length && this.jobs.size >= backgroundSlots) {
        // Jobs are created in timeline order, so the newest background job is
        // the farthest one. Its keys remain in backgroundQueue for resumption.
        this.cancelJob(backgroundJobs[backgroundJobs.length - 1]);
      }
    }
    while ((visibleWaiting.length || backgroundWaiting.length) && this.jobs.size < this.concurrency) {
      let source = visibleWaiting;
      let background = false;
      const reserve = Math.max(1, this.concurrency - 1);
      if (visibleWaiting.length && (this.jobs.size < reserve || near.has(visibleWaiting[0]) || urgent.has(visibleWaiting[0]))) {
        source = visibleWaiting;
      } else if (backgroundWaiting.length) {
        if (this.jobs.size >= backgroundSlots) break;
        source = backgroundWaiting;
        background = true;
      } else if (visibleWaiting.length) {
        break;
      }
      if (!source.length) break;
      const immediate = urgent.has(source[0]);
      const limit = immediate ? 1 : background ? this.backgroundBatchLimit() :
        near.has(source[0]) ? this.nearBatchSize : this.batchSize;
      // Never bundle an active overlapping line with a distant future cue.
      let count = 1;
      while (count < limit && count < source.length && !urgent.has(source[count])) count++;
      const texts = source.splice(0, count);
      texts.forEach((text) => this.pending.add(text));
      const job = { texts, generation, immediate, background, started: this.now(), controller: new AbortController(), timer: 0, settled: false };
      this.jobs.add(job);
      const finish = (values) => {
        if (job.settled) return;
        job.settled = true;
        clearTimeout(job.timer);
        if (generation !== this.generation || this.stopped) return;
        this.jobs.delete(job);
        if (job.background) for (const text of texts) this.backgroundQueue.delete(text);
        const validBatch = Array.isArray(values) && values.length === texts.length;
        if (validBatch && values.some((value) => typeof value === 'string' && value.trim())) {
          this.latencyMs = this.latencyMs * 0.7 + Math.max(0, this.now() - job.started) * 0.3;
        }
        texts.forEach((text, index) => {
          this.pending.delete(text);
          const value = validBatch && typeof values[index] === 'string' ? values[index].trim() : '';
          if (value) {
            this.cache.delete(text);
            this.cache.set(text, value);
            this.failures.delete(text);
          } else {
            const attempts = (this.failures.get(text)?.attempts || 0) + 1;
            this.failures.set(text, { attempts, at: this.now() + Math.min(30_000, 1500 * 2 ** Math.min(attempts - 1, 5)) });
          }
        });
        // Current captions are newest in the cache; older off-screen entries go first.
        for (const text of this.candidates()) {
          const value = this.cache.get(text);
          if (value) { this.cache.delete(text); this.cache.set(text, value); }
        }
        const pinned = new Set(this.candidates());
        for (const text of this.cache.keys()) {
          if (this.cache.size <= this.cacheLimit) break;
          if (!pinned.has(text)) this.cache.delete(text);
        }
        this.onUpdate();
        this.pump();
      };
      job.timer = setTimeout(() => {
        job.controller.abort();
        finish(null);
      }, this.timeoutMs);
      const entries = texts.map((key) => this.entries.get(key));
      const options = { ...this.options, subtitleContext: entries.map((entry) => ({
        before: [...entry.subtitle.before], after: [...entry.subtitle.after],
        ...(entry.subtitle.sentence ? { sentence: { ...entry.subtitle.sentence,
          segments: [...entry.subtitle.sentence.segments] } } : {}),
      })), signal: job.controller.signal };
      Promise.resolve().then(() => {
        if (job.settled || generation !== this.generation || this.stopped) return null;
        return this.translate(entries.map((entry) => entry.text), options);
      }).then(finish, () => finish(null));
    }
    if (Number.isFinite(waitUntil)) {
      this.retryTimer = setTimeout(() => this.pump(), Math.max(20, waitUntil - this.now()));
    }
  }
}
