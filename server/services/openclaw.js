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
    console.warn("RPC patch failed (gateway may not be running):", err.message);
    try {
      patchConfigFileDirect(patch);
    } catch (fileErr) {
      console.warn("File patch also failed:", fileErr.message);
    }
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
