import fs from 'node:fs/promises'
import path from 'node:path'

const root = path.join(process.cwd(), 'node_modules', 'baileys', 'lib')
const connection = await fs.readFile(path.join(root, 'Utils/validate-connection.js'), 'utf8')
if (!connection.includes('platform: proto.ClientPayload.UserAgent.Platform.MACOS,')) {
  throw new Error('Baileys platform compatibility marker missing')
}

const mutex = await fs.readFile(path.join(root, 'Utils/make-mutex.js'), 'utf8')
const mutexFixed = mutex.includes('const prev = task;')
  || (mutex.includes("from 'async-mutex'") && mutex.includes('runExclusive'))
if (!mutexFixed) throw new Error('Baileys mutex leak fix marker missing')

const messagesSend = await fs.readFile(path.join(root, 'Socket/messages-send.js'), 'utf8')
if (!messagesSend.includes('maxKeys: 1000')) throw new Error('Baileys device cache maxKeys marker missing')

console.log('Baileys patch feature check passed')
