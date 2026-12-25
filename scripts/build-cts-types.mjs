#!/usr/bin/env node
// Mirror every `dist/**/*.d.ts` to a sibling `dist/**/*.d.cts` so the
// CJS branch of the `exports` map in package.json resolves to a real file
// when consumers use TypeScript's `nodenext` / `node16` module resolution.
//
// vite-plugin-dts only emits `.d.ts`. Without this step, attw flags
// `Cannot read properties of undefined (reading 'filename')` on the CJS
// type entries, and downstream TS projects that `require()` the SDK see
// "Cannot find type declarations" errors.
//
// CJS declarations must reference their sibling CJS declarations, not the ESM
// graph. Rewrite relative module references only; bare dependencies, arbitrary
// string literal types and the original ESM declarations remain unchanged.
// Source maps remain best-effort copies, as before this graph correction.

import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))
const distDir = join(here, '..', 'dist')

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await walk(full)))
    } else {
      files.push(full)
    }
  }
  return files
}

function commonJsReference(value) {
  if (!value.startsWith('./') && !value.startsWith('../')) return value
  if (value.endsWith('.d.ts')) return value.slice(0, -5) + '.d.cts'
  if (value.endsWith('.js')) return value.slice(0, -3) + '.cjs'
  return value
}

function commonJsDeclaration(source, filename) {
  const parsed = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true)
  const edits = []
  function moduleSpecifier(node) {
    if (!node || !ts.isStringLiteral(node)) return
    const changed = commonJsReference(node.text)
    if (changed !== node.text)
      edits.push({ start: node.getStart(parsed), end: node.end, value: JSON.stringify(changed) })
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      moduleSpecifier(node.moduleSpecifier)
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      moduleSpecifier(node.argument.literal)
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      moduleSpecifier(node.moduleReference.expression)
    else if (ts.isModuleDeclaration(node)) moduleSpecifier(node.name)
    ts.forEachChild(node, visit)
  }
  visit(parsed)
  for (const reference of parsed.referencedFiles) {
    const changed = commonJsReference(reference.fileName)
    if (changed !== reference.fileName)
      edits.push({ start: reference.pos, end: reference.end, value: changed })
  }
  for (const edit of edits.sort((a, b) => b.start - a.start))
    source = source.slice(0, edit.start) + edit.value + source.slice(edit.end)
  return source
}

try {
  const files = await walk(distDir)
  let mirroredDts = 0
  let mirroredMap = 0
  for (const file of files) {
    if (file.endsWith('.d.ts')) {
      await fs.writeFile(
        file.replace(/\.d\.ts$/, '.d.cts'),
        commonJsDeclaration(await fs.readFile(file, 'utf8'), file),
      )
      mirroredDts += 1
    } else if (file.endsWith('.d.ts.map')) {
      await fs.copyFile(file, file.replace(/\.d\.ts\.map$/, '.d.cts.map'))
      mirroredMap += 1
    }
  }
  console.log(`build-cts-types: mirrored ${mirroredDts} .d.ts → .d.cts (+${mirroredMap} maps)`)
} catch (err) {
  console.error('build-cts-types failed:', err.message)
  process.exit(1)
}
