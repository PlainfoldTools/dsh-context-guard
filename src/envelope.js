/**
 * Wraps model-visible text that context-guard replaced or marked so the model
 * knows it is not the raw tool result. Warning lines stay short enough for the
 * default line limits.
 * @param {string[]} warning Lines explaining why the text is not raw.
 * @param {string} body Guarded text.
 * @returns {string} Envelope around the guarded text.
 */
export function envelope(warning, body) {
  return [
    '[CONTEXT_GUARD_WARNING]',
    ...warning,
    '[/CONTEXT_GUARD_WARNING]',
    '<guarded_output>',
    body,
    '</guarded_output>',
  ].join('\n');
}
