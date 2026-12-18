/**
 * Whether a request's user agent is a program rather than a person (0.9.19): search engines' crawlers, the bots that
 * draw a link's preview in a chat app (Discord, Slack, Telegram, WhatsApp, Facebook's, X's), monitors, command-line
 * tools and headless browsers. An empty user agent counts as one: every browser sends something. An app's own browser
 * (Pinterest's, Snapchat's) is a person and isn't named here; its crawler says "bot". Only this answer travels on the
 * bus (page.served, page.pressed); the user agent itself never does.
 */
const CRAWLER = new RegExp([
  // The words most of them carry. "bot" as a word or before what ends a crawler's name ("Name-Bot/1.0", "NameBot;",
  // "NameBot (+https://…"), not inside a device's name ("CUBOT X30")
  '\\bbot\\b', 'bot[/;:)+]', 'bot \\(\\+?https?:', 'crawl', 'spider', 'slurp', 'scrap', 'fetch', 'preview', 'monitor', 'checker', 'validator', 'archiver',
  // Search engines and their tools
  'googlebot', 'google-inspectiontool', 'googleother', 'adsbot', 'mediapartners', 'bingbot', 'bingpreview', 'duckduckbot', 'duckassist',
  'baiduspider', 'sogou', 'exabot', 'seznam', 'petalbot', 'applebot', 'qwantify', 'mojeek', 'ahrefs', 'semrush', 'mj12bot', 'dotbot',
  'gptbot', 'chatgpt-user', 'oai-searchbot', 'claudebot', 'claude-web', 'anthropic-ai', 'perplexity', 'ccbot', 'bytespider', 'amazonbot', 'meta-externalagent',
  // Link previews in chat and social apps
  'discordbot', 'slackbot', 'slack-imgproxy', 'telegrambot', 'whatsapp', 'facebookexternalhit', 'facebookcatalog', 'twitterbot', 'linkedinbot',
  'redditbot', 'skypeuripreview', 'embedly', 'iframely', 'mastodon', 'akkoma', 'pleroma', 'misskey', 'synapse', 'line-poker',
  'kakaotalk-scrap', 'vkshare', 'outbrain', 'quora link preview', 'bitlybot', 'nuzzel', 'w3c_validator',
  // Tools and libraries
  'curl', 'wget', 'httpie', 'python-requests', 'python-urllib', 'aiohttp', 'httpx', 'go-http-client', 'okhttp', 'java/', 'apache-httpclient',
  'libwww', 'lwp-', 'node-fetch', 'axios', 'undici', 'got ', 'ruby', 'php/', 'guzzle', 'postman', 'insomnia', 'feedfetcher', 'rss', 'uptime', 'pingdom',
  // Browsers nobody is sitting at
  'headless', 'phantomjs', 'puppeteer', 'playwright', 'selenium', 'webdriver', 'lighthouse', 'pagespeed', 'gtmetrix',
].join('|'), 'i')

export function isCrawler(userAgent: string | string[] | undefined | null): boolean {
  const ua = (Array.isArray(userAgent) ? userAgent[0] : userAgent)?.trim()
  if (!ua) return true
  return CRAWLER.test(ua)
}
