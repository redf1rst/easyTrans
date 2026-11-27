/** Offline request/response regression tests; never sends a real provider request. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { chat, listModels, ProviderError, testProvider } from '../src/background/providers.js';
import { DEFAULT_MAX_TOKENS } from '../src/common/constants.js';

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => {
  globalThis.fetch = async () => { throw new Error('Unexpected fetch: tests must install an offline mock'); };
});

const messages = Object.freeze({ system: 'Translate only.', user: 'Hello' });
const openai = Object.freeze({
  kind: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'offline-test-key',
  temperature: 0.2, maxTokens: 81920,
});
const openAiResponse = {
  choices: [{ message: { content: '你好' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 11, completion_tokens: 7 },
};

function jsonResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(value) };
}

async function capture(provider = openai, model = 'gpt-6-luna', options = {}, response = openAiResponse) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, ...init, body: JSON.parse(init.body) });
    return jsonResponse(response);
  };
  const result = await chat({ provider, model, messages, ...options });
  assert.equal(calls.length, 1, 'one request with no retry');
  return { ...calls[0], result };
}

function legacyBody(model, max = 81920, temperature = 0.2) {
  return {
    model, messages: [{ role: 'system', content: messages.system }, { role: 'user', content: messages.user }],
    temperature, max_tokens: max, stream: false,
  };
}

test('OpenAI Luna uses max_completion_tokens, disables reasoning and omits temperature', async () => {
  const request = await capture();
  assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
  assert.deepEqual(request.body, {
    model: 'gpt-6-luna', messages: legacyBody('gpt-6-luna').messages,
    max_completion_tokens: 81920, reasoning_effort: 'none', stream: false,
  });
  assert.equal(request.headers.Authorization, 'Bearer offline-test-key');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.cache, 'no-store');
  assert.deepEqual(request.result, { text: '你好', usage: { input: 11, output: 7 }, truncated: false });
});

test('Luna clamps only request tokens and leaves stored defaults and provider untouched', async () => {
  const provider = Object.freeze({ ...openai, maxTokens: 900000 });
  assert.equal((await capture(provider)).body.max_completion_tokens, 128000);
  assert.equal(provider.maxTokens, 900000);
  assert.equal(DEFAULT_MAX_TOKENS, 81920);
  assert.equal(openai.maxTokens, 81920);
  for (const [requested, expected] of [[128000, 128000], [128001, 128000], [512, 512], [1, 256], [512.9, 512]]) {
    assert.equal((await capture(provider, 'gpt-6-luna', { maxTokens: requested })).body.max_completion_tokens, expected);
  }
});

test('ordinary and previously saved official OpenAI models retain the original payload', async () => {
  for (const model of ['gpt-4o-mini', 'gpt-4.1-mini', 'o4-mini', 'gpt-5-mini', 'gpt-6-sol', 'gpt-6-luna-custom']) {
    assert.deepEqual((await capture(openai, model, { maxTokens: 200000, temperature: 0.4 })).body, legacyBody(model, 200000, 0.4));
  }
});

test('official origin matching is strict and never applies Luna rules to same-name proxies', async () => {
  for (const baseUrl of [
    'https://proxy.example/v1', 'http://localhost:11434/v1', 'http://api.openai.com/v1',
    'https://api.openai.com.evil.example/v1', 'https://api.openai.com:8443/v1',
    'https://api.openai.com/custom/v1', 'https://api.openai.com/v1?route=custom',
    'https://api.openai.com/v1#custom', 'https://user:pass@api.openai.com/v1',
  ]) {
    const { body } = await capture({ ...openai, baseUrl }, 'gpt-6-luna', { maxTokens: 200000 });
    assert.deepEqual(body, legacyBody('gpt-6-luna', 200000), baseUrl);
  }
  assert.deepEqual((await capture({ ...openai, kind: 'custom' })).body, legacyBody('gpt-6-luna'));
  assert.equal((await capture({ ...openai, baseUrl: 'https://API.OPENAI.COM:443/v1/' })).body.reasoning_effort, 'none');
});

const fastCompatibleCases = [
  { host: 'api.deepseek.com', path: '/v1', model: 'deepseek-flash', limit: 384000, params: { thinking: { type: 'disabled' } }, oldModels: ['deepseek-chat', 'deepseek-reasoner'] },
  { host: 'dashscope.aliyuncs.com', path: '/compatible-mode/v1', model: 'qwen3.8-flash', limit: 131072, params: { enable_thinking: false }, oldModels: ['qwen-turbo', 'qwen-plus', 'qwen3.7-flash'] },
  { host: 'open.bigmodel.cn', path: '/api/paas/v4', model: 'glm-4.7-flashx', limit: 128000, params: { thinking: { type: 'disabled' } }, oldModels: ['glm-4-flash', 'glm-4.7', 'glm-5.3-flashx'] },
  { host: 'api.moonshot.cn', path: '/v1', model: 'kimi-k3.1-pro-highspeed', limit: 1048576, completionTokens: true, omitTemperature: true, params: { reasoning_effort: 'low' }, oldModels: ['moonshot-v1-8k', 'kimi-k2.6', 'kimi-k3.1-pro'] },
  { host: 'api.siliconflow.cn', path: '/v1', model: 'Qwen/Qwen3.6-35B-A3B', limit: 8192, params: { enable_thinking: false }, oldModels: ['Qwen/Qwen3-8B', 'deepseek-ai/DeepSeek-V3'] },
  { host: 'ark.cn-beijing.volces.com', path: '/api/v3', model: 'doubao-seed-2-1-turbo-260628', limit: 8192, params: { thinking: { type: 'disabled' } }, oldModels: ['doubao-seed-1-6-250615', 'doubao-1-5-lite-32k-250115'] },
  { host: 'openrouter.ai', path: '/api/v1', model: 'openai/gpt-6-luna', limit: 128000, omitTemperature: true, params: { reasoning: { effort: 'none' } }, oldModels: ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-4.5', 'gpt-6-luna'] },
  { host: 'api.groq.com', path: '/openai/v1', model: 'llama-3.1-8b-instant', limit: 131072, params: {}, oldModels: ['llama-3.3-70b-versatile', 'qwen/qwen3-32b'] },
];

for (const fixture of fastCompatibleCases) {
  const { host, path, model, limit, params, oldModels } = fixture;
  test(`${model}: official payload, exact token ceiling and unchanged saved settings`, async () => {
    const provider = Object.freeze({ ...openai, baseUrl: `https://${host}${path}` });
    for (const [requested, expected] of [[undefined, Math.min(81920, limit)], [512, 512], [limit, limit], [limit + 1, limit], [900000, Math.min(900000, limit)]]) {
      const options = requested === undefined ? {} : { maxTokens: requested };
      const request = await capture(provider, model, options);
      const expectedBody = { ...legacyBody(model, expected), ...params };
      if (fixture.completionTokens) {
        delete expectedBody.max_tokens;
        expectedBody.max_completion_tokens = expected;
      }
      if (fixture.omitTemperature) delete expectedBody.temperature;
      assert.deepEqual(request.body, expectedBody);
      assert.equal(request.url, `https://${host}${path}/chat/completions`);
    }
    assert.equal(provider.maxTokens, 81920);
    assert.equal(DEFAULT_MAX_TOKENS, 81920);
  });
  test(`${model}: old IDs and same-name custom/proxy endpoints keep original payloads`, async () => {
    for (const id of [...oldModels, `${model}-custom`]) {
      assert.deepEqual((await capture({ ...openai, baseUrl: `https://${host}${path}` }, id, { maxTokens: 900000 })).body, legacyBody(id, 900000));
    }
    for (const baseUrl of [`https://proxy.example${path}`, `https://${host}.evil.example${path}`, `https://${host}/custom${path}`, `http://${host}${path}`, `https://${host}:8443${path}`]) {
      assert.deepEqual((await capture({ ...openai, baseUrl }, model, { maxTokens: 900000 })).body, legacyBody(model, 900000));
    }
  });
}

test('local defaults keep OpenAI-compatible payloads and optional API keys', async () => {
  for (const [baseUrl, model] of [
    ['http://localhost:11434/v1', 'qwen3.5:0.8b'],
    ['http://127.0.0.1:11434/v1', 'qwen3.5:0.8b'],
    ['http://localhost:1234/v1', 'local-model'],
  ]) {
    const request = await capture({ ...openai, baseUrl, apiKey: '' }, model, { maxTokens: 900000 });
    assert.deepEqual(request.body, legacyBody(model, 900000));
    assert.equal('Authorization' in request.headers, false);
  }
});

test('Kimi K3 keeps reasoning separate from the translated answer on its official endpoint', async () => {
  const provider = { ...openai, baseUrl: 'https://api.moonshot.cn/v1' };
  const model = 'kimi-k3.1-pro-highspeed';
  const response = { choices: [{ message: { content: '', reasoning_content: 'private reasoning' }, finish_reason: 'length' }] };
  await assert.rejects(capture(provider, model, {}, response), { code: 'empty_response' });
  response.choices[0].message.content = '你好';
  assert.equal((await capture(provider, model, {}, response)).result.text, '你好');
  response.choices[0].message.content = '';
  assert.equal((await capture({ ...provider, baseUrl: 'https://proxy.example/v1' }, model, {}, response)).result.text, 'private reasoning');
});

test('DeepSeek also recognizes its official versionless API root', async () => {
  assert.deepEqual((await capture({ ...openai, baseUrl: 'https://api.deepseek.com/' }, 'deepseek-flash')).body.thinking, { type: 'disabled' });
});

test('Gemini Flash Lite clamps outbound output only and requests minimal supported thinking', async () => {
  const provider = Object.freeze({ ...openai, kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' });
  const response = { candidates: [{ content: { parts: [{ thought: true, text: 'private reasoning' }, { text: '你好' }] } }] };
  for (const [requested, expected] of [[undefined, 65536], [512, 512], [65536, 65536], [65537, 65536], [900000, 65536]]) {
    const { body, result } = await capture(provider, 'gemini-3.5-flash-lite', requested === undefined ? {} : { maxTokens: requested }, response);
    assert.deepEqual(body.generationConfig, { maxOutputTokens: expected, thinkingConfig: { thinkingLevel: 'minimal' } });
    assert.equal(result.text, '你好');
  }
  assert.equal(provider.maxTokens, 81920);
  assert.equal(DEFAULT_MAX_TOKENS, 81920);
  for (const baseUrl of ['https://proxy.example/v1beta', 'https://generativelanguage.googleapis.com/custom/v1beta', 'http://generativelanguage.googleapis.com/v1beta']) {
    const { body } = await capture({ ...provider, baseUrl }, 'gemini-3.5-flash-lite', { maxTokens: 900000 }, response);
    assert.deepEqual(body.generationConfig, { temperature: 0.2, maxOutputTokens: 900000 });
  }
});

test('existing o1/o3 compatibility handling remains unchanged', async () => {
  for (const model of ['o1', 'o1-mini', 'o3', 'O3-mini']) {
    assert.deepEqual((await capture({ ...openai, baseUrl: 'https://proxy.example/v1' }, model)).body, {
      model, messages: [{ role: 'user', content: `${messages.system}\n\n${messages.user}` }],
      max_tokens: 81920, stream: false,
    });
  }
});

test('OpenAI content arrays, legacy text, reasoning fallback and truncation stay compatible', async () => {
  for (const [choice, expected] of [
    [{ message: { content: [{ type: 'text', text: '你' }, { text: '好' }] }, finish_reason: 'length' }, '你好'],
    [{ text: 'legacy', finish_reason: 'length' }, 'legacy'],
    [{ message: { reasoning_content: 'fallback' }, finish_reason: 'length' }, 'fallback'],
  ]) {
    const { result } = await capture(openai, 'gpt-6-luna', {}, { choices: [choice] });
    assert.equal(result.text, expected);
    assert.equal(result.truncated, true);
  }
});

test('Haiku 5.5 omits sampling temperature, uses low effort and extracts text blocks only', async () => {
  const provider = Object.freeze({ ...openai, kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' });
  const response = { content: [
    { type: 'thinking', thinking: 'private reasoning', text: 'not the translation', content: 'also not translation' },
    { type: 'text', text: '你' }, { type: 'tool_use', content: 'not text' }, { type: 'text', text: '好' },
  ], usage: { input_tokens: 11, output_tokens: 7 }, stop_reason: 'max_tokens' };
  for (const [requested, expected] of [[undefined, 81920], [512, 512], [128000, 128000], [128001, 128000], [900000, 128000]]) {
    const request = await capture(provider, 'claude-haiku-5-5', requested === undefined ? {} : { maxTokens: requested }, response);
    assert.deepEqual(request.body, {
      model: 'claude-haiku-5-5', max_tokens: expected, output_config: { effort: 'low' },
      system: messages.system, messages: [{ role: 'user', content: messages.user }],
    });
    assert.deepEqual(request.result, { text: '你好', usage: { input: 11, output: 7 }, truncated: true });
  }
  assert.equal(provider.maxTokens, 81920);
  assert.equal(DEFAULT_MAX_TOKENS, 81920);
  for (const baseUrl of ['https://proxy.example/v1', 'https://api.anthropic.com/custom/v1', 'http://api.anthropic.com/v1']) {
    const request = await capture({ ...provider, baseUrl }, 'claude-haiku-5-5', { maxTokens: 900000 }, response);
    assert.deepEqual(request.body, {
      model: 'claude-haiku-5-5', max_tokens: 900000, temperature: 0.2,
      system: messages.system, messages: [{ role: 'user', content: messages.user }],
    });
  }
  for (const content of [[{ type: 'thinking', thinking: 'private', text: 'must not leak' }], 'malformed content', null]) {
    await assert.rejects(capture(provider, 'claude-haiku-5-5', {}, { content }), { code: 'empty_response' });
  }
});

test('previous Anthropic models preserve payload, headers, usage and truncation', async () => {
  const provider = Object.freeze({ ...openai, kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' });
  const response = { content: [{ type: 'text', text: '你' }, { type: 'text', text: '好' }], stop_reason: 'max_tokens', usage: { input_tokens: 11, output_tokens: 7 } };
  const request = await capture(provider, 'claude-haiku-4-5', { maxTokens: 200000 }, response);
  assert.equal(request.url, 'https://api.anthropic.com/v1/messages');
  assert.deepEqual(request.body, { model: 'claude-haiku-4-5', max_tokens: 200000, temperature: 0.2, system: messages.system, messages: [{ role: 'user', content: messages.user }] });
  assert.equal(request.headers['x-api-key'], 'offline-test-key');
  assert.equal(request.headers['anthropic-version'], '2023-06-01');
  assert.equal(request.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.ok(!('Authorization' in request.headers));
  assert.deepEqual(request.result, { text: '你好', usage: { input: 11, output: 7 }, truncated: true });
});

test('previous Gemini models preserve payload, API key encoding, usage and truncation', async () => {
  const provider = Object.freeze({ ...openai, kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'offline+key' });
  const response = { candidates: [{ content: { parts: [{ text: '你' }, { text: '好' }] }, finishReason: 'MAX_TOKENS' }], usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7 } };
  const request = await capture(provider, 'gemini-2.5-flash', { maxTokens: 200000 }, response);
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=offline%2Bkey');
  assert.deepEqual(request.body, {
    system_instruction: { parts: [{ text: messages.system }] },
    contents: [{ role: 'user', parts: [{ text: messages.user }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 200000 },
    safetySettings: ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'].map((category) => ({ category, threshold: 'BLOCK_NONE' })),
  });
  assert.ok(!('Authorization' in request.headers));
  assert.deepEqual(request.result, { text: '你好', usage: { input: 11, output: 7 }, truncated: true });
});

test('Gemini blocked and Anthropic empty responses preserve empty_response handling', async () => {
  const cases = [
    [{ ...openai, kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }, 'gemini-2.5-flash', { promptFeedback: { blockReason: 'SAFETY' } }, /SAFETY/],
    [{ ...openai, kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' }, 'claude-haiku-4-5', { content: [] }, /空结果/],
  ];
  for (const [provider, model, response, message] of cases) {
    await assert.rejects(capture(provider, model, {}, response), (error) => error instanceof ProviderError && error.code === 'empty_response' && message.test(error.message));
  }
});

test('HTTP errors preserve ProviderError status, readable message and detail', async () => {
  globalThis.fetch = async () => jsonResponse({ error: { message: ' quota\n exhausted ' } }, 429);
  await assert.rejects(chat({ provider: openai, model: 'gpt-6-luna', messages }), (error) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.code, 'http_429');
    assert.equal(error.status, 429);
    assert.match(error.message, /请求过于频繁或额度不足.*quota exhausted/);
    assert.match(error.detail, /quota/);
    return true;
  });
});

test('network, malformed JSON and empty responses retain their error codes', async () => {
  for (const [mock, code] of [
    [async () => { throw new Error('offline'); }, 'network'],
    [async () => ({ ok: true, text: async () => '<html>not JSON</html>' }), 'bad_response'],
    [async () => jsonResponse({ choices: [] }), 'empty_response'],
  ]) {
    globalThis.fetch = mock;
    await assert.rejects(chat({ provider: openai, model: 'gpt-6-luna', messages }), { name: 'ProviderError', code });
  }
});

function rejectOnAbort(signal) {
  return new Promise((resolve, reject) => {
    const rejectAbort = () => { const error = new Error('Aborted'); error.name = 'AbortError'; reject(error); };
    if (signal.aborted) rejectAbort();
    else signal.addEventListener('abort', rejectAbort, { once: true });
  });
}

test('already-aborted and in-flight cancellation retain the aborted code', async () => {
  for (const preAborted of [true, false]) {
    const controller = new AbortController();
    if (preAborted) controller.abort();
    globalThis.fetch = (url, { signal }) => {
      const result = rejectOnAbort(signal);
      if (!preAborted) controller.abort();
      return result;
    };
    await assert.rejects(chat({ provider: openai, model: 'gpt-6-luna', messages, signal: controller.signal }), { code: 'aborted' });
  }
});

test('cancellation and timeout remain active while consuming response bodies', async () => {
  const controller = new AbortController();
  globalThis.fetch = async (url, { signal }) => ({
    ok: true, text: () => { const result = rejectOnAbort(signal); controller.abort(); return result; },
  });
  await assert.rejects(chat({ provider: openai, model: 'gpt-6-luna', messages, signal: controller.signal }), { code: 'aborted' });
  globalThis.fetch = async (url, { signal }) => ({ ok: true, text: () => rejectOnAbort(signal) });
  await assert.rejects(chat({ provider: openai, model: 'gpt-6-luna', messages, timeout: 5 }), { code: 'timeout' });
});

test('connectivity test uses the same Luna profile and its smaller explicit token allowance', async () => {
  let body;
  globalThis.fetch = async (url, init) => { body = JSON.parse(init.body); return jsonResponse(openAiResponse); };
  const result = await testProvider(openai, 'gpt-6-luna');
  assert.equal(body.max_completion_tokens, 512);
  assert.equal(body.reasoning_effort, 'none');
  assert.ok(!('temperature' in body));
  assert.equal(result.sample, '你好');
  assert.ok(result.ms >= 0);
});

test('model discovery continues to use GET without generation parameters', async () => {
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, ...init };
    return jsonResponse({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-4o-mini' }] });
  };
  const result = await listModels(openai);
  assert.equal(request.url, 'https://api.openai.com/v1/models');
  assert.equal(request.method, 'GET');
  assert.equal(request.body, undefined);
  assert.equal(result.length, 2);
});
