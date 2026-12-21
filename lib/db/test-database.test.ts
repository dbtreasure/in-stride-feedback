import { describe, expect, it } from "vitest";
import { databaseTarget } from "../../e2e/support/env.mjs";

const DATABASE_URL = "postgres://tester@127.0.0.1:54329/example_dev";

describe("local test databases", () => {
  it("prepares and tests the same isolated database per checkout by default", () => {
    const target = databaseTarget("test", { DATABASE_URL }, "/repo");
    expect(target.name).toMatch(/^in_stride_feedback_[a-f0-9]+_test$/);
    expect(target.url).toBe(`postgres://tester@127.0.0.1:54329/${target.name}`);
    expect(target.maintenanceUrl).toBe("postgres://tester@127.0.0.1:54329/postgres");
    expect(databaseTarget("test", { DATABASE_URL }, "/repo")).toEqual(target);
    expect(databaseTarget("test", { DATABASE_URL }, "/second").name).not.toBe(target.name);
  });

  it("honors a safe explicit name up to the PostgreSQL identifier limit", () => {
    const name = "a".repeat(58) + "_test";
    const target = databaseTarget("test", { DATABASE_URL, TEST_DATABASE_NAME: name });
    expect(target.url).toBe(`postgres://tester@127.0.0.1:54329/${name}`);
  });

  it.each(["", "real_dev", "browser_e2e", "1start_test", "a-b_test", "a;drop_test", "a".repeat(59) + "_test"])(
    "refuses an invalid or truncatable TEST_DATABASE_NAME %j",
    (TEST_DATABASE_NAME) => {
      expect(() => databaseTarget("test", { DATABASE_URL, TEST_DATABASE_NAME })).toThrow(/TEST_DATABASE_NAME/);
    },
  );

  it("keeps browser resets out of the database suite's namespace", () => {
    expect(() => databaseTarget("e2e", { DATABASE_URL, E2E_DATABASE_NAME: "db_test" })).toThrow(/E2E_DATABASE_NAME/);
  });

  it.each([
    "postgres://remote.example/app_dev",
    "postgres://127.0.0.1/app_dev?host=remote.example",
    "postgres://localhost/app_dev?host=%2Ftmp",
    "socket://localhost/app_dev",
    "postgres://localhost/",
    "postgres://localhost/my_test",
    "postgres://localhost/my%5Ftest",
    "postgres://localhost/browser_e2e",
    "postgres://localhost/" + "a".repeat(58) + "_test_dev",
  ])("refuses unsafe development URLs before connecting (%s)", (url) => {
    expect(() => databaseTarget("test", {
      DATABASE_URL: url,
      TEST_DATABASE_NAME: "my_test",
      E2E_DEVELOPMENT_DATABASE_URL: DATABASE_URL,
    })).toThrow(/DATABASE_URL/);
  });
});
