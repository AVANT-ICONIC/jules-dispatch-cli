import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JulesClient } from '../src/client.ts';

function jsonResponse(status, body = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function installFetchStubs(steps) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const step = steps[calls.length - 1];
    assert.ok(step, `unexpected fetch call #${calls.length}`);
    return jsonResponse(step.status, step.body);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

function installTimerStubs() {
  const delays = [];
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => {
    delays.push(ms);
    fn();
    return 0;
  };
  return {
    delays,
    restore() {
      globalThis.setTimeout = originalSetTimeout;
    },
  };
}

test('retries a single 429 after 1s and then succeeds', async () => {
  const fetchStub = installFetchStubs([
    { status: 429 },
    { status: 200, body: { sources: [{ name: 'sources/one' }] } },
  ]);
  const timerStub = installTimerStubs();
  try {
    const client = new JulesClient('fake-key');
    const result = await client.listSources();
    assert.deepEqual(result.sources, [{ name: 'sources/one' }]);
    assert.equal(fetchStub.calls.length, 2);
    assert.deepEqual(timerStub.delays, [1000]);
  } finally {
    timerStub.restore();
    fetchStub.restore();
  }
});

test('keeps exponential backoff while 429s continue, then succeeds', async () => {
  const fetchStub = installFetchStubs([
    { status: 429 },
    { status: 429 },
    { status: 429 },
    { status: 200, body: { sources: [] } },
  ]);
  const timerStub = installTimerStubs();
  try {
    const client = new JulesClient('fake-key');
    const result = await client.listSources();
    assert.deepEqual(result.sources, []);
    assert.equal(fetchStub.calls.length, 4);
    assert.deepEqual(timerStub.delays, [1000, 2000, 4000]);
  } finally {
    timerStub.restore();
    fetchStub.restore();
  }
});

test('exhausted 429s stop after four fetches with no final sleep and an honest error', async () => {
  const fetchStub = installFetchStubs([
    { status: 429 },
    { status: 429 },
    { status: 429 },
    { status: 429 },
  ]);
  const timerStub = installTimerStubs();
  try {
    const client = new JulesClient('fake-key');
    await assert.rejects(
      () => client.listSources(),
      (error) => {
        assert.match(error.message, /429/);
        assert.match(error.message, /after 4 attempts/i);
        assert.doesNotMatch(error.message, /retrying/i);
        return true;
      },
    );
    assert.equal(fetchStub.calls.length, 4);
    assert.deepEqual(timerStub.delays, [1000, 2000, 4000]);
    assert.equal(timerStub.delays.reduce((total, ms) => total + ms, 0), 7000);
  } finally {
    timerStub.restore();
    fetchStub.restore();
  }
});
