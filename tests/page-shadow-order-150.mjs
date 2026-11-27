import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { collectUnits, pageRoots } from '../src/content/dom-walker.js';

// Exercise the actual collector with only its DOM boundary mocked. Shadow text
// deliberately does not contribute to its host's light-DOM innerText.
class ElementFixture {
  constructor(tagName, text = '', children = [], attrs = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.text = text;
    this.children = children;
    this.attrs = attrs;
    this.parentElement = null;
    this.shadowRoot = null;
    this.isConnected = true;
    this.hidden = 'hidden' in attrs;
    for (const child of children) child.parentElement = this;
  }
  get innerText() { return [this.text, ...this.children.map(child => child.innerText)].join(' '); }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  getClientRects() { return [{}]; }
  matches(selector) {
    return selector.split(',').some(part => {
      const query = part.trim();
      if (query.startsWith('.')) return (this.attrs.class || '').split(/\s+/).includes(query.slice(1));
      const attr = query.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      return attr ? this.hasAttribute(attr[1]) && (attr[2] === undefined || this.attrs[attr[1]] === attr[2])
        : query.toUpperCase() === this.tagName;
    });
  }
}

const el = (tag, text = '', children = [], attrs = {}) => new ElementFixture(tag, text, children, attrs);
const p = text => el('p', text);
function shadow(children, { tag = 'section', light = [], attrs = {} } = {}) {
  const host = el(tag, '', light, attrs);
  host.shadowRoot = { nodeType: 11, host, children };
  return host;
}
const texts = units => units.map(unit => unit.text);
let originalComputedStyle;
before(() => {
  originalComputedStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  globalThis.getComputedStyle = node => ({
    display: node.display || (node.hidden ? 'none' : node.tagName === 'SPAN' ? 'inline' : 'block'),
    visibility: node.visibility || 'visible',
  });
});
after(() => {
  if (originalComputedStyle) Object.defineProperty(globalThis, 'getComputedStyle', originalComputedStyle);
  else delete globalThis.getComputedStyle;
});

test('an upper shadow paragraph precedes a lower light-DOM paragraph', () => {
  const upper = shadow([p('upper shadow')]);
  const root = el('body', '', [upper, p('lower light')]);
  const roots = [];
  const units = collectUnits(root, { onShadowRoot: scope => roots.push(scope) });
  assert.deepEqual(texts(units), ['upper shadow', 'lower light']);
  assert.deepEqual(roots, [upper.shadowRoot]);
  assert.deepEqual(pageRoots(root), [root, upper.shadowRoot]);
  assert.ok(units.every(unit => unit.el !== upper));
});

test('nested and sibling open shadows expand at their hosts in document order', () => {
  const nested = shadow([p('nested shadow')], { tag: 'span' });
  const first = shadow([p('first shadow before'), nested, p('first shadow after')]);
  const second = shadow([p('second shadow')]);
  const root = el('body', '', [p('light before'), first, second, p('light after')]);
  const roots = [];
  const units = collectUnits(root, { onShadowRoot: scope => roots.push(scope) });
  assert.deepEqual(texts(units), [
    'light before', 'first shadow before', 'nested shadow',
    'first shadow after', 'second shadow', 'light after',
  ]);
  assert.deepEqual(roots, [first.shadowRoot, nested.shadowRoot, second.shadowRoot]);
  assert.equal(new Set(units.map(unit => unit.el)).size, units.length);
});

test('shadow hosts retain eligible light children without collecting any unit twice', () => {
  const host = shadow([p('shadow')], { light: [p('host light')] });
  const root = el('body', '', [host, p('after host')]);
  const units = collectUnits(root);
  assert.deepEqual(texts(units), ['shadow', 'host light', 'after host']);
  for (const unit of units) unit.el.attrs['data-qy-unit'] = 'already-collected';
  assert.deepEqual(collectUnits(root), []);
});

test('an excluded shadow host excludes both its light and shadow paragraphs', () => {
  const host = shadow([p('excluded shadow paragraph')], {
    light: [p('excluded light paragraph')],
    attrs: { 'data-excluded': '' },
  });
  const root = el('body', '', [host, p('accepted sibling')]);
  const roots = [];
  const units = collectUnits(root, {
    excludeSelector: '[data-excluded]',
    onShadowRoot: scope => roots.push(scope),
  });
  assert.deepEqual(texts(units), ['accepted sibling']);
  assert.deepEqual(roots, []);
});

test('an invisible shadow host excludes both its light and shadow paragraphs', () => {
  for (const state of [{ hidden: true }, { display: 'none' }, { visibility: 'hidden' }, { isConnected: false }]) {
    const host = shadow([p('invisible shadow paragraph')], { light: [p('invisible light paragraph')] });
    Object.assign(host, state);
    const root = el('body', '', [host, p('accepted sibling')]);
    const roots = [];
    const units = collectUnits(root, { onShadowRoot: scope => roots.push(scope) });
    assert.deepEqual(texts(units), ['accepted sibling'], JSON.stringify(state));
    assert.deepEqual(roots, []);
  }
});

test('excluded, hidden, extension UI and skipped-tag shadows stay excluded', () => {
  const visible = shadow([
    p('accepted shadow'),
    el('p', 'already collected', [], { 'data-qy-unit': 'existing' }),
    el('p', 'hidden paragraph', [], { hidden: '' }),
    p('predicate rejected'),
  ]);
  const root = el('body', '', [
    shadow([p('translate no')], { attrs: { translate: 'no' } }),
    shadow([p('site excluded')], { attrs: { class: 'site-excluded' } }),
    shadow([p('hidden shadow')], { attrs: { hidden: '' } }),
    shadow([p('extension UI')], { attrs: { 'data-qy-ui': '' } }),
    shadow([p('script shadow')], { tag: 'script' }),
    visible,
    p('accepted light'),
  ]);
  const roots = [];
  const units = collectUnits(root, {
    excludeSelector: '.site-excluded',
    onShadowRoot: scope => roots.push(scope),
    predicate: (_element, text) => text !== 'predicate rejected',
  });
  assert.deepEqual(texts(units), ['accepted shadow', 'accepted light']);
  assert.deepEqual(roots, [visible.shadowRoot]);
});

test('previously translated subtrees preserve the existing shadow exclusion semantics', () => {
  const host = shadow([p('already covered shadow')], { tag: 'span' });
  const translated = el('div', '', [host], { 'data-qy-unit': 'old-light-unit' });
  const root = el('body', '', [translated, p('lower light')]);
  const roots = [];
  assert.deepEqual(texts(collectUnits(root, { onShadowRoot: scope => roots.push(scope) })), ['lower light']);
  assert.deepEqual(roots, []);
});

test('a shadow root can itself be the collection root without duplicate nested units', () => {
  const nested = shadow([p('nested')]);
  const host = shadow([p('before'), nested, p('after')]);
  const roots = [];
  const units = collectUnits(host.shadowRoot, { onShadowRoot: scope => roots.push(scope) });
  assert.deepEqual(texts(units), ['before', 'nested', 'after']);
  assert.deepEqual(roots, [host.shadowRoot, nested.shadowRoot]);
});
