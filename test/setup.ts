// Test preload: point every Prisma client at the isolated test database.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://polify:polify@localhost:54329/polify_test";
