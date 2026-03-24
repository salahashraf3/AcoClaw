const router = require("express").Router();
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const email = require("../services/email");
const { loadUsers, saveUsers } = require("../db/users");

const DOMAIN = process.env.ALLOWED_DOMAIN;
const otpStore = {}; // { email: { otp, expires } }

// POST /api/auth/register
router.post("/register", async (req, res) => {
  const { email: userEmail, firstName, lastName, password } = req.body;

  if (!userEmail.toLowerCase().endsWith("@" + DOMAIN))
    return res.status(400).json({ error: `Only @${DOMAIN} emails allowed` });

  const users = loadUsers();
  if (users[userEmail])
    return res.status(400).json({ error: "Account already exists" });

  if (password.length < 8)
    return res.status(400).json({ error: "Password too short" });

  // Generate OTP
  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  otpStore[userEmail] = {
    otp,
    expires: Date.now() + 10 * 60 * 1000,
    firstName,
    lastName,
    password,
  };

  await email.sendOtp(userEmail, firstName, otp);
  res.json({ ok: true, message: "OTP sent" });
});

// POST /api/auth/verify
router.post("/verify", async (req, res) => {
  const { email: userEmail, otp } = req.body;
  const pending = otpStore[userEmail];

  if (!pending)
    return res.status(400).json({ error: "No pending registration" });
  if (Date.now() > pending.expires)
    return res.status(400).json({ error: "OTP expired, register again" });
  if (pending.otp !== otp)
    return res.status(400).json({ error: "Incorrect OTP" });

  const users = loadUsers();
  const hash = await bcrypt.hash(pending.password, 12);
  const agentId =
    "agent_" + userEmail.split("@")[0].replace(/[^a-z0-9]/gi, "_");

  users[userEmail] = {
    email: userEmail,
    firstName: pending.firstName,
    lastName: pending.lastName,
    password: hash,
    agentId,
    apiKey: null,
    provider: null,
    telegram: null,
    whatsapp: null,
    createdAt: new Date().toISOString(),
  };
  saveUsers(users);
  delete otpStore[userEmail];

  // Auto-provision an OpenClaw agent for this user
  const { provisionAgent } = require("../services/openclaw");
  await provisionAgent(agentId, pending.firstName);

  const token = jwt.sign(
    { email: userEmail, agentId },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );
  res.json({
    ok: true,
    token,
    user: {
      email: userEmail,
      firstName: pending.firstName,
      lastName: pending.lastName,
    },
  });
});

// POST /api/auth/login
router.post("/login", async (req, res) => {
  const { email: userEmail, password } = req.body;
  const users = loadUsers();
  const user = users[userEmail];

  if (!user)
    return res.status(401).json({ error: "Invalid email or password" });
  const match = await bcrypt.compare(password, user.password);
  if (!match)
    return res.status(401).json({ error: "Invalid email or password" });

  const token = jwt.sign(
    { email: userEmail, agentId: user.agentId },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );
  res.json({
    ok: true,
    token,
    user: {
      email: userEmail,
      firstName: user.firstName,
      lastName: user.lastName,
    },
  });
});

module.exports = router;
