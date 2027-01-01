// Display names, kept apart from schemas.ts so the browser does not download the validator.
export const CATEGORIES = {
  alpha_beta: 'Alpha-beta', nnue: 'NNUE', mcts: 'MCTS', nn_guided: 'Neural-guided search',
  human_prediction: 'Human-move prediction', hybrid: 'Hybrid', experimental: 'Experimental', unknown: 'Other or unknown',
} as const;
export const KINDS = { analysis: 'Position analysis', match: 'Engine match', selfplay: 'Self-play' } as const;
export const PROPOSAL_STATES = {
  submitted: 'waiting for a reviewer', testing: 'testing', rejected: 'rejected', failed: 'did not pass', passed: 'passed: send it upstream',
  upstream: 'sent upstream', accepted: 'merged upstream', declined: 'not merged upstream',
} as const;
export const ENVIRONMENTS = { browser_wasm: 'Browser (WebAssembly)', native: 'Native', gpu: 'GPU' } as const;
/** A search limit in words: 20,000 nodes, 250 ms, depth 12. */
export const limitWords = (l: { type: string; value: number }) => l.type === 'depth' ? `depth ${l.value}` : `${l.value.toLocaleString('en')} ${l.type === 'movetime' ? 'ms' : l.type}`;
