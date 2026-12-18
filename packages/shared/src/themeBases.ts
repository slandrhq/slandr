import type { ThemeBase, ThemeTokenName } from '@slandr/interface'
import type { Accent } from './schemas/user.js'

/**
 * What the three built-in themes give by themselves (0.9.13): the value of
 * every color token on Light, Dark and Midnight, and each of the nine
 * accents on each. They are the stylesheet's own values (index.css in the
 * client), written here a second time because two things need them where
 * there is no page to ask: the check an instance runs when a theme is
 * installed, which measures a theme's colors over its base's, and "Save
 * the current look as a file", which leaves out a newer token when it is
 * only the base's own. test/themeBases.test.mjs reads the stylesheet and
 * fails when the two differ, so change both together.
 */
type ColorToken = Exclude<ThemeTokenName, 'font-display' | 'font-sans'>
/** The tokens an accent sets: the rest of a base is the same whichever accent is picked. */
export type AccentToken = 'accent' | 'accent-dark' | 'accent-soft' | 'accent-ink' | 'wordmark' | 'mark'

/** Every color token a base sets whichever accent is picked (`mark` on Dark and Midnight is the default accent's; each accent brings its own below). */
export const THEME_BASE_TOKENS: Record<ThemeBase, Partial<Record<ColorToken, string>>> = {
  light: { paper: '246 243 236', sidebar: '240 236 226', panel: '251 249 244', surface: '255 253 248', ink: '35 33 29', 'ink-soft': '74 70 61', muted: '96 90 78', line: '224 217 202', edge: '216 209 194', faint: '201 193 176', selected: '226 220 205', hover: '236 230 216', track: '217 210 193', 'on-accent': '255 255 255', danger: '165 52 42', 'danger-soft': '251 241 237', 'danger-ink': '122 51 35', 'danger-line': '227 185 168', 'danger-muted': '138 88 71', 'on-danger': '255 255 255', leave: '165 52 42', pin: '122 90 18', mark: '246 223 168', ok: '41 108 72', warn: '122 80 16', 'code-keyword': '140 40 120', 'code-string': '30 106 56', 'code-number': '152 76 0', 'code-comment': '108 100 86', 'code-function': '28 88 158', 'code-punctuation': '84 79 68' },
  dark: { paper: '31 31 31', sidebar: '24 24 24', panel: '37 37 37', surface: '45 45 45', ink: '220 220 220', 'ink-soft': '190 190 190', muted: '166 166 166', line: '60 60 60', edge: '78 78 78', faint: '104 104 104', selected: '60 60 60', hover: '52 52 52', track: '72 72 72', 'on-accent': '31 31 31', danger: '196 73 61', 'danger-soft': '52 33 32', 'danger-ink': '245 179 168', 'danger-line': '106 55 50', 'danger-muted': '222 154 142', 'on-danger': '255 255 255', leave: '196 73 61', pin: '232 193 112', mark: '90 67 81', ok: '127 207 159', warn: '232 193 112', 'code-keyword': '214 157 232', 'code-string': '150 204 122', 'code-number': '230 172 112', 'code-comment': '160 160 160', 'code-function': '118 182 238', 'code-punctuation': '196 196 196' },
  midnight: { paper: '7 7 10', sidebar: '13 13 17', panel: '15 15 20', surface: '21 21 27', ink: '243 242 247', 'ink-soft': '201 199 212', muted: '150 148 163', line: '40 40 50', edge: '52 52 64', faint: '74 74 88', selected: '40 40 51', hover: '32 32 41', track: '58 58 71', 'on-accent': '7 7 10', danger: '255 68 56', 'danger-soft': '42 18 23', 'danger-ink': '255 179 187', 'danger-line': '92 38 48', 'danger-muted': '230 138 149', 'on-danger': '20 6 10', leave: '255 68 56', pin: '255 197 49', mark: '108 36 78', ok: '61 220 132', warn: '255 197 49', 'code-keyword': '255 124 200', 'code-string': '108 228 158', 'code-number': '255 192 102', 'code-comment': '146 144 162', 'code-function': '108 190 255', 'code-punctuation': '204 202 214' },
}

/** The nine accents on each base: what the accent picked adds to the base's own tokens. */
export const THEME_ACCENT_TOKENS: Record<ThemeBase, Record<Accent, Partial<Record<AccentToken, string>>>> = {
  light: {
    plum: { accent: '123 27 78', 'accent-dark': '93 21 59', 'accent-soft': '239 228 234', 'accent-ink': '84 18 53', wordmark: '123 27 78' },
    violet: { accent: '91 62 154', 'accent-dark': '69 47 117', 'accent-soft': '235 232 243', 'accent-ink': '62 42 105', wordmark: '91 62 154' },
    iris: { accent: '61 79 154', 'accent-dark': '46 60 117', 'accent-soft': '232 234 243', 'accent-ink': '41 54 105', wordmark: '61 79 154' },
    ocean: { accent: '31 95 122', 'accent-dark': '24 72 93', 'accent-soft': '228 236 239', 'accent-ink': '21 65 83', wordmark: '31 95 122' },
    pine: { accent: '47 111 94', 'accent-dark': '36 84 71', 'accent-soft': '230 238 236', 'accent-ink': '32 75 64', wordmark: '47 111 94' },
    moss: { accent: '79 100 32', 'accent-dark': '60 76 24', 'accent-soft': '234 236 228', 'accent-ink': '54 68 22', wordmark: '79 100 32' },
    ochre: { accent: '122 90 12', 'accent-dark': '93 68 9', 'accent-soft': '239 235 226', 'accent-ink': '83 61 8', wordmark: '122 90 12' },
    amber: { accent: '138 75 45', 'accent-dark': '105 57 34', 'accent-soft': '241 233 230', 'accent-ink': '94 51 31', wordmark: '138 75 45' },
    slate: { accent: '67 74 88', 'accent-dark': '51 56 67', 'accent-soft': '232 233 235', 'accent-ink': '46 50 60', wordmark: '67 74 88' },
  },
  dark: {
    plum: { accent: '218 146 189', 'accent-dark': '227 168 203', 'accent-soft': '59 52 63', 'accent-ink': '235 194 219', wordmark: '248 233 242', mark: '90 67 81' },
    violet: { accent: '182 158 236', 'accent-dark': '197 179 242', 'accent-soft': '54 54 69', 'accent-ink': '214 202 246', wordmark: '240 236 252', mark: '77 70 94' },
    iris: { accent: '153 165 236', 'accent-dark': '174 185 242', 'accent-soft': '51 55 69', 'accent-ink': '198 206 246', wordmark: '235 238 252', mark: '69 73 95' },
    ocean: { accent: '84 179 215', 'accent-dark': '124 195 224', 'accent-soft': '43 56 66', 'accent-ink': '163 213 233', wordmark: '222 240 247', mark: '48 78 89' },
    pine: { accent: '83 193 182', 'accent-dark': '127 209 199', 'accent-soft': '43 59 62', 'accent-ink': '165 223 216', wordmark: '223 244 241', mark: '47 80 76' },
    moss: { accent: '167 195 75', 'accent-dark': '189 213 122', 'accent-soft': '53 59 50', 'accent-ink': '209 226 162', wordmark: '238 244 222', mark: '69 77 43' },
    ochre: { accent: '215 176 57', 'accent-dark': '232 195 90', 'accent-soft': '60 56 45', 'accent-ink': '239 213 140', wordmark: '249 240 214', mark: '84 73 39' },
    amber: { accent: '240 145 69', 'accent-dark': '240 163 107', 'accent-soft': '61 51 47', 'accent-ink': '244 191 151', wordmark: '251 232 218', mark: '98 67 43' },
    slate: { accent: '164 174 188', 'accent-dark': '184 192 204', 'accent-soft': '52 56 63', 'accent-ink': '205 211 219', wordmark: '237 239 242', mark: '71 74 78' },
  },
  midnight: {
    plum: { accent: '255 79 176', 'accent-dark': '255 111 190', 'accent-soft': '54 29 48', 'accent-ink': '255 132 200', wordmark: '243 242 247', mark: '108 36 78' },
    violet: { accent: '163 116 255', 'accent-dark': '180 141 255', 'accent-soft': '41 34 59', 'accent-ink': '191 158 255', wordmark: '243 242 247', mark: '72 52 112' },
    iris: { accent: '116 137 255', 'accent-dark': '141 158 255', 'accent-soft': '34 37 59', 'accent-ink': '158 172 255', wordmark: '243 242 247', mark: '51 60 109' },
    ocean: { accent: '31 195 255', 'accent-dark': '71 206 255', 'accent-soft': '22 45 59', 'accent-ink': '98 213 255', wordmark: '243 242 247', mark: '15 68 90' },
    pine: { accent: '25 227 177', 'accent-dark': '66 232 191', 'accent-soft': '22 50 48', 'accent-ink': '94 235 200', wordmark: '243 242 247', mark: '12 72 59' },
    moss: { accent: '155 229 58', 'accent-dark': '173 234 93', 'accent-soft': '40 50 31', 'accent-ink': '185 237 117', wordmark: '243 242 247', mark: '49 69 23' },
    ochre: { accent: '255 197 49', 'accent-dark': '255 207 86', 'accent-soft': '54 46 30', 'accent-ink': '255 214 111', wordmark: '243 242 247', mark: '78 61 21' },
    amber: { accent: '255 122 47', 'accent-dark': '255 146 84', 'accent-soft': '54 35 30', 'accent-ink': '255 162 109', wordmark: '243 242 247', mark: '99 50 24' },
    slate: { accent: '169 186 224', 'accent-dark': '184 198 230', 'accent-soft': '42 44 55', 'accent-ink': '195 207 233', wordmark: '243 242 247', mark: '58 63 77' },
  },
}

/** The words a base draws on `leave` (the call's Leave): the stylesheet's --on-leave, which a theme file cannot set. */
export const THEME_BASE_ON_LEAVE: Record<ThemeBase, string> = { light: '255 255 255', dark: '255 255 255', midnight: '20 6 10' }

/**
 * A base as the page has it with one accent picked: every color token's
 * value, before a theme file sets anything.
 */
export function baseTokens(base: ThemeBase, accent: Accent): Record<ColorToken, string> {
  return { ...THEME_BASE_TOKENS[base], ...THEME_ACCENT_TOKENS[base][accent] } as Record<ColorToken, string>
}
