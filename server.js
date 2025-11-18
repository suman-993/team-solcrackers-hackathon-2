// File: server.js
const express = require("express");
const path = require("path");
const cors = require("cors");
const Blockchain = require("./blockchain");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// Initialize the single blockchain instance
const tenderChain = new Blockchain();

// --- STATE CALCULATOR ---
/**
 * Calculates the current state of a tender by replaying all its events.
 * This is the core of the immutable "event sourcing" model.
 */
function getTenderState(tenderId, chain) {
  let state = {}; // This will be our final "live" object
  let originalTender = null;

  for (const block of chain) {
    const data = block.data;
    if (!data) continue;

    // 1. Find the original tender block
    if (data.type === "tender" && data.id === tenderId) {
      // Deep copy to avoid mutating the actual chain block
      originalTender = JSON.parse(JSON.stringify(data));
      state = { ...originalTender, bids: [] };
    }

    // Stop if we haven't found our tender yet
    if (!originalTender || (data.tenderId && data.tenderId !== tenderId)) {
      continue;
    }

    // 2. Replay all events for this tender
    switch (data.type) {
      case "bid":
        if (data.tenderId === tenderId) {
            state.bids.push(data);
        }
        break;
        
      case "result":
        if (data.tenderId === tenderId) {
            state.winner = data.winner;
            state.status = "in_progress";
            state.currentStage = 1;
            // Apply deadlines from the result block
            state.stages = data.stagesWithDeadlines.map((stageWithDeadline, i) => ({
                ...state.stages[i], // keep original payment info
                deadline: stageWithDeadline.deadline
            }));
        }
        break;

      case "work_submission":
        if (data.tenderId === tenderId) {
            const subStage = state.stages.find(s => s.stage === data.stage);
            if (subStage) subStage.status = "submitted";
        }
        break;

      case "payment_release":
        if (data.tenderId === tenderId) {
            const payStage = state.stages.find(s => s.stage === data.stage);
            if (payStage) payStage.status = "approved";
            
            // Advance stage
            if (data.stage >= state.totalStages) {
                state.status = "closed";
                state.currentStage = state.totalStages;
            } else {
                state.currentStage = data.stage + 1;
            }
        }
        break;

      case "reopen":
        if (data.tenderId === tenderId) {
            state.status = "reopened";
            state.winner = null;
            state.currentStage = data.failedStage;
        }
        break;
    }
  }
  return state.id ? state : null; // Return the calculated state, or null
}


// --- API ENDPOINTS ---

// Helper: create stages array for a new tender
function createStages(count, budget) {
  const amount = Number(budget) / count;
  return Array.from({ length: count }, (_, i) => ({
    stage: i + 1,
    status: "pending",     // pending | submitted | approved | failed
    payment: Number(amount.toFixed(2)),
    // Deadlines will be set when winner is chosen
  }));
}

// POST /tender (government opens tender)
app.post("/tender", (req, res) => {
  const { title, description, budget, totalStages = 5, stageDurationDays = 7 } = req.body;
  if (!title || !budget) return res.status(400).json({ error: "title and budget required" });

  const tender = {
    type: "tender",
    id: `T-${Date.now()}`, // Unique Tender ID
    title,
    description: description || "",
    budget: Number(budget),
    totalStages: Number(totalStages),
    stageDurationDays: Number(stageDurationDays), // duration per stage in days
    stages: createStages(Number(totalStages), Number(budget)),
    status: "open", // open | in_progress | closed | reopened
    createdAt: Date.now(),
    winner: null,
    currentStage: 0 // 0 means not started
  };

  // Add the new tender as a block. This is the only action.
  tenderChain.addBlock(tender);
  res.status(201).json({ message: "Tender created by Government", tender });
});

// POST /bid
app.post("/bid", (req, res) => {
  const { tenderId, bidderName, amount } = req.body;
  if (!tenderId || !bidderName || !amount) return res.status(400).json({ error: "tenderId, bidderName, amount required" });

  // Find the tender's *current state*
  const tenderState = getTenderState(tenderId, tenderChain.chain);
  if (!tenderState) return res.status(404).json({ error: "Tender not found" });

  if (tenderState.status !== "open" && tenderState.status !== "reopened") {
    return res.status(400).json({ error: "Tender not accepting bids" });
  }

  const bid = {
    type: "bid",
    tenderId,
    bidderName,
    amount: Number(amount),
    timestamp: Date.now()
  };

  // Add the bid as a new block. This is the only action.
  tenderChain.addBlock(bid);
  res.status(201).json({ message: "Bid submitted", bid });
});

// POST /close/:tenderId (Government closes bidding and selects winner)
app.post("/close/:tenderId", (req, res) => {
  const { tenderId } = req.params;
  const tenderState = getTenderState(tenderId, tenderChain.chain);
  if (!tenderState) return res.status(404).json({ error: "Tender not found" });

  const bids = tenderState.bids || [];
  if (bids.length === 0) return res.status(400).json({ error: "No bids to choose from" });

  // Random winner (you can change this to 'lowest bidder' logic)
  const winner = bids[Math.floor(Math.random() * bids.length)];
  const now = Date.now();
  const msPerDay = 24 * 60 * 60 * 1000;

  // Calculate deadlines for the *new* result block
  const stagesWithDeadlines = tenderState.stages.map((s, i) => ({
    stage: s.stage,
    payment: s.payment,
    deadline: now + (i + 1) * tenderState.stageDurationDays * msPerDay
  }));
  
  // Add a "result" block. This is the only action.
  tenderChain.addBlock({
    type: "result",
    tenderId,
    winner,
    startedAt: now,
    stagesWithDeadlines: stagesWithDeadlines
  });

  res.json({ message: "Tender closed, winner selected", winner });
});

// POST /submit-work/:tenderId
app.post("/submit-work/:tenderId", (req, res) => {
  const { tenderId } = req.params;
  const { bidderName, stage, description, link } = req.body;
  if (!bidderName || !stage) return res.status(400).json({ error: "bidderName and stage required" });

  const tenderState = getTenderState(tenderId, tenderChain.chain);
  if (!tenderState) return res.status(404).json({ error: "Tender not found" });

  if (!tenderState.winner || tenderState.winner.bidderName !== bidderName) {
    return res.status(403).json({ error: "Only the winner can submit work" });
  }

  const stageObj = tenderState.stages.find(s => s.stage === Number(stage));
  if (!stageObj) return res.status(400).json({ error: "Stage not found" });
  if (stageObj.status !== "pending") return res.status(400).json({ error: "Stage not in pending state" });

  // record submission as a block
  const submission = {
    type: "work_submission",
    tenderId,
    bidderName,
    stage: Number(stage),
    description: description || "",
    link: link || "",
    timestamp: Date.now()
  };

  tenderChain.addBlock(submission);
  res.json({ message: `Stage ${stage} submitted for review` });
});

// POST /approve-stage/:tenderId
app.post("/approve-stage/:tenderId", (req, res) => {
  const { tenderId } = req.params;
  const { stage } = req.body;
  if (!stage) return res.status(400).json({ error: "stage is required" });

  const tenderState = getTenderState(tenderId, tenderChain.chain);
  if (!tenderState) return res.status(404).json({ error: "Tender not found" });

  const stageObj = tenderState.stages.find(s => s.stage === Number(stage));
  if (!stageObj) return res.status(400).json({ error: "Stage not found" });
  if (stageObj.status !== "submitted") return res.status(400).json({ error: "Stage not submitted" });

  // record payment release as block
  tenderChain.addBlock({
    type: "payment_release",
    tenderId,
    stage: Number(stage),
    amountReleased: stageObj.payment,
    releasedAt: Date.now(),
    beneficiary: tenderState.winner
  });

  // if last stage, add a "completed" block
  if (Number(stage) >= tenderState.totalStages) {
    tenderChain.addBlock({ type: "tender_completed", tenderId, completedAt: Date.now() });
  }

  res.json({ message: `Stage ${stage} approved and payment released` });
});

// GET /tenders (Get *current state* of all tenders)
app.get("/tenders", (req, res) => {
  // 1. Get all unique tender IDs from the chain
  const tenderIds = tenderChain.chain
    .filter(b => b.data && b.data.type === "tender")
    .map(b => b.data.id);
  
  // 2. Calculate the *current state* for every tender
  const tenderStates = tenderIds.map(id => getTenderState(id, tenderChain.chain)); 
  res.json(tenderStates);
});

// GET /tender/:tenderId (Get *current state* of one tender)
app.get("/tender/:tenderId", (req, res) => {
  const state = getTenderState(req.params.tenderId, tenderChain.chain);
  if (!state) return res.status(404).json({ error: "Tender not found" });
  res.json(state);
});

// GET /chain (For debugging: view the raw, immutable ledger)
app.get("/chain", (req, res) => {
  res.json(tenderChain.chain);
});

// POST /check-deadlines (A utility endpoint)
app.post("/check-deadlines", (req, res) => {
  const now = Date.now();
  const reopened = [];

  // Get all tender IDs
  const tenderIds = tenderChain.chain
    .filter(b => b.data && b.data.type === "tender")
    .map(b => b.data.id);
  
  // Get state for each
  tenderIds.forEach(id => {
    const tender = getTenderState(id, tenderChain.chain);
    if (!tender || tender.status !== "in_progress") return;

    // get current stage (first pending or submitted stage)
    const currentStageObj = tender.stages.find(s => s.status === "pending" || s.status === "submitted");
    if (!currentStageObj) return; // already done

    if (currentStageObj.deadline && now > currentStageObj.deadline) {
      // stage missed -> add a "reopen" event block
      tenderChain.addBlock({
        type: "reopen",
        tenderId: tender.id,
        failedStage: currentStageObj.stage,
        reason: "missed deadline",
        timestamp: now
      });
      reopened.push({ tenderId: tender.id, failedStage: currentStageObj.stage });
    }
  });

  res.json({ message: "Deadline check complete", reopened });
});

// Endpoint to check chain validity (for admin/debug)
app.get("/validate", (req, res) => {
    const isValid = tenderChain.isChainValid();
    if (isValid) {
        res.json({ status: "success", message: "Chain is valid." });
    } else {
        res.status(500).json({ status: "error", message: "CHAIN IS INVALID. Tampering detected." });
    }
});


app.listen(PORT, () => console.log(`🚀 Server running on http://localhost:${PORT}`));