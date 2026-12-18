/**
 * What people read for the page at /home: "Dashboard" since 0.9.19 (Home's
 * working name). Only the words changed: the address (/home), the account's
 * saved setting (home_cards), the #home-cards anchor and the code's names keep
 * "home". The app's labels and the installed app's shortcut read from here,
 * so a later rename is this file (and the docs).
 *
 * Phrases for the catalog (0.9.20): each place that draws one translates it there, `t(DASHBOARD)`.
 */
import { tk } from './i18n/index.js'

/** In a label, a title or a heading: "Dashboard", "Back to Dashboard", "Dashboard’s cards". */
export const DASHBOARD = tk('Dashboard')
/** In a sentence, after "your" or "the": "your dashboard". */
export const DASHBOARD_WORD = tk('dashboard')
