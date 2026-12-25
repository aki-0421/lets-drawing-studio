/** Keep the page from behaving like a website, where a reload would lose the work on screen. */
export function behaveLikeAnApp() {
  window.addEventListener("contextmenu", (e) => {
    const element = e.target instanceof Element ? e.target : null
    const copying = element?.closest(".selectable") && !getSelection()?.isCollapsed
    if (!copying && !element?.closest("input, textarea")) e.preventDefault()
  })
  window.addEventListener(
    "keydown",
    (e) => {
      const command = e.metaKey || e.ctrlKey
      // Reload, print, find, downloads and source view.
      if (["F3", "F5", "F7"].includes(e.key) || (command && !e.altKey && /^[rpfgju]$/i.test(e.key))) e.preventDefault()
    },
    { capture: true },
  )
}

/** Whether keys go into a text right now. Sliders and switches are inputs as well, but take no text. */
export function typing(): boolean {
  const e = document.activeElement
  if (!(e instanceof HTMLElement)) return false
  if (e instanceof HTMLInputElement) return !["range", "checkbox", "radio", "button", "color", "file"].includes(e.type)
  return e.isContentEditable || e.tagName === "TEXTAREA" || e.tagName === "SELECT"
}
