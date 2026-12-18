// check.mjs's rule 8, line by line (0.9.20): the code calls its phrases the way the extraction finds them
// (i18next.config.ts: t('…'), x.t('…'), tk('…')). A translate function called straight off tFor()/htmlFor(), or kept
// under another name, would leave its phrases out of the catalog without a word. Kept apart so a test can read it
// (packages/shared/test/i18nCodeRules.test.mjs).

/** What is wrong with one line of code, as check.mjs says it (empty: nothing) */
export function codeProblems(line) {
  const out = []
  if (/\b(tFor|htmlFor)\((?:[^()]|\([^()]*\))*\)\s*\(/.test(line)) out.push('called straight off tFor()/htmlFor(), so not extracted: const t = tFor(language); t(\'…\')')
  const kept = line.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:tFor|htmlFor)\(/)
  if (kept && kept[1] !== 't') out.push(`tFor()/htmlFor() kept as “${kept[1]}”, so its phrases aren’t extracted: name it t`)
  // i18n.t bound, or a request's t, kept under another name: the same (a request's t called, request.t('…'), is a phrase)
  const bound = line.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:i18n(?:ext)?\.t\.bind\(|(?:req|request)\.t\b(?!\w|\s*\())/)
  if (bound && bound[1] !== 't') out.push(`the translate function kept as “${bound[1]}”, so its phrases aren’t extracted: name it t`)
  if (/\{[^}]*\bt\s*:\s*[A-Za-z_$][\w$]*[^}]*\}\s*=\s*useTranslation\(/.test(line)) out.push('useTranslation()’s t renamed, so its phrases aren’t extracted: keep it t')
  return out
}
