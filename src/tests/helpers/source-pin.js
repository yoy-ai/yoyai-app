/**
 * Single owner for "static source pin" counting in unit tests.
 *
 * Why this exists: `(src.match(re) || []).length` had been hand-spelled into 8
 * test files. The copies drifted — r120/r125/r87 passed a RegExp with no `g`
 * flag, and String#match then returns the capture array instead of the list of
 * occurrences, so three stray definitions counted as 1 and the split gate the
 * test exists to guard passed anyway. A count helper must guarantee the count
 * no matter how the caller spelled the pattern.
 */
export function countMatches(source, re) {
  const occurrences = re.global ? re : new RegExp(re.source, `${re.flags}g`);
  return (source.match(occurrences) || []).length;
}
