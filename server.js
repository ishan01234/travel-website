const express = require("express");
const history = require("connect-history-api-fallback");
const path = require("path");
const mongoose = require("mongoose");
const cors = require("cors");
require("dotenv").config();

const app = express();

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());

// ── MongoDB connection ────────────────────────────────────────────────────────
mongoose
  .connect(process.env.MONGODB_URI)
  .then(() => console.log("MongoDB connected"))
  .catch((err) => console.error("MongoDB error:", err));

// ── Package Model ─────────────────────────────────────────────────────────────
const packageSchema = new mongoose.Schema(
  {
    destination: { type: String, required: true },
    startDate:   { type: Date, required: true },
    endDate:     { type: Date, required: true },
    activities:  [{ type: String }],
    budget:      { type: Number, required: true },
    name:        { type: String, required: true },
    email:       { type: String, required: true },
    phone:       { type: String, default: "" },
    notes:       { type: String, default: "" },
    status: {
      type: String,
      enum: ["pending", "quoted", "confirmed", "cancelled"],
      default: "pending",
    },
  },
  { timestamps: true }
);

const Package = mongoose.model("Package", packageSchema);

// ── API: Submit custom package request ────────────────────────────────────────
app.post("/api/v1/packages", async (req, res) => {
  try {
    const newPackage = await Package.create(req.body);

    // Send admin email if env vars are set
    if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
      const nodemailer = require("nodemailer");
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS,
        },
      });
      const nights = Math.ceil(
        (new Date(newPackage.endDate) - new Date(newPackage.startDate)) /
          (1000 * 60 * 60 * 24)
      );
      await transporter.sendMail({
        from: process.env.EMAIL_USER,
        to: process.env.ADMIN_EMAIL || process.env.EMAIL_USER,
        subject: `New Custom Package Request — ${newPackage.destination}`,
        html: `
          <h2>New Package Request</h2>
          <table style="border-collapse:collapse;width:100%;font-family:sans-serif">
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Name</b></td><td style="padding:8px;border:1px solid #ddd">${newPackage.name}</td></tr>
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Email</b></td><td style="padding:8px;border:1px solid #ddd">${newPackage.email}</td></tr>
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Phone</b></td><td style="padding:8px;border:1px solid #ddd">${newPackage.phone || "—"}</td></tr>
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Destination</b></td><td style="padding:8px;border:1px solid #ddd">${newPackage.destination}</td></tr>
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Dates</b></td><td style="padding:8px;border:1px solid #ddd">${new Date(newPackage.startDate).toDateString()} → ${new Date(newPackage.endDate).toDateString()} (${nights} nights)</td></tr>
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Activities</b></td><td style="padding:8px;border:1px solid #ddd">${newPackage.activities.join(", ")}</td></tr>
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Budget/person</b></td><td style="padding:8px;border:1px solid #ddd">₹${newPackage.budget.toLocaleString("en-IN")}</td></tr>
            <tr><td style="padding:8px;border:1px solid #ddd"><b>Notes</b></td><td style="padding:8px;border:1px solid #ddd">${newPackage.notes || "—"}</td></tr>
          </table>
        `,
      });
    }

    res.status(201).json({ success: true, data: newPackage });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── API: AI Chat (streaming) ──────────────────────────────────────────────────
app.post("/api/v1/chat", async (req, res) => {
  try {
    const { messages } = req.body;
    if (!messages || !Array.isArray(messages)) {
      return res.status(400).json({ success: false, message: "messages array required" });
    }

    const Anthropic = require("@anthropic-ai/sdk");
    const client = new Anthropic.default({ apiKey: process.env.ANTHROPIC_API_KEY });

    const SYSTEM_PROMPT = `You are a friendly travel assistant for TravelWorld, a tours and travel company in India.
You help users with:
- Exploring tours and destinations (Goa, Manali, Kerala, Rajasthan, Leh Ladakh, Andaman Islands, Coorg, Rishikesh, Shimla, Ooty)
- Building custom travel packages — guide them to visit /build-package
- Answering FAQs about pricing, inclusions, and the booking process
- Handling booking queries

Keep responses concise, warm, and helpful. Do not make up specific prices — tell users to request a quote.`;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    const stream = await client.messages.stream({
      model: "claude-sonnet-4-20250514",
      max_tokens: 600,
      system: SYSTEM_PROMPT,
      messages: messages.slice(-20).map((m) => ({
        role: m.role,
        content: m.content,
      })),
    });

    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      ) {
        res.write(
          `data: ${JSON.stringify({ delta: { text: event.delta.text } })}\n\n`
        );
      }
    }

    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    console.error("Chat error:", err.message);
    res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    res.end();
  }
});

// ── Serve React frontend ──────────────────────────────────────────────────────
app.use(history());
app.use(express.static(path.join(__dirname, "build")));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "build", "index.html"));
});

// ── Start server ──────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});