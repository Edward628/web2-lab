// P1's variant reads (D-013): wait at most 5 s for the first refresh(). On time,
// read the variant (this queues the exposure); otherwise show the control
// without reading it, so no exposure, even if the configuration arrives later.
// liveVariant then connects, and on time re-reads the variant after each update.

import { variantOf } from './reservation.js';

const WAIT_MS = 5000;

async function readFirst(ff, flagKey) {
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve(true), WAIT_MS);
  });
  const late = await Promise.race([ff.refresh().then(() => false), timedOut]);
  clearTimeout(timer);
  return { late, variant: late ? 'blue' : variantOf(ff.getVariant(flagKey)) };
}

export const firstVariant = async (ff, flagKey) => (await readFirst(ff, flagKey)).variant;

// → the first variant, as firstVariant. Then connect() (C-006); on time, each configuration
// update re-reads the variant and passes it to apply; late, the page stays on the control.
export async function liveVariant(ff, flagKey, apply) {
  const { late, variant } = await readFirst(ff, flagKey);
  if (!late) ff.onUpdate(() => apply(variantOf(ff.getVariant(flagKey))));
  ff.connect();
  return variant;
}
