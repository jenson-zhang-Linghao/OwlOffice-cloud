// The pinned spreadsheet package exposes only file-level methods. Export its existing
// workspace to the host in memory, without forking the editor or editing node_modules.
export function sheetBridge() {
  return {
    name: 'cloud-sheet-workspace',
    enforce: 'pre',
    transform(source, id) {
      if (!/\/@owloffice\/spreadsheet\/dist-lib\/library-[\w-]+\.js$/.test(id.split('?')[0])) return
      const workspace = source.match(/\b(\w+)\.onRequestComment = \(/)?.[1]
      const batch = source.match(
        /!this\.acceptsInput\(\w+\) \? !1 : \(this\.history\.do\(new (\w+)\(this, \w+\)\), !0\)/,
      )?.[1]
      const loader = source.match(/loadXlsxWorkbook: \w+ \} = await import\(("[^"]+\.js")\)/)?.[1]
      const slot = /\n    exportFile: \w+,\n    setReadOnly:/
      if (!batch || !loader || !workspace || !slot.test(source))
        throw Error('请检查 @owloffice/spreadsheet 版本和工作区接口')
      return {
        code: source.replace(
          slot,
          (match) => `
          workspace: ${workspace},
          writeBatch: entries => ${workspace}.history.do(new ${batch}(${workspace},entries)),
          readBook: async (file,signal) => (await import(${loader})).loadXlsxWorkbook(file,signal),
          serialize: (book) => ${workspace}.writer.write(book),
          adoptBook: (book) => ${workspace}.replaceWorkbook(book,${workspace}.caption,false),
          ${match}`,
        ),
        map: null,
      }
    },
  }
}
