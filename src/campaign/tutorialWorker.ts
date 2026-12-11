// Plays the tutorial's first fight out off the main thread: one crew, one of the ways it's played out, at a time.
import { trialWon, type Trial } from './tutorial';

export interface TrialJob {
  trial: Trial;
  crew: number;
  /** Which of the playouts. */
  k: number;
}

const ctx = self as unknown as {
  onmessage: (e: MessageEvent<TrialJob>) => void;
  postMessage: (won: boolean) => void;
};

ctx.onmessage = (e) => ctx.postMessage(trialWon(e.data.trial, e.data.crew, e.data.k));
