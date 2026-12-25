import * as stylex from '@stylexjs/stylex'

export const color = stylex.defineVars({
  page: 'light-dark(#ffffff, #1b1b1c)',
  raised: 'light-dark(#ffffff, #262628)',
  text: 'light-dark(#1f1f1f, #e6e6e6)',
  quiet: 'light-dark(#6a6a6a, #9d9d9d)',
  line: 'light-dark(#e7e7e7, #323234)',
  strong: 'light-dark(#cfcfcf, #4a4a4d)',
  hover: 'light-dark(#f4f4f4, #252527)',
  selected: 'light-dark(#ebebeb, #303033)',
  accent: 'light-dark(#2563b0, #8bbcf5)',
  accentWash: 'light-dark(#e8f0fb, #22324a)',
  added: 'light-dark(#e8f5e9, #1c3323)',
  removed: 'light-dark(#fcebeb, #402325)',
  addedText: 'light-dark(#2a7237, #8fcf9a)',
  removedText: 'light-dark(#a83232, #f0a0a0)',
  keyword: 'light-dark(#6b4fbb, #b7a5f0)',
  string: 'light-dark(#2a7237, #8fcf9a)',
  type: 'light-dark(#2563b0, #8bbcf5)',
})

export const font = stylex.defineVars({
  sans: 'system-ui, sans-serif',
  mono: 'ui-monospace, "Cascadia Code", Consolas, Menlo, monospace',
})
