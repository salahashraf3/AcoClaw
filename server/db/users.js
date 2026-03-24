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
