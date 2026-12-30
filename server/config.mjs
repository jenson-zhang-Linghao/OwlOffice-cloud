import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
if (existsSync('.env')) process.loadEnvFile('.env')
export const directory = resolve(process.env.FILES_DIR || '.data/files')
export const connection = process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : { host: process.env.PGHOST || '/tmp', database: process.env.PGDATABASE || 'owloffice_cloud' }
