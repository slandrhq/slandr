import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ServerIconColors, graphemes, serverInitials, type ServerIconColor, type ServerIconStyle } from '@slandr/shared'
import { ICON_SYMBOLS, SERVER_ICON_COLORS } from '../../lib/serverIcon'
import { ServerTile } from '../layout/ServerSwitcher'
import { ColorChip, StyleSwitch, chip, halfLabel } from '../ui/PickerParts'
import { cropAccept } from './ImageCropDialog'

export interface IconChoice {
  iconColor: ServerIconColor | null
  iconLabel: string | null
  iconStyle: ServerIconStyle
}

/**
 * The server icon (4.1): letters or a symbol on a color, or an uploaded
 * image. Until an image is chosen, the color and letters stay the icon.
 * `imageUrl` previews the image (uploaded, or picked and not yet sent).
 * No card (0.9.13): the preview sits beside the name it's made from, which
 * is the caller's own field (`nameField`: its label, its input, any note).
 * The image button is the file picker itself (0103-first-hour-2): the press
 * opens it (a phone's photo picker needs the press itself, never a moment
 * later), and the caller crops the file it hands over; nothing chosen, nothing opens.
 */
export function ServerIconEditor({ name, value, imageUrl, onChange, onChooseImage, disabled, nameField }: {
  name: string
  value: IconChoice
  imageUrl: string | null
  onChange: (change: Partial<IconChoice>) => void
  onChooseImage: (file: File) => void
  disabled?: boolean
  nameField: ReactNode
}) {
  const { t } = useTranslation()
  const [label, setLabel] = useState(value.iconLabel ?? '')
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => setLabel(value.iconLabel ?? ''), [value.iconLabel])
  const initials = serverInitials(name || '?')
  const upload = value.iconStyle === 'upload'
  const count = graphemes(label).length

  const typeLabel = (text: string) => {
    const next = graphemes(text).slice(0, 2).join('')
    setLabel(next)
    onChange({ iconLabel: next.trim() || null })
  }

  return (
    <>
      {/* The preview is as tall as the field with its label: 22 + 6 + 48. From the top, so a note under the field doesn't move it. */}
      <div className="flex items-start gap-5">
        <div className="shrink-0" role="img" aria-label={upload && imageUrl ? t('Icon preview: image') : value.iconColor ? t('Icon preview: {{letters}} on {{color}}', { letters: label || initials, color: t(SERVER_ICON_COLORS[value.iconColor].name) }) : t('Icon preview: {{letters}} on the accent', { letters: label || initials })}>
          <ServerTile current size={76}
            server={{ name: name || '?', iconUrl: imageUrl, iconColor: value.iconColor, iconLabel: label.trim() || null, iconStyle: upload ? 'upload' : 'made' }} />
        </div>
        <div className="min-w-0 flex-1 [&>label]:leading-[22px]">{nameField}</div>
      </div>
      <div role="group" aria-label={t('Server icon')}>
        <StyleSwitch label={t('Icon type')} value={value.iconStyle} disabled={disabled} onChange={(iconStyle) => onChange({ iconStyle })}
          options={[['made', t('Color and letters')], ['upload', t('Upload image')]]} />
        {upload ? (
          <div className="mt-4 flex flex-col items-start gap-2.5 md:flex-row md:items-center md:gap-4">
            <input ref={picker} type="file" accept={cropAccept('icon')} tabIndex={-1} aria-hidden="true" className="sr-only"
              onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onChooseImage(file) }} />
            <button type="button" onClick={() => picker.current?.click()} disabled={disabled}
              className="inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-pill border border-edge px-4 text-sm font-semibold enabled:hover:bg-hover md:h-10">
              {imageUrl ? t('Change image…') : t('Choose an image…')}
            </button>
            <p className="text-[13px] leading-normal text-muted">
              {[t("JPG, PNG, GIF or WebP, up to 8 MB. You'll crop it to a rounded square next."), !imageUrl && t('Until then, your color and letters stay as the icon.')].filter(Boolean).join(' ')}
            </p>
          </div>
        ) : (
          // Two halves that reach both edges, five and six chips across; on a phone they stack, five across each.
          <div className="mt-4 flex flex-col gap-3.5 md:flex-row md:gap-8">
            <div className="min-w-0 md:flex-[5_1_0]">
              <div id="icon-color-title" className={halfLabel}>{t('Color')}</div>
              <div role="radiogroup" aria-labelledby="icon-color-title" className="grid grid-cols-5 gap-2">
                {ServerIconColors.map((c) => (
                  <ColorChip key={c} name={t(SERVER_ICON_COLORS[c].name)} hex={SERVER_ICON_COLORS[c].hex} ink="text-white"
                    on={value.iconColor === c} disabled={disabled} onPick={() => onChange({ iconColor: c })} />
                ))}
              </div>
            </div>
            <div className="relative min-w-0 md:flex-[6_1_0]">
              <label htmlFor="icon-label" className={halfLabel}>{t('Letters or symbol')}</label>
              <div className="grid grid-cols-5 gap-2 md:grid-cols-6">
                <input id="icon-label" value={label} placeholder={initials} disabled={disabled} autoComplete="off" aria-describedby="icon-label-hint"
                  onChange={(e) => typeLabel(e.target.value)}
                  className={`${chip} col-span-2 box-border w-full min-w-0 border border-edge bg-surface px-2 text-center text-base font-semibold text-ink outline-none placeholder:text-muted focus:border-accent`} />
                {/* Beside the box on a phone; past it, at the end of the label's line, cut short before it would run into the label. */}
                <span id="icon-label-hint" className="col-span-3 flex items-center pl-1 text-[13px] text-muted md:absolute md:right-0 md:top-0 md:block md:max-w-[calc(100%-6.75rem)] md:truncate md:pl-0 md:text-xs md:leading-5">{label ? t('{{typed}} of 2', { typed: count }) : t('Empty uses the initials')}</span>
                {ICON_SYMBOLS.map(([ch, what]) => {
                  const on = label === ch
                  return (
                    <button type="button" key={ch} aria-label={t('Use {{symbol}}', { symbol: t(what) })} aria-pressed={on} disabled={disabled} onClick={() => typeLabel(on ? '' : ch)}
                      className={`${chip} border text-[17px] leading-none ${on ? 'border-accent bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent' : 'border-transparent bg-selected text-ink enabled:hover:bg-track'}`}>{ch}</button>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  )
}
