/** Small, source-only subtitle neighborhoods; never wait for future live cues. */
function sourceText(value) {
  return String(value ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

/** Keep a continuous window around focus, choosing the nearest neighbors on both sides. */
function normalizeSentence(value) {
  if (!value || !Array.isArray(value.segments) || !Number.isInteger(value.focus) ||
      value.focus < 0 || value.focus >= value.segments.length ||
      !Array.from(value.segments).every((text) => typeof text === 'string')) return undefined;
  const segments = value.segments.map(sourceText);
  // Dropping empty fragments would change the meaning of focus and window continuity.
  if (segments.some((text) => !text)) return undefined;

  const focus = value.focus;
  const selected = [segments[focus].slice(0, 400)];
  let remaining = 1600 - selected[0].length;
  let left = focus;
  let right = focus;
  let beforeCount = 0;
  let afterCount = 0;
  let startOpen = value.startOpen === true;
  let endOpen = value.endOpen === true || selected[0].length < segments[focus].length;
  while (selected.length < 12 && remaining > 0 && (left > 0 || right < segments.length - 1)) {
    const previous = left > 0 && (right === segments.length - 1 || beforeCount <= afterCount);
    const index = previous ? --left : ++right;
    const text = segments[index];
    const length = Math.min(400, remaining);
    const clipped = previous ? text.slice(-length) : text.slice(0, length);
    if (previous) {
      selected.unshift(clipped);
      beforeCount++;
      startOpen ||= clipped.length < text.length;
    } else {
      selected.push(clipped);
      afterCount++;
      endOpen ||= clipped.length < text.length;
    }
    remaining -= clipped.length;
  }
  return {
    segments: selected,
    focus: beforeCount,
    startOpen: startOpen || left > 0,
    endOpen: endOpen || right < segments.length - 1,
  };
}

export function normalizeSubtitleContext(value) {
  const side = (items, previous) => {
    if (!Array.isArray(items)) return [];
    const selected = previous ? items.slice(-2) : items.slice(0, 2);
    let remaining = 480;
    const result = [];
    for (const item of previous ? [...selected].reverse() : selected) {
      const text = sourceText(item);
      if (!text || !remaining) continue;
      const clipped = previous ? text.slice(-Math.min(320, remaining)) : text.slice(0, Math.min(320, remaining));
      remaining -= clipped.length;
      result.push(clipped);
    }
    return previous ? result.reverse() : result;
  };
  const context = { before: side(value?.before, true), after: side(value?.after, false) };
  const sentence = normalizeSentence(value?.sentence);
  if (sentence) context.sentence = sentence;
  return context;
}
