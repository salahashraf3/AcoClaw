const router = require("express").Router();
const { loadUsers, saveUsers } = require("../db/users");
const { setAgentApiKey } = require("../services/openclaw");
const { encrypt, decrypt } = require("../services/crypto");
const authMiddleware = require("../middleware/auth");

router.use(authMiddleware);

// POST /api/apikeys/save
router.post("/save", async (req, res) => {
  const { provider, apiKey } = req.body;
  const users = loadUsers();
  const user = users[req.user.email];

  user.apiKey = encrypt(apiKey);
  user.provider = provider;
  saveUsers(users);

  await setAgentApiKey(user.agentId, provider, apiKey);
  res.json({ ok: true });
});

module.exports = router;
