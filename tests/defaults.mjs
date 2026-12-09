/** 1.4.9 默认配置与实际供应商请求回归。 */
import assert from 'node:assert/strict';
import { DEFAULT_MAX_TOKENS, DEFAULT_SETTINGS, PROVIDER_PRESETS } from '../src/common/constants.js';
import { defaultConfig, normalizeConfig, normalizeProvider, providerFromPreset } from '../src/common/storage.js';
import { chat } from '../src/background/providers.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`✓ ${name}`);
}

await test('新配置默认朴素主题和81920 tokens', () => {
  const config = defaultConfig();
  assert.equal(DEFAULT_SETTINGS.theme, 'plain');
  assert.equal(config.settings.theme, 'plain');
  assert.equal(DEFAULT_MAX_TOKENS, 81920);
  assert.ok(config.providers.length);
  assert.ok(config.providers.every((provider) => provider.maxTokens === 81920));
});
await test('所有供应商预设默认81920 tokens', () => {
  for (const preset of PROVIDER_PRESETS) {
    assert.equal(providerFromPreset(preset.id).maxTokens, 81920, preset.id);
  }
});
await test('缺失或无效的maxTokens补默认值，0 保留为不设置', () => {
  for (const maxTokens of [undefined, null, -1, Number.NaN, '81920']) {
    assert.equal(normalizeProvider({ maxTokens }).maxTokens, 81920);
  }
  assert.equal(normalizeProvider({ maxTokens: 0 }).maxTokens, 0);
  assert.equal(normalizeConfig({ settings: {} }).settings.theme, 'plain');
});
await test('81920保存往返不被旧32000上限截断', () => {
  const provider = normalizeProvider({ id: 'custom', maxTokens: 81920 });
  const config = normalizeConfig(JSON.parse(JSON.stringify({ providers: [provider] })));
  assert.equal(config.providers[0].maxTokens, 81920);
});
await test('已有主题和自定义tokens保持原值', () => {
  for (const maxTokens of [512, 4096, 16384, 32000, 65536]) {
    const config = normalizeConfig({ settings: { theme: 'dashed' }, providers: [{ id: 'custom', maxTokens }] });
    assert.equal(config.settings.theme, 'dashed');
    assert.equal(config.providers[0].maxTokens, maxTokens);
  }
});

await test('新安装、缺失和无效并发默认5，已有有效并发保持', () => {
  assert.equal(DEFAULT_SETTINGS.concurrency, 5);
  assert.equal(defaultConfig().settings.concurrency, 5);
  for (const concurrency of [undefined, null, 0, '', 'invalid']) {
    assert.equal(normalizeConfig({ settings: { concurrency } }).settings.concurrency, 5);
  }
  for (const concurrency of [1, 2, 3, 4, 5, 6, 7, 8]) {
    assert.equal(normalizeConfig({ settings: { concurrency } }).settings.concurrency, concurrency);
  }
});
await test('新供应商预设最多一个默认模型且选中唯一模型', () => {
  for (const preset of PROVIDER_PRESETS) {
    assert.ok(preset.models.length <= 1, preset.id);
    const provider = providerFromPreset(preset.id);
    assert.equal(provider.models.length, preset.models.length, preset.id);
    assert.equal(provider.defaultModel, preset.models[0] || '', preset.id);
  }
  for (const provider of defaultConfig().providers) assert.ok(provider.models.length <= 1);
});
await test('升级保留已保存、获取和手工添加的模型列表及选择', () => {
  const models = [
    { id: 'saved-fast', name: 'Saved Fast', enabled: true },
    { id: 'manual-private', name: 'Private', enabled: false },
    { id: 'fetched-new', name: 'Fetched', enabled: true },
  ];
  const provider = normalizeProvider({ id: 'saved', presetId: 'openai', models, defaultModel: 'fetched-new' });
  assert.deepEqual(provider.models, models);
  assert.equal(provider.defaultModel, 'fetched-new');
  const config = normalizeConfig({ providers: [provider], settings: { providerId: 'saved', model: 'fetched-new', concurrency: 2 } });
  assert.deepEqual(config.providers[0].models, models);
  assert.equal(config.providers[0].defaultModel, 'fetched-new');
  assert.equal(config.settings.concurrency, 2);
});

const originalFetch = globalThis.fetch;
try {
  for (const kind of ['openai', 'anthropic', 'gemini']) {
    for (const configured of [undefined, 0, 4096, 81920]) {
      await test(`${kind}请求使用${configured === 0 ? '省略 max_tokens' : (configured ?? '默认81920') + ' tokens'}`, async () => {
        let payload;
        globalThis.fetch = async (_url, init) => {
          payload = JSON.parse(init.body);
          const body = kind === 'openai'
            ? { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }
            : kind === 'anthropic'
              ? { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }
              : { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] };
          return new Response(JSON.stringify(body), { status: 200 });
        };
        const result = await chat({
          provider: { kind, name: 'test', baseUrl: 'https://example.com/v1', apiKey: 'test', maxTokens: configured },
          model: 'fixture', messages: { system: 'translate', user: 'hello' },
        });
        assert.equal(result.text, 'ok');
        if (configured === 0) {
          assert.equal('max_tokens' in payload, false);
          assert.equal('max_completion_tokens' in payload, false);
          if (kind === 'gemini') assert.equal('maxOutputTokens' in payload.generationConfig, false);
        } else {
          assert.equal(kind === 'gemini' ? payload.generationConfig.maxOutputTokens : payload.max_tokens, configured ?? 81920);
        }
      });
    }
  }
} finally {
  globalThis.fetch = originalFetch;
}
console.log(`\n${passed} passed, 0 failed`);
