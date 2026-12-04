export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createLimiter(minIntervalMs) {
  let chain = Promise.resolve();
  let nextAt = 0;
  return {
    schedule(fn) {
      const run = chain.then(async () => {
        const wait = Math.max(0, nextAt - Date.now());
        if (wait) await sleep(wait);
        nextAt = Date.now() + minIntervalMs;
        return fn();
      });
      chain = run.then(() => {}, () => {});
      return run;
    },
  };
}
