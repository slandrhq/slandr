import { useEffect } from 'react'

/** The tab's title: the page's parts, most specific first, then "Slandr". */
export function useTitle(...parts: (string | null | undefined | false)[]) {
  const title = [...parts.filter(Boolean), 'Slandr'].join(' · ')
  useEffect(() => {
    document.title = title
  }, [title])
}
