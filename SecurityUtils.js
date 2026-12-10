const rateLimit = require("express-rate-limit");
const Console = require("./ConsoleUtils");

const FLAG_TTL_DAYS = 30;
const REPORT_TTL_DAYS = 90;
const IDEMPOTENCY_TTL_HOURS = 24;

/* ------------------------------------------------------------------ */
/* Memory store (tests + fallback while MongoDB connects / is down)    */
/* ------------------------------------------------------------------ */

class MemoryAntiCheatStore {
  constructor() {
    this.flags = new Map();
    this.rounds = new Map();
    this.reports = new Map();
    this.auditLog = [];
    this.idempotency = new Map();
    this.mutationLocks = new Map();
  }

  async addFlag(deviceId, reason, meta = {}) {
    const key = String(deviceId || "unknown");
    const now = Date.now();
    const current = this.flags.get(key) || { count: 0, reasons: [], firstAt: now, lastAt: now };
    current.count += 1;
    current.lastAt = now;
    current.reasons.push({ reason: String(reason || ""), at: new Date(now), meta });
    if (current.reasons.length > 50) current.reasons = current.reasons.slice(-50);
    this.flags.set(key, current);
    return current.count;
  }

  async getFlagCount(deviceId) {
    return this.flags.get(String(deviceId || "unknown"))?.count || 0;
  }

  async getFlags(deviceId) {
    return this.flags.get(String(deviceId || "unknown")) || null;
  }

  async clearFlags(deviceId) {
    this.flags.delete(String(deviceId || "unknown"));
    return true;
  }

  async recordRound(deviceId, at = Date.now()) {
    const key = String(deviceId || "unknown");
    const list = (this.rounds.get(key) || []).filter((ts) => ts > at - 60_000);
    list.push(at);
    this.rounds.set(key, list);
    return list.length;
  }

  async countRounds(deviceId, windowMs = 60_000) {
    const key = String(deviceId || "unknown");
    const now = Date.now();
    return (this.rounds.get(key) || []).filter((ts) => ts > now - windowMs).length;
  }

  async addReport(reporterDeviceId, targetDeviceId, reason) {
    const day = new Date().toISOString().slice(0, 10);
    const key = `${targetDeviceId}|${day}|${reporterDeviceId}`;
    if (this.reports.has(key)) {
      return { duplicate: true, report: this.reports.get(key) };
    }
    const report = { reporterDeviceId, targetDeviceId, reason, day, createdAt: new Date() };
    this.reports.set(key, report);
    return { duplicate: false, report };
  }

  async getReportStats(targetDeviceId, days = 7) {
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const rows = [...this.reports.values()].filter(
      (r) => r.targetDeviceId === targetDeviceId && r.createdAt >= cutoff
    );
    return {
      reports: rows.length,
      distinctReporters: new Set(rows.map((r) => r.reporterDeviceId)).size,
    };
  }

  async audit(entry) {
    this.auditLog.push({ ...entry, createdAt: new Date() });
    if (this.auditLog.length > 10_000) this.auditLog.shift();
    return true;
  }

  async getIdempotency(key) {
    const row = this.idempotency.get(key);
    if (!row) return null;
    if (row.expiresAt && row.expiresAt < Date.now()) {
      this.idempotency.delete(key);
      return null;
    }
    return row;
  }

  async beginIdempotency(key, meta = {}) {
    const existing = await this.getIdempotency(key);
    if (existing) return existing;
    const row = {
      ...meta,
      status: "pending",
      createdAt: Date.now(),
      expiresAt: Date.now() + IDEMPOTENCY_TTL_HOURS * 3_600_000,
    };
    this.idempotency.set(key, row);
    return row;
  }

  async completeIdempotency(key, response) {
    const row = this.idempotency.get(key);
    if (!row) return false;
    row.status = "completed";
    row.response = response;
    return true;
  }

  async abortIdempotency(key) {
    this.idempotency.delete(key);
    return true;
  }

  acquireMutationLock(key, windowMs = 3_000) {
    const now = Date.now();
    const last = this.mutationLocks.get(key) || 0;
    if (now - last < windowMs) return false;
    this.mutationLocks.set(key, now);
    if (this.mutationLocks.size > 20_000) {
      for (const [k, ts] of this.mutationLocks) {
        if (now - ts > 60_000) this.mutationLocks.delete(k);
      }
    }
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* MongoDB-backed store                                                */
/* ------------------------------------------------------------------ */

class MongoAntiCheatStore {
  constructor(database) {
    this.database = database;
    this.memory = new MemoryAntiCheatStore();
    this.indexesReady = false;
    this.indexesPromise = null;
  }

  _collection(name) {
    if (!this.database || !this.database.db) throw new Error("DB_NOT_READY");
    return this.database.db.collection(name);
  }

  async ensureIndexes() {
    if (this.indexesReady) return;
    if (this.indexesPromise) return this.indexesPromise;
    this.indexesPromise = (async () => {
      try {
        const flags = this._collection("AntiCheatFlags");
        const rounds = this._collection("AntiCheatRounds");
        const reports = this._collection("AntiCheatReports");
        const idem = this._collection("IdempotencyKeys");
        const audit = this._collection("AdminAudit");

        await Promise.allSettled([
          flags.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
          rounds.createIndex({ at: 1 }, { expireAfterSeconds: 86_400 }),
          reports.createIndex({ createdAt: 1 }, { expireAfterSeconds: REPORT_TTL_DAYS * 86_400 }),
          reports.createIndex(
            { reporterDeviceId: 1, targetDeviceId: 1, day: 1 },
            { unique: true }
          ),
          idem.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
          audit.createIndex({ createdAt: -1 }),
        ]);
        this.indexesReady = true;
      } catch (err) {
        Console.warn("Security", "Index creation skipped:", err.message);
      }
    })();
    return this.indexesPromise;
  }

  async addFlag(deviceId, reason, meta = {}) {
    const key = String(deviceId || "unknown");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + FLAG_TTL_DAYS * 86_400_000);
    try {
      await this.ensureIndexes();
      const result = await this._collection("AntiCheatFlags").findOneAndUpdate(
        { _id: key },
        {
          $inc: { count: 1 },
          $set: { lastAt: now, expiresAt },
          $setOnInsert: { firstAt: now },
          $push: {
            reasons: {
              $each: [{ reason: String(reason || ""), at: now, meta }],
              $slice: -50,
            },
          },
        },
        { upsert: true, returnDocument: "after" }
      );
      const count = result?.count ?? (await this.getFlagCount(key));
      await this.memory.addFlag(key, reason, meta);
      return count;
    } catch {
      return this.memory.addFlag(key, reason, meta);
    }
  }

  async getFlagCount(deviceId) {
    const key = String(deviceId || "unknown");
    try {
      const doc = await this._collection("AntiCheatFlags").findOne({ _id: key });
      const mongoCount = doc?.count || 0;
      const memoryCount = await this.memory.getFlagCount(key);
      return Math.max(mongoCount, memoryCount);
    } catch {
      return this.memory.getFlagCount(key);
    }
  }

  async getFlags(deviceId) {
    const key = String(deviceId || "unknown");
    try {
      const doc = await this._collection("AntiCheatFlags").findOne({ _id: key });
      if (doc) return doc;
    } catch {
      /* fall through */
    }
    return this.memory.getFlags(key);
  }

  async clearFlags(deviceId) {
    const key = String(deviceId || "unknown");
    try {
      await this._collection("AntiCheatFlags").deleteOne({ _id: key });
    } catch {
      /* fall through */
    }
    return this.memory.clearFlags(key);
  }

  async recordRound(deviceId, at = Date.now()) {
    const key = String(deviceId || "unknown");
    try {
      await this.ensureIndexes();
      await this._collection("AntiCheatRounds").insertOne({ deviceId: key, at: new Date(at) });
      return await this._collection("AntiCheatRounds").countDocuments({
        deviceId: key,
        at: { $gt: new Date(at - 60_000) },
      });
    } catch {
      return this.memory.recordRound(key, at);
    }
  }

  async countRounds(deviceId, windowMs = 60_000) {
    const key = String(deviceId || "unknown");
    try {
      return await this._collection("AntiCheatRounds").countDocuments({
        deviceId: key,
        at: { $gt: new Date(Date.now() - windowMs) },
      });
    } catch {
      return this.memory.countRounds(key, windowMs);
    }
  }

  async addReport(reporterDeviceId, targetDeviceId, reason) {
    const day = new Date().toISOString().slice(0, 10);
    const report = { reporterDeviceId, targetDeviceId, reason, day, createdAt: new Date() };
    try {
      await this.ensureIndexes();
      const result = await this._collection("AntiCheatReports").updateOne(
        { reporterDeviceId, targetDeviceId, day },
        { $setOnInsert: report },
        { upsert: true }
      );
      return { duplicate: result.upsertedCount === 0, report };
    } catch {
      return this.memory.addReport(reporterDeviceId, targetDeviceId, reason);
    }
  }

  async getReportStats(targetDeviceId, days = 7) {
    try {
      const cutoff = new Date(Date.now() - days * 86_400_000);
      const rows = await this._collection("AntiCheatReports")
        .find({ targetDeviceId, createdAt: { $gte: cutoff } })
        .toArray();
      return {
        reports: rows.length,
        distinctReporters: new Set(rows.map((r) => r.reporterDeviceId)).size,
      };
    } catch {
      return this.memory.getReportStats(targetDeviceId, days);
    }
  }

  async audit(entry) {
    await this.memory.audit(entry);
    try {
      await this._collection("AdminAudit").insertOne({ ...entry, createdAt: new Date() });
      return true;
    } catch {
      return true;
    }
  }

  async getIdempotency(key) {
    try {
      const row = await this._collection("IdempotencyKeys").findOne({ _id: key });
      if (row?.expiresAt && new Date(row.expiresAt) < new Date()) return null;
      return row;
    } catch {
      return this.memory.getIdempotency(key);
    }
  }

  async beginIdempotency(key, meta = {}) {
    try {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_HOURS * 3_600_000);
      const result = await this._collection("IdempotencyKeys").findOneAndUpdate(
        { _id: key },
        { $setOnInsert: { ...meta, status: "pending", createdAt: now, expiresAt } },
        { upsert: true, returnDocument: "after" }
      );
      await this.memory.beginIdempotency(key, meta);
      return result;
    } catch {
      return this.memory.beginIdempotency(key, meta);
    }
  }

  async completeIdempotency(key, response) {
    try {
      await this._collection("IdempotencyKeys").updateOne(
        { _id: key },
        { $set: { status: "completed", response, completedAt: new Date() } }
      );
    } catch {
      /* fall through */
    }
    return this.memory.completeIdempotency(key, response);
  }

  async abortIdempotency(key) {
    try {
      await this._collection("IdempotencyKeys").deleteOne({ _id: key });
    } catch {
      /* fall through */
    }
    return this.memory.abortIdempotency(key);
  }

  acquireMutationLock(key, windowMs = 3_000) {
    return this.memory.acquireMutationLock(key, windowMs);
  }
}

/* ------------------------------------------------------------------ */
/* Singleton + helpers                                                 */
/* ------------------------------------------------------------------ */

let store = new MemoryAntiCheatStore();

function setDatabase(database) {
  if (database) {
    store = new MongoAntiCheatStore(database);
    Console.log("Security", "Anti-cheat store attached to MongoDB");
  }
}

function getStore() {
  return store;
}

function isAdmin(user) {
  if (!user) return false;
  if (user.isAdmin === true || user.role === "admin") return true;
  const ids = String(process.env.AdminIds || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.length === 0) return false;
  return ids.includes(String(user.id)) ||
    ids.includes(String(user.stumbleId)) ||
    ids.includes(String(user.username));
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "UNAUTHORIZED" });
  if (!isAdmin(req.user)) {
    Console.warn("Security", `Admin access denied for ${req.user.username || req.user.stumbleId}`);
    return res.status(403).json({ error: "FORBIDDEN" });
  }
  next();
}

function auditAdmin(action) {
  return (req, res, next) => {
    res.on("finish", () => {
      store
        .audit({
          action,
          adminId: req.user?.stumbleId || null,
          adminUsername: req.user?.username || null,
          method: req.method,
          path: req.originalUrl,
          status: res.statusCode,
          ip: req.ip,
        })
        .catch(() => {});
    });
    next();
  };
}

/**
 * Idempotency middleware for mutating routes.
 * If no key is supplied, the request is handled normally.
 */
function idempotency({ required = false, ttlHours = IDEMPOTENCY_TTL_HOURS } = {}) {
  return async (req, res, next) => {
    try {
      const key = req.get("Idempotency-Key") || req.body?.idempotencyKey;
      if (!key) {
        if (required) return res.status(400).json({ error: "IDEMPOTENCY_KEY_REQUIRED" });
        return next();
      }
      const userId = req.user?.stumbleId || req.user?.deviceId || req.ip;
      const composite = `${userId}:${req.method}:${req.baseUrl}${req.path}:${key}`;
      const existing = await store.getIdempotency(composite);
      if (existing) {
        if (existing.status === "completed" && existing.response) {
          return res.status(existing.response.status || 200).json(existing.response.body);
        }
        if (existing.status === "pending") {
          return res.status(409).json({ error: "REQUEST_IN_PROGRESS" });
        }
      }
      await store.beginIdempotency(composite, {
        userId,
        endpoint: `${req.method} ${req.baseUrl}${req.path}`,
        ttlHours,
      });

      const originalJson = res.json.bind(res);
      res.json = (body) => {
        store
          .completeIdempotency(composite, { status: res.statusCode, body })
          .catch(() => {});
        return originalJson(body);
      };
      res.on("close", () => {
        if (res.statusCode >= 400) store.abortIdempotency(composite).catch(() => {});
      });
      next();
    } catch (err) {
      Console.error("Security", "Idempotency error:", err);
      next();
    }
  };
}

/**
 * Short-window duplicate guard for legacy GET endpoints that mutate state
 * (the client calls /economy/purchase/... and /round/finish/... with GET).
 */
function mutationGuard({ windowMs = 3_000 } = {}) {
  return (req, res, next) => {
    const userKey = req.user?.stumbleId || req.user?.deviceId || req.ip;
    const key = `${userKey}:${req.method}:${req.baseUrl}${req.path}`;
    if (!store.acquireMutationLock(key, windowMs)) {
      return res.status(429).json({ error: "DUPLICATE_REQUEST" });
    }
    next();
  };
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function validateBody(rules) {
  return (req, res, next) => {
    const body = req.body || {};
    for (const [field, rule] of Object.entries(rules)) {
      const value = body[field];
      if (rule.required && (value === undefined || value === null || value === "")) {
        return res.status(400).json({ error: `${field}_REQUIRED` });
      }
      if (value === undefined || value === null) continue;
      if (rule.type === "string" && typeof value !== "string") {
        return res.status(400).json({ error: `${field}_INVALID` });
      }
      if (rule.type === "number" && typeof value !== "number") {
        return res.status(400).json({ error: `${field}_INVALID` });
      }
      if (typeof value === "string") {
        if (rule.minLength && value.length < rule.minLength) {
          return res.status(400).json({ error: `${field}_TOO_SHORT` });
        }
        if (rule.maxLength && value.length > rule.maxLength) {
          return res.status(400).json({ error: `${field}_TOO_LONG` });
        }
        if (rule.pattern && !rule.pattern.test(value)) {
          return res.status(400).json({ error: `${field}_INVALID` });
        }
      }
      if (rule.enum && !rule.enum.includes(value)) {
        return res.status(400).json({ error: `${field}_INVALID` });
      }
    }
    next();
  };
}

/* ------------------------------------------------------------------ */
/* Rate limiters                                                       */
/* ------------------------------------------------------------------ */

const limiterDefaults = {
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "RATE_LIMITED" },
};

const loginLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60_000,
  max: 20,
  keyGenerator: (req) => req.ip,
});

const reportLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60_000,
  max: 10,
  keyGenerator: (req) => req.user?.stumbleId || req.ip,
});

const roundLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => req.user?.stumbleId || req.ip,
});

const purchaseLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => req.user?.stumbleId || req.ip,
});

const adminLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60_000,
  max: 120,
  keyGenerator: (req) => req.user?.stumbleId || req.ip,
});

module.exports = {
  MemoryAntiCheatStore,
  MongoAntiCheatStore,
  setDatabase,
  getStore,
  isAdmin,
  requireAdmin,
  auditAdmin,
  idempotency,
  mutationGuard,
  validateBody,
  loginLimiter,
  reportLimiter,
  roundLimiter,
  purchaseLimiter,
  adminLimiter,
};
