export function createLimiter(limit: number | (() => number)) {
  const getLimit = () => typeof limit === 'function' ? limit() : limit;
  if (!Number.isInteger(getLimit()) || getLimit() < 1) throw new Error('Concurrency must be a positive integer.');
  let active = 0;
  const waiting: {start: () => void; priority: number}[] = [];
  function pump() {
    while (waiting.length && active < getLimit()) {
      active++;
      // Lowest priority value first; equal priorities keep their arrival order.
      let next = 0;
      for (let index = 1; index < waiting.length; index++) if (waiting[index].priority < waiting[next].priority) next = index;
      waiting.splice(next, 1)[0].start();
    }
  }
  return async function run<T>(task: () => Promise<T>, signal?: AbortSignal, priority = 0): Promise<T> {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const start = () => { signal?.removeEventListener('abort', abort); resolve(); };
      const abort = () => {
        const index = waiting.findIndex(entry => entry.start === start);
        if (index !== -1) waiting.splice(index, 1);
        reject(signal!.reason);
      };
      signal?.addEventListener('abort', abort, {once: true});
      waiting.push({start, priority}); pump();
    });
    try { signal?.throwIfAborted(); return await task(); }
    finally { active--; pump(); }
  };
}

