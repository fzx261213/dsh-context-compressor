import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const NS = 'dsh-context-compressor'
const clientFile = new URL('../client.js', import.meta.url)
const packageFile = new URL('../package.json', import.meta.url)

function makeReactStub() {
  return {
    createElement: (...args) => args,
    useId: () => 'test-id',
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
  }
}

function bindLocale(dictionaries, namespace) {
  return (key, params) => {
    let text = dictionaries[namespace]?.zh?.[key]
    if (typeof text !== 'string') return key
    if (params) {
      text = text.replace(/\{(\w+)\}/g, (match, name) =>
        params[name] === undefined ? match : String(params[name]),
      )
    }
    return text
  }
}

test('client module registers settings section and matching icon with complete dictionaries', async () => {
  const previousWindow = globalThis.window
  let spec
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        spec = value
      },
    },
  }
  try {
    const url = new URL(clientFile.href)
    url.searchParams.set('test', String(Date.now()))
    await import(url.href)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  assert.ok(spec)
  assert.equal(spec.id, NS)
  assert.equal(typeof spec.factory, 'function')

  const ReactStub = makeReactStub()
  const module = spec.factory((id) => {
    assert.equal(id, 'react')
    return ReactStub
  })
  assert.deepEqual(module.inject, ['slots', 'locale'])
  assert.equal(typeof module.apply, 'function')

  const dictionaries = {}
  const registrations = []
  let effects = 0
  const ctx = {
    effect(fn) {
      effects += 1
      return fn()
    },
    locale: {
      register(namespace, value) {
        dictionaries[namespace] = value
        return () => {}
      },
      bind(namespace) {
        return bindLocale(dictionaries, namespace)
      },
    },
    slots: {
      inject(_name, callback) {
        callback()
        return () => {}
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  module.apply(ctx)
  assert.equal(effects, 1)
  assert.deepEqual(Object.keys(dictionaries), [NS])
  const { zh, en } = dictionaries[NS]
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  assert.equal(zh.nav, '上下文压缩')

  const t = bindLocale(dictionaries, NS)
  const source = fs.readFileSync(clientFile, 'utf8')
  const usedKeys = new Set([...source.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map((match) => match[1]))
  for (const dynamicKey of ['saved', 'loadFailed', 'saveFailed']) usedKeys.add(dynamicKey)
  for (const key of usedKeys) {
    assert.equal(typeof zh[key], 'string', `missing zh key: ${key}`)
    assert.equal(typeof en[key], 'string', `missing en key: ${key}`)
  }
  assert.match(t('thresholdDesc', { min: 10, max: 95, defaultValue: 15 }), /10–95/)
  assert.match(t('thresholdDesc', { min: 10, max: 95, defaultValue: 15 }), /15%/)
  assert.equal(t('thresholdRestore', { value: 15 }), '恢复 15%')

  assert.equal(registrations.length, 2)
  const section = registrations.find((item) => item.options.name === 'settings.section')
  const icon = registrations.find((item) => item.options.name === 'settings.section.icon')
  assert.ok(section)
  assert.ok(icon)
  assert.equal(section.options.id, 'context-compressor')
  assert.equal(icon.options.id, 'context-compressor')
  assert.equal(section.options.locale, NS)
  assert.equal(section.options.order, 60)
  assert.equal(icon.options.order, 60)
  assert.equal(typeof section.component, 'function')
  assert.equal(typeof icon.component, 'function')
  assert.equal(section.options.label(), '上下文压缩')
})

test('package manifest exposes the Web client and v0.1.3 metadata', () => {
  const manifest = JSON.parse(fs.readFileSync(packageFile, 'utf8'))
  assert.equal(manifest.version, '0.1.3')
  assert.equal(manifest.main, 'lib/index.js')
  assert.equal(manifest.exports['./client'], './client.js')
  assert.ok(manifest.files.includes('client.js'))
  assert.equal(manifest.repository.url, 'https://github.com/fzx261213/dsh-context-compressor.git')
  assert.equal(manifest.homepage, 'https://github.com/fzx261213/dsh-context-compressor#readme')
  assert.equal(manifest.bugs.url, 'https://github.com/fzx261213/dsh-context-compressor/issues')
  assert.deepEqual(manifest.dsh.client, {
    platform: 'web',
    immediately: true,
    inject: [
      '@deepseek-ai/dsh-client-ui-settings',
      '@deepseek-ai/dsh-client-locale',
    ],
  })
})
