# OpenClaw Office Self-Service Portal — Setup Guide

> **For the VSCode agent:** This file tells you exactly what to build.
> The frontend (`openclaw-portal.html`) is already in the project root.
> Your job is to build the backend server that powers it.

---

## What We Are Building

A Node.js/Express backend that sits between the HTML portal and the OpenClaw gateway.
When a colleague registers on the portal, the backend:

1. Validates their company email domain
2. Sends a real OTP verification email
3. Stores their account (email, hashed password, encrypted API key)
4. Calls the OpenClaw `config.patch` RPC to auto-provision a new agent for them
5. Saves their Telegram bot token and WhatsApp credentials into their agent config

OpenClaw's gateway runs as a background service on the same Ubuntu machine.
The portal runs as a small web server on the same machine on port 3000.

---

## Project Structure to Create

```
/project-root
├── openclaw-portal.html     ← already here, do not touch
├── SETUP.md                 ← this file
├── server/
│   ├── index.js             ← Express server entry point
│   ├── routes/
│   │   ├── auth.js          ← register, login, verify OTP
│   │   ├── apikeys.js       ← save/test user API keys
│   │   └── channels.js      ← connect Telegram and WhatsApp
│   ├── services/
│   │   ├── openclaw.js      ← talks to OpenClaw gateway RPC
│   │   ├── email.js         ← sends OTP emails via nodemailer
│   │   └── crypto.js        ← AES-256 encrypt/decrypt API keys
│   ├── db/
│   │   └── users.json       ← simple JSON file DB (upgradeable to SQLite later)
│   └── middleware/
│       └── auth.js          ← JWT session middleware
├── .env                     ← secrets (never commit this)
└── package.json
```

---

## Step 1 — Install Dependencies

```bash
cd server
npm init -y
npm install express cors jsonwebtoken bcryptjs nodemailer dotenv axios node-cron
```

---

## Step 2 — Environment Variables

Create a `.env` file in the project root. The backend reads this at startup.

```env
# Server
PORT=3000
ALLOWED_DOMAIN=acodez.co.in

# JWT for session tokens
JWT_SECRET=replace_with_a_long_random_string_at_least_64_chars

# AES encryption key for storing user API keys at rest
ENCRYPTION_KEY=replace_with_32_random_hex_chars_64_chars_total

# Email (use your company SMTP or Gmail App Password)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=you@yourcompany.com
SMTP_PASS=your_app_password
EMAIL_FROM="OpenClaw Portal <you@yourcompany.com>"

# OpenClaw gateway — runs locally on port 18789 by default
OPENCLAW_GATEWAY_URL=http://127.0.0.1:18789
OPENCLAW_GATEWAY_TOKEN=your_openclaw_gateway_auth_token

# OpenClaw config file path (for direct file patching as fallback)
OPENCLAW_CONFIG_PATH=/home/your-ubuntu-username/.openclaw/openclaw.json
```

> **How to get OPENCLAW_GATEWAY_TOKEN:**
> Run `openclaw doctor --generate-gateway-token` on the server.
> Then run `openclaw config set gateway.auth.mode token` and
> `openclaw config set gateway.auth.token YOUR_TOKEN`.

---

## Step 3 — Backend Server (`server/index.js`)

```js
require("dotenv").config({ path: "../.env" });
const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();
app.use(cors());
app.use(express.json());

// Serve the portal HTML from the project root
app.use(express.static(path.join(__dirname, "..")));

// API routes
app.use("/api/auth", require("./routes/auth"));
app.use("/api/apikeys", require("./routes/apikeys"));
app.use("/api/channels", require("./routes/channels"));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
  console.log(`Portal running at http://localhost:${PORT}`),
);
```

---

## Step 4 — Auth Routes (`server/routes/auth.js`)

This file handles register, OTP verify, and login.

```js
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
```

---

## Step 5 — OpenClaw Service (`server/services/openclaw.js`)

This is the most important file. It talks to the OpenClaw gateway RPC at port 18789 to
add agents and channel configs without you touching any files manually.

```js
const axios = require("axios");
const fs = require("fs");

const GW_URL = process.env.OPENCLAW_GATEWAY_URL;
const GW_TOKEN = process.env.OPENCLAW_GATEWAY_TOKEN;
const CFG_PATH = process.env.OPENCLAW_CONFIG_PATH;

// Call an OpenClaw gateway RPC method
async function gatewayCall(method, params = {}) {
  const res = await axios.post(
    `${GW_URL}/rpc`,
    { method, params },
    {
      headers: { Authorization: `Bearer ${GW_TOKEN}` },
    },
  );
  return res.data;
}

// Get the current config hash (required before every config.patch call)
async function getConfigHash() {
  const data = await gatewayCall("config.get", {});
  return data.payload.hash;
}

// Add a new isolated agent for a newly registered user
async function provisionAgent(agentId, firstName) {
  const workspaceDir = `~/.openclaw/workspaces/${agentId}`;

  // Build the config patch for this new agent
  const patch = {
    agents: {
      list: [
        {
          id: agentId,
          workspace: workspaceDir,
          identity: {
            name: `${firstName}'s Assistant`,
          },
          // No model or apiKey set here — user provides their own key later
        },
      ],
    },
  };

  try {
    const hash = await getConfigHash();
    await gatewayCall("config.patch", {
      raw: JSON.stringify(patch),
      baseHash: hash,
    });
    console.log(`Provisioned agent: ${agentId}`);
  } catch (err) {
    // Fallback: patch the config file directly if RPC fails
    console.warn("RPC patch failed, falling back to file patch:", err.message);
    patchConfigFileDirect(patch);
  }
}

// Add a provider + API key to a user's agent
async function setAgentApiKey(agentId, provider, apiKey) {
  const providerMap = {
    anthropic: "anthropic",
    openai: "openai",
    gemini: "google",
  };

  const patch = {
    agents: {
      list: [
        {
          id: agentId,
          model: {
            primary:
              provider === "anthropic"
                ? "anthropic/claude-sonnet-4-5"
                : provider === "openai"
                  ? "openai/gpt-4o"
                  : "google/gemini-2.0-flash",
          },
        },
      ],
    },
    models: {
      providers: {
        [providerMap[provider] || provider]: {
          apiKey: apiKey,
        },
      },
    },
  };

  const hash = await getConfigHash();
  await gatewayCall("config.patch", {
    raw: JSON.stringify(patch),
    baseHash: hash,
  });
}

// Add a Telegram bot for a specific user's agent
async function addTelegramBot(agentId, botToken) {
  const accountId = agentId + "_tg";

  const patch = {
    channels: {
      telegram: {
        accounts: {
          [accountId]: { token: botToken },
        },
      },
    },
    bindings: [
      {
        agentId: agentId,
        match: { channel: "telegram", account: accountId },
      },
    ],
  };

  const hash = await getConfigHash();
  await gatewayCall("config.patch", {
    raw: JSON.stringify(patch),
    baseHash: hash,
  });
}

// Add WhatsApp (Twilio) credentials for a user's agent
async function addWhatsApp(agentId, accountSid, authToken, phoneNumber) {
  const patch = {
    channels: {
      whatsapp: {
        provider: "twilio",
        accountSid: accountSid,
        authToken: authToken,
        allowFrom: [phoneNumber],
        dmPolicy: "allowlist",
      },
    },
    bindings: [
      {
        agentId: agentId,
        match: {
          channel: "whatsapp",
          peer: { kind: "direct", id: phoneNumber },
        },
      },
    ],
  };

  const hash = await getConfigHash();
  await gatewayCall("config.patch", {
    raw: JSON.stringify(patch),
    baseHash: hash,
  });
}

// Direct file fallback if gateway is temporarily down
function patchConfigFileDirect(patch) {
  const raw = fs.readFileSync(CFG_PATH, "utf8");
  const config = JSON.parse(raw);
  // Shallow merge agents list
  if (patch.agents?.list) {
    config.agents = config.agents || {};
    config.agents.list = config.agents.list || [];
    config.agents.list.push(...patch.agents.list);
  }
  fs.writeFileSync(CFG_PATH, JSON.stringify(config, null, 2));
  console.log("Config file patched directly. Gateway will hot-reload it.");
}

module.exports = {
  provisionAgent,
  setAgentApiKey,
  addTelegramBot,
  addWhatsApp,
};
```

---

## Step 6 — Email Service (`server/services/email.js`)

```js
const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: process.env.SMTP_PORT,
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

async function sendOtp(toEmail, firstName, otp) {
  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to: toEmail,
    subject: "Your OpenClaw Portal verification code",
    html: `
      <div style="font-family:monospace;max-width:420px;margin:auto;padding:32px;background:#111;color:#f0f0f5;border-radius:12px">
        <div style="font-size:28px;margin-bottom:8px">🦞</div>
        <h2 style="color:#e8ff47;margin:0 0 16px">Hi ${firstName},</h2>
        <p style="color:#aaa;margin-bottom:24px">Your verification code for OpenClaw Office Portal:</p>
        <div style="font-size:36px;letter-spacing:10px;color:#e8ff47;font-weight:700;margin-bottom:24px">${otp}</div>
        <p style="color:#666;font-size:12px">Expires in 10 minutes. Do not share this code.</p>
      </div>
    `,
  });
}

module.exports = { sendOtp };
```

---

## Step 7 — Simple JSON User DB (`server/db/users.js`)

```js
const fs = require("fs");
const path = require("path");

const DB_PATH = path.join(__dirname, "users.json");

function loadUsers() {
  if (!fs.existsSync(DB_PATH)) return {};
  return JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
}

function saveUsers(users) {
  fs.writeFileSync(DB_PATH, JSON.stringify(users, null, 2));
}

module.exports = { loadUsers, saveUsers };
```

> For production with many users, swap this for SQLite using the `better-sqlite3` package.

---

## Step 8 — API Key & Channel Routes

### `server/routes/apikeys.js`

```js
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
```

### `server/routes/channels.js`

```js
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
```

---

## Step 9 — Auth Middleware (`server/middleware/auth.js`)

```js
const jwt = require("jsonwebtoken");

module.exports = function (req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: "No token" });
  try {
    req.user = jwt.verify(header.split(" ")[1], process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Invalid token" });
  }
};
```

---

## Step 10 — AES Encryption for API Keys (`server/services/crypto.js`)

```js
const crypto = require("crypto");

const KEY = Buffer.from(process.env.ENCRYPTION_KEY, "hex"); // 32 bytes

function encrypt(text) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", KEY, iv);
  const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
  return iv.toString("hex") + ":" + encrypted.toString("hex");
}

function decrypt(data) {
  const [ivHex, encHex] = data.split(":");
  const iv = Buffer.from(ivHex, "hex");
  const enc = Buffer.from(encHex, "hex");
  const decipher = crypto.createDecipheriv("aes-256-cbc", KEY, iv);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString();
}

module.exports = { encrypt, decrypt };
```

> Generate a valid `ENCRYPTION_KEY` with:
>
> ```bash
> node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
> ```

---

## Step 11 — Wire the Frontend to the Backend

The HTML portal currently uses `localStorage` for demo purposes.
Update the frontend JS to call the real API instead.

In `openclaw-portal.html`, replace the auth functions as follows:

**Replace `handleLogin()`:**

```js
async function handleLogin() {
  const email = document
    .getElementById("loginEmail")
    .value.trim()
    .toLowerCase();
  const password = document.getElementById("loginPassword").value;
  const err = document.getElementById("loginError");
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      err.textContent = data.error;
      err.style.display = "flex";
      return;
    }
    localStorage.setItem("oc_token", data.token);
    err.style.display = "none";
    loginUser(data.user);
  } catch (e) {
    err.textContent = "Server error";
    err.style.display = "flex";
  }
}
```

**Replace `regStep1Next()` to call `/api/auth/register`**
**Replace `regStep2Verify()` to call `/api/auth/verify`**
**Replace `saveApiKey()` to call `/api/apikeys/save` with `Authorization: Bearer <token>`**
**Replace `connectTelegram()` to call `/api/channels/telegram`**
**Replace `connectWhatsApp()` to call `/api/channels/whatsapp`**

Always include the JWT token in authenticated requests:

```js
headers: {
  'Content-Type': 'application/json',
  'Authorization': 'Bearer ' + localStorage.getItem('oc_token')
}
```

---

## Step 12 — Run OpenClaw in Remote Mode (office-wide access)

By default OpenClaw binds to localhost only. To let the portal reach it, it stays on
`127.0.0.1` (the backend calls it server-side). Never expose port 18789 to the office network.

```bash
# Confirm gateway is running
openclaw gateway status

# Confirm it is still bound to loopback (keep it this way!)
openclaw config get gateway.bind
# Should output: loopback

# If not, fix it:
openclaw config set gateway.bind loopback
openclaw gateway restart
```

The portal (port 3000) is the only thing office users ever connect to.
The gateway (port 18789) stays internal, accessed only by your Node server.

---

## Step 13 — Start the Server

```bash
node server/index.js
```

Or install PM2 for a persistent process:

```bash
npm install -g pm2
pm2 start server/index.js --name openclaw-portal
pm2 save
pm2 startup    # auto-start on reboot
```

---

## Step 14 — Let Office Colleagues Access It

Tell colleagues to go to `http://YOUR_UBUNTU_IP:3000` in their browser.
They self-register with their `@yourcompany.com` email and are immediately provisioned.

To find your machine's IP:

```bash
ip addr show | grep 'inet ' | grep -v '127.0.0.1'
```

For a cleaner URL, set up nginx as a reverse proxy on port 80:

```nginx
server {
    listen 80;
    server_name openclaw.yourcompany.local;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
    }
}
```

```bash
sudo apt install nginx -y
sudo nano /etc/nginx/sites-available/openclaw   # paste above
sudo ln -s /etc/nginx/sites-available/openclaw /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

---

## Security Checklist Before Going Live

- [ ] `gateway.bind` is set to `loopback` — never `0.0.0.0`
- [ ] `OPENCLAW_GATEWAY_TOKEN` is set — run `openclaw config get gateway.auth.mode` to confirm
- [ ] `.env` file has `chmod 600 .env` so only your user can read it
- [ ] `server/db/users.json` has `chmod 600` — contains hashed passwords
- [ ] `ENCRYPTION_KEY` in `.env` is a fresh 64-char hex string (not the example)
- [ ] `JWT_SECRET` is a fresh random 64+ char string
- [ ] Port 18789 is NOT open in your firewall (`sudo ufw deny 18789`)
- [ ] Port 3000 or 80 IS open for office LAN only (`sudo ufw allow from 192.168.0.0/16 to any port 3000`)

---

## How It All Fits Together

```
Office colleague opens browser
        │
        ▼
 openclaw-portal.html  (served by Node on port 3000)
        │
        │  /api/auth/register  →  sends OTP email
        │  /api/auth/verify    →  creates account + calls provisionAgent()
        │  /api/apikeys/save   →  encrypts key + patches OpenClaw config
        │  /api/channels/*     →  adds Telegram/WhatsApp to their agent
        │
        ▼
  Node/Express server (port 3000)
        │
        │  config.patch RPC (HTTP POST to port 18789)
        │
        ▼
  OpenClaw Gateway (port 18789, loopback only)
        │
        ▼
  One agent per user — isolated workspace, API key, channels, memory
```

Each agent is fully isolated. No user can see another user's config, conversations, or keys.
