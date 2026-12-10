const Console = require("./ConsoleUtils");
const SecurityUtils = require("./SecurityUtils");

// Limits considered impossible/suspicious.
// These are guards, not the only detection layer. Tune per mode as data arrives.
const LIMITS = {
  maxXpPerRound: 5000,
  maxCrownsPerRound: 3,
  maxSkillRatingPerRound: 100,
  maxRoundsPerMinute: 6,
  maxGemsPerDay: 50000,
  maxCoinsPerDay: 500000,
  reportsForReview: 5,
};

const AUTO_BAN_REPORTS = String(process.env.AutoBanReports || "false").toLowerCase() === "true";
const AUTO_BAN_ROUNDS = String(process.env.AutoBanRounds || "false").toLowerCase() === "true";

class AntiCheatUtils {
  /**
   * Checks whether the gains reported for a round are suspicious.
   * Returns { flagged, reasons }.
   */
  static async checkRoundRewards({ xpGained = 0, crownsGained = 0, skillRatingGained = 0, deviceId }) {
    const reasons = [];

    if (xpGained > LIMITS.maxXpPerRound) {
      reasons.push(`XP above limit: ${xpGained} (max ${LIMITS.maxXpPerRound})`);
    }
    if (crownsGained > LIMITS.maxCrownsPerRound) {
      reasons.push(`Crowns above limit: ${crownsGained} (max ${LIMITS.maxCrownsPerRound})`);
    }
    if (skillRatingGained > LIMITS.maxSkillRatingPerRound) {
      reasons.push(`Skill rating above limit: ${skillRatingGained} (max ${LIMITS.maxSkillRatingPerRound})`);
    }

    const rounds = await SecurityUtils.getStore().recordRound(deviceId);
    if (rounds > LIMITS.maxRoundsPerMinute) {
      reasons.push(`Suspicious speed: ${rounds} rounds in the last minute`);
    }

    if (reasons.length > 0) {
      await SecurityUtils.getStore().addFlag(deviceId, reasons.join(" | "), { source: "round" });
    }

    return { flagged: reasons.length > 0, reasons };
  }

  /**
   * Checks whether a balance is above the absolute maximum.
   */
  static checkBalanceAnomaly(currency, amount) {
    const limits = {
      gems: 9_999_999,
      coins: 99_999_999,
      crowns: 99_999,
      stumble_coins: 99_999_999,
    };
    const max = limits[currency];
    if (max && amount > max) {
      return { flagged: true, reason: `Impossible ${currency} balance: ${amount} (max ${max})` };
    }
    return { flagged: false };
  }

  static async getFlagCount(deviceId) {
    return SecurityUtils.getStore().getFlagCount(deviceId);
  }

  static async getFlags(deviceId) {
    return SecurityUtils.getStore().getFlags(deviceId);
  }

  static async addFlag(deviceId, reason, meta = {}) {
    const count = await SecurityUtils.getStore().addFlag(deviceId, reason, meta);
    Console.warn("AntiCheat", `Flag added for ${deviceId}: ${reason} (total: ${count})`);
    return count;
  }

  static async clearFlags(deviceId) {
    return SecurityUtils.getStore().clearFlags(deviceId);
  }

  static async getReportStats(deviceId) {
    return SecurityUtils.getStore().getReportStats(deviceId);
  }

  /**
   * Reports alone never ban. This returns true only when the server operator
   * explicitly enables AutoBanReports and the review threshold is reached.
   */
  static async shouldAutoBan(deviceId) {
    if (!AUTO_BAN_REPORTS) return false;
    const count = await this.getFlagCount(deviceId);
    return count >= LIMITS.reportsForReview;
  }

  /**
   * Round-based auto-ban is also opt-in. The default is to flag for review.
   */
  static async shouldAutoBanRounds(deviceId) {
    if (!AUTO_BAN_ROUNDS) return false;
    const count = await this.getFlagCount(deviceId);
    return count >= LIMITS.reportsForReview;
  }

  static isAutoBanReportsEnabled() {
    return AUTO_BAN_REPORTS;
  }
}

AntiCheatUtils.LIMITS = LIMITS;

module.exports = AntiCheatUtils;
