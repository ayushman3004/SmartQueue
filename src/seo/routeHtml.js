import { businessHero, canonicalUrl, escapeHtml, guidePages, homeHero, renderGuide } from './publicPages.js'

function renderPublicLanding(page) {
  const hero = page.path === '/' ? homeHero : page.path === '/business' ? businessHero : null
  if (!hero) return ''
  const links = [
    ['/', 'Home'], ['/business', 'For clinics'], ['/about', 'About us'],
    ...guidePages.map(guide => [guide.path, guide.title]), ['/support', 'Support'],
  ]
  return `<main class="mx-auto w-full max-w-4xl px-6 py-12 sm:py-20 text-zinc-900"><h1 class="text-4xl sm:text-5xl font-bold tracking-tight mb-6">${escapeHtml(hero.headlineLines.join(' '))}</h1><p class="text-lg text-zinc-600 leading-relaxed mb-12">${escapeHtml(hero.summary)}</p><nav aria-label="Explore serveQ" class="flex flex-wrap gap-6 text-sm font-semibold">${links.filter(([path]) => path !== page.path).map(([path, label]) => `<a href="${escapeHtml(path)}">${escapeHtml(label)}</a>`).join('')}</nav></main>`
}

export function routeHtml(html, page, indexable = true) {
  const url = canonicalUrl(page.path)
  const title = `${page.title} | serveQ`
  const replacements = {
    'description': page.description,
    'robots': indexable ? 'index, follow' : 'noindex, follow',
    'og:url': url, 'og:title': title, 'og:description': page.description,
    'twitter:title': title, 'twitter:description': page.description,
  }
  let result = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<link rel="canonical"[^>]*\/>/, `<link rel="canonical" href="${escapeHtml(url)}" />`)
    // Old 308 host redirects can remain in browser caches after deployment.
    // Keep entry URLs relative and give them fresh cache keys on both hosts.
    .replace(/\b(src|href)="(\/assets\/[^"?]+)"/g, '$1="$2?v=host-fix-1"')
  for (const [name, value] of Object.entries(replacements)) {
    const pattern = new RegExp(`(<meta (?:name|property)="${name}"\\s+content=")[^"]*("\\s*\\/?>)`)
    result = result.replace(pattern, (_, before, after) => `${before}${escapeHtml(value)}${after}`)
  }
  const content = page.sections ? renderGuide(page) : indexable ? renderPublicLanding(page) : ''
  if (content) result = result.replace('<div id="root"></div>', () => `<div id="root">${content}</div>`)
  if (!indexable) result = result.replace(/<link rel="canonical"[^>]*\/>/, '')
  return result
}

