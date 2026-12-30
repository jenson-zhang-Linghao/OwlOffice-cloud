// Included inside each editor's main module. No login credentials or file paths cross the interface.
function styleFrame(css) {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
}
function prepareFrame(readOnly, save) {
  window.addEventListener(
    'keydown',
    (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !event.shiftKey) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!readOnly) save()
      }
    },
    true,
  )
  for (const type of ['drop', 'dragover', 'dragenter'])
    window.addEventListener(
      type,
      (event) => {
        if (event.dataTransfer?.types.includes('Files')) {
          event.preventDefault()
          event.stopImmediatePropagation()
        }
      },
      true,
    )
}
function lockChanges(allow) {
  for (const type of [
    'click',
    'pointerdown',
    'mousedown',
    'keydown',
    'dblclick',
    'contextmenu',
    'paste',
    'cut',
    'beforeinput',
    'drop',
  ]) {
    window.addEventListener(
      type,
      (e) => {
        if (['click', 'pointerdown', 'mousedown'].includes(type) && e.target.closest?.(allow)) return
        if (
          type === 'keydown' &&
          (((e.metaKey || e.ctrlKey) && e.key === 'c') ||
            e.target.matches?.('input[type="search"],#page-number,#search-query'))
        )
          return
        e.preventDefault()
        e.stopImmediatePropagation()
      },
      true,
    )
  }
}
