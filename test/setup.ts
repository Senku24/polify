// Test preload: point every Prisma client at the isolated test database.
// Every package with tests preloads this file through its own bunfig.toml, so
// `bun test` from any folder gets the same setup.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://polify:polify@localhost:54329/polify_test";

// Tests delete rows freely, so refuse to run against anything that isn't a *_test database.
const dbName = new URL(process.env.DATABASE_URL).pathname.slice(1);
if (!dbName.endsWith("_test")) {
  throw new Error(`Refusing to run tests against database "${dbName}": the name must end in _test.`);
}
