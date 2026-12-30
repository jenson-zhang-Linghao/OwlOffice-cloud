type Snapshot = { blob: Blob; commit: () => void }
type CloudFrame = Window &
  typeof globalThis & {
    owlOpen?: (
      file: File,
      readOnly: boolean,
      save: () => void,
    ) => Promise<{
      dirty: () => boolean
      snapshot: () => Promise<Snapshot | undefined>
    }>
  }
export const frameEditors: Record<string, string> = {
  md: 'markdown',
  pdf: 'pdf',
  vsdx: 'flow',
  xmind: 'mind',
}

// The four standalone editors own their DOM and key bindings. Keep requests,
// version checks and save acknowledgement in the same host as the Office SDKs.
export async function mountFrame(
  container: HTMLElement,
  editor: string,
  file: File,
  readOnly: boolean,
  save: () => void,
) {
  const frame = document.createElement('iframe')
  frame.title = file.name
  frame.src = import.meta.env.BASE_URL + 'editors/' + editor + '/index.html?lang=zh-CN'
  frame.style.visibility = 'hidden'
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(Error('编辑器加载超时')), 30000)
    frame.onload = () => {
      clearTimeout(timeout)
      resolve()
    }
    frame.onerror = () => {
      clearTimeout(timeout)
      reject(Error('编辑器资源不可用'))
    }
    container.replaceChildren(frame)
  })
  const child = frame.contentWindow as CloudFrame
  const open = child?.owlOpen
  if (!open) throw Error('编辑器未就绪，请检查构建产物')
  // JSZip checks ArrayBuffer with instanceof, so the editor must own the File.
  const input = new child.File([file], file.name, { type: file.type, lastModified: file.lastModified })
  const api = await open(input, readOnly, save)
  frame.style.visibility = 'visible'
  let snapshot: Snapshot | undefined
  return {
    destroy: () => frame.remove(),
    get dirty() {
      return !readOnly && api.dirty()
    },
    async exportFile() {
      snapshot = await api.snapshot()
      return snapshot?.blob
    },
    committed() {
      snapshot?.commit()
      snapshot = undefined
    },
  }
}
