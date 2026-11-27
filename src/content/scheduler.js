/**
 * 轻译 — 翻译队列
 * 按字符/条数分批，限制并发，支持暂停、取消与进度回调。
 */

export function orderUnits(units) {
  return units.slice().sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
}

export function createScheduler({
  translate,
  batchItems = 16,
  batchChars = 6400,
  concurrency = 5,
  onBatchStart = () => {},
  onBatchDone = () => {},
  onBatchResult = () => {},
  onProgress = () => {},
  onError = () => {},
  onIdle = () => {},
} = {}) {
  const queue = [];
  let active = 0;
  let enqueued = 0;
  let completed = 0;
  let stopped = false;
  let paused = false;
  let idleWaiters = [];
  let controller = new AbortController();
  const seen = new Set();
  const readyBatches = new Map();
  let nextBatchId = 0;
  let nextCommitId = 0;
  let pumpScheduled = false;
  let pumpTimer = 0;
  let pumpFrame = 0;

  /**
   * 合并入队：优先下一帧开工（浏览器对后台标签页的 setTimeout 有强节流），
   * 同时保留一个超时兜底，避免页面隐藏时 rAF 暂停导致队列卡死。
   */
  function schedulePump(delay = 120) {
    if (pumpScheduled) return;
    pumpScheduled = true;
    const fire = () => {
      if (!pumpScheduled) return;
      pumpScheduled = false;
      clearTimeout(pumpTimer);
      pumpTimer = 0;
      if (pumpFrame) cancelAnimationFrame(pumpFrame);
      pumpFrame = 0;
      pump();
    };
    pumpTimer = setTimeout(fire, delay);
    pumpFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fire) : 0;
  }

  function cancelScheduledPump() {
    pumpScheduled = false;
    clearTimeout(pumpTimer);
    pumpTimer = 0;
    if (pumpFrame) cancelAnimationFrame(pumpFrame);
    pumpFrame = 0;
  }

  function snapshot() {
    return {
      enqueued,
      completed,
      pending: queue.length,
      active,
      running: !stopped && (active > 0 || queue.length > 0),
      pumpScheduled,
      paused,
    };
  }

  function notifyProgress() {
    onProgress(snapshot());
  }

  function settleIdle() {
    if (stopped || active > 0 || queue.length > 0) return;
    onIdle(snapshot());
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve(snapshot());
  }

  function takeBatch() {
    const batch = [];
    let chars = 0;
    while (queue.length) {
      const unit = queue[0];
      const cost = (unit.text?.length || 0) + 40;
      if (batch.length && (batch.length >= batchItems || chars + cost > batchChars)) break;
      batch.push(queue.shift());
      chars += cost;
    }
    return batch;
  }

  async function runBatch(batch) {
    const batchId = nextBatchId++;
    active++;
    notifyProgress();
    try {
      onBatchStart(batch);
    } catch {
      /* UI 回调异常不影响翻译 */
    }

    let result;
    let error = null;
    try {
      result = await translate(batch, { signal: controller.signal });
    } catch (caught) {
      error = caught;
    } finally {
      active--;
      try {
        onBatchDone(batch);
      } catch {
        /* ignore */
      }
      readyBatches.set(batchId, { batch, result, error });
      while (readyBatches.has(nextCommitId)) {
        const ready = readyBatches.get(nextCommitId);
        readyBatches.delete(nextCommitId++);
        if (ready.error) {
          if (!stopped && ready.error?.name !== 'AbortError') {
            try {
              onError(ready.error, ready.batch);
            } catch {
              /* ignore */
            }
          }
        } else if (!stopped) {
          try {
            onBatchResult(ready.batch, ready.result);
          } catch {
            /* ignore */
          }
        }
        completed += ready.batch.length;
      }
      notifyProgress();
      if (!stopped) {
        schedulePump();
        settleIdle();
      }
    }
  }

  function pump() {
    cancelScheduledPump();
    while (!stopped && !paused && active < concurrency && queue.length) {
      runBatch(takeBatch());
    }
  }

  function enqueue(units, { front = false, force = false } = {}) {
    if (stopped || !units?.length) return 0;
    const fresh = [];
    for (const unit of units) {
      if (!unit?.id || (!force && seen.has(unit.id)) || !unit.text) continue;
      seen.add(unit.id);
      fresh.push(unit);
    }
    if (!fresh.length) return 0;
    if (front) queue.unshift(...fresh);
    else queue.push(...fresh);
    enqueued += fresh.length;
    notifyProgress();
    // 一次拿到足够多的条目时直接开工，省掉一帧延迟
    if (queue.length >= Math.min(6, batchItems)) pump();
    else schedulePump();
    return fresh.length;
  }

  function pause() {
    paused = true;
  }

  function resume() {
    paused = false;
    pump();
  }

  function stop() {
    stopped = true;
    cancelScheduledPump();
    queue.length = 0;
    controller.abort();
    controller = new AbortController();
    notifyProgress();
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve(snapshot());
    settleIdle();
  }

  function flush() {
    if (stopped || (active === 0 && queue.length === 0)) return Promise.resolve(snapshot());
    return new Promise((resolve) => idleWaiters.push(resolve));
  }

  function has(id) {
    return seen.has(id);
  }

  function markSeen(id) {
    seen.add(id);
  }

  /** 队列里还没开始翻译的单元（用于回收 DOM） */
  function pendingUnits() {
    return queue.slice();
  }

  return {
    enqueue,
    pause,
    resume,
    stop,
    flush,
    has,
    markSeen,
    pendingUnits,
    get stopped() {
      return stopped;
    },
    get status() {
      return snapshot();
    },
  };
}
