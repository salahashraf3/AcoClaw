const router = require("express").Router();
const { loadUsers, saveUsers } = require("../db/users");
const { addTelegramBot, addWhatsApp } = require("../services/openclaw");
const authMiddleware = require("../middleware/auth");

router.use(authMiddleware);

// POST /api/channels/telegram
router.post("/telegram", async (req, res) => {
  const { botToken } = req.body;
  const users = loadUsers();
  const user = users[req.user.email];

  await addTelegramBot(user.agentId, botToken);
  user.telegram = botToken;
  saveUsers(users);
  res.json({ ok: true });
});

// POST /api/channels/whatsapp
router.post("/whatsapp", async (req, res) => {
  const { accountSid, authToken, phoneNumber } = req.body;
  const users = loadUsers();
  const user = users[req.user.email];

  await addWhatsApp(user.agentId, accountSid, authToken, phoneNumber);
  user.whatsapp = phoneNumber;
  saveUsers(users);
  res.json({ ok: true });
});

module.exports = router;
