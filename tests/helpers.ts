import { openDatabase } from '../src/main/db/connection'

export const memDb = () => openDatabase(':memory:')
