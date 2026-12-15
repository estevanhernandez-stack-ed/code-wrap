// One line on the terminal that says what is being read. It goes to stderr and only to a real terminal, so piped
// output, logs and scripts never see it. It carries counts, never a project, folder or file name.
export type OnProgress = (step: string, done?: number, total?: number, unit?: string) => void;

export interface ProgressOut { isTTY?: boolean; columns?: number; write(s: string): unknown }

export function took(ms: number): string {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}

const EVERY = 100;   // ms between redraws of the same step

export function progressLine(out: ProgressOut = process.stderr, now: () => number = Date.now): { on: OnProgress; clear: () => void; elapsed: () => number } {
  const start = now();
  const live = out.isTTY === true && process.env.TERM !== 'dumb';
  let step = '', drawn = -Infinity, dirty = false;
  return {
    on(next, done, total, unit) {
      if (!live) return;
      const t = now();
      if (next === step && done !== total && t - drawn < EVERY) return;
      step = next; drawn = t; dirty = true;
      const count = total ? `, ${(done ?? 0).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}${unit ? ` ${unit}` : ''}` : '';
      // Cut to the window: a wrapped line cannot be redrawn in place.
      out.write(`\r\x1b[K${`${next}${count} (${took(t - start)})`.slice(0, Math.max(10, (out.columns ?? 80) - 1))}`);
    },
    clear() { if (dirty) out.write('\r\x1b[K'); dirty = false; step = ''; },
    elapsed: () => now() - start,
  };
}
