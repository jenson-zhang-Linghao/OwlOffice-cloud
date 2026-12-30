import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../server/store.mjs'
import { connection } from '../server/config.mjs'
export async function temporaryStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'owl-test-'))
  const schema = 'test_' + randomBytes(8).toString('hex').replace(/[0-9]/g, 'x')
  const db = await createStore({ connection, directory, schema, inviteOnly: false })
  t.after(async () => {
    await db.close()
    const client = new pg.Client(connection)
    await client.connect()
    await client.query('DROP SCHEMA ' + schema + ' CASCADE')
    await client.end()
    await rm(directory, { recursive: true })
  })
  return { db, directory, schema }
}
