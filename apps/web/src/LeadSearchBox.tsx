import { translate } from './i18n/index.ts'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { QuestionIcon, SearchIcon } from './icons.tsx'
import { OPERATOR_HELP, suggest, type SearchChip, type SearchContext, type SuggestionList } from './leadSearch.ts'

/** The shared chrome search shortcut (ol-design §5). */
export const SEARCH_SHORTCUT = '/'

/**
 * True when `/` must type into the focused control instead of jumping to search —
 * same rule as `<ol-search-button>` in ol-chrome.js.
 */
export function isTypingTarget(target: EventTarget | null | undefined): boolean {
  if (target === null || target === undefined || !(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
}

export interface LeadSearchBoxProps {
  value: string
  onChange: (value: string) => void
  /** What the suggestions draw on: funnels, stages, fields of the funnel in view. */
  context: SearchContext
  chips: readonly SearchChip[]
  /** Mistakes are shown once typing settles, not under every keystroke. */
  showErrors: boolean
  onRemove: (chip: SearchChip) => void
}

/**
 * The lead list's one box — ADR-0022. A combobox: typing offers operator names,
 * then their values; the chips underneath say in words what is applied.
 */
export function LeadSearchBox({ value, onChange, context, chips, showErrors, onRemove }: LeadSearchBoxProps) {
  const id = useId()
  const listId = `${id}-suggestions`
  const helpId = `${id}-help`
  const input = useRef<HTMLInputElement>(null)
  const [caret, setCaret] = useState<number | undefined>(undefined)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)

  // ol-design §5: `/` focuses search unless the person is already typing in a field.
  useEffect(() => {
    function onDocumentKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== SEARCH_SHORTCUT || event.metaKey || event.ctrlKey || event.altKey) return
      const path = typeof event.composedPath === 'function' ? event.composedPath() : []
      const target = (path[0] ?? event.target) as EventTarget | null
      if (isTypingTarget(target)) return
      event.preventDefault()
      input.current?.focus()
    }
    document.addEventListener('keydown', onDocumentKeyDown)
    return () => document.removeEventListener('keydown', onDocumentKeyDown)
  }, [])

  const list: SuggestionList | undefined =
    caret === undefined || dismissed ? undefined : suggest(value, caret, context)
  const open = list !== undefined
  const activeIndex = open ? Math.min(active, list.items.length - 1) : -1

  function place(next: string, at: number) {
    onChange(next)
    setCaret(at)
    setActive(0)
    setDismissed(false)
    // After React has written the value back, so the caret lands where it should.
    window.requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(at, at)
    })
  }

  function accept(index: number) {
    if (list === undefined) return
    const item = list.items[index]
    if (item === undefined) return
    // An operator name waits for its value; a finished value gets a space for the next one.
    const tail = value.slice(list.end)
    const spacer = item.insert.endsWith(':') || item.insert.endsWith('.') || tail.startsWith(' ') ? '' : ' '
    const next = `${value.slice(0, list.start)}${item.insert}${spacer}${tail}`
    place(next, list.start + item.insert.length + spacer.length)
  }

  function insertOperator(op: string) {
    const base = value.trimEnd()
    const next = base === '' ? op : `${base} ${op}`
    setHelpOpen(false)
    place(next, next.length)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (event.key === 'ArrowDown' && dismissed) {
        setDismissed(false)
        event.preventDefault()
      }
      return
    }
    if (event.key === 'ArrowDown') {
      setActive((activeIndex + 1) % list.items.length)
      event.preventDefault()
    } else if (event.key === 'ArrowUp') {
      setActive((activeIndex - 1 + list.items.length) % list.items.length)
      event.preventDefault()
    } else if (event.key === 'Enter') {
      accept(activeIndex)
      event.preventDefault()
    } else if (event.key === 'Escape') {
      setDismissed(true)
      event.preventDefault()
    }
  }

  const visibleChips = chips.filter((chip) => showErrors || chip.error === undefined)

  return (
    <div className="lead-search lead-search--nav">
      <div className="lead-search-row">
        <span className="lead-search-glyph" aria-hidden="true">
          <SearchIcon />
        </span>
        <label className="field lead-search-field">
          <span className="field-label">{translate('search', 'search')}</span>
          <input
            ref={input}
            type="search"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open ? `${listId}-${activeIndex}` : undefined}
            aria-describedby={helpOpen ? helpId : undefined}
            aria-keyshortcuts={SEARCH_SHORTCUT}
            autoComplete="off"
            spellCheck={false}
            value={value}
            placeholder={
              context.isSpam ? translate('search', 'placeholderSpam') : translate('search', 'placeholder')
            }
            onChange={(event) => {
              onChange(event.target.value)
              setCaret(event.target.selectionStart ?? event.target.value.length)
              setActive(0)
              setDismissed(false)
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? undefined)}
            onKeyDown={handleKeyDown}
            onBlur={() => setDismissed(true)}
            onFocus={() => setDismissed(false)}
          />
        </label>
        {value === '' && (
          <kbd className="lead-search-shortcut" aria-hidden="true">
            {SEARCH_SHORTCUT}
          </kbd>
        )}
        <button
          type="button"
          className="lead-search-help-toggle"
          aria-expanded={helpOpen}
          aria-controls={helpId}
          aria-label={translate('search', 'operators')}
          title={translate('search', 'operators')}
          onClick={() => setHelpOpen((previous) => !previous)}
        >
          <QuestionIcon />
        </button>
        {open && (
          <ul
            className="lead-search-suggestions"
            id={listId}
            role="listbox"
            aria-label={translate('search', 'suggestions')}
          >
            {list.items.map((item, index) => (
              <li
                key={`${item.insert}-${index}`}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                // Before blur, so the click lands while the list is still there.
                onMouseDown={(event) => {
                  event.preventDefault()
                  accept(index)
                }}
                onMouseEnter={() => setActive(index)}
              >
                <span className="lead-search-suggestion">{item.label}</span>
                {item.hint !== undefined && item.hint !== '' && <span className="muted"> {item.hint}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {helpOpen && (
        <div className="lead-search-help" id={helpId}>
          <p className="muted">
            {translate('search', 'helpBefore')} <code>{translate('search', 'helpExample')}</code>.{' '}
            {translate('search', 'helpAfter')}
          </p>
          <ul>
            {OPERATOR_HELP.filter((entry) => !context.isSpam || entry.spam === true).map((entry) => (
              <li key={entry.op}>
                <button type="button" className="link-button" onClick={() => insertOperator(entry.op)}>
                  <code>{entry.example}</code>
                </button>{' '}
                <span className="muted">{entry.meaning}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {visibleChips.length > 0 && (
        <ul className="lead-search-chips" aria-label={translate('search', 'applied')} aria-live="polite">
          {visibleChips.map((chip) => (
            <li key={`${chip.start}-${chip.end}`} className={chip.error === undefined ? 'chip' : 'chip chip-error'}>
              <span>{chip.error ?? chip.label}</span>
              <button
                type="button"
                className="chip-remove"
                aria-label={translate('search', 'removeChip', { label: chip.label })}
                onClick={() => onRemove(chip)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
