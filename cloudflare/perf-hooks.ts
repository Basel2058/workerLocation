/** Cloudflare has no event-loop histogram; report zero delay. */
export type IntervalHistogram = { enable(): void; disable(): void; reset(): void; percentile(p: number): number };
export const monitorEventLoopDelay = (): IntervalHistogram => ({ enable() {}, disable() {}, reset() {}, percentile: () => 0 });
export const performance = globalThis.performance;
