/** What the owner still has to decide on. Browser-safe. */
export interface GroundingLog {
  id: string;
  query: string;
  response: string;
  isSafe: boolean;
  feedback: string | null;
  createdAt: string;
  corrected?: boolean;
  proposedCorrection?: string | null;
}

/** Failed the grounding check, and not yet approved or dismissed. */
export function needsReview(log: Pick<GroundingLog, "isSafe" | "corrected">): boolean {
  return !log.isSafe && !log.corrected;
}
