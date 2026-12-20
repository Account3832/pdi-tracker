// What the system's daily call means, so it can be graded later.
// The call, defined so it can be graded
export const CALL_RULES = {
  constructive: 'Reversal Conditions 50 or higher and Credit Health 45 or higher',
  bearish: 'Credit Health below 40, or below 45 with Reversal Conditions under 25',
  neutral: 'anything else',
  lean: 'Every day also gets a lean: positive if Credit Health is 50 or above, negative below 50. Leans are always graded, so the record builds up even when there is no strong call.',
  grading: 'Graded on PDI’s total return (price change plus distributions) over the next 20, 60 and 120 trading days, compared with simply holding cash at the SOFR rate. A constructive call is right if PDI beat cash; a bearish call is right if PDI did worse than cash. Neutral calls are recorded but not graded.',
};
export function callOf(health, reversal) {
  if (health == null || reversal == null) return 'neutral';
  if (reversal >= 50 && health >= 45) return 'constructive';
  if (health < 40 || (health < 45 && reversal < 25)) return 'bearish';
  return 'neutral';
}

export const leanOf = (health) => (health == null ? 0 : health >= 50 ? 1 : -1);
