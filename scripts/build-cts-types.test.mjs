import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const compiler = path.join(root, 'node_modules/typescript/bin/tsc')
const tsRoot = path.dirname(path.dirname(fileURLToPath(import.meta.resolve('typescript'))))
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'sdk-cjs-declarations-'))
  mkdirSync(path.join(dir, 'scripts'))
  mkdirSync(path.join(dir, 'dist'))
  mkdirSync(path.join(dir, 'node_modules'))
  symlinkSync(tsRoot, path.join(dir, 'node_modules/typescript'), 'dir')
  cpSync(
    path.join(root, 'scripts/build-cts-types.mjs'),
    path.join(dir, 'scripts/build-cts-types.mjs'),
  )
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
  return dir
}
function run(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 30000 })
  assert.equal(result.status, 0, result.stdout + result.stderr + String(result.error ?? ''))
}
test('mirrored CJS declarations resolve relative modules for actual Node16 and NodeNext consumers', () => {
  const dir = fixture()
  try {
    writeFileSync(path.join(dir, 'dist/dep.d.ts'), 'export declare class Demo { value: number }\n')
    writeFileSync(path.join(dir, 'dist/dep.js'), 'export class Demo { value=7 }\n')
    writeFileSync(path.join(dir, 'dist/dep.cjs'), 'exports.Demo=class Demo { value=7 };\n')
    writeFileSync(path.join(dir, 'dist/types.d.ts'), 'export interface Token { id:string }\n')
    writeFileSync(
      path.join(dir, 'dist/ambient.d.ts'),
      'interface DeclarationFixture { count:number }\n',
    )
    const declaration = `/// <reference path="./ambient.d.ts" />
import {Demo} from './dep.js';
import type {EventEmitter} from 'node:events';
export {Demo} from './dep.js';
export type {Token} from './types.js';
export type Lazy=import('./dep.js').Demo;
export type NodeEvent=EventEmitter;
export type Literal='./dep.js';
export type Ambient=DeclarationFixture;
`
    writeFileSync(path.join(dir, 'dist/index.d.ts'), declaration)
    writeFileSync(path.join(dir, 'dist/index.js'), "export {Demo} from './dep.js';\n")
    writeFileSync(path.join(dir, 'dist/index.cjs'), "exports.Demo=require('./dep.cjs').Demo;\n")
    writeFileSync(
      path.join(dir, 'consumer.cts'),
      "import {Demo,type Lazy,type Token,type Literal,type Ambient} from './dist/index.cjs';const value:Lazy=new Demo();const token:Token={id:'fixture'};const literal:Literal='./dep.js';const ambient:Ambient={count:1};void value;void token;void literal;void ambient;\n",
    )
    run(['scripts/build-cts-types.mjs'], dir)
    for (const mode of ['Node16', 'NodeNext'])
      run(
        [
          compiler,
          '--strict',
          '--noEmit',
          '--target',
          'ES2024',
          '--module',
          mode,
          '--moduleResolution',
          mode,
          '--types',
          'node',
          '--typeRoots',
          path.join(root, 'node_modules/@types'),
          'consumer.cts',
        ],
        dir,
      )
    run(
      [
        '-e',
        "require('node:assert/strict').equal(new (require('./dist/index.cjs').Demo)().value,7)",
      ],
      dir,
    )
    const mirrored = readFileSync(path.join(dir, 'dist/index.d.cts'), 'utf8')
    assert.match(mirrored, /reference path=["']\.\/ambient\.d\.cts["']/)
    assert.match(mirrored, /from ["']node:events["']/)
    assert.match(mirrored, /Literal=["']\.\/dep\.js["']/)
    assert.equal(readFileSync(path.join(dir, 'dist/index.d.ts'), 'utf8'), declaration)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
