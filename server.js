import "dotenv/config";
import express from "express";
import cors from "cors";
import authRouter from "./routes/auth.js";
import usersRouter from "./routes/users.js";
import postsRouter from "./routes/posts.js";
import adminRouter from "./routes/admin.js";
import contactRouter from "./routes/contact.js";
import requestsRouter from "./routes/requests.js";
import messagesRouter from "./routes/messages.js";
import { rateLimit } from "express-rate-limit";

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;

const allowedOrigins = (process.env.CLIENT_ORIGIN || "http://localhost:5173").split(",").map((origin) => origin.trim());
app.use(cors({ origin: allowedOrigins }));
app.use(express.json());

// limit 30 tries/15 mins per visitor in login/signup
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
app.use("/auth", limiter);

app.get("/", (req, res) => {
  res.json({ status: "users_api is running" });
});

app.use("/auth", authRouter);
app.use("/users", usersRouter);
app.use("/posts", postsRouter);
app.use("/admin", adminRouter);
app.use("/requests", requestsRouter);
app.use("/contact", contactRouter);
app.use("/messages", messagesRouter);

// send JSON 404 if nothing matched
app.use((req, res) => {
    res.status(404).json({ error: "Not found" });
});

// errors thrown anywhere stored here
app.use((err, req, res, next) => {
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Image must be 2 MB or smaller." });
  }
  if (err.code === "23505") {
    return res.status(409).json({ error: "A user with that email already exists." });
  }
  if (err.code === "23503") {
    return res.status(404).json({ error: "That user doesn't exist." });
  }
  if (err.code === "23514") {
    return res.status(400).json({ error: "One of those values isn't allowed." });
  }
  if (err.status) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: "Something went wrong on the server." });
});

app.listen(PORT, () => {
    console.log(`API listening on http://localhost:${PORT}`);
});