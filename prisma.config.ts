import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// `prisma generate` does not need a database; migrate/deploy commands do.
const url = process.env.DATABASE_URL ?? 'postgresql://placeholder:placeholder@localhost:5432/placeholder';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url,
  },
});
