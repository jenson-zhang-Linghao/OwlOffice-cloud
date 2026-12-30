import { createStore } from './store.mjs'
import { directory, connection } from './config.mjs'
import { createCloudServer } from './http.mjs'
const port = Number(process.env.PORT || 5180)
const store = await createStore({ directory, connection })
const server = await createCloudServer(store, { port, dev: process.argv.includes('--dev') })
server.listen(port, '127.0.0.1', () => console.log('OwlOffice 云文档 http://127.0.0.1:' + port))

async function stop() {
  server.close()
  await server.closeBlocks()
  await store.close()
  process.exit(0)
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
