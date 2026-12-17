export function createPrng(seed) {
  let state = seed >>> 0;
  return {
    next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(min, max) {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    pick(items) {
      return items[Math.floor(this.next() * items.length)];
    },
  };
}

export async function runStatefulProperty({
  runs = 150,
  stepsPerRun = 25,
  baseSeed = 0x20261217,
  setup,
  commands,
  checkInvariants,
  teardown,
}) {
  let totalSteps = 0;
  for (let run = 0; run < runs; run++) {
    const seed = (baseSeed + run * 2654435761) >>> 0;
    const rng = createPrng(seed);
    const context = await setup(rng, run);
    const trace = [];
    try {
      await checkInvariants(context, trace);
      for (let step = 0; step < stepsPerRun; step++) {
        const command = rng.pick(commands);
        const label = await command(context, rng);
        trace.push(label);
        totalSteps++;
        await checkInvariants(context, trace);
      }
    } catch (error) {
      const detail = `Property failure (run=${run}, seed=0x${seed.toString(16)}, trace=${JSON.stringify(trace)}): ${error.message}`;
      throw new Error(detail, { cause: error });
    } finally {
      if (teardown) await teardown(context);
    }
  }
  return { runs, totalSteps };
}
