# Multi-Agent Team

A 3-agent system where AI agents collaborate like a team to handle your requirements.

```
You ──→ Orchestrator (Claude Opus) ──→ Builder (Claude Sonnet) ──→ Reviewer (OpenAI GPT-4o)
         Decomposes tasks              Builds deliverables          Quality-checks output
                                              ↑                          │
                                              └── Revision feedback ─────┘ (max 3 cycles)
```

## Quick Start

### 1. Install Node.js
Download from [nodejs.org](https://nodejs.org) (v18 or later). Verify:
```bash
node --version   # should show v18.x.x or higher
```

### 2. Install dependencies
```bash
npm install
```

### 3. Add your API keys
Edit the `.env` file and replace the placeholders:
```
CLAUDE_API_KEY=sk-ant-your-actual-key-here
OPENAI_API_KEY=sk-your-actual-key-here
```

Get keys from:
- Claude: https://console.anthropic.com/settings/keys
- OpenAI: https://platform.openai.com/api-keys

### 4. Run it
```bash
# Inline requirement
node index.js "Build a Python function that validates email addresses"

# From a file
node index.js --file requirement.txt

# Interactive mode
node index.js --interactive
```

## What happens when you run it

1. **Orchestrator** (Claude Opus) reads your requirement and breaks it into 2-5 tasks
2. **Builder** (Claude Sonnet) executes each task, producing code/content
3. **Reviewer** (OpenAI GPT-4o) checks the output — approves or sends back with feedback
4. If rejected, Builder revises (max 3 cycles)
5. Results saved to `output/result.md` and `output/log.json`

## Project Structure

```
multi-agent-team/
├── .env              ← Your API keys (never commit this)
├── .gitignore        ← Keeps .env and output/ out of git
├── package.json      ← Project config and dependencies
├── llm-gateway.js    ← Unified API layer (Claude + OpenAI)
├── agents.js         ← Agent definitions (prompts, models)
├── orchestrator.js   ← Coordination engine (the brain)
├── index.js          ← Entry point (run this)
└── output/           ← Generated results go here
    ├── result.md     ← Final output
    └── log.json      ← Execution log with token usage
```

## Customization

**Change agent behavior:** Edit the system prompts in `agents.js`

**Swap models:** Change the `model` field in any agent definition in `agents.js`

**Adjust review strictness:** Edit the Reviewer's system prompt or change `MAX_REVIEW_CYCLES` in `orchestrator.js`

## Cost

Each run costs approximately $0.10–$0.20 depending on complexity. Set spending limits in your API dashboards to avoid surprises during prototyping.
