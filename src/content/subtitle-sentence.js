/** Bounded continuous-speech windows. The model determines semantic sentence
 * boundaries inside these windows; time slices are never merged for playback. */
const MAX_SEGMENTS = 12;
const MAX_CHARS = 1600;
const MAX_SEGMENT_CHARS = 400;
const MAX_SPAN = 32;
const MAX_GAP = 1.6;

const clean = (text) => String(text ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

export function endsSubtitleSentence(value) {
  const text = clean(value).replace(/[”’"'」』）)\]]+$/u, '');
  if (/[!?。！？]$/u.test(text)) return true;
  if (!/\.$/.test(text) || /(?:\.{2,}|…)\.?$/u.test(text)) return false;
  // ASR punctuation may put a title, initial or abbreviation at a cue edge.
  if (/(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|no)|\b[ap]\.m|\be\.g|\bi\.e)\.$/iu.test(text)) return false;
  if (/(?:\b[A-Za-z]\.){1,}$/u.test(text)) return false;
  return true;
}

function speakerStart(text) {
  return /^(?:>>|[-–—]\s|[\p{L}][\p{L}\d _-]{0,24}:\s)/u.test(clean(text));
}

function textBoundary(left, right) {
  // A decimal can itself straddle an ASR cut: "value was 3." / "14 ...".
  const decimalContinuation = /\d\.$/u.test(clean(left)) && /^\d/u.test(clean(right));
  return (!decimalContinuation && endsSubtitleSentence(left)) || speakerStart(right);
}

function boundary(left, right) {
  return textBoundary(left.text, right.text) || right.start - left.end > MAX_GAP || right.start < left.end - 0.25;
}

function makeWindow(texts, focus, startOpen, endOpen) {
  const source = texts.map(clean);
  const segments = source.map((text) => text.slice(0, MAX_SEGMENT_CHARS));
  let first = focus;
  let last = focus;
  let length = segments[focus].length;
  // Grow from the focus in both directions; a distant neighbor can never
  // displace the current slice or consume the whole context budget.
  while (last - first + 1 < MAX_SEGMENTS) {
    const choices = [];
    if (first > 0) choices.push(first - 1);
    if (last + 1 < segments.length) choices.push(last + 1);
    choices.sort((a, b) => Math.abs(a - focus) - Math.abs(b - focus) || a - b);
    const next = choices.find((index) => length + segments[index].length <= MAX_CHARS);
    if (next == null) break;
    length += segments[next].length;
    if (next < first) first = next;
    else last = next;
  }
  return { segments: segments.slice(first, last + 1), focus: focus - first,
    startOpen: startOpen || first > 0 || source.slice(first, focus).some((text) => text.length > MAX_SEGMENT_CHARS),
    endOpen: endOpen || last < segments.length - 1 || source.slice(focus, last + 1).some((text) => text.length > MAX_SEGMENT_CHARS) };
}

export function sentenceContextForCue(cues, index) {
  const current = cues?.[index];
  if (!current) return undefined;
  let first = index;
  let last = index;
  while (first > 0 && index - first < MAX_SEGMENTS - 1 &&
      !boundary(cues[first - 1], cues[first]) && current.end - cues[first - 1].start <= MAX_SPAN) first--;
  while (last + 1 < cues.length && last - index < MAX_SEGMENTS - 1 &&
      !boundary(cues[last], cues[last + 1]) && cues[last + 1].end - current.start <= MAX_SPAN) last++;
  // Keep both directions available in a long unpunctuated ASR run. Short
  // complete sentences retain the exact same window for every member cue.
  while (first < last && (last - first + 1 > MAX_SEGMENTS || cues[last].end - cues[first].start > MAX_SPAN)) {
    if (first === index) last--;
    else if (last === index) first++;
    else if (index - first >= last - index) first++;
    else last--;
  }
  return makeWindow(cues.slice(first, last + 1).map((cue) => cue.text), index - first,
    first > 0 && !boundary(cues[first - 1], cues[first]),
    last + 1 < cues.length ? !boundary(cues[last], cues[last + 1]) : !endsSubtitleSentence(cues[last].text));
}

export function sentenceContextForLive(history, current) {
  const previous = Array.isArray(history) ? history.slice(-(MAX_SEGMENTS - 1)) : [];
  const texts = [...previous, clean(current)];
  let first = texts.length - 1;
  while (first > 0 && !textBoundary(texts[first - 1], texts[first])) first--;
  return makeWindow(texts.slice(first), texts.length - first - 1,
    first === 0 && previous.length === MAX_SEGMENTS - 1,
    !endsSubtitleSentence(current));
}
