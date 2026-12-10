require("dotenv").config();
const express = require("express");
const Console = require("./ConsoleUtils");
const CryptoUtils = require("./CryptoUtils");
const bodyParser = require('body-parser');
const helmet = require('helmet');
const cors = require('cors');
const mongoSanitize = require('express-mongo-sanitize');
const hpp = require('hpp');
const AntiCheat = require('./AntiCheatUtils');
const SecurityUtils = require('./SecurityUtils');
const { handlePartyUpdate } = require("./BeastRoomUtils");

const {
  BackendUtils,
  UserModel,
  UserController,
  RoundController,
  BattlePassController,
  EconomyController,
  AnalyticsController,
  FriendsController,
  NewsController,
  MissionsController,
  TournamentXController,
  MatchmakingController,
  TournamentController,
  SocialController,
  EventsController,
  CheatController,
  CreatorCodeController,
  authenticate,
  errorControll,
  sendShared,
  OnlineCheck,
  VerifyPhoton,
  getAppId,
  sendADM,
  Database
} = require("./BackendUtils");

const app = express();
const Title = "StumbleBeast";
const PORT = process.env.PORT || 8080;
const IsMaintenanceActive = false;

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));

const corsOrigins = String(process.env.CorsOrigins || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(cors({ origin: corsOrigins.length > 0 ? corsOrigins : false }));

app.use(express.text({ type: "*/*", limit: "2mb" }));
app.use((req, res, next) => {
  if (typeof req.body === "string") {
    try {
      req.body = JSON.parse(req.body);
    } catch {
    }
  }
  next();
});
app.post("/party/update", handlePartyUpdate);
app.use(express.json({ limit: "2mb" }));
app.use(mongoSanitize());
app.use(hpp());
/* app.use((req, res, next) => {
    if (req.path.startsWith('/') && req.path.length > 50) {
        try {
            const pathWithoutSlash = req.path.slice(1);
            let base64 = Buffer.from(pathWithoutSlash, 'utf8').toString('base64');
            const encryptedPath = base64.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
            req.url = '/' + encryptedPath;
        } catch (e) {
          
        }
    }
    next();
}); */


app.use((req, res, next) => {
 
  if (IsMaintenanceActive) {
    return res.status(503).json({
        status: "Maintenance",
        message: "servers OFF"
      });
  }

  
  next();
});
app.get('/version/get', (req, res) => {
  const version = '1.6.1';
  const encrypted = CryptoUtils.Encrypt(version);
  res.json(encrypted);
});
app.get("/api/v1/ping", async (req, res) => {
  res.status(200).send("OK");
});
app.get("/onlinecheck", OnlineCheck);
app.get("/photon/get", getAppId);
app.get("/user/config", sendShared);
app.get("/shared/:version/:type", sendShared);
app.get("/admin/autorizados", sendADM);

app.use(authenticate);


app.post("/photon/auth", SecurityUtils.loginLimiter, VerifyPhoton);
app.get("/matchmaking/filter", MatchmakingController.getMatchmakingFilter);
app.post('/user/login', SecurityUtils.loginLimiter, UserController.login);
app.get('/usersettings', UserController.getSettings);
app.post('/user/updateusername', UserController.updateUsername);
app.post('/user/update', UserController.updateUsername);
app.put('/user/v2/updateusername', UserController.updateUsername);
app.get('/user/deleteaccount', UserController.deleteAccount);
app.post('/user/linkplatform', UserController.linkPlatform);
app.post('/user/unlinkplatform', UserController.unlinkPlatform);
app.post('/user/profile', UserController.getProfile);
app.post('/user-equipped-cosmetics/update', UserController.updateCosmetics);
app.post('/user/cosmetics/addskin', UserController.addSkin);
app.post('/user/inventory/selection', UserController.setEquippedCosmetic);
const roundGuards = [
  SecurityUtils.roundLimiter,
  SecurityUtils.mutationGuard({ windowMs: 1500 }),
  SecurityUtils.idempotency(),
];
app.get('/round/finish/:round', roundGuards, RoundController.finishRound);
app.get('/round/finishv2/:round', roundGuards, RoundController.finishRound);
app.post("/round/finish/v3/:region/:appid/:jwt", roundGuards, RoundController.finishRound)
app.post('/round/customroundfinish/:region/:appid/:naosei', SecurityUtils.roundLimiter, RoundController.finishCustomRound);
app.post('/round/finish/v4/:round', roundGuards, RoundController.finishRoundV4);
app.post('/round/eventfinish/v4/:round', roundGuards, RoundController.finishRoundV4);
app.post('/round/eventfinish/v3/:region/:appid/:jwt/:eventId', roundGuards, RoundController.finishEventRoundV3);
app.get('/battlepass', BattlePassController.getBattlePass);
app.post('/battlepass/claimv3', SecurityUtils.purchaseLimiter, SecurityUtils.idempotency(), BattlePassController.claimReward);
app.get('/battlepass/purchasev2', SecurityUtils.purchaseLimiter, SecurityUtils.mutationGuard({ windowMs: 2000 }), BattlePassController.purchaseBattlePass);
app.post('/battlepass/complete', SecurityUtils.purchaseLimiter, BattlePassController.completeBattlePass);
app.get('/economy/purchase/:item', SecurityUtils.purchaseLimiter, SecurityUtils.mutationGuard({ windowMs: 2000 }), EconomyController.purchase); 
app.get('/economy/purchasegacha/:itemId/:count', SecurityUtils.purchaseLimiter, SecurityUtils.mutationGuard({ windowMs: 2000 }), EconomyController.purchaseGasha); 
app.get('/economy/purchaseluckyspin', SecurityUtils.purchaseLimiter, SecurityUtils.mutationGuard({ windowMs: 2000 }), EconomyController.purchaseLuckySpin);
app.get('/economy/purchasedrop/:itemId/:count', SecurityUtils.purchaseLimiter, SecurityUtils.mutationGuard({ windowMs: 2000 }), EconomyController.purchaseDrop);
app.post('/economy/purchaseluckyspinwheel', SecurityUtils.purchaseLimiter, SecurityUtils.idempotency(), EconomyController.purchaseLuckySpinWheel);
app.post('/economy/purchaseepicspin', SecurityUtils.purchaseLimiter, SecurityUtils.idempotency(), EconomyController.purchaseEpicSpinWheel);
app.post('/economy/:currencyType/give/:amount', EconomyController.giveCurrency); 
app.get('/missions', MissionsController.getMissions);
app.post('/missions/:missionId/rewards/claim/v2', MissionsController.claimMissionReward);
app.post('/missions/objective/:objectiveId/:milestoneId/rewards/claim/v2', MissionsController.claimMilestoneReward);
app.post('/friends/request/accept', FriendsController.add);
app.delete('/friends/:UserId', FriendsController.remove);
app.get('/friends', FriendsController.list);
app.post('/friends/search', FriendsController.search);
app.post('/friends/request', FriendsController.request);
app.post('/friends/accept', FriendsController.accept);
app.post('/friends/request/decline', FriendsController.reject);
app.post('/friends/cancel', FriendsController.cancel);
app.get('/friends/request', FriendsController.pending);
app.get("/game-events/me", EventsController.getActive);
app.post("/game-events/join/", EventsController.join);
app.get("/user/news", NewsController.GetNews);
app.post('/analytics', AnalyticsController.analytic);
app.get('/highscore/:type/list/', UserController.getHighscore);
app.get("/social/interactions", SocialController.getInteractions);
app.post(
  "/user/cheat",
  SecurityUtils.reportLimiter,
  SecurityUtils.validateBody({
    reportedStumbleId: { type: "string", maxLength: 64 },
    reason: { required: true, type: "string", minLength: 3, maxLength: 500 },
  }),
  CheatController.reportCheat
);
app.use(
  "/admin/anticheat",
  SecurityUtils.requireAdmin,
  SecurityUtils.adminLimiter,
  SecurityUtils.auditAdmin("anticheat")
);
app.get("/admin/anticheat/reports", CheatController.listReports);
app.post("/admin/anticheat/ban", CheatController.banUser);
app.post("/admin/anticheat/unban", CheatController.unbanUser);
app.post("/admin/anticheat/review", CheatController.reviewReport);
app.post("/user/creator-codes", CreatorCodeController.support);
app.get("/user/creator-codes", CreatorCodeController.getCreator);
app.get("/tournamentx/active", TournamentXController.getActive);
app.get("/tournamentx/active/v2", TournamentXController.getActive);
app.get("/tournamentx/seasons", TournamentXController.getSeasons);
app.get("/tournamentx/season/:seasonId/progress", TournamentXController.getSeasonProgress);
app.post("/tournamentx/season/:seasonId/claim/:awardId", TournamentXController.claimSeasonReward);
app.post("/tournamentx/:tournamentId/join", TournamentXController.join);
app.post("/tournamentx/:tournamentId/join/v2", TournamentXController.join);
app.post("/tournamentx/:tournamentId/leave", TournamentXController.leave);
app.post("/tournamentx/:tournamentId/leave/v2", TournamentXController.leave);
app.post("/round/tournament/finish/v2", SecurityUtils.roundLimiter, SecurityUtils.idempotency(), TournamentXController.finish); 

app.listen(PORT, () => {
  const currentDate = new Date().toLocaleString().replace(",", " |");
  console.clear();
  console.clear();
  Console.log(`Server ${process.env.version}`, `[${Title}] | ${currentDate} | ${CryptoUtils.SessionToken()}`);
  Console.log(`Server ${process.env.version}`, `Current port ${PORT}`);
  const encrypted = CryptoUtils.Encrypt("Testing Encrypt");
  Console.log("Encrypted:", encrypted);
  Console.log("Encrypted length:", encrypted.length);
  const decrypted = CryptoUtils.Decrypt(encrypted);
  Console.log("Decrypted:", decrypted);
});
