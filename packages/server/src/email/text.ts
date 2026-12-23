import { textOfHtml } from '../messages/service.ts'
import { renderTextResult, type RenderResult, type TemplateContext } from './render.ts'

/**
 * The plain-text part of a template email — #175. Every template email leaves
 * as `multipart/alternative`, so mail filters and text-only readers get a real
 * `text/plain` part. The operator's own text source when they wrote one,
 * rendered against the same lead; otherwise the rendered HTML, reduced to
 * text with each link's target kept. An override that renders to nothing
 * (every line behind a false `{{#if}}`) falls back too: a blank text part
 * beside a full HTML one would be worse than the generated one.
 */
export function templateTextResult(
  textSource: string | null,
  renderedHtml: string,
  context: TemplateContext,
): RenderResult {
  if (textSource !== null) {
    const rendered = renderTextResult(textSource, context)
    if (!rendered.ok) return rendered
    const trimmed = rendered.value.trim()
    if (trimmed !== '') return { ok: true, value: trimmed }
  }
  return { ok: true, value: generatedText(renderedHtml) }
}

/** For the send paths, which have nobody to show a complaint to: the generated text then. */
export function templateText(textSource: string | null, renderedHtml: string, context: TemplateContext): string {
  const result = templateTextResult(textSource, renderedHtml, context)
  if (result.ok) return result.value
  console.error('email plain-text template failed to render', result.error)
  return generatedText(renderedHtml)
}

/**
 * HTML as text, links kept as `label (url)`. Run over a body's Handlebars
 * source rather than its output, it gives the editor a starting point for a
 * hand-written text part with every `{{variable}}` still in place.
 */
export function generatedText(html: string): string {
  return textOfHtml(html, { email: true })
}
