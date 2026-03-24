require("dotenv").config({
  path: require("path").join(__dirname, "..", ".env"),
});
const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();
app.use(cors());
app.use(express.json());

// Serve the portal HTML from the project root
app.use(express.static(path.join(__dirname, "..")));

// Serve the portal HTML at root path
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "..", "openclaw-portal.html"));
});

// API routes
app.use("/api/auth", require("./routes/auth"));
app.use("/api/apikeys", require("./routes/apikeys"));
app.use("/api/channels", require("./routes/channels"));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
  console.log(`Portal running at http://localhost:${PORT}`),
);
