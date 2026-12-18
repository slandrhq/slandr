import { Fragment, createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { isAppPath, parseDocument, uploadLink, type AttachmentInfo, type DocBlock, type Inline } from '@slandr/shared'
import { ImageViewer } from '../chat/Attachments'
import { CodeBlock } from '../chat/CodeBlock'

// Document Markdown (0.7.2), drawn as the app's own elements: About
// <instance> and pages channels. Never HTML from the text.

// Whether uploads are drawn (0.9.6): a page's pictures shown and its files
// offered as downloads. Off elsewhere (About <instance> is read signed out,
// and uploads are only served to people who can see their channel).
const Uploads = createContext(false)

/** A picture uploaded to the page: shown at a readable size, opened in the viewer when pressed. */
function Picture({ href, alt }: { href: string; alt: string }) {
  const { t } = useTranslation()
  const [viewing, setViewing] = useState(false)
  const [gone, setGone] = useState(false)
  const file = uploadLink(href)
  if (!useContext(Uploads) || !file) return <>{alt}</>
  if (gone) return <span data-app="" className="rounded bg-hover px-1.5 py-0.5 text-[0.875em] text-muted">{t('{{name}} (picture not available)', { name: alt || file.filename })}</span>
  const image: AttachmentInfo = { id: file.id, filename: file.filename, contentType: 'image/webp', bytes: 0, image: true, width: null, height: null, url: href, previewUrl: `${href}?preview=1`, altText: alt || null }
  return (
    <>
      <button type="button" data-app="" onClick={() => setViewing(true)} aria-label={alt ? t('{{alt}}: open the picture', { alt }) : t('Open the picture')} className="my-1 inline-block max-w-full cursor-zoom-in align-top">
        <img data-own="" src={image.previewUrl!} alt={alt} loading="lazy" onError={() => setGone(true)} className="max-h-[560px] max-w-full rounded-xl border border-line" />
      </button>
      {viewing && <ImageViewer images={[image]} start={0} caption={alt || undefined} onClose={() => setViewing(false)} />}
    </>
  )
}

/** A file uploaded to the page: its name, to download. */
function Download({ href, text }: { href: string; text: string }) {
  const { t } = useTranslation()
  const file = uploadLink(href)!
  return (
    <a href={href} data-app="" download={file.filename} title={t('Download {{file}}', { file: file.filename })}
      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 align-middle text-[0.9em] font-semibold text-accent no-underline hover:bg-hover">
      <svg className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14" /></svg>
      <span data-own="" className="truncate">{text}</span>
    </a>
  )
}

/** A link to an upload, where uploads are drawn; else its words. */
function UploadLink({ href, text }: { href: string; text: string }) {
  return useContext(Uploads) ? <Download href={href} text={text} /> : <>{text}</>
}

function Spoiler({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const [shown, setShown] = useState(false)
  return (
    <span data-app="" role="button" tabIndex={0} aria-pressed={shown} aria-label={shown ? undefined : t('Spoiler, press to show')}
      onClick={() => setShown(!shown)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShown(!shown) } }}
      className={`cursor-pointer rounded px-1 ${shown ? 'bg-hover' : 'bg-ink-soft text-transparent [&_*]:invisible'}`}>
      <span data-own="">{children}</span>
    </span>
  )
}

/** A task's box in a list: ticked or not, said as Done or Not done (a component, for its words' language) */
function TaskMark({ done }: { done: boolean }) {
  const { t } = useTranslation()
  return (
    <span role="img" data-app="" aria-label={done ? t('Done') : t('Not done')}
      className={`mt-[0.3em] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-5 border ${done ? 'border-accent bg-accent text-on-accent' : 'border-edge bg-surface'}`}>
      {done && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
    </span>
  )
}

const linkClass = 'text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent'

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text': return <Fragment key={i}>{n.text}</Fragment>
      case 'bold': return <strong key={i} className="font-bold">{inline(n.children)}</strong>
      case 'italic': return <em key={i}>{inline(n.children)}</em>
      case 'strike': return <s key={i}>{inline(n.children)}</s>
      case 'spoiler': return <Spoiler key={i}>{inline(n.children)}</Spoiler>
      case 'code': return <code key={i} className="rounded bg-hover px-1 py-px font-mono text-[0.875em] [font-variant-ligatures:none]">{n.text}</code>
      case 'mention': return null
      case 'link':
        // A picture or a file uploaded here; a path in the app opens here; anything else in a new tab. A path that isn't
        // one in the app (`/\host` reads as another site) is its text, plain (0.10.0, S74).
        if (n.image) return <Picture key={i} href={n.href} alt={n.text} />
        if (uploadLink(n.href)) return <UploadLink key={i} href={n.href} text={n.text} />
        if (n.href.startsWith('/') && !isAppPath(n.href)) return <Fragment key={i}>{n.text}</Fragment>
        return n.href.startsWith('/')
          ? <Link key={i} to={n.href} className={linkClass}>{n.text}</Link>
          : <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow" className={`${linkClass} break-words`}>{n.text}</a>
    }
  })
}

const headings = {
  1: 'mt-9 mb-3 font-display text-[30px] font-semibold leading-tight tracking-tight first:mt-0',
  2: 'mt-8 mb-2.5 font-display text-[26px] font-semibold leading-tight tracking-tight first:mt-0',
  3: 'mt-6 mb-2 font-display text-[21px] font-semibold leading-snug first:mt-0',
  4: 'mt-5 mb-1.5 text-[17px] font-bold first:mt-0',
} as const

function block(b: DocBlock, i: number, headingBase: number): ReactNode {
  switch (b.t) {
    case 'heading': {
      // The page has its own title: # in the text is the next level down.
      const Tag = `h${Math.min(b.level + headingBase - 1, 6)}` as 'h2'
      return <Tag key={i} className={headings[b.level]}>{inline(b.children)}</Tag>
    }
    case 'paragraph': return <p key={i} className="mb-4 break-words">{inline(b.children)}</p>
    case 'quote': return (
      <blockquote key={i} className="mb-4 border-l-[3px] border-edge pl-4 text-ink-soft [&>*:last-child]:mb-0">
        {b.children.map((c, k) => block(c, k, headingBase))}
      </blockquote>
    )
    case 'list': {
      const tasks = b.items.some((it) => it.checked !== undefined)
      if (tasks) {
        return (
          <ul key={i} className="mb-4 space-y-1.5">
            {b.items.map((it, k) => (
              <li key={k} className="flex items-start gap-2.5">
                {it.checked === undefined
                  ? <span className="mt-[0.7em] h-1.5 w-1.5 shrink-0 rounded-full bg-muted" aria-hidden="true" />
                  : <TaskMark done={it.checked} />}
                <span className={`min-w-0 whitespace-pre-line break-words ${it.checked ? 'text-muted line-through decoration-muted/60' : ''}`}>{inline(it.children)}</span>
              </li>
            ))}
          </ul>
        )
      }
      const Tag = b.ordered ? 'ol' : 'ul'
      return (
        <Tag key={i} start={b.ordered && b.start !== 1 ? b.start : undefined}
          className={`mb-4 space-y-1.5 pl-6 marker:text-muted ${b.ordered ? 'list-decimal' : 'list-disc'}`}>
          {b.items.map((it, k) => <li key={k} className="whitespace-pre-line break-words pl-1">{inline(it.children)}</li>)}
        </Tag>
      )
    }
    case 'code': return <CodeBlock key={i} text={b.text} lang={b.lang} preClassName="mb-4 max-w-full overflow-x-auto rounded-10 border border-line bg-[rgb(var(--panel))] px-4 py-3" codeClassName="font-mono text-[14px] leading-relaxed" />
    case 'rule': return <hr key={i} className="my-7 border-0 border-t border-line" />
    case 'table': return (
      <div key={i} className="mb-5 max-w-full overflow-x-auto rounded-12 border border-line">
        <table className="w-full border-collapse text-[15px]">
          <thead className="bg-sidebar">
            <tr>{b.head.map((c, k) => <th key={k} style={{ textAlign: b.align[k] ?? 'left' }} className="border-b border-line px-3.5 py-2.5 font-semibold">{inline(c)}</th>)}</tr>
          </thead>
          <tbody>
            {b.rows.map((row, r) => (
              <tr key={r} className="border-b border-line last:border-0">
                {row.map((c, k) => <td key={k} style={{ textAlign: b.align[k] ?? 'left' }} className="px-3.5 py-2.5 align-top">{inline(c)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
}

/**
 * A document's Markdown, drawn. `headingBase` is the level a # heading
 * becomes (2 under a page's own h1). `uploads`: its pictures are shown and
 * its files offered (pages).
 */
export function Document({ source, headingBase = 2, className = '', uploads = false }: { source: string; headingBase?: number; className?: string; uploads?: boolean }) {
  const blocks = useMemo(() => parseDocument(source), [source])
  return (
    <Uploads.Provider value={uploads}>
      {/* data-own (0.9.20): a page's, a server's welcome and rules or the front page's words as their people wrote them
          (browser-languages leaves them out); the app's words inside them are data-app (a spoiler's label, a
          picture's button, a download's title, a task's Done) */}
      <div data-own="" className={`text-[16px] leading-[1.65] text-ink [font-variant-ligatures:no-contextual] md:text-[17px] ${className}`}>
        {blocks.map((b, i) => block(b, i, headingBase))}
      </div>
    </Uploads.Provider>
  )
}
