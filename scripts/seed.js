import { seedDatabase } from '../server/seed.js';
import { db, DB_PATH } from '../server/db.js';

const force = process.argv.includes('--force');
const result = seedDatabase({ force });
console.log(result.seeded ? `Seeded database at ${DB_PATH}:` : 'Database already seeded:', result);
db.close();
