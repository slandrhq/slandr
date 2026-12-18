/**
 * What the server and the app have to agree on, written once: the Zod
 * schemas for everything sent between them, the socket events' names, the
 * permission bits, and the code both must run the same way (chat Markdown,
 * link matching, documents). The app checks a form with the very schema the
 * server checks the request with, so the two can't drift apart.
 *
 * There are two packages on purpose. This one is part of Slandr (AGPL) and
 * changes whenever the app does. packages/interface holds only what
 * programs outside Slandr see (the documented API's shapes, webhooks,
 * theme files) and is MIT, so a bot, an integration or a theme can use
 * those definitions under any license. Anything outside programs depend on
 * goes there, and is re-exported below where the app needs it too.
 */
export * from './schemas/user.js'
export * from './schemas/server.js'
export * from './schemas/channel.js'
export * from './schemas/message.js'
export * from './schemas/invite.js'
export * from './schemas/instance.js'
export * from './schemas/role.js'
export * from './schemas/transfer.js'
export * from './schemas/mention.js'
export * from './schemas/email.js'
export * from './schemas/friends.js'
export * from './constants/events.js'
export * from './constants/permissions.js'
export * from './constants/instancePermissions.js'
export * from './schemas/moderation.js'
export * from './schemas/dm.js'
export * from './schemas/search.js'
export * from './schemas/voice.js'
export * from './markdown.js'
export * from './document.js'
export { isAppPath } from './appPath.js'
export * from './linkPreviews.js'
export { htmlToText, stripHidden, discordShowsIcon, steamShowsPicture, dailymotionShowsPicture, twitchShowsPicture, TWITCH_ADULT_LABELS } from './previewText.js'
export * from './schemas/signIn.js'
export * from './schemas/safety.js'
export * from './schemas/filters.js'
export * from './schemas/onboarding.js'
export * from './schemas/pages.js'
export * from './schemas/polls.js'
export * from './schemas/emoji.js'
export * from './schemas/bots.js'
export * from './schemas/demo.js'
export * from './schemas/showcase.js'
export * from './schemas/webhooks.js'
export * from './schemas/events.js'
export * from './schemas/e2ee.js'
export * from './e2eeFormat.js'
export * from './schemas/locks.js'
export * from './schemas/serverThemes.js'
export * from './schemas/home.js'
export * from './schemas/callReports.js'
export * from './schemas/problemReports.js'
export * from './schemas/hosting.js'
export * from './schemas/storage.js'
export * from './schemas/backups.js'
export * from './schemas/host.js'
export * from './offsiteAddress.js'
export * from './badges.js'
export * from './lookalike.js'
// The Public Interface's definitions (MIT, packages/interface): themes and
// webhook posts; the API's shapes stay there (the app has its own).
export { THEME_FORMAT, THEME_TOKENS, THEME_TOKEN_NAMES, THEME_TOKEN_FORMATS, THEME_BASES, THEME_FILE_MAX_BYTES, ThemeColorSchema, ThemeFontSchema, ThemeFileSchema, THEME_PACKAGE_MAX_BYTES, THEME_FONT_MAX_BYTES, THEME_PROPERTIES, ACCENT_TOKENS, THEME_ACCENTS, ThemeAccentsSchema, ThemeAccentShadeSchema, fixesAccent, themeFormatNeeded, themeFormatOf, newerThemeFormat, themeProperties, backdropCss, backdropMarginCss, layerMotion, THEME_TEXTURES, THEME_TEXTURE_NAMES, THEME_TEXTURE_BLENDS, THEME_TEXTURE_AREAS, THEME_LAYER_PLACES, ThemeFeedSchema, feedOnPhone, THEME_CODE_KINDS, THEME_CODE_TOKENS, ThemeCodeSchema, WebhookPostSchema, webhookText, PublicEvents, WebhookEvents, WEBHOOK_EVENT_NAMES, WEBHOOK_PAYLOAD_VERSION, WebhookHeaders, signWebhook, verifyWebhook } from '@slandr/interface'
export type { ThemeTokenName, ThemeBase, ThemeFile, ThemeBackdrop, ThemeTexture, ThemeTextureArea, ThemeTextureName, ThemeFeed, WebhookPost, PublicEvent, WebhookEventName, WebhookEventData, WebhookEvent } from '@slandr/interface'
export { lookAsThemeFile, type ThemeLook } from './themeLook.js'
export { CODE_LANGUAGES, codeLanguage, codeKindOf, codeRuns, CODE_HIGHLIGHT_MAX_CHARS, CODE_HIGHLIGHT_MAX_LINES, type CodeLanguage, type CodeRun, type CodeToken } from './codeTokens.js'
export { THEME_BASE_TOKENS, THEME_ACCENT_TOKENS, THEME_BASE_ON_LEAVE, baseTokens, type AccentToken } from './themeBases.js'
export { themeContrast, themeContrastRatio, themeCodeProperties, themeAccentProperties, bannerScrim, FOCUS_RING_STRENGTH, type ThemeContrast, type ThemeContrastId, type ThemeContrastPair } from './themeContrast.js'
// Banners made in the app (0.9.21): the design's schema in @slandr/interface, its drawing here
export { BANNER_PATTERNS, BANNER_TEXT_MAX, BannerDesignSchema } from '@slandr/interface'
export type { BannerDesign } from '@slandr/interface'
export { bannerSvg, bannerBackground, bannerColors, bannerTile, designOf, mixHex } from './banner.js'
export { dayAhead, dayNumber, dayWords } from './dayWords.js'
export { DASHBOARD, DASHBOARD_WORD } from './pageNames.js'
export { scrubLogLine } from './logScrub.js'
export { DATA_DOWNLOAD_FILES, inDataDownload, type DataDownloadFile } from './dataDownload.js'
export { REPORT_ENV_VALUES, REPORT_LINE_MAX, REPORT_SECTIONS, INSTALL_KINDS, derivedSettings, envNames, installWords, mailWords, memoryWords, renderReport } from './supportReport.js'
export type { InstallKind, ReportSection, ReportSectionId } from './supportReport.js'
// Where Slandr's own source is published (1.0.0): /source, the Source code link, the server's GET /api/instance/source
export { sourceArchiveUrl, sourceHome, isSourceAddress } from './brand.js'
export * from './i18n/index.js'
