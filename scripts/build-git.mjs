// Builds the Git reader and puts it where the app imports it. Needs Rust with the wasm32-unknown-unknown target.
import { spawnSync } from 'node:child_process'
import { copyFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const crate = fileURLToPath(new URL('../crates/git/', import.meta.url))
const args = ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown', ...process.argv.slice(2)]
// Error messages inside the file name the compiler's own folders, which would otherwise include the builder's home.
const flags = `--remap-path-prefix=${homedir()}=~`
const { status, error } = spawnSync('cargo', args, { cwd: crate, stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags } })
if (error) console.error(`Couldn’t run cargo: ${error.message}`)
if (status !== 0) process.exit(status ?? 1)

const to = new URL('../src/git/git.wasm', import.meta.url)
copyFileSync(new URL('../crates/git/target/wasm32-unknown-unknown/release/git_reader.wasm', import.meta.url), to)
console.log(`git.wasm ${(statSync(to).size / 1000).toFixed(0)} KB`)
