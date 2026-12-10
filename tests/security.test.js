const test = require("node:test");
const assert = require("node:assert/strict");

const SecurityUtils = require("../SecurityUtils");

test("flag counters increment, persist reasons, and clear", async () => {
  const store = new SecurityUtils.MemoryAntiCheatStore();
  assert.equal(await store.getFlagCount("dev-1"), 0);
  assert.equal(await store.addFlag("dev-1", "first"), 1);
  assert.equal(await store.addFlag("dev-1", "second"), 2);
  const flags = await store.getFlags("dev-1");
  assert.equal(flags.count, 2);
  assert.equal(flags.reasons.length, 2);
  await store.clearFlags("dev-1");
  assert.equal(await store.getFlagCount("dev-1"), 0);
});

test("round frequency stays inside the rolling one-minute window", async () => {
  const store = new SecurityUtils.MemoryAntiCheatStore();
  const now = Date.now();
  assert.equal(await store.recordRound("dev-2", now - 61_000), 1);
  assert.equal(await store.recordRound("dev-2", now - 30_000), 2);
  assert.equal(await store.recordRound("dev-2", now), 2);
  assert.equal(await store.countRounds("dev-2", 60_000), 2);
});

test("reports are deduplicated per reporter/target/day and count distinct reporters", async () => {
  const store = new SecurityUtils.MemoryAntiCheatStore();
  const first = await store.addReport("reporter-a", "target-1", "aimbot");
  const duplicate = await store.addReport("reporter-a", "target-1", "aimbot again");
  const second = await store.addReport("reporter-b", "target-1", "wallhack");
  assert.equal(first.duplicate, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(second.duplicate, false);

  const stats = await store.getReportStats("target-1", 7);
  assert.equal(stats.reports, 2);
  assert.equal(stats.distinctReporters, 2);
});

test("mutation guard rejects a duplicate inside the window and allows later requests", () => {
  const store = new SecurityUtils.MemoryAntiCheatStore();
  assert.equal(store.acquireMutationLock("user:POST:/buy", 1_000), true);
  assert.equal(store.acquireMutationLock("user:POST:/buy", 1_000), false);
  assert.equal(store.acquireMutationLock("user:POST:/buy", 0), true);
});

test("validateBody rejects missing and oversized fields", () => {
  const middleware = SecurityUtils.validateBody({
    reason: { required: true, type: "string", minLength: 3, maxLength: 10 },
  });

  const run = (body) => {
    const req = { body };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.payload = payload;
        return this;
      },
    };
    let nextCalled = false;
    middleware(req, res, () => {
      nextCalled = true;
    });
    return { res, nextCalled };
  };

  const missing = run({});
  assert.equal(missing.res.statusCode, 400);
  assert.equal(missing.res.payload.error, "reason_REQUIRED");
  assert.equal(missing.nextCalled, false);

  const tooLong = run({ reason: "this reason is far too long" });
  assert.equal(tooLong.res.statusCode, 400);
  assert.equal(tooLong.res.payload.error, "reason_TOO_LONG");

  const valid = run({ reason: "aimbot" });
  assert.equal(valid.nextCalled, true);
});

test("isAdmin honours the AdminIds environment variable", () => {
  const previous = process.env.AdminIds;
  process.env.AdminIds = "42, ABCDEF";
  try {
    assert.equal(SecurityUtils.isAdmin({ id: 42 }), true);
    assert.equal(SecurityUtils.isAdmin({ stumbleId: "ABCDEF" }), true);
    assert.equal(SecurityUtils.isAdmin({ id: 7, stumbleId: "ZZZ" }), false);
    assert.equal(SecurityUtils.isAdmin({ isAdmin: true, id: 7 }), true);
  } finally {
    if (previous === undefined) delete process.env.AdminIds;
    else process.env.AdminIds = previous;
  }
});

test("idempotency replays the cached response without running the handler twice", async () => {
  const middleware = SecurityUtils.idempotency();
  const key = `test-${Date.now()}`;

  const makeReq = () => ({
    method: "POST",
    baseUrl: "",
    path: "/test",
    ip: "127.0.0.1",
    user: { stumbleId: "user-1" },
    body: {},
    get(header) {
      return header === "Idempotency-Key" ? key : undefined;
    },
  });

  const makeRes = () => ({
    statusCode: 200,
    handlers: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
    on(event, fn) {
      this.handlers.push({ event, fn });
    },
  });

  let firstCalls = 0;
  const firstReq = makeReq();
  const firstRes = makeRes();
  let firstNext = false;
  await middleware(firstReq, firstRes, () => {
    firstNext = true;
  });
  assert.equal(firstNext, true);
  firstRes.status(200).json({ ok: true, call: ++firstCalls });
  await new Promise((resolve) => setImmediate(resolve));

  const secondReq = makeReq();
  const secondRes = makeRes();
  let secondNext = false;
  await middleware(secondReq, secondRes, () => {
    secondNext = true;
  });

  // Cached replay returns before the route handler.
  assert.equal(secondNext, false);
  assert.equal(secondRes.payload.ok, true);
  assert.equal(secondRes.payload.call, 1);
  assert.equal(firstCalls, 1);
});
