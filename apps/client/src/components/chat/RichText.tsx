import { Fragment, useMemo, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { parseMarkdown, type Block, type Inline } from '@slandr/shared'
import type { Member, MentionRef } from '../../lib/types'
import { CodeBlock } from './CodeBlock'
import { CustomEmoji } from './CustomEmoji'

/** Who a mention names: the member list, else the message's own reference. */
export function mentionLabel(id: string, refs: MentionRef[] | undefined, members: Map<string, Member>) {
  const ref = refs?.find((r) => r.id === id)
  return `@${members.get(id)?.name ?? ref?.name ?? (ref?.deleted ? i18n.t('Deleted User') : i18n.t('someone'))}`
}

/**
 * Hidden until pressed; pressing again hides it (3.15). Its label is the app's words inside someone's own (data-app:
 * browser-languages reads them again), what it hides theirs (data-own).
 */
function Spoiler({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const [shown, setShown] = useState(false)
  return (
    <span
      data-app=""
      role="button"
      tabIndex={0}
      aria-pressed={shown}
      aria-label={shown ? undefined : t('Spoiler, press to show')}
      title={shown ? undefined : t('Spoiler: press to show')}
      onClick={(e) => { e.stopPropagation(); setShown(!shown) }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShown(!shown) } }}
      className={`cursor-pointer rounded px-1 transition-[background-color] ${shown ? 'bg-hover' : 'bg-ink-soft text-transparent [&_*]:invisible'}`}
    >
      <span data-own="">{children}</span>
    </span>
  )
}

interface Ctx { refs: MentionRef[] | undefined; members: Map<string, Member>; me: string | undefined; onAccent: boolean; myRoles?: Set<string>; big?: boolean; mentionMenu?: MentionMenu }
/** A mention of someone opens their menu on a right click (0.9.18): what to spread on it. */
export type MentionMenu = (id: string, name: string) => object

function inline(nodes: Inline[], ctx: Ctx): ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text': return <Fragment key={i}>{n.text}</Fragment>
      case 'bold': return <strong key={i} className="font-bold">{inline(n.children, ctx)}</strong>
      case 'italic': return <em key={i}>{inline(n.children, ctx)}</em>
      case 'strike': return <s key={i}>{inline(n.children, ctx)}</s>
      case 'spoiler': return <Spoiler key={i}>{inline(n.children, ctx)}</Spoiler>
      case 'code': return <code key={i} className={`rounded px-1 py-px font-mono text-[0.875em] [font-variant-ligatures:none] ${ctx.onAccent ? 'bg-black/15' : 'bg-hover'}`}>{withNames(n.text, ctx)}</code>
      case 'link': return (
        <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={(e) => e.stopPropagation()}
          className={`break-all underline underline-offset-2 ${ctx.onAccent ? 'text-inherit' : 'text-accent decoration-accent/40 hover:decoration-accent'}`}>
          {n.text}
        </a>
      )
      case 'emoji': return <CustomEmoji key={i} id={n.id} name={n.name} size={ctx.big ? 44 : 22} />
      case 'mention': {
        // A role (0.7.5): in its color, and yours if you hold it.
        if (n.kind === 'role') {
          const ref = ctx.refs?.find((r) => r.kind === 'role' && r.id === n.id)
          const mine = !!ctx.myRoles?.has(n.id)
          const color = ref?.color ?? undefined
          return (
            <span key={i} data-app={ref?.name ? undefined : ''} className={`rounded px-1 font-semibold ${mine ? 'bg-accent text-on-accent' : ''}`}
              style={mine ? undefined : { color, background: color ? `${color}22` : 'rgb(var(--accent-soft))' }}>
              @{ref?.name ?? i18n.t('deleted-role')}
            </span>
          )
        }
        // @everyone and @here (0.7.5) mention you too.
        const me = n.kind === 'everyone' || n.kind === 'here' || n.id === ctx.me
        const label = n.kind ? `@${n.kind}` : mentionLabel(n.id, ctx.refs, ctx.members)
        // (someone no longer known is named by the app: "Deleted User", "someone")
        const named = !!n.kind || !!ctx.members.get(n.id)?.name || !!ctx.refs?.find((r) => r.id === n.id)?.name
        return (
          <span key={i} data-app={named ? undefined : ''} className={`rounded px-1 font-semibold ${me ? 'bg-accent text-on-accent' : 'bg-accent-soft text-accent-ink'}`}
            {...(!n.kind && ctx.mentionMenu && (ctx.members.has(n.id) || ctx.refs?.some((r) => r.id === n.id && r.name)) ? ctx.mentionMenu(n.id, label.replace(/^@/, '')) : {})}>
            {label}
          </span>
        )
      }
    }
  })
}

// Inside code a mention is just its name, as text.
const withNames = (text: string, ctx: Ctx) => text
  .replace(/<!(everyone|here)>/g, '@$1')
  .replace(/<@&([0-9a-f-]{36})>/g, (_, id: string) => `@${ctx.refs?.find((r) => r.kind === 'role' && r.id === id)?.name ?? i18n.t('deleted-role')}`)
  .replace(/<@([A-Za-z0-9_-]{1,64})>/g, (_, id: string) => mentionLabel(id, ctx.refs, ctx.members))

/** What the app adds at the end of someone's words ("(edited)"): its own words again (data-app) */
const appWords = (trailing: ReactNode) => (trailing ? <span data-app="">{trailing}</span> : trailing)

function block(b: Block, i: number, ctx: Ctx, trailing: ReactNode): ReactNode {
  switch (b.t) {
    // A line of only a server's emoji (0.7.7, up to ten) shows them big.
    case 'paragraph': {
      const only = b.children.every((c) => c.t === 'emoji' || (c.t === 'text' && !c.text.trim()))
      const count = b.children.filter((c) => c.t === 'emoji').length
      return <p key={i} className="whitespace-pre-wrap break-words">{inline(b.children, { ...ctx, big: only && count > 0 && count <= 10 })}{appWords(trailing)}</p>
    }
    case 'quote': return (
      <blockquote key={i} className={`my-0.5 whitespace-pre-wrap break-words border-l-[3px] pl-3 ${ctx.onAccent ? 'border-current' : 'border-edge text-ink-soft'}`}>
        {inline(b.children, ctx)}{appWords(trailing)}
      </blockquote>
    )
    case 'list': {
      const Tag = b.ordered ? 'ol' : 'ul'
      return (
        <Tag key={i} start={b.ordered && b.start !== 1 ? b.start : undefined} className={`my-0.5 break-words pl-6 ${b.ordered ? 'list-decimal' : 'list-disc'} ${ctx.onAccent ? '' : 'marker:text-muted'}`}>
          {b.items.map((item, k) => <li key={k} className="whitespace-pre-wrap pl-0.5">{inline(item, ctx)}{k === b.items.length - 1 && appWords(trailing)}</li>)}
        </Tag>
      )
    }
    case 'code': return (
      <Fragment key={i}>
        {/* In the theme's code colors on the panel color they're checked on (0.9.15); on the accent, one color */}
        <CodeBlock text={withNames(b.text, ctx)} lang={b.lang} colored={!ctx.onAccent} codeClassName="font-mono text-[14px] leading-relaxed"
          preClassName={`my-1 max-w-full overflow-x-auto rounded-10 px-3.5 py-2.5 ${ctx.onAccent ? 'bg-black/15' : 'border border-line bg-[rgb(var(--panel))]'}`} />
        {appWords(trailing)}
      </Fragment>
    )
  }
}

/**
 * A message's text with its formatting (3.15): chat Markdown, links and
 * mentions. `trailing` (the "(edited)" mark) goes at the end of the last line.
 */
export function RichText({ content, refs, members, me, trailing, onAccent = false, className = '', myRoles, mentionMenu }: {
  content: string
  refs?: MentionRef[]
  members: Map<string, Member>
  me: string | undefined
  trailing?: ReactNode
  // Drawn on an accent background (your own direct messages)
  onAccent?: boolean
  className?: string
  // Your roles (0.7.5): their mentions mention you
  myRoles?: Set<string>
  mentionMenu?: MentionMenu
}) {
  // The app's words inside (a name no longer known, deleted-role) are drawn again when the language changes
  useTranslation()
  const blocks = useMemo(() => parseMarkdown(content), [content])
  const ctx: Ctx = { refs, members, me, onAccent, myRoles, mentionMenu }
  return (
    // data-own (0.9.20): someone's own words, never translated (browser-languages leaves them out); the app's words
    // inside them are marked data-app (a spoiler's label, "(edited)", a name no longer known)
    <div data-own="" className={`space-y-1 leading-relaxed [font-variant-ligatures:no-contextual] ${className}`}>
      {blocks.map((b, i) => block(b, i, ctx, i === blocks.length - 1 ? trailing : null))}
    </div>
  )
}
