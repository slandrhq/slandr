// A heading's id, by GitHub's rule, so an anchor written for GitHub works on docs.slandr.dev too: trimmed, lower case,
// everything dropped but letters (and what Unicode counts as alphabetic, such as Ⓐ), marks, digits, letter numbers (Ⅻ),
// connector punctuation (the underscore), hyphens and spaces, and each space a hyphen ("What's kept" is whats-kept,
// "Q & A" is q--a, BETTER_AUTH_SECRET keeps its underscores, "½ cup" is -cup, as github-slugger 2.0.0 makes them). A
// repeated heading gets -1, -2 after it, from markdown-it-anchor on the site as from GitHub. scripts/check-docs.mjs uses
// it too.
export function slugify(text) {
  return String(text).trim().toLowerCase().replace(/[^\p{L}\p{Alpha}\p{M}\p{Nd}\p{Nl}\p{Pc}\- ]/gu, '').replace(/ /g, '-')
}
