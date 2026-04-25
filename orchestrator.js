// ═══════════════════════════════════════════════════════════════
// orchestrator.js — Orchestration Engine
// ═══════════════════════════════════════════════════════════════
// This file coordinates the three agents. It implements the
// full workflow:
//
//   1. Orchestrator decomposes the requirement into tasks
//   2. Builder executes each task in order
//   3. Reviewer checks the output (approve or reject)
//   4. If rejected, Builder revises (max 3 cycles)
//   5. Results are assembled and returned
//
// This is the "brain" that makes the agents work as a team.
// ═══════════════════════════════════════════════════════════════

const { callLLMWithFallback } = require("./llm-gateway");
const { AGENTS } = require("./agents");

// ─── Configuration ───────────────────────────────────────────
const MAX_REVIEW_CYCLES = 3; // Max times Reviewer can reject before we accept as-is

// ─── Progress event emitter ──────────────────────────────────
// Fires progressCallback if provided (web path). Falls back to
// console.log for the CLI path.

function emit(cb, event) {
  if (cb) cb({ ...event, ts: Date.now() });
}

// ─── Helper: Call an agent ───────────────────────────────────
// Wraps callLLMWithFallback with the agent's config and logs
// progress to the console.

async function callAgent(agentName, userMessage, apiKeys, progressCallback = null) {
  const agent = AGENTS[agentName];
  if (!agent) throw new Error(`Unknown agent: "${agentName}"`);

  console.log(`\n  ${agent.emoji}  ${agent.name} is working...`);
  emit(progressCallback, { type: "agent_start", agent: agentName, name: agent.name, emoji: agent.emoji });

  const result = await callLLMWithFallback(
    {
      ...agent,
      messages: [{ role: "user", content: userMessage }],
    },
    apiKeys
  );

  // Log token usage for cost tracking
  const { inputTokens, outputTokens } = result.usage;
  console.log(
    `     ✓ Done (${result.meta.model}, ${inputTokens} in / ${outputTokens} out, ${result.meta.latencyMs}ms)`
  );
  emit(progressCallback, {
    type: "agent_done",
    agent: agentName,
    model: result.meta.model,
    provider: result.meta.provider,
    inputTokens,
    outputTokens,
    latencyMs: result.meta.latencyMs,
  });

  return result;
}

// ─── Step 1: Decompose Requirement into Tasks ────────────────
// The Orchestrator reads the customer requirement and returns
// a structured task plan as JSON.

async function decomposeTasks(requirement, apiKeys, progressCallback = null) {
  console.log("\n┌─────────────────────────────────────────┐");
  console.log("│  PHASE 1: Task Decomposition            │");
  console.log("└─────────────────────────────────────────┘");
  emit(progressCallback, { type: "phase_start", phase: 1, label: "Task Decomposition" });

  const result = await callAgent("orchestrator", requirement, apiKeys, progressCallback);

  // Parse the JSON task plan from the Orchestrator's response
  let taskPlan;
  try {
    // Strip markdown code fences if the model adds them
    const cleaned = result.text
      .replace(/```json\s*/g, "")
      .replace(/```\s*/g, "")
      .trim();
    taskPlan = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(
      `Orchestrator did not return valid JSON. Raw output:\n${result.text}\n\nParse error: ${err.message}`
    );
  }

  console.log(`\n  📋 Plan: ${taskPlan.summary}`);
  console.log(`     ${taskPlan.tasks.length} task(s) identified:`);
  taskPlan.tasks.forEach((t) => {
    console.log(`     ${t.id}. ${t.title}`);
  });
  emit(progressCallback, {
    type: "plan_ready",
    summary: taskPlan.summary,
    taskCount: taskPlan.tasks.length,
    tasks: taskPlan.tasks.map((t) => ({ id: t.id, title: t.title })),
  });

  return {
    taskPlan,
    orchestratorUsage: result.usage,
    orchestratorMeta: result.meta,
  };
}

// ─── Step 2: Build + Review Loop ─────────────────────────────
// For each task, the Builder produces output, then the Reviewer
// checks it. If rejected, the Builder revises. Max 3 cycles.

async function buildAndReview(task, previousResults, apiKeys, progressCallback = null) {
  console.log("\n┌─────────────────────────────────────────┐");
  console.log(`│  PHASE 2: Build & Review — Task ${task.id}        │`);
  console.log("└─────────────────────────────────────────┘");
  console.log(`  📌 ${task.title}`);
  emit(progressCallback, { type: "task_start", taskId: task.id, taskTitle: task.title });

  // Build the context message for the Builder
  // Include the task details + any results from previous tasks
  let contextBlock = "";
  if (previousResults.length > 0) {
    contextBlock =
      "\n\n--- CONTEXT FROM PREVIOUS TASKS ---\n" +
      previousResults
        .map((r) => `[Task ${r.taskId}: ${r.taskTitle}]\n${r.output}`)
        .join("\n\n---\n\n");
  }

  const builderPrompt =
    `TASK: ${task.title}\n\n` +
    `DESCRIPTION:\n${task.description}\n\n` +
    `ACCEPTANCE CRITERIA:\n${task.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}` +
    contextBlock;

  // ─── Build → Review Loop ───
  let builderOutput = "";
  let approved = false;
  let reviewFeedback = "";
  const usageLog = [];

  for (let cycle = 1; cycle <= MAX_REVIEW_CYCLES; cycle++) {
    // ── Builder Step ──
    emit(progressCallback, { type: "build_start", taskId: task.id, cycle });
    const buildMessage =
      cycle === 1
        ? builderPrompt
        : `${builderPrompt}\n\n--- REVIEWER FEEDBACK (Revision ${cycle - 1}) ---\nThe Reviewer rejected your previous output. Fix these issues:\n\n${reviewFeedback}\n\n--- YOUR PREVIOUS OUTPUT ---\n${builderOutput}\n\nPlease provide a corrected version addressing ALL feedback points.`;

    const buildResult = await callAgent("builder", buildMessage, apiKeys, progressCallback);
    builderOutput = buildResult.text;
    usageLog.push({ agent: "builder", cycle, usage: buildResult.usage, meta: buildResult.meta });

    // ── Reviewer Step ──
    emit(progressCallback, { type: "review_start", taskId: task.id, cycle });
    const reviewMessage =
      `ORIGINAL TASK: ${task.title}\n\n` +
      `DESCRIPTION:\n${task.description}\n\n` +
      `ACCEPTANCE CRITERIA:\n${task.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n\n` +
      `--- BUILDER'S OUTPUT (attempt ${cycle}/${MAX_REVIEW_CYCLES}) ---\n${builderOutput}`;

    const reviewResult = await callAgent("reviewer", reviewMessage, apiKeys, progressCallback);
    usageLog.push({ agent: "reviewer", cycle, usage: reviewResult.usage, meta: reviewResult.meta });

    // Check the first line for APPROVED or REJECTED
    const firstLine = reviewResult.text.trim().split("\n")[0].toUpperCase();

    if (firstLine.startsWith("APPROVED")) {
      approved = true;
      console.log(`\n  ✅ Task ${task.id} APPROVED on attempt ${cycle}`);
      console.log(`     ${reviewResult.text.split("\n").slice(1, 3).join(" ").trim()}`);
      emit(progressCallback, {
        type: "task_approved",
        taskId: task.id,
        taskTitle: task.title,
        cycle,
        summary: reviewResult.text.split("\n").slice(1, 3).join(" ").trim(),
      });
      break;
    } else {
      reviewFeedback = reviewResult.text;
      console.log(`\n  ❌ Task ${task.id} REJECTED (attempt ${cycle}/${MAX_REVIEW_CYCLES})`);
      const willRetry = cycle < MAX_REVIEW_CYCLES;
      if (willRetry) {
        console.log(`     Builder will revise based on feedback...`);
      } else {
        console.log(`     ⚠️  Max review cycles reached. Accepting current output with warnings.`);
        console.log(`     Review feedback:\n${reviewFeedback.substring(0, 200)}...`);
      }
      emit(progressCallback, {
        type: "task_rejected",
        taskId: task.id,
        taskTitle: task.title,
        cycle,
        willRetry,
      });
    }
  }

  return {
    taskId: task.id,
    taskTitle: task.title,
    output: builderOutput,
    approved,
    reviewCycles: usageLog.filter((u) => u.agent === "reviewer").length,
    usageLog,
  };
}

// ─── Main Orchestration Function ─────────────────────────────
// The entry point. Takes a customer requirement, runs the full
// workflow, and returns the assembled result.

async function runTeam(requirement, apiKeys, progressCallback = null) {
  const startTime = Date.now();

  console.log("\n╔═════════════════════════════════════════╗");
  console.log("║   🚀 Multi-Agent Team — Starting Run    ║");
  console.log("╚═════════════════════════════════════════╝");
  console.log(`\n  📝 Requirement: "${requirement.substring(0, 80)}${requirement.length > 80 ? "..." : ""}"`);
  emit(progressCallback, { type: "run_started", requirement });

  try {
    // Phase 1: Decompose
    const { taskPlan, orchestratorUsage, orchestratorMeta } = await decomposeTasks(
      requirement,
      apiKeys,
      progressCallback
    );

    // Phase 2: Build & Review each task in order
    emit(progressCallback, { type: "phase_start", phase: 2, label: "Build & Review" });
    const taskResults = [];
    for (const task of taskPlan.tasks) {
      const result = await buildAndReview(task, taskResults, apiKeys, progressCallback);
      taskResults.push(result);
    }

    // Phase 3: Assemble final output
    console.log("\n┌─────────────────────────────────────────┐");
    console.log("│  PHASE 3: Final Assembly                │");
    console.log("└─────────────────────────────────────────┘");
    emit(progressCallback, { type: "phase_start", phase: 3, label: "Final Assembly" });

    const finalOutput = taskResults
      .map(
        (r) =>
          `## Task ${r.taskId}: ${r.taskTitle}\n` +
          `*Status: ${r.approved ? "✅ Approved" : "⚠️ Accepted with warnings"}*\n\n` +
          r.output
      )
      .join("\n\n---\n\n");

    const totalTime = Date.now() - startTime;

    // ─── Compute total token usage and estimated cost ───
    const allUsage = taskResults.flatMap((r) => r.usageLog);
    allUsage.unshift({ agent: "orchestrator", cycle: 0, usage: orchestratorUsage, meta: orchestratorMeta });

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    allUsage.forEach((u) => {
      totalInputTokens += u.usage.inputTokens;
      totalOutputTokens += u.usage.outputTokens;
    });

    // ─── Print summary ───
    console.log(`\n  📊 Execution Summary:`);
    console.log(`     Tasks completed:  ${taskResults.length}`);
    console.log(`     Tasks approved:   ${taskResults.filter((r) => r.approved).length}`);
    console.log(`     Total API calls:  ${allUsage.length}`);
    console.log(`     Input tokens:     ${totalInputTokens.toLocaleString()}`);
    console.log(`     Output tokens:    ${totalOutputTokens.toLocaleString()}`);
    console.log(`     Total time:       ${(totalTime / 1000).toFixed(1)}s`);

    console.log("\n╔═════════════════════════════════════════╗");
    console.log("║   ✅ Run Complete                        ║");
    console.log("╚═════════════════════════════════════════╝\n");

    const stats = {
      totalTasks: taskResults.length,
      approvedTasks: taskResults.filter((r) => r.approved).length,
      totalApiCalls: allUsage.length,
      totalInputTokens,
      totalOutputTokens,
      totalTimeMs: totalTime,
    };

    emit(progressCallback, { type: "run_complete", stats, output: finalOutput });

    return {
      summary: taskPlan.summary,
      requirement,
      output: finalOutput,
      taskResults,
      stats,
      usageLog: allUsage,
    };
  } catch (err) {
    emit(progressCallback, { type: "error", message: err.message });
    throw err;
  }
}

// ─── Exports ─────────────────────────────────────────────────
module.exports = { runTeam };
