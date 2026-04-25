const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { runTeam } = require("../orchestrator");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { requirement } = req.body || {};
  if (!requirement?.trim()) {
    return res.status(400).json({ error: "requirement is required" });
  }

  const apiKeys = {
    claude: process.env.CLAUDE_API_KEY,
    openai: process.env.OPENAI_API_KEY,
  };

  if (!apiKeys.claude) return res.status(500).json({ error: "CLAUDE_API_KEY not configured" });
  if (!apiKeys.openai) return res.status(500).json({ error: "OPENAI_API_KEY not configured" });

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
};
