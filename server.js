require("dotenv").config();
const express = require("express");
const path = require("path");
const { runTeam } = require("./orchestrator");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

function loadApiKeys() {
  const keys = {
    claude: process.env.CLAUDE_API_KEY,
    openai: process.env.OPENAI_API_KEY,
  };
  const missing = [];
  if (!keys.claude || keys.claude === "sk-ant-your-key-here") missing.push("CLAUDE_API_KEY");
  if (!keys.openai || keys.openai === "sk-your-key-here") missing.push("OPENAI_API_KEY");
  if (missing.length > 0) {
    console.error("\n❌ Missing API key(s) in your .env file:");
    missing.forEach((k) => console.error(`   • ${k}`));
    process.exit(1);
  }
  return keys;
}

const apiKeys = loadApiKeys();

// Single streaming endpoint — keeps the connection open and sends SSE events
// as the multi-agent pipeline runs. Works the same way on Vercel (api/run.js).
app.post("/api/run", async (req, res) => {
  const { requirement } = req.body;
  if (!requirement?.trim()) {
    return res.status(400).json({ error: "requirement is required" });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  function onProgress(event) {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  try {
    await runTeam(requirement.trim(), apiKeys, onProgress);
  } catch (err) {
    res.write(`data: ${JSON.stringify({ type: "error", message: err.message })}\n\n`);
  }

  res.end();
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 Multi-Agent Team web server running at http://localhost:${PORT}\n`);
});
